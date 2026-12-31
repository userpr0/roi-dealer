import { isBusinessDay } from './business-days.js';
import {
  lettersDay,
  LETTERS_TIME_ZONE,
  mailboxDailyCap,
  nextWeekday,
  type CalendarDay,
  type MailboxLoad,
} from './outreach-chain.js';
import { timestampMs, toTimestamp, type Timestamp } from './primitives.js';
import { addDays } from './pulse.js';

/*
 * Mailboxes in the system (phase 44, step 2b-4; ADR-0031, D-090): when an approved letter leaves, how
 * far apart letters go, how long an approval lives, and the codes of everything the system tells
 * about a mailbox. Numbers and codes only: addresses, keys and words of letters live elsewhere. A
 * change of these numbers is a PR the owner merges.
 */

/**
 * A letter to a new company leaves in the clients' business hours (US Eastern), whenever its seller
 * approved it: an evening's approvals wait for the next working day. Answers leave at once.
 */
export const LETTER_HOURS = { from: 8, to: 17 } as const;

/** At least this long between two letters to new companies from one mailbox: never a burst. */
export const LETTER_PACE_SECONDS = 90;

/** An approval nobody could carry out for so long goes back to the seller: the world has changed. */
export const APPROVAL_LIVES_DAYS = 5;

/** A link to sign in at Google works this long and once. */
export const SIGN_IN_MINUTES = 15;

/** Where Google sends a person back after the sign-in (`apps/api`). */
export const MAILBOX_CALLBACK_PATH = '/mailbox/callback';

const HOUR_MS = 3_600_000;
/** New York is at most so many hours behind UTC. */
const MOST_HOURS_BEHIND = 5;

const hourFormat = new Intl.DateTimeFormat('en-US', {
  timeZone: LETTERS_TIME_ZONE,
  hour: 'numeric',
  hourCycle: 'h23',
});

/** The hour the clients' clocks show. */
const clientsHour = (ms: number): number => Number(hourFormat.format(new Date(ms)));

export interface SendingSlot {
  /** The letters' day a letter approved now leaves on. */
  readonly day: CalendarDay;
  /** Whether letters leave right now. */
  readonly open: boolean;
}

/** When a letter to a new company approved at this instant leaves. */
export function sendingSlot(at: Timestamp): SendingSlot {
  const today = lettersDay(at);
  const hour = clientsHour(timestampMs(at));
  if (isBusinessDay(today) && hour < LETTER_HOURS.to) {
    return { day: today, open: hour >= LETTER_HOURS.from };
  }
  return { day: nextWeekday(addDays(today, 1)), open: false };
}

/** The instant letters begin to leave on a letters' day. */
export function lettersOpenAt(day: CalendarDay): Timestamp {
  const winter = Date.parse(`${day}T00:00:00Z`) + (LETTER_HOURS.from + MOST_HOURS_BEHIND) * HOUR_MS;
  return toTimestamp(new Date(winter - (clientsHour(winter) - LETTER_HOURS.from) * HOUR_MS));
}

/** What a connected mailbox has sent and what waits in it to leave. */
export interface ConnectedLoad extends MailboxLoad {
  /** Approved letters to new companies that have not left yet. */
  readonly approved: number;
}

/** How many more letters may be approved for the mailbox now, by the day they would leave on. */
export function approvalRoom(load: ConnectedLoad, at: Timestamp): number {
  const { day } = sendingSlot(at);
  const sent = day === lettersDay(at) ? load.sentToday : 0;
  return Math.max(0, mailboxDailyCap(load.firstSentOn, day) - sent - load.approved);
}

/** Why the system could not send an approved letter: it is a draft again and its seller knows. */
export const SEND_FAILURES = [
  /** The mailbox was disconnected or paused meanwhile. */
  'mailbox_off',
  /** The address asked us not to write. */
  'refused',
  'no_address',
  /** The company's domain takes no mail. */
  'no_mail_server',
  /** There is no earlier letter in the mailbox to answer. */
  'no_thread',
  /** Google did not take the letter. */
  'rejected',
  /** The approval is older than `APPROVAL_LIVES_DAYS`. */
  'late',
  /** The text or the signature is gone. */
  'no_text',
  /** The mailbox was disconnected in the very seconds the letter was leaving: it may have left. */
  'unknown',
  /** An answer to a client left and came back. */
  'returned',
] as const;
export type SendFailure = (typeof SEND_FAILURES)[number];

/** Why a mailbox was not connected. */
export const SIGN_IN_FAILURES = [
  /** The person pressed «Отмена» at Google. */
  'declined',
  /** They signed in with another address than the mailbox's. */
  'other_address',
  /** They did not allow reading or sending. */
  'no_rights',
  /** The link was not used in `SIGN_IN_MINUTES`. */
  'expired',
  /** Google refused the application itself: its settings are wrong. */
  'settings',
  /** Google gave no lasting key. */
  'google',
] as const;
export type SignInFailure = (typeof SIGN_IN_FAILURES)[number];

/** What came into a connected mailbox about a letter of ours; other mail is never recorded. */
export const MAIL_KINDS = [
  /** The company answered. */
  'reply',
  /** A plain «no», «stop», «unsubscribe»: the address is closed at once. */
  'stop',
  /** A client, or a company we do not write to any more, wrote again. */
  'client',
  'auto_reply',
  /** The letter came back for good. */
  'bounce',
  /** Its delivery is only late. */
  'delay',
  /** The seller answered the client from Gmail itself. */
  'sent_by_hand',
] as const;
export type MailKind = (typeof MAIL_KINDS)[number];

/** What the bot tells a seller about their mailbox, each once. */
export const MAIL_NEWS = [
  'sign_in',
  'connected',
  'not_connected',
  'disconnected',
  'reply',
  /** It reads like an automatic answer, and only a person can tell. */
  'auto_reply',
  'stop',
  'client',
  'answer_sent',
  'not_sent',
  'paused',
] as const;
export type MailNews = (typeof MAIL_NEWS)[number];
