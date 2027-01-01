import { AiTaskError, type ServedBy } from '@roi-dealer/ai-runtime';
import type { Database, LetterAuthor, SiteReviewRequest } from '@roi-dealer/database';
import {
  outreachNicheKey,
  toTimestamp,
  type Actor,
  type NewPrincipal,
  type SiteReview,
  type SiteReviewFailure,
} from '@roi-dealer/domain';
import {
  checkReviewTask,
  confirmedPoints,
  findingNote,
  pointCount,
  readInvitedSite,
  reviewAdditions,
  reviewChanges,
  reviewPointLines,
  reviewSiteTask,
  SITE_CHECK_MODULE_KEY,
  SITE_ROBOT,
  toReviewPoints,
  type ReviewPoints,
  type ReviewSiteInput,
  type SiteCheckDeps,
} from '@roi-dealer/outreach';
import { activePrincipal, type AgentContext, type AgentDefinition } from '../agent.js';
import { agentMayRun, agentSwitchedOn, moduleSwitchedOn } from '../runner.js';
import { answerPresses, joinIssues, PRESS_BATCH, pressFailure, type Answered } from './presses.js';

/** The agent identity reviews of sites are prepared as (step 3a): granted in /decisions. */
export const SITE_REVIEWER: Actor = { type: 'agent', id: 'site-reviewer' };

export const SITE_REVIEWER_ACCESS: NewPrincipal = {
  actor: SITE_REVIEWER,
  displayName: 'Разбор сайтов клиентов',
  purpose:
    'Готовит бесплатный разбор сайта для компании, которая ответила на письмо (фаза 44). По ' +
    'кнопке продавца робот читает сайт заново, код называет находки, советы и цены из прайса, ' +
    'AI добавляет сильные стороны и правки текста — каждую с цитатой со страницы, а модель ' +
    'другого провайдера подтверждает, что видит это. Отправляет разбор человек. Текст разбора ' +
    'удаляется вместе с контактами компании. AI — в пределах 6 % дневной квоты.',
};

/** A review and at most one rewrite: only when the checks left nothing of it. */
export const REVIEW_ATTEMPTS = 2;

/** How the site is read: the robot's page reader and its name. */
export type SiteReaderDeps = Omit<SiteCheckDeps, 'signal'>;

/**
 * Whether the reviewer has anything to do: a person waits and both the reviewer and the robot may
 * work, or the reviewer has not asked for its access yet. While either is stopped, a press waits.
 */
export async function siteReviewAsked(database: Database): Promise<boolean> {
  const agent = { key: SITE_REVIEWER.id, actor: SITE_REVIEWER };
  if ((await database.repositories.principals.getByActor(SITE_REVIEWER)) === undefined) {
    return agentSwitchedOn(database, agent.key);
  }
  return (
    (await database.siteReviews.anyAsked()) &&
    (await agentMayRun(database, agent)) &&
    (await moduleSwitchedOn(database, SITE_CHECK_MODULE_KEY)) &&
    (await activePrincipal(database, SITE_ROBOT)) !== undefined
  );
}

const NO_POINTS: ReviewPoints = { strengths: [], observations: [], additions: [] };

/**
 * What a model adds to the findings: code keeps the points with a quote from the page, and a model
 * of another provider confirms each of them. No points at all — the page is not a working site, or
 * the checks kept nothing twice.
 */
async function readWithAi(
  context: AgentContext,
  page: Omit<ReviewSiteInput, 'issues'>,
  options: { readonly correlationId: string; readonly tried: readonly string[] },
): Promise<{ readonly points: ReviewPoints; readonly author: LetterAuthor }> {
  const call = {
    actor: SITE_REVIEWER,
    correlationId: options.correlationId,
    signal: context.signal,
  };
  let issues = '';
  for (let attempt = 1; ; attempt += 1) {
    const served: { by?: ServedBy } = {};
    const answer = await context.runtime.runTask(
      reviewSiteTask,
      { ...page, issues },
      {
        ...call,
        triedModels: options.tried,
        onServed: (by) => {
          served.by = by;
        },
      },
    );
    // Without the writer's provider, no second model can be told apart from it.
    if (served.by === undefined) throw new AiTaskError('unavailable', checkReviewTask.name);
    const author: LetterAuthor = { ...served.by, taskVersion: reviewSiteTask.version };
    const checked = toReviewPoints(page.text, answer);
    let { points } = checked;
    if (pointCount(points) > 0) {
      const verdicts = await context.runtime.runTask(
        checkReviewTask,
        { text: page.text, points: reviewPointLines(points) },
        { ...call, avoidProviders: [author.provider] },
      );
      points = confirmedPoints(points, verdicts);
      if (pointCount(points) > 0) return { points, author };
      issues = 'another reader did not see these points on the page: write only what its words say';
    } else {
      if (checked.issues.length === 0) return { points, author };
      issues = joinIssues(checked.issues);
    }
    if (attempt >= REVIEW_ATTEMPTS) return { points: NO_POINTS, author };
  }
}

