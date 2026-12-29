-- 0040_booking_offer — a new reason for the letters to companies (phase 44, D-100).
--
-- outreach_letters.offer_kind gains «booking»: the site has no online booking, and Google's AI
-- search in the US now links people to booking pages of home-service companies. Half of the
-- companies without booking get it (`leadsWithBooking` in @roi-dealer/domain), the other half the
-- usual offer; the kind stays on every letter of the chain, to compare the replies.

ALTER TABLE outreach_letters DROP CONSTRAINT outreach_letters_offer_kind_check;
ALTER TABLE outreach_letters ADD CONSTRAINT outreach_letters_offer_kind_check
  CHECK (offer_kind IN ('new_site', 'fixes', 'growth', 'booking'));
