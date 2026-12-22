// Builds one SQL file that loads the activity records into the D1 database.
// It reads every planning/data/*-records.json with its -evidence.json and -source-text.json file.
// The public repo has no -evidence.json and no -source-text.json files, and its records hold no photo addresses.
// Without them the records load, and the database keeps the evidence, source text and photos it holds.
// It writes Activities, Sessions, Opening hours and Closed dates as keyed writes, so the file is
// safe to run twice. A session the record no longer lists is marked past if it has started, else cancelled. It emits no BEGIN or COMMIT, because D1's remote execute refuses them.
// A write changes a row only when a value differs, and a delete removes only what the records no longer list, so a
// reload of unchanged data writes no rows and costs nothing of D1's daily allowance of rows written. To see what a
// load file would cost first: node scripts/estimate-writes.mjs --file <load file>.
//
// Run from the worker folder:
//   node scripts/build-load-sql.mjs [--out <file>] [--data <folder>] [--now <UTC moment>]
// --now sets the run time that decides which sessions are past. It defaults to the current time.
import { readFileSync, readdirSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CITIES, cityFromFilePrefix } from '../src/cities.js';

const HERE = dirname(fileURLToPath(import.meta.url));
export const DEFAULT_DATA_DIR = resolve(HERE, '../../planning/data');
export const DEFAULT_OUT = resolve(HERE, '../.load/activities.sql');

// D1 refuses a statement longer than 100,000 bytes.
const MAX_STATEMENT_BYTES = 100_000;

const KINDS = new Set([
  'exercise_and_sport', 'outdoors', 'arts_and_culture', 'live_shows', 'food_and_drink',
  'social_and_games', 'learning_and_making', 'wellbeing', 'volunteering', 'film',
]);
const SETTINGS = new Set(['indoors', 'outdoors', 'both']);
const AFTER_DARK = new Set(['daylight_only', 'any_time', 'better_after_dark']);
const COMPANY = new Set(['alone_ok', 'better_with_company', 'needs_company']);
const SESSION_STATUS = new Set(['live', 'sold_out', 'cancelled', 'postponed', 'rescheduled']);
const ACTIVITY_STATUS = new Set([...SESSION_STATUS, 'ended']);
const WEEKDAYS = new Set(['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun']);

const RECORD_KEYS = new Set([
  'id', 'title', 'description', 'photo', 'link', 'place_name', 'map_location', 'venue_id',
  'organiser_id', 'act_id', 'kind', 'genre', 'setting', 'status', 'time', 'duration_minutes',
  'price', 'booking', 'restrictions', 'company', 'kit_or_skill', 'alcohol_centred', 'access',
  'normal_reach_minutes', 'last_checked', 'sentiment', 'after_dark', 'address',
]);
const TIME_KEYS = new Set(['fixed_start', 'text', 'repeats', 'sessions', 'hours', 'until', 'closed_dates']);

export class LoadError extends Error {
  constructor(recordId, field, message) {
    super(`${recordId}: ${field}: ${message}`);
    this.recordId = recordId;
    this.field = field;
  }
}

// City key from the file name, by each city's filePrefix in src/cities.js: for example "sf" or "sf-*" is San Francisco,
// and "london" or "london-*" is London. A file whose prefix names no city is refused.
export function cityFromPrefix(prefix) {
  return cityFromFilePrefix(prefix)?.key ?? null;
}

// ---- SQL literals ----

export function sqlString(value) {
  if (value.includes('\u0000')) throw new Error('text holds a NUL character');
  return `'${value.replaceAll("'", "''")}'`;
}

function lit(value) {
  if (value === null || value === undefined) return 'NULL';
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new Error(`not a finite number: ${value}`);
    return String(value);
  }
  if (typeof value === 'string') return sqlString(value);
  throw new Error(`no SQL literal for ${typeof value}`);
}

// ---- Value converters. Each throws LoadError naming the record and the field. ----

