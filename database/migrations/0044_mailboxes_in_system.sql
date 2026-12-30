-- 0044_mailboxes_in_system — the system sends the letters a person approved and reads their answers
-- (phase 44, step 2b-4; ADR-0031, D-090).
--
-- outreach_mailboxes gains connected_at: since then the system works with the mailbox at Google; and
-- resumed_at: when its last pause was lifted, so letters that came back before it do not count again.
-- outreach_letters gains the status «approved»: a person read the letter and pressed «Отправить»,
-- the system sends it from the mailbox of the letter. Nothing else lets a letter out.
-- outreach_outcomes and outreach_variants may be recorded by the system: it read an answer itself.
-- mailbox_keys: Google's key of a connected mailbox, encrypted — the cipher key lives only in the
-- variables of the worker — and up to when its mail has been looked at. Deleted when it is
-- disconnected.
-- mailbox_sign_ins: a person's sign-in at Google in progress: the hash of its one-time state, the
-- link until it is shown and Google's one-time code until it is used. Minutes, then deleted.
-- outreach_deliveries: a letter given to Google: when, and its message and thread there — so a
-- crash never sends a letter twice and the next letter goes into the same thread.
-- mailbox_messages: what came into a connected mailbox about our letters — a code and Google's ids,
-- never an address, a subject or a word. Other mail of the mailbox is not recorded at all.
-- mailbox_news: what the bot tells a seller about their mailbox, each once: codes only.

ALTER TABLE outreach_mailboxes
  ADD COLUMN resumed_at timestamptz(3),
  ADD COLUMN connected_at timestamptz(3);

ALTER TABLE outreach_letters
  DROP CONSTRAINT outreach_letters_status_check,
  ADD CONSTRAINT outreach_letters_status_check CHECK (status IN (
    'draft', 'approved', 'sent', 'bounced', 'complained', 'cancelled')),
  DROP CONSTRAINT outreach_letters_sent,
  ADD CONSTRAINT outreach_letters_sent CHECK (
    (status IN ('draft', 'cancelled')) = (mailbox_id IS NULL)
    AND (status IN ('draft', 'cancelled', 'approved')) = (sent_at IS NULL));
CREATE INDEX outreach_letters_approved_idx ON outreach_letters (updated_at)
  WHERE status = 'approved';

ALTER TABLE outreach_outcomes
  DROP CONSTRAINT outreach_outcomes_actor_type_check,
  ADD CONSTRAINT outreach_outcomes_actor_type_check CHECK (
    actor_type IN ('owner', 'member', 'system'));

ALTER TABLE outreach_variants
  DROP CONSTRAINT outreach_variants_actor_type_check,
  ADD CONSTRAINT outreach_variants_actor_type_check CHECK (
    actor_type IN ('owner', 'member', 'agent', 'system'));

CREATE TABLE mailbox_keys (
  mailbox_id    uuid PRIMARY KEY REFERENCES outreach_mailboxes (id),
  -- AES-256-GCM: a nonce of 12 bytes, a tag of 16 and the encrypted key.
  sealed        bytea NOT NULL CHECK (octet_length(sealed) BETWEEN 29 AND 4096),
  connected_at  timestamptz(3) NOT NULL,
  read_to       timestamptz(3) NOT NULL
);
COMMENT ON TABLE mailbox_keys IS
  'Google''s keys of connected mailboxes (ADR-0031): encrypted, no events, deleted for real when a mailbox is disconnected.';

CREATE TABLE mailbox_sign_ins (
  mailbox_id    uuid PRIMARY KEY REFERENCES outreach_mailboxes (id),
  status        text NOT NULL CHECK (status IN ('asked', 'linked', 'returned')),
  asked_at      timestamptz(3) NOT NULL,
  actor_type    actor_type NOT NULL CHECK (actor_type IN ('owner', 'member')),
  actor_id      actor_id NOT NULL,
  state_sha256  text UNIQUE CHECK (state_sha256 ~ '^[0-9a-f]{64}$'),
  link          text CHECK (char_length(link) BETWEEN 10 AND 2000),
  code          text CHECK (char_length(code) BETWEEN 1 AND 1000),
  CONSTRAINT mailbox_sign_ins_state CHECK (CASE status
    WHEN 'asked' THEN num_nonnulls(state_sha256, link, code) = 0
    WHEN 'linked' THEN state_sha256 IS NOT NULL AND code IS NULL
    ELSE num_nonnulls(state_sha256, code) = 2 AND link IS NULL
  END)
);
COMMENT ON TABLE mailbox_sign_ins IS
  'Sign-ins at Google in progress (ADR-0031): one per mailbox, no events, deleted when they end.';

