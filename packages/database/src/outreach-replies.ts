import {
  clientTextsSince,
  DomainError,
  MAX_CLIENT_TEXT,
  toTimestamp,
  type Actor,
  type ActorType,
  type CompanyId,
  type OfferKind,
  type OutreachLetterId,
  type Timestamp,
} from '@roi-dealer/domain';
import { translated } from './errors.js';
import type { Executor } from './executor.js';
import { assertOwnWork, authorize } from './outreach.js';

/*
 * The draft of an answer to a client who wrote back (phase 44 part 2b, step 2b-3c; D-086, D-109;
 * migration 0043). The answer is an `OutreachLetter` of kind `answer`: the seller pastes what the
 * client wrote, the paste is the first press in `outreach_variants`, the worker writes the text and
 * the seller sends it from Gmail. The client's words have no events and live with the draft only:
 * they are deleted when the answer leaves and after `CLIENT_TEXT_RETENTION_HOURS` at the latest —
 * no query here gives older ones, whether the retention job has run or not.
 */

/** A press on an answer: what it is written from. Never a name, an address or a site. */
export interface ReplyRequest {
  readonly id: number;
  readonly letterId: OutreachLetterId;
  readonly code: string;
  readonly niche: string;
  readonly offerKind: OfferKind;
  /** What the client wrote; absent when nobody waits for the answer any more. */
  readonly letter?: string | undefined;
  /** Models that already wrote this answer, refused by the checks or not. */
  readonly tried: readonly string[];
}

/** The answer a company's seller is preparing now. */
export interface OpenReply {
  readonly letterId: OutreachLetterId;
  readonly version: number;
  /** False until the first text comes. */
  readonly written: boolean;
}

/** A company that answered and waits for its seller. */
export interface WaitingCompany {
  readonly companyId: CompanyId;
  readonly companyCode: string;
  readonly version: number;
  readonly niche: string;
  readonly seller: Actor;
  readonly answeredAt: Timestamp;
}

export interface OutreachReplyQueries {
  /** Keeps what the client wrote; in the transaction that drafts the answer. */
  saveClientText(
    letterId: OutreachLetterId,
    text: string,
    actor: Actor,
    at: Timestamp,
  ): Promise<void>;
  /** What the client wrote and since when it is kept — only for the answer's seller, or the owner. */
  clientText(
    letterId: OutreachLetterId,
    actor: Actor,
    at: Timestamp,
  ): Promise<{ readonly text: string; readonly recordedAt: Timestamp } | undefined>;
  /** The presses on answers that wait, the oldest first. */
  asked(limit: number, actor: Actor, at: Timestamp): Promise<ReplyRequest[]>;
  /** The answer a company's seller is preparing — only for that seller, or the owner. */
  openReply(companyId: CompanyId, actor: Actor, at: Timestamp): Promise<OpenReply | undefined>;
  /** Deletes the client's words and every text of an answer: it left, or nobody needs it. */
  forgetTexts(letterId: OutreachLetterId, actor: Actor): Promise<void>;
  /** The companies of every seller that wait for an answer, the longest wait first. */
  waiting(limit: number, actor: Actor): Promise<WaitingCompany[]>;
}