function makeReader(recordId) {
  const fail = (field, message) => { throw new LoadError(recordId, field, message); };
  const isNone = (v) => v === null || v === undefined;

  const text = (field, v) => {
    if (isNone(v)) return null;
    if (typeof v !== 'string') fail(field, `expected text, got ${JSON.stringify(v)}`);
    if (v.includes('\u0000')) fail(field, 'text holds a NUL character');
    return v;
  };
  const yesNo = (field, v) => {
    if (isNone(v)) return null;
    if (typeof v !== 'boolean') fail(field, `expected true, false or null, got ${JSON.stringify(v)}`);
    return v ? 1 : 0;
  };
  const wholeNumber = (field, v, { min = 0, max = Infinity } = {}) => {
    if (isNone(v)) return null;
    if (!Number.isInteger(v) || v < min || v > max) fail(field, `expected a whole number from ${min} to ${max}, got ${JSON.stringify(v)}`);
    return v;
  };
  const number = (field, v, { min = -Infinity, max = Infinity } = {}) => {
    if (isNone(v)) return null;
    if (typeof v !== 'number' || !Number.isFinite(v) || v < min || v > max) fail(field, `expected a number from ${min} to ${max}, got ${JSON.stringify(v)}`);
    return v;
  };
  // Money to the smallest unit: 58.5 pounds is 5850 pence.
  const money = (field, v) => {
    if (isNone(v)) return null;
    if (typeof v !== 'number' || !Number.isFinite(v) || v < 0) fail(field, `expected an amount of 0 or more, got ${JSON.stringify(v)}`);
    const minor = Math.round(v * 100);
    if (Math.abs(v * 100 - minor) > 1e-6) fail(field, `amount ${v} has more than two decimal places`);
    return minor;
  };
  const choice = (field, v, allowed) => {
    if (isNone(v)) return null;
    if (typeof v !== 'string') fail(field, `expected text, got ${JSON.stringify(v)}`);
    const key = v.trim().toLowerCase().replace(/[\s-]+/g, '_');
    if (!allowed.has(key)) fail(field, `"${v}" is not one of: ${[...allowed].join(', ')}`);
    return key;
  };
  const localDate = (field, v) => {
    if (isNone(v)) return null;
    if (typeof v !== 'string' || !isRealDate(v)) fail(field, `expected a date like 2026-12-31, got ${JSON.stringify(v)}`);
    return v;
  };
  const clock = (field, v) => {
    if (isNone(v)) return null;
    const m = typeof v === 'string' && /^([01]\d|2[0-3]):([0-5]\d)$/.exec(v);
    if (!m) fail(field, `expected a time from 00:00 to 23:59, got ${JSON.stringify(v)}`);
    return v;
  };
  const object = (field, v, keys) => {
    if (isNone(v)) return null;
    if (typeof v !== 'object' || Array.isArray(v)) fail(field, 'expected an object');
    for (const k of Object.keys(v)) if (!keys.has(k)) fail(`${field}.${k}`, 'unknown field; the loader would drop it');
    return v;
  };
  const array = (field, v) => {
    if (isNone(v)) return [];
    if (!Array.isArray(v)) fail(field, 'expected a list');
    return v;
  };
  return { fail, text, yesNo, wholeNumber, number, money, choice, localDate, clock, object, array };
}

function isRealDate(s) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (!m) return false;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const t = new Date(Date.UTC(y, mo - 1, d));
  return t.getUTCFullYear() === y && t.getUTCMonth() === mo - 1 && t.getUTCDate() === d;
}

// The UTC offset of a time zone at one moment, as "+01:00".
function offsetAt(timeZone, ms) {
  const part = new Intl.DateTimeFormat('en-GB', { timeZone, timeZoneName: 'longOffset' })
    .formatToParts(new Date(ms))
    .find((p) => p.type === 'timeZoneName').value;
  return part === 'GMT' ? '+00:00' : part.replace('GMT', '');
}

function localDateIn(timeZone, ms) {
  // en-CA formats a date as 2026-12-10.
  return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(ms));
}

export function utcText(ms) {
  return new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z');
}

