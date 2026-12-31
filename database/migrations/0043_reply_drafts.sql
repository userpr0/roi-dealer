-- 0043_reply_drafts — the draft of an answer to a client who wrote back (phase 44 part 2b,
-- step 2b-3c; D-086, D-109).
--
-- outreach_client_texts: what the client wrote, as the seller pasted it, without the quoted history
-- and without contacts. It waits with the draft of the answer, has no events, is deleted when the
-- answer leaves and after a few hours in any case.
-- outreach_letter_texts and outreach_variant_texts gain the note of an answer: what the client
-- wants, its topics and the questions left for the person. It goes with the text.
-- outreach_variants gains the codes of an answer — the intent and the topics, never words — and the
-- failure «refusal»: a model read the client's letter as a no, so there is nothing to answer.

CREATE TABLE outreach_client_texts (
  letter_id    uuid PRIMARY KEY REFERENCES outreach_letters (id),
  body         text NOT NULL CHECK (char_length(body) BETWEEN 1 AND 4000),
  recorded_at  timestamptz(3) NOT NULL
);
CREATE INDEX outreach_client_texts_recorded_idx ON outreach_client_texts (recorded_at);
COMMENT ON TABLE outreach_client_texts IS
  'What a client wrote, for the draft of the answer (phase 44, D-086): no events, deleted for real when the answer leaves and within a day.';

ALTER TABLE outreach_letter_texts
  ADD COLUMN note jsonb CHECK (jsonb_typeof(note) = 'object');
ALTER TABLE outreach_variant_texts
  ADD COLUMN note jsonb CHECK (jsonb_typeof(note) = 'object');

ALTER TABLE outreach_variants
  ADD COLUMN intent text CHECK (intent ~ '^[a-z_]{1,30}$'),
  ADD COLUMN topics text[] CHECK (
    cardinality(topics) <= 10 AND array_to_string(topics, ',', '?') ~ '^[a-z_,]{0,255}$'
  ),
  DROP CONSTRAINT outreach_variants_failure_check,
  ADD CONSTRAINT outreach_variants_failure_check CHECK (
    failure IN ('no_model', 'budget', 'rejected', 'refusal', 'failed', 'closed')
  ),
  DROP CONSTRAINT outreach_variants_state,
  ADD CONSTRAINT outreach_variants_state CHECK (CASE status
    WHEN 'asked' THEN
      num_nonnulls(number, model, failure, finished_at, shown_at, taken_at, intent) = 0
    -- Only a first text drafted before this journal may have no known author.
    WHEN 'written' THEN num_nonnulls(number, finished_at) = 2 AND failure IS NULL
      AND (model IS NOT NULL OR number = 1)
    ELSE num_nonnulls(failure, finished_at) = 2 AND num_nonnulls(number, taken_at) = 0
      AND (failure IN ('rejected', 'refusal')) = (model IS NOT NULL)
      AND (failure = 'refusal') = (intent IS NOT NULL)
  END),
  ADD CONSTRAINT outreach_variants_codes CHECK ((intent IS NULL) = (topics IS NULL));

-- The codes of an answer are part of it: they never change either.
CREATE OR REPLACE FUNCTION guard_outreach_variant() RETURNS trigger
  LANGUAGE plpgsql
  AS $$
BEGIN
  IF (NEW.id, NEW.letter_id, NEW.asked_at, NEW.actor_type, NEW.actor_id)
       IS DISTINCT FROM (OLD.id, OLD.letter_id, OLD.asked_at, OLD.actor_type, OLD.actor_id)
     OR (OLD.status <> 'asked'
         AND (NEW.status, NEW.number, NEW.provider, NEW.model, NEW.task_version, NEW.failure,
              NEW.finished_at, NEW.intent, NEW.topics)
           IS DISTINCT FROM (OLD.status, OLD.number, OLD.provider, OLD.model, OLD.task_version,
              OLD.failure, OLD.finished_at, OLD.intent, OLD.topics))
     OR (OLD.shown_at IS NOT NULL AND NEW.shown_at IS DISTINCT FROM OLD.shown_at)
     OR (OLD.taken_at IS NOT NULL AND NEW.taken_at IS DISTINCT FROM OLD.taken_at) THEN
    RAISE EXCEPTION 'an answered variant is immutable'
      USING ERRCODE = 'restrict_violation', TABLE = TG_TABLE_NAME,
            CONSTRAINT = 'outreach_variants_update_forbidden';
  END IF;
  RETURN NEW;
END;
$$;
