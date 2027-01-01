import type { AiTaskError } from '@roi-dealer/ai-runtime';
import type { AgentStop } from '@roi-dealer/database';
import {
  toTimestamp,
  type Actor,
  type SiteReviewFailure,
  type Timestamp,
  type VariantFailure,
} from '@roi-dealer/domain';
import {
  activePrincipal,
  assertAgentsRunning,
  type AgentContext,
  type AgentReport,
} from '../agent.js';
import { isPaused } from '../runner.js';

/*
 * The presses a person waits for in the bot (D-109): another variant of a letter, the draft of an
 * answer to a client. Each press gets one answer — a text, or why there is none.
 */

/** Presses answered in one run: a person waits for each of them. */
export const PRESS_BATCH = 5;
const MAX_ISSUES = 1_500;

/** What became of a press; «later» when the worker stops: the press waits for its next start. */
export type Answered =
  | 'written'
  | 'later'
  | {
      readonly failure: VariantFailure | SiteReviewFailure;
    };

/** What was wrong with the last version, in one line short enough for the task's input. */
export function joinIssues(issues: readonly string[]): string {
  const line = issues.join('; ').trim().replace(/\s+/g, ' ');
  return line.length <= MAX_ISSUES ? line : `${line.slice(0, MAX_ISSUES - 1).trimEnd()}…`;
}

/** Why no model wrote a text: no other model left, the AI limit, or nobody answered. */
export function pressFailure(
  error: AiTaskError,
  writerTask: string,
): VariantFailure & SiteReviewFailure {
  if (error.code === 'budget') return 'budget';
  // The second model may be missing too: only the writer's own absence means «no other model».
  return error.code === 'unavailable' && error.task === writerTask ? 'no_model' : 'failed';
}

export interface Presses<Request> {
  /** The agent that answers. */
  readonly actor: Actor;
  /** Its line in the log. */
  readonly name: string;
  /** The presses that wait, at most `PRESS_BATCH`. */
  readonly waiting: () => Promise<readonly Request[]>;
  readonly answer: (request: Request) => Promise<Answered>;
  /** Closes a press that broke the run, so that it never comes back every few seconds. */
  readonly failed: (requestId: number, at: Timestamp) => Promise<void>;
}

/** One run: every press that waits, the oldest first. */
export async function answerPresses<Request extends { readonly id: number }>(
  { database, logger, now, signal }: AgentContext,
  { actor, name, waiting, answer, failed }: Presses<Request>,
): Promise<AgentReport> {
  await assertAgentsRunning(database);
  if ((await activePrincipal(database, actor)) === undefined) {
    return { outcome: 'no_access', processed: 0 };
  }
  const requests = await waiting();
  if (requests.length === 0) return { outcome: 'idle', processed: 0 };
  let processed = 0;
  let written = 0;
  let stoppedBy: AgentStop | undefined;
  for (const request of requests) {
    if (signal.aborted) break;
    let answered: Answered;
    try {
      answered = await answer(request);
    } catch (error) {
      // The run fails and is journaled so, but one bad press never comes back every few seconds.
      if (!isPaused(error)) {
        const at = toTimestamp(new Date(now()));
        await failed(request.id, at);
      }
      throw error;
    }
    if (answered === 'later') break;
    processed += 1;
    if (answered === 'written') written += 1;
    else if (answered.failure === 'budget') stoppedBy = 'budget';
  }
  logger.info(name, { written, processed, stopped_by: stoppedBy });
  return { outcome: 'done', processed, stoppedBy };
}
