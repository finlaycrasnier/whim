-- What the collector's alert email needs to remember between nights (collector/src/alerts.js). Three new columns on
-- the one collector_state row:
--   alert_fault_on    the UTC day of the last fault email, so at most one goes out a day and the Monday summary
--                     knows whether the week had one
--   alert_summary_on  the UTC day of the last "all fine" Monday email
--   alert_memory      JSON: "flagged" lists the sources held or blocked when the last email decision was made (a
--                     source in the list is not new next time), and "first" gives the day each city was first seen
-- The collector writes them in the same statement that already marks the night's status, so the alerts add no write.
-- A new column with no default changes no row. The file has no BEGIN or COMMIT, because D1 refuses them.

ALTER TABLE collector_state ADD COLUMN alert_fault_on TEXT CHECK (alert_fault_on IS date(alert_fault_on));

ALTER TABLE collector_state ADD COLUMN alert_summary_on TEXT CHECK (alert_summary_on IS date(alert_summary_on));

ALTER TABLE collector_state ADD COLUMN alert_memory TEXT CHECK (alert_memory IS NULL OR json_valid(alert_memory));
