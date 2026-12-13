import type {
  PainId,
  SourceSnapshotId,
  Timestamp,
  TopicOrigin,
  TopicShelf,
} from '@roi-dealer/domain';
import { translated } from './errors.js';
import type { Executor } from './executor.js';

/*
 * The scouts of the verticals (phase 06b, ADR-0017, migrations 0032–0033): topics of a vertical
 * and a market — the owner's (/seek), the vertical's starting list and its calendar (D-052) —
 * searched at most once a day; each run keeps the snapshot its evidence came in, so the radar
 * finds the pains of a vertical through their evidence. The shelf a topic is on now is computed
 * in code (`topicState`) from the facts these queries return. Numbers only.
 */

/** Mention windows of 7 days returned with each topic, the last 7 days first. */
export const TOPIC_MENTION_WINDOWS = 8;

export interface VerticalTopic {
  readonly id: number;
  readonly vertical: string;
  readonly market: string;
  readonly query: string;
  /** The shelf the topic started on. */
  readonly shelf: TopicShelf;
  readonly origin: TopicOrigin;
  readonly eventKey?: string | undefined;
  readonly createdAt: string;
  /** The UTC day the topic was added. */
  readonly createdOn: string;
}

export interface VerticalTopicStat extends VerticalTopic {
  readonly runs: number;
  readonly evidence: number;
  /** Evidence its searches brought in the 7 days up to the day asked for. */
  readonly recentEvidence: number;
  readonly lastRunDay?: string | undefined;
  /** Its evidence by publication day in 7-day windows back from the day asked for. */
  readonly mentions: readonly number[];
}

export interface RadarPain {
  readonly id: PainId;
  readonly title: string;
  readonly severity: number;
  readonly frequency: string;
  readonly status: string;
  readonly signals: number;
  readonly sources: number;
}

export interface VerticalQueries {
  /** Adds a topic; false when the same words are already a topic of this vertical and market. */
  addTopic(entry: {
    readonly vertical: string;
    readonly market: string;
    readonly query: string;
    readonly actorId: string;
    /** Default: an evergreen topic of the owner. */
    readonly shelf?: TopicShelf | undefined;
    readonly origin?: TopicOrigin | undefined;
    /** The calendar event of a calendar topic. */
    readonly eventKey?: string | undefined;
    /** When it was added; default now. */
    readonly at?: Timestamp | undefined;
    readonly correlationId?: string | undefined;
  }): Promise<boolean>;
  /** Throws `ConstraintViolationError` for a second run of a topic on the same day. */
  recordRun(entry: {
    readonly topicId: number;
    readonly day: string;
    readonly evidence: number;
    readonly snapshotId?: SourceSnapshotId | undefined;
  }): Promise<void>;
  /**
   * Topics with their runs, evidence and mention windows up to `day` (YYYY-MM-DD, default
   * today), by vertical and market when given; the newest first, at most 500.
   */
  topics(filter?: {
    readonly vertical?: string | undefined;
    readonly market?: string | undefined;
    readonly day?: string | undefined;
  }): Promise<VerticalTopicStat[]>;
  /** Open pains whose evidence came from this vertical's topics in this market. */
  radarPains(vertical: string, market: string, limit: number): Promise<RadarPain[]>;
}

type TopicRow = {
  id: string;
  vertical: string;
  market: string;
  query: string;
  shelf: TopicShelf;
  origin: TopicOrigin;
  event_key: string | null;
  created_at: Date;
  created_on: string;
};
const topicOf = (row: TopicRow): VerticalTopic => ({
  id: Number(row.id),
  vertical: row.vertical,
  market: row.market,
  query: row.query,
  shelf: row.shelf,
  origin: row.origin,
  ...(row.event_key === null ? {} : { eventKey: row.event_key }),
  createdAt: row.created_at.toISOString(),
  createdOn: row.created_on,
});

