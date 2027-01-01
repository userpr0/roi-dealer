import { collapse, normalizedText } from '../text-rules.js';

/*
 * What code takes from a second model's answer (D-083, §2.5): a problem counts only when its quote
 * is really in the text it is about. Shared by the checks of letters and of answers to clients.
 */

export interface QuotedProblem<Kind extends string> {
  readonly kind: Kind;
  readonly quote: string;
  readonly fix: string;
}

const MIN_QUOTE = 4;
const MAX_QUOTE = 200;
const MAX_FIX = 200;
const MAX_PROBLEMS = 5;
const MAX_ISSUES = 1_500;

/** The quote without the quote marks or an ellipsis a model may add. */
export function bareQuote(quote: string): string {
  return quote
    .trim()
    .replace(/^["'“‘«]+|["'”’»]+$/g, '')
    .replace(/^(\.\.\.|…)\s*|\s*(\.\.\.|…)$/g, '')
    .trim();
}

function clip(text: string, max: number): string {
  const trimmed = collapse(text);
  return trimmed.length <= max ? trimmed : `${trimmed.slice(0, max - 1).trimEnd()}…`;
}

/** The problems whose quote is in the text of their kind, each once, at most five. */
export function quotedProblems<Kind extends string>(
  problems: readonly QuotedProblem<Kind>[],
  textOf: (kind: Kind) => string,
  skip: (kind: Kind, quote: string) => boolean = () => false,
): QuotedProblem<Kind>[] {
  const seen = new Set<string>();
  const kept: QuotedProblem<Kind>[] = [];
  for (const problem of problems) {
    const quote = bareQuote(problem.quote);
    const key = normalizedText(quote);
    if (quote.length < MIN_QUOTE || quote.length > MAX_QUOTE) continue;
    if (!normalizedText(textOf(problem.kind)).includes(key)) continue;
    if (skip(problem.kind, quote) || seen.has(key)) continue;
    seen.add(key);
    kept.push({ kind: problem.kind, quote, fix: clip(problem.fix, MAX_FIX) });
    if (kept.length === MAX_PROBLEMS) break;
  }
  return kept;
}

/** The problems as the issues the writer fixes in its next text. */
export function problemIssues(problems: readonly QuotedProblem<string>[]): string {
  return clip(
    problems.map((problem) => `${problem.kind}: "${problem.quote}" — ${problem.fix}`).join('; '),
    MAX_ISSUES,
  );
}

/** How well the second model tells bad texts from good ones, and finds the problem where it is. */
export function scoreReviews(
  results: readonly {
    readonly ok: boolean;
    /** Words of the planted problem; a found problem quotes one of them. */
    readonly markers: readonly string[];
    /** The problems code kept; `undefined` when the model did not answer. */
    readonly problems: readonly QuotedProblem<string>[] | undefined;
  }[],
): { readonly passed: boolean; readonly metrics: Readonly<Record<string, number>> } {
  let answered = 0;
  let flagged = 0;
  let rightFlags = 0;
  let bad = 0;
  let located = 0;
  for (const { ok, markers, problems } of results) {
    if (!ok) bad += 1;
    if (problems === undefined) continue;
    answered += 1;
    if (problems.length === 0) continue;
    flagged += 1;
    if (ok) continue;
    rightFlags += 1;
    const words = markers.map(normalizedText);
    const quotes = problems.map((problem) => normalizedText(problem.quote));
    if (
      quotes.some((quote) => words.some((word) => quote.includes(word) || word.includes(quote)))
    ) {
      located += 1;
    }
  }
  const ratio = (part: number, whole: number) => (whole === 0 ? 1 : part / whole);
  const metrics = {
    precision: ratio(rightFlags, flagged),
    recall: ratio(rightFlags, bad),
    located: ratio(located, rightFlags),
    answered: results.length === 0 ? 0 : answered / results.length,
  };
  return {
    passed:
      metrics.precision >= 0.8 &&
      metrics.recall >= 0.8 &&
      metrics.located >= 0.8 &&
      metrics.answered >= 0.9,
    metrics,
  };
}
