// Rows for tests: activities, sessions, opening hours, closed dates and past recommendations, written straight
// into a FakeD1. Each helper fills the facts a recommendable activity needs, so a test sets only what it tests.

// Union Square, the city centre matching uses when a request names no place.
export const CENTRE = Object.freeze({ latitude: 37.788, longitude: -122.4075 });

let counter = 0;

function insert(d1, table, row) {
  const cols = Object.keys(row);
  const info = d1.db.prepare(`INSERT INTO ${table} (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`).run(...cols.map((c) => row[c]));
  return Number(info.lastInsertRowid);
}

// An activity in San Francisco at the city centre, live, with a mark of 4. With no hours and no sessions it is
// always open. Pass hours_kind: null for an event that needs sessions.
export function addActivity(d1, fields = {}) {
  counter += 1;
  const row = {
    public_id: `t${String(counter).padStart(4, '0')}`,
    city: 'san_francisco',
    title: `Test activity ${counter}`,
    description: 'A test activity.',
    link: 'https://example.com/activity',
    place_name: `Test Hall ${counter}`,
    latitude: CENTRE.latitude,
    longitude: CENTRE.longitude,
    kind: 'arts_and_culture',
    setting: 'indoors',
    status: 'live',
    currency: 'USD',
    duration_min_minutes: 60,
    sentiment_mark: 4,
    hours_kind: 'always_open',
    fixed_start: 1,
    ...fields,
  };
  return { id: insert(d1, 'activities', row), ...row };
}

// A session. starts_at and ends_at are UTC text, for example 2026-12-13T03:00:00Z (19:00 on 12 December in San Francisco).
export function addSession(d1, activityId, fields = {}) {
  const row = { activity_id: activityId, status: 'live', for_group: '', is_past: 0, ...fields };
  return insert(d1, 'sessions', row);
}

// Opening hours for each weekday listed, in San Francisco time.
export function addHours(d1, activityId, weekdays, opens, closes, fields = {}) {
  for (const weekday of weekdays) {
    insert(d1, 'opening_hours', { activity_id: activityId, weekday, opens, closes, time_zone: 'America/Los_Angeles', for_group: '', ...fields });
  }
}

export function addClosedDate(d1, activityId, closedOn) {
  insert(d1, 'closed_dates', { activity_id: activityId, closed_on: closedOn });
}

// A person who joined at joinedAt (UTC text). The go-big chance counts from it when no big pick went out.
export function addPerson(d1, personId, joinedAt) {
  d1.db.prepare('INSERT INTO people (id, joined_at) VALUES (?, ?)').run(personId, joinedAt);
}

// A past recommendation of an activity to a person, with its request. servedAt and isBig are left empty unless given.
export function addRecommendation(d1, { personId, activityId, state = 'served', createdAt, localDay, reason = 'asked', servedAt = null, isBig = null }) {
  d1.db.prepare('INSERT INTO people (id) VALUES (?) ON CONFLICT (id) DO NOTHING').run(personId);
  const requestId = insert(d1, 'requests', {
    person_id: personId,
    reason,
    received_at: createdAt,
    inputs: '{}',
    local_day: localDay,
    time_zone: 'America/Los_Angeles',
    result: 'pick',
  });
  return d1.db
    .prepare(
      `INSERT INTO recommendations (request_id, person_id, reason, local_day, activity_id, state, created_at, served_at, is_big)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`,
    )
    .get(requestId, personId, reason, localDay, activityId, state, createdAt, servedAt, isBig).id;
}

// The embedding version the taste values in provisional.js were measured for.
export const TASTE_VERSION = 'qwen3-embedding-0.6b-d512/texts-v1';

// An activity vector, stored as matching reads it: 32-bit floats, scaled to length 1 unless raw is true.
export function addVector(d1, activityId, values, { version = TASTE_VERSION, raw = false } = {}) {
  const length = Math.hypot(...values);
  const f = Float32Array.from(values, (x) => (raw ? x : x / length));
  d1.db
    .prepare(
      `INSERT INTO activity_vectors (activity_id, embedding_version, activity_text, vector, source_text_fingerprint, read_by)
       VALUES (?, ?, 'test text', ?, 'fp', 'test')`,
    )
    .run(activityId, version, new Uint8Array(f.buffer));
}

