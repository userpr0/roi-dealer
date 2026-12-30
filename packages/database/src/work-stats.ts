import {
  INTERESTED_OUTCOMES,
  LETTERS_TIME_ZONE,
  WORK_METRICS,
  type Actor,
  type AnswerWait,
  type CalendarDay,
  type MailboxLife,
  type QueueSpan,
  type ReplyShare,
  type Timestamp,
  type WorkDay,
  type WorkMetric,
  type WorkRange,
} from '@roi-dealer/domain';
import { translated } from './errors.js';
import type { Executor } from './executor.js';
import { assertOwnWork, authorize } from './outreach.js';

/*
 * One participant's work with the letters (D-107; phase 40, items 26–30): what went out, what came
 * back, how long clients waited, what waited in the queue and when a mailbox stood still. Counts and
 * days only — never a company, a client, a text or an address. The owner reads anyone's, a member
 * only their own. Days are the letters' days (US Eastern time).
 */

/** A mailbox of the person with the days it stood on pause. */
export interface WorkMailbox extends MailboxLife {
  /** `M-01` */
  readonly code: string;
  readonly active: boolean;
}

export interface WorkStatsQueries {
  /** The day the person's first mailbox was added: their work with the letters starts with it. */
  startedOn(seller: Actor, actor: Actor): Promise<CalendarDay | undefined>;
  /** What every day of the range brought; days with nothing are absent. */
  days(seller: Actor, range: WorkRange, actor: Actor): Promise<WorkDay[]>;
  /** Every answer to a client sent in the range, and the clients who wait at `now`. */
  waits(seller: Actor, range: WorkRange, now: Timestamp, actor: Actor): Promise<AnswerWait[]>;
  mailboxes(seller: Actor, actor: Actor): Promise<WorkMailbox[]>;
  /** From when to when the letters of the chains waited in the person's queue. */
  queue(seller: Actor, actor: Actor): Promise<QueueSpan[]>;
  /**
   * Companies whose chain finished — the first letter is older than `finishedBefore` — and those of
   * them that answered: the person's and everybody else's.
   */
  replyShares(
    seller: Actor,
    finishedBefore: Timestamp,
    actor: Actor,
  ): Promise<{ readonly own: ReplyShare; readonly others: ReplyShare }>;
}

const isMetric = (value: string): value is WorkMetric =>
  (WORK_METRICS as readonly string[]).includes(value);