CREATE TABLE outreach_deliveries (
  letter_id         uuid PRIMARY KEY REFERENCES outreach_letters (id),
  mailbox_id        uuid NOT NULL REFERENCES outreach_mailboxes (id),
  attempted_at      timestamptz(3) NOT NULL,
  gmail_message_id  text CHECK (gmail_message_id ~ '^[A-Za-z0-9_-]{1,64}$'),
  gmail_thread_id   text CHECK (gmail_thread_id ~ '^[A-Za-z0-9_-]{1,64}$'),
  CONSTRAINT outreach_deliveries_ids CHECK (num_nonnulls(gmail_message_id, gmail_thread_id) IN (0, 2))
);
CREATE INDEX outreach_deliveries_thread_idx ON outreach_deliveries (mailbox_id, gmail_thread_id)
  WHERE gmail_thread_id IS NOT NULL;
COMMENT ON TABLE outreach_deliveries IS
  'Letters given to Google by the system (ADR-0031): the attempt and Google''s ids, no events.';

CREATE TABLE mailbox_messages (
  mailbox_id        uuid NOT NULL REFERENCES outreach_mailboxes (id),
  gmail_message_id  text NOT NULL CHECK (gmail_message_id ~ '^[A-Za-z0-9_-]{1,64}$'),
  gmail_thread_id   text NOT NULL CHECK (gmail_thread_id ~ '^[A-Za-z0-9_-]{1,64}$'),
  letter_id         uuid NOT NULL REFERENCES outreach_letters (id),
  kind              text NOT NULL CHECK (kind IN (
                      'reply', 'stop', 'client', 'auto_reply', 'bounce', 'delay', 'sent_by_hand')),
  received_at       timestamptz(3) NOT NULL,
  PRIMARY KEY (mailbox_id, gmail_message_id)
);
CREATE INDEX mailbox_messages_letter_idx ON mailbox_messages (letter_id, received_at DESC);
CREATE INDEX mailbox_messages_thread_idx ON mailbox_messages (mailbox_id, gmail_thread_id);
CREATE INDEX mailbox_messages_received_idx ON mailbox_messages (received_at);
COMMENT ON TABLE mailbox_messages IS
  'Append-only journal (ADR-0031): mail about our letters in connected mailboxes — codes and Google''s ids, never an address or a word.';
CREATE TRIGGER mailbox_messages_append_only BEFORE UPDATE OR DELETE ON mailbox_messages
  FOR EACH ROW EXECUTE FUNCTION reject_change();
CREATE TRIGGER mailbox_messages_no_truncate BEFORE TRUNCATE ON mailbox_messages
  FOR EACH STATEMENT EXECUTE FUNCTION reject_change();

CREATE TABLE mailbox_news (
  id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  seller_type  actor_type NOT NULL CHECK (seller_type IN ('owner', 'member')),
  seller_id    actor_id NOT NULL,
  kind         text NOT NULL CHECK (kind IN (
                 'sign_in', 'connected', 'not_connected', 'disconnected', 'reply', 'auto_reply',
                 'stop', 'client', 'answer_sent', 'not_sent', 'paused')),
  mailbox_id   uuid NOT NULL REFERENCES outreach_mailboxes (id),
  letter_id    uuid REFERENCES outreach_letters (id),
  reason       text CHECK (reason ~ '^[a-z_]{1,30}$'),
  recorded_at  timestamptz(3) NOT NULL,
  shown_at     timestamptz(3)
);
CREATE INDEX mailbox_news_unshown_idx ON mailbox_news (id) WHERE shown_at IS NULL;
COMMENT ON TABLE mailbox_news IS
  'What the bot tells a seller about their mailbox (ADR-0031), each once: codes only.';
