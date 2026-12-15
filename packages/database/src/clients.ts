import { createHash } from 'node:crypto';
import {
  DomainError,
  DONE_CLIENT_RETENTION_DAYS,
  LOST_CLIENT_RETENTION_DAYS,
  needsPrincipal,
  timestampMs,
  toTimestamp,
  type Actor,
  type ClientChannel,
  type ClientContactSource,
  type ClientId,
  type ClientStatus,
  type Timestamp,
} from '@roi-dealer/domain';
import { decideAccess } from '@roi-dealer/policies';
import { findPrincipal } from './access.js';
import { translated } from './errors.js';
import type { Executor } from './executor.js';

/*
 * Contacts of agency clients (phase 20c, ADR-0020, migration 0031). Names, sites, emails and
 * phones live only in `client_contacts`: no events, deleted for real — by hand, by /forget and
 * after the retention period (D-048). People who said no stay in `do_not_contact` as a SHA-256
 * of their email, never the email itself. Every call needs `client.manage`.
 */

export interface ClientContact {
  readonly clientId: ClientId;
  readonly business?: string | undefined;
  readonly site?: string | undefined;
  readonly person?: string | undefined;
  readonly email?: string | undefined;
  /** `+<digits>`. */
  readonly phone?: string | undefined;
  readonly orderLink?: string | undefined;
  readonly source: ClientContactSource;
}

export interface ClientFunnelCount {
  readonly status: ClientStatus;
  readonly channel: ClientChannel;
  readonly count: number;
}

export interface ClientRevenue {
  readonly clientId: ClientId;
  readonly amountCents: number;
  readonly payments: number;
}

export interface ClientQueries {
  /** Stores or replaces the client's contact. */
  saveContact(contact: ClientContact, actor: Actor, at: Timestamp): Promise<void>;
  /** The contact, for the owner's «показать контакт». */
  contact(clientId: ClientId, actor: Actor): Promise<ClientContact | undefined>;
  /** Deletes the client's contact; returns whether there was one. */
  eraseContact(clientId: ClientId, actor: Actor): Promise<boolean>;
  /** Deletes every contact with this email (a person's request); returns how many. */
  forgetEmail(email: string, actor: Actor): Promise<number>;
  /** How many client contacts hold this email (the /forget question). */
  countByEmail(email: string, actor: Actor): Promise<number>;
  /** Records that this email refused letters (its SHA-256 only). */
  refuse(email: string, actor: Actor, at: Timestamp): Promise<void>;
  /** Whether this email refused letters. */
  refused(email: string, actor: Actor): Promise<boolean>;
  /** Deletes contacts past the retention of D-063 (lost: 365 days, done: 1 095 days). */
  purgeContacts(now: Timestamp, actor: Actor): Promise<number>;
  /** Clients by status and channel. */
  funnel(actor: Actor): Promise<ClientFunnelCount[]>;
  /** Money of each client in the period: payments minus reversals. */
  revenue(
    period: { readonly from: Timestamp; readonly to: Timestamp },
    actor: Actor,
  ): Promise<ClientRevenue[]>;
}

/** SHA-256 of the trimmed, lower-case email: what `do_not_contact` keeps. */
export function emailHash(email: string): string {
  return createHash('sha256').update(email.trim().toLowerCase()).digest('hex');
}

async function authorize(executor: Executor, actor: Actor): Promise<void> {
  const principal = needsPrincipal(actor) ? await findPrincipal(executor, actor) : undefined;
  const decision = decideAccess(actor, 'client.manage', principal);
  if (!decision.allowed) {
    throw new DomainError('permission_denied', `The ${actor.type} may not client.manage`, {
      actor_type: actor.type,
      permission: 'client.manage',
      reason: decision.reason,
    });
  }
}

type ContactRow = {
  client_id: ClientId;
  business: string | null;
  site: string | null;
  person: string | null;
  email: string | null;
  phone: string | null;
  order_link: string | null;
  source: ClientContactSource;
};

const DAY_MS = 86_400_000;

