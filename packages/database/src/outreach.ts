import {
  BOUNCE_WINDOW,
  DomainError,
  LETTERS_TIME_ZONE,
  needsPrincipal,
  type Actor,
  type CalendarDay,
  type CompanyId,
  type OutreachLetterId,
  type OutreachMailboxId,
  type Timestamp,
} from '@roi-dealer/domain';
import { decideAccess, type Permission } from '@roi-dealer/policies';
import { findPrincipal } from './access.js';
import { translated } from './errors.js';
import type { Executor } from './executor.js';

/*
 * The letters to companies beyond their entities (phase 44 part 2b, migration 0036, D-086): the
 * texts of the letters (no events, deleted with the company's contacts and 30 days after sending),
 * the mailboxes' addresses, what a mailbox sent, the addresses a seller opened and a seller's
 * queue. Every query of a seller's work takes the seller: a seller never sees another's letters.
 */

export const ADDRESS_VIEW_OUTCOMES = [
  'shown',
  'limit',
  'locked',
  'do_not_contact',
  'no_mail_server',
  'no_address',
] as const;
export type AddressViewOutcome = (typeof ADDRESS_VIEW_OUTCOMES)[number];

export interface LetterText {
  /** A later letter of a chain is an answer in the same thread: no subject. */
  readonly subject?: string | undefined;
  readonly body: string;
}

export interface MailboxDay {
  /** The letters' day of the mailbox's first letter: its warm-up counts from it. */
  readonly firstSentOn?: CalendarDay | undefined;
  readonly sentToday: number;
}

export interface MailboxRecent {
  /** The mailbox's last letters since its last resume, newest first, at most 50. */
  readonly letters: readonly { readonly bounced: boolean }[];
  /** Complaints since its last resume. */
  readonly complaints: number;
}

export interface AddressViewsDay {
  readonly shown: number;
  /** Attempts refused over the daily limit. */
  readonly refusals: number;
}

export interface QueueItem {
  readonly letterId: OutreachLetterId;
  readonly companyId: CompanyId;
  readonly companyCode: string;
  readonly niche: string;
  readonly area: string;
  readonly step: number;
  readonly dueOn: CalendarDay;
}

export interface OutreachQueries {
  /** Stores a letter's text, replacing an earlier draft's. */
  saveLetterText(
    letterId: OutreachLetterId,
    text: LetterText,
    actor: Actor,
    at: Timestamp,
  ): Promise<void>;
  letterText(letterId: OutreachLetterId, actor: Actor): Promise<LetterText | undefined>;
  saveMailboxAddress(
    mailboxId: OutreachMailboxId,
    address: string,
    actor: Actor,
    at: Timestamp,
  ): Promise<void>;
  mailboxAddress(mailboxId: OutreachMailboxId, actor: Actor): Promise<string | undefined>;
  /** What a mailbox sent: the day of its first letter and its letters of `day` (US Eastern). */
  mailboxDay(mailboxId: OutreachMailboxId, day: CalendarDay, actor: Actor): Promise<MailboxDay>;
  /** A mailbox's letters and complaints since `since` — its last resume. */
  mailboxRecent(
    mailboxId: OutreachMailboxId,
    since: Timestamp,
    actor: Actor,
  ): Promise<MailboxRecent>;
  /** The addresses a seller opened on `day`, and the attempts refused over the limit. */
  addressViews(seller: Actor, day: CalendarDay, actor: Actor): Promise<AddressViewsDay>;
  recordAddressView(
    view: {
      readonly seller: Actor;
      readonly companyId: CompanyId;
      readonly outcome: AddressViewOutcome;
    },
    actor: Actor,
    at: Timestamp,
  ): Promise<void>;
  /**
   * A seller's drafts due by `day`: the later letters of chains first, by due day; then first
   * letters, the highest score first. Only this seller's letters.
   */
  queue(seller: Actor, day: CalendarDay, limit: number, actor: Actor): Promise<QueueItem[]>;
}

async function authorize(executor: Executor, actor: Actor, permission: Permission): Promise<void> {
  const principal = needsPrincipal(actor) ? await findPrincipal(executor, actor) : undefined;
  const decision = decideAccess(actor, permission, principal);
  if (!decision.allowed) {
    throw new DomainError('permission_denied', `The ${actor.type} may not ${permission}`, {
      actor_type: actor.type,
      permission,
      reason: decision.reason,
    });
  }
}

/** Postgres returns `date` as a Date at midnight UTC (sessions run in UTC). */
function calendarDay(value: unknown): CalendarDay {
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  return String(value).slice(0, 10);
}

