import {
  clientTextsSince,
  type Actor,
  type ActorType,
  type LetterKind,
  type LetterStatus,
  type OfferKind,
  type OutreachLetterId,
  type ReplyIntent,
  type SiteFinding,
  type Timestamp,
  type VariantFailure,
} from '@roi-dealer/domain';
import type { AiProvider } from './ai-calls.js';
import { translated } from './errors.js';
import type { Executor } from './executor.js';
import {
  assertOwnWork,
  authorize,
  createOutreachQueries,
  letterTextOf,
  readFindings,
  type LetterText,
  type LetterTextRow,
} from './outreach.js';

/*
 * «Спросить другую AI» for the letters (phase 44 part 2b, D-109, migration 0042): which model wrote
 * each text of a first letter, the presses that wait for the worker, and which variant went out —
 * codes only. The text the letter reads now is in `outreach_letter_texts`; the other variants' texts
 * wait beside it and are deleted with it, or when the letter is sent.
 *
 * The answer to a client (step 2b-3c, migration 0043) uses the same journal: its letter starts
 * without a text, the seller's paste is the first press, and it is open while the client's words
 * are kept (`outreach-replies.ts`).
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
  /**
   * Presses of «Спросить другую AI» a model answered, with a text, one the checks refused or a
   * refusal it read in the client's letter (`ASKS_PER_LETTER`). The first draft of an answer to a
   * client is no such press, nor is one the system asked for when the client wrote again.
   */
  readonly asks: number;
}

/** A press on a first letter: what it is written from, never an address or a site. */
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
  /** A first letter, or an answer to a client. */
  readonly kind: LetterKind;
  readonly companyCode: string;
  /** Who asked; the letter's seller when the system asked for them (step 2b-4). */
  readonly askedBy: Actor;
  /** The new variant; absent when there is none. */
  readonly number?: number | undefined;
  readonly failure?: VariantFailure | undefined;
  /** What the client wants, with an answer to a client: a refusal names which one. */
  readonly intent?: ReplyIntent | undefined;
  /** Who wrote the variant, or the letter the checks refused. */
  readonly author?: LetterAuthor | undefined;
}

/** One model's texts among the letters that left and had several to choose from. */
export interface ModelChoice {
  readonly kind: LetterKind;
  readonly model: string;
  /** Letters it wrote a variant of, and those that left with its variant. */
  readonly offered: number;
  readonly taken: number;
}

/** Why a press brought no text; the author is the model whose text or reading ended it. */
export interface FailedPress {
  readonly failure: VariantFailure;
  readonly author?: LetterAuthor | undefined;
  /** With the failure `refusal`: which no the model read in the client's letter. */
  readonly intent?: ReplyIntent | undefined;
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
  /**
   * A person asks for a text: the first draft of an answer, or another model's variant; false when
   * a press of this letter already waits, or the letter is not open.
   */
  ask(letterId: OutreachLetterId, actor: Actor, at: Timestamp): Promise<boolean>;
  /**
   * Nobody waits for another AI any more: the person wrote the letter's text themselves. A model that
   * is still writing gives its text to nobody.
   */
  stopAsking(letterId: OutreachLetterId, actor: Actor, at: Timestamp): Promise<void>;
  /** Whether any press on a letter of this kind waits for the worker. */
  anyAsked(kind: LetterKind): Promise<boolean>;
  /** The presses on first letters that wait, the oldest first. */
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
  /** Records why a press brought no text. */
  failed(requestId: number, result: FailedPress, actor: Actor, at: Timestamp): Promise<void>;
  /** The text of a variant the letter does not read now — only for its seller, or the owner. */
  text(letterId: OutreachLetterId, number: number, actor: Actor): Promise<LetterText | undefined>;
  /**
   * The letter reads variant `number` from now on; false when there is no such text or the letter is
   * not a draft any more. Runs in a transaction.
   */
  choose(letterId: OutreachLetterId, number: number, actor: Actor, at: Timestamp): Promise<boolean>;
  /** Marks the variant that went out and deletes the texts of the others; with the sending. */
  take(letterId: OutreachLetterId, actor: Actor, at: Timestamp): Promise<void>;
  /**
   * Whose variants people send when they have a choice (D-109): letters that left with a known
   * author and at least two models to choose from; the most offered model first.
   */
  choices(actor: Actor): Promise<ModelChoice[]>;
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

