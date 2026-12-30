import type { AiProvider } from '@roi-dealer/database';

/** `bulk` — high-volume extraction; `strong` — judgement (scores, decisions to propose). */
export const TASK_TIERS = ['bulk', 'strong'] as const;
export type TaskTier = (typeof TASK_TIERS)[number];

/** What a model can do and what it costs (D-012: routing on a capability registry). */
export interface ModelSpec {
  readonly id: string;
  readonly provider: AiProvider;
  readonly tier: TaskTier;
  /** Micro-USD per 1M input / output tokens. */
  readonly inputMicroUsdPerMTok: number;
  readonly outputMicroUsdPerMTok: number;
  readonly contextTokens: number;
  readonly structuredOutput: boolean;
  /** Where the price comes from and when it was checked. */
  readonly priceSource: string;
  readonly checkedOn: string;
  /** The passport (09b, ADR-0014): what the model can do and on what terms. */
  readonly passport: ModelPassport;
  /**
   * `standing` — admitted by ADR-0006 / D-021; `candidate` — runs only on evals until the owner
   * admits it in /models.
   */
  readonly admission: ModelAdmission;
}

export const MODALITIES = [
  'text',
  'image_in',
  'video_in',
  'audio_in',
  'image_out',
  'audio_out',
] as const;
export type Modality = (typeof MODALITIES)[number];

export const MODEL_ADMISSIONS = ['standing', 'candidate'] as const;
export type ModelAdmission = (typeof MODEL_ADMISSIONS)[number];

/** A passport field the model scout has not confirmed on the provider's official page yet. */
export const NOT_CHECKED = 'not_checked';

export interface ModelPassport {
  readonly modalities: readonly Modality[];
  /** Whether the provider may use our requests to train its models on this plan. */
  readonly dataUse: 'no_training' | 'may_train' | typeof NOT_CHECKED;
  /** Who holds the rights to what the model returns. */
  readonly outputRights: 'customer' | 'restricted' | typeof NOT_CHECKED;
  /** The date the provider retires the model, when announced (YYYY-MM-DD). */
  readonly retiresOn?: string | undefined;
  /** Where the passport comes from and when it was checked. */
  readonly source: string;
  readonly checkedOn: string;
}

const USD = 1_000_000;

/**
 * The models each tier may use (ADR-0006, D-021). The order of a task's calls comes from its
 * evals (`routingOrder`); this order only breaks ties. The worker confirms each id with the
 * provider's model list at start; a model the provider does not list is not used.
 */
