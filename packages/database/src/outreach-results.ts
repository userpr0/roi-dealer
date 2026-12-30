import {
  DomainError,
  INTERESTED_OUTCOMES,
  toTimestamp,
  type Actor,
  type ClientId,
  type CompanyId,
  type CompanyStatus,
  type EditAction,
  type EditReason,
  type IntroVariant,
  type LetterKind,
  type OfferKind,
  type OutreachLetterId,
  type OutreachMailboxId,
  type OutreachOutcome,
  type ReasonGroup,
  type ReplyIntent,
  type Timestamp,
} from '@roi-dealer/domain';
import { translated } from './errors.js';
import type { Executor } from './executor.js';
import { assertOwnWork, authorize } from './outreach.js';

/*
 * What comes of the letters to companies (phase 44 part 2b, step 2b-3b, migration 0041): the
 * companies' answers and why people change letters — append-only journals of codes — and the numbers
 * of /outreach. A seller finds and marks only the companies of their own letters; the numbers of
 * all sellers are the owner's. A company counts once, over its whole chain (D-086); a first letter
 * that came back reached nobody and counts only as returned.
 */

/** How /reply finds a company a seller wrote to. */
export type ConversationSearch =
  | { readonly by: 'company'; readonly companyId: CompanyId }
  | { readonly by: 'code' | 'email' | 'domain' | 'name'; readonly value: string }
  /** The companies that answered and wait for the seller, the longest wait first. */
  | { readonly by: 'waiting' };

/** A company a seller wrote to: never its address, phone or site. */
export interface Conversation {
  readonly companyId: CompanyId;
  readonly companyCode: string;
  readonly status: CompanyStatus;
  readonly version: number;
  readonly niche: string;
  readonly area: string;
  /** The name from open data: the letters greet the company by it. */
  readonly business?: string | undefined;
  /** The last letter of the chain that went out. */
  readonly letterId: OutreachLetterId;
  readonly step: number;
  readonly sentAt: Timestamp;
  readonly mailboxId: OutreachMailboxId;
  readonly offerKind: OfferKind;
  readonly introVariant?: IntroVariant | undefined;
  /** When the company last answered. */
  readonly answeredAt?: Timestamp | undefined;
  /** The client of its last deal: `C-0001`. */
  readonly clientCode?: string | undefined;
  /** A person approved the answer to it, and it has not left yet. */
  readonly answerLeaves: boolean;
}

export interface OutcomeEntry {
  /** The letter the company answered: the last one of its chain. */
  readonly letterId: OutreachLetterId;
  readonly outcome: OutreachOutcome;
  /** The client of a deal; no other outcome has one. */
  readonly clientId?: ClientId | undefined;
}

export interface EditEntry {
  readonly letterId: OutreachLetterId;
  readonly action: EditAction;
  readonly reason: EditReason;
}

export interface ResultsPeriod {
  readonly from: Timestamp;
  readonly to: Timestamp;
}

/** The letters and answers of a period. */
export interface OutreachNumbers {
  /** Letters sent by step of the chain: 1, 2, 3. */
  readonly sent: readonly [number, number, number];
  /** Sellers' answers to clients. */
  readonly answers: number;
  readonly returned: number;
  /** Companies that answered anything, those that asked or agreed, and deals. */
  readonly replied: number;
  readonly interested: number;
  readonly deals: number;
  readonly complaints: number;
}

/** What the companies answered: the model's reading of a letter, a person's mark, the mail itself. */
export type AnswerKind = ReplyIntent | 'complaint' | 'auto_reply';

export interface AnswerKindCount {
  readonly kind: AnswerKind;
  readonly companies: number;
}

export const OUTREACH_CUTS = ['niche', 'area', 'template', 'mailbox', 'seller'] as const;
export type OutreachCut = (typeof OUTREACH_CUTS)[number];

/** The companies of one niche, area, template, mailbox or seller, over all time. */
export interface OutreachCutRow {
  readonly cut: OutreachCut;
  /** A seller is `type:id`. */
  readonly key: string;
  /** Companies a first letter reached. */
  readonly written: number;
  readonly replied: number;
  readonly interested: number;
  readonly deals: number;
}

/** The introductory price variants (D-084): deals and the money their clients paid. */
export interface IntroResult {
  readonly variant: IntroVariant;
  readonly written: number;
  readonly deals: number;
  readonly moneyCents: number;
}