  /**
   * An open letter and the variant it reads, locked against its sending; only for its own seller.
   * A first letter is open while it is a draft with a text; an answer — while it is a draft and the
   * client's words are kept, with a text or before its first one.
   */
  async function lockedLetter(letterId: OutreachLetterId, at: Timestamp, actor?: Actor) {
    const rows = await executor<
      { status: LetterStatus; kind: LetterKind; seller_type: string; seller_id: string }[]
    >`
      select status, kind, seller_type, seller_id from outreach_letters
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
    if (letter.status !== 'draft') return undefined;
    if (letter.kind === 'chain') {
      return text === undefined ? undefined : { written: true, variant: text.variant ?? undefined };
    }
    const words = await executor`
      select 1 from outreach_client_texts
      where letter_id = ${letterId} and recorded_at >= ${clientTextsSince(at)}
    `;
    if (words.length === 0) return undefined;
    return { written: text !== undefined, variant: text?.variant ?? undefined };
  }

  /** Keeps the text the letter reads now as its own variant, a person's edits included. */
  async function keepCurrent(letterId: OutreachLetterId): Promise<void> {
    await executor`
      insert into outreach_variant_texts (letter_id, number, subject, body, note)
      select letter_id, variant, subject, body, note from outreach_letter_texts
      where letter_id = ${letterId} and variant is not null
      on conflict (letter_id, number) do update set
        subject = excluded.subject, body = excluded.body, note = excluded.note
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
    const rows = await executor<LetterTextRow[]>`
      select subject, body, note from outreach_variant_texts
      where letter_id = ${letterId} and number = ${number}
    `;
    const [row] = rows;
    return row === undefined ? undefined : letterTextOf(row);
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
          { seller_type: string; seller_id: string; kind: LetterKind; variant: number | null }[]
        >`
          select l.seller_type, l.seller_id, l.kind, t.variant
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
        const answered = rows.filter(
          (row) =>
            row.actor_type !== 'agent' &&
            (row.status === 'written' || row.failure === 'rejected' || row.failure === 'refusal'),
        );
        const presses = letter.kind === 'chain' ? answered : answered.slice(1);
        return {
          written: written.sort((left, right) => left.number - right.number),
          ...(letter.variant === null ? {} : { current: letter.variant }),
          waiting: rows.some((row) => row.status === 'asked'),
          asks: presses.filter((row) => row.actor_type !== 'system').length,
        };
      }),

    ask: (letterId, actor, at) =>
      translated(async () => {
        await authorize(executor, actor, 'outreach.work');
        if ((await lockedLetter(letterId, at, actor)) === undefined) return false;
        const rows = await executor`
          insert into outreach_variants (letter_id, status, asked_at, actor_type, actor_id)
          values (${letterId}, 'asked', ${at}, ${actor.type}, ${actor.id})
          on conflict do nothing returning id
        `;
        return rows.length > 0;
      }),

    stopAsking: (letterId, actor, at) =>
      translated(async () => {
        await authorize(executor, actor, 'outreach.work');
        if ((await lockedLetter(letterId, at, actor)) === undefined) return;
        await executor`
          update outreach_variants
          set status = 'failed', failure = 'closed', finished_at = ${at}, shown_at = ${at}
          where letter_id = ${letterId} and status = 'asked'
        `;
      }),

    anyAsked: (kind) =>
      translated(async () => {
        const rows = await executor<{ waits: boolean }[]>`
          select exists (
            select 1 from outreach_variants v join outreach_letters l on l.id = v.letter_id
            where v.status = 'asked' and l.kind = ${kind}
          ) as waits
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
          where v.status = 'asked' and l.kind = 'chain'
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
        const letter = await lockedLetter(letterId, at);
        if (letter === undefined) {
          await executor`
            update outreach_variants
            set status = 'failed', failure = 'closed', finished_at = ${at}, shown_at = ${at}
            where id = ${requestId} and status = 'asked'
          `;
          return undefined;
        }
        if (letter.written && letter.variant === undefined) {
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
          select coalesce(max(number), 0) + 1 as next from outreach_variants
          where letter_id = ${letterId}
        `;
        const number = numbers[0]?.next ?? 1;
        await executor`
          update outreach_variants
          set status = 'written', number = ${number}, provider = ${author.provider},
            model = ${author.model}, task_version = ${author.taskVersion},
            intent = ${text.note?.intent ?? null},
            topics = ${text.note === undefined ? null : [...text.note.topics]}::text[],
            finished_at = ${at}
          where id = ${requestId} and status = 'asked'
        `;
        await read(letterId, number, text, actor, at);
        return number;
      }),

    failed: (requestId, { failure, author, intent }, actor, at) =>
      translated(async () => {
        await authorize(executor, actor, 'outreach.draft');
        await executor`
          update outreach_variants
          set status = 'failed', failure = ${failure}, provider = ${author?.provider ?? null},
            model = ${author?.model ?? null}, task_version = ${author?.taskVersion ?? null},
            intent = ${intent ?? null}, topics = ${intent === undefined ? null : []}::text[],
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
        const letter = await lockedLetter(letterId, at, actor);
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

    choices: (actor) =>
      translated(async () => {
        await authorize(executor, actor, 'outreach.manage');
        const rows = await executor<
          { kind: LetterKind; model: string; offered: number; taken: number }[]
        >`
          select l.kind, v.model, count(distinct v.letter_id)::int as offered,
            count(distinct v.letter_id) filter (where v.taken_at is not null)::int as taken
          from outreach_variants v join outreach_letters l on l.id = v.letter_id
          where v.status = 'written' and v.model is not null and v.letter_id in (
            select letter_id from outreach_variants
            where status = 'written' and model is not null
            group by letter_id having count(distinct model) > 1 and bool_or(taken_at is not null)
          )
          group by l.kind, v.model order by l.kind, 3 desc, v.model
        `;
        return rows.map((row) => ({ ...row }));
      }),

    unshown: (limit, actor) =>
      translated(async () => {
        await authorize(executor, actor, 'outreach.work');
        const rows = await executor<
          (AuthorRow & {
            id: string;
            letter_id: OutreachLetterId;
            kind: LetterKind;
            code: string;
            actor_type: ActorType;
            actor_id: string;
            number: number | null;
            failure: VariantFailure | null;
            intent: ReplyIntent | null;
          })[]
        >`
          select v.id::text as id, v.letter_id, l.kind, k.code,
            case when v.actor_type = 'system' then l.seller_type else v.actor_type end as actor_type,
            case when v.actor_type = 'system' then l.seller_id else v.actor_id end as actor_id,
            v.number, v.failure, v.intent, v.provider, v.model, v.task_version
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
            kind: row.kind,
            companyCode: row.code,
            askedBy: { type: row.actor_type, id: row.actor_id },
            ...(row.number === null ? {} : { number: row.number }),
            ...(row.failure === null ? {} : { failure: row.failure }),
            ...(row.intent === null ? {} : { intent: row.intent }),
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