// "2026-12-13T09:30:00-08:00" to milliseconds. The offset must match the venue's time zone.
function parseLocalMoment(fail, field, v, timeZone) {
  const m = typeof v === 'string' && /^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?(Z|[+-]\d{2}:\d{2})$/.exec(v);
  if (!m) fail(field, `expected a local time with its offset, like 2026-12-13T09:30:00-08:00, got ${JSON.stringify(v)}`);
  const [, date, hh, mm, ss = '00', off] = m;
  if (!isRealDate(date) || Number(hh) > 23 || Number(mm) > 59 || Number(ss) > 59) fail(field, `not a real time: ${v}`);
  const [y, mo, d] = date.split('-').map(Number);
  const sign = off === 'Z' ? 1 : off[0] === '-' ? -1 : 1;
  const offMinutes = off === 'Z' ? 0 : sign * (Number(off.slice(1, 3)) * 60 + Number(off.slice(4, 6)));
  const ms = Date.UTC(y, mo - 1, d, Number(hh), Number(mm), Number(ss)) - offMinutes * 60_000;
  const expected = offsetAt(timeZone, ms);
  const given = off === 'Z' ? '+00:00' : off;
  if (given !== expected) fail(field, `offset ${given} does not match ${timeZone}, which is ${expected} at that time`);
  return ms;
}

// ---- One record to rows ----

