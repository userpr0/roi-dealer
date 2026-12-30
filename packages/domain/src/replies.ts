import { z } from 'zod';
import { timestampMs, toTimestamp, type Timestamp } from './primitives.js';

/*
 * The draft of an answer to a client (phase 44 part 2b, step 2b-3c; D-086, D-109): what a client
 * may ask about — the keys of the base of answers, whose English lines are in
 * `@roi-dealer/outreach` — what their letter means and how long their words are kept. Codes and
 * numbers only; a change of them is a PR the owner merges.
 */

/** What a client asks about: every key has one ready line in the base (`REPLY_KNOWLEDGE`). */
export const REPLY_TOPICS = [
  'gift',
  'first_job',
  'plans',
  'price_list',
  'booking',
  'assistant',
  'visuals',
  'discount',
  'timing',
  'payment',
  'refund',
  'contract',
  'results',
  'ownership',
  'access',
  'about',
  'location',
  'source',
  'ai',
  'examples',
  'own_person',
  'call',
  'later',
] as const;
export type ReplyTopic = (typeof REPLY_TOPICS)[number];

/** One answer covers at most this many topics: a longer one is not read. */
export const MAX_REPLY_TOPICS = 4;

/** What the client's letter means. */
export const REPLY_INTENTS = [
  'interested',
  'question',
  'later',
  /** «No, thank you»: nothing to answer, the seller marks «Не интересно». */
  'not_interested',
  /** «Remove me», «stop»: nothing to answer, the seller marks «Не пишите». */
  'stop',
  'other',
] as const;
export type ReplyIntent = (typeof REPLY_INTENTS)[number];

/** A refusal gets no draft: another letter is what the client asked us not to send. */
export const REFUSAL_INTENTS: readonly ReplyIntent[] = ['not_interested', 'stop'];

/** Questions the base has no answer to, in the client's words: the seller answers them. */
export const MAX_UNKNOWN_QUESTIONS = 3;

/** The longest text of a client a draft is written from. */
export const MAX_CLIENT_TEXT = 4_000;

/**
 * The client's words and the drafts of the answer are deleted when the answer leaves, and after
 * this many hours at the latest. The retention job runs every six hours, so no text outlives a day.
 */
export const CLIENT_TEXT_RETENTION_HOURS = 18;

/** Words of a client recorded before this instant are not read any more, deleted yet or not. */
export const clientTextsSince = (now: Timestamp): Timestamp =>
  toTimestamp(new Date(timestampMs(now) - CLIENT_TEXT_RETENTION_HOURS * 3_600_000));

/**
 * What stands beside the text of a drafted answer, for the person who sends it. The questions are
 * the client's words, so a note lives and dies with the text.
 */
export const replyNoteSchema = z.strictObject({
  intent: z.enum(REPLY_INTENTS),
  topics: z.array(z.enum(REPLY_TOPICS)).max(MAX_REPLY_TOPICS),
  /** Questions the base has no answer to, in the client's words. */
  unknown: z.array(z.string()).max(MAX_UNKNOWN_QUESTIONS),
});
export type ReplyNote = z.infer<typeof replyNoteSchema>;
