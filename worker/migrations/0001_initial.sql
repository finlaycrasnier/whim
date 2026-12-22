-- Whim's first schema. The design is "Storage" in planning/03-architecture.md.
--
-- Conventions:
-- - Every table is STRICT, so a value of the wrong type is refused.
-- - An exact moment is UTC text in the form 2026-12-10T18:30:00Z (columns ending in _at).
-- - A local date is text in the form 2026-12-10 (columns ending in _on, and local_day).
-- - A clock time is text in the form 18:30.
-- - Money is a whole number of the smallest unit (cents, pence) with a currency code.
-- - Yes or no is 0 or 1. NULL means unknown.
-- - A structured value is JSON text, checked with json_valid.
-- - A vector is a BLOB of 32-bit numbers.
-- - The checks use IS, so a value the date functions cannot read is refused and NULL passes.
--
-- D1 enforces foreign keys on every connection, as PRAGMA foreign_keys = ON does,
-- and does not let a query turn them off. This file needs no PRAGMA.


-- ===== What Whim can recommend =====

-- One row per activity: one typed column per fact, with the card wording beside it.
CREATE TABLE activities (
  id INTEGER PRIMARY KEY,
  public_id TEXT NOT NULL UNIQUE CHECK (length(public_id) > 0),
  city TEXT NOT NULL CHECK (length(city) > 0 AND city NOT GLOB '*[^a-z_]*'),
  title TEXT,
  description TEXT,
  photo TEXT,
  link TEXT,
  place_name TEXT,
  address TEXT,
  latitude REAL CHECK (latitude BETWEEN -90 AND 90),
  longitude REAL CHECK (longitude BETWEEN -180 AND 180),
  venue_id TEXT,
  organiser_id TEXT,
  act_id TEXT,
  kind TEXT CHECK (kind IN (
    'exercise_and_sport', 'outdoors', 'arts_and_culture', 'live_shows', 'food_and_drink',
    'social_and_games', 'learning_and_making', 'wellbeing', 'volunteering', 'film')),
  genre TEXT,
  setting TEXT CHECK (setting IN ('indoors', 'outdoors', 'both')),
  after_dark TEXT CHECK (after_dark IN ('daylight_only', 'any_time', 'better_after_dark')),
  status TEXT CHECK (status IN ('live', 'sold_out', 'cancelled', 'postponed', 'rescheduled', 'ended')),
  time_text TEXT,
  fixed_start INTEGER CHECK (fixed_start IN (0, 1)),
  repeats TEXT,
  ends_on TEXT CHECK (ends_on IS date(ends_on)),
  hours_kind TEXT CHECK (hours_kind IN ('listed', 'always_open', 'unknown')),
  duration_min_minutes INTEGER CHECK (duration_min_minutes >= 0),
  duration_max_minutes INTEGER CHECK (duration_max_minutes >= duration_min_minutes),
  currency TEXT NOT NULL CHECK (length(currency) = 3 AND currency NOT GLOB '*[^A-Z]*'),
  price_amount INTEGER CHECK (price_amount >= 0),
  price_text TEXT,
  booking_required INTEGER CHECK (booking_required IN (0, 1)),
  booking_lead_hours REAL CHECK (booking_lead_hours >= 0),
  booking_text TEXT,
  min_age INTEGER CHECK (min_age >= 0),
  id_required INTEGER CHECK (id_required IN (0, 1)),
  restrictions_text TEXT,
  company TEXT CHECK (company IN ('alone_ok', 'better_with_company', 'needs_company')),
  kit_or_skill TEXT,
  alcohol_centred INTEGER CHECK (alcohol_centred IN (0, 1)),
  step_free INTEGER CHECK (step_free IN (0, 1)),
  access_text TEXT,
  normal_reach_minutes INTEGER CHECK (normal_reach_minutes >= 0),
  normal_price_amount INTEGER CHECK (normal_price_amount >= 0),
  last_checked_on TEXT CHECK (last_checked_on IS date(last_checked_on)),
  sentiment_mark INTEGER CHECK (sentiment_mark BETWEEN 1 AND 5),
  sentiment_reason TEXT,
  sentiment_on TEXT CHECK (sentiment_on IS date(sentiment_on)),
  sentiment_pages TEXT CHECK (json_valid(sentiment_pages)),
  evidence TEXT CHECK (json_valid(evidence)),
  source_text TEXT,
  source_text_info TEXT CHECK (json_valid(source_text_info)),
  merged_into_id INTEGER REFERENCES activities (id) CHECK (merged_into_id <> id),
  CHECK ((latitude IS NULL) = (longitude IS NULL))
) STRICT;

