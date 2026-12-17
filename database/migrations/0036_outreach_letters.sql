-- 0036_outreach_letters — the letters to companies (phase 44 part 2b, D-068, D-086).
--
-- outreach_mailboxes: versioned entities with events. A mailbox is a code and its seller — the
-- owner or a team member — and whether it is paused, never its address.
-- mailbox_contacts: the address of a mailbox — no events.
-- outreach_letters: versioned entities with events. A letter is one step of a company's chain, or a
-- seller's answer to a client: the company, the seller, the step, the template, the day it is due,
-- its mailbox and time once sent — never its text.
-- outreach_letter_texts: the subject and body of a letter — no events, deleted for real with the
-- company's contacts and 30 days after sending.
-- outreach_address_views: when a seller opened a company's address, or why it was refused — codes
-- only, append-only. A seller opens at most 50 addresses a day.

ALTER DOMAIN entity_type DROP CONSTRAINT entity_type_check;
ALTER DOMAIN entity_type ADD CONSTRAINT entity_type_check CHECK (VALUE IN (
  'source', 'evidence', 'signal', 'pain', 'opportunity', 'decision', 'approval_request',
  'hypothesis', 'experiment', 'cost_entry', 'contribution', 'reward', 'knowledge_asset',
  'system_control', 'principal', 'source_snapshot', 'revenue_entry', 'media_asset', 'lead',
  'checkout', 'library_vertical', 'library_project', 'library_topic', 'property', 'client',
  'engagement', 'company', 'outreach_mailbox', 'outreach_letter'
));

CREATE TABLE outreach_mailboxes (
  id               uuid PRIMARY KEY,
  code             text NOT NULL UNIQUE CHECK (code ~ '^M-[0-9]{2}$'),
  seller_type      actor_type NOT NULL CHECK (seller_type IN ('owner', 'member')),
  seller_id        actor_id NOT NULL,
  status           text NOT NULL CHECK (status IN ('active', 'paused')),
  pause_reason     text CHECK (pause_reason IN ('bounces', 'complaint', 'owner')),
  created_at       timestamptz(3) NOT NULL,
  created_by_type  actor_type NOT NULL CHECK (created_by_type = 'owner'),
  created_by_id    actor_id NOT NULL,
  updated_at       timestamptz(3) NOT NULL,
  version          integer NOT NULL CHECK (version >= 1),
  CONSTRAINT outreach_mailboxes_pause_reason CHECK ((status = 'paused') = (pause_reason IS NOT NULL)),
  CONSTRAINT outreach_mailboxes_updated_after_created CHECK (updated_at >= created_at)
);
CREATE INDEX outreach_mailboxes_seller_idx ON outreach_mailboxes (seller_type, seller_id);
COMMENT ON TABLE outreach_mailboxes IS
  'Mailboxes of the letters (phase 44, D-086): a code and its seller, never the address.';

CREATE TRIGGER outreach_mailboxes_versioned_update BEFORE UPDATE ON outreach_mailboxes
  FOR EACH ROW EXECUTE FUNCTION guard_versioned_update();
CREATE TRIGGER outreach_mailboxes_no_delete BEFORE DELETE ON outreach_mailboxes
  FOR EACH ROW EXECUTE FUNCTION reject_change();
CREATE TRIGGER outreach_mailboxes_no_truncate BEFORE TRUNCATE ON outreach_mailboxes
  FOR EACH STATEMENT EXECUTE FUNCTION reject_change();
CREATE CONSTRAINT TRIGGER outreach_mailboxes_requires_event AFTER INSERT OR UPDATE ON outreach_mailboxes
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION require_event('outreach_mailbox');

