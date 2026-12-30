import { AiTaskError, type ServedBy } from '@roi-dealer/ai-runtime';
import type {
  AgentStop,
  AgentWorkOutcome,
  AgentWorkResult,
  DraftCandidate,
  LetterAuthor,
  LetterRepeats,
} from '@roi-dealer/database';
import {
  draftLetter,
  introVariant,
  leadsWithBooking,
  moveCompany,
  outreachAreaKey,
  outreachLetterIdSchema,
  outreachNicheKey,
  REPEAT_WINDOW_DAYS,
  toTimestamp,
  type Actor,
  type CalendarDay,
  type EditReason,
  type NewPrincipal,
  type OutreachLetterId,
} from '@roi-dealer/domain';
import {
  chainsFinishedBefore,
  checkOutreachLetter,
  draftPlan,
  FIRST_LETTER_TEMPLATE,
  LETTER_ROBOT_VERSION,
  OUTREACH_PLANNER,
  outreachMaterial,
  rankCandidates,
  reviewIssues,
  reviewOutreachTask,
  toReview,
  writeOutreachTask,
  type OutreachAnswer,
  type OutreachMaterial,
} from '@roi-dealer/outreach';
import { uuidv7 } from '@roi-dealer/shared';
import {
  activePrincipal,
  assertAgentsRunning,
  type AgentContext,
  type AgentDefinition,
  type AgentReport,
} from '../agent.js';

/** The agent identity first letters are drafted as (phase 44 part 2b): granted in /decisions. */
export const OUTREACH_WRITER: Actor = { type: 'agent', id: 'outreach-writer' };

export const OUTREACH_WRITER_ACCESS: NewPrincipal = {
  actor: OUTREACH_WRITER,
  displayName: 'Черновики писем компаниям',
  purpose:
    'Готовит черновики первых писем компаниям (фаза 44): столько, сколько на ближайшие два ' +
    'рабочих дня вместят ящики продавцов. Видит только название компании, описание сайта и ' +
    'находки робота — без почты, телефона и сайта. Письмо проверяют код и модель другого ' +
    'провайдера; цену, подпись и отписку ставит код. Отправляет человек. AI — в пределах 10 % ' +
    'дневной квоты.',
};

/** A letter and at most two rewrites: for the code's issues or the second model's problems. */
export const OUTREACH_ATTEMPTS = 3;
const DEFAULT_BATCH = 10;
/** Companies of each niche ranked in one run, the heaviest findings first; the best get drafts. */
const CANDIDATES_PER_NICHE = 50;
const MAX_ISSUES = 1_500;
const DAY_MS = 86_400_000;

/** The reason button of «Переписать» in the writer's words (step 2b-3b): code, never a person's text. */
const REWRITE_ISSUES: Readonly<Record<EditReason, string>> = {
  facts:
    'some of its facts were wrong or doubtful; state only the facts given above, guess nothing',
  tone: 'its tone was wrong; write calmly and kindly, as one person to another',
  language: 'its English did not read naturally; use short plain sentences without mistakes',
  generic:
    'it was too general and would fit any company; name what is specific to this one from its description and findings',
  offer: 'it did not make clear what the company gets; say it plainly in one sentence',
  length: 'its length was wrong; keep it as short as the limits allow',
  other: 'it did not work; write it in a clearly different way',
};

/** What repeats another company's letter, so the writer changes exactly that. */
function repeatIssues(repeats: LetterRepeats): string {
  return [
    ...(repeats.subject
      ? [
          `subject: the same subject went to another company in the last ${String(REPEAT_WINDOW_DAYS)} days; name this company or its service in it`,
        ]
      : []),
    ...(repeats.opening
      ? [
          'body: the first sentence after the greeting is the same as in another letter; say there what is specific to this company',
        ]
      : []),
  ].join('; ');
}

function clip(text: string, max: number): string {
  const trimmed = text.trim().replace(/\s+/g, ' ');
  return trimmed.length <= max ? trimmed : `${trimmed.slice(0, max - 1).trimEnd()}…`;
}

/** Why the last version of a letter was not kept: the code's rules, a repeat, the second model. */
type Rejected = 'check' | 'repeat' | 'review';
/** The author is the model of the last answer: whose letter was kept, or refused. */
export type Written =
  | { readonly letter: OutreachAnswer; readonly author: LetterAuthor; readonly attempts: number }
  | {
      readonly rejected: Rejected;
      readonly author?: LetterAuthor | undefined;
      readonly attempts: number;
    };

export interface LetterOrder {
  readonly material: OutreachMaterial;
  readonly correlationId: string;
  /** Why a person sent the company's first version back. */
  readonly rewriteReason?: EditReason | undefined;
  /** Another variant of this letter (D-109): its own words are not a repeat. */
  readonly letterId?: OutreachLetterId | undefined;
  /** Models that already wrote it: another one writes now. */
  readonly triedModels?: readonly string[] | undefined;
}

