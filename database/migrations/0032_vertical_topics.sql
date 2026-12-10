-- 0032_vertical_topics — the scouts of the verticals (phase 06b, ADR-0017, D-049).
--
-- vertical_topics: the owner's plain-words topics of a vertical and a market (/seek <vertical>
-- <words>), letters and digits only like every search. Append-only.
-- vertical_topic_runs: one search of a topic per day — when, what it brought and the snapshot
-- the evidence came in, so a pain knows its vertical through its evidence. Append-only.

CREATE TABLE vertical_topics (
  id             bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  created_at     timestamptz(3) NOT NULL DEFAULT now(),
  vertical       text NOT NULL CHECK (vertical ~ '^[a-z0-9]+(-[a-z0-9]+)*$' AND char_length(vertical) <= 40),
  market         text NOT NULL CHECK (market IN ('US', 'GB', 'CA', 'AU')),
  query          text NOT NULL CHECK (query ~ '^[a-z0-9]+( [a-z0-9]+){1,7}$' AND char_length(query) <= 100),
  actor_id       text NOT NULL CHECK (char_length(actor_id) BETWEEN 1 AND 200),
  correlation_id text,
  CONSTRAINT vertical_topics_once UNIQUE (vertical, market, query)
);
COMMENT ON TABLE vertical_topics IS 'Append-only journal: topics of the vertical scouts (phase 06b).';

CREATE TABLE vertical_topic_runs (
  topic_id     bigint NOT NULL REFERENCES vertical_topics (id),
  run_day      date NOT NULL,
  ran_at       timestamptz(3) NOT NULL DEFAULT now(),
  snapshot_id  uuid REFERENCES source_snapshots (id),
  evidence     integer NOT NULL CHECK (evidence >= 0),
  PRIMARY KEY (topic_id, run_day)
);
CREATE INDEX vertical_topic_runs_snapshot_idx ON vertical_topic_runs (snapshot_id);
COMMENT ON TABLE vertical_topic_runs IS 'Append-only journal: one search of a scout topic per day.';

CREATE TRIGGER vertical_topics_append_only BEFORE UPDATE OR DELETE
  ON vertical_topics FOR EACH ROW EXECUTE FUNCTION reject_change();
CREATE TRIGGER vertical_topics_no_truncate BEFORE TRUNCATE ON vertical_topics
  FOR EACH STATEMENT EXECUTE FUNCTION reject_change();
CREATE TRIGGER vertical_topic_runs_append_only BEFORE UPDATE OR DELETE
  ON vertical_topic_runs FOR EACH ROW EXECUTE FUNCTION reject_change();
CREATE TRIGGER vertical_topic_runs_no_truncate BEFORE TRUNCATE ON vertical_topic_runs
  FOR EACH STATEMENT EXECUTE FUNCTION reject_change();