export function convertRecord(record, { city, evidence, sourceText, nowMs }) {
  const recordId = typeof record?.id === 'string' && record.id ? record.id : '(record with no id)';
  const r = makeReader(recordId);
  if (recordId === '(record with no id)') r.fail('id', 'missing or not text');
  for (const k of Object.keys(record)) {
    if (!RECORD_KEYS.has(k) && !k.startsWith('normal_price_')) r.fail(k, 'unknown field; the loader would drop it');
  }
  const { timeZone, currency } = CITIES[city];

  const map = r.object('map_location', record.map_location, new Set(['lat', 'lon']));
  if (map && (typeof map.lat !== 'number' || typeof map.lon !== 'number')) r.fail('map_location', 'needs both lat and lon');

  const price = r.object('price', record.price, new Set(['amount', 'currency', 'text'])) ?? {};
  if (price.currency !== undefined && price.currency !== null && price.currency !== currency) {
    r.fail('price.currency', `${price.currency} differs from the city currency ${currency}`);
  }

  // The normal price is in the city's currency, whatever the field name says.
  const normalKeys = Object.keys(record).filter((k) => k.startsWith('normal_price'));
  if (normalKeys.length > 1) r.fail(normalKeys.join(', '), 'more than one normal price field');
  const normalPrice = normalKeys.length ? r.money(normalKeys[0], record[normalKeys[0]]) : null;

  const duration = r.object('duration_minutes', record.duration_minutes, new Set(['min', 'max'])) ?? {};
  const booking = r.object('booking', record.booking, new Set(['required', 'lead_hours', 'text'])) ?? {};
  const restrictions = r.object('restrictions', record.restrictions, new Set(['min_age', 'id_required', 'text'])) ?? {};
  const access = r.object('access', record.access, new Set(['step_free', 'text'])) ?? {};
  const sentiment = r.object('sentiment', record.sentiment, new Set(['mark', 'reason', 'date', 'pages'])) ?? {};
  const time = r.object('time', record.time, TIME_KEYS);
  if (!time) r.fail('time', 'missing');

  const durationMin = r.wholeNumber('duration_minutes.min', duration.min);
  const durationMax = r.wholeNumber('duration_minutes.max', duration.max);
  if (durationMin !== null && durationMax !== null && durationMax < durationMin) r.fail('duration_minutes', 'max is below min');

  // Sessions.
  const sessions = [];
  const sessionKeys = new Set();
  r.array('time.sessions', time.sessions).forEach((s, i) => {
    const f = `time.sessions[${i}]`;
    r.object(f, s, new Set(['start', 'end', 'status', 'who']));
    const forGroup = r.text(`${f}.who`, s.who)?.trim() ?? '';
    let startsAt = null;
    let startOn = null;
    let isPast = false;
    if (typeof s.start === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s.start)) {
      startOn = r.localDate(`${f}.start`, s.start);
      isPast = startOn < localDateIn(timeZone, nowMs);
    } else {
      const startMs = parseLocalMoment(r.fail, `${f}.start`, s.start, timeZone);
      startsAt = utcText(startMs);
      isPast = startMs < nowMs;
    }
    let endsAt = null;
    if (s.end !== null && s.end !== undefined) {
      if (startsAt === null) r.fail(`${f}.end`, 'a session with a day and no start time cannot have an end');
      const endMs = parseLocalMoment(r.fail, `${f}.end`, s.end, timeZone);
      endsAt = utcText(endMs);
      if (endsAt < startsAt) r.fail(`${f}.end`, 'ends before it starts');
    }
    let status = null;
    if (s.status === 'past') isPast = true;
    else status = r.choice(`${f}.status`, s.status, SESSION_STATUS);
    const key = `${startsAt ?? startOn}|${forGroup}`;
    if (sessionKeys.has(key)) r.fail(f, 'two sessions share the same start and group');
    sessionKeys.add(key);
    sessions.push({ starts_at: startsAt, start_on: startOn, ends_at: endsAt, for_group: forGroup, status, is_past: isPast ? 1 : 0 });
  });

  // Opening hours: one row per weekday span.
  const hours = [];
  const hourKeys = new Set();
  r.array('time.hours', time.hours).forEach((h, i) => {
    const f = `time.hours[${i}]`;
    r.object(f, h, new Set(['days', 'open', 'close', 'who']));
    const opens = r.clock(`${f}.open`, h.open);
    const closes = r.clock(`${f}.close`, h.close);
    if ((opens === null) !== (closes === null)) r.fail(f, 'has an opening time without a closing time, or the reverse');
    const forGroup = r.text(`${f}.who`, h.who)?.trim() ?? '';
    const days = r.array(`${f}.days`, h.days);
    if (days.length === 0) r.fail(`${f}.days`, 'no days');
    for (const day of days) {
      const weekday = r.choice(`${f}.days`, day, WEEKDAYS);
      const key = `${weekday}|${opens ?? ''}|${forGroup}`;
      if (hourKeys.has(key)) r.fail(f, `two spans on ${weekday} share the same opening time and group`);
      hourKeys.add(key);
      hours.push({ weekday, opens, closes, time_zone: timeZone, for_group: forGroup });
    }
  });

  const closedDates = [...new Set(r.array('time.closed_dates', time.closed_dates).map((d, i) => r.localDate(`time.closed_dates[${i}]`, d)))];

  // Always open when every span is 00:00 to 23:59 for everyone and the spans cover all seven days: open public land
  // such as a park, a common or a towpath. Listed when any other span has times. No kind for an event with sessions
  // and no hours. The opening hours rows are written in every case.
  const openLand =
    hours.length > 0 &&
    hours.every((h) => h.opens === '00:00' && h.closes === '23:59' && h.for_group === '') &&
    new Set(hours.map((h) => h.weekday)).size === WEEKDAYS.size;
  let hoursKind;
  if (openLand) hoursKind = 'always_open';
  else if (hours.some((h) => h.opens !== null)) hoursKind = 'listed';
  else if (hours.length === 0 && sessions.length > 0) hoursKind = null;
  else hoursKind = 'unknown';

  let sourceTextValue = null;
  let sourceTextInfo = null;
  if (sourceText !== undefined && sourceText !== null) {
    if (typeof sourceText !== 'object' || Array.isArray(sourceText)) r.fail('source text', 'expected an object');
    const { text: body, ...info } = sourceText;
    sourceTextValue = r.text('source text.text', body);
    sourceTextInfo = JSON.stringify(info);
  }

  const activity = {
    public_id: recordId,
    city,
    title: r.text('title', record.title),
    description: r.text('description', record.description),
    photo: r.text('photo', record.photo),
    link: r.text('link', record.link),
    place_name: r.text('place_name', record.place_name),
    address: r.text('address', record.address),
    latitude: map ? r.number('map_location.lat', map.lat, { min: -90, max: 90 }) : null,
    longitude: map ? r.number('map_location.lon', map.lon, { min: -180, max: 180 }) : null,
    venue_id: r.text('venue_id', record.venue_id),
    organiser_id: r.text('organiser_id', record.organiser_id),
    act_id: r.text('act_id', record.act_id),
    kind: r.choice('kind', record.kind, KINDS),
    genre: r.text('genre', record.genre),
    setting: r.choice('setting', record.setting, SETTINGS),
    after_dark: r.choice('after_dark', record.after_dark, AFTER_DARK),
    status: r.choice('status', record.status, ACTIVITY_STATUS),
    time_text: r.text('time.text', time.text),
    fixed_start: r.yesNo('time.fixed_start', time.fixed_start),
    repeats: r.text('time.repeats', time.repeats),
    ends_on: r.localDate('time.until', time.until),
    hours_kind: hoursKind,
    duration_min_minutes: durationMin,
    duration_max_minutes: durationMax,
    currency,
    price_amount: r.money('price.amount', price.amount),
    price_text: r.text('price.text', price.text),
    booking_required: r.yesNo('booking.required', booking.required),
    booking_lead_hours: r.number('booking.lead_hours', booking.lead_hours, { min: 0 }),
    booking_text: r.text('booking.text', booking.text),
    min_age: r.wholeNumber('restrictions.min_age', restrictions.min_age, { max: 150 }),
    id_required: r.yesNo('restrictions.id_required', restrictions.id_required),
    restrictions_text: r.text('restrictions.text', restrictions.text),
    company: r.choice('company', record.company, COMPANY),
    kit_or_skill: r.text('kit_or_skill', record.kit_or_skill),
    alcohol_centred: r.yesNo('alcohol_centred', record.alcohol_centred),
    step_free: r.yesNo('access.step_free', access.step_free),
    access_text: r.text('access.text', access.text),
    normal_reach_minutes: r.wholeNumber('normal_reach_minutes', record.normal_reach_minutes),
    normal_price_amount: normalPrice,
    last_checked_on: r.localDate('last_checked', record.last_checked),
    sentiment_mark: r.wholeNumber('sentiment.mark', sentiment.mark, { min: 1, max: 5 }),
    sentiment_reason: r.text('sentiment.reason', sentiment.reason),
    sentiment_on: r.localDate('sentiment.date', sentiment.date),
    sentiment_pages: sentiment.pages === undefined || sentiment.pages === null ? null : JSON.stringify(sentiment.pages),
    evidence: evidence === undefined || evidence === null ? null : JSON.stringify(evidence),
    source_text: sourceTextValue,
    source_text_info: sourceTextInfo,
  };
  return { activity, sessions, hours, closedDates };
}

