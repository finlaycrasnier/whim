-- The connector's own use of a free allowance per UTC day, for the model check on each pick (worker/src/matching/check.js,
-- ARCHITECTURE.md 7.8). Today it counts one thing: the Workers AI neurons the check uses, which stop at 1,500 a day
-- (CHECK_DAILY_NEURONS) so the connector and the collector (8,000) stay inside the account's 10,000.
--
-- A pick reads the day's row in the batch it already sends. A pick that called the model adds to it with one upsert,
-- so the count costs at most one row written per pick, and none for a pick with no check.
--
-- The pick record needs no new column: recommendations.next_ten (0001) holds the next ten activities, and
-- recommendations.score_parts holds the check's answer.
--
-- The file has no BEGIN or COMMIT, because D1 refuses them.

CREATE TABLE connector_usage (
  day TEXT NOT NULL CHECK (day IS date(day)),
  counter TEXT NOT NULL CHECK (counter IN ('neurons')),
  used REAL NOT NULL DEFAULT 0 CHECK (used >= 0),
  PRIMARY KEY (day, counter)
) STRICT;
