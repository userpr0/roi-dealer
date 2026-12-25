-- 0038_outreach_senders — how a seller signs letters (phase 44 part 2b, step 2b-3, D-095).
--
-- outreach_senders: the signature of a seller — the owner or a team member: their real name, role,
-- the company name the clients see, a real postal address (CAN-SPAM) and the company site, which
-- is signed only from the second letter of a chain. No events: it is a person's own data, kept
-- while the seller works and deleted for real when they leave.

CREATE TABLE outreach_senders (
  seller_type     actor_type NOT NULL CHECK (seller_type IN ('owner', 'member')),
  seller_id       actor_id NOT NULL,
  name            text NOT NULL CHECK (char_length(name) BETWEEN 2 AND 80),
  role            text NOT NULL CHECK (char_length(role) BETWEEN 2 AND 60),
  company         text NOT NULL CHECK (char_length(company) BETWEEN 2 AND 60),
  postal_address  text NOT NULL CHECK (char_length(postal_address) BETWEEN 10 AND 200),
  site            text CHECK (site ~ '^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$'),
  updated_at      timestamptz(3) NOT NULL,
  PRIMARY KEY (seller_type, seller_id)
);
COMMENT ON TABLE outreach_senders IS
  'The signature of a seller (phase 44): a person''s own data, no events.';
