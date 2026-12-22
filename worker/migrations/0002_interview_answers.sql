-- Whim's second schema change: the interview answers (see "Onboarding" in planning/03-architecture.md).
--
-- 1. interview_choices: the column picked (0 or 1) becomes answer ('would_do' or 'would_not_do').
--    NULL means the person did not name the activity (neutral), or has not answered the picture yet.
--    answered_at tells the two apart. A row with picked = 1 is copied as 'would_do', and picked = 0 or NULL
--    as NULL.
-- 2. stated_no: target_type also allows 'alcohol'. Its target_id is always the text 'alcohol_centred',
--    and the filter then removes every activity with alcohol_centred = 1. For target_type 'activity' the
--    target_id is the activity's public_id.
--
-- SQLite cannot change a column or a CHECK in place, so each table is built again: create the new table,
-- copy every row with its id, drop the old table, and give the new one the old name. No other table points
-- at either table, so the drop deletes nothing elsewhere and the rename changes no other table. Their only
-- indexes are the ones their UNIQUE constraints create, and the new tables recreate them.
-- Each old table is dropped only after the statement that copies its rows. The file has no BEGIN or COMMIT,
-- because D1 refuses them.

CREATE TABLE interview_choices_new (
  id INTEGER PRIMARY KEY,
  person_id TEXT NOT NULL REFERENCES people (id) ON DELETE CASCADE,
  picture INTEGER NOT NULL CHECK (picture IN (1, 2)),
  position INTEGER NOT NULL CHECK (position >= 1),
  activity_id INTEGER NOT NULL REFERENCES activities (id),
  answer TEXT CHECK (answer IN ('would_do', 'would_not_do')),
  shown_at TEXT NOT NULL CHECK (shown_at IS strftime('%Y-%m-%dT%H:%M:%SZ', shown_at)),
  answered_at TEXT CHECK (answered_at IS strftime('%Y-%m-%dT%H:%M:%SZ', answered_at)),
  UNIQUE (person_id, picture, position),
  UNIQUE (person_id, picture, activity_id)
) STRICT;

INSERT INTO interview_choices_new (id, person_id, picture, position, activity_id, answer, shown_at, answered_at)
SELECT id, person_id, picture, position, activity_id, CASE WHEN picked = 1 THEN 'would_do' END, shown_at, answered_at
FROM interview_choices;

DROP TABLE interview_choices;
ALTER TABLE interview_choices_new RENAME TO interview_choices;

CREATE TABLE stated_no_new (
  id INTEGER PRIMARY KEY,
  person_id TEXT NOT NULL REFERENCES people (id) ON DELETE CASCADE,
  target_type TEXT NOT NULL CHECK (target_type IN ('kind', 'genre', 'venue', 'activity', 'alcohol')),
  target_id TEXT NOT NULL CHECK (length(target_id) > 0),
  quote TEXT NOT NULL,
  stated_at TEXT NOT NULL CHECK (stated_at IS strftime('%Y-%m-%dT%H:%M:%SZ', stated_at)),
  UNIQUE (person_id, target_type, target_id),
  CHECK (target_type <> 'alcohol' OR target_id = 'alcohol_centred')
) STRICT;

INSERT INTO stated_no_new (id, person_id, target_type, target_id, quote, stated_at)
SELECT id, person_id, target_type, target_id, quote, stated_at
FROM stated_no;

DROP TABLE stated_no;
ALTER TABLE stated_no_new RENAME TO stated_no;
