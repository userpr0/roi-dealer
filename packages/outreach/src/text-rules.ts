/*
 * Plain-pattern rules shared by the checks of what the models write for outreach (phase 44
 * part 2): the site description and the letter. Code decides with them; the models only propose.
 */

/** Letters of scripts other than Latin: the letters and descriptions are in English. */
export const NON_LATIN =
  /[\u0400-\u04FF\u0590-\u05FF\u0600-\u06FF\u3040-\u30FF\u4E00-\u9FFF\uAC00-\uD7AF]/;
export const LINK =
  /https?:\/\/|www\.|\b[a-z0-9-]+\.(com|io|ai|net|org|co|app|dev|us|biz|pro|info)\b/i;
export const MONEY = /\$\s?\d|\b\d[\d,]*(\.\d+)?\s?(usd|dollars?|bucks)\b/i;
const NUMBER = /\d+(?:[.,]\d+)?/g;
/** "24/7" is a way of speaking, not a claim. */
const ALWAYS = /\b24\s*\/\s*7\b/g;

/** Spaces collapsed, ends trimmed. */
export function collapse(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

export function wordCount(text: string): number {
  return text.trim().split(/\s+/).filter(Boolean).length;
}

/** The numbers written in a text, `1,5` read as `1.5`; "24/7" is not a number. */
export function numbersOf(text: string): Set<string> {
  return new Set(
    [...text.replace(ALWAYS, ' ').matchAll(NUMBER)].map((match) => match[0].replace(',', '.')),
  );
}

/** Whether every number of `text` is also written in `source` (§2.13: no invented numbers). */
export function numbersFrom(text: string, source: string): boolean {
  const allowed = numbersOf(source);
  return [...numbersOf(text)].every((number) => allowed.has(number));
}

/** Lower case, typographic quotes made plain, spaces collapsed: for finding quotes in a text. */
export function normalizedText(text: string): string {
  return collapse(text.toLowerCase().replace(/[‘’]/g, "'").replace(/[“”]/g, '"'));
}

/** Whether `text` names `key` at the start of a word, case aside (`clean` → "Cleaning"). */
export function mentions(text: string, key: string): boolean {
  const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(?<![a-z0-9])${escaped}`, 'i').test(text);
}

/** Whether `text` names `word` as a whole word or phrase, case aside. */
export function namesWord(text: string, word: string): boolean {
  const escaped = word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(?<![a-z0-9])${escaped}(?![a-z0-9])`, 'i').test(text);
}
