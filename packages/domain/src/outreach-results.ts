import type { CompanyStatus } from './entities/company.js';
import { rateHigherProbability } from './stopping.js';

/*
 * What comes of the letters to companies (phase 44 part 2b, step 2b-3b; D-086, D-100): what a
 * company answered and why a person changed a letter — codes of short lists, never the words of
 * either; which of the two reasons to write gets more answers; and the keys that show a repeated
 * letter. All of it is code, never AI (§2.13).
 */

/** What a seller marks after an answer. A returned letter is the status of the letter itself. */
export const OUTREACH_OUTCOMES = [
  'replied',
  'not_interested',
  'stop',
  'complaint',
  'deal',
] as const;
export type OutreachOutcome = (typeof OUTREACH_OUTCOMES)[number];

/** Where each outcome takes the company; any of them stops its chain of letters. */
export const COMPANY_AFTER_OUTCOME: Readonly<Record<OutreachOutcome, CompanyStatus>> = {
  replied: 'replied',
  not_interested: 'lost',
  stop: 'do_not_contact',
  complaint: 'do_not_contact',
  deal: 'won',
};

/** The answers that count as interest: a question about the offer, or a deal. */
export const INTERESTED_OUTCOMES: readonly OutreachOutcome[] = ['replied', 'deal'];

/** Why a person changed a letter before sending it: a code, never text. */
export const EDIT_REASONS = [
  'facts',
  'tone',
  'language',
  'generic',
  'offer',
  'length',
  'other',
] as const;
export type EditReason = (typeof EDIT_REASONS)[number];

/** The person's own words, or a new letter from the writer. */
export const EDIT_ACTIONS = ['edit', 'rewrite'] as const;
export type EditAction = (typeof EDIT_ACTIONS)[number];

/*
 * Two reasons to write (D-100): among the companies whose site has no online booking, half hear
 * about booking from Google's AI search and half get the usual offer. After 150 companies whose
 * chain finished the better reason stays. 75 companies a half say little about a reply rate of a
 * few percent, so the result carries its probability and the owner decides.
 */
export const BOOKING_TEST_COMPANIES = 150;
/** From this probability a reason is called better; below it the difference may be chance. */
export const BOOKING_TEST_CONFIDENCE = 0.8;

export interface ReasonGroup {
  /** Companies whose chain finished. */
  readonly finished: number;
  /** Of them, companies that answered. */
  readonly replied: number;
}

export interface BookingTest {
  /** `running` below 150 companies; `unclear` when the difference may be chance. */
  readonly state: 'running' | 'booking' | 'usual' | 'unclear';
  /** Companies of both halves whose chain finished. */
  readonly finished: number;
  /** How likely the booking reason is to get more answers, 0–1. */
  readonly bookingBetter: number;
}

export function bookingTest(booking: ReasonGroup, usual: ReasonGroup): BookingTest {
  const finished = booking.finished + usual.finished;
  const bookingBetter = rateHigherProbability(
    { successes: booking.replied, trials: booking.finished },
    { successes: usual.replied, trials: usual.finished },
  );
  if (finished < BOOKING_TEST_COMPANIES) return { state: 'running', finished, bookingBetter };
  const state =
    bookingBetter >= BOOKING_TEST_CONFIDENCE
      ? 'booking'
      : bookingBetter <= 1 - BOOKING_TEST_CONFIDENCE
        ? 'usual'
        : 'unclear';
  return { state, finished, bookingBetter };
}

/*
 * No two companies get the same subject or the same first sentence within 30 days (26.12): one
 * text sent to many is what mail filters look for. The keys are the words alone, in lower case;
 * the greeting names the company, so the sentence after it counts.
 */
export const REPEAT_WINDOW_DAYS = 30;
const MAX_KEY = 200;
/** A shorter first sentence («Great photos!») is compared together with the next one. */
const MIN_OPENING_WORDS = 5;
const GREETING = /^(?:hi|hello|hey|dear|good (?:morning|afternoon|evening))\b/i;

export interface RepeatKeys {
  readonly subject?: string | undefined;
  readonly opening?: string | undefined;
}

function textKey(text: string): string {
  return text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
    .slice(0, MAX_KEY)
    .trim();
}

function openingOf(body: string): string {
  const lines = body
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '');
  const first = lines[0] ?? '';
  if (GREETING.test(first)) {
    // «Hi Acme, LLC team,» alone on its line, or «Hi there, I saw …» in one line with the text.
    if (/[.?]$/.test(first)) lines[0] = first.replace(/^[^,!:]*[,!:]\s*/, '');
    else lines.shift();
  }
  let opening = '';
  for (const sentence of lines.join(' ').split(/(?<=[.!?])\s+/)) {
    opening = `${opening} ${sentence}`.trim();
    if (textKey(opening).split(' ').length >= MIN_OPENING_WORDS) break;
  }
  return opening;
}

/** The keys of a letter; a key is absent when the letter has no such words. */
export function repeatKeys(text: {
  readonly subject?: string | undefined;
  readonly body: string;
}): RepeatKeys {
  const subject = textKey(text.subject ?? '');
  const opening = textKey(openingOf(text.body));
  return {
    ...(subject === '' ? {} : { subject }),
    ...(opening === '' ? {} : { opening }),
  };
}
