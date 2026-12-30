import { AiTaskError } from '@roi-dealer/ai-runtime';
import type { AgentStop, Database, LetterAuthor, VariantRequest } from '@roi-dealer/database';
import {
  outreachAreaKey,
  outreachNicheKey,
  toTimestamp,
  type VariantFailure,
} from '@roi-dealer/domain';
import {
  outreachMaterial,
  reviewOutreachTask,
  writeOutreachTask,
  type OutreachMaterial,
} from '@roi-dealer/outreach';
import {
  activePrincipal,
  assertAgentsRunning,
  type AgentContext,
  type AgentDefinition,
  type AgentReport,
} from '../agent.js';
import { agentMayRun, isPaused } from '../runner.js';
import { OUTREACH_WRITER, OUTREACH_WRITER_ACCESS, writeLetter, type Written } from './writer.js';

/** Presses answered in one run: a person waits for each of them. */
const BATCH = 5;

/**
 * Whether anybody waits for another model's letter and the writer may answer: the scheduler asks
 * before every run. While the writer is stopped or has no access, the press waits and the journal
 * of runs stays quiet.
 */
export async function letterAsked(database: Database): Promise<boolean> {
  if (!(await database.outreachVariants.anyAsked())) return false;
  return agentMayRun(database, { key: OUTREACH_WRITER.id, actor: OUTREACH_WRITER });
}

/**
 * The facts of the letter as the first model had them. The kind stored with the letter keeps its
 * offer (D-100), as the bot does when it composes the letter.
 */
function materialOf(request: VariantRequest): OutreachMaterial | undefined {
  const niche = outreachNicheKey(request.niche);
  const area = outreachAreaKey(request.area);
  const company = request.business?.trim() ?? '';
  if (niche === undefined || area === undefined || company === '') return undefined;
  return outreachMaterial({
    company,
    niche,
    area,
    description: request.description ?? '',
    findings: request.findings,
    note: '',
    bookingLead: request.offerKind === 'booking',
  });
}

/** Why no model wrote a letter: no other model left, the AI limit, or nobody answered. */
function failureOf(error: AiTaskError): VariantFailure {
  if (error.code === 'budget') return 'budget';
  // The second model may be missing too: only the writer's own absence means «no other model».
  return error.code === 'unavailable' && error.task === writeOutreachTask.name
    ? 'no_model'
    : 'failed';
}

type Answered = 'written' | { readonly failure: VariantFailure };

/** One press: another model writes the letter, the same checks decide, and the answer is stored. */
async function answer(context: AgentContext, request: VariantRequest): Promise<Answered | 'later'> {
  const variants = context.database.outreachVariants;
  const at = () => toTimestamp(new Date(context.now()));
  const failed = async (failure: VariantFailure, author?: LetterAuthor): Promise<Answered> => {
    await variants.failed(request.id, failure, author, OUTREACH_WRITER, at());
    return { failure };
  };

  if (!request.open) return failed('closed');
  const material = materialOf(request);
  if (material === undefined) return failed('failed');
  let written: Written;
  try {
    written = await writeLetter(context, {
      material,
      correlationId: `outreach-variant-${String(request.id)}`,
      letterId: request.letterId,
      triedModels: request.tried,
    });
  } catch (error) {
    if (!(error instanceof AiTaskError)) throw error;
    // The worker is stopping: the press waits for its next start.
    if (context.signal.aborted) return 'later';
    return failed(failureOf(error));
  }
  if ('rejected' in written) {
    return failed(written.author === undefined ? 'failed' : 'rejected', written.author);
  }
  const { author, letter } = written;
  const number = await context.database.transaction(
    (scope) =>
      scope.outreachVariants.written(request.id, { author, text: letter }, OUTREACH_WRITER, at()),
    { correlationId: `outreach-variant-${String(request.id)}` },
  );
  return number === undefined ? { failure: 'closed' } : 'written';
}

/**
 * Answers «Спросить другую AI» (D-109): the letters' writer under the same name, access and switch,
 * with a model that has not written this letter — of another company first. The code and the model
 * of another provider check the variant like any letter; a person takes one of them.
 */
export function letterVariantsAgent(): AgentDefinition {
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
      const requests = await database.outreachVariants.asked(BATCH, OUTREACH_WRITER);
      if (requests.length === 0) return { outcome: 'idle', processed: 0 };
      let processed = 0;
      let written = 0;
      let stoppedBy: AgentStop | undefined;
      for (const request of requests) {
        if (context.signal.aborted) break;
        let answered: Awaited<ReturnType<typeof answer>>;
        try {
          answered = await answer(context, request);
        } catch (error) {
          // The run fails and is journaled so, but one bad press never comes back every few seconds.
          if (!isPaused(error)) {
            const at = toTimestamp(new Date(context.now()));
            const { outreachVariants } = database;
            await outreachVariants.failed(request.id, 'failed', undefined, OUTREACH_WRITER, at);
          }
          throw error;
        }
        if (answered === 'later') break;
        processed += 1;
        if (answered === 'written') written += 1;
        else if (answered.failure === 'budget') stoppedBy = 'budget';
      }
      logger.info('letter variants', { written, processed, stopped_by: stoppedBy });
      return { outcome: 'done', processed, stoppedBy };
    },
  };
}
