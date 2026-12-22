-- Whim's schema change for the session cards (see planning/card-photos-plan.md, sections 3 to 5, and "The card for a
-- database pick" in worker/README.md).
--
-- cards: one row per card file. scripts/build-cards.mjs draws a 1080 by 1080 JPEG for each session still to come,
-- one for each weekday with opening hours, and one keyed 'any' for an activity with neither. The files are the
-- Worker's static assets under /cards/a/, and .load/cards.sql loads these rows. After a pick, the Worker reads the
-- row for the picked activity and session key, fetches the file and sends it. With no row, the pick keeps the
-- placeholder card.
--   session_key  a session's starts_at (UTC text), a day-only session's start_on, a weekday, or 'any'
--   path         the file's address on the Worker, /cards/a/<public id>-<session key>-<hash>.jpg
--   hash         the first 8 hex digits of the SHA-256 of what the card shows, also in the path
--   bytes        the file's size
--   facts        the words the card shows: {"hook", "where", "when", "cost", "time"}, the same JSON the answer's
--                structured content takes them from
-- Why a key and not a sessions.id: the build runs before the load, so it cannot know the database's ids, and a weekday
-- card belongs to no session.
-- Why a table that can be emptied: a card is a drawing of other rows. The build writes every row again and deletes
-- the rows it no longer draws.

CREATE TABLE cards (
  activity_id INTEGER NOT NULL REFERENCES activities (id),
  session_key TEXT NOT NULL CHECK (
    session_key IS strftime('%Y-%m-%dT%H:%M:%SZ', session_key)
    OR session_key IS date(session_key)
    OR session_key IN ('mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun', 'any')),
  path TEXT NOT NULL UNIQUE CHECK (path GLOB '/cards/a/*.jpg' AND path NOT GLOB '*[^a-z0-9_./-]*'),
  hash TEXT NOT NULL CHECK (length(hash) = 8 AND hash NOT GLOB '*[^0-9a-f]*'),
  bytes INTEGER NOT NULL CHECK (bytes > 0 AND bytes <= 26214400),
  facts TEXT NOT NULL CHECK (json_valid(facts)),
  PRIMARY KEY (activity_id, session_key)
) STRICT;
