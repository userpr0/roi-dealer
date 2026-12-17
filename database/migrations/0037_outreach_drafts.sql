-- 0037_outreach_drafts — drafts of the first letters (phase 44 part 2b, step 2b-2, D-077, D-086).
--
-- company_contacts: what the robot's AI pass said about the home page it had just read
-- (`describe-site`): whether it is a working site of a business of the niche, and a description of
-- at most 300 characters that code accepted. No events; deleted with the contacts, and cleared when
-- the site changes. The letters' writer skips a company whose page is not such a site.
-- agent_work: the letters' writer records each company version it worked on, once.

ALTER TABLE company_contacts
  ADD COLUMN site_business boolean,
  ADD COLUMN site_description text CHECK (char_length(site_description) BETWEEN 1 AND 300),
  ADD CONSTRAINT company_contacts_description_of_business
    CHECK (site_description IS NULL OR site_business IS TRUE);

ALTER TABLE agent_work DROP CONSTRAINT agent_work_subject_type_check;
ALTER TABLE agent_work ADD CONSTRAINT agent_work_subject_type_check
  CHECK (subject_type IN ('pain', 'opportunity', 'experiment', 'media_asset', 'company'));
