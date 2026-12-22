-- Whim's schema change for the questions after connect (see "Questions after connect" under "Onboarding" in
-- planning/03-architecture.md). Numbered 0004 because another branch adds a 0003.
--
-- 1. questions_asked: one row per question Whim hands to Muse with a pick. A pick carries at most one
--    question, so recommendation_id is unique. fact names the question: age, gender, access_needs and drinks
--    are lasting facts and Whim asks each once; company belongs to one pick. needs holds what
--    the pick relied on (for example {"min_age": 21}), so Whim can test the answer against it later.
--    outcome is NULL until the answer arrives: ruled_out (the answer rules the pick out), stands, or skipped
--    (the person did not want to say).
--    Why a table and not a history row or a fact row: history allows a fixed list of kinds and is never
--    changed, and a question needs its answer written on it later. A fact row would make "asked and skipped"
--    look like a fact, and company is not a lasting fact at all.
-- 2. person_facts: name also allows 'drinks' (true or false). A no from the person also writes a stated_no row
--    for alcohol. A value Muse sends stops the question and never reaches a filter.
--
-- SQLite cannot change a CHECK in place, so person_facts is built again as 0002 did for its tables: create the
-- new table, copy every row with its id, drop the old table, and rename the new one. No other table points at
-- person_facts. Its only index is the one its UNIQUE constraint creates, and the new table recreates it.
-- The file has no BEGIN or COMMIT, because D1 refuses them.

CREATE TABLE questions_asked (
  id INTEGER PRIMARY KEY,
  person_id TEXT NOT NULL REFERENCES people (id) ON DELETE CASCADE,
  fact TEXT NOT NULL CHECK (fact IN ('age', 'gender', 'access_needs', 'drinks', 'company')),
  recommendation_id TEXT NOT NULL UNIQUE,
  needs TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(needs)),
  asked_at TEXT NOT NULL CHECK (asked_at IS strftime('%Y-%m-%dT%H:%M:%SZ', asked_at)),
  outcome TEXT CHECK (outcome IN ('ruled_out', 'stands', 'skipped')),
  answered_at TEXT CHECK (answered_at IS strftime('%Y-%m-%dT%H:%M:%SZ', answered_at)),
  CHECK ((outcome IS NULL) = (answered_at IS NULL)),
  FOREIGN KEY (recommendation_id, person_id)
    REFERENCES recommendations (id, person_id) ON DELETE CASCADE
) STRICT;

CREATE INDEX questions_asked_person ON questions_asked (person_id, fact);

CREATE TABLE person_facts_new (
  id INTEGER PRIMARY KEY,
  person_id TEXT NOT NULL REFERENCES people (id) ON DELETE CASCADE,
  name TEXT NOT NULL CHECK (name IN (
    'home_area', 'birth_year', 'gender', 'transport', 'access_needs', 'things_to_avoid', 'drinks',
    'go_big_often', 'normal_spend', 'normal_reach', 'usual_company')),
  value TEXT NOT NULL CHECK (json_valid(value)),
  source TEXT NOT NULL CHECK (source IN ('person', 'muse')),
  stated_at TEXT NOT NULL CHECK (stated_at IS strftime('%Y-%m-%dT%H:%M:%SZ', stated_at)),
  quote TEXT,
  UNIQUE (person_id, name, source)
) STRICT;

INSERT INTO person_facts_new (id, person_id, name, value, source, stated_at, quote)
SELECT id, person_id, name, value, source, stated_at, quote
FROM person_facts;

DROP TABLE person_facts;
ALTER TABLE person_facts_new RENAME TO person_facts;