// ---- Rows to SQL ----

const activityRef = (publicId) => `(SELECT id FROM activities WHERE public_id = ${sqlString(publicId)})`;

// The DO UPDATE part of an upsert that writes only when a value differs. D1 counts every row an UPDATE touches as a
// row written, also when the new values equal the old ones, so an upsert with no WHERE costs a row for every
// unchanged record. sets: [[column, new value as SQL]]. A changed row gets every column, as before.
export function updateWhenChanged(table, sets) {
  const set = sets.map(([c, v]) => `${c} = ${v}`).join(', ');
  const changed = sets.map(([c, v]) => `${table}.${c} IS NOT ${v}`).join(' OR ');
  return `DO UPDATE SET ${set}\n  WHERE ${changed}`;
}

function activitySql(a) {
  const cols = Object.keys(a);
  const sets = cols.filter((c) => c !== 'public_id').map((c) => [c, `excluded.${c}`]);
  return `INSERT INTO activities (${cols.join(', ')})\nVALUES (${cols.map((c) => lit(a[c])).join(', ')})\nON CONFLICT (public_id) ${updateWhenChanged('activities', sets)};`;
}

function sessionSql(publicId, s) {
  const values = [activityRef(publicId), lit(s.starts_at), lit(s.start_on), lit(s.ends_at), lit(s.for_group), lit(s.status), lit(s.is_past)];
  const target = s.starts_at !== null
    ? '(activity_id, starts_at, for_group) WHERE starts_at IS NOT NULL'
    : '(activity_id, start_on, for_group) WHERE starts_at IS NULL';
  // A session marked past stays past.
  const sets = [['ends_at', 'excluded.ends_at'], ['status', 'excluded.status'], ['is_past', 'max(sessions.is_past, excluded.is_past)']];
  return `INSERT INTO sessions (activity_id, starts_at, start_on, ends_at, for_group, status, is_past)\nVALUES (${values.join(', ')})\nON CONFLICT ${target} ${updateWhenChanged('sessions', sets)};`;
}

