import { AiTaskError, type ServedBy } from '@roi-dealer/ai-runtime';
import type { Database, FailedPress, LetterAuthor, ReplyRequest } from '@roi-dealer/database';
import { toTimestamp, type Actor, type NewPrincipal, type ReplyIntent } from '@roi-dealer/domain';
import {
  checkReply,
  draftReplyTask,
  replyBody,
  replyNiche,
  replyReviewIssues,
  reviewReplyInput,
  reviewReplyTask,
  toReplyReview,
  type ReplyContext,
  type ReplyDraft,
} from '@roi-dealer/outreach';
import type { AgentContext, AgentDefinition } from '../agent.js';
import { agentMayRun, agentSwitchedOn } from '../runner.js';
import { answerPresses, joinIssues, PRESS_BATCH, pressFailure, type Answered } from './presses.js';

/** The agent identity answers to clients are drafted as (step 2b-3c): granted in /decisions. */
export const REPLY_WRITER: Actor = { type: 'agent', id: 'reply-writer' };

export const REPLY_WRITER_ACCESS: NewPrincipal = {
  actor: REPLY_WRITER,
  displayName: 'Черновики ответов клиентам',
  purpose:
    'Готовит черновик ответа компании, которая написала нам в ответ (фаза 44): читает только ' +
    'текст, который вставил продавец, — почта, телефоны и ссылки из него убраны. Цены, сроки и ' +
    'условия ставит код из прайса. Черновик проверяют код и модель другого провайдера, ' +
    'отправляет человек. Текст клиента и черновик удаляются после ответа, самое позднее за ' +
    'сутки. AI — в пределах 5 % дневной квоты.',
};

/** A draft and at most two rewrites: for the code's issues or the second model's problems. */
export const REPLY_ATTEMPTS = 3;

/**
 * Whether the writer has anything to do: a person waits for a draft and the writer may work, or it
 * has not asked for its access yet — the request stands in /decisions before the first client
 * writes back. While it is stopped, a press waits and the journal of runs stays quiet.
 */
export async function replyAsked(database: Database): Promise<boolean> {
  const agent = { key: REPLY_WRITER.id, actor: REPLY_WRITER };
  if ((await database.repositories.principals.getByActor(REPLY_WRITER)) === undefined) {
    return agentSwitchedOn(database, agent.key);
  }
  return (await database.outreachVariants.anyAsked('answer')) && agentMayRun(database, agent);
}

/** The author is the model of the last answer: whose draft was kept, or refused. */
type WrittenReply =
  | { readonly reply: ReplyDraft; readonly author: LetterAuthor }
  /** The client said no: there is nothing to answer. */
  | { readonly refusal: ReplyIntent; readonly author: LetterAuthor }
  | { readonly rejected: LetterAuthor };

/**
 * The answer to one client (D-086): the model reads the client's words, names what they mean and
 * chooses the ready lines, code checks the rest, then a model of another provider; an issue of
 * either sends the draft back to the writer.
 */
async function writeReply(
  context: AgentContext,
  request: ReplyRequest,
  letter: string,
  correlationId: string,
): Promise<WrittenReply> {
  const { code, offerKind } = request;
  const about: ReplyContext = { companyCode: code, offerKind };
  const options = { actor: REPLY_WRITER, correlationId, signal: context.signal };
  let issues = '';
  for (let attempt = 1; ; attempt += 1) {
    const served: { by?: ServedBy } = {};
    const answer = await context.runtime.runTask(
      draftReplyTask,
      { letter, code, niche: replyNiche(request.niche), offer: offerKind, issues },
      {
        ...options,
        triedModels: request.tried,
        onServed: (by) => {
          served.by = by;
        },
      },
    );
    // Without the writer's provider, no second model can be told apart from it.
    if (served.by === undefined) throw new AiTaskError('unavailable', reviewReplyTask.name);
    const author: LetterAuthor = { ...served.by, taskVersion: draftReplyTask.version };
    const checked = checkReply(answer, { letter });
    if ('refusal' in checked) return { refusal: checked.refusal, author };
    if ('reply' in checked) {
      const reviewed = reviewReplyInput(letter, checked.reply, about);
      const review = await context.runtime.runTask(reviewReplyTask, reviewed, {
        ...options,
        avoidProviders: [author.provider],
      });
      const problems = toReplyReview(reviewed, review);
      if (problems.length === 0) return { reply: checked.reply, author };
      issues = joinIssues([replyReviewIssues(problems)]);
    } else {
      issues = joinIssues(checked.issues);
    }
    if (attempt >= REPLY_ATTEMPTS) return { rejected: author };
  }
}

/** One press: a model drafts the answer, the checks decide, and the draft waits for the seller. */
async function answerClient(context: AgentContext, request: ReplyRequest): Promise<Answered> {
  const { database } = context;
  const correlationId = `outreach-reply-${String(request.id)}`;
  const at = () => toTimestamp(new Date(context.now()));
  const failed = async (result: FailedPress): Promise<Answered> => {
    await database.outreachVariants.failed(request.id, result, REPLY_WRITER, at());
    return { failure: result.failure };
  };

  if (request.letter === undefined) return failed({ failure: 'closed' });
  let written: WrittenReply;
  try {
    written = await writeReply(context, request, request.letter, correlationId);
  } catch (error) {
    if (!(error instanceof AiTaskError)) throw error;
    if (context.signal.aborted) return 'later';
    return failed({ failure: pressFailure(error, draftReplyTask.name) });
  }
  if ('rejected' in written) return failed({ failure: 'rejected', author: written.rejected });
  const { author } = written;
  if ('refusal' in written) {
    return failed({ failure: 'refusal', author, intent: written.refusal });
  }
  const { reply } = written;
  const text = {
    body: replyBody(reply, { companyCode: request.code, offerKind: request.offerKind }),
    note: { intent: reply.intent, topics: [...reply.topics], unknown: [...reply.unknown] },
  };
  const number = await database.transaction(
    (scope) => scope.outreachVariants.written(request.id, { author, text }, REPLY_WRITER, at()),
    { correlationId },
  );
  return number === undefined ? { failure: 'closed' } : 'written';
}

/**
 * Drafts the answers to clients who wrote back (phase 44 part 2b, step 2b-3c; D-086, D-109): the
 * first draft and every press of «Спросить другую AI». It gets the client's words without contacts,
 * the company's niche and the offer of the letter — never a name, an address or a site; prices and
 * terms are the ready lines of `REPLY_KNOWLEDGE`. A person edits the draft and sends it.
 */
export function replyWriterAgent(): AgentDefinition {
  return {
    key: REPLY_WRITER.id,
    actor: REPLY_WRITER,
    access: REPLY_WRITER_ACCESS,
    tasks: [draftReplyTask, reviewReplyTask],

    run: (context) =>
      answerPresses(context, {
        actor: REPLY_WRITER,
        name: 'reply drafts',
        waiting: () =>
          context.database.outreachReplies.asked(
            PRESS_BATCH,
            REPLY_WRITER,
            toTimestamp(new Date(context.now())),
          ),
        answer: (request) => answerClient(context, request),
        failed: (id, at) =>
          context.database.outreachVariants.failed(id, { failure: 'failed' }, REPLY_WRITER, at),
      }),
  };
}
