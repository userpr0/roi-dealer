import type {
  Actor,
  ActorType,
  LetterStatus,
  OfferKind,
  OutreachLetterId,
  SiteFinding,
  Timestamp,
  VariantFailure,
} from '@roi-dealer/domain';
import type { AiProvider } from './ai-calls.js';
import { translated } from './errors.js';
import type { Executor } from './executor.js';
import {
  assertOwnWork,
  authorize,
  createOutreachQueries,
  readFindings,
  type LetterText,
} from './outreach.js';

/*
 * «Спросить другую AI» for the letters (phase 44 part 2b, D-109, migration 0042): which model wrote
 * each text of a first letter, the presses that wait for the worker, and which variant went out —
 * codes only. The text the letter reads now is in `outreach_letter_texts`; the other variants' texts
 * wait beside it and are deleted with it, or when the letter is sent.
 */

/** The model that wrote a text and the version of its instructions. */
export interface LetterAuthor {
  readonly provider: AiProvider;
  readonly model: string;
  readonly taskVersion: number;
}

export interface LetterVariant {
  readonly number: number;
  /** Absent only for a first text drafted before authors were stored. */
  readonly author?: LetterAuthor | undefined;
}

export interface LetterVariants {
  /** Every text an AI wrote for the letter, the first one first; empty when no author is known. */
  readonly written: readonly LetterVariant[];
  /** The variant the letter reads now. */
  readonly current?: number | undefined;
  /** A person pressed the button and the answer has not come yet. */
  readonly waiting: boolean;
  /** Presses a model answered, with a letter or one the checks refused (`ASKS_PER_LETTER`). */
  readonly asks: number;
}

/** A press the worker answers: what the letter is written from, never an address or a site. */
export interface VariantRequest {
  readonly id: number;
  readonly letterId: OutreachLetterId;
  /** The letter is still a draft with a text; otherwise nobody waits for the answer. */
  readonly open: boolean;
  readonly code: string;
  readonly offerKind: OfferKind;
  readonly niche: string;
  readonly area: string;
  readonly business?: string | undefined;
  readonly description?: string | undefined;
  readonly findings: readonly SiteFinding[];
  /** Models that already wrote this letter, refused by the checks or not. */
  readonly tried: readonly string[];
}

/** The answer to a press, to be shown to the person who asked. */
export interface VariantAnswer {
  readonly id: number;
  readonly letterId: OutreachLetterId;
  readonly companyCode: string;
  readonly askedBy: Actor;
  /** The new variant; absent when there is none. */
  readonly number?: number | undefined;
  readonly failure?: VariantFailure | undefined;
  /** Who wrote the variant, or the letter the checks refused. */
  readonly author?: LetterAuthor | undefined;
}

export interface OutreachVariantQueries {
  /** Records who wrote the first text of a letter; in the transaction that stores the text. */
  recordFirst(
    letterId: OutreachLetterId,
    author: LetterAuthor,
    actor: Actor,
    at: Timestamp,
  ): Promise<void>;
  /** The variants of a letter — only for its seller, or the owner. */
  of(letterId: OutreachLetterId, actor: Actor): Promise<LetterVariants>;
  /** A person asks another model; false when a press of this letter already waits. */
  ask(letterId: OutreachLetterId, actor: Actor, at: Timestamp): Promise<boolean>;
  /** Whether any press waits for the worker. */
  anyAsked(): Promise<boolean>;
  /** The presses that wait, the oldest first. */
  asked(limit: number, actor: Actor): Promise<VariantRequest[]>;
  /**
   * Stores the answer to a press: the letter reads the new text, the text it had stays as its own
   * variant. Returns the new number, or `undefined` when the letter left the queue meanwhile. Runs in
   * a transaction.
   */
  written(
    requestId: number,
    answer: { readonly author: LetterAuthor; readonly text: LetterText },
    actor: Actor,
    at: Timestamp,
  ): Promise<number | undefined>;
  /** Records why a press brought no letter; the author is the model whose letter was refused. */
  failed(
    requestId: number,
    failure: VariantFailure,
    author: LetterAuthor | undefined,
    actor: Actor,
    at: Timestamp,
  ): Promise<void>;
  /** The text of a variant the letter does not read now — only for its seller, or the owner. */
  text(letterId: OutreachLetterId, number: number, actor: Actor): Promise<LetterText | undefined>;
  /**
   * The letter reads variant `number` from now on; false when there is no such text or the letter is
   * not a draft any more. Runs in a transaction.
   */
  choose(letterId: OutreachLetterId, number: number, actor: Actor, at: Timestamp): Promise<boolean>;
  /** Marks the variant that went out and deletes the texts of the others; with the sending. */
  take(letterId: OutreachLetterId, actor: Actor, at: Timestamp): Promise<void>;
  /** The answers the person who asked has not seen yet, the oldest first. */
  unshown(limit: number, actor: Actor): Promise<VariantAnswer[]>;
  markShown(requestId: number, actor: Actor, at: Timestamp): Promise<void>;
}

