import {
  clientTextsSince,
  DomainError,
  LETTER_TEXT_RETENTION_DAYS,
  LOST_COMPANY_RETENTION_DAYS,
  needsPrincipal,
  SITE_CHECK_INTERVAL_DAYS,
  SITE_FINDINGS,
  timestampMs,
  toTimestamp,
  UNCONTACTED_COMPANY_RETENTION_DAYS,
  WON_COMPANY_RETENTION_DAYS,
  type Actor,
  type CompanyId,
  type CompanyStatus,
  type SiteFinding,
  type SiteFindingCode,
  type Timestamp,
} from '@roi-dealer/domain';
import { decideAccess, type Permission } from '@roi-dealer/policies';
import { findPrincipal } from './access.js';
import { emailHash } from './clients.js';
import { translated } from './errors.js';
import type { Executor } from './executor.js';

/*
 * The outreach base beyond the company entity (phase 44, ADR-0028, migration 0035).
 * Names, sites, phones, addresses and business emails live only in `company_contacts`: no events,
 * deleted for real — by a refusal, by /forget and after the retention period. What the site robot
 * found is `company_checks`: codes and numbers, never page text. Contacts need `company.contacts`,
 * checks and counts `company.write`.
 */

export const COMPANY_EMAIL_SOURCES = ['site', 'open_data', 'manual'] as const;
export type CompanyEmailSource = (typeof COMPANY_EMAIL_SOURCES)[number];

export interface CompanyContact {
  readonly companyId: CompanyId;
  readonly business?: string | undefined;
  readonly site?: string | undefined;
  /** `+<digits>`. */
  readonly phone?: string | undefined;
  readonly address?: string | undefined;
  readonly email?: string | undefined;
  readonly emailSource?: CompanyEmailSource | undefined;
}

/**
 * What the robot's AI pass said about the home page it had just read (`describe-site`, D-077):
 * set only by `saveSiteDescription`, cleared when the site changes.
 */
export interface SiteDescription {
  /** The page is a working site of a business of the company's niche. */
  readonly business: boolean;
  /** At most 300 characters code accepted (`toSiteDescription`); only for a business site. */
  readonly text?: string | undefined;
}

/** A contact as stored: with what the robot's AI pass said about the site. */
export interface StoredCompanyContact extends CompanyContact {
  readonly description?: SiteDescription | undefined;
}

export interface CompanyCheck {
  readonly companyId: CompanyId;
  readonly checkedAt: Timestamp;
  /** The version of the robot's rules, like `1.0`. */
  readonly robotVersion: string;
  /** How many pages the robot read: 0–2. */
  readonly pages: number;
  readonly findings: readonly SiteFinding[];
}

/** A company the robot should check: its code and site. */
export interface CompanyToCheck {
  readonly companyId: CompanyId;
  readonly code: string;
  readonly site?: string | undefined;
}

export interface CompanyCount {
  readonly niche: string;
  readonly area: string;
  readonly status: CompanyStatus;
  readonly count: number;
}

export interface FindingShare {
  readonly niche: string;
  readonly area: string;
  readonly code: SiteFindingCode;
  /** Companies whose last check has the finding. */
  readonly count: number;
  /** Companies with a check. */
  readonly checked: number;
}