export function createClientQueries(executor: Executor): ClientQueries {
  return {
    saveContact: (contact, actor, at) =>
      translated(async () => {
        await authorize(executor, actor);
        await executor`
          insert into client_contacts
            (client_id, business, site, person, email, phone, order_link, source, recorded_at,
             updated_at)
          values (${contact.clientId}, ${contact.business ?? null}, ${contact.site ?? null},
            ${contact.person ?? null}, ${contact.email ?? null}, ${contact.phone ?? null},
            ${contact.orderLink ?? null}, ${contact.source}, ${at}, ${at})
          on conflict (client_id) do update set
            business = excluded.business, site = excluded.site, person = excluded.person,
            email = excluded.email, phone = excluded.phone, order_link = excluded.order_link,
            source = excluded.source, updated_at = excluded.updated_at
        `;
      }),

    contact: (clientId, actor) =>
      translated(async () => {
        await authorize(executor, actor);
        const rows = await executor<ContactRow[]>`
          select client_id, business, site, person, email, phone, order_link, source
          from client_contacts where client_id = ${clientId}
        `;
        const [row] = rows;
        if (row === undefined) return undefined;
        return {
          clientId: row.client_id,
          source: row.source,
          ...(row.business === null ? {} : { business: row.business }),
          ...(row.site === null ? {} : { site: row.site }),
          ...(row.person === null ? {} : { person: row.person }),
          ...(row.email === null ? {} : { email: row.email }),
          ...(row.phone === null ? {} : { phone: row.phone }),
          ...(row.order_link === null ? {} : { orderLink: row.order_link }),
        };
      }),

    eraseContact: (clientId, actor) =>
      translated(async () => {
        await authorize(executor, actor);
        const rows = await executor`
          delete from client_contacts where client_id = ${clientId} returning client_id
        `;
        return rows.length > 0;
      }),

    forgetEmail: (email, actor) =>
      translated(async () => {
        await authorize(executor, actor);
        const rows = await executor`
          delete from client_contacts where lower(email) = ${email.trim().toLowerCase()}
          returning client_id
        `;
        return rows.length;
      }),

    countByEmail: (email, actor) =>
      translated(async () => {
        await authorize(executor, actor);
        const rows = await executor<{ count: string }[]>`
          select count(*)::text as count from client_contacts
          where lower(email) = ${email.trim().toLowerCase()}
        `;
        return Number(rows[0]?.count ?? 0);
      }),

    refuse: (email, actor, at) =>
      translated(async () => {
        await authorize(executor, actor);
        await executor`
          insert into do_not_contact (email_sha256, recorded_at)
          values (${emailHash(email)}, ${at}) on conflict (email_sha256) do nothing
        `;
      }),

    refused: (email, actor) =>
      translated(async () => {
        await authorize(executor, actor);
        const rows = await executor`
          select 1 from do_not_contact where email_sha256 = ${emailHash(email)}
        `;
        return rows.length > 0;
      }),

    purgeContacts: (now, actor) =>
      translated(async () => {
        await authorize(executor, actor);
        const nowMs = timestampMs(now);
        const lostBefore = toTimestamp(new Date(nowMs - LOST_CLIENT_RETENTION_DAYS * DAY_MS));
        const doneBefore = toTimestamp(new Date(nowMs - DONE_CLIENT_RETENTION_DAYS * DAY_MS));
        const rows = await executor`
          delete from client_contacts c using clients k
          where k.id = c.client_id
            and ((k.status = 'lost' and k.updated_at < ${lostBefore})
              or (k.status = 'done' and k.updated_at < ${doneBefore}))
          returning c.client_id
        `;
        return rows.length;
      }),

    funnel: (actor) =>
      translated(async () => {
        await authorize(executor, actor);
        const rows = await executor<
          { status: ClientStatus; channel: ClientChannel; count: string }[]
        >`
          select status, channel, count(*)::text as count from clients
          group by status, channel order by status, channel
        `;
        return rows.map((row) => ({
          status: row.status,
          channel: row.channel,
          count: Number(row.count),
        }));
      }),

    revenue: (period, actor) =>
      translated(async () => {
        await authorize(executor, actor);
        const rows = await executor<
          { client_id: ClientId; amount_cents: string; payments: string }[]
        >`
          select client_id,
            sum(case when reversal_of is null then amount_usd_cents else -amount_usd_cents end)::text
              as amount_cents,
            count(*) filter (where reversal_of is null)::text as payments
          from revenue_entries
          where client_id is not null and kind = 'payment'
            and received_at >= ${period.from} and received_at < ${period.to}
          group by client_id order by 2 desc
        `;
        return rows.map((row) => ({
          clientId: row.client_id,
          amountCents: Number(row.amount_cents),
          payments: Number(row.payments),
        }));
      }),
  };
}