export function createOutreachQueries(executor: Executor): OutreachQueries {
  return {
    saveLetterText: (letterId, text, actor, at) =>
      translated(async () => {
        await authorize(executor, actor, 'outreach.draft');
        await executor`
          insert into outreach_letter_texts (letter_id, subject, body, recorded_at)
          values (${letterId}, ${text.subject ?? null}, ${text.body}, ${at})
          on conflict (letter_id) do update set
            subject = excluded.subject, body = excluded.body, recorded_at = excluded.recorded_at
        `;
      }),

    letterText: (letterId, actor) =>
      translated(async () => {
        await authorize(executor, actor, 'company.contacts');
        const rows = await executor<{ subject: string | null; body: string }[]>`
          select subject, body from outreach_letter_texts where letter_id = ${letterId}
        `;
        const [row] = rows;
        if (row === undefined) return undefined;
        return { ...(row.subject === null ? {} : { subject: row.subject }), body: row.body };
      }),

    saveMailboxAddress: (mailboxId, address, actor, at) =>
      translated(async () => {
        await authorize(executor, actor, 'outreach.manage');
        await executor`
          insert into mailbox_contacts (mailbox_id, address, recorded_at)
          values (${mailboxId}, ${address.trim().toLowerCase()}, ${at})
          on conflict (mailbox_id) do update set
            address = excluded.address, recorded_at = excluded.recorded_at
        `;
      }),

    mailboxAddress: (mailboxId, actor) =>
      translated(async () => {
        await authorize(executor, actor, 'outreach.work');
        const rows = await executor<{ address: string }[]>`
          select address from mailbox_contacts where mailbox_id = ${mailboxId}
        `;
        return rows[0]?.address;
      }),

    mailboxDay: (mailboxId, day, actor) =>
      translated(async () => {
        await authorize(executor, actor, 'outreach.work');
        const rows = await executor<{ first: Date | string | null; today: string }[]>`
          select min((sent_at at time zone ${LETTERS_TIME_ZONE})::date) as first,
            count(*) filter (
              where (sent_at at time zone ${LETTERS_TIME_ZONE})::date = ${day}::date
            )::text as today
          from outreach_letters where mailbox_id = ${mailboxId} and sent_at is not null
        `;
        const [row] = rows;
        return {
          ...(row?.first === null || row?.first === undefined
            ? {}
            : { firstSentOn: calendarDay(row.first) }),
          sentToday: Number(row?.today ?? 0),
        };
      }),

    mailboxRecent: (mailboxId, since, actor) =>
      translated(async () => {
        await authorize(executor, actor, 'outreach.work');
        const letters = await executor<{ status: string }[]>`
          select status from outreach_letters
          where mailbox_id = ${mailboxId} and sent_at >= ${since}
          order by sent_at desc, id desc limit ${BOUNCE_WINDOW}
        `;
        const complaints = await executor<{ count: string }[]>`
          select count(*)::text as count from outreach_letters
          where mailbox_id = ${mailboxId} and status = 'complained' and updated_at >= ${since}
        `;
        return {
          letters: letters.map((letter) => ({ bounced: letter.status === 'bounced' })),
          complaints: Number(complaints[0]?.count ?? 0),
        };
      }),

    addressViews: (seller, day, actor) =>
      translated(async () => {
        await authorize(executor, actor, 'outreach.work');
        const rows = await executor<{ shown: string; refusals: string }[]>`
          select count(*) filter (where outcome = 'shown')::text as shown,
            count(*) filter (where outcome in ('limit', 'locked'))::text as refusals
          from outreach_address_views
          where seller_type = ${seller.type} and seller_id = ${seller.id}
            and (viewed_at at time zone ${LETTERS_TIME_ZONE})::date = ${day}::date
        `;
        return { shown: Number(rows[0]?.shown ?? 0), refusals: Number(rows[0]?.refusals ?? 0) };
      }),

    recordAddressView: (view, actor, at) =>
      translated(async () => {
        await authorize(executor, actor, 'outreach.work');
        await executor`
          insert into outreach_address_views (seller_type, seller_id, company_id, viewed_at, outcome)
          values (${view.seller.type}, ${view.seller.id}, ${view.companyId}, ${at}, ${view.outcome})
        `;
      }),

    queue: (seller, day, limit, actor) =>
      translated(async () => {
        await authorize(executor, actor, 'outreach.work');
        const rows = await executor<
          {
            id: OutreachLetterId;
            company_id: CompanyId;
            code: string;
            niche: string;
            area: string;
            step: number;
            due_on: Date | string;
          }[]
        >`
          select l.id, l.company_id, k.code, k.niche, k.area, l.step, l.due_on
          from outreach_letters l join companies k on k.id = l.company_id
          where l.seller_type = ${seller.type} and l.seller_id = ${seller.id}
            and l.kind = 'chain' and l.status = 'draft' and l.due_on <= ${day}::date
          order by (l.step = 1), case when l.step = 1 then null else l.due_on end,
            l.score desc nulls last, l.due_on, l.created_at, l.id
          limit ${Math.max(0, Math.min(limit, 200))}
        `;
        return rows.map((row) => ({
          letterId: row.id,
          companyId: row.company_id,
          companyCode: row.code,
          niche: row.niche,
          area: row.area,
          step: row.step,
          dueOn: calendarDay(row.due_on),
        }));
      }),
  };
}