/**
 * The letter of one company (D-077, D-083): the writer's words, the code's check, no subject or
 * first sentence another company got within 30 days, then the check of a model of another
 * provider; an issue of any of them sends the letter back to the writer. When a person sent the
 * company's first version back, their reason goes with every attempt.
 */
export async function writeLetter(context: AgentContext, order: LetterOrder): Promise<Written> {
  const { material, rewriteReason, correlationId } = order;
  const asked =
    rewriteReason === undefined
      ? []
      : [`a person read it and sent it back: ${REWRITE_ISSUES[rewriteReason]}`];
  const back = (issues: readonly string[]): string =>
    clip([...asked, ...issues].join('; '), MAX_ISSUES);
  const since = toTimestamp(new Date(context.now() - REPEAT_WINDOW_DAYS * DAY_MS));
  let issues = back([]);
  let last: Rejected = 'check';
  let author: LetterAuthor | undefined;
  for (let attempt = 1; attempt <= OUTREACH_ATTEMPTS; attempt += 1) {
    const served: { by?: ServedBy } = {};
    const answer = await context.runtime.runTask(
      writeOutreachTask,
      { ...material, issues },
      {
        actor: OUTREACH_WRITER,
        correlationId,
        signal: context.signal,
        triedModels: order.triedModels,
        onServed: (by) => {
          served.by = by;
        },
      },
    );
    // Without the writer's provider, no second model can be told apart from it.
    if (served.by === undefined) throw new AiTaskError('unavailable', reviewOutreachTask.name);
    author = { ...served.by, taskVersion: writeOutreachTask.version };
    const checked = checkOutreachLetter(material, answer);
    if ('issues' in checked) {
      issues = back(checked.issues);
      last = 'check';
      continue;
    }
    const repeats = await context.database.outreach.letterRepeats(
      checked.letter,
      { since, except: order.letterId },
      OUTREACH_WRITER,
    );
    if (repeats.subject || repeats.opening) {
      issues = back([repeatIssues(repeats)]);
      last = 'repeat';
      continue;
    }
    const review = await context.runtime.runTask(
      reviewOutreachTask,
      { material, subject: checked.letter.subject, body: checked.letter.body },
      {
        actor: OUTREACH_WRITER,
        correlationId,
        signal: context.signal,
        avoidProviders: [author.provider],
      },
    );
    const kept = toReview(checked.letter, review);
    if (kept.passed) return { letter: checked.letter, author, attempts: attempt };
    issues = back([reviewIssues(kept)]);
    last = 'review';
  }
  return { rejected: last, author, attempts: OUTREACH_ATTEMPTS };
}

/** The facts of the letter, or `undefined` when its niche, area or name is not usable. */
function materialOf(candidate: DraftCandidate): OutreachMaterial | undefined {
  const niche = outreachNicheKey(candidate.niche);
  const area = outreachAreaKey(candidate.area);
  const company = candidate.business?.trim() ?? '';
  if (niche === undefined || area === undefined || company === '') return undefined;
  return outreachMaterial({
    company,
    niche,
    area,
    description: candidate.description ?? '',
    findings: candidate.findings,
    note: '',
    bookingLead: leadsWithBooking(candidate.code),
  });
}

type Drafted = 'drafted' | 'rejected' | { readonly stop: AgentStop };