interface AuthorRow {
  readonly provider: AiProvider | null;
  readonly model: string | null;
  readonly task_version: number | null;
}

function authorOf(row: AuthorRow): LetterAuthor | undefined {
  if (row.provider === null || row.model === null || row.task_version === null) return undefined;
  return { provider: row.provider, model: row.model, taskVersion: row.task_version };
}

export function createOutreachVariantQueries(executor: Executor): OutreachVariantQueries {
  const letters = createOutreachQueries(executor);

  /** The letter's status and variant, locked against its sending; only for its own seller. */
  async function lockedLetter(letterId: OutreachLetterId, actor?: Actor) {
    const rows = await executor<{ status: LetterStatus; seller_type: string; seller_id: string }[]>`
      select status, seller_type, seller_id from outreach_letters
      where id = ${letterId} for update
    `;
    const [letter] = rows;
    if (letter === undefined) return undefined;
    if (actor !== undefined) {
      assertOwnWork(actor, { type: letter.seller_type, id: letter.seller_id });
    }
    const texts = await executor<{ variant: number | null }[]>`
      select variant from outreach_letter_texts where letter_id = ${letterId}
    `;
    const [text] = texts;
    if (letter.status !== 'draft' || text === undefined) return undefined;
    return { variant: text.variant ?? undefined };
  }

  /** Keeps the text the letter reads now as its own variant, a person's edits included. */
  async function keepCurrent(letterId: OutreachLetterId): Promise<void> {
    await executor`
      insert into outreach_variant_texts (letter_id, number, subject, body)
      select letter_id, variant, subject, body from outreach_letter_texts
      where letter_id = ${letterId} and variant is not null
      on conflict (letter_id, number) do update set
        subject = excluded.subject, body = excluded.body
    `;
  }

  async function read(
    letterId: OutreachLetterId,
    number: number,
    text: LetterText,
    actor: Actor,
    at: Timestamp,
  ): Promise<void> {
    await letters.saveLetterText(letterId, text, actor, at);
    await executor`
      update outreach_letter_texts set variant = ${number} where letter_id = ${letterId}
    `;
  }

  async function textOf(
    letterId: OutreachLetterId,
    number: number,
  ): Promise<LetterText | undefined> {
    const rows = await executor<{ subject: string | null; body: string }[]>`
      select subject, body from outreach_variant_texts
      where letter_id = ${letterId} and number = ${number}
    `;
    const [row] = rows;
    if (row === undefined) return undefined;
    return { ...(row.subject === null ? {} : { subject: row.subject }), body: row.body };
  }

  return {
    recordFirst: (letterId, author, actor, at) =>
      translated(async () => {
        await authorize(executor, actor, 'outreach.draft');
        await executor`
          insert into outreach_variants
            (letter_id, status, number, provider, model, task_version, asked_at, actor_type,
              actor_id, finished_at, shown_at)
          values (${letterId}, 'written', 1, ${author.provider}, ${author.model},
            ${author.taskVersion}, ${at}, ${actor.type}, ${actor.id}, ${at}, ${at})
        `;
        await executor`
          update outreach_letter_texts set variant = 1 where letter_id = ${letterId}
        `;
      }),

    of: (letterId, actor) =>
      translated(async () => {
        await authorize(executor, actor, 'outreach.work');
        const found = await executor<
          { seller_type: string; seller_id: string; variant: number | null }[]
        >`
          select l.seller_type, l.seller_id, t.variant
          from outreach_letters l left join outreach_letter_texts t on t.letter_id = l.id
          where l.id = ${letterId}
        `;
        const [letter] = found;
        if (letter === undefined) return { written: [], waiting: false, asks: 0 };
        assertOwnWork(actor, { type: letter.seller_type, id: letter.seller_id });
        const rows = await executor<
          (AuthorRow & {
            status: 'asked' | 'written' | 'failed';
            number: number | null;
            failure: VariantFailure | null;
            actor_type: ActorType;
          })[]
        >`
          select status, number, provider, model, task_version, failure, actor_type
          from outreach_variants where letter_id = ${letterId} order by id
        `;
        const written = rows.flatMap((row) =>
          row.number === null ? [] : [{ number: row.number, author: authorOf(row) }],
        );
        return {
          written: written.sort((left, right) => left.number - right.number),
          ...(letter.variant === null ? {} : { current: letter.variant }),
          waiting: rows.some((row) => row.status === 'asked'),
          asks: rows.filter(
            (row) =>
              row.actor_type !== 'agent' &&
              (row.status === 'written' || row.failure === 'rejected'),
          ).length,
        };
      }),

    ask: (letterId, actor, at) =>
      translated(async () => {
        await authorize(executor, actor, 'outreach.work');
        if ((await lockedLetter(letterId, actor)) === undefined) return false;
        const rows = await executor`
          insert into outreach_variants (letter_id, status, asked_at, actor_type, actor_id)
          values (${letterId}, 'asked', ${at}, ${actor.type}, ${actor.id})
          on conflict do nothing returning id
        `;
        return rows.length > 0;
      }),

    anyAsked: () =>
      translated(async () => {
        const rows = await executor<{ waits: boolean }[]>`
          select exists (select 1 from outreach_variants where status = 'asked') as waits
        `;
        return rows[0]?.waits ?? false;
      }),

    asked: (limit, actor) =>
      translated(async () => {
        await authorize(executor, actor, 'outreach.draft');
        const rows = await executor<
          {
            id: string;
            letter_id: OutreachLetterId;
            open: boolean;
            code: string;
            offer_kind: OfferKind;
            niche: string;
            area: string;
            business: string | null;
            site_description: string | null;
            findings: unknown;
            tried: string[];
          }[]
        >`
          select v.id::text as id, v.letter_id,
            l.status = 'draft' and exists (
              select 1 from outreach_letter_texts t where t.letter_id = l.id
            ) as open,
            k.code, l.offer_kind, k.niche, k.area, c.business, c.site_description,
            (select h.findings from company_checks h where h.company_id = k.id
              order by h.checked_at desc, h.id desc limit 1) as findings,
            array(
              select distinct o.model from outreach_variants o
              where o.letter_id = v.letter_id and o.model is not null order by o.model
            ) as tried
          from outreach_variants v
          join outreach_letters l on l.id = v.letter_id
          join companies k on k.id = l.company_id
          left join company_contacts c on c.company_id = k.id
          where v.status = 'asked'
          order by v.id limit ${Math.max(0, Math.min(limit, 50))}
        `;
        return rows.map((row) => ({
          id: Number(row.id),
          letterId: row.letter_id,
          open: row.open,
          code: row.code,
          offerKind: row.offer_kind,
          niche: row.niche,
          area: row.area,
          ...(row.business === null ? {} : { business: row.business }),
          ...(row.site_description === null ? {} : { description: row.site_description }),
          findings: readFindings(row.findings),
          tried: row.tried,
        }));
      }),

    written: (requestId, { author, text }, actor, at) =>
      translated(async () => {
        await authorize(executor, actor, 'outreach.draft');
        const requests = await executor<{ letter_id: OutreachLetterId }[]>`
          select letter_id from outreach_variants where id = ${requestId} and status = 'asked'
        `;
        const letterId = requests[0]?.letter_id;
        if (letterId === undefined) return undefined;
        const letter = await lockedLetter(letterId);
        if (letter === undefined) {
          await executor`
            update outreach_variants
            set status = 'failed', failure = 'closed', finished_at = ${at}, shown_at = ${at}
            where id = ${requestId} and status = 'asked'
          `;
          return undefined;
        }
        if (letter.variant === undefined) {
          // Drafted before authors were stored: the text it has is its first variant.
          await executor`
            insert into outreach_variants
              (letter_id, status, number, asked_at, actor_type, actor_id, finished_at, shown_at)
            values (${letterId}, 'written', 1, ${at}, ${actor.type}, ${actor.id}, ${at}, ${at})
          `;
          await executor`
            update outreach_letter_texts set variant = 1 where letter_id = ${letterId}
          `;
        }
        await keepCurrent(letterId);
        const numbers = await executor<{ next: number }[]>`
          select coalesce(max(number), 1) + 1 as next from outreach_variants
          where letter_id = ${letterId}
        `;
        const number = numbers[0]?.next ?? 2;
        await executor`
          update outreach_variants
          set status = 'written', number = ${number}, provider = ${author.provider},
            model = ${author.model}, task_version = ${author.taskVersion}, finished_at = ${at}
          where id = ${requestId} and status = 'asked'
        `;
        await read(letterId, number, text, actor, at);
        return number;
      }),

    failed: (requestId, failure, author, actor, at) =>
      translated(async () => {
        await authorize(executor, actor, 'outreach.draft');
        await executor`
          update outreach_variants
          set status = 'failed', failure = ${failure}, provider = ${author?.provider ?? null},
            model = ${author?.model ?? null}, task_version = ${author?.taskVersion ?? null},
            finished_at = ${at}, shown_at = ${failure === 'closed' ? at : null}
          where id = ${requestId} and status = 'asked'
        `;
      }),

    text: (letterId, number, actor) =>
      translated(async () => {
        await authorize(executor, actor, 'company.contacts');
        const sellers = await executor<{ seller_type: string; seller_id: string }[]>`
          select seller_type, seller_id from outreach_letters where id = ${letterId}
        `;
        const [seller] = sellers;
        if (seller === undefined) return undefined;
        assertOwnWork(actor, { type: seller.seller_type, id: seller.seller_id });
        return textOf(letterId, number);
      }),

    choose: (letterId, number, actor, at) =>
      translated(async () => {
        await authorize(executor, actor, 'outreach.work');
        const letter = await lockedLetter(letterId, actor);
        if (letter === undefined) return false;
        if (letter.variant === number) return true;
        const text = await textOf(letterId, number);
        if (text === undefined) return false;
        await keepCurrent(letterId);
        await read(letterId, number, text, actor, at);
        return true;
      }),

    take: (letterId, actor, at) =>
      translated(async () => {
        await authorize(executor, actor, 'outreach.work');
        await executor`
          update outreach_variants v set taken_at = ${at}
          from outreach_letter_texts t
          where t.letter_id = v.letter_id and v.letter_id = ${letterId} and v.number = t.variant
            and v.taken_at is null
        `;
        await executor`delete from outreach_variant_texts where letter_id = ${letterId}`;
      }),

    unshown: (limit, actor) =>
      translated(async () => {
        await authorize(executor, actor, 'outreach.work');
        const rows = await executor<
          (AuthorRow & {
            id: string;
            letter_id: OutreachLetterId;
            code: string;
            actor_type: ActorType;
            actor_id: string;
            number: number | null;
            failure: VariantFailure | null;
          })[]
        >`
          select v.id::text as id, v.letter_id, k.code, v.actor_type, v.actor_id, v.number,
            v.failure, v.provider, v.model, v.task_version
          from outreach_variants v
          join outreach_letters l on l.id = v.letter_id
          join companies k on k.id = l.company_id
          where v.shown_at is null and v.status <> 'asked' and l.status = 'draft'
          order by v.id limit ${Math.max(0, Math.min(limit, 50))}
        `;
        return rows.map((row) => {
          const author = authorOf(row);
          return {
            id: Number(row.id),
            letterId: row.letter_id,
            companyCode: row.code,
            askedBy: { type: row.actor_type, id: row.actor_id },
            ...(row.number === null ? {} : { number: row.number }),
            ...(row.failure === null ? {} : { failure: row.failure }),
            ...(author === undefined ? {} : { author }),
          };
        });
      }),

    markShown: (requestId, actor, at) =>
      translated(async () => {
        await authorize(executor, actor, 'outreach.work');
        await executor`
          update outreach_variants set shown_at = ${at}
          where id = ${requestId} and shown_at is null and status <> 'asked'
        `;
      }),
  };
}