-- An activity is never deleted. A late merge sets merged_into_id instead.
CREATE TRIGGER activities_never_deleted BEFORE DELETE ON activities
BEGIN
  SELECT RAISE(ABORT, 'activities are never deleted');
END;

-- One row per dated occurrence of an activity.
-- starts_at holds the start. start_on holds the day alone when the page gives no time.
-- for_group is '' when the page names no group.
CREATE TABLE sessions (
  id INTEGER PRIMARY KEY,
  activity_id INTEGER NOT NULL REFERENCES activities (id),
  starts_at TEXT CHECK (starts_at IS strftime('%Y-%m-%dT%H:%M:%SZ', starts_at)),
  start_on TEXT CHECK (start_on IS date(start_on)),
  ends_at TEXT CHECK (ends_at IS strftime('%Y-%m-%dT%H:%M:%SZ', ends_at)),
  for_group TEXT NOT NULL DEFAULT '',
  status TEXT CHECK (status IN ('live', 'sold_out', 'cancelled', 'postponed', 'rescheduled')),
  is_past INTEGER NOT NULL DEFAULT 0 CHECK (is_past IN (0, 1)),
  UNIQUE (id, activity_id),
  CHECK ((starts_at IS NULL) <> (start_on IS NULL)),
  CHECK (ends_at IS NULL OR (starts_at IS NOT NULL AND ends_at >= starts_at))
) STRICT;

CREATE INDEX sessions_activity ON sessions (activity_id);
CREATE UNIQUE INDEX sessions_key_timed ON sessions (activity_id, starts_at, for_group)
  WHERE starts_at IS NOT NULL;
CREATE UNIQUE INDEX sessions_key_day_only ON sessions (activity_id, start_on, for_group)
  WHERE starts_at IS NULL;

-- A session is never deleted. A passed session is marked past.
CREATE TRIGGER sessions_never_deleted BEFORE DELETE ON sessions
BEGIN
  SELECT RAISE(ABORT, 'sessions are never deleted');
END;

-- One row per weekday span. A closing time earlier than the opening time means the next day.
-- opens and closes are both NULL when the page gives the day and no times.
CREATE TABLE opening_hours (
  id INTEGER PRIMARY KEY,
  activity_id INTEGER NOT NULL REFERENCES activities (id),
  weekday TEXT NOT NULL CHECK (weekday IN ('mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun')),
  opens TEXT CHECK (opens IS strftime('%H:%M', opens)),
  closes TEXT CHECK (closes IS strftime('%H:%M', closes)),
  time_zone TEXT NOT NULL CHECK (length(time_zone) > 0),
  for_group TEXT NOT NULL DEFAULT '',
  CHECK ((opens IS NULL) = (closes IS NULL))
) STRICT;

CREATE INDEX opening_hours_activity ON opening_hours (activity_id);
CREATE UNIQUE INDEX opening_hours_key_timed ON opening_hours (activity_id, weekday, opens, for_group)
  WHERE opens IS NOT NULL;
CREATE UNIQUE INDEX opening_hours_key_untimed ON opening_hours (activity_id, weekday, for_group)
  WHERE opens IS NULL;

-- Local dates on which an activity with opening hours is closed.
CREATE TABLE closed_dates (
  activity_id INTEGER NOT NULL REFERENCES activities (id),
  closed_on TEXT NOT NULL CHECK (closed_on IS date(closed_on)),
  PRIMARY KEY (activity_id, closed_on)
) STRICT;

