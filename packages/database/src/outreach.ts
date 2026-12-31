import {
  BOUNCE_WINDOW,
  DomainError,
  findingWeight,
  LETTERS_TIME_ZONE,
  needsPrincipal,
  repeatKeys,
  replyNoteSchema,
  SITE_FINDINGS,
  type Actor,
  type CalendarDay,
  type CompanyId,
  type EditReason,
  type OutreachLetterId,
  type OutreachMailboxId,
  type OutreachSenderProfile,
  type ReplyNote,
  type SiteFinding,
  type Timestamp,
} from '@roi-dealer/domain';
import { decideAccess, type Permission } from '@roi-dealer/policies';
import { findPrincipal } from './access.js';
import { emailHash } from './clients.js';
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
  /** Beside a drafted answer to a client: its topics and the questions left (step 2b-3c). */
  readonly note?: ReplyNote | undefined;
}

/** Whether another company got the same subject or the same first sentence (step 2b-3b). */
export interface LetterRepeats {
  readonly subject: boolean;
  readonly opening: boolean;
}

export interface MailboxDay {
  /** The letters' day of the mailbox's first letter: its warm-up counts from it. */
  readonly firstSentOn?: CalendarDay | undefined;
  /** Letters to new companies: what the day's limit counts. Answers to clients are over it. */
  readonly sentToday: number;
  /** Letters to new companies a person approved that have not left yet (step 2b-4). */
  readonly approved: number;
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

/**
 * A company the writer may draft a first letter for: what the letter is written from, never its
 * address, phone or site (phase 44 part 2b, D-077).
 */
export interface DraftCandidate {
  readonly companyId: CompanyId;
  readonly code: string;
  /** The version the writer works on: recorded once in `agent_work`. */
  readonly version: number;
  readonly niche: string;
  readonly area: string;
  /** The name from open data: the letter greets the company by it. */
  readonly business?: string | undefined;
  /** What the robot's AI pass wrote about the site; absent when it did not. */
  readonly description?: string | undefined;
  /** The findings of its latest check. */
  readonly findings: readonly SiteFinding[];
  /** Why a person sent the company's last letter back to the writer («Переписать»). */
  readonly rewriteReason?: EditReason | undefined;
}

/**
 * The first letters of a niche and a template that reached a company (not returned) and how many
 * of those companies replied (D-086): replies count per company over its whole chain.
 */
export interface ReplyStats {
  readonly niche: string;
  readonly template: string;
  /** Companies whose chain finished: replied, or the first letter is older than `since`. */
  readonly finished: number;
  readonly replied: number;
}

/** What a seller's card shows of the company of their own letter: never its address or phone. */
export interface LetterFacts {
  readonly companyId: CompanyId;
  readonly companyCode: string;
  readonly niche: string;
  readonly area: string;
  /** The name from open data: the letter greets the company by it. */
  readonly business?: string | undefined;
  readonly description?: string | undefined;
  /** The findings of the company's latest site check. */
  readonly findings: readonly SiteFinding[];
}

/** The business address of the company of a seller's own letter, opened at the moment of sending. */
export interface LetterAddress {
  readonly companyId: CompanyId;
  readonly email?: string | undefined;
  /** The address said no to our letters (`do_not_contact`). */
  readonly refused: boolean;
}

export interface OutreachQueries {
  /** Stores a letter's text, replacing an earlier draft's. */
  saveLetterText(
    letterId: OutreachLetterId,
    text: LetterText,
    actor: Actor,
    at: Timestamp,
  ): Promise<void>;
  /** The text of a letter — only for its seller, or the owner. */
  letterText(letterId: OutreachLetterId, actor: Actor): Promise<LetterText | undefined>;
  /**
   * Whether a first letter written since `since` — other than `except` — has the same subject or
   * the same first sentence. It answers yes or no, never with another letter's words.
   */
  letterRepeats(
    text: LetterText,
    options: { readonly since: Timestamp; readonly except?: OutreachLetterId | undefined },
    actor: Actor,
  ): Promise<LetterRepeats>;
  saveMailboxAddress(
    mailboxId: OutreachMailboxId,
    address: string,
    actor: Actor,
    at: Timestamp,
  ): Promise<void>;
  mailboxAddress(mailboxId: OutreachMailboxId, actor: Actor): Promise<string | undefined>;
  /**
   * What a mailbox sent to new companies: the day of its first letter and its letters of `day` (US
   * Eastern); and what waits in it to leave. Answers to clients are not counted.
   */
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
   * letters, the highest score first. Only this seller's letters. A draft whose text went with the
   * company's contact (a refusal of its address, `/forget`, the retention) is not a letter any more.
   */
  queue(seller: Actor, day: CalendarDay, limit: number, actor: Actor): Promise<QueueItem[]>;
  /** How many letters of a seller's chains are due by `day` and have not left, approved or not. */
  waitingDrafts(seller: Actor, day: CalendarDay, actor: Actor): Promise<number>;
  /**
   * Companies for a first letter: checked, with a business address that is not in
   * `do_not_contact`, a site the robot did not judge foreign to the niche, no live chain letter to
   * it or to the same address, and a version `agent` has not worked on; one per address. A
   * working site must be read by the robot of `robotVersion` or later: a letter never names what
   * an older one read worse. In each niche at most `perNiche`, the heaviest findings first
   * (`findingWeight`, the queue's order within a niche), then the oldest.
   */
  draftCandidates(
    options: {
      readonly agent: string;
      readonly perNiche: number;
      readonly robotVersion: string;
    },
    actor: Actor,
  ): Promise<DraftCandidate[]>;
  /** Replies by niche and template over the chains whose first letter is older than `finishedBefore`. */
  replyStats(finishedBefore: Timestamp, actor: Actor): Promise<ReplyStats[]>;
  /** Stores or replaces how `seller` signs letters (D-095). */
  saveSender(
    seller: Actor,
    sender: OutreachSenderProfile,
    actor: Actor,
    at: Timestamp,
  ): Promise<void>;
  sender(seller: Actor, actor: Actor): Promise<OutreachSenderProfile | undefined>;
  /** The facts of the company of a letter — only for the letter's own seller, or the owner. */
  letterFacts(letterId: OutreachLetterId, actor: Actor): Promise<LetterFacts | undefined>;
  /** The business address of the company of a letter — only for its seller, or the owner. */
  letterAddress(letterId: OutreachLetterId, actor: Actor): Promise<LetterAddress | undefined>;
}

export async function authorize(
  executor: Executor,
  actor: Actor,
  permission: Permission,
): Promise<void> {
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

/**
 * A seller works only with their own letters and signature; the owner with every one (D-068), and
 * the system does for all of them what each has approved (ADR-0031).
 */
export function assertOwnWork(
  actor: Actor,
  seller: { readonly type: string; readonly id: string },
): void {
  if (actor.type === 'owner' || actor.type === 'system') return;
  if (actor.type === seller.type && actor.id === seller.id) return;
  throw new DomainError('permission_denied', 'A seller works only with their own letters', {
    actor_type: actor.type,
  });
}

export interface LetterTextRow {
  readonly subject: string | null;
  readonly body: string;
  readonly note: unknown;
}

/** A stored text of a letter; a note this version cannot read is left out. */
export function letterTextOf(row: LetterTextRow): LetterText {
  const note = replyNoteSchema.safeParse(row.note);
  return {
    ...(row.subject === null ? {} : { subject: row.subject }),
    body: row.body,
    ...(note.success ? { note: note.data } : {}),
  };
}

interface SenderRow {
  readonly name: string;
  readonly role: string;
  readonly company: string;
  readonly postal_address: string;
  readonly site: string | null;
}

interface LetterFactsRow {
  readonly seller_type: string;
  readonly seller_id: string;
  readonly company_id: CompanyId;
  readonly code: string;
  readonly niche: string;
  readonly area: string;
  readonly business: string | null;
  readonly site_description: string | null;
  readonly findings: unknown;
}

/** Postgres returns `date` as a Date at midnight UTC (sessions run in UTC). */
function calendarDay(value: unknown): CalendarDay {
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  return String(value).slice(0, 10);
}

const KNOWN_FINDINGS = new Set<string>(SITE_FINDINGS);

/** The findings of a check as stored; codes this version does not know are left out. */
export function readFindings(raw: unknown): SiteFinding[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter(
    (item): item is SiteFinding =>
      typeof item === 'object' &&
      item !== null &&
      KNOWN_FINDINGS.has(String((item as { code?: unknown }).code)),
  );
}

export function createOutreachQueries(executor: Executor): OutreachQueries {
  return {
    saveLetterText: (letterId, text, actor, at) =>
      translated(async () => {
        await authorize(executor, actor, 'outreach.draft');
        const keys = repeatKeys(text);
        await executor`
          insert into outreach_letter_texts
            (letter_id, subject, body, note, subject_key, opening_key, recorded_at)
          values (${letterId}, ${text.subject ?? null}, ${text.body},
            ${text.note === undefined ? null : executor.json({ ...text.note })},
            ${keys.subject ?? null}, ${keys.opening ?? null}, ${at})
          on conflict (letter_id) do update set
            subject = excluded.subject, body = excluded.body, note = excluded.note,
            subject_key = excluded.subject_key, opening_key = excluded.opening_key,
            recorded_at = excluded.recorded_at
        `;
      }),

    letterText: (letterId, actor) =>
      translated(async () => {
        await authorize(executor, actor, 'company.contacts');
        const rows = await executor<(LetterTextRow & { seller_type: string; seller_id: string })[]>`
          select t.subject, t.body, t.note, l.seller_type, l.seller_id
          from outreach_letter_texts t join outreach_letters l on l.id = t.letter_id
          where t.letter_id = ${letterId}
        `;
        const [row] = rows;
        if (row === undefined) return undefined;
        assertOwnWork(actor, { type: row.seller_type, id: row.seller_id });
        return letterTextOf(row);
      }),

    letterRepeats: (text, options, actor) =>
      translated(async () => {
        await authorize(executor, actor, 'outreach.draft');
        const keys = repeatKeys(text);
        const rows = await executor<{ subject: boolean; opening: boolean }[]>`
          select coalesce(bool_or(t.subject_key = ${keys.subject ?? null}), false) as subject,
            coalesce(bool_or(t.opening_key = ${keys.opening ?? null}), false) as opening
          from outreach_letter_texts t join outreach_letters l on l.id = t.letter_id
          where l.kind = 'chain' and l.step = 1 and l.status <> 'cancelled'
            and t.recorded_at >= ${options.since}
            and l.id is distinct from ${options.except ?? null}::uuid
        `;
        const [row] = rows;
        return { subject: row?.subject ?? false, opening: row?.opening ?? false };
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
        const rows = await executor<
          { first: Date | string | null; today: string; approved: string }[]
        >`
          select min((sent_at at time zone ${LETTERS_TIME_ZONE})::date) as first,
            count(*) filter (
              where (sent_at at time zone ${LETTERS_TIME_ZONE})::date = ${day}::date
            )::text as today,
            count(*) filter (where status = 'approved')::text as approved
          from outreach_letters where mailbox_id = ${mailboxId} and kind = 'chain'
        `;
        const [row] = rows;
        return {
          ...(row?.first === null || row?.first === undefined
            ? {}
            : { firstSentOn: calendarDay(row.first) }),
          sentToday: Number(row?.today ?? 0),
          approved: Number(row?.approved ?? 0),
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
            and exists (select 1 from outreach_letter_texts t where t.letter_id = l.id)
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

    waitingDrafts: (seller, day, actor) =>
      translated(async () => {
        await authorize(executor, actor, 'outreach.work');
        const rows = await executor<{ count: string }[]>`
          select count(*)::text as count from outreach_letters l
          where l.seller_type = ${seller.type} and l.seller_id = ${seller.id}
            and l.kind = 'chain' and l.status in ('draft', 'approved')
            and l.due_on <= ${day}::date
            and exists (select 1 from outreach_letter_texts t where t.letter_id = l.id)
        `;
        return Number(rows[0]?.count ?? 0);
      }),

    draftCandidates: (options, actor) =>
      translated(async () => {
        await authorize(executor, actor, 'outreach.draft');
        // The weights are code's (`findingWeight`); the query only adds up the heaviest three.
        const weights = executor.json(
          Object.fromEntries(SITE_FINDINGS.map((code) => [code, findingWeight(code)])),
        );
        const rows = await executor<
          {
            id: CompanyId;
            code: string;
            version: number;
            niche: string;
            area: string;
            business: string | null;
            site_description: string | null;
            findings: unknown;
            rewrite_reason: EditReason | null;
          }[]
        >`
          select id, code, version, niche, area, business, site_description, findings, (
            select e.reason from outreach_edits e join outreach_letters l on l.id = e.letter_id
            where l.company_id = ranked.id and e.action = 'rewrite' order by e.id desc limit 1
          ) as rewrite_reason
          from (
            select candidates.*, row_number() over (
              partition by niche order by weight desc, created_at, id
            ) as place
            from (
            select distinct on (lower(c.email)) k.id, k.code, k.version, k.niche, k.area,
              k.created_at, c.business, c.site_description, last.findings,
              coalesce((
                select sum(w) from (
                  select coalesce((${weights}::jsonb ->> (f ->> 'code'))::numeric, 0) as w
                  from jsonb_array_elements(last.findings) f order by w desc limit 3
                ) top
              ), 0) as weight
            from companies k
            join company_contacts c on c.company_id = k.id
            join lateral (
              select findings, robot_version from company_checks where company_id = k.id
              order by checked_at desc, id desc limit 1
            ) last on true
            where k.status = 'checked' and c.email is not null
              and c.site_business is distinct from false
              and (
                string_to_array(last.robot_version, '.')::int[]
                  >= string_to_array(${options.robotVersion}, '.')::int[]
                or last.findings @> '[{"code": "no_site"}]'::jsonb
                or last.findings @> '[{"code": "unreachable"}]'::jsonb
              )
              and not exists (
                select 1 from do_not_contact d
                where d.email_sha256 = encode(sha256(convert_to(lower(btrim(c.email)), 'UTF8')), 'hex')
              )
              and not exists (
                select 1 from outreach_letters l
                where l.company_id = k.id and l.kind = 'chain' and l.status <> 'cancelled'
              )
              and not exists (
                select 1 from outreach_letters l join company_contacts o on o.company_id = l.company_id
                where lower(o.email) = lower(c.email) and l.kind = 'chain' and l.status <> 'cancelled'
              )
              and not exists (
                select 1 from agent_work w
                where w.agent = ${options.agent} and w.subject_type = 'company'
                  and w.subject_id = k.id and w.subject_version = k.version
              )
            order by lower(c.email), k.created_at, k.id
            ) candidates
          ) ranked
          where place <= ${Math.max(0, Math.min(options.perNiche, 200))}
          order by niche, place
        `;
        return rows.map((row) => ({
          companyId: row.id,
          code: row.code,
          version: row.version,
          niche: row.niche,
          area: row.area,
          ...(row.business === null ? {} : { business: row.business }),
          ...(row.site_description === null ? {} : { description: row.site_description }),
          findings: readFindings(row.findings),
          ...(row.rewrite_reason === null ? {} : { rewriteReason: row.rewrite_reason }),
        }));
      }),

    replyStats: (finishedBefore, actor) =>
      translated(async () => {
        await authorize(executor, actor, 'outreach.work');
        const rows = await executor<
          { niche: string; template: string; finished: string; replied: string }[]
        >`
          select niche, template, count(*)::text as finished,
            count(*) filter (where replied)::text as replied
          from (
            select k.niche, l.template,
              exists (
                select 1 from outreach_outcomes o where o.company_id = l.company_id
              ) as replied
            from outreach_letters l join companies k on k.id = l.company_id
            where l.kind = 'chain' and l.step = 1 and l.sent_at < ${finishedBefore}
              and l.status <> 'bounced'
          ) first_letters
          group by niche, template order by niche, template
        `;
        return rows.map((row) => ({
          niche: row.niche,
          template: row.template,
          finished: Number(row.finished),
          replied: Number(row.replied),
        }));
      }),

    saveSender: (seller, sender, actor, at) =>
      translated(async () => {
        await authorize(executor, actor, 'outreach.work');
        assertOwnWork(actor, seller);
        await executor`
          insert into outreach_senders (
            seller_type, seller_id, name, role, company, postal_address, site, updated_at
          ) values (
            ${seller.type}, ${seller.id}, ${sender.name}, ${sender.role}, ${sender.company},
            ${sender.postalAddress}, ${sender.site ?? null}, ${at}
          )
          on conflict (seller_type, seller_id) do update set
            name = excluded.name, role = excluded.role, company = excluded.company,
            postal_address = excluded.postal_address, site = excluded.site,
            updated_at = excluded.updated_at
        `;
      }),

    sender: (seller, actor) =>
      translated(async () => {
        await authorize(executor, actor, 'outreach.work');
        assertOwnWork(actor, seller);
        const rows = await executor<SenderRow[]>`
          select name, role, company, postal_address, site from outreach_senders
          where seller_type = ${seller.type} and seller_id = ${seller.id}
        `;
        const [row] = rows;
        if (row === undefined) return undefined;
        return {
          name: row.name,
          role: row.role,
          company: row.company,
          postalAddress: row.postal_address,
          ...(row.site === null ? {} : { site: row.site }),
        };
      }),

    letterFacts: (letterId, actor) =>
      translated(async () => {
        await authorize(executor, actor, 'outreach.work');
        const rows = await executor<LetterFactsRow[]>`
          select l.seller_type, l.seller_id, k.id as company_id, k.code, k.niche, k.area,
            c.business, c.site_description,
            (select h.findings from company_checks h where h.company_id = k.id
              order by h.checked_at desc, h.id desc limit 1) as findings
          from outreach_letters l
          join companies k on k.id = l.company_id
          left join company_contacts c on c.company_id = k.id
          where l.id = ${letterId}
        `;
        const [row] = rows;
        if (row === undefined) return undefined;
        assertOwnWork(actor, { type: row.seller_type, id: row.seller_id });
        return {
          companyId: row.company_id,
          companyCode: row.code,
          niche: row.niche,
          area: row.area,
          ...(row.business === null ? {} : { business: row.business }),
          ...(row.site_description === null ? {} : { description: row.site_description }),
          findings: readFindings(row.findings),
        };
      }),

    letterAddress: (letterId, actor) =>
      translated(async () => {
        await authorize(executor, actor, 'outreach.work');
        const rows = await executor<
          {
            seller_type: string;
            seller_id: string;
            company_id: CompanyId;
            email: string | null;
          }[]
        >`
          select l.seller_type, l.seller_id, l.company_id, c.email
          from outreach_letters l left join company_contacts c on c.company_id = l.company_id
          where l.id = ${letterId}
        `;
        const [row] = rows;
        if (row === undefined) return undefined;
        assertOwnWork(actor, { type: row.seller_type, id: row.seller_id });
        if (row.email === null) return { companyId: row.company_id, refused: false };
        const refused = await executor`
          select 1 from do_not_contact where email_sha256 = ${emailHash(row.email)}
        `;
        return { companyId: row.company_id, email: row.email, refused: refused.length > 0 };
      }),
  };
}