// Names the active embedding version, as the load file's last statement does. null turns the vectors off.
export function setActiveVersion(d1, version = TASTE_VERSION) {
  d1.db.prepare('UPDATE settings SET active_embedding_version = ? WHERE id = 1').run(version);
}

// An interview answer: the person named the activity in a picture ('would_do' or 'would_not_do').
export function addInterviewAnswer(d1, { personId, activityId, answer = 'would_do', picture = 1, position = 1, at = '2026-12-01T12:00:00Z' }) {
  d1.db.prepare('INSERT INTO people (id) VALUES (?) ON CONFLICT (id) DO NOTHING').run(personId);
  d1.db
    .prepare(
      `INSERT INTO interview_choices (person_id, picture, position, activity_id, answer, shown_at, answered_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(personId, picture, position, activityId, answer, at, at);
}

// The time zone a test sends with get_activity_recommendation so the request is for San Francisco.
export const SF_TIME_ZONE = 'America/Los_Angeles';

// A person who signed up while Whim served only San Francisco: migration 0009 gives each of them the city
// san_francisco. With no stored city, no home point and no home area, a request gets "home area needed".
export function asSfPerson(d1, personId) {
  if (!d1 || !d1.db || typeof personId !== 'string' || !/^u_[0-9a-f]{32}$/.test(personId)) return;
  d1.db
    .prepare("INSERT INTO people (id, city) VALUES (?, 'san_francisco') ON CONFLICT (id) DO UPDATE SET city = coalesce(city, 'san_francisco')")
    .run(personId);
}

// The arguments of a tool call, with SF_TIME_ZONE added to a get_activity_recommendation call that names no zone.
// With env and personId, the person is also a San Francisco person (asSfPerson) before the call.
export function withSfZone(name, args, env = null, personId = null) {
  if (name !== 'get_activity_recommendation' || args === null || typeof args !== 'object' || Array.isArray(args)) return args;
  if (env) asSfPerson(env.DB, personId);
  return 'time_zone' in args ? args : { ...args, time_zone: SF_TIME_ZONE };
}

// People who are not the builder in San Francisco. Each sets the facts a request reads through record_person_data's
// own tables, so a test drives the tool handlers as that person.

// A Watford person: home area Watford, with the home point of Watford's centre.
export const WATFORD_HOME = Object.freeze({ latitude: 51.6565, longitude: -0.3963 });
export function asWatfordPerson(d1, personId, home = WATFORD_HOME) {
  d1.db
    .prepare(
      `INSERT INTO people (id, city, home_latitude, home_longitude) VALUES (?, 'watford', ?, ?)
       ON CONFLICT (id) DO UPDATE SET city = 'watford', home_latitude = excluded.home_latitude, home_longitude = excluded.home_longitude`,
    )
    .run(personId, home.latitude, home.longitude);
  addFact(d1, personId, 'home_area', 'Watford');
}

// A stored fact about the person, from the person.
export function addFact(d1, personId, name, value, source = 'person') {
  d1.db.prepare('INSERT INTO people (id) VALUES (?) ON CONFLICT (id) DO NOTHING').run(personId);
  d1.db
    .prepare(
      `INSERT INTO person_facts (person_id, name, value, source, stated_at) VALUES (?, ?, ?, ?, '2026-12-01T12:00:00Z')
       ON CONFLICT (person_id, name, source) DO UPDATE SET value = excluded.value`,
    )
    .run(personId, name, JSON.stringify(value), source);
}

// A person with access needs (a wheelchair user).
export const withAccessNeeds = (d1, personId) => addFact(d1, personId, 'access_needs', 'I use a wheelchair');

// A person who drives.
export const asDriver = (d1, personId) => addFact(d1, personId, 'transport', 'car');