/** One company: the letter, then — in one transaction — the draft, its text and the queue. */
async function draftFor(
  context: AgentContext,
  candidate: DraftCandidate,
  plan: { readonly seller: Actor; readonly dueOn: CalendarDay; readonly score: number },
): Promise<Drafted> {
  const { database } = context;
  const correlationId = `outreach-draft-${candidate.code}-v${String(candidate.version)}`;
  const entry = (outcome: AgentWorkOutcome, result: AgentWorkResult = {}) => ({
    agent: OUTREACH_WRITER.id,
    subjectType: 'company' as const,
    subjectId: candidate.companyId,
    subjectVersion: candidate.version,
    task: writeOutreachTask.name,
    taskVersion: writeOutreachTask.version,
    outcome,
    result,
    actorType: OUTREACH_WRITER.type,
    actorId: OUTREACH_WRITER.id,
    correlationId,
  });

  const material = materialOf(candidate);
  if (material === undefined) {
    await database.agentWork.record(entry('rejected', { reason: 'unusable' }));
    return 'rejected';
  }
  let written: Written;
  try {
    written = await writeLetter(context, {
      material,
      correlationId,
      rewriteReason: candidate.rewriteReason,
    });
  } catch (error) {
    if (!(error instanceof AiTaskError)) throw error;
    if (error.code === 'invalid_input') {
      await database.agentWork.record(entry('rejected', { reason: 'invalid_input' }));
      return 'rejected';
    }
    if (error.code === 'failed') {
      await database.agentWork.record(entry('failed'));
      return { stop: 'failed' };
    }
    return { stop: error.code };
  }
  if ('rejected' in written) {
    await database.agentWork.record(
      entry('rejected', { reason: written.rejected, attempts: written.attempts }),
    );
    return 'rejected';
  }

  const at = toTimestamp(new Date(context.now()));
  const id = outreachLetterIdSchema.parse(uuidv7());
  const stored = await database.transaction(
    async (scope) => {
      const company = await scope.repositories.companies.getById(candidate.companyId);
      // A person moved the company meanwhile: the letter is not drafted.
      if (company?.version !== candidate.version || company.status !== 'checked') {
        await scope.agentWork.record(entry('rejected', { reason: 'changed' }));
        return false;
      }
      await scope.repositories.outreachLetters.insert(
        draftLetter(
          {
            companyId: company.id,
            seller: plan.seller,
            kind: 'chain',
            step: 1,
            template: FIRST_LETTER_TEMPLATE,
            offerKind: material.offer,
            introVariant: introVariant(company.code),
            dueOn: plan.dueOn,
            score: plan.score,
          },
          { id, actor: OUTREACH_WRITER, at },
        ),
      );
      await scope.outreach.saveLetterText(id, written.letter, OUTREACH_WRITER, at);
      await scope.outreachVariants.recordFirst(id, written.author, OUTREACH_WRITER, at);
      // Code queues the company for its seller; the agent only wrote the words.
      await scope.repositories.companies.update(
        moveCompany(company, 'queued', { actor: OUTREACH_PLANNER, at }),
        OUTREACH_PLANNER,
      );
      await scope.agentWork.record(entry('done', { letter: id, attempts: written.attempts }));
      return true;
    },
    { correlationId },
  );
  return stored ? 'drafted' : 'rejected';
}

/**
 * The letters' writer (phase 44 part 2b, D-077, D-083, D-086): as many first letters as the
 * sellers' mailboxes will send on the next two letters' days (`draftPlan`), for the best companies
 * of the queue order (`rankCandidates`). The writer sees only a company's name, its site's
 * description and the robot's findings; code checks every letter, a model of another provider
 * checks it again, and a person reads and sends it.
 */
export function outreachWriterAgent(
  options: { readonly batchSize?: number | undefined } = {},
): AgentDefinition {
  return {
    key: OUTREACH_WRITER.id,
    actor: OUTREACH_WRITER,
    access: OUTREACH_WRITER_ACCESS,
    tasks: [writeOutreachTask, reviewOutreachTask],

    async run(context: AgentContext): Promise<AgentReport> {
      const { database, logger } = context;
      await assertAgentsRunning(database);
      if ((await activePrincipal(database, OUTREACH_WRITER)) === undefined) {
        return { outcome: 'no_access', processed: 0 };
      }
      const at = toTimestamp(new Date(context.now()));
      const plan = await draftPlan(database, at);
      const rooms = plan.sellers.map((room) => ({ seller: room.seller, left: room.wanted }));
      if (rooms.length === 0) return { outcome: 'idle', processed: 0 };
      const candidates = await database.outreach.draftCandidates(
        {
          agent: OUTREACH_WRITER.id,
          perNiche: CANDIDATES_PER_NICHE,
          robotVersion: LETTER_ROBOT_VERSION,
        },
        OUTREACH_WRITER,
      );
      if (candidates.length === 0) return { outcome: 'idle', processed: 0 };
      const stats = await database.outreach.replyStats(chainsFinishedBefore(at), OUTREACH_PLANNER);

      const batch = options.batchSize ?? DEFAULT_BATCH;
      let processed = 0;
      let drafted = 0;
      let stoppedBy: AgentStop | undefined;
      for (const { candidate, score } of rankCandidates(candidates, stats)) {
        if (processed >= batch || context.signal.aborted) break;
        // The seller with the most room left takes the next company.
        const room = rooms.reduce<(typeof rooms)[number] | undefined>(
          (best, item) =>
            item.left > 0 && (best === undefined || item.left > best.left) ? item : best,
          undefined,
        );
        if (room === undefined) break;
        const outcome = await draftFor(context, candidate, {
          seller: room.seller,
          dueOn: plan.dueOn,
          score,
        });
        if (typeof outcome === 'object') {
          stoppedBy = outcome.stop;
          if (outcome.stop === 'failed') processed += 1;
          break;
        }
        processed += 1;
        if (outcome === 'drafted') {
          drafted += 1;
          room.left -= 1;
        }
      }

      logger.info('outreach drafts', { drafted, processed, stopped_by: stoppedBy });
      return { outcome: 'done', processed, stoppedBy };
    },
  };
}
