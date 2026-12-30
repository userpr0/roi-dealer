import { z } from 'zod';
import { isBusinessDay } from './business-days.js';
import { DomainError } from './errors.js';
import { findingWeight } from './offers.js';
import type { SiteFinding } from './outreach.js';
import { timestampMs, type Timestamp } from './primitives.js';
import { addDays } from './pulse.js';
import { daysBetween } from './tracking.js';

/*
 * The chain of letters and the guards of the letters' domain (phase 44 part 2b, D-086): how many
 * letters a mailbox may send, when the next letter of a chain is due, when a mailbox pauses, how
 * long a client waits for an answer, when a niche replies too rarely and which company comes first
 * in a seller's queue. All of it is code, never AI; a change of these numbers is a PR the owner
 * merges.
 */

/** A calendar day `YYYY-MM-DD`. The letters' days are days of US Eastern time. */
export type CalendarDay = string;

const DAY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

function dayMs(day: CalendarDay): number {
  const ms = DAY_PATTERN.test(day) ? Date.parse(`${day}T00:00:00Z`) : Number.NaN;
  if (Number.isNaN(ms)) {
    throw new DomainError('invariant_violation', 'A day is YYYY-MM-DD', { day });
  }
  return ms;
}

/** The time zone of the letters' days: the clients' business hours (the schedule of D-084). */
export const LETTERS_TIME_ZONE = 'America/New_York';

