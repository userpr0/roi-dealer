-- 0042_letter_variants — «Спросить другую AI»: which model wrote a letter, and its other variants
-- (phase 44 part 2b, D-109).
--
-- outreach_variants: one row per text an AI wrote for a first letter — the provider, the model and
-- the version of the instructions — and per press of the button: asked, then written or failed with
-- a code. `taken_at` marks the variant the person sent. Codes only, never texts.
-- outreach_variant_texts: the texts of the variants the letter does not read now, so a person can
-- take an earlier one back. No events; deleted with the letter's own text, and when it is sent.
-- outreach_letter_texts gains the number of the variant the text is.

CREATE TABLE outreach_variants (
  id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  letter_id     uuid NOT NULL REFERENCES outreach_letters (id),
  status        text NOT NULL CHECK (status IN ('asked', 'written', 'failed')),
  -- The first text is 1; each new variant takes the next number.
  number        smallint CHECK (number BETWEEN 1 AND 99),
  provider      text CHECK (provider IN ('anthropic', 'openai', 'google')),
  model         text CHECK (model ~ '^[A-Za-z0-9._:-]{1,64}$'),
  task_version  integer CHECK (task_version >= 1),
  failure       text CHECK (failure IN ('no_model', 'budget', 'rejected', 'failed', 'closed')),
  asked_at      timestamptz(3) NOT NULL,
  -- Who asked: the writer for the first text, a person for the next ones.
  actor_type    actor_type NOT NULL CHECK (actor_type IN ('owner', 'member', 'agent')),
  actor_id      actor_id NOT NULL,
  finished_at   timestamptz(3),
  -- When the person who asked got the answer.
  shown_at      timestamptz(3),
  taken_at      timestamptz(3),
  CONSTRAINT outreach_variants_state CHECK (CASE status
    WHEN 'asked' THEN num_nonnulls(number, model, failure, finished_at, shown_at, taken_at) = 0
    -- Only a first text drafted before this journal may have no known author.
    WHEN 'written' THEN num_nonnulls(number, finished_at) = 2 AND failure IS NULL
      AND (model IS NOT NULL OR number = 1)
    ELSE num_nonnulls(failure, finished_at) = 2 AND num_nonnulls(number, taken_at) = 0
      AND (failure = 'rejected') = (model IS NOT NULL)
  END),
  CONSTRAINT outreach_variants_author CHECK (num_nonnulls(provider, model, task_version) IN (0, 3)),
  CONSTRAINT outreach_variants_finished CHECK (finished_at >= asked_at)
);
CREATE UNIQUE INDEX outreach_variants_number ON outreach_variants (letter_id, number)
  WHERE number IS NOT NULL;
-- One press at a time, and one variant of a letter goes out.
CREATE UNIQUE INDEX outreach_variants_one_request ON outreach_variants (letter_id)
  WHERE status = 'asked';
CREATE UNIQUE INDEX outreach_variants_one_taken ON outreach_variants (letter_id)
  WHERE taken_at IS NOT NULL;
CREATE INDEX outreach_variants_unshown_idx ON outreach_variants (id) WHERE shown_at IS NULL;
COMMENT ON TABLE outreach_variants IS
  'Who wrote a letter (phase 44, D-109): models and versions, presses of «Спросить другую AI» and the variant that was sent — codes only, never texts.';

-- A press is answered once, and an answer never changes: only its delivery and the choice are added.
CREATE FUNCTION guard_outreach_variant() RETURNS trigger
  LANGUAGE plpgsql
  AS $$
BEGIN
  IF (NEW.id, NEW.letter_id, NEW.asked_at, NEW.actor_type, NEW.actor_id)
       IS DISTINCT FROM (OLD.id, OLD.letter_id, OLD.asked_at, OLD.actor_type, OLD.actor_id)
     OR (OLD.status <> 'asked'
         AND (NEW.status, NEW.number, NEW.provider, NEW.model, NEW.task_version, NEW.failure,
              NEW.finished_at)
           IS DISTINCT FROM (OLD.status, OLD.number, OLD.provider, OLD.model, OLD.task_version,
              OLD.failure, OLD.finished_at))
     OR (OLD.shown_at IS NOT NULL AND NEW.shown_at IS DISTINCT FROM OLD.shown_at)
     OR (OLD.taken_at IS NOT NULL AND NEW.taken_at IS DISTINCT FROM OLD.taken_at) THEN
    RAISE EXCEPTION 'an answered variant is immutable'
      USING ERRCODE = 'restrict_violation', TABLE = TG_TABLE_NAME,
            CONSTRAINT = 'outreach_variants_update_forbidden';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER outreach_variants_guard BEFORE UPDATE ON outreach_variants
  FOR EACH ROW EXECUTE FUNCTION guard_outreach_variant();
CREATE TRIGGER outreach_variants_no_delete BEFORE DELETE ON outreach_variants
  FOR EACH ROW EXECUTE FUNCTION reject_change();
CREATE TRIGGER outreach_variants_no_truncate BEFORE TRUNCATE ON outreach_variants
  FOR EACH STATEMENT EXECUTE FUNCTION reject_change();

ALTER TABLE outreach_letter_texts ADD COLUMN variant smallint CHECK (variant BETWEEN 1 AND 99);

CREATE TABLE outreach_variant_texts (
  letter_id  uuid NOT NULL REFERENCES outreach_letter_texts (letter_id) ON DELETE CASCADE,
  number     smallint NOT NULL CHECK (number BETWEEN 1 AND 99),
  subject    text CHECK (char_length(subject) BETWEEN 1 AND 200),
  body       text NOT NULL CHECK (char_length(body) BETWEEN 1 AND 5000),
  PRIMARY KEY (letter_id, number)
);
COMMENT ON TABLE outreach_variant_texts IS
  'Texts of the other variants of a letter (phase 44, D-109): no events, deleted for real with the letter''s text and when it is sent.';

-- The letters drafted before: their author is the last model that answered the writer for them.
INSERT INTO outreach_variants
  (letter_id, status, number, provider, model, task_version, asked_at, actor_type, actor_id,
   finished_at, shown_at)
SELECT l.id, 'written', 1, c.provider, c.model, c.task_version, w.occurred_at, w.actor_type,
  w.actor_id, w.occurred_at, w.occurred_at
FROM agent_work w
JOIN outreach_letters l ON l.id::text = w.result ->> 'letter'
JOIN LATERAL (
  SELECT provider, model, task_version FROM ai_calls
  WHERE task = w.task AND purpose = 'task' AND outcome = 'ok' AND correlation_id = w.correlation_id
  ORDER BY id DESC LIMIT 1
) c ON true
WHERE w.agent = 'outreach-writer' AND w.outcome = 'done';
UPDATE outreach_letter_texts t SET variant = 1
FROM outreach_variants v WHERE v.letter_id = t.letter_id;
