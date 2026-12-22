-- The automatic collector's tables (planning/collector-plan.md, sections 3 to 6, and "Collecting" in
-- planning/03-architecture.md). The collector Worker (collector/) writes them. The connector reads only
-- collector_cards, for the card of a pick, and activities.held_on, through matching.
--
-- Conventions as in 0001: STRICT tables, UTC text for moments (_at), local dates (_on), JSON checked with json_valid.
-- Moments the fetch routine compares often (a site's next request) are whole milliseconds since 1970, because they
-- are compared with Date.now() in one keyed write.
--
-- Every write the collector makes is keyed, so a queue message that arrives twice changes nothing.

-- The state of each source in the register (collector/src/sources.js holds how to read it).
-- status: found (not read yet), collected (the last run passed), held (the last run failed its check, the last good
-- data stays), blocked (the site refuses readers; left alone until an admin changes it).
CREATE TABLE collector_sources (
  id TEXT PRIMARY KEY CHECK (length(id) > 0),
  status TEXT NOT NULL DEFAULT 'found' CHECK (status IN ('found', 'collected', 'held', 'blocked')),
  reason TEXT,
  last_run_id INTEGER,
  last_started_at TEXT CHECK (last_started_at IS strftime('%Y-%m-%dT%H:%M:%SZ', last_started_at)),
  last_good_at TEXT CHECK (last_good_at IS strftime('%Y-%m-%dT%H:%M:%SZ', last_good_at)),
  last_good_items INTEGER CHECK (last_good_items >= 0),
  last_good_share REAL CHECK (last_good_share BETWEEN 0 AND 1)
) STRICT;

-- One row per site (its last two host labels): the shared pause, waits and blocks of the fetch routine.
CREATE TABLE collector_sites (
  site TEXT PRIMARY KEY CHECK (length(site) > 0),
  next_at INTEGER NOT NULL DEFAULT 0,
  rest_until INTEGER NOT NULL DEFAULT 0,
  slow_count INTEGER NOT NULL DEFAULT 0 CHECK (slow_count >= 0),
  blocked_reason TEXT,
  blocked_at INTEGER
) STRICT;

-- robots.txt per origin, read again after a day. status: rules (body holds the file) or none (no file, nothing
-- forbidden).
CREATE TABLE collector_robots (
  origin TEXT PRIMARY KEY CHECK (length(origin) > 0),
  status TEXT NOT NULL CHECK (status IN ('rules', 'none')),
  body TEXT NOT NULL DEFAULT '',
  fetched_at INTEGER NOT NULL
) STRICT;

-- One row per source per run. The run check compares a run with the source's last good one.
CREATE TABLE collector_runs (
  id INTEGER PRIMARY KEY,
  source_id TEXT NOT NULL REFERENCES collector_sources (id),
  started_at TEXT NOT NULL CHECK (started_at IS strftime('%Y-%m-%dT%H:%M:%SZ', started_at)),
  ended_at TEXT CHECK (ended_at IS strftime('%Y-%m-%dT%H:%M:%SZ', ended_at)),
  result TEXT NOT NULL DEFAULT 'running' CHECK (result IN ('running', 'passed', 'failed')),
  item_count INTEGER NOT NULL DEFAULT 0 CHECK (item_count >= 0),
  filled_count INTEGER NOT NULL DEFAULT 0 CHECK (filled_count >= 0),
  filled_share REAL CHECK (filled_share BETWEEN 0 AND 1),
  reason TEXT,
  UNIQUE (source_id, started_at)
) STRICT;

CREATE INDEX collector_runs_open ON collector_runs (result, started_at);

-- One row per page to read (step list, item or browser), per record to write with the models (step model), and per
-- card to draw (step screenshot). Waiting work lives here, because queue messages expire after a day.
-- state: waiting (not sent), sent (on the queue), done, failed (three tries, also in collector_failed_jobs) or
-- skipped (robots.txt, a block or a cap stopped it).
CREATE TABLE collector_jobs (
  id INTEGER PRIMARY KEY,
  run_id INTEGER REFERENCES collector_runs (id),
  source_id TEXT NOT NULL,
  step TEXT NOT NULL CHECK (step IN ('list', 'item', 'browser', 'model', 'screenshot')),
  target TEXT NOT NULL CHECK (length(target) > 0),
  context TEXT CHECK (json_valid(context)),
  state TEXT NOT NULL DEFAULT 'waiting' CHECK (state IN ('waiting', 'sent', 'done', 'failed', 'skipped')),
  attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  -- Runs that started: a run the platform stops (over its CPU time) leaves no other trace.
  runs INTEGER NOT NULL DEFAULT 0 CHECK (runs >= 0),
  created_at TEXT NOT NULL CHECK (created_at IS strftime('%Y-%m-%dT%H:%M:%SZ', created_at)),
  sent_at TEXT CHECK (sent_at IS strftime('%Y-%m-%dT%H:%M:%SZ', sent_at)),
  finished_at TEXT CHECK (finished_at IS strftime('%Y-%m-%dT%H:%M:%SZ', finished_at)),
  note TEXT
) STRICT;

-- A page is read once per run, and a record or a card has one open job at a time.
CREATE UNIQUE INDEX collector_jobs_page ON collector_jobs (run_id, step, target) WHERE run_id IS NOT NULL;
CREATE UNIQUE INDEX collector_jobs_open ON collector_jobs (step, target) WHERE run_id IS NULL AND state IN ('waiting', 'sent');
CREATE INDEX collector_jobs_state ON collector_jobs (state, step, created_at);
CREATE INDEX collector_jobs_run ON collector_jobs (run_id, state);

-- A big page read in parts: the page is kept here for the jobs that read its later parts, so it is fetched once.
-- The daily clean-up deletes it when its run ends.
CREATE TABLE collector_pages (
  run_id INTEGER NOT NULL REFERENCES collector_runs (id),
  url TEXT NOT NULL,
  body TEXT NOT NULL,
  fetched_at TEXT NOT NULL CHECK (fetched_at IS strftime('%Y-%m-%dT%H:%M:%SZ', fetched_at)),
  PRIMARY KEY (run_id, url)
) STRICT;

-- A job that failed three times, with its source, step and error. An admin reads it.
CREATE TABLE collector_failed_jobs (
  id INTEGER PRIMARY KEY,
  job_id INTEGER NOT NULL,
  source_id TEXT NOT NULL,
  step TEXT NOT NULL,
  target TEXT NOT NULL,
  error TEXT,
  failed_at TEXT NOT NULL CHECK (failed_at IS strftime('%Y-%m-%dT%H:%M:%SZ', failed_at)),
  UNIQUE (job_id)
) STRICT;

-- The items seen before, per source: the identity is the source's own id or the page address. The fingerprint of
-- the item's facts stops an unchanged item before any step that costs (design, "Discover").
CREATE TABLE collector_items (
  source_id TEXT NOT NULL,
  item_key TEXT NOT NULL CHECK (length(item_key) > 0),
  fingerprint TEXT NOT NULL,
  first_seen_at TEXT NOT NULL CHECK (first_seen_at IS strftime('%Y-%m-%dT%H:%M:%SZ', first_seen_at)),
  last_seen_at TEXT NOT NULL CHECK (last_seen_at IS strftime('%Y-%m-%dT%H:%M:%SZ', last_seen_at)),
  next_start_at TEXT CHECK (next_start_at IS strftime('%Y-%m-%dT%H:%M:%SZ', next_start_at)),
  activity_id INTEGER REFERENCES activities (id),
  -- 1 for the item that owns its activity (it created it, or a better-ranked source took it over). Only the owning
  -- item may change the activity's status, price and session statuses, or hold it back when it goes stale. An item
  -- merged into another record (a hand-made one, or another source's) is 0: it may add sessions and fill empty facts.
  owner INTEGER NOT NULL DEFAULT 0 CHECK (owner IN (0, 1)),
  PRIMARY KEY (source_id, item_key)
) STRICT;

-- One owning item per activity.
CREATE UNIQUE INDEX collector_items_owner ON collector_items (activity_id) WHERE owner = 1;
CREATE INDEX collector_items_activity ON collector_items (activity_id) WHERE activity_id IS NOT NULL;

-- Records waiting to go live, and what each step decided. record is the extracted record (facts, quotes, source
-- text); texts holds the description, rewrite and profile once the models wrote and checked them.
-- state: staged (extracted, its run not checked yet), ready (its run passed), merged (the same activity is stored;
-- the stored record took its empty facts), skipped (the keep-or-skip rule or the model said skip), held (a needed
-- fact is missing), live (it is an activity now), failed (the model steps failed three times).
CREATE TABLE collector_staging (
  id INTEGER PRIMARY KEY,
  source_id TEXT NOT NULL,
  item_key TEXT NOT NULL CHECK (length(item_key) > 0),
  run_id INTEGER REFERENCES collector_runs (id),
  record TEXT NOT NULL CHECK (json_valid(record)),
  state TEXT NOT NULL DEFAULT 'staged' CHECK (state IN ('staged', 'ready', 'merged', 'skipped', 'held', 'live', 'failed')),
  reason TEXT,
  activity_id INTEGER REFERENCES activities (id),
  texts TEXT CHECK (json_valid(texts)),
  created_at TEXT NOT NULL CHECK (created_at IS strftime('%Y-%m-%dT%H:%M:%SZ', created_at)),
  updated_at TEXT NOT NULL CHECK (updated_at IS strftime('%Y-%m-%dT%H:%M:%SZ', updated_at)),
  UNIQUE (source_id, item_key)
) STRICT;

CREATE INDEX collector_staging_state ON collector_staging (state, updated_at);

-- The collector's own use of each free allowance, per UTC day. Its caps sit below each free limit
-- (collector/src/usage.js), and the connector shares D1, so the collector never uses up the day.
CREATE TABLE collector_usage (
  day TEXT NOT NULL CHECK (day IS date(day)),
  counter TEXT NOT NULL CHECK (counter IN (
    'neurons', 'browser_ms', 'd1_rows_written', 'd1_rows_read', 'queue_ops', 'kv_writes', 'kv_deletes', 'requests')),
  used REAL NOT NULL DEFAULT 0 CHECK (used >= 0),
  PRIMARY KEY (day, counter)
) STRICT;

-- The card of each collected activity: the scene its kind and title select, and once the browser drew it, the key of
-- its own card in the CARDS key-value store. A pick reads this row when the activity has no session card.
CREATE TABLE collector_cards (
  activity_id INTEGER PRIMARY KEY REFERENCES activities (id),
  scene TEXT NOT NULL CHECK (length(scene) > 0 AND scene NOT GLOB '*[^a-z0-9_]*'),
  kv_key TEXT CHECK (kv_key IS NULL OR (kv_key GLOB 'card/*' AND kv_key NOT GLOB '*[^a-z0-9_/-]*')),
  photo TEXT,
  bytes INTEGER CHECK (bytes > 0),
  updated_at TEXT NOT NULL CHECK (updated_at IS strftime('%Y-%m-%dT%H:%M:%SZ', updated_at))
) STRICT;

-- OpenStreetMap place searches, cached under the search words, as its usage policy asks.
CREATE TABLE collector_places (
  query TEXT PRIMARY KEY CHECK (length(query) > 0),
  latitude REAL CHECK (latitude BETWEEN -90 AND 90),
  longitude REAL CHECK (longitude BETWEEN -180 AND 180),
  label TEXT,
  searched_at TEXT NOT NULL CHECK (searched_at IS strftime('%Y-%m-%dT%H:%M:%SZ', searched_at)),
  CHECK ((latitude IS NULL) = (longitude IS NULL))
) STRICT;

-- Single values with one reader each. The table holds exactly one row.
-- every_days: 1 when the timer reads sources daily, 2 when a counter stayed above half its cap and it moved itself to
-- every second day.
CREATE TABLE collector_state (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  every_days INTEGER NOT NULL DEFAULT 1 CHECK (every_days IN (1, 2)),
  last_discovery_on TEXT CHECK (last_discovery_on IS date(last_discovery_on)),
  last_slice_on TEXT CHECK (last_slice_on IS date(last_slice_on)),
  last_status_on TEXT CHECK (last_status_on IS date(last_status_on))
) STRICT;

INSERT INTO collector_state (id) VALUES (1);

-- Hold-back (collector plan, section 6): the local date from which an activity is held back because its source has
-- not read well for too long while other sources still do. Matching removes a held activity. The daily clean-up sets
-- and clears it. A new column with no default changes no row.
ALTER TABLE activities ADD COLUMN held_on TEXT CHECK (held_on IS date(held_on));
