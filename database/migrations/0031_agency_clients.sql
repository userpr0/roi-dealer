-- 0031_agency_clients — clients of the agency (phase 20c, ADR-0020, D-048).
--
-- clients, engagements: versioned entities with events. A client is only a code, a vertical, a
-- market, a channel and a status: no names, sites, emails or phones (ADR-0020 §1).
-- client_contacts: everything that points to people and the business — no events, deleted for
-- real (by hand, by /forget and after the retention period, D-048).
-- do_not_contact: SHA-256 of the emails of people who said no — append-only, so nobody is written
-- to again after their contact is deleted (CAN-SPAM opt-out).
-- revenue_entries.client_id: money of /income linked to the client; older lines stay as they are.

ALTER DOMAIN entity_type DROP CONSTRAINT entity_type_check;
ALTER DOMAIN entity_type ADD CONSTRAINT entity_type_check CHECK (VALUE IN (
  'source', 'evidence', 'signal', 'pain', 'opportunity', 'decision', 'approval_request',
  'hypothesis', 'experiment', 'cost_entry', 'contribution', 'reward', 'knowledge_asset',
  'system_control', 'principal', 'source_snapshot', 'revenue_entry', 'media_asset', 'lead',
  'checkout', 'library_vertical', 'library_project', 'library_topic', 'property', 'client',
  'engagement'
));

CREATE TABLE clients (
  id               uuid PRIMARY KEY,
  code             text NOT NULL UNIQUE CHECK (code ~ '^C-[0-9]{4,6}$'),
  vertical         text NOT NULL CHECK (char_length(vertical) BETWEEN 1 AND 60),
  market           text NOT NULL CHECK (market IN ('US', 'GB', 'CA', 'AU')),
  channel          text NOT NULL
                     CHECK (channel IN ('fiverr', 'upwork', 'direct', 'referral', 'inbound')),
  status           text NOT NULL
                     CHECK (status IN ('prospect', 'contacted', 'proposal', 'won', 'active', 'done', 'lost')),
  created_at       timestamptz(3) NOT NULL,
  created_by_type  actor_type NOT NULL CHECK (created_by_type IN ('owner', 'member')),
  created_by_id    actor_id NOT NULL,
  updated_at       timestamptz(3) NOT NULL,
  version          integer NOT NULL CHECK (version >= 1),
  CONSTRAINT clients_updated_after_created CHECK (updated_at >= created_at)
);
CREATE INDEX clients_status_idx ON clients (status, updated_at);
COMMENT ON TABLE clients IS 'Agency clients (phase 20c, ADR-0020): a code, never a name.';

CREATE TRIGGER clients_versioned_update BEFORE UPDATE ON clients
  FOR EACH ROW EXECUTE FUNCTION guard_versioned_update();
CREATE TRIGGER clients_no_delete BEFORE DELETE ON clients
  FOR EACH ROW EXECUTE FUNCTION reject_change();
CREATE TRIGGER clients_no_truncate BEFORE TRUNCATE ON clients
  FOR EACH STATEMENT EXECUTE FUNCTION reject_change();
CREATE CONSTRAINT TRIGGER clients_requires_event AFTER INSERT OR UPDATE ON clients
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION require_event('client');

CREATE TABLE engagements (
  id               uuid PRIMARY KEY,
  client_id        uuid NOT NULL REFERENCES clients (id),
  package          text NOT NULL CHECK (char_length(package) BETWEEN 1 AND 120),
  price_cents      integer NOT NULL CHECK (price_cents BETWEEN 1 AND 100000000),
  status           text NOT NULL CHECK (status IN ('proposed', 'active', 'delivered', 'cancelled')),
  created_at       timestamptz(3) NOT NULL,
  created_by_type  actor_type NOT NULL CHECK (created_by_type IN ('owner', 'member')),
  created_by_id    actor_id NOT NULL,
  updated_at       timestamptz(3) NOT NULL,
  version          integer NOT NULL CHECK (version >= 1),
  CONSTRAINT engagements_updated_after_created CHECK (updated_at >= created_at)
);
CREATE INDEX engagements_client_idx ON engagements (client_id, created_at);
COMMENT ON TABLE engagements IS 'Work sold to an agency client (phase 20c): a package and a price in USD cents.';

CREATE TRIGGER engagements_versioned_update BEFORE UPDATE ON engagements
  FOR EACH ROW EXECUTE FUNCTION guard_versioned_update();
CREATE TRIGGER engagements_no_delete BEFORE DELETE ON engagements
  FOR EACH ROW EXECUTE FUNCTION reject_change();
CREATE TRIGGER engagements_no_truncate BEFORE TRUNCATE ON engagements
  FOR EACH STATEMENT EXECUTE FUNCTION reject_change();
CREATE CONSTRAINT TRIGGER engagements_requires_event AFTER INSERT OR UPDATE ON engagements
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION require_event('engagement');

CREATE TABLE client_contacts (
  client_id     uuid PRIMARY KEY REFERENCES clients (id),
  business      text CHECK (char_length(business) BETWEEN 1 AND 120),
  site          text CHECK (char_length(site) BETWEEN 1 AND 200),
  person        text CHECK (char_length(person) BETWEEN 1 AND 80),
  email         text CHECK (char_length(email) BETWEEN 3 AND 254 AND email ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$'),
  phone         text CHECK (phone ~ '^\+[0-9]{10,15}$'),
  order_link    text CHECK (char_length(order_link) BETWEEN 1 AND 300 AND order_link ~ '^https://'),
  source        text NOT NULL CHECK (source IN ('platform', 'inbound', 'referral', 'public_site')),
  recorded_at   timestamptz(3) NOT NULL,
  updated_at    timestamptz(3) NOT NULL,
  CONSTRAINT client_contacts_something CHECK (
    business IS NOT NULL OR site IS NOT NULL OR person IS NOT NULL OR email IS NOT NULL
    OR phone IS NOT NULL OR order_link IS NOT NULL
  )
);
COMMENT ON TABLE client_contacts IS
  'Contacts of agency clients (phase 20c): personal data, no events, deleted for real.';

CREATE TABLE do_not_contact (
  email_sha256  text PRIMARY KEY CHECK (email_sha256 ~ '^[0-9a-f]{64}$'),
  recorded_at   timestamptz(3) NOT NULL
);
COMMENT ON TABLE do_not_contact IS
  'SHA-256 of emails that refused letters (phase 20c, CAN-SPAM); never the email itself.';
CREATE TRIGGER do_not_contact_append_only BEFORE UPDATE OR DELETE ON do_not_contact
  FOR EACH ROW EXECUTE FUNCTION reject_change();
CREATE TRIGGER do_not_contact_no_truncate BEFORE TRUNCATE ON do_not_contact
  FOR EACH STATEMENT EXECUTE FUNCTION reject_change();

ALTER TABLE revenue_entries ADD COLUMN client_id uuid REFERENCES clients (id);
CREATE INDEX revenue_entries_client_id_idx ON revenue_entries (client_id);