export function createOutreachReplyQueries(executor: Executor): OutreachReplyQueries {
  /** The answer must be the actor's own work. */
  async function assertOwnAnswer(letterId: OutreachLetterId, actor: Actor): Promise<void> {
    const rows = await executor<{ seller_type: string; seller_id: string }[]>`
      select seller_type, seller_id from outreach_letters
      where id = ${letterId} and kind = 'answer'
    `;
    const [row] = rows;
    if (row === undefined) {
      throw new DomainError('invariant_violation', 'There is no such answer', {});
    }
    assertOwnWork(actor, { type: row.seller_type, id: row.seller_id });
  }

  return {
    saveClientText: (letterId, text, actor, at) =>
      translated(async () => {
        await authorize(executor, actor, 'outreach.work');
        await assertOwnAnswer(letterId, actor);
        if (text.trim() === '' || text.length > MAX_CLIENT_TEXT) {
          throw new DomainError('invariant_violation', 'The text of a client is empty or long', {
            length: text.length,
          });
        }
        await executor`
          insert into outreach_client_texts (letter_id, body, recorded_at)
          values (${letterId}, ${text}, ${at})
        `;
      }),

    clientText: (letterId, actor, at) =>
      translated(async () => {
        await authorize(executor, actor, 'company.contacts');
        await assertOwnAnswer(letterId, actor);
        const rows = await executor<{ body: string; recorded_at: Date }[]>`
          select body, recorded_at from outreach_client_texts
          where letter_id = ${letterId} and recorded_at >= ${clientTextsSince(at)}
        `;
        const [row] = rows;
        return row === undefined
          ? undefined
          : { text: row.body, recordedAt: toTimestamp(row.recorded_at) };
      }),

    asked: (limit, actor, at) =>
      translated(async () => {
        await authorize(executor, actor, 'outreach.draft');
        const rows = await executor<
          {
            id: string;
            letter_id: OutreachLetterId;
            code: string;
            niche: string;
            offer_kind: OfferKind;
            letter: string | null;
            tried: string[];
          }[]
        >`
          select v.id::text as id, v.letter_id, k.code, k.niche, l.offer_kind, w.body as letter,
            array(
              select distinct o.model from outreach_variants o
              where o.letter_id = v.letter_id and o.model is not null order by o.model
            ) as tried
          from outreach_variants v
          join outreach_letters l on l.id = v.letter_id
          join companies k on k.id = l.company_id
          left join outreach_client_texts w on w.letter_id = l.id and l.status = 'draft'
            and w.recorded_at >= ${clientTextsSince(at)}
          where v.status = 'asked' and l.kind = 'answer'
          order by v.id limit ${Math.max(0, Math.min(limit, 50))}
        `;
        return rows.map((row) => ({
          id: Number(row.id),
          letterId: row.letter_id,
          code: row.code,
          niche: row.niche,
          offerKind: row.offer_kind,
          ...(row.letter === null ? {} : { letter: row.letter }),
          tried: row.tried,
        }));
      }),

    openReply: (companyId, actor, at) =>
      translated(async () => {
        await authorize(executor, actor, 'outreach.work');
        const rows = await executor<
          {
            id: OutreachLetterId;
            version: number;
            seller_type: string;
            seller_id: string;
            written: boolean;
          }[]
        >`
          select l.id, l.version, l.seller_type, l.seller_id,
            exists (select 1 from outreach_letter_texts t where t.letter_id = l.id) as written
          from outreach_letters l
          join outreach_client_texts w on w.letter_id = l.id
            and w.recorded_at >= ${clientTextsSince(at)}
          where l.company_id = ${companyId} and l.kind = 'answer' and l.status = 'draft'
          order by w.recorded_at desc, l.id desc limit 1
        `;
        const [row] = rows;
        if (row === undefined) return undefined;
        assertOwnWork(actor, { type: row.seller_type, id: row.seller_id });
        return { letterId: row.id, version: row.version, written: row.written };
      }),

    forgetTexts: (letterId, actor) =>
      translated(async () => {
        await authorize(executor, actor, 'outreach.work');
        await assertOwnAnswer(letterId, actor);
        await executor`delete from outreach_client_texts where letter_id = ${letterId}`;
        // The texts of its variants go with it.
        await executor`delete from outreach_letter_texts where letter_id = ${letterId}`;
      }),

    waiting: (limit, actor) =>
      translated(async () => {
        await authorize(executor, actor, 'outreach.manage');
        const rows = await executor<
          {
            id: CompanyId;
            code: string;
            version: number;
            niche: string;
            seller_type: ActorType;
            seller_id: string;
            answered_at: Date;
          }[]
        >`
          select k.id, k.code, k.version, k.niche, l.seller_type, l.seller_id,
            a.recorded_at as answered_at
          from companies k
          join lateral (
            select x.seller_type, x.seller_id from outreach_letters x
            where x.company_id = k.id and x.kind = 'chain' and x.sent_at is not null
            order by x.sent_at desc, x.id desc limit 1
          ) l on true
          join lateral (
            select o.recorded_at from outreach_outcomes o
            where o.company_id = k.id and o.outcome = 'replied' order by o.id desc limit 1
          ) a on true
          where k.status = 'replied'
          order by a.recorded_at, k.id limit ${Math.max(0, Math.min(limit, 100))}
        `;
        return rows.map((row) => ({
          companyId: row.id,
          companyCode: row.code,
          version: row.version,
          niche: row.niche,
          seller: { type: row.seller_type, id: row.seller_id },
          answeredAt: toTimestamp(row.answered_at),
        }));
      }),
  };
}