function hoursSql(publicId, h) {
  const values = [activityRef(publicId), lit(h.weekday), lit(h.opens), lit(h.closes), lit(h.time_zone), lit(h.for_group)];
  const target = h.opens !== null
    ? `(activity_id, weekday, opens, for_group) WHERE opens IS NOT NULL ${updateWhenChanged('opening_hours', [['closes', 'excluded.closes'], ['time_zone', 'excluded.time_zone']])}`
    : `(activity_id, weekday, for_group) WHERE opens IS NULL ${updateWhenChanged('opening_hours', [['time_zone', 'excluded.time_zone']])}`;
  return `INSERT INTO opening_hours (activity_id, weekday, opens, closes, time_zone, for_group)\nVALUES (${values.join(', ')})\nON CONFLICT ${target};`;
}

// For a session the record no longer lists: one that started before the run time is marked past,
// and one still to come is marked cancelled. Sessions are never deleted.
function staleSessionsSql(publicId, sessions, timeZone, nowMs) {
  const keep = sessions.map((s) => `(${lit(s.starts_at ?? '')}, ${lit(s.start_on ?? '')}, ${lit(s.for_group)})`);
  const passed = `ifnull(starts_at < ${lit(utcText(nowMs))}, start_on < ${lit(localDateIn(timeZone, nowMs))})`;
  const base = `UPDATE sessions SET is_past = ${passed}, status = CASE WHEN ${passed} THEN status ELSE 'cancelled' END\nWHERE activity_id = ${activityRef(publicId)} AND is_past = 0 AND (${passed} OR status IS NOT 'cancelled')`;
  return keep.length ? `${base}\n  AND (ifnull(starts_at, ''), ifnull(start_on, ''), for_group) NOT IN (VALUES ${keep.join(', ')});` : `${base};`;
}

// Removes spans and closed dates that the record no longer lists.
function staleHoursSql(publicId, hours) {
  const keep = hours.map((h) => `(${lit(h.weekday)}, ${lit(h.opens ?? '')}, ${lit(h.for_group)})`);
  const base = `DELETE FROM opening_hours WHERE activity_id = ${activityRef(publicId)}`;
  return keep.length ? `${base}\n  AND (weekday, ifnull(opens, ''), for_group) NOT IN (VALUES ${keep.join(', ')});` : `${base};`;
}

function closedDateSql(publicId, date) {
  return `INSERT INTO closed_dates (activity_id, closed_on) VALUES (${activityRef(publicId)}, ${lit(date)})\nON CONFLICT (activity_id, closed_on) DO NOTHING;`;
}

function staleClosedDatesSql(publicId, dates) {
  const base = `DELETE FROM closed_dates WHERE activity_id = ${activityRef(publicId)}`;
  return dates.length ? `${base} AND closed_on NOT IN (${dates.map(lit).join(', ')});` : `${base};`;
}

// ---- Files to SQL ----

function readJson(path) {
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch (err) {
    throw new Error(`${path}: ${err.message}`);
  }
}

// The source-text files hold whole copied page text and the evidence files hold quotes from pages, so the public
// repo leaves them out. A load without one leaves its columns out of the writes, so the database keeps the values
// it already holds.
const warnedMissing = new Set();
function warnMissing(path, what) {
  if (warnedMissing.has(path)) return;
  warnedMissing.add(path);
  console.warn(`${path} is missing: its records load without ${what}, and the database keeps any ${what} it holds.`);
}

// Reads every *-records.json in dataDir with its evidence and source text, and converts each record.
// Returns { files, converted }, where each converted item is convertRecord's rows plus the record as collected
// (record). scripts/build-cards.mjs reads the records the same way, so its cards match the rows this file loads.
export function readRecordFiles({ dataDir = DEFAULT_DATA_DIR, nowMs }) {
  const files = readdirSync(dataDir).filter((f) => f.endsWith('-records.json')).sort();
  if (files.length === 0) throw new Error(`${dataDir}: no *-records.json files`);

  const converted = [];
  const seen = new Map();
  for (const file of files) {
    const prefix = file.slice(0, -'-records.json'.length);
    const city = cityFromPrefix(prefix);
    if (!city) throw new Error(`${file}: the name does not start with a known city (${Object.values(CITIES).map((c) => c.filePrefix).join(', ')})`);
    const evidencePath = join(dataDir, `${prefix}-evidence.json`);
    const sourcePath = join(dataDir, `${prefix}-source-text.json`);
    const hasEvidence = existsSync(evidencePath);
    if (!hasEvidence) warnMissing(evidencePath, 'evidence');
    const hasSourceText = existsSync(sourcePath);
    if (!hasSourceText) warnMissing(sourcePath, 'source text');
    const records = readJson(join(dataDir, file)).records;
    if (!Array.isArray(records)) throw new Error(`${file}: "records" is not a list`);
    const evidence = hasEvidence ? readJson(evidencePath).evidence ?? {} : {};
    const texts = hasSourceText ? readJson(sourcePath).texts ?? {} : {};
    for (const record of records) {
      const row = convertRecord(record, { city, evidence: evidence[record.id], sourceText: texts[record.id], nowMs });
      if (!hasEvidence) delete row.activity.evidence;
      // A record with no photo field says nothing about its photo. One with "photo": null says it has none.
      if (!('photo' in record)) delete row.activity.photo;
      if (!hasSourceText) {
        delete row.activity.source_text;
        delete row.activity.source_text_info;
      }
      const id = row.activity.public_id;
      if (seen.has(id)) throw new LoadError(id, 'id', `also used in ${seen.get(id)}`);
      seen.set(id, file);
      converted.push({ ...row, record });
    }
  }
  return { files, converted };
}