-- One row per activity per embedding version: the text, its vector and where the text came from.
CREATE TABLE activity_vectors (
  activity_id INTEGER NOT NULL REFERENCES activities (id),
  embedding_version TEXT NOT NULL CHECK (length(embedding_version) > 0),
  activity_text TEXT NOT NULL,
  vector BLOB NOT NULL CHECK (length(vector) > 0 AND length(vector) % 4 = 0),
  source_text_fingerprint TEXT,
  read_by TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
    CHECK (created_at IS strftime('%Y-%m-%dT%H:%M:%SZ', created_at)),
  PRIMARY KEY (activity_id, embedding_version)
) STRICT;


-- ===== Each person =====

-- One row per person, keyed by the live Whim id. No name and no email.
CREATE TABLE people (
  id TEXT PRIMARY KEY CHECK (length(id) = 34 AND substr(id, 1, 2) = 'u_' AND substr(id, 3) NOT GLOB '*[^0-9a-f]*'),
  joined_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
    CHECK (joined_at IS strftime('%Y-%m-%dT%H:%M:%SZ', joined_at)),
  city TEXT CHECK (length(city) > 0 AND city NOT GLOB '*[^a-z_]*'),
  input_counter INTEGER NOT NULL DEFAULT 0 CHECK (input_counter >= 0),
  paused INTEGER NOT NULL DEFAULT 0 CHECK (paused IN (0, 1)),
  pause_ends_on TEXT CHECK (pause_ends_on IS date(pause_ends_on)),
  last_daily_check_at TEXT CHECK (last_daily_check_at IS strftime('%Y-%m-%dT%H:%M:%SZ', last_daily_check_at)),
  picture_sent_count INTEGER NOT NULL DEFAULT 0 CHECK (picture_sent_count BETWEEN 0 AND 2),
  picture_answered INTEGER NOT NULL DEFAULT 0 CHECK (picture_answered IN (0, 1)),
  rounds_done TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(rounds_done) AND json_type(rounds_done) = 'array'),
  CHECK (pause_ends_on IS NULL OR paused = 1)
) STRICT;

-- One row per fact and source. A newer statement from the same source replaces the older one.
CREATE TABLE person_facts (
  id INTEGER PRIMARY KEY,
  person_id TEXT NOT NULL REFERENCES people (id) ON DELETE CASCADE,
  name TEXT NOT NULL CHECK (name IN (
    'home_area', 'birth_year', 'gender', 'transport', 'access_needs', 'things_to_avoid',
    'go_big_often', 'normal_spend', 'normal_reach', 'usual_company')),
  value TEXT NOT NULL CHECK (json_valid(value)),
  source TEXT NOT NULL CHECK (source IN ('person', 'muse')),
  stated_at TEXT NOT NULL CHECK (stated_at IS strftime('%Y-%m-%dT%H:%M:%SZ', stated_at)),
  quote TEXT,
  UNIQUE (person_id, name, source)
) STRICT;

-- One row per thing the person said never to send.
CREATE TABLE stated_no (
  id INTEGER PRIMARY KEY,
  person_id TEXT NOT NULL REFERENCES people (id) ON DELETE CASCADE,
  target_type TEXT NOT NULL CHECK (target_type IN ('kind', 'genre', 'venue', 'activity')),
  target_id TEXT NOT NULL CHECK (length(target_id) > 0),
  quote TEXT NOT NULL,
  stated_at TEXT NOT NULL CHECK (stated_at IS strftime('%Y-%m-%dT%H:%M:%SZ', stated_at)),
  UNIQUE (person_id, target_type, target_id)
) STRICT;

