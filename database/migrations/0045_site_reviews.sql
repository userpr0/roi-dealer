-- 0045_site_reviews — the review of a company's site, the gift of the first letter (phase 44,
-- step 3a; D-105, D-109).
--
-- site_reviews: one row per press — a person asks for a review, or another AI for one more: asked,
-- then written or failed with a code, and the model that wrote it. Codes only, never texts.
-- site_review_texts: the review itself. No events; it goes with the company's contacts, whatever
-- deletes them: a refusal, a person's request or the retention period.

CREATE TABLE site_reviews (
  id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  company_id    uuid NOT NULL REFERENCES companies (id),
  status        text NOT NULL CHECK (status IN ('asked', 'written', 'failed')),
  number        smallint CHECK (number BETWEEN 1 AND 99),
  provider      text CHECK (provider IN ('anthropic', 'openai', 'google')),
  model         text CHECK (model ~ '^[A-Za-z0-9._:-]{1,64}$'),
  task_version  integer CHECK (task_version >= 1),
  failure       text CHECK (failure IN (
                  'no_model', 'budget', 'rejected', 'blocked', 'unreachable', 'failed', 'closed')),
  asked_at      timestamptz(3) NOT NULL,
  actor_type    actor_type NOT NULL CHECK (actor_type IN ('owner', 'member')),
  actor_id      actor_id NOT NULL,
  finished_at   timestamptz(3),
  -- When the person who asked got the answer.
  shown_at      timestamptz(3),
  CONSTRAINT site_reviews_state CHECK (CASE status
    WHEN 'asked' THEN num_nonnulls(number, model, failure, finished_at, shown_at) = 0
    -- Without an author the review is code only: the company has no page a model could read.
    WHEN 'written' THEN num_nonnulls(number, finished_at) = 2 AND failure IS NULL
    ELSE num_nonnulls(failure, finished_at) = 2 AND number IS NULL
      AND (failure = 'rejected') = (model IS NOT NULL)
  END),
  CONSTRAINT site_reviews_author CHECK (num_nonnulls(provider, model, task_version) IN (0, 3)),
  CONSTRAINT site_reviews_finished CHECK (finished_at >= asked_at)
);
CREATE UNIQUE INDEX site_reviews_number ON site_reviews (company_id, number)
  WHERE number IS NOT NULL;
CREATE UNIQUE INDEX site_reviews_one_request ON site_reviews (company_id) WHERE status = 'asked';
CREATE INDEX site_reviews_unshown_idx ON site_reviews (id) WHERE shown_at IS NULL;
COMMENT ON TABLE site_reviews IS
  'Reviews of companies'' sites (phase 44, step 3a): presses, models and failures — codes only, never texts.';

-- A press is answered once, and an answer never changes: only its delivery is added.
CREATE FUNCTION guard_site_review() RETURNS trigger
  LANGUAGE plpgsql
  AS $$
BEGIN
  IF (NEW.id, NEW.company_id, NEW.asked_at, NEW.actor_type, NEW.actor_id)
       IS DISTINCT FROM (OLD.id, OLD.company_id, OLD.asked_at, OLD.actor_type, OLD.actor_id)
     OR (OLD.status <> 'asked'
         AND (NEW.status, NEW.number, NEW.provider, NEW.model, NEW.task_version, NEW.failure,
              NEW.finished_at)
           IS DISTINCT FROM (OLD.status, OLD.number, OLD.provider, OLD.model, OLD.task_version,
              OLD.failure, OLD.finished_at))
     OR (OLD.shown_at IS NOT NULL AND NEW.shown_at IS DISTINCT FROM OLD.shown_at) THEN
    RAISE EXCEPTION 'an answered review is immutable'
      USING ERRCODE = 'restrict_violation', TABLE = TG_TABLE_NAME,
            CONSTRAINT = 'site_reviews_update_forbidden';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER site_reviews_guard BEFORE UPDATE ON site_reviews
  FOR EACH ROW EXECUTE FUNCTION guard_site_review();
CREATE TRIGGER site_reviews_no_delete BEFORE DELETE ON site_reviews
  FOR EACH ROW EXECUTE FUNCTION reject_change();
CREATE TRIGGER site_reviews_no_truncate BEFORE TRUNCATE ON site_reviews
  FOR EACH STATEMENT EXECUTE FUNCTION reject_change();

CREATE TABLE site_review_texts (
  review_id    bigint PRIMARY KEY REFERENCES site_reviews (id),
  company_id   uuid NOT NULL REFERENCES company_contacts (company_id) ON DELETE CASCADE,
  content      jsonb NOT NULL CHECK (jsonb_typeof(content) = 'object'),
  recorded_at  timestamptz(3) NOT NULL
);
CREATE INDEX site_review_texts_company_idx ON site_review_texts (company_id);
COMMENT ON TABLE site_review_texts IS
  'The words of a site review (phase 44, step 3a): no events, deleted for real with the company''s contacts.';
