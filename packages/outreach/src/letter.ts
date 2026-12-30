import { containsContactData } from '@roi-dealer/domain';
import { LINK, MONEY, NON_LATIN, numbersOf, wordCount } from './text-rules.js';

/*
 * The check of an outreach letter the model wrote (phase 44 part 2; ADR-0028, D-077, D-082):
 * English, a short honest subject, at most 100 words, no numbers the input does not give, no
 * money amounts, no intimidation or false urgency, no links or contacts in the first letter, no
 * invented clients, reviews or results. The offer with its price (D-105), the signature, the
 * postal address, the business-offer note and the way to stop letters are written by code
 * (`composeOutreach`), so the law's parts of a letter (CAN-SPAM) never depend on the model.
 */

export const OUTREACH_LIMITS = { subject: 60, bodyWords: 100 } as const;

/** What the model returns. */
export interface OutreachAnswer {
  readonly subject: string;
  readonly body: string;
}

/** The person who sends the letter from a work mailbox (ADR-0028: a person sends every letter). */
export interface OutreachSender {
  /** The employee's real name. */
  readonly name: string;
  readonly role: string;
  readonly company: string;
  /** A real postal address (CAN-SPAM). */
  readonly postalAddress: string;
  /**
   * The company's site as plain text, for example `aizone.pro` (D-095). The first letter carries no
   * links (D-086), so the site is signed only from the second letter on.
   */
  readonly site?: string | undefined;
}

export interface OutreachLetter {
  readonly subject: string;
  readonly text: string;
}

const REPLY_PREFIX = /^\s*(re|fwd?|fw)\s*:/i;

/** Threats instead of facts (D-073: no intimidation). */
const INTIMIDATION =
  /\blawsuits?\b|\bsu(e|ed|es|ing)\b|\bpenalt(y|ies)\b|\bfined\b|\bfines\b|\b(a|any|the|heavy|big|hefty)\s+fine\b|\billegal\b|\bviolat(e|es|ed|ion|ions)\b|\blegal action\b|\bhack(ed|ers?|ing)?\b|\b(steal|stolen)\b/i;
/** Pressure instead of a reason (D-073: no false urgency). */
const URGENCY =
  /\blimited time\b|\bact (now|fast|today)\b|\btoday only\b|\bhurry\b|\blast chance\b|\bexpir(e|es|ing)\b|\bonly \d+ (spots?|places?|left)\b|\bdeadline\b|\burgent(ly)?\b|\btoo late\b/i;