-- The activities shown in each interview picture, and whether the person picked each one.
CREATE TABLE interview_choices (
  id INTEGER PRIMARY KEY,
  person_id TEXT NOT NULL REFERENCES people (id) ON DELETE CASCADE,
  picture INTEGER NOT NULL CHECK (picture IN (1, 2)),
  position INTEGER NOT NULL CHECK (position >= 1),
  activity_id INTEGER NOT NULL REFERENCES activities (id),
  picked INTEGER CHECK (picked IN (0, 1)),
  shown_at TEXT NOT NULL CHECK (shown_at IS strftime('%Y-%m-%dT%H:%M:%SZ', shown_at)),
  answered_at TEXT CHECK (answered_at IS strftime('%Y-%m-%dT%H:%M:%SZ', answered_at)),
  UNIQUE (person_id, picture, position),
  UNIQUE (person_id, picture, activity_id)
) STRICT;

-- One sentence of the person's text profile per row, with its source.
CREATE TABLE profile_sentences (
  id INTEGER PRIMARY KEY,
  person_id TEXT NOT NULL REFERENCES people (id) ON DELETE CASCADE,
  sentence TEXT NOT NULL CHECK (length(sentence) > 0),
  source TEXT NOT NULL CHECK (source IN ('person', 'muse', 'profile')),
  created_at TEXT NOT NULL CHECK (created_at IS strftime('%Y-%m-%dT%H:%M:%SZ', created_at))
) STRICT;

CREATE INDEX profile_sentences_person ON profile_sentences (person_id);

-- The person vector and habits, built from the rows above, with what they were built from.
CREATE TABLE taste_numbers (
  person_id TEXT PRIMARY KEY REFERENCES people (id) ON DELETE CASCADE,
  person_vector BLOB CHECK (length(person_vector) > 0 AND length(person_vector) % 4 = 0),
  embedding_version TEXT,
  usual_reach_minutes INTEGER CHECK (usual_reach_minutes >= 0),
  usual_spend_amount INTEGER CHECK (usual_spend_amount >= 0),
  currency TEXT CHECK (length(currency) = 3 AND currency NOT GLOB '*[^A-Z]*'),
  built_at_counter INTEGER NOT NULL CHECK (built_at_counter >= 0),
  score_values_version TEXT,
  built_at TEXT NOT NULL CHECK (built_at IS strftime('%Y-%m-%dT%H:%M:%SZ', built_at)),
  CHECK ((person_vector IS NULL) = (embedding_version IS NULL)),
  CHECK (usual_spend_amount IS NULL OR currency IS NOT NULL)
) STRICT;


-- ===== What happened =====

-- One row per call for a recommendation, including a call that ends with nothing.
CREATE TABLE requests (
  id INTEGER PRIMARY KEY,
  person_id TEXT NOT NULL REFERENCES people (id) ON DELETE CASCADE,
  reason TEXT NOT NULL CHECK (reason IN ('asked', 'daily', 'first_pick')),
  received_at TEXT NOT NULL CHECK (received_at IS strftime('%Y-%m-%dT%H:%M:%SZ', received_at)),
  inputs TEXT NOT NULL CHECK (json_valid(inputs)),
  local_day TEXT NOT NULL CHECK (local_day IS date(local_day)),
  time_zone TEXT NOT NULL CHECK (length(time_zone) > 0),
  filter_counts TEXT CHECK (json_valid(filter_counts)),
  draw TEXT CHECK (draw IN ('chill', 'go_big')),
  score_values_version TEXT,
  result TEXT NOT NULL CHECK (result IN ('pick', 'repeat', 'nothing', 'failed')),
  result_reason TEXT,
  UNIQUE (id, person_id, reason, local_day)
) STRICT;

CREATE INDEX requests_person ON requests (person_id, local_day);