export function createVerticalQueries(executor: Executor): VerticalQueries {
  return {
    addTopic: (entry) =>
      translated(async () => {
        const rows = await executor`
          insert into vertical_topics (vertical, market, query, shelf, origin, event_key,
            created_at, actor_id, correlation_id)
          values (${entry.vertical}, ${entry.market}, ${entry.query}, ${entry.shelf ?? 'evergreen'},
            ${entry.origin ?? 'owner'}, ${entry.eventKey ?? null},
            coalesce(${entry.at ?? null}::timestamptz, now()), ${entry.actorId},
            ${entry.correlationId ?? null})
          on conflict (vertical, market, query) do nothing
          returning id
        `;
        return rows.length > 0;
      }),

    recordRun: (entry) =>
      translated(async () => {
        await executor`
          insert into vertical_topic_runs (topic_id, run_day, snapshot_id, evidence)
          values (${entry.topicId}, ${entry.day}::date, ${entry.snapshotId ?? null}, ${entry.evidence})
        `;
      }),

    topics: (filter = {}) =>
      translated(async () => {
        const day = filter.day ?? null;
        const rows = await executor<
          (TopicRow & {
            runs: string;
            evidence: string;
            recent_evidence: string;
            last_run_day: string | null;
          })[]
        >`
          select t.id::text as id, t.vertical, t.market, t.query, t.shelf, t.origin, t.event_key,
            t.created_at, (t.created_at at time zone 'UTC')::date::text as created_on,
            count(r.topic_id)::text as runs, coalesce(sum(r.evidence), 0)::text as evidence,
            coalesce(sum(r.evidence) filter (
              where r.run_day > coalesce(${day}::date, current_date) - 7
                and r.run_day <= coalesce(${day}::date, current_date)
            ), 0)::text as recent_evidence,
            max(r.run_day)::text as last_run_day
          from vertical_topics t left join vertical_topic_runs r on r.topic_id = t.id
          where (${filter.vertical ?? null}::text is null or t.vertical = ${filter.vertical ?? null})
            and (${filter.market ?? null}::text is null or t.market = ${filter.market ?? null})
          group by t.id order by t.id desc limit 500
        `;
        const ids = rows.map((row) => row.id);
        // The topic's evidence by publication day, in 7-day windows back from the day.
        const windows =
          ids.length === 0
            ? []
            : await executor<{ topic_id: string; slot: number; mentions: string }[]>`
                select r.topic_id::text as topic_id,
                  ((coalesce(${day}::date, current_date)
                    - (e.observed_at at time zone 'UTC')::date) / 7)::int as slot,
                  count(distinct e.id)::text as mentions
                from vertical_topic_runs r join evidence e on e.snapshot_id = r.snapshot_id
                where r.topic_id = any(${ids}::bigint[])
                  and (e.observed_at at time zone 'UTC')::date
                    between coalesce(${day}::date, current_date) - ${TOPIC_MENTION_WINDOWS * 7 - 1}::int
                    and coalesce(${day}::date, current_date)
                group by 1, 2
              `;
        const mentions = new Map<string, number[]>();
        for (const window of windows) {
          const counts =
            mentions.get(window.topic_id) ?? new Array<number>(TOPIC_MENTION_WINDOWS).fill(0);
          counts[window.slot] = Number(window.mentions);
          mentions.set(window.topic_id, counts);
        }
        return rows.map((row) => ({
          ...topicOf(row),
          runs: Number(row.runs),
          evidence: Number(row.evidence),
          recentEvidence: Number(row.recent_evidence),
          ...(row.last_run_day === null ? {} : { lastRunDay: row.last_run_day }),
          mentions: mentions.get(row.id) ?? new Array<number>(TOPIC_MENTION_WINDOWS).fill(0),
        }));
      }),

    radarPains: (vertical, market, limit) =>
      translated(async () => {
        const rows = await executor<
          {
            id: PainId;
            title: string;
            severity: number;
            frequency: string;
            status: string;
            signals: string;
            sources: string;
          }[]
        >`
          select p.id, p.title, p.severity, p.frequency, p.status,
            (select count(*) from pain_signals s where s.pain_id = p.id)::text as signals,
            (select count(distinct e2.source_id) from pain_evidence pe2
               join evidence e2 on e2.id = pe2.evidence_id where pe2.pain_id = p.id)::text as sources
          from pains p
          where p.status in ('candidate', 'validated')
            and exists (
              select 1 from pain_evidence pe
              join evidence e on e.id = pe.evidence_id
              join vertical_topic_runs r on r.snapshot_id = e.snapshot_id
              join vertical_topics t on t.id = r.topic_id
              where pe.pain_id = p.id and t.vertical = ${vertical} and t.market = ${market}
            )
          order by p.severity desc,
            array_position(array['constant', 'frequent', 'occasional', 'rare'], p.frequency),
            p.updated_at desc
          limit ${Math.max(1, Math.min(limit, 20))}
        `;
        return rows.map((row) => ({
          id: row.id,
          title: row.title,
          severity: row.severity,
          frequency: row.frequency,
          status: row.status,
          signals: Number(row.signals),
          sources: Number(row.sources),
        }));
      }),
  };
}
