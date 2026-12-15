-- 0035_companies — the company base of the letters to US businesses (phase 44, ADR-0028).
--
-- companies: versioned entities with events. A company is only a code, a niche, an area, its source
-- record and a status — businesses, not people, and no names, sites, emails or phones.
-- company_contacts: the name, site, phone, address and business email of a company — no events,
-- deleted for real (by a refusal, by /forget and after the retention period).
-- company_checks: what the site robot found — codes and numbers, never page text. Append-only.

ALTER DOMAIN entity_type DROP CONSTRAINT entity_type_check;
ALTER DOMAIN entity_type ADD CONSTRAINT entity_type_check CHECK (VALUE IN (
  'source', 'evidence', 'signal', 'pain', 'opportunity', 'decision', 'approval_request',
  'hypothesis', 'experiment', 'cost_entry', 'contribution', 'reward', 'knowledge_asset',
  'system_control', 'principal', 'source_snapshot', 'revenue_entry', 'media_asset', 'lead',
  'checkout', 'library_vertical', 'library_project', 'library_topic', 'property', 'client',
  'engagement', 'company'
));

CREATE TABLE companies (
  id               uuid PRIMARY KEY,
  code             text NOT NULL UNIQUE CHECK (code ~ '^P-[0-9]{6}$'),
  niche            text NOT NULL CHECK (niche ~ '^[a-z0-9]+(-[a-z0-9]+)*$' AND char_length(niche) <= 60),
  area             text NOT NULL CHECK (area ~ '^[a-z0-9]+(-[a-z0-9]+)*$' AND char_length(area) <= 60),
  source           text NOT NULL CHECK (source ~ '^[a-z0-9]+(-[a-z0-9]+)*$' AND char_length(source) <= 60),
  source_record    text NOT NULL CHECK (source_record ~ '^[A-Za-z0-9._:-]{1,100}$'),
  status           text NOT NULL CHECK (status IN (
                     'found', 'checked', 'queued', 'contacted', 'replied', 'won', 'lost',
                     'do_not_contact')),
  created_at       timestamptz(3) NOT NULL,
  created_by_type  actor_type NOT NULL CHECK (created_by_type IN ('integration', 'owner', 'member')),
  created_by_id    actor_id NOT NULL,
  updated_at       timestamptz(3) NOT NULL,
  version          integer NOT NULL CHECK (version >= 1),
  CONSTRAINT companies_updated_after_created CHECK (updated_at >= created_at),
  CONSTRAINT companies_once_per_record UNIQUE (source, source_record)
);
CREATE INDEX companies_niche_area_idx ON companies (niche, area, status);
COMMENT ON TABLE companies IS 'The outreach base (phase 44, ADR-0028): businesses by code, never a name.';

CREATE TRIGGER companies_versioned_update BEFORE UPDATE ON companies
  FOR EACH ROW EXECUTE FUNCTION guard_versioned_update();
CREATE TRIGGER companies_no_delete BEFORE DELETE ON companies
  FOR EACH ROW EXECUTE FUNCTION reject_change();
CREATE TRIGGER companies_no_truncate BEFORE TRUNCATE ON companies
  FOR EACH STATEMENT EXECUTE FUNCTION reject_change();
CREATE CONSTRAINT TRIGGER companies_requires_event AFTER INSERT OR UPDATE ON companies
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION require_event('company');

CREATE TABLE company_contacts (
  company_id   uuid PRIMARY KEY REFERENCES companies (id),
  business     text CHECK (char_length(business) BETWEEN 1 AND 200),
  site         text CHECK (char_length(site) BETWEEN 1 AND 300 AND site ~ '^https?://'),
  phone        text CHECK (phone ~ '^\+[0-9]{10,15}$'),
  address      text CHECK (char_length(address) BETWEEN 1 AND 300),
  email        text CHECK (char_length(email) BETWEEN 3 AND 254 AND email ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$'),
  email_source text CHECK (email_source IN ('site', 'open_data', 'manual')),
  recorded_at  timestamptz(3) NOT NULL,
  updated_at   timestamptz(3) NOT NULL,
  CONSTRAINT company_contacts_email_source CHECK ((email IS NULL) = (email_source IS NULL)),
  CONSTRAINT company_contacts_updated_after_recorded CHECK (updated_at >= recorded_at)
);
COMMENT ON TABLE company_contacts IS
  'Contacts of the outreach base (phase 44): business data, no events, deleted for real.';

CREATE TABLE company_checks (
  id             bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  company_id     uuid NOT NULL REFERENCES companies (id),
  checked_at     timestamptz(3) NOT NULL,
  robot_version  text NOT NULL CHECK (robot_version ~ '^[0-9]+\.[0-9]+$'),
  pages          smallint NOT NULL CHECK (pages BETWEEN 0 AND 2),
  findings       jsonb NOT NULL CHECK (jsonb_typeof(findings) = 'array')
);
CREATE INDEX company_checks_company_idx ON company_checks (company_id, checked_at DESC);
COMMENT ON TABLE company_checks IS
  'Append-only journal: what the site robot found (phase 44) — codes and numbers, never page text.';
CREATE TRIGGER company_checks_append_only BEFORE UPDATE OR DELETE ON company_checks
  FOR EACH ROW EXECUTE FUNCTION reject_change();
CREATE TRIGGER company_checks_no_truncate BEFORE TRUNCATE ON company_checks
  FOR EACH STATEMENT EXECUTE FUNCTION reject_change();
