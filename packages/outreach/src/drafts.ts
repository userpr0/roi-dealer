import type { Database, DraftCandidate, ReplyStats } from '@roi-dealer/database';
import {
  CHAIN_FINISHED_AFTER_DAYS,
  draftsWanted,
  lettersDay,
  queueScore,
  sameActor,
  sendingDays,
  timestampMs,
  toTimestamp,
  type Actor,
  type CalendarDay,
  type MailboxLoad,
  type Timestamp,
} from '@roi-dealer/domain';
import { draftReplyTask } from './tasks/draft-reply.js';
import { writeOutreachTask } from './tasks/write-outreach.js';

/*
 * The plan of the first letters (phase 44 part 2b, D-086) — code, never AI: how many drafts each
 * seller's active mailboxes hold for the next letters' days, and which companies come first. The
 * system queues a company for a seller; the letters' writer, an AI agent, only drafts the words.
 */

/** The system's actor of the letters' plan: it reads the mailboxes and queues companies. */
export const OUTREACH_PLANNER: Actor = { type: 'system', id: 'outreach-planner' };

/** The system's guard of the letters: it pauses a mailbox (D-086) and reads the numbers. */
export const OUTREACH_GUARD: Actor = { type: 'system', id: 'outreach-guard' };

/** The template of a first letter: the writing task and its version, compared by replies. */
export const FIRST_LETTER_TEMPLATE = `${writeOutreachTask.name}@${String(writeOutreachTask.version)}`;

/** The template of an answer to a client drafted by AI; one a person typed is `reply`. */
export const REPLY_TEMPLATE = `${draftReplyTask.name}@${String(draftReplyTask.version)}`;

const DAY_MS = 86_400_000;

export interface SellerRoom {
  readonly seller: Actor;
  /** New first letters to draft for the seller. */
  readonly wanted: number;
}

export interface DraftPlan {
  /** The letters' day new first letters are due. */
  readonly dueOn: CalendarDay;
  /** Sellers with room, the most room first. */
  readonly sellers: readonly SellerRoom[];
}

/**
 * What each seller's active mailboxes still hold on the next two letters' days, less the drafts
 * already waiting. A member whose access is not active gets nothing.
 */
export async function draftPlan(database: Database, at: Timestamp): Promise<DraftPlan> {
  const today = lettersDay(at);
  const [first, second] = sendingDays(today);
  const mailboxes = (await database.repositories.outreachMailboxes.listAll()).filter(
    (mailbox) => mailbox.status === 'active',
  );
  const sellers: { seller: Actor; loads: MailboxLoad[] }[] = [];
  for (const mailbox of mailboxes) {
    const load = await database.outreach.mailboxDay(mailbox.id, today, OUTREACH_PLANNER);
    const known = sellers.find((item) => sameActor(item.seller, mailbox.seller));
    if (known === undefined) sellers.push({ seller: mailbox.seller, loads: [load] });
    else known.loads.push(load);
  }
  const rooms: SellerRoom[] = [];
  for (const { seller, loads } of sellers) {
    if (seller.type === 'member') {
      const principal = await database.repositories.principals.getByActor(seller);
      if (principal?.status !== 'active') continue;
    }
    const waiting = await database.outreach.waitingDrafts(seller, second, OUTREACH_PLANNER);
    const wanted = draftsWanted(loads, today, waiting);
    if (wanted > 0) rooms.push({ seller, wanted });
  }
  rooms.sort((left, right) => right.wanted - left.wanted);
  return { dueOn: first, sellers: rooms };
}

/** Chains of first letters sent before this instant have finished (D-086). */
export function chainsFinishedBefore(at: Timestamp): Timestamp {
  return toTimestamp(new Date(timestampMs(at) - CHAIN_FINISHED_AFTER_DAYS * DAY_MS));
}

export interface RankedCandidate {
  readonly candidate: DraftCandidate;
  /** `queueScore`: the weight of its findings times the replies of its niche and template. */
  readonly score: number;
}

/** The companies in the order of the sellers' queue: the highest score first, then the oldest. */
export function rankCandidates(
  candidates: readonly DraftCandidate[],
  stats: readonly ReplyStats[],
  template: string = FIRST_LETTER_TEMPLATE,
): RankedCandidate[] {
  const groups = new Map(stats.map((group) => [`${group.niche}\n${group.template}`, group]));
  return candidates
    .map((candidate) => ({
      candidate,
      score: queueScore(
        candidate.findings,
        groups.get(`${candidate.niche}\n${template}`) ?? { finished: 0, replied: 0 },
      ),
    }))
    .sort((left, right) => right.score - left.score);
}