/** Proof we do not have yet: past clients, reviews, ratings, awards, guarantees. */
const FABRICATION: readonly (readonly [RegExp, string])[] = [
  [/\btestimonials?\b|\breviews? from\b|\b\d+\s*\+?\s*reviews?\b/i, 'reviews or testimonials'],
  [
    /\b(we|we've|we have)\s+(helped|worked with|served)\b|\bour (clients|customers)\b|\bcase stud(y|ies)\b/i,
    'past clients or cases',
  ],
  [/trusted by|as seen (on|in)|featured (in|on)/i, 'borrowed trust'],
  [/★|⭐|\b\d(\.\d)?\s*(\/\s*5|out of 5|stars?)\b|\b(top|highly|5-star)[- ]rated\b/i, 'ratings'],
  [/\baward/i, 'awards'],
  [/guarantee|risk[- ]free|money[- ]back/i, 'guarantees (the refund line is added by code)'],
  [/#\s?1\b|number one|best in (town|the city|class)/i, 'unbacked superlatives'],
];

/** How a first letter offers the pictures (D-105): the number is a word, as in the code's lines. */
const GIFT_PICTURES_NAMED = /\bfive\b[^.?!\n]{0,40}\bpictures\b/i;

export function namesGiftPictures(text: string): boolean {
  return GIFT_PICTURES_NAMED.test(text);
}

/** The code's lines after the body tell about the pictures, so the body has to offer them. */
export function giftIssues(body: string): string[] {
  return namesGiftPictures(body)
    ? []
    : ['body: end by offering to send the review and "five pictures", the number as a word'];
}

/** How the model hears of the rules that depend on what it writes. */
export interface TextRuleWords {
  readonly contacts: string;
  readonly money: string;
  readonly numbers: string;
  /** What the client wrote: an answer may repeat their own hard word («our site was hacked»). */
  readonly heard?: string | undefined;
}

const LETTER_WORDS: TextRuleWords = {
  contacts: 'no links, emails or phone numbers in the first letter',
  money: 'no money amounts (the offer line is added by code)',
  numbers: 'no numbers the findings do not give',
};

/** The rules every text of a letter or an answer follows, whoever writes it. */
export function textIssues(
  field: string,
  value: string,
  allowed: ReadonlySet<string>,
  words: TextRuleWords = LETTER_WORDS,
): string[] {
  const issues: string[] = [];
  if (NON_LATIN.test(value)) issues.push(`${field}: write in English`);
  if (LINK.test(value) || containsContactData(value)) issues.push(`${field}: ${words.contacts}`);
  if (MONEY.test(value)) issues.push(`${field}: ${words.money}`);
  const heard = words.heard ?? '';
  if (INTIMIDATION.test(value) && !INTIMIDATION.test(heard)) {
    issues.push(`${field}: no threats or intimidation`);
  }
  if (URGENCY.test(value) && !URGENCY.test(heard)) issues.push(`${field}: no false urgency`);
  for (const [pattern, what] of FABRICATION) {
    if (pattern.test(value)) issues.push(`${field}: no ${what}`);
  }
  for (const number of numbersOf(value)) {
    if (!allowed.has(number)) {
      issues.push(`${field}: ${words.numbers}`);
      break;
    }
  }
  return issues;
}

function bodyIssues(body: string, allowed: ReadonlySet<string>): string[] {
  const issues: string[] = [];
  if (body.length === 0) issues.push('body is empty');
  else if (wordCount(body) > OUTREACH_LIMITS.bodyWords) {
    issues.push(
      `body is ${String(wordCount(body))} words, at most ${String(OUTREACH_LIMITS.bodyWords)}`,
    );
  }
  return [...issues, ...textIssues('body', body, allowed)];
}

/**
 * The checked letter, or the issues to fix. `source` is the input text the letter's numbers may
 * come from — the counts of the findings (§2.13).
 */
export function checkOutreach(
  answer: OutreachAnswer,
  context: { readonly source: string },
): { readonly letter: OutreachAnswer } | { readonly issues: string[] } {
  const issues: string[] = [];
  const subject = answer.subject.trim();
  const body = answer.body.trim();
  if (subject.length === 0) issues.push('subject is empty');
  else if (subject.length > OUTREACH_LIMITS.subject) {
    issues.push(
      `subject is ${String(subject.length)} characters, at most ${String(OUTREACH_LIMITS.subject)}`,
    );
  }
  if (REPLY_PREFIX.test(subject)) issues.push('subject: no "Re:" or "Fwd:"');
  const allowed = numbersOf(context.source);
  issues.push(...textIssues('subject', subject, allowed), ...bodyIssues(body, allowed));
  if (issues.length > 0) return { issues: [...new Set(issues)] };
  return { letter: { subject, body } };
}

/**
 * The checked body of a later letter of the chain (D-086), or the issues to fix. A later letter is
 * an answer in the same thread, so it has no subject of its own.
 */
export function checkFollowUp(
  body: string,
  context: { readonly source: string },
): { readonly body: string } | { readonly issues: string[] } {
  const trimmed = body.trim();
  const issues = bodyIssues(trimmed, numbersOf(context.source));
  if (issues.length > 0) return { issues: [...new Set(issues)] };
  return { body: trimmed };
}

/** The way to stop letters and the business-offer note (CAN-SPAM). */
export function optOutLine(company: string): string {
  return `This is a business offer from ${company}. If you would rather not hear from us, reply "no" and we will not write to you again.`;
}

function signature(sender: OutreachSender, withSite: boolean): string {
  const site = withSite ? sender.site?.trim() : undefined;
  return [
    sender.name,
    `${sender.role}, ${sender.company}`,
    ...(site === undefined || site.length === 0 ? [] : [site]),
    sender.postalAddress,
  ].join('\n');
}

/**
 * The letter as the seller sends it: the model's words, then code's offer line, the signature, the
 * line to check a finding yourself (D-086) and the way to stop letters.
 */
export function composeOutreach(
  letter: OutreachAnswer,
  parts: {
    readonly offerLine: string;
    readonly sender: OutreachSender;
    readonly postscript?: string | undefined;
  },
): OutreachLetter {
  const { sender } = parts;
  const text = [
    letter.body.trim(),
    parts.offerLine,
    signature(sender, false),
    ...(parts.postscript === undefined ? [] : [parts.postscript]),
    optOutLine(sender.company),
  ].join('\n\n');
  return { subject: letter.subject.trim(), text };
}

/**
 * A later letter of the chain, sent as an answer in the same thread: no subject of its own. Its
 * signature carries the company's site (D-095).
 */
export function composeFollowUp(
  body: string,
  parts: { readonly offerLine?: string | undefined; readonly sender: OutreachSender },
): string {
  return [
    body.trim(),
    ...(parts.offerLine === undefined ? [] : [parts.offerLine]),
    signature(parts.sender, true),
    optOutLine(parts.sender.company),
  ].join('\n\n');
}

/**
 * An answer to a client who wrote to us, in the same thread: our letter with the way to stop
 * letters stands below it, so the answer does not repeat it.
 */
export function composeAnswer(body: string, sender: OutreachSender): string {
  return [body.trim(), signature(sender, true)].join('\n\n');
}
