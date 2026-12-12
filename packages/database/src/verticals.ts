import type { PainId, SourceSnapshotId } from '@roi-dealer/domain';
import { translated } from './errors.js';
import type { Executor } from './executor.js';

/*
 * The scouts of the verticals (phase 06b, ADR-0017, migration 0032): the owner's topics of a
 * vertical and a market, searched at most once a day; each run keeps the snapshot its evidence
 * came in, so the radar finds the pains of a vertical through their evidence. Numbers only.
 */

export interface VerticalTopic {
  readonly id: number;
  readonly vertical: string;
  readonly market: string;
  readonly query: string;
  readonly createdAt: string;
}

export interface VerticalTopicStat extends VerticalTopic {
  readonly runs: number;
  readonly evidence: number;
  readonly lastRunDay?: string | undefined;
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
    readonly correlationId?: string | undefined;
  }): Promise<boolean>;
  /** Topics not searched on `day` (YYYY-MM-DD), the least recently searched first. */
  dueTopics(day: string, limit: number): Promise<VerticalTopic[]>;
  /** Throws `ConstraintViolationError` for a second run of a topic on the same day. */
  recordRun(entry: {
    readonly topicId: number;
    readonly day: string;
    readonly evidence: number;
    readonly snapshotId?: SourceSnapshotId | undefined;
  }): Promise<void>;
  /** Topics with their runs and evidence, by vertical and market when given. */
  topics(filter?: {
    readonly vertical?: string | undefined;
    readonly market?: string | undefined;
  }): Promise<VerticalTopicStat[]>;
  /** Open pains whose evidence came from this vertical's topics in this market. */
  radarPains(vertical: string, market: string, limit: number): Promise<RadarPain[]>;
}

type TopicRow = {
  id: string;
  vertical: string;
  market: string;
  query: string;
  created_at: Date;
};
const topicOf = (row: TopicRow): VerticalTopic => ({
  id: Number(row.id),
  vertical: row.vertical,
  market: row.market,
  query: row.query,
  createdAt: row.created_at.toISOString(),
});

export function createVerticalQueries(executor: Executor): VerticalQueries {
  return {
    addTopic: (entry) =>
      translated(async () => {
        const rows = await executor`
          insert into vertical_topics (vertical, market, query, actor_id, correlation_id)
          values (${entry.vertical}, ${entry.market}, ${entry.query}, ${entry.actorId},
            ${entry.correlationId ?? null})
          on conflict (vertical, market, query) do nothing
          returning id
        `;
        return rows.length > 0;
      }),

    dueTopics: (day, limit) =>
      translated(async () => {
        const rows = await executor<TopicRow[]>`
          select t.id::text as id, t.vertical, t.market, t.query, t.created_at
          from vertical_topics t
          where not exists (
            select 1 from vertical_topic_runs r where r.topic_id = t.id and r.run_day = ${day}::date
          )
          order by (select max(r.run_day) from vertical_topic_runs r where r.topic_id = t.id)
            nulls first, t.id
          limit ${Math.max(1, Math.min(limit, 20))}
        `;
        return rows.map(topicOf);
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
        const rows = await executor<
          (TopicRow & { runs: string; evidence: string; last_run_day: string | null })[]
        >`
          select t.id::text as id, t.vertical, t.market, t.query, t.created_at,
            count(r.topic_id)::text as runs, coalesce(sum(r.evidence), 0)::text as evidence,
            max(r.run_day)::text as last_run_day
          from vertical_topics t left join vertical_topic_runs r on r.topic_id = t.id
          where (${filter.vertical ?? null}::text is null or t.vertical = ${filter.vertical ?? null})
            and (${filter.market ?? null}::text is null or t.market = ${filter.market ?? null})
          group by t.id order by t.id desc limit 50
        `;
        return rows.map((row) => ({
          ...topicOf(row),
          runs: Number(row.runs),
          evidence: Number(row.evidence),
          ...(row.last_run_day === null ? {} : { lastRunDay: row.last_run_day }),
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