/** One press: the robot reads the site, code and two models write the review, the seller gets it. */
async function reviewSite(
  context: AgentContext,
  reader: SiteReaderDeps,
  request: SiteReviewRequest,
): Promise<Answered> {
  const { database, logger } = context;
  const correlationId = `site-review-${String(request.id)}`;
  const at = () => toTimestamp(new Date(context.now()));
  const failed = async (failure: SiteReviewFailure, author?: LetterAuthor): Promise<Answered> => {
    await database.siteReviews.failed(request.id, { failure, author }, SITE_REVIEWER, at());
    return { failure };
  };

  const niche = outreachNicheKey(request.niche);
  if (niche === undefined) return failed('failed');
  const reading = request.open
    ? await readInvitedSite(request.companyId, {
        ...reader,
        database,
        now: context.now,
        signal: context.signal,
      })
    : undefined;
  if (context.signal.aborted) return 'later';
  if (reading === undefined) return failed('closed');
  if (reading === 'gone') return failed('unreachable');
  if (reading.check.blocked) return failed('blocked');

  const { findings, homeText = '' } = reading.check;
  const codeOnly: SiteReview = { findings, ...NO_POINTS };
  const says = (review: SiteReview): boolean =>
    review.strengths.length + reviewChanges(review).length + reviewAdditions(review).length > 0;

  let review = codeOnly;
  let author: LetterAuthor | undefined;
  if (homeText !== '') {
    try {
      const read = await readWithAi(
        context,
        { niche, text: homeText, found: findings.map(findingNote) },
        { correlationId, tried: request.tried },
      );
      review = { findings, ...read.points };
      author = read.author;
    } catch (error) {
      if (!(error instanceof AiTaskError)) throw error;
      if (context.signal.aborted) return 'later';
      // A client waits: what the robot found is a review of its own. Another AI brings nothing new.
      if (!request.first || !says(codeOnly)) {
        return failed(pressFailure(error, reviewSiteTask.name));
      }
      logger.warn('site review without ai', { code: error.code });
    }
  } else if (!request.first) {
    // There is no page to read, so no other model can say more.
    return failed('no_model');
  }
  if (!says(review)) return author === undefined ? failed('failed') : failed('rejected', author);
  const stored = await database.transaction(
    (scope) => scope.siteReviews.written(request.id, { author, review }, SITE_REVIEWER, at()),
    { correlationId },
  );
  return stored ? 'written' : { failure: 'closed' };
}

/**
 * Prepares the reviews of sites for the companies that answered (phase 44, step 3a; D-105, D-109):
 * the first one and every press of «Спросить другую AI». It gets the words of the page and the
 * findings — never the company's name, contact or letters. A person checks the review and sends it.
 */
export function siteReviewerAgent(reader: SiteReaderDeps): AgentDefinition {
  return {
    key: SITE_REVIEWER.id,
    actor: SITE_REVIEWER,
    access: SITE_REVIEWER_ACCESS,
    tasks: [reviewSiteTask, checkReviewTask],

    run: async (context) => {
      if ((await activePrincipal(context.database, SITE_ROBOT)) === undefined) {
        return { outcome: 'no_access', processed: 0 };
      }
      return answerPresses(context, {
        actor: SITE_REVIEWER,
        name: 'site reviews',
        waiting: () => context.database.siteReviews.asked(PRESS_BATCH, SITE_REVIEWER),
        answer: (request) => reviewSite(context, reader, request),
        failed: (id, at) =>
          context.database.siteReviews.failed(id, { failure: 'failed' }, SITE_REVIEWER, at),
      });
    },
  };
}