/** What people corrected in the letters, or in the answers, of one version of the instructions. */
export interface EditStats {
  /** Absent for letters no AI wrote: the later letters of a chain, a person's own answers. */
  readonly taskVersion?: number | undefined;
  /** Letters people sent, changed or gave back to the writer. */
  readonly handled: number;
  /** Of them, changed or given back. */
  readonly changed: number;
  /** Letters corrected for each reason, the most frequent first. */
  readonly reasons: readonly { readonly reason: EditReason; readonly count: number }[];
}

/** Companies a first letter written by one version of the instructions reached. */
export interface VersionResult {
  readonly taskVersion: number;
  /** Companies whose chain finished — none for a version that has just started — and answers. */
  readonly finished: number;
  readonly replied: number;
}

export interface OutreachResultQueries {
  /** Companies that got a letter, the latest first; a seller's own only (D-068). */
  conversations(search: ConversationSearch, limit: number, actor: Actor): Promise<Conversation[]>;
  /** Records what the company of a sent letter answered. */
  recordOutcome(entry: OutcomeEntry, actor: Actor, at: Timestamp): Promise<void>;
  /** Whether a person has marked an answer of this company since then: they have seen it. */
  markedSince(companyId: CompanyId, since: Timestamp, actor: Actor): Promise<boolean>;
  /** Records why a person changed a letter. */
  recordEdit(entry: EditEntry, actor: Actor, at: Timestamp): Promise<void>;
  numbers(period: ResultsPeriod, actor: Actor): Promise<OutreachNumbers>;
  /** What companies answered in a period, by kind, the most frequent first (ADR-0031). */
  answerKinds(period: ResultsPeriod, actor: Actor): Promise<AnswerKindCount[]>;
  /** Companies written to and their answers in every cut, the largest group of a cut first. */
  cuts(actor: Actor): Promise<OutreachCutRow[]>;
  /**
   * The two reasons to write among the companies whose site had no online booking when their letter
   * was written (D-100). A chain finished when its first letter is older than `finishedBefore`.
   */
  bookingReasons(
    finishedBefore: Timestamp,
    actor: Actor,
  ): Promise<{ readonly booking: ReasonGroup; readonly usual: ReasonGroup }>;
  introResults(actor: Actor): Promise<IntroResult[]>;
  /** Corrections by version (D-117), the newest first; letters no AI wrote come last. */
  editStats(kind: LetterKind, actor: Actor): Promise<EditStats[]>;
  /**
   * What each version of the writer's instructions brought: the version of the text that left
   * counts, not of the first one (D-117). A chain finished as in `bookingReasons`: a new version is
   * never compared by its early answers alone. The newest version first.
   */
  versionResults(finishedBefore: Timestamp, actor: Actor): Promise<VersionResult[]>;
}

type ConversationRow = {
  readonly id: CompanyId;
  readonly code: string;
  readonly status: CompanyStatus;
  readonly version: number;
  readonly niche: string;
  readonly area: string;
  readonly business: string | null;
  readonly letter_id: OutreachLetterId;
  readonly step: number;
  readonly sent_at: Date;
  readonly mailbox_id: OutreachMailboxId;
  readonly offer_kind: OfferKind;
  readonly intro_variant: IntroVariant | null;
  readonly answered_at: Date | null;
  readonly client_code: string | null;
  readonly answer_leaves: boolean;
};

