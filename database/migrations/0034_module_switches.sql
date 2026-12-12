-- 0034_module_switches — a switch for every module (phase 41, ADR-0023, D-058).
--
-- system_controls: besides the automation kill switch, one row per module that was ever switched,
-- key `module:<kind>:<name>`, with the same versions and events. No row: the module is on. The
-- owner switches a module in /modules; its fuse (`system:fuse`) only switches it off.
-- service_incidents: a module switched off by its fuse is an incident of the watchdog (kind
-- `fuse`, subject the module key), told once and closed once when the owner turns it back on.

ALTER TABLE system_controls DROP CONSTRAINT system_controls_key_check;
ALTER TABLE system_controls ADD CONSTRAINT system_controls_key_check CHECK (
  key = 'automation'
  OR (key ~ '^module:[a-z0-9]+(-[a-z0-9]+)*:[a-z0-9]+(-[a-z0-9]+)*$' AND char_length(key) <= 64));
COMMENT ON TABLE system_controls IS
  'Switches: the automation kill switch (D-002) and one per module (ADR-0023).';

ALTER TABLE service_incidents DROP CONSTRAINT service_incidents_kind_check;
ALTER TABLE service_incidents ADD CONSTRAINT service_incidents_kind_check
  CHECK (kind IN ('silent', 'version', 'ai_key', 'fuse'));
ALTER TABLE service_incidents DROP CONSTRAINT service_incidents_subject_check;
ALTER TABLE service_incidents ADD CONSTRAINT service_incidents_subject_check
  CHECK (subject ~ '^[a-z]{1,20}$' OR (kind = 'fuse' AND subject ~ '^[a-z0-9:-]{3,60}$'));
