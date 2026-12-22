-- Three connector changes: the "Daily check: not set up" line, the agent that made each request, and the daily cap on
-- tool calls per person. Pause and resume use the columns people.paused and people.pause_ends_on from 0001.
--
-- people gains three columns:
--   daily_check_shown_at  when a result last carried the line "Daily check: not set up". The line comes back at most
--                         once in 7 days, except on a first pick (worker/src/mcp.js, dailyCheckLine).
--   calls_day             the UTC day that calls_count counts.
--   calls_count           the tool calls the person made on calls_day. One upsert per call counts and decides
--                         (records.js countCall). It stops at the cap plus one, so the first refusal of the day is
--                         the only refused call that writes.
--
-- requests gains one column:
--   agent                 the name of the OAuth client that made the request (oauth.js agentName): lower-case
--                         letters, digits, spaces, dots and hyphens, at most 40 characters. Null when the grant
--                         predates this column and the client id names no host.
--
-- people.last_daily_check_at (0001) now holds the time of the person's last daily call, placed or not. countCall
-- writes it in the same upsert that counts the call, so it costs no extra row written.
--
-- Columns only, no index. The file has no BEGIN or COMMIT, because D1 refuses them.

ALTER TABLE people ADD COLUMN daily_check_shown_at TEXT CHECK (daily_check_shown_at IS strftime('%Y-%m-%dT%H:%M:%SZ', daily_check_shown_at));

ALTER TABLE people ADD COLUMN calls_day TEXT CHECK (calls_day IS date(calls_day));

ALTER TABLE people ADD COLUMN calls_count INTEGER NOT NULL DEFAULT 0 CHECK (calls_count >= 0);

ALTER TABLE requests ADD COLUMN agent TEXT CHECK (length(agent) BETWEEN 1 AND 40 AND agent NOT GLOB '*[^a-z0-9 .-]*');
