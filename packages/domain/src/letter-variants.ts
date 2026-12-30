/*
 * «Спросить другую AI» (D-109): a person who does not like what an AI wrote asks another model for
 * the same work. The earlier variants stay until the letter leaves, and whose variant the person
 * took is a fact about the models: codes and numbers, never texts.
 */

/** Three models that did not help mean the model is not the problem: name the reason instead. */
export const ASKS_PER_LETTER = 3;

/** Why a press brought no new variant. */
export const VARIANT_FAILURES = [
  /** Every other model that passed the exam of the task has already written this letter. */
  'no_model',
  /** The AI limit of the day or the month. */
  'budget',
  /** A model wrote a letter, and the checks refused it. */
  'rejected',
  /** The model read the client's letter as a no: there is nothing to answer (step 2b-3c). */
  'refusal',
  /** No model answered. */
  'failed',
  /** The letter was sent or cancelled before the answer: nobody waits for it. */
  'closed',
] as const;
export type VariantFailure = (typeof VARIANT_FAILURES)[number];