export interface CompanyQueries {
  /**
   * Stores or replaces a company's contact; an email in `do_not_contact` is never stored. The
   * site's description stays, unless the site changed.
   */
  saveContact(contact: CompanyContact, actor: Actor, at: Timestamp): Promise<void>;
  contact(companyId: CompanyId, actor: Actor): Promise<StoredCompanyContact | undefined>;
  /** Sets what the robot's AI pass said about the site, or clears it (`undefined`). */
  saveSiteDescription(
    companyId: CompanyId,
    description: SiteDescription | undefined,
    actor: Actor,
    at: Timestamp,
  ): Promise<void>;
  /** Deletes a company's contact; returns whether there was one. */
  eraseContact(companyId: CompanyId, actor: Actor): Promise<boolean>;
  /** Deletes every company contact with this email (a person's request); returns how many. */
  forgetEmail(email: string, actor: Actor): Promise<number>;
  /**
   * Deletes contacts past their retention: not written to for 365 days, lost for 365 days, or a
   * client for 1 095 days — with the texts of their letters; and the texts of cancelled drafts and
   * of letters sent more than 30 days ago (phase 44 part 2b).
   */
  purgeContacts(now: Timestamp, actor: Actor): Promise<number>;
  recordCheck(check: CompanyCheck, actor: Actor): Promise<void>;
  /** The last check of a company. */
  lastCheck(companyId: CompanyId, actor: Actor): Promise<CompanyCheck | undefined>;
  /**
   * The last check since `since` of any company with this site: several companies of a chain
   * share one site, and the robot reads a site at most once in `SITE_CHECK_INTERVAL_DAYS`.
   */
  lastCheckOfSite(site: string, since: Timestamp, actor: Actor): Promise<CompanyCheck | undefined>;
  /**
   * Companies the robot should check now, oldest first: found or checked, never checked or last
   * checked more than `SITE_CHECK_INTERVAL_DAYS` ago.
   */
  dueForCheck(now: Timestamp, limit: number, actor: Actor): Promise<CompanyToCheck[]>;
  /** Companies by niche, area and status. */
  counts(actor: Actor): Promise<CompanyCount[]>;
  /** How many checked companies of each niche and area have each finding — for the news. */
  findingShares(actor: Actor): Promise<FindingShare[]>;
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

type ContactRow = {
  company_id: CompanyId;
  business: string | null;
  site: string | null;
  phone: string | null;
  address: string | null;
  email: string | null;
  email_source: CompanyEmailSource | null;
  site_business: boolean | null;
  site_description: string | null;
};

type CheckRow = {
  company_id: CompanyId;
  checked_at: Date;
  robot_version: string;
  pages: number;
  findings: SiteFinding[];
};

const DAY_MS = 86_400_000;
const KNOWN_FINDINGS = new Set<string>(SITE_FINDINGS);

function readFindings(raw: unknown): SiteFinding[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter(
    (item): item is SiteFinding =>
      typeof item === 'object' &&
      item !== null &&
      KNOWN_FINDINGS.has(String((item as { code?: unknown }).code)),
  );
}

function toCheck(row: CheckRow): CompanyCheck {
  return {
    companyId: row.company_id,
    checkedAt: toTimestamp(row.checked_at),
    robotVersion: row.robot_version,
    pages: row.pages,
    findings: readFindings(row.findings),
  };
}

export function createCompanyQueries(executor: Executor): CompanyQueries {
  return {
    saveContact: (contact, actor, at) =>
      translated(async () => {
        await authorize(executor, actor, 'company.contacts');
        let email = contact.email?.trim().toLowerCase();
        let emailSource = contact.emailSource;
        if (email !== undefined) {
          const refused = await executor`
            select 1 from do_not_contact where email_sha256 = ${emailHash(email)}
          `;
          if (refused.length > 0) {
            email = undefined;
            emailSource = undefined;
          }
        }
        if (email === undefined) emailSource = undefined;
        await executor`
          insert into company_contacts
            (company_id, business, site, phone, address, email, email_source, recorded_at,
             updated_at)
          values (${contact.companyId}, ${contact.business ?? null}, ${contact.site ?? null},
            ${contact.phone ?? null}, ${contact.address ?? null}, ${email ?? null},
            ${emailSource ?? null}, ${at}, ${at})
          on conflict (company_id) do update set
            business = excluded.business, site = excluded.site, phone = excluded.phone,
            address = excluded.address, email = excluded.email,
            email_source = excluded.email_source, updated_at = excluded.updated_at,
            site_business = case when company_contacts.site is distinct from excluded.site
              then null else company_contacts.site_business end,
            site_description = case when company_contacts.site is distinct from excluded.site
              then null else company_contacts.site_description end
        `;
      }),

    contact: (companyId, actor) =>
      translated(async () => {
        await authorize(executor, actor, 'company.contacts');
        const rows = await executor<ContactRow[]>`
          select company_id, business, site, phone, address, email, email_source, site_business,
            site_description
          from company_contacts where company_id = ${companyId}
        `;
        const [row] = rows;
        if (row === undefined) return undefined;
        return {
          companyId: row.company_id,
          ...(row.business === null ? {} : { business: row.business }),
          ...(row.site === null ? {} : { site: row.site }),
          ...(row.phone === null ? {} : { phone: row.phone }),
          ...(row.address === null ? {} : { address: row.address }),
          ...(row.email === null ? {} : { email: row.email }),
          ...(row.email_source === null ? {} : { emailSource: row.email_source }),
          ...(row.site_business === null
            ? {}
            : {
                description: {
                  business: row.site_business,
                  ...(row.site_description === null ? {} : { text: row.site_description }),
                },
              }),
        };
      }),

    saveSiteDescription: (companyId, description, actor, at) =>
      translated(async () => {
        await authorize(executor, actor, 'company.contacts');
        const text = description?.business === true ? (description.text ?? null) : null;
        await executor`
          update company_contacts set
            site_business = ${description?.business ?? null}, site_description = ${text},
            updated_at = greatest(updated_at, ${at}::timestamptz)
          where company_id = ${companyId}
        `;
      }),

    eraseContact: (companyId, actor) =>
      translated(async () => {
        await authorize(executor, actor, 'company.contacts');
        // The texts of its letters and its own words go with the contacts (phase 44 part 2b).
        await executor`
          delete from outreach_letter_texts t using outreach_letters l
          where l.id = t.letter_id and l.company_id = ${companyId}
        `;
        await executor`
          delete from outreach_client_texts t using outreach_letters l
          where l.id = t.letter_id and l.company_id = ${companyId}
        `;
        const rows = await executor`
          delete from company_contacts where company_id = ${companyId} returning company_id
        `;
        return rows.length > 0;
      }),

    forgetEmail: (email, actor) =>
      translated(async () => {
        await authorize(executor, actor, 'company.contacts');
        const address = email.trim().toLowerCase();
        await executor`
          delete from outreach_letter_texts t using outreach_letters l, company_contacts c
          where l.id = t.letter_id and c.company_id = l.company_id and lower(c.email) = ${address}
        `;
        await executor`
          delete from outreach_client_texts t using outreach_letters l, company_contacts c
          where l.id = t.letter_id and c.company_id = l.company_id and lower(c.email) = ${address}
        `;
        const rows = await executor`
          delete from company_contacts where lower(email) = ${address}
          returning company_id
        `;
        return rows.length;
      }),

    purgeContacts: (now, actor) =>
      translated(async () => {
        await authorize(executor, actor, 'company.contacts');
        const nowMs = timestampMs(now);
        const uncontactedBefore = toTimestamp(
          new Date(nowMs - UNCONTACTED_COMPANY_RETENTION_DAYS * DAY_MS),
        );
        const lostBefore = toTimestamp(new Date(nowMs - LOST_COMPANY_RETENTION_DAYS * DAY_MS));
        const wonBefore = toTimestamp(new Date(nowMs - WON_COMPANY_RETENTION_DAYS * DAY_MS));
        const textsBefore = toTimestamp(new Date(nowMs - LETTER_TEXT_RETENTION_DAYS * DAY_MS));
        const rows = await executor<{ company_id: CompanyId }[]>`
          delete from company_contacts c using companies k
          where k.id = c.company_id
            and ((k.status in ('found', 'checked', 'queued') and c.recorded_at < ${uncontactedBefore})
              or (k.status = 'lost' and k.updated_at < ${lostBefore})
              or (k.status = 'won' and k.updated_at < ${wonBefore})
              or k.status = 'do_not_contact')
          returning c.company_id
        `;
        // Texts of letters: with the contacts, of cancelled drafts, and 30 days after sending. An
        // answer to a client lives as long as the client's words: until it leaves, and no longer
        // than `CLIENT_TEXT_RETENTION_HOURS` (step 2b-3c).
        const companies = rows.map((row) => row.company_id);
        const wordsBefore = clientTextsSince(now);
        await executor`
          delete from outreach_letter_texts t using outreach_letters l
          where l.id = t.letter_id
            and (l.company_id = any(${companies}::uuid[])
              or l.status = 'cancelled'
              or (l.sent_at is not null and l.sent_at < ${textsBefore})
              or (l.kind = 'answer' and (l.status not in ('draft', 'approved') or not exists (
                select 1 from outreach_client_texts w
                where w.letter_id = l.id and w.recorded_at >= ${wordsBefore}
              ))))
        `;
        await executor`
          delete from outreach_client_texts t using outreach_letters l
          where l.id = t.letter_id
            and (l.company_id = any(${companies}::uuid[])
              or l.status not in ('draft', 'approved') or t.recorded_at < ${wordsBefore})
        `;
        return rows.length;
      }),

    recordCheck: (check, actor) =>
      translated(async () => {
        await authorize(executor, actor, 'company.write');
        const findings = check.findings.map((finding) =>
          finding.count === undefined
            ? { code: finding.code }
            : { code: finding.code, count: finding.count },
        );
        await executor`
          insert into company_checks (company_id, checked_at, robot_version, pages, findings)
          values (${check.companyId}, ${check.checkedAt}, ${check.robotVersion}, ${check.pages},
            ${executor.json(findings)})
        `;
      }),

    lastCheck: (companyId, actor) =>
      translated(async () => {
        await authorize(executor, actor, 'company.write');
        const rows = await executor<CheckRow[]>`
          select company_id, checked_at, robot_version, pages, findings from company_checks
          where company_id = ${companyId} order by checked_at desc, id desc limit 1
        `;
        const [row] = rows;
        return row === undefined ? undefined : toCheck(row);
      }),

    lastCheckOfSite: (site, since, actor) =>
      translated(async () => {
        await authorize(executor, actor, 'company.write');
        const rows = await executor<CheckRow[]>`
          select k.company_id, k.checked_at, k.robot_version, k.pages, k.findings
          from company_checks k join company_contacts c on c.company_id = k.company_id
          where c.site = ${site} and k.checked_at >= ${since}
          order by k.checked_at desc, k.id desc limit 1
        `;
        const [row] = rows;
        return row === undefined ? undefined : toCheck(row);
      }),

    dueForCheck: (now, limit, actor) =>
      translated(async () => {
        await authorize(executor, actor, 'company.write');
        const before = toTimestamp(new Date(timestampMs(now) - SITE_CHECK_INTERVAL_DAYS * DAY_MS));
        const rows = await executor<{ id: CompanyId; code: string; site: string | null }[]>`
          select k.id, k.code, c.site
          from companies k
          left join company_contacts c on c.company_id = k.id
          left join lateral (
            select max(checked_at) as last from company_checks where company_id = k.id
          ) l on true
          where k.status in ('found', 'checked') and (l.last is null or l.last < ${before})
          order by l.last nulls first, k.created_at, k.id
          limit ${Math.max(0, Math.min(limit, 1_000))}
        `;
        return rows.map((row) => ({
          companyId: row.id,
          code: row.code,
          ...(row.site === null ? {} : { site: row.site }),
        }));
      }),

    counts: (actor) =>
      translated(async () => {
        await authorize(executor, actor, 'company.write');
        const rows = await executor<
          { niche: string; area: string; status: CompanyStatus; count: string }[]
        >`
          select niche, area, status, count(*)::text as count from companies
          group by niche, area, status order by niche, area, status
        `;
        return rows.map((row) => ({ ...row, count: Number(row.count) }));
      }),

    findingShares: (actor) =>
      translated(async () => {
        await authorize(executor, actor, 'company.write');
        const rows = await executor<
          { niche: string; area: string; code: SiteFindingCode; count: string; checked: string }[]
        >`
          with last as (
            select distinct on (company_id) company_id, findings
            from company_checks order by company_id, checked_at desc, id desc
          ),
          base as (
            select k.niche, k.area, l.findings from last l join companies k on k.id = l.company_id
          ),
          totals as (select niche, area, count(*) as checked from base group by niche, area)
          select b.niche, b.area, f ->> 'code' as code, count(*)::text as count,
            t.checked::text as checked
          from base b
          cross join lateral jsonb_array_elements(b.findings) f
          join totals t on t.niche = b.niche and t.area = b.area
          group by b.niche, b.area, f ->> 'code', t.checked
          order by b.niche, b.area, 4 desc
        `;
        return rows
          .filter((row) => KNOWN_FINDINGS.has(row.code))
          .map((row) => ({
            niche: row.niche,
            area: row.area,
            code: row.code,
            count: Number(row.count),
            checked: Number(row.checked),
          }));
      }),
  };
}