const lettersDayFormat = new Intl.DateTimeFormat('en-CA', {
  timeZone: LETTERS_TIME_ZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

/** The letters' day of an instant: its date in US Eastern time. */
export function lettersDay(at: Timestamp): CalendarDay {
  return lettersDayFormat.format(new Date(timestampMs(at)));
}

/**
 * The day itself when the clients work; weekends and US federal holidays move to the next working
 * day: businesses read on working days.
 */
export function nextWeekday(day: CalendarDay): CalendarDay {
  dayMs(day);
  let next = day;
  while (!isBusinessDay(next)) next = addDays(next, 1);
  return next;
}

/*
 * Mailboxes (D-086): a new mailbox sends 10 letters a day in its first week and 20 in its second,
 * then 30 and never more. Volume grows with the number of mailboxes, never per mailbox.
 */
export const MAILBOX_WARMUP: readonly { readonly fromDay: number; readonly cap: number }[] = [
  { fromDay: 0, cap: 10 },
  { fromDay: 7, cap: 20 },
  { fromDay: 14, cap: 30 },
];
export const MAILBOX_DAILY_CAP = 30;

/**
 * Letters to new companies a mailbox may send on `today`; its warm-up counts from the day of its
 * first letter. Answers to clients are over the limit: they are awaited.
 */
export function mailboxDailyCap(firstSentOn: CalendarDay | undefined, today: CalendarDay): number {
  const age = firstSentOn === undefined ? 0 : Math.max(0, daysBetween(firstSentOn, today));
  let cap = MAILBOX_WARMUP[0]?.cap ?? MAILBOX_DAILY_CAP;
  for (const step of MAILBOX_WARMUP) {
    if (age >= step.fromDay) cap = step.cap;
  }
  return Math.min(cap, MAILBOX_DAILY_CAP);
}

/** The next two letters' days a new draft can go out on: the first is today on a working day. */
export function sendingDays(today: CalendarDay): readonly [CalendarDay, CalendarDay] {
  const first = nextWeekday(today);
  return [first, nextWeekday(addDays(first, 1))];
}

/** What a mailbox has sent, as the drafts count it (`mailboxDay`). */
export interface MailboxLoad {
  readonly firstSentOn?: CalendarDay | undefined;
  readonly sentToday: number;
}

/**
 * How many new first letters to draft for a seller (D-086): what their active mailboxes may still
 * send on the next two letters' days, less the drafts already waiting for them — so the next
 * day's letters are ready the day before, and no more than the warm-up lets out.
 */
export function draftsWanted(
  mailboxes: readonly MailboxLoad[],
  today: CalendarDay,
  waiting: number,
): number {
  const [first, second] = sendingDays(today);
  let room = 0;
  for (const mailbox of mailboxes) {
    const firstCap = mailboxDailyCap(mailbox.firstSentOn, first);
    room +=
      (first === today ? Math.max(0, firstCap - Math.max(0, mailbox.sentToday)) : firstCap) +
      mailboxDailyCap(mailbox.firstSentOn, second);
  }
  return Math.max(0, room - Math.max(0, waiting));
}

/** A seller opens at most this many addresses a day (phase 44 spec, D-086). */
export const ADDRESS_VIEWS_PER_DAY = 50;
/** The third refusal of a day closes the seller's queue until the next day and tells the owner. */
export const REFUSALS_BEFORE_LOCK = 3;

/*
 * The chain (D-086): three letters to a company. The second goes three days after the first; the
 * third eight days after the first and at least four after the second. Any answer, a refusal, a
 * returned letter or a deal stops it.
 */
export const CHAIN_STEPS = [1, 2, 3] as const;
export type ChainStep = (typeof CHAIN_STEPS)[number];
export const STEP_TWO_AFTER_DAYS = 3;
export const STEP_THREE_AFTER_FIRST_DAYS = 8;
export const STEP_THREE_AFTER_SECOND_DAYS = 4;

/** The day the next letter of a chain is due, a working day of the clients. */
export function nextStepDue(
  step: Exclude<ChainStep, 1>,
  sent: { readonly first: CalendarDay; readonly second?: CalendarDay | undefined },
): CalendarDay {
  if (step === 2) return nextWeekday(addDays(sent.first, STEP_TWO_AFTER_DAYS));
  if (sent.second === undefined) {
    throw new DomainError('invariant_violation', 'The third letter follows the second', {});
  }
  const afterFirst = addDays(sent.first, STEP_THREE_AFTER_FIRST_DAYS);
  const afterSecond = addDays(sent.second, STEP_THREE_AFTER_SECOND_DAYS);
  return nextWeekday(dayMs(afterFirst) >= dayMs(afterSecond) ? afterFirst : afterSecond);
}

/*
 * A mailbox pauses (D-073, D-086) when more than 2 % of its last 50 letters came back, counting at
 * least two returned letters, or on any complaint about spam: at our volume one complaint is
 * already more than 0.1 % of a mailbox's letters. Only the owner resumes it.
 */
export const BOUNCE_WINDOW = 50;
export const MAX_BOUNCE_SHARE = 0.02;
export const MIN_BOUNCES_TO_PAUSE = 2;

export const MAILBOX_PAUSE_REASONS = ['bounces', 'complaint', 'owner'] as const;
export type MailboxPauseReason = (typeof MAILBOX_PAUSE_REASONS)[number];

/** Why a mailbox must pause now, from its last letters (newest first) and its complaints. */
export function mailboxPauseReason(
  lastLetters: readonly { readonly bounced: boolean }[],
  complaints: number,
): Exclude<MailboxPauseReason, 'owner'> | undefined {
  if (complaints > 0) return 'complaint';
  const window = lastLetters.slice(0, BOUNCE_WINDOW);
  const bounced = window.filter((letter) => letter.bounced).length;
  if (bounced >= MIN_BOUNCES_TO_PAUSE && bounced / window.length > MAX_BOUNCE_SHARE) {
    return 'bounces';
  }
  return undefined;
}

/*
 * An answer within an hour (D-086; HBR 2011): when a client replies, the card counts the minutes;
 * after an hour the seller is reminded, after two hours the owner.
 */
export const REPLY_NUDGE_MINUTES = 60;
export const REPLY_ESCALATE_MINUTES = 120;

export interface ReplyWait {
  readonly minutes: number;
  readonly level: 'ok' | 'nudge' | 'escalate';
}

export function replyWait(repliedAt: Timestamp, now: Timestamp): ReplyWait {
  const minutes = Math.max(0, Math.floor((timestampMs(now) - timestampMs(repliedAt)) / 60_000));
  const level =
    minutes >= REPLY_ESCALATE_MINUTES
      ? 'escalate'
      : minutes >= REPLY_NUDGE_MINUTES
        ? 'nudge'
        : 'ok';
  return { minutes, level };
}

/*
 * The early alarm of a niche or a template (D-073, D-086): replies count per company over its whole
 * chain, not per letter — otherwise the missing follow-ups would look like a bad niche. After 300
 * companies that finished the chain, under 2 % of replies means: change the offer or the niche.
 */
export const CHAIN_ALARM_COMPANIES = 300;
export const CHAIN_ALARM_REPLY_SHARE = 0.02;
/**
 * A chain counts as finished this many days after its first letter, whether the company replied or
 * not: early replies counted before the silence of their neighbours would flatter every new
 * version, niche and person.
 */
export const CHAIN_FINISHED_AFTER_DAYS = 14;

export interface ChainGroup {
  /** What the group is: a niche, an area or a template version. */
  readonly key: string;
  /** Companies whose chain finished. */
  readonly finished: number;
  /** Of them, companies that replied. */
  readonly replied: number;
}

export function chainAlarms(groups: readonly ChainGroup[]): ChainGroup[] {
  return groups.filter(
    (group) =>
      group.finished >= CHAIN_ALARM_COMPANIES &&
      group.replied / group.finished < CHAIN_ALARM_REPLY_SHARE,
  );
}

/*
 * The order of a seller's queue (D-086): the weight of a company's findings times what its niche
 * and template reply. The reply share starts at a prior of 2 % over 50 companies, so a new niche is
 * neither first nor last until it has its own numbers.
 */
const PRIOR_COMPANIES = 50;
const PRIOR_REPLY_SHARE = 0.02;
/** A sound site still gets the growth letter: it weighs like a minor finding. */
const GROWTH_WEIGHT = 1;

export function queueScore(
  findings: readonly SiteFinding[],
  group: { readonly finished: number; readonly replied: number },
): number {
  const weights = findings
    .map((finding) => findingWeight(finding.code))
    .sort((left, right) => right - left)
    .slice(0, 3);
  const weight = weights.length === 0 ? GROWTH_WEIGHT : weights.reduce((sum, w) => sum + w, 0);
  const share =
    (Math.max(0, group.replied) + PRIOR_REPLY_SHARE * PRIOR_COMPANIES) /
    (Math.max(0, group.finished) + PRIOR_COMPANIES);
  return Math.round(weight * (1 + 10 * share) * 1_000) / 1_000;
}

/*
 * How a seller signs letters (step 2b-3, D-095): the letters are in English for US companies, so
 * the signature is too — a real name, a role, the name the clients know the company by, a real
 * postal address (CAN-SPAM) and the company's site, signed only from the second letter.
 */
const SIGNATURE_TEXT = /^[A-Za-z0-9][A-Za-z0-9 .,'&#/()-]*$/;
const SITE_DOMAIN = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/;

const signatureLine = (min: number, max: number) =>
  z
    .string()
    .trim()
    .min(min)
    .max(max)
    .regex(SIGNATURE_TEXT, 'English letters, digits and simple punctuation');

export const outreachSenderSchema = z.strictObject({
  name: signatureLine(2, 80),
  role: signatureLine(2, 60),
  company: signatureLine(2, 60),
  postalAddress: signatureLine(10, 200).refine(
    (value) => /\d/.test(value),
    'a postal address has a building number or a ZIP code',
  ),
  site: z
    .string()
    .trim()
    .toLowerCase()
    .max(100)
    .regex(SITE_DOMAIN, 'a site like aizone.pro')
    .optional(),
});
export type OutreachSenderProfile = z.infer<typeof outreachSenderSchema>;
