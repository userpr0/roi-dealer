import { rateHigherProbability } from './stopping.js';

/*
 * One improvement a week (D-117): what people correct most in the work of AI, and whether a new
 * version of its instructions is better than the one before. Too little data is «early», never a
 * guess (§2.13). Nothing changes by itself: the owner decides.
 */

/** So many letters corrected for one reason make it the change of the week. */
export const CHANGE_MIN_CASES = 10;
/** Versions are compared by corrections after so many letters of each: about a week of work. */
export const CORRECTIONS_MIN_LETTERS = 50;
/** A task may go to the model people choose after so many choices (D-109). */
export const MODEL_MIN_CHOICES = 30;
/** From this probability a version is called better or worse; below it the difference may be chance. */
export const VERSION_CONFIDENCE = 0.8;

/** `count` of `total`. */
export interface Share {
  readonly count: number;
  readonly total: number;
}

export type VersionVerdict =
  | { readonly state: 'early' }
  | {
      readonly state: 'better' | 'worse' | 'unclear';
      /** How likely the verdict is; of an unclear one — that the newer version is better, 0–1. */
      readonly probability: number;
    };

/** The newer version against the one before it: more answers are better, fewer corrections too. */
export function versionVerdict(
  before: Share,
  after: Share,
  { least, better }: { readonly least: number; readonly better: 'higher' | 'lower' },
): VersionVerdict {
  if (before.total < least || after.total < least) return { state: 'early' };
  const higher = rateHigherProbability(
    { successes: after.count, trials: after.total },
    { successes: before.count, trials: before.total },
  );
  const probability = better === 'higher' ? higher : 1 - higher;
  if (probability >= VERSION_CONFIDENCE) return { state: 'better', probability };
  if (probability <= 1 - VERSION_CONFIDENCE) {
    return { state: 'worse', probability: 1 - probability };
  }
  return { state: 'unclear', probability };
}
