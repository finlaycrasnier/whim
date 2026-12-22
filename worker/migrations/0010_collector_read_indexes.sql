-- Indexes that let the collector's lookups read only the rows they need. The collector stopped at its own daily cap of
-- 1,000,000 rows read on 17 and 18 December 2026. Three queries of src/facts.js made 90% of the reads, because each one
-- scanned a whole table (about 5,700 activities, 13,600 sessions) for every new record:
--
-- sessions (starts_at): findMerge looks for a stored session that starts within 15 minutes of a new record's start.
-- sessions (start_on): the same lookup for a record that gives a day and no time.
--   Each is partial, so a session writes an entry to one of them only (a timed session has no start_on, and a
--   day-only session has no starts_at). A session insert costs one more row written, as D1 counts index entries.
--   A query that compares the column (BETWEEN, =) holds "IS NOT NULL" by itself, so SQLite may use the partial index.
--
-- activities (lower(place_name), city): venueFromRegister (the map point of a venue) and the venue median of the
--   sentiment mark both match a venue by lower-case place name and city. An activity insert costs one more row
--   written. An update of any other column writes no index entry. The city comes second on purpose: the pick
--   query reads the activities of one city (city = ?), and an index that starts with city made SQLite walk that
--   index and the table, in place of the table alone, which doubled the rows a pick reads.
--
-- activities (act_id, sentiment_on) and activities (organiser_id, sentiment_on), each partial on the id and
--   sentiment_mark being set: the sentiment lookups of sentimentFor take the latest mark of an act or an organiser
--   (WHERE act_id = ? AND sentiment_mark IS NOT NULL ORDER BY sentiment_on DESC LIMIT 1). Each scanned all of
--   activities and sorted the matches, once per record that goes live. With the index the lookup reads one index
--   entry and one row. A new activity with the id and a mark writes one more row for each index.
--
-- Five new indexes only. No row changes. The file has no BEGIN or COMMIT, because D1 refuses them.

CREATE INDEX sessions_starts_at ON sessions (starts_at) WHERE starts_at IS NOT NULL;

CREATE INDEX sessions_start_on ON sessions (start_on) WHERE start_on IS NOT NULL;

CREATE INDEX activities_place_city ON activities (lower(place_name), city);

CREATE INDEX activities_act_sentiment ON activities (act_id, sentiment_on) WHERE act_id IS NOT NULL AND sentiment_mark IS NOT NULL;

CREATE INDEX activities_organiser_sentiment ON activities (organiser_id, sentiment_on) WHERE organiser_id IS NOT NULL AND sentiment_mark IS NOT NULL;