-- One row per pick. Its id is random. The state changes only as "States of a recommendation" allows.
CREATE TABLE recommendations (
  id TEXT PRIMARY KEY DEFAULT ('r_' || lower(hex(randomblob(16))))
    CHECK (length(id) = 34 AND substr(id, 1, 2) = 'r_' AND substr(id, 3) NOT GLOB '*[^0-9a-f]*'),
  request_id INTEGER NOT NULL UNIQUE,
  person_id TEXT NOT NULL REFERENCES people (id) ON DELETE CASCADE,
  reason TEXT NOT NULL CHECK (reason IN ('asked', 'daily', 'first_pick')),
  local_day TEXT NOT NULL CHECK (local_day IS date(local_day)),
  activity_id INTEGER NOT NULL REFERENCES activities (id),
  session_id INTEGER,
  slot_starts_at TEXT CHECK (slot_starts_at IS strftime('%Y-%m-%dT%H:%M:%SZ', slot_starts_at)),
  slot_ends_at TEXT CHECK (slot_ends_at IS strftime('%Y-%m-%dT%H:%M:%SZ', slot_ends_at)),
  booking_closes_at TEXT CHECK (booking_closes_at IS strftime('%Y-%m-%dT%H:%M:%SZ', booking_closes_at)),
  score REAL,
  bar REAL,
  price_amount INTEGER CHECK (price_amount >= 0),
  currency TEXT CHECK (length(currency) = 3 AND currency NOT GLOB '*[^A-Z]*'),
  travel_minutes INTEGER CHECK (travel_minutes >= 0),
  is_big INTEGER CHECK (is_big IN (0, 1)),
  send_by_at TEXT CHECK (send_by_at IS strftime('%Y-%m-%dT%H:%M:%SZ', send_by_at)),
  state TEXT NOT NULL DEFAULT 'waiting'
    CHECK (state IN ('waiting', 'served', 'dropped', 'expired', 'withdrawn')),
  created_at TEXT NOT NULL CHECK (created_at IS strftime('%Y-%m-%dT%H:%M:%SZ', created_at)),
  served_at TEXT CHECK (served_at IS strftime('%Y-%m-%dT%H:%M:%SZ', served_at)),
  dropped_at TEXT CHECK (dropped_at IS strftime('%Y-%m-%dT%H:%M:%SZ', dropped_at)),
  expired_at TEXT CHECK (expired_at IS strftime('%Y-%m-%dT%H:%M:%SZ', expired_at)),
  withdrawn_at TEXT CHECK (withdrawn_at IS strftime('%Y-%m-%dT%H:%M:%SZ', withdrawn_at)),
  facts_shown TEXT CHECK (json_valid(facts_shown)),
  score_parts TEXT CHECK (json_valid(score_parts)),
  next_ten TEXT CHECK (json_valid(next_ten)),
  reason_line TEXT CHECK (length(reason_line) <= 60),
  muse_message TEXT,
  UNIQUE (id, person_id),
  FOREIGN KEY (request_id, person_id, reason, local_day)
    REFERENCES requests (id, person_id, reason, local_day) ON DELETE CASCADE,
  FOREIGN KEY (session_id, activity_id) REFERENCES sessions (id, activity_id),
  CHECK (price_amount IS NULL OR currency IS NOT NULL)
) STRICT;

CREATE INDEX recommendations_person ON recommendations (person_id, local_day);
CREATE INDEX recommendations_activity ON recommendations (activity_id);
CREATE INDEX recommendations_session ON recommendations (session_id);

-- One unasked recommendation per person per local day while it is waiting, served or expired.
-- Dropped and withdrawn free the day for a fresh pick.
CREATE UNIQUE INDEX recommendations_one_unasked_a_day ON recommendations (person_id, local_day)
  WHERE reason = 'daily' AND state IN ('waiting', 'served', 'expired');

-- Allowed changes: waiting to served, dropped, expired or withdrawn, and expired to served.
-- Writing the same state again changes nothing and is allowed.
CREATE TRIGGER recommendations_state_change BEFORE UPDATE OF state ON recommendations
WHEN NOT (
  NEW.state = OLD.state
  OR (OLD.state = 'waiting' AND NEW.state IN ('served', 'dropped', 'expired', 'withdrawn'))
  OR (OLD.state = 'expired' AND NEW.state = 'served')
)
BEGIN
  SELECT RAISE(ABORT, 'recommendation state change not allowed');
END;