export function buildLoadSql({ dataDir = DEFAULT_DATA_DIR, now = new Date() } = {}) {
  const nowMs = now instanceof Date ? now.getTime() : Date.parse(now);
  if (!Number.isFinite(nowMs)) throw new Error(`--now is not a moment: ${now}`);
  const { files, converted } = readRecordFiles({ dataDir, nowMs });

  const statements = [];
  const counts = { activities: 0, sessions: 0, sessions_past: 0, opening_hours: 0, closed_dates: 0 };
  for (const { activity } of converted) {
    statements.push(activitySql(activity));
    counts.activities++;
  }
  for (const { activity, sessions, hours, closedDates } of converted) {
    const id = activity.public_id;
    for (const s of sessions) {
      statements.push(sessionSql(id, s));
      counts.sessions++;
      counts.sessions_past += s.is_past;
    }
    statements.push(staleSessionsSql(id, sessions, CITIES[activity.city].timeZone, nowMs));
    for (const h of hours) {
      statements.push(hoursSql(id, h));
      counts.opening_hours++;
    }
    statements.push(staleHoursSql(id, hours));
    for (const d of closedDates) {
      statements.push(closedDateSql(id, d));
      counts.closed_dates++;
    }
    statements.push(staleClosedDatesSql(id, closedDates));
  }

  for (const s of statements) {
    const bytes = Buffer.byteLength(s, 'utf8');
    if (bytes > MAX_STATEMENT_BYTES) {
      throw new Error(`a statement is ${bytes} bytes, over D1's limit of ${MAX_STATEMENT_BYTES}: ${s.slice(0, 120)}`);
    }
  }

  const header = [
    '-- Generated by worker/scripts/build-load-sql.mjs. Do not edit by hand.',
    `-- Run time used for past sessions: ${utcText(nowMs)}`,
    `-- Source files: ${files.join(', ')}`,
    '-- Every write is keyed and changes a row only when a value differs, so running this file twice changes nothing',
    '-- and the second run writes no rows.',
  ].join('\n');
  return { sql: `${header}\n\n${statements.join('\n\n')}\n`, counts };
}

// ---- Command line ----

function parseArgs(argv) {
  const args = { out: DEFAULT_OUT, data: DEFAULT_DATA_DIR, now: new Date() };
  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i];
    const value = argv[i + 1];
    if (!['--out', '--data', '--now'].includes(flag) || value === undefined) {
      throw new Error(`usage: node scripts/build-load-sql.mjs [--out <file>] [--data <folder>] [--now <UTC moment>]`);
    }
    args[flag.slice(2)] = flag === '--now' ? value : resolve(value);
    i++;
  }
  return args;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const args = parseArgs(process.argv.slice(2));
    const { sql, counts } = buildLoadSql({ dataDir: args.data, now: args.now });
    mkdirSync(dirname(args.out), { recursive: true });
    writeFileSync(args.out, sql);
    console.log(`Wrote ${args.out}`);
    for (const [table, n] of Object.entries(counts)) console.log(`${table}: ${n}`);
  } catch (err) {
    console.error(`Cannot build the load file. ${err.message}`);
    process.exit(1);
  }
}
