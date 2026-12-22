-- Whim's schema change for the daily (unasked) pick: Muse's report, and a pick held back behind a check-in. The
-- design is "Proactive recommendations", "The report" and "One unasked message a day" in planning/03-architecture.md.
-- The send-by time and the booking close already have columns (send_by_at, booking_closes_at in 0001).
--
-- recommendations gains three columns:
--   report              Muse's report: 'served' or 'dropped'. Whim keeps the first report for a pick, and a repeat
--                       changes nothing. The state follows "States of a recommendation", so a late 'dropped' is kept
--                       here while the state stays expired.
--   reported_at         when the first report arrived.
--   check_in_first_for  set on a daily pick that went out while a check-in was due: the id of the pick whose
--                       check-in comes first. Each check-in holds back at most one daily pick. A dropped pick that
--                       has it ends the day's unasked picks.
-- The file has no BEGIN or COMMIT, because D1 refuses them.

ALTER TABLE recommendations ADD COLUMN report TEXT CHECK (report IN ('served', 'dropped'));

ALTER TABLE recommendations ADD COLUMN reported_at TEXT CHECK (reported_at IS strftime('%Y-%m-%dT%H:%M:%SZ', reported_at));

ALTER TABLE recommendations ADD COLUMN check_in_first_for TEXT REFERENCES recommendations (id) ON DELETE SET NULL
  CHECK (length(check_in_first_for) = 34 AND substr(check_in_first_for, 1, 2) = 'r_');

CREATE INDEX recommendations_check_in_first ON recommendations (check_in_first_for);