-- One row per reply. A repeat of the same answer to the same recommendation is stored once.
CREATE TABLE replies (
  id INTEGER PRIMARY KEY,
  recommendation_id TEXT NOT NULL,
  person_id TEXT NOT NULL REFERENCES people (id) ON DELETE CASCADE,
  answer TEXT NOT NULL CHECK (answer IN ('yes', 'not_now', 'something_else')),
  words TEXT,
  interest_kind TEXT,
  replied_at TEXT NOT NULL CHECK (replied_at IS strftime('%Y-%m-%dT%H:%M:%SZ', replied_at)),
  UNIQUE (recommendation_id, answer),
  FOREIGN KEY (recommendation_id, person_id)
    REFERENCES recommendations (id, person_id) ON DELETE CASCADE
) STRICT;

CREATE INDEX replies_person ON replies (person_id);

CREATE TRIGGER replies_never_changed BEFORE UPDATE ON replies
BEGIN
  SELECT RAISE(ABORT, 'replies are never changed');
END;

-- One row per report of how a recommendation went. The newest row counts.
CREATE TABLE outcomes (
  id INTEGER PRIMARY KEY,
  recommendation_id TEXT NOT NULL,
  person_id TEXT NOT NULL REFERENCES people (id) ON DELETE CASCADE,
  outcome TEXT NOT NULL CHECK (outcome IN ('went', 'did_not_go', 'unknown')),
  source TEXT NOT NULL CHECK (source IN ('person', 'muse')),
  would_go_again INTEGER CHECK (would_go_again IN (0, 1)),
  reason TEXT,
  rating INTEGER CHECK (rating BETWEEN 1 AND 5),
  liked TEXT,
  disliked TEXT,
  comment TEXT,
  reported_at TEXT NOT NULL CHECK (reported_at IS strftime('%Y-%m-%dT%H:%M:%SZ', reported_at)),
  FOREIGN KEY (recommendation_id, person_id)
    REFERENCES recommendations (id, person_id) ON DELETE CASCADE
) STRICT;

CREATE INDEX outcomes_person ON outcomes (person_id);
CREATE INDEX outcomes_recommendation ON outcomes (recommendation_id, reported_at);

CREATE TRIGGER outcomes_never_changed BEFORE UPDATE ON outcomes
BEGIN
  SELECT RAISE(ABORT, 'outcomes are never changed');
END;

-- A log of the events with no other home.
CREATE TABLE history (
  id INTEGER PRIMARY KEY,
  person_id TEXT NOT NULL REFERENCES people (id) ON DELETE CASCADE,
  at TEXT NOT NULL CHECK (at IS strftime('%Y-%m-%dT%H:%M:%SZ', at)),
  kind TEXT NOT NULL CHECK (kind IN (
    'connection', 'details_request', 'check_in_no_answer', 'picture_handed_out', 'pause', 'resume')),
  details TEXT CHECK (json_valid(details))
) STRICT;

CREATE INDEX history_person ON history (person_id, at);

CREATE TRIGGER history_never_changed BEFORE UPDATE ON history
BEGIN
  SELECT RAISE(ABORT, 'history rows are never changed');
END;

-- The stored answer of the check for one person and one activity, with a fingerprint of what it read.
CREATE TABLE check_answers (
  person_id TEXT NOT NULL REFERENCES people (id) ON DELETE CASCADE,
  activity_id INTEGER NOT NULL REFERENCES activities (id),
  fingerprint TEXT NOT NULL CHECK (length(fingerprint) > 0),
  answer TEXT NOT NULL CHECK (answer IN ('fits', 'unsure', 'conflicts')),
  reason TEXT,
  checked_at TEXT NOT NULL CHECK (checked_at IS strftime('%Y-%m-%dT%H:%M:%SZ', checked_at)),
  PRIMARY KEY (person_id, activity_id)
) STRICT;

-- Single values with one reader each. The table holds exactly one row.
CREATE TABLE settings (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  active_embedding_version TEXT,
  score_values_version TEXT,
  last_restore_at TEXT CHECK (last_restore_at IS strftime('%Y-%m-%dT%H:%M:%SZ', last_restore_at))
) STRICT;

INSERT INTO settings (id) VALUES (1);