export const MODEL_REGISTRY: readonly ModelSpec[] = [
  {
    id: 'claude-haiku-5-5',
    provider: 'anthropic',
    tier: 'bulk',
    inputMicroUsdPerMTok: 0.1 * USD,
    outputMicroUsdPerMTok: 0.5 * USD,
    contextTokens: 1_000_000,
    structuredOutput: true,
    priceSource: 'Claude API reference (prompts up to 100K tokens)',
    checkedOn: '2026-10-18',
    passport: {
      modalities: ['text', 'image_in'],
      dataUse: NOT_CHECKED,
      outputRights: NOT_CHECKED,
      source: 'Provider model overview (inputs); terms to be confirmed by model-scout',
      checkedOn: '2026-11-04',
    },
    admission: 'standing',
  },
  {
    id: 'gemini-3.1-flash-lite',
    provider: 'google',
    tier: 'bulk',
    inputMicroUsdPerMTok: 0.25 * USD,
    // Thinking tokens are billed as output.
    outputMicroUsdPerMTok: 1.5 * USD,
    contextTokens: 1_000_000,
    structuredOutput: true,
    priceSource: 'Gemini API pricing page (paid tier, text); confirmed by the model list',
    checkedOn: '2026-10-18',
    passport: {
      modalities: ['text', 'image_in', 'video_in', 'audio_in'],
      dataUse: NOT_CHECKED,
      outputRights: NOT_CHECKED,
      source: 'Provider model overview (inputs); terms to be confirmed by model-scout',
      checkedOn: '2026-11-04',
    },
    admission: 'standing',
  },
  {
    id: 'gpt-5.4-mini',
    provider: 'openai',
    tier: 'bulk',
    inputMicroUsdPerMTok: 0.75 * USD,
    outputMicroUsdPerMTok: 4.5 * USD,
    contextTokens: 400_000,
    structuredOutput: true,
    priceSource: 'Third-party price tables (June and October 2026); confirmed by the model list',
    checkedOn: '2026-10-18',
    passport: {
      modalities: ['text', 'image_in'],
      dataUse: NOT_CHECKED,
      outputRights: NOT_CHECKED,
      source: 'Provider model overview (inputs); terms to be confirmed by model-scout',
      checkedOn: '2026-11-04',
    },
    admission: 'standing',
  },
  {
    id: 'claude-opus-5-5',
    provider: 'anthropic',
    tier: 'strong',
    inputMicroUsdPerMTok: 4 * USD,
    outputMicroUsdPerMTok: 20 * USD,
    contextTokens: 1_000_000,
    structuredOutput: true,
    priceSource: 'Claude API reference',
    checkedOn: '2026-10-18',
    passport: {
      modalities: ['text', 'image_in'],
      dataUse: NOT_CHECKED,
      outputRights: NOT_CHECKED,
      source: 'Provider model overview (inputs); terms to be confirmed by model-scout',
      checkedOn: '2026-11-04',
    },
    admission: 'standing',
  },
  // PHASE 11 (ADR-0006): strong models of the other providers, so judgement runs with any key.
  {
    id: 'gpt-5.5',
    provider: 'openai',
    tier: 'strong',
    inputMicroUsdPerMTok: 5 * USD,
    // Reasoning tokens are billed as output.
    outputMicroUsdPerMTok: 30 * USD,
    contextTokens: 1_000_000,
    structuredOutput: true,
    priceSource: 'Third-party price tables (June and August 2026); confirmed by the model list',
    checkedOn: '2026-10-19',
    passport: {
      modalities: ['text', 'image_in'],
      dataUse: NOT_CHECKED,
      outputRights: NOT_CHECKED,
      source: 'Provider model overview (inputs); terms to be confirmed by model-scout',
      checkedOn: '2026-11-04',
    },
    admission: 'standing',
  },
  {
    id: 'gemini-3.1-pro-preview',
    provider: 'google',
    tier: 'strong',
    // Sources differ ($2/$12 and $2.50/$15): the higher price keeps the budget safe.
    inputMicroUsdPerMTok: 2.5 * USD,
    // Thinking tokens are billed as output.
    outputMicroUsdPerMTok: 15 * USD,
    contextTokens: 1_000_000,
    structuredOutput: true,
    priceSource: 'Third-party price tables (July and September 2026, higher of the two)',
    checkedOn: '2026-10-19',
    passport: {
      modalities: ['text', 'image_in', 'video_in', 'audio_in'],
      dataUse: NOT_CHECKED,
      outputRights: NOT_CHECKED,
      source: 'Provider model overview (inputs); terms to be confirmed by model-scout',
      checkedOn: '2026-11-04',
    },
    admission: 'standing',
  },
];

/** Cost of one call in micro-USD, rounded up. */
export function callCostMicroUsd(
  model: Pick<ModelSpec, 'inputMicroUsdPerMTok' | 'outputMicroUsdPerMTok'>,
  inputTokens: number,
  outputTokens: number,
): number {
  return Math.ceil(
    (inputTokens * model.inputMicroUsdPerMTok + outputTokens * model.outputMicroUsdPerMTok) /
      1_000_000,
  );
}

/**
 * A model's name for people: `claude-haiku-5-5` → «Claude Haiku 5.5», `gpt-5.4-mini` →
 * «GPT-5.4 mini», `gemini-3.1-flash-lite` → «Gemini 3.1 Flash-Lite».
 */
export function modelName(id: string): string {
  const [family = '', ...parts] = id.split('-');
  const words: string[] = [];
  for (const part of parts) {
    const last = words.at(-1);
    // Some ids write a version as two numbers: `5-5`.
    if (last !== undefined && /^\d+$/.test(last) && /^\d{1,2}$/.test(part)) {
      words[words.length - 1] = `${last}.${part}`;
    } else words.push(part);
  }
  if (family === 'gpt') return `GPT-${words.join(' ')}`;
  return [family, ...words]
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(' ')
    .replace('Flash Lite', 'Flash-Lite');
}

/** A model id as a knowledge tag (`gpt-5.4-mini` → `gpt-5-4-mini`). */
export function modelTag(id: string): string {
  return `model-${id.toLowerCase().replace(/[^a-z0-9_-]/g, '-')}`.slice(0, 40);
}