export function createOutreachResultQueries(executor: Executor): OutreachResultQueries {
  /** First letters that reached a company: one row per company, with its answers. */
  const reached = () => executor`
    select l.id as letter_id, l.company_id, l.template, l.offer_kind, l.intro_variant, l.seller_type, l.seller_id,
      l.mailbox_id, l.sent_at, l.created_at, k.niche, k.area,
      (o.company_id is not null) as replied, coalesce(o.interested, false) as interested,
      coalesce(o.deals, 0) as deals
    from outreach_letters l
    join companies k on k.id = l.company_id
    left join (
      select company_id, bool_or(outcome = any(${[...INTERESTED_OUTCOMES]}::text[])) as interested,
        count(*) filter (where outcome = 'deal') as deals
      from outreach_outcomes group by company_id
    ) o on o.company_id = l.company_id
    where l.kind = 'chain' and l.step = 1 and l.sent_at is not null and l.status <> 'bounced'
  `;

  /** The letter of an entry must be the actor's own, and sent when the company answered it. */
  async function ownLetter(
    letterId: OutreachLetterId,
    actor: Actor,
  ): Promise<{ readonly companyId: CompanyId; readonly sent: boolean }> {
    const rows = await executor<
      { company_id: CompanyId; seller_type: string; seller_id: string; sent: boolean }[]
    >`
      select company_id, seller_type, seller_id, sent_at is not null as sent
      from outreach_letters where id = ${letterId}
    `;
    const [row] = rows;
    if (row === undefined) {
      throw new DomainError('invariant_violation', 'There is no such letter', {});
    }
    assertOwnWork(actor, { type: row.seller_type, id: row.seller_id });
    return { companyId: row.company_id, sent: row.sent };
  }

  return {
    conversations: (search, limit, actor) =>
      translated(async () => {
        await authorize(executor, actor, 'outreach.work');
        const value = 'value' in search ? search.value.trim().toLowerCase() : '';
        const match =
          search.by === 'company'
            ? executor`k.id = ${search.companyId}`
            : search.by === 'waiting'
              ? executor`k.status = 'replied'`
              : search.by === 'code'
                ? executor`lower(k.code) = ${value}`
                : search.by === 'email'
                  ? executor`lower(c.email) = ${value}`
                  : search.by === 'domain'
                    ? executor`(position(${value} in lower(c.site)) > 0
                        or split_part(lower(c.email), '@', 2) = ${value})`
                    : executor`position(${value} in lower(c.business)) > 0`;
        const own =
          actor.type === 'owner' || actor.type === 'system'
            ? executor``
            : executor`and l.seller_type = ${actor.type} and l.seller_id = ${actor.id}`;
        const order =
          search.by === 'waiting'
            ? executor`a.recorded_at nulls last, k.id`
            : executor`l.sent_at desc, k.id`;
        const rows = await executor<ConversationRow[]>`
          select k.id, k.code, k.status, k.version, k.niche, k.area, c.business,
            l.id as letter_id, l.step, l.sent_at, l.mailbox_id, l.offer_kind, l.intro_variant,
            a.recorded_at as answered_at, d.code as client_code,
            exists (select 1 from outreach_letters x where x.company_id = k.id
              and x.kind = 'answer' and x.status = 'approved') as answer_leaves
          from companies k
          join lateral (
            select * from outreach_letters x
            where x.company_id = k.id and x.kind = 'chain' and x.sent_at is not null
            order by x.sent_at desc, x.id desc limit 1
          ) l on true
          left join company_contacts c on c.company_id = k.id
          left join lateral (
            select o.recorded_at from outreach_outcomes o
            where o.company_id = k.id and o.outcome = 'replied' order by o.id desc limit 1
          ) a on true
          left join lateral (
            select n.code from outreach_outcomes o join clients n on n.id = o.client_id
            where o.company_id = k.id order by o.id desc limit 1
          ) d on true
          where ${match} ${own}
          order by ${order}
          limit ${Math.max(0, Math.min(limit, 100))}
        `;
        return rows.map((row) => ({
          companyId: row.id,
          companyCode: row.code,
          status: row.status,
          version: row.version,
          niche: row.niche,
          area: row.area,
          ...(row.business === null ? {} : { business: row.business }),
          letterId: row.letter_id,
          step: row.step,
          sentAt: toTimestamp(row.sent_at),
          mailboxId: row.mailbox_id,
          offerKind: row.offer_kind,
          ...(row.intro_variant === null ? {} : { introVariant: row.intro_variant }),
          ...(row.answered_at === null ? {} : { answeredAt: toTimestamp(row.answered_at) }),
          ...(row.client_code === null ? {} : { clientCode: row.client_code }),
          answerLeaves: row.answer_leaves,
        }));
      }),

    recordOutcome: (entry, actor, at) =>
      translated(async () => {
        await authorize(executor, actor, 'outreach.work');
        const letter = await ownLetter(entry.letterId, actor);
        if (!letter.sent) {
          throw new DomainError('invariant_violation', 'A company answers only a sent letter', {});
        }
        await executor`
          insert into outreach_outcomes
            (company_id, letter_id, outcome, client_id, recorded_at, actor_type, actor_id)
          values (${letter.companyId}, ${entry.letterId}, ${entry.outcome},
            ${entry.clientId ?? null}, ${at}, ${actor.type}, ${actor.id})
        `;
      }),

    markedSince: (companyId, since, actor) =>
      translated(async () => {
        await authorize(executor, actor, 'outreach.work');
        const rows = await executor`
          select 1 from outreach_outcomes
          where company_id = ${companyId} and recorded_at >= ${since} and actor_type <> 'system'
          limit 1
        `;
        return rows.length > 0;
      }),

    recordEdit: (entry, actor, at) =>
      translated(async () => {
        await authorize(executor, actor, 'outreach.work');
        await ownLetter(entry.letterId, actor);
        await executor`
          insert into outreach_edits
            (letter_id, action, reason, recorded_at, actor_type, actor_id)
          values (${entry.letterId}, ${entry.action}, ${entry.reason}, ${at}, ${actor.type},
            ${actor.id})
        `;
      }),

    numbers: (period, actor) =>
      translated(async () => {
        await authorize(executor, actor, 'outreach.manage');
        const letters = await executor<
          { first: number; second: number; third: number; answers: number; returned: number }[]
        >`
          select
            count(*) filter (where kind = 'chain' and step = 1 and sent)::int as first,
            count(*) filter (where kind = 'chain' and step = 2 and sent)::int as second,
            count(*) filter (where kind = 'chain' and step = 3 and sent)::int as third,
            count(*) filter (where kind = 'answer' and sent)::int as answers,
            count(*) filter (where status = 'bounced' and updated_at >= ${period.from}
              and updated_at < ${period.to})::int as returned
          from (
            select kind, step, status, updated_at,
              (sent_at >= ${period.from} and sent_at < ${period.to}) as sent
            from outreach_letters where sent_at is not null
          ) l
        `;
        const answers = await executor<
          { replied: number; interested: number; deals: number; complaints: number }[]
        >`
          select count(distinct company_id)::int as replied,
            count(distinct company_id) filter (
              where outcome = any(${[...INTERESTED_OUTCOMES]}::text[]))::int as interested,
            count(*) filter (where outcome = 'deal')::int as deals,
            count(*) filter (where outcome = 'complaint')::int as complaints
          from outreach_outcomes
          where recorded_at >= ${period.from} and recorded_at < ${period.to}
        `;
        const [sent] = letters;
        const [got] = answers;
        return {
          sent: [sent?.first ?? 0, sent?.second ?? 0, sent?.third ?? 0],
          answers: sent?.answers ?? 0,
          returned: sent?.returned ?? 0,
          replied: got?.replied ?? 0,
          interested: got?.interested ?? 0,
          deals: got?.deals ?? 0,
          complaints: got?.complaints ?? 0,
        };
      }),

    answerKinds: (period, actor) =>
      translated(async () => {
        await authorize(executor, actor, 'outreach.manage');
        const rows = await executor<{ kind: AnswerKind; companies: number }[]>`
          select x.kind, count(distinct x.company_id)::int as companies
          from (
            -- The last reading counts: another model may have understood the letter better.
            select l.company_id, v.intent as kind
            from outreach_letters l
            join lateral (
              select intent from outreach_variants
              where letter_id = l.id and intent is not null order by id desc limit 1
            ) v on true
            where l.kind = 'answer' and l.created_at >= ${period.from}
              and l.created_at < ${period.to}
            union all
            select company_id, outcome from outreach_outcomes
            where outcome in ('not_interested', 'stop', 'complaint')
              and recorded_at >= ${period.from} and recorded_at < ${period.to}
            union all
            select l.company_id, m.kind
            from mailbox_messages m join outreach_letters l on l.id = m.letter_id
            where m.kind = 'auto_reply' and m.received_at >= ${period.from}
              and m.received_at < ${period.to}
          ) x
          group by x.kind order by companies desc, x.kind
        `;
        return rows.map(({ kind, companies }) => ({ kind, companies }));
      }),

    cuts: (actor) =>
      translated(async () => {
        await authorize(executor, actor, 'outreach.manage');
        const rows = await executor<
          {
            cut: OutreachCut;
            key: string;
            written: number;
            replied: number;
            interested: number;
            deals: number;
          }[]
        >`
          with first_letters as (
            select r.niche, r.area, r.template, m.code as mailbox,
              r.seller_type || ':' || r.seller_id as seller, r.replied, r.interested, r.deals
            from (${reached()}) r left join outreach_mailboxes m on m.id = r.mailbox_id
          )
          select
            case when grouping(niche) = 0 then 'niche' when grouping(area) = 0 then 'area'
              when grouping(template) = 0 then 'template' when grouping(mailbox) = 0 then 'mailbox'
              else 'seller' end as cut,
            coalesce(niche, area, template, mailbox, seller) as key,
            count(*)::int as written, count(*) filter (where replied)::int as replied,
            count(*) filter (where interested)::int as interested, sum(deals)::int as deals
          from first_letters
          group by grouping sets ((niche), (area), (template), (mailbox), (seller))
          order by 1, 3 desc, 2
        `;
        return rows.map((row) => ({ ...row }));
      }),

    bookingReasons: (finishedBefore, actor) =>
      translated(async () => {
        await authorize(executor, actor, 'outreach.manage');
        const rows = await executor<{ booking: boolean; finished: number; replied: number }[]>`
          select r.offer_kind = 'booking' as booking,
            count(*)::int as finished, count(*) filter (where r.replied)::int as replied
          from (${reached()}) r
          join lateral (
            select findings from company_checks h
            where h.company_id = r.company_id and h.checked_at <= r.created_at
            order by h.checked_at desc, h.id desc limit 1
          ) h on true
          where r.sent_at < ${finishedBefore} and r.offer_kind <> 'new_site'
            and h.findings @> '[{"code": "no_booking"}]'::jsonb
          group by 1
        `;
        const half = (booking: boolean): ReasonGroup => {
          const row = rows.find((item) => item.booking === booking);
          return { finished: row?.finished ?? 0, replied: row?.replied ?? 0 };
        };
        return { booking: half(true), usual: half(false) };
      }),

    introResults: (actor) =>
      translated(async () => {
        await authorize(executor, actor, 'outreach.manage');
        const rows = await executor<
          { variant: IntroVariant; written: number; deals: number; money_cents: string }[]
        >`
          select r.intro_variant as variant, count(*)::int as written, sum(r.deals)::int as deals,
            coalesce(sum(paid.cents), 0)::text as money_cents
          from (${reached()}) r
          left join lateral (
            select sum(case when e.reversal_of is null then e.amount_usd_cents
              else -e.amount_usd_cents end) as cents
            from revenue_entries e
            where e.kind = 'payment' and e.client_id in (
              select o.client_id from outreach_outcomes o
              where o.company_id = r.company_id and o.client_id is not null
            )
          ) paid on true
          where r.intro_variant is not null
          group by r.intro_variant order by r.intro_variant
        `;
        return rows.map((row) => ({
          variant: row.variant,
          written: row.written,
          deals: row.deals,
          moneyCents: Number(row.money_cents),
        }));
      }),

    editStats: (kind, actor) =>
      translated(async () => {
        await authorize(executor, actor, 'outreach.manage');
        // The version of the text that left; of a letter given back — the last one written.
        const letters = executor`
          select l.id, l.sent_at is not null as sent,
            exists (select from outreach_edits e where e.letter_id = l.id) as changed,
            coalesce(
              max(v.task_version) filter (where v.taken_at is not null), max(v.task_version)
            ) as version
          from outreach_letters l
          left join outreach_variants v on v.letter_id = l.id and v.status = 'written'
          where l.kind = ${kind}
          group by l.id
        `;
        const versions = await executor<
          { version: number | null; handled: number; changed: number }[]
        >`
          select w.version, count(*)::int as handled,
            count(*) filter (where w.changed)::int as changed
          from (${letters}) w where w.sent or w.changed
          group by w.version order by w.version desc nulls last
        `;
        const reasons = await executor<
          { version: number | null; reason: EditReason; count: number }[]
        >`
          select w.version, e.reason, count(distinct e.letter_id)::int as count
          from (${letters}) w join outreach_edits e on e.letter_id = w.id
          group by w.version, e.reason order by 3 desc, 2
        `;
        return versions.map(({ version, handled, changed }) => ({
          ...(version === null ? {} : { taskVersion: version }),
          handled,
          changed,
          reasons: reasons
            .filter((row) => row.version === version)
            .map(({ reason, count }) => ({ reason, count })),
        }));
      }),

    versionResults: (finishedBefore, actor) =>
      translated(async () => {
        await authorize(executor, actor, 'outreach.manage');
        const rows = await executor<{ version: number; finished: number; replied: number }[]>`
          select v.task_version as version,
            count(*) filter (where r.sent_at < ${finishedBefore})::int as finished,
            count(*) filter (where r.replied and r.sent_at < ${finishedBefore})::int as replied
          from (${reached()}) r
          join outreach_variants v on v.letter_id = r.letter_id and v.taken_at is not null
          where v.task_version is not null
          group by v.task_version order by v.task_version desc
        `;
        return rows.map(({ version, ...row }) => ({ taskVersion: version, ...row }));
      }),
  };
}
