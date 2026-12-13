-- 0033_topic_shelves — tracking mode of the scouts (phase 06b part 2, D-052).
--
-- A scout topic now says which shelf it starts on ('hot' — this week and month, 'evergreen' —
-- always relevant) and where it came from ('owner' — /seek, 'seed' — the vertical's starting
-- list in code, 'calendar' — an event of the vertical calendar, with its key). Code computes the
-- rest — active, fading, archived, evergreen by steady mentions — from these facts, the calendar
-- and the publication dates of the topic's evidence. No state is stored; the table stays
-- append-only (adding columns rewrites no row and fires no row trigger).

ALTER TABLE vertical_topics
  ADD COLUMN shelf text NOT NULL DEFAULT 'evergreen' CHECK (shelf IN ('hot', 'evergreen')),
  ADD COLUMN origin text NOT NULL DEFAULT 'owner' CHECK (origin IN ('owner', 'seed', 'calendar')),
  ADD COLUMN event_key text CHECK (
    event_key ~ '^[a-z0-9]+(-[a-z0-9]+)*$' AND char_length(event_key) <= 60),
  ADD CONSTRAINT vertical_topics_calendar_event
    CHECK ((origin = 'calendar') = (event_key IS NOT NULL));

COMMENT ON COLUMN vertical_topics.shelf IS 'The shelf the topic starts on (D-052); the current one is computed in code.';
COMMENT ON COLUMN vertical_topics.event_key IS 'The VERTICAL_CALENDAR event of a calendar topic.';
