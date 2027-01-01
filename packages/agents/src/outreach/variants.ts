import { AiTaskError } from '@roi-dealer/ai-runtime';
import type { Database, FailedPress, VariantRequest } from '@roi-dealer/database';
import { outreachAreaKey, outreachNicheKey, toTimestamp } from '@roi-dealer/domain';
import {
  outreachMaterial,
  reviewOutreachTask,
  writeOutreachTask,
  type OutreachMaterial,
} from '@roi-dealer/outreach';
import type { AgentContext, AgentDefinition } from '../agent.js';
import { agentMayRun } from '../runner.js';
import { answerPresses, PRESS_BATCH, pressFailure, type Answered } from './presses.js';
import { OUTREACH_WRITER, OUTREACH_WRITER_ACCESS, writeLetter, type Written } from './writer.js';

/**
 * Whether anybody waits for another model's letter and the writer may answer: the scheduler asks
 * before every run. While the writer is stopped or has no access, the press waits and the journal
 * of runs stays quiet.
 */
export async function letterAsked(database: Database): Promise<boolean> {
  if (!(await database.outreachVariants.anyAsked('chain'))) return false;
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

/** One press: another model writes the letter, the same checks decide, and the answer is stored. */
async function answer(context: AgentContext, request: VariantRequest): Promise<Answered> {
  const variants = context.database.outreachVariants;
  const at = () => toTimestamp(new Date(context.now()));
  const failed = async (result: FailedPress): Promise<Answered> => {
    await variants.failed(request.id, result, OUTREACH_WRITER, at());
    return { failure: result.failure };
  };

  if (!request.open) return failed({ failure: 'closed' });
  const material = materialOf(request);
  if (material === undefined) return failed({ failure: 'failed' });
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
    if (context.signal.aborted) return 'later';
    return failed({ failure: pressFailure(error, writeOutreachTask.name) });
  }
  if ('rejected' in written) {
    const { author } = written;
    return failed({ failure: author === undefined ? 'failed' : 'rejected', author });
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

    run: (context) =>
      answerPresses(context, {
        actor: OUTREACH_WRITER,
        name: 'letter variants',
        waiting: () => context.database.outreachVariants.asked(PRESS_BATCH, OUTREACH_WRITER),
        answer: (request) => answer(context, request),
        failed: (id, at) =>
          context.database.outreachVariants.failed(id, { failure: 'failed' }, OUTREACH_WRITER, at),
      }),
  };
}
