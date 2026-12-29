-- 0041_outreach_outcomes — what companies answered, and why people change letters (phase 44 part
-- 2b, step 2b-3b; D-086, D-100).
--
-- outreach_outcomes: what a company answered to our letters, as their seller marked it — a question
-- or interest, «not interested», «do not write», a complaint about spam, a deal with its client.
-- Codes only, never the words of an answer. A returned letter is the status of the letter itself.
-- outreach_edits: why a person changed a letter before sending it — a code of a short list, never
-- text. Both are append-only journals.
-- outreach_letter_texts gains two keys, the words of a letter's subject and of its first sentence in
-- lower case: they show a repeated letter and are deleted with the text.

CREATE TABLE outreach_outcomes (
  id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  company_id   uuid NOT NULL REFERENCES companies (id),
  letter_id    uuid NOT NULL REFERENCES outreach_letters (id),
  outcome      text NOT NULL CHECK (outcome IN (
                 'replied', 'not_interested', 'stop', 'complaint', 'deal')),
  client_id    uuid REFERENCES clients (id),
  recorded_at  timestamptz(3) NOT NULL,
  actor_type   actor_type NOT NULL CHECK (actor_type IN ('owner', 'member')),
  actor_id     actor_id NOT NULL,
  CONSTRAINT outreach_outcomes_client CHECK ((outcome = 'deal') = (client_id IS NOT NULL))
);
CREATE INDEX outreach_outcomes_company_idx ON outreach_outcomes (company_id, id DESC);
CREATE INDEX outreach_outcomes_recorded_idx ON outreach_outcomes (recorded_at);
COMMENT ON TABLE outreach_outcomes IS
  'Append-only journal (phase 44, D-086): what a company answered — codes only, never its words.';
CREATE TRIGGER outreach_outcomes_append_only BEFORE UPDATE OR DELETE ON outreach_outcomes
  FOR EACH ROW EXECUTE FUNCTION reject_change();
CREATE TRIGGER outreach_outcomes_no_truncate BEFORE TRUNCATE ON outreach_outcomes
  FOR EACH STATEMENT EXECUTE FUNCTION reject_change();

CREATE TABLE outreach_edits (
  id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  letter_id    uuid NOT NULL REFERENCES outreach_letters (id),
  action       text NOT NULL CHECK (action IN ('edit', 'rewrite')),
  reason       text NOT NULL CHECK (reason IN (
                 'facts', 'tone', 'language', 'generic', 'offer', 'length', 'other')),
  recorded_at  timestamptz(3) NOT NULL,
  actor_type   actor_type NOT NULL CHECK (actor_type IN ('owner', 'member')),
  actor_id     actor_id NOT NULL
);
CREATE INDEX outreach_edits_letter_idx ON outreach_edits (letter_id, id DESC);
CREATE INDEX outreach_edits_recorded_idx ON outreach_edits (recorded_at);
COMMENT ON TABLE outreach_edits IS
  'Append-only journal (phase 44, step 2b-3b): why a person changed a letter — a code, never text.';
CREATE TRIGGER outreach_edits_append_only BEFORE UPDATE OR DELETE ON outreach_edits
  FOR EACH ROW EXECUTE FUNCTION reject_change();
CREATE TRIGGER outreach_edits_no_truncate BEFORE TRUNCATE ON outreach_edits
  FOR EACH STATEMENT EXECUTE FUNCTION reject_change();

ALTER TABLE outreach_letter_texts
  ADD COLUMN subject_key text CHECK (char_length(subject_key) BETWEEN 1 AND 200),
  ADD COLUMN opening_key text CHECK (char_length(opening_key) BETWEEN 1 AND 200);