CREATE TABLE mailbox_contacts (
  mailbox_id   uuid PRIMARY KEY REFERENCES outreach_mailboxes (id),
  address      text NOT NULL CHECK (char_length(address) BETWEEN 3 AND 254
                 AND address ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$'),
  recorded_at  timestamptz(3) NOT NULL
);
COMMENT ON TABLE mailbox_contacts IS 'The address of a letters mailbox (phase 44): no events.';

CREATE TABLE outreach_letters (
  id               uuid PRIMARY KEY,
  company_id       uuid NOT NULL REFERENCES companies (id),
  seller_type      actor_type NOT NULL CHECK (seller_type IN ('owner', 'member')),
  seller_id        actor_id NOT NULL,
  kind             text NOT NULL CHECK (kind IN ('chain', 'answer')),
  step             smallint CHECK (step BETWEEN 1 AND 3),
  template         text NOT NULL CHECK (template ~ '^[a-z0-9]+(-[a-z0-9]+)*(@[0-9]+)?$'
                     AND char_length(template) <= 60),
  offer_kind       text NOT NULL CHECK (offer_kind IN ('new_site', 'fixes', 'growth')),
  intro_variant    text CHECK (intro_variant IN ('pay_what_you_want', 'fixed')),
  due_on           date NOT NULL,
  score            numeric(10, 3) CHECK (score >= 0),
  status           text NOT NULL CHECK (status IN (
                     'draft', 'sent', 'bounced', 'complained', 'cancelled')),
  mailbox_id       uuid REFERENCES outreach_mailboxes (id),
  sent_at          timestamptz(3),
  created_at       timestamptz(3) NOT NULL,
  created_by_type  actor_type NOT NULL CHECK (created_by_type IN ('system', 'agent', 'owner', 'member')),
  created_by_id    actor_id NOT NULL,
  updated_at       timestamptz(3) NOT NULL,
  version          integer NOT NULL CHECK (version >= 1),
  CONSTRAINT outreach_letters_step CHECK ((kind = 'chain') = (step IS NOT NULL)),
  CONSTRAINT outreach_letters_sent CHECK (
    (status IN ('draft', 'cancelled')) = (sent_at IS NULL AND mailbox_id IS NULL)),
  CONSTRAINT outreach_letters_updated_after_created CHECK (updated_at >= created_at)
);
-- One live letter per step of a company's chain: a stopped chain cancels its drafts.
CREATE UNIQUE INDEX outreach_letters_one_per_step ON outreach_letters (company_id, step)
  WHERE kind = 'chain' AND status <> 'cancelled';
CREATE INDEX outreach_letters_queue_idx ON outreach_letters (seller_type, seller_id, status, due_on);
CREATE INDEX outreach_letters_mailbox_idx ON outreach_letters (mailbox_id, sent_at DESC)
  WHERE mailbox_id IS NOT NULL;
CREATE INDEX outreach_letters_company_idx ON outreach_letters (company_id, created_at);
COMMENT ON TABLE outreach_letters IS
  'Letters to companies (phase 44, D-086): the step, the template and where it went, never the text.';

CREATE TRIGGER outreach_letters_versioned_update BEFORE UPDATE ON outreach_letters
  FOR EACH ROW EXECUTE FUNCTION guard_versioned_update();
CREATE TRIGGER outreach_letters_no_delete BEFORE DELETE ON outreach_letters
  FOR EACH ROW EXECUTE FUNCTION reject_change();
CREATE TRIGGER outreach_letters_no_truncate BEFORE TRUNCATE ON outreach_letters
  FOR EACH STATEMENT EXECUTE FUNCTION reject_change();
CREATE CONSTRAINT TRIGGER outreach_letters_requires_event AFTER INSERT OR UPDATE ON outreach_letters
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION require_event('outreach_letter');

CREATE TABLE outreach_letter_texts (
  letter_id    uuid PRIMARY KEY REFERENCES outreach_letters (id),
  subject      text CHECK (char_length(subject) BETWEEN 1 AND 200),
  body         text NOT NULL CHECK (char_length(body) BETWEEN 1 AND 5000),
  recorded_at  timestamptz(3) NOT NULL
);
COMMENT ON TABLE outreach_letter_texts IS
  'Texts of the letters (phase 44): no events, deleted for real with the contacts and after 30 days.';

CREATE TABLE outreach_address_views (
  id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  seller_type  actor_type NOT NULL CHECK (seller_type IN ('owner', 'member')),
  seller_id    actor_id NOT NULL,
  company_id   uuid NOT NULL REFERENCES companies (id),
  viewed_at    timestamptz(3) NOT NULL,
  outcome      text NOT NULL CHECK (outcome IN (
                 'shown', 'limit', 'locked', 'do_not_contact', 'no_mail_server', 'no_address'))
);
CREATE INDEX outreach_address_views_seller_idx
  ON outreach_address_views (seller_type, seller_id, viewed_at DESC);
COMMENT ON TABLE outreach_address_views IS
  'Append-only journal (phase 44): a seller opened an address, or why not — codes only.';
CREATE TRIGGER outreach_address_views_append_only BEFORE UPDATE OR DELETE ON outreach_address_views
  FOR EACH ROW EXECUTE FUNCTION reject_change();
CREATE TRIGGER outreach_address_views_no_truncate BEFORE TRUNCATE ON outreach_address_views
  FOR EACH STATEMENT EXECUTE FUNCTION reject_change();