export function createWorkStatsQueries(executor: Executor): WorkStatsQueries {
  /** A person sees their own numbers; the owner and the system (the weekly review) — everyone's. */
  async function allowed(seller: Actor, actor: Actor): Promise<void> {
    await authorize(executor, actor, 'outreach.work');
    if (actor.type === 'system') return;
    assertOwnWork(actor, seller);
  }
  /** The letters' day of a column, as text. */
  const day = (column: string) =>
    executor`((${executor(column)} at time zone ${LETTERS_TIME_ZONE})::date)`;

  return {
    startedOn: (seller, actor) =>
      translated(async () => {
        await allowed(seller, actor);
        const rows = await executor<{ day: string | null }[]>`
          select min(${day('created_at')})::text as day from outreach_mailboxes
          where seller_type = ${seller.type} and seller_id = ${seller.id}
        `;
        return rows[0]?.day ?? undefined;
      }),

    days: (seller, range, actor) =>
      translated(async () => {
        await allowed(seller, actor);
        const letters = executor`
          select * from outreach_letters
          where seller_type = ${seller.type} and seller_id = ${seller.id}
        `;
        const outcomes = executor`
          select o.* from outreach_outcomes o join (${letters}) l on l.id = o.letter_id
        `;
        const rows = await executor<{ day: string; metric: string; value: string }[]>`
          select x.day::text as day, x.metric, sum(x.value)::text as value from (
            select ${day('sent_at')} as day,
              case when kind = 'answer' then 'answers' when step = 1 then 'first'
                when step = 2 then 'second' else 'third' end as metric, 1::bigint as value
            from (${letters}) l where sent_at is not null
            union all
            select ${day('sent_at')}, 'reached', 1 from (${letters}) l
            where kind = 'chain' and step = 1 and sent_at is not null and status <> 'bounced'
            union all
            select ${day('updated_at')}, 'returned', 1 from (${letters}) l
            where status = 'bounced'
            union all
            select (min(recorded_at) at time zone ${LETTERS_TIME_ZONE})::date, 'replied', 1
            from (${outcomes}) o group by company_id
            union all
            select (min(recorded_at) at time zone ${LETTERS_TIME_ZONE})::date, 'interested', 1
            from (${outcomes}) o where outcome = any(${[...INTERESTED_OUTCOMES]}::text[])
            group by company_id
            union all
            select ${day('recorded_at')},
              case when outcome = 'deal' then 'deals' else 'complaints' end, 1
            from (${outcomes}) o where outcome in ('deal', 'complaint')
            union all
            select (min(e.recorded_at) at time zone ${LETTERS_TIME_ZONE})::date, 'changed', 1
            from outreach_edits e join (${letters}) l on l.id = e.letter_id group by e.letter_id
            union all
            select ${day('viewed_at')}, 'refusals', 1 from outreach_address_views
            where seller_type = ${seller.type} and seller_id = ${seller.id}
              and outcome in ('limit', 'locked')
            union all
            select ${day('received_at')}, 'money',
              case when reversal_of is null then amount_usd_cents else -amount_usd_cents end
            from revenue_entries
            where kind = 'payment'
              and client_id in (select client_id from (${outcomes}) o where client_id is not null)
          ) x
          where x.day between ${range.from}::date and ${range.to}::date
          group by x.day, x.metric order by x.day
        `;
        const days = new Map<string, Partial<Record<WorkMetric, number>>>();
        for (const row of rows) {
          if (!isMetric(row.metric)) continue;
          const numbers = days.get(row.day) ?? {};
          numbers[row.metric] = Number(row.value);
          days.set(row.day, numbers);
        }
        return [...days].map(([date, numbers]) => ({ day: date, numbers }));
      }),

    waits: (seller, range, now, actor) =>
      translated(async () => {
        await allowed(seller, actor);
        const answered = await executor<{ day: string; seconds: string }[]>`
          select ${day('l.sent_at')}::text as day,
            extract(epoch from l.sent_at - r.recorded_at)::text as seconds
          from outreach_letters l
          join lateral (
            select o.recorded_at from outreach_outcomes o
            where o.company_id = l.company_id and o.outcome = 'replied'
              and o.recorded_at <= l.sent_at
            order by o.recorded_at desc, o.id desc limit 1
          ) r on true
          where l.kind = 'answer' and l.sent_at is not null
            and l.seller_type = ${seller.type} and l.seller_id = ${seller.id}
            and ${day('l.sent_at')} between ${range.from}::date and ${range.to}::date
        `;
        const waiting = await executor<{ day: string; seconds: string }[]>`
          select ${day('r.recorded_at')}::text as day,
            extract(epoch from ${now}::timestamptz - r.recorded_at)::text as seconds
          from companies k
          join lateral (
            select o.recorded_at, o.letter_id from outreach_outcomes o
            where o.company_id = k.id and o.outcome = 'replied'
            order by o.recorded_at desc, o.id desc limit 1
          ) r on true
          join outreach_letters l on l.id = r.letter_id
          where k.status = 'replied'
            and l.seller_type = ${seller.type} and l.seller_id = ${seller.id}
            and ${day('r.recorded_at')} between ${range.from}::date and ${range.to}::date
        `;
        const wait = (row: { day: string; seconds: string }, open: boolean): AnswerWait => ({
          day: row.day,
          minutes: Math.max(0, Math.floor(Number(row.seconds) / 60)),
          open,
        });
        return [
          ...answered.map((row) => wait(row, false)),
          ...waiting.map((row) => wait(row, true)),
        ];
      }),

    mailboxes: (seller, actor) =>
      translated(async () => {
        await allowed(seller, actor);
        const boxes = await executor<
          { id: string; code: string; status: string; first: string | null }[]
        >`
          select m.id, m.code, m.status, (
            select min(${day('l.sent_at')})::text from outreach_letters l
            where l.mailbox_id = m.id and l.sent_at is not null
          ) as first
          from outreach_mailboxes m
          where m.seller_type = ${seller.type} and m.seller_id = ${seller.id}
          order by m.code
        `;
        // The history of a mailbox tells its pauses: the table keeps only the present.
        const history = await executor<{ id: string; status: string; day: string }[]>`
          select e.aggregate_id as id, e.payload #>> '{snapshot,status}' as status,
            ${day('e.occurred_at')}::text as day
          from events e
          where e.aggregate_type = 'outreach_mailbox'
            and e.aggregate_id = any(${boxes.map((box) => box.id)}::uuid[])
          order by e.aggregate_id, e.aggregate_version
        `;
        return boxes.map((box) => {
          const pauses: { from: CalendarDay; to?: CalendarDay }[] = [];
          for (const event of history) {
            if (event.id !== box.id) continue;
            const last = pauses.at(-1);
            const paused = last !== undefined && last.to === undefined;
            if (event.status === 'paused' && !paused) pauses.push({ from: event.day });
            if (event.status === 'active' && paused) last.to = event.day;
          }
          return {
            code: box.code,
            active: box.status === 'active',
            ...(box.first === null ? {} : { firstSentOn: box.first }),
            pauses,
          };
        });
      }),

    queue: (seller, actor) =>
      translated(async () => {
        await allowed(seller, actor);
        // A draft without a text went with the company's contact: nobody could send it.
        const rows = await executor<{ from_day: string; to_day: string | null; count: string }[]>`
          select q.from_day::text as from_day, q.to_day::text as to_day, count(*)::text as count
          from (
            select greatest(${day('l.created_at')}, l.due_on) as from_day,
              case when l.sent_at is not null then ${day('l.sent_at')}
                when l.status = 'cancelled' then ${day('l.updated_at')} - 1 end as to_day
            from outreach_letters l
            where l.kind = 'chain'
              and l.seller_type = ${seller.type} and l.seller_id = ${seller.id}
              and (l.status <> 'draft' or exists (
                select 1 from outreach_letter_texts t where t.letter_id = l.id))
          ) q
          where q.to_day is null or q.to_day >= q.from_day
          group by q.from_day, q.to_day order by q.from_day, q.to_day
        `;
        return rows.map((row) => ({
          from: row.from_day,
          ...(row.to_day === null ? {} : { to: row.to_day }),
          count: Number(row.count),
        }));
      }),

    replyShares: (seller, finishedBefore, actor) =>
      translated(async () => {
        await allowed(seller, actor);
        const rows = await executor<{ own: boolean; finished: number; replied: number }[]>`
          select (l.seller_type = ${seller.type} and l.seller_id = ${seller.id}) as own,
            count(*)::int as finished, count(o.company_id)::int as replied
          from outreach_letters l
          left join (select distinct company_id from outreach_outcomes) o
            on o.company_id = l.company_id
          where l.kind = 'chain' and l.step = 1 and l.sent_at < ${finishedBefore}
            and l.status <> 'bounced'
          group by 1
        `;
        const share = (own: boolean): ReplyShare => {
          const row = rows.find((item) => item.own === own);
          return { finished: row?.finished ?? 0, replied: row?.replied ?? 0 };
        };
        return { own: share(true), others: share(false) };
      }),
  };
}
