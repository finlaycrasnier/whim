// The night's work on the queue of ready records: a fair slice for every city inside the query limit, repeat dates that
// join one activity, records with nothing left to attend, updates of moved events, and faults that must not stop a night.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sqliteAvailable } from '../../worker/test/support/fake-d1.js';
import { SOURCES, SOURCE_BY_ID, rankOf } from '../src/sources.js';
import { CATCH_UP, morning, night, runTimer, NIGHT_CRON } from '../src/timer.js';
import { NO_USABLE_SESSION, joinRepeats, mergeRepeats, retireUnusable } from '../src/repeats.js';
import { NO_FUTURE_SESSION, OUTSIDE_AREA, applyUpdates } from '../src/golive.js';
import { stageItems } from '../src/pages.js';
import { cleanup } from '../src/cleanup.js';
import { findMerge } from '../src/facts.js';
import { judge } from '../src/runs.js';
import { addJobs } from '../src/jobs.js';
import { runJob } from '../src/consumer.js';
import { Db, QUERY_LIMIT } from '../src/db.js';
import { CAPS } from '../src/usage.js';
import { emptyItem } from '../src/parse/common.js';
import { makeEnv, timerDeps } from './support.js';

const skip = !sqliteAvailable;
const NOW = '2026-12-22T00:30:00Z';
const HOUR = 3600000;
const at = (hours) => new Date(Date.parse(NOW) + hours * HOUR).toISOString().slice(0, 19) + 'Z';
const PLACE = { name: 'Presidio Campground', address: '1 Example Rd, San Francisco', lat: 37.79, lon: -122.46 };
const live = (...starts) => starts.map((start) => ({ start, day: null, end: null, status: 'live' }));
const withStatus = (start, status) => ({ start, day: null, end: null, status });

const recordOf = (source, key, { title = 'Campfire Talk', place = PLACE, sessions = live(at(72)), price = null, link = `https://example.com/${key}` } = {}) => ({
  source, sourceCity: SOURCE_BY_ID.get(source).city, key, link, title, description: `${title}. An invented evening.`, photo: null, place, sessions, price,
  minAge: null, genre: null, category: null, organiser: null, act: null, approval: false, kind: 'live_shows', sourceText: `${title}. An invented evening.`,
  evidence: { checked: '2026-12-21', facts: {} }, fetchedOn: '2026-12-21',
});

// A read item and its staged record. activity and owner: the stored activity the item is linked to.
function ready(env, source, key, { activity = null, owner = 0, state = 'ready', reason = null, ...facts } = {}) {
  env.d1.db.prepare(`INSERT INTO collector_items (source_id, item_key, fingerprint, first_seen_at, last_seen_at, activity_id, owner) VALUES (?, ?, 'f', ?, ?, ?, ?)
    ON CONFLICT DO NOTHING`).run(source, key, at(-48), at(-24), activity, owner);
  return env.d1.db.prepare(`INSERT INTO collector_staging (source_id, item_key, record, state, reason, created_at, updated_at, activity_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT (source_id, item_key) DO UPDATE SET record = excluded.record, state = excluded.state, reason = excluded.reason RETURNING id`)
    .get(source, key, JSON.stringify(recordOf(source, key, facts)), state, reason, at(-24), at(-24), activity).id;
}

// A stored activity. by: the source whose item owns it, with a card row; none for a hand-made one.
function stored(env, id, { title = 'Campfire Talk', place = PLACE.name, city = 'san_francisco', starts = [at(72)], by = null, status = 'live', card = null } = {}) {
  env.d1.db.prepare(`INSERT INTO activities (id, public_id, city, title, place_name, address, latitude, longitude, link, currency, status) VALUES (?, ?, ?, ?, ?, '1 Old Rd', 37.79, -122.46, 'https://example.com/old', 'USD', ?)`)
    .run(id, `sf${id}`, city, title, place, status);
  for (const s of starts) env.d1.db.prepare(`INSERT INTO sessions (activity_id, starts_at, status) VALUES (?, ?, 'live')`).run(id, s);
  if (!by) return;
  env.d1.db.prepare(`INSERT INTO collector_items (source_id, item_key, fingerprint, first_seen_at, last_seen_at, activity_id, owner) VALUES (?, ?, 'f', ?, ?, ?, 1)`).run(by, `own-${id}`, at(-48), at(-24), id);
  env.d1.db.prepare(`INSERT INTO collector_cards (activity_id, scene, kv_key, updated_at) VALUES (?, 'gig', ?, ?)`).run(id, card, at(-24));
}

const activity = (env, id) => env.d1.rows('SELECT * FROM activities WHERE id = ?', id)[0];
const sessions = (env, id) => env.d1.rows('SELECT starts_at, status FROM sessions WHERE activity_id = ? ORDER BY starts_at', id).map((s) => [s.starts_at, s.status]);
const staging = (env, id) => env.d1.rows('SELECT state, reason, activity_id FROM collector_staging WHERE id = ?', id)[0];
const item = (env, key) => env.d1.rows('SELECT activity_id, owner FROM collector_items WHERE item_key = ?', key)[0];
const picked = (env) => env.d1.rows(`SELECT target FROM collector_jobs WHERE step = 'model' ORDER BY id`).map((r) => Number(r.target));
const leaveNeurons = (env, day, jobs) => env.d1.db.prepare(`INSERT INTO collector_usage (day, counter, used) VALUES (?, 'neurons', ?)`).run(day, CAPS.neurons - jobs * 30);
async function timer(env, run) {
  const deps = await timerDeps(env);
  const out = await run(deps);
  await deps.usage.flush(deps.db);
  return { out, queries: deps.db.queries };
}

// ---- The slice ----

test('with 15 San Francisco sources, Watford and London all ready, each city gets its fair share inside the query limit', { skip }, async () => {
  const env = makeEnv({ now: NOW });
  const sf = SOURCES.filter((s) => s.city === 'san_francisco').slice(0, 16).map((s) => s.id);
  assert.ok(sf.length >= 15);
  for (const [i, s] of sf.entries()) for (let k = 0; k < 10; k += 1) ready(env, s, `${s}-${k}`, { title: `Show ${i} ${k}` });
  for (let k = 0; k < 79; k += 1) ready(env, 'eventbrite-watford', `w-${k}`, { title: `Watford ${k}` });
  for (let k = 0; k < 90; k += 1) ready(env, 'eventbrite-london', `l-${k}`, { title: `London ${k}` });
  leaveNeurons(env, '2026-12-22', 210);
  const { out, queries } = await timer(env, night);
  assert.deepEqual(out.modelShare, { san_francisco: 70, watford: 70, london: 70 });
  assert.equal(out.models, 210);
  assert.ok(queries <= QUERY_LIMIT, `${queries} queries`);
  // Each job names its record's own source.
  assert.equal(env.d1.count('collector_jobs', `step = 'model' AND source_id <> (SELECT st.source_id FROM collector_staging st WHERE st.id = CAST(target AS INTEGER))`), 0);
});

test('a slice takes one record per source, title and place; the others join its activity on the next pass at no model job', { skip }, async () => {
  const env = makeEnv({ now: NOW });
  const later = ready(env, 'cityguides', 'c2', { sessions: live(at(96)) });
  const soon = ready(env, 'cityguides', 'c1', { title: 'CAMPFIRE TALK', sessions: live(at(48)) });
  const other = ready(env, 'cityguides', 'c3', { place: { ...PLACE, name: 'Another Place' }, sessions: live(at(60)) });
  await timer(env, night);
  assert.deepEqual(picked(env), [soon, other]);
  // While the first job is on its way, the 10:00 timer sends neither the record nor its twin.
  env.nowMs = Date.parse('2026-12-22T10:00:00Z');
  env.d1.db.exec(`UPDATE collector_state SET last_discovery_on = '2026-12-22'`);
  assert.equal((await timer(env, morning)).out.models, 0);
  // The first one goes live, and the next pass attaches the second.
  stored(env, 100, { starts: [at(48)], by: 'cityguides' });
  env.d1.db.exec(`UPDATE collector_jobs SET state = 'done'; UPDATE collector_staging SET state = 'live' WHERE id IN (${soon}, ${other})`);
  env.nowMs = Date.parse('2026-12-23T00:30:00Z');
  const { out } = await timer(env, night);
  assert.equal(out.joined, 1);
  assert.equal(out.models, 0);
  assert.deepEqual(staging(env, later), { state: 'merged', reason: 'joins activity 100', activity_id: 100 });
  assert.deepEqual(sessions(env, 100).map((s) => s[0]), [at(48), at(96)]);
});

test('records with nothing left to attend are retired, take no slot and do not count as demand', { skip }, async () => {
  const env = makeEnv({ now: NOW });
  const gone = [
    ready(env, 'eventbrite', 'past', { title: 'A', sessions: live(at(-30)) }),
    ready(env, 'eventbrite', 'cancelled', { title: 'B', sessions: [withStatus(at(48), 'cancelled')] }),
    ready(env, 'eventbrite', 'sold', { title: 'C', sessions: [withStatus(at(48), 'sold_out')] }),
    ready(env, 'eventbrite', 'postponed', { title: 'D', sessions: [live(at(-30))[0], withStatus(at(48), 'postponed')] }),
    // The day is over in London at 00:30 UTC on the 22nd, and is not over in San Francisco.
    ready(env, 'eventbrite-london', 'day-uk', { title: 'E', sessions: [{ start: null, day: '2026-12-21', end: null, status: 'live' }] }),
  ];
  const dayInSf = ready(env, 'eventbrite', 'day-sf', { title: 'F', sessions: [{ start: null, day: '2026-12-21', end: null, status: 'live' }] });
  const good = ready(env, 'eventbrite', 'good', { title: 'G', sessions: [withStatus(at(48), 'cancelled'), ...live(at(72))] });
  const { out } = await timer(env, night);
  assert.equal(out.retired, 5);
  for (const id of gone) assert.deepEqual(staging(env, id), { state: 'skipped', reason: NO_USABLE_SESSION, activity_id: null });
  assert.deepEqual(picked(env), [good, dayInSf]);
  assert.deepEqual(out.modelShare, { san_francisco: 2, watford: 0, london: 0 });
});

test('records past the retire budget still take no slot', { skip }, async () => {
  const env = makeEnv({ now: NOW });
  for (let k = 0; k < 200; k += 1) ready(env, 'eventbrite', `p-${k}`, { title: `Past ${k}`, sessions: live(at(-30)) });
  const good = ready(env, 'eventbrite', 'good');
  const { out } = await timer(env, night);
  assert.equal(out.retired, CATCH_UP.night.discovery.retire / 2);
  assert.deepEqual(picked(env), [good]);
});

// ---- Repeat dates ----

test('recurring is set on the date-per-item sources and never on an open listing', () => {
  for (const s of SOURCES) if (rankOf(s.id) === 0) assert.notEqual(s.recurring, true, s.id);
  for (const id of ['sfpl', 'foopee', '19hz', 'funcheap', 'cityguides', 'presidio', 'dnalounge', 'vortex', 'thames21', 'thehorn', 'independent', 'castro']) assert.equal(SOURCE_BY_ID.get(id).recurring, true, id);
});

test('a repeat date joins the source\'s own activity first, else a hand-made one, as a non-owner', { skip }, async () => {
  const env = makeEnv({ now: NOW });
  stored(env, 100, { title: 'Campfire Talk' });
  stored(env, 101, { title: 'campfire talk', by: 'cityguides' });
  stored(env, 102, { title: 'Morning Walk' });
  stored(env, 103, { title: 'Owned Elsewhere', by: 'sfpl' });
  stored(env, 104, { title: 'Other City', city: 'london' });
  const own = ready(env, 'cityguides', 'own', { sessions: live(at(96)) });
  const hand = ready(env, 'cityguides', 'hand', { title: 'MORNING WALK', sessions: live(at(96)) });
  const elsewhere = ready(env, 'cityguides', 'elsewhere', { title: 'Owned Elsewhere' });
  const city = ready(env, 'cityguides', 'city', { title: 'Other City' });
  const open = ready(env, 'eventbrite', 'open', { title: 'Morning Walk', sessions: live(at(97)) });
  const deps = await timerDeps(env);
  assert.equal(await joinRepeats(deps, 1000), 2);
  assert.equal(await applyUpdates(deps), 2);
  assert.equal(staging(env, own).activity_id, 101);
  assert.equal(staging(env, hand).activity_id, 102);
  assert.deepEqual([item(env, 'own'), item(env, 'hand')], [{ activity_id: 101, owner: 0 }, { activity_id: 102, owner: 0 }]);
  assert.deepEqual(sessions(env, 101).map((s) => s[0]), [at(72), at(96)]);
  for (const id of [elsewhere, city, open]) assert.deepEqual(staging(env, id), { state: 'ready', reason: null, activity_id: null });
});

test('one cancelled or sold-out date does not take a repeating activity down; all dates called off does', { skip }, async () => {
  const env = makeEnv({ now: NOW });
  stored(env, 100, { starts: [at(72), at(96)], by: 'cityguides' });
  ready(env, 'cityguides', 'own-100', { activity: 100, owner: 1, sessions: [withStatus(at(72), 'cancelled')] });
  ready(env, 'cityguides', 'sold', { sessions: [withStatus(at(120), 'sold_out')] });
  await timer(env, night);
  assert.equal(activity(env, 100).status, 'live');
  assert.deepEqual(sessions(env, 100), [[at(72), 'cancelled'], [at(96), 'live'], [at(120), 'sold_out']]);
  ready(env, 'cityguides', 'second', { activity: 100, sessions: [withStatus(at(96), 'cancelled')] });
  await applyUpdates(await timerDeps(env));
  assert.equal(activity(env, 100).status, 'sold_out');
});

test('a venue\'s cancelled date counts on a hand-made activity; the same from Eventbrite changes nothing', { skip }, async () => {
  const env = makeEnv({ now: NOW });
  const dates = [at(72), at(96), at(120)];
  stored(env, 100, { starts: dates });
  ready(env, 'eventbrite', 'copy', { activity: 100, sessions: dates.map((d) => withStatus(d, 'cancelled')) });
  await applyUpdates(await timerDeps(env));
  assert.equal(activity(env, 100).status, 'live');
  assert.deepEqual(sessions(env, 100), dates.map((d) => [d, 'live']));

  ready(env, 'arcola', 'venue', { activity: 100, title: 'Another Title', price: { cents: 500, text: '$5' }, sessions: [withStatus(dates[1], 'cancelled')] });
  await applyUpdates(await timerDeps(env));
  assert.deepEqual(sessions(env, 100), [[dates[0], 'live'], [dates[1], 'cancelled'], [dates[2], 'live']]);
  const a = activity(env, 100);
  assert.deepEqual([a.status, a.title, a.link, a.held_on], ['live', 'Campfire Talk', 'https://example.com/old', null]);
  assert.deepEqual(item(env, 'venue'), { activity_id: 100, owner: 0 });

  ready(env, 'arcola', 'venue', { activity: 100, sessions: dates.map((d) => withStatus(d, 'cancelled')) });
  await applyUpdates(await timerDeps(env));
  assert.equal(activity(env, 100).status, 'cancelled');
});

test('the late merge keeps the hand-made one, else a recommended one, else the oldest; it is safe to run twice and makes no chain', { skip }, async () => {
  const env = makeEnv({ now: NOW });
  // Hand-made 200, copies 100 and 101. 99 was merged into 100 before.
  stored(env, 99, { starts: [at(24)] });
  stored(env, 100, { starts: [at(72)], by: 'cityguides' });
  stored(env, 101, { starts: [at(72), at(96)], by: 'cityguides', card: 'card/101' });
  stored(env, 200, { starts: [at(72)] });
  env.d1.db.exec('UPDATE activities SET merged_into_id = 100 WHERE id = 99');
  const wait = ready(env, 'cityguides', 'own-101', { activity: 101, owner: 1, sessions: live(at(96)) });
  // Recommended 111, and the oldest 120.
  for (const id of [110, 111, 112]) stored(env, id, { title: 'Walk', starts: [at(id)], by: 'sfpl' });
  recommend(env, 111);
  for (const id of [120, 121]) stored(env, id, { title: 'Tour', starts: [at(id)], by: 'sfpl' });
  // Not merged: another place, another source, and an open listing.
  stored(env, 130, { title: 'Tour', place: 'Elsewhere', by: 'sfpl' });
  stored(env, 131, { title: 'Tour', by: 'funcheap' });
  stored(env, 132, { title: 'Party', by: 'eventbrite' });
  stored(env, 133, { title: 'Party', by: 'eventbrite' });
  const n = env.d1.count('activities');

  assert.equal(await mergeRepeats(await timerDeps(env), 10000), 5);
  const into = () => Object.fromEntries(env.d1.rows('SELECT id, merged_into_id AS m FROM activities WHERE merged_into_id IS NOT NULL ORDER BY id').map((r) => [r.id, r.m]));
  const merged = { 99: 200, 100: 200, 101: 200, 110: 111, 112: 111, 121: 120 };
  assert.deepEqual(into(), merged);
  assert.equal(env.d1.count('activities'), n);
  assert.equal(env.d1.count('activities', 'merged_into_id IN (SELECT id FROM activities WHERE merged_into_id IS NOT NULL)'), 0);
  assert.deepEqual(sessions(env, 200).map((s) => s[0]), [at(72), at(96)]);
  assert.deepEqual(sessions(env, 111).map((s) => s[0]), [at(110), at(111), at(112)]);
  assert.deepEqual([item(env, 'own-101'), item(env, 'own-111'), item(env, 'own-112')], [{ activity_id: 200, owner: 0 }, { activity_id: 111, owner: 1 }, { activity_id: 111, owner: 0 }]);
  assert.equal(staging(env, wait).activity_id, 200);

  const before = env.d1.calls?.length;
  assert.equal(await mergeRepeats(await timerDeps(env), 10000), 0);
  assert.deepEqual(into(), merged);
  assert.ok(before === undefined || env.d1.calls.length - before <= 3);

  // The clean-up deletes the copies' cards, the drawn one from KV too.
  env.cards.map.set('card/101', 'x');
  await cleanup(await timerDeps(env));
  assert.equal(env.cards.map.has('card/101'), false);
  assert.equal(env.d1.count('collector_cards', 'activity_id IN (SELECT id FROM activities WHERE merged_into_id IS NOT NULL)'), 0);
});

test('the merge and the join stop at their budget of rows and go on the next night', { skip }, async () => {
  const env = makeEnv({ now: NOW });
  for (let k = 0; k < 40; k += 1) stored(env, 100 + k, { starts: [at(48 + k)], by: 'cityguides' });
  const deps = () => timerDeps(env);
  assert.equal(await mergeRepeats(await deps(), 110), 10);
  assert.equal(await mergeRepeats(await deps(), 10000), 29);
  for (let k = 0; k < 30; k += 1) ready(env, 'cityguides', `d-${k}`, { sessions: live(at(200 + k)) });
  assert.equal(await joinRepeats(await deps(), 100), 10);
  assert.equal(await joinRepeats(await deps(), 10000), 20);
  assert.equal(await retireUnusable(await deps(), 10000), 0);
  assert.equal(await applyUpdates(await deps()), 30);
  assert.equal(sessions(env, 100).length, 70);
});

// ---- Updates ----

test('a moved event loses its old time and takes the new link, title and place, recurring source or not; a shared one or a cut list keeps its dates', { skip }, async () => {
  const env = makeEnv({ now: NOW });
  const facts = { title: 'New Title', place: { name: 'New Hall', address: '9 New St, San Francisco', lat: 37.7, lon: -122.4 }, link: 'https://example.com/new', sessions: live(at(80)) };
  for (const [id, source] of [[100, 'alamo'], [101, 'alamo'], [102, 'cityguides'], [103, 'alamo']]) {
    stored(env, id, { title: `Film ${id}`, starts: [at(-48), at(72)], by: source, card: `card/sf${id}` });
    ready(env, source, `own-${id}`, { activity: id, owner: 1, ...facts });
  }
  ready(env, 'eventbrite', 'copy-101', { activity: 101, state: 'merged' });
  ready(env, 'alamo', 'own-103', { activity: 103, owner: 1, ...facts, sessions: Array.from({ length: 60 }, (_, k) => live(at(100 + k))[0]) });
  env.cards.map.set('card/sf100', 'old card');
  env.cards.map.set('card/sf101', 'one date');
  await applyUpdates(await timerDeps(env));
  assert.deepEqual([env.cards.map.has('card/sf100'), env.cards.map.has('card/sf101')], [false, false], 'the old cards leave KV');
  assert.deepEqual(sessions(env, 100), [[at(-48), 'live'], [at(72), 'cancelled'], [at(80), 'live']]);
  const a = activity(env, 100);
  assert.deepEqual([a.status, a.title, a.place_name, a.address, a.link, a.latitude], ['live', 'New Title', 'New Hall', '9 New St, San Francisco', 'https://example.com/new', 37.7]);
  assert.equal(env.d1.rows('SELECT kv_key FROM collector_cards WHERE activity_id = 100')[0].kv_key, null, 'the card is drawn again');
  assert.equal(env.d1.rows('SELECT kv_key FROM collector_cards WHERE activity_id = 101')[0].kv_key, null, 'one date became several');
  assert.deepEqual(sessions(env, 102), [[at(-48), 'live'], [at(72), 'cancelled'], [at(80), 'live']]);
  assert.equal(activity(env, 102).title, 'New Title');
  for (const id of [101, 103]) assert.equal(sessions(env, id).find((s) => s[0] === at(72))[1], 'live', `activity ${id}`);
  assert.deepEqual([activity(env, 101).title, activity(env, 101).link], ['Film 101', 'https://example.com/old']);
});

test('a date that joins in the same night is not cancelled by the owner\'s list', { skip }, async () => {
  const env = makeEnv({ now: NOW });
  stored(env, 100, { starts: [at(72)], by: 'alamo' });
  ready(env, 'alamo', 'own-100', { activity: 100, owner: 1, sessions: live(at(80)) });
  ready(env, 'cityguides', 'join', { activity: 100, sessions: live(at(72)) });
  env.d1.db.exec(`UPDATE collector_items SET activity_id = NULL WHERE item_key = 'join'`);
  await applyUpdates(await timerDeps(env));
  assert.deepEqual(sessions(env, 100), [[at(72), 'live'], [at(80), 'live']]);
  assert.deepEqual(item(env, 'join'), { activity_id: 100, owner: 0 });
});

test('a copy adds no date beside the owner\'s, so the venue\'s cancel takes the activity down; Eventbrite adds none', { skip }, async () => {
  const env = makeEnv({ now: NOW });
  const near = (h, min) => new Date(Date.parse(at(h)) + min * 60000).toISOString().slice(0, 19) + 'Z';
  stored(env, 100, { starts: [at(72)], by: 'cityguides' });
  ready(env, 'cityguides', 'own-100', { activity: 100, owner: 1, sessions: [withStatus(at(72), 'cancelled')] });
  ready(env, 'eventbrite', 'copy-100', { activity: 100, sessions: live(near(72, -15), at(120)) });
  stored(env, 200, { starts: [at(72)], by: 'cityguides' });
  ready(env, 'alamo', 'copy-200', { activity: 200, sessions: live(near(72, 12), at(96)) });
  await applyUpdates(await timerDeps(env));
  assert.deepEqual(sessions(env, 100), [[at(72), 'cancelled']]);
  assert.equal(activity(env, 100).status, 'cancelled');
  assert.deepEqual(sessions(env, 200), [[at(72), 'live'], [at(96), 'live']]);
});

test('the title of an update follows only a curated source, never with a phone number; a new place with no point loses the old one', { skip }, async () => {
  const env = makeEnv({ now: NOW });
  const facts = (title) => ({ title, sessions: live(at(72)) });
  stored(env, 100, { title: 'Old Title', starts: [at(72)], by: 'eventbrite' });
  ready(env, 'eventbrite', 'own-100', { activity: 100, owner: 1, ...facts('Brand New Title') });
  stored(env, 101, { title: 'Old Title', starts: [at(72)], by: 'alamo' });
  ready(env, 'alamo', 'own-101', { activity: 101, owner: 1, ...facts('Call 415-555-0100 now') });
  env.d1.db.exec(`UPDATE collector_staging SET record = json_set(record, '$.titleContacts', json('true')) WHERE item_key = 'own-101'`);
  stored(env, 102, { starts: [at(72)], by: 'alamo' });
  ready(env, 'alamo', 'own-102', { activity: 102, owner: 1, place: { name: 'Unknown Hall', address: null, lat: null, lon: null } });
  await applyUpdates(await timerDeps(env));
  assert.equal(activity(env, 100).title, 'Old Title');
  assert.equal(activity(env, 101).title, 'Old Title');
  assert.deepEqual([activity(env, 102).place_name, activity(env, 102).latitude, activity(env, 102).longitude], ['Unknown Hall', null, null]);
});

test('listing rows with one link and one name become one record with every date; another name under that link is left out', { skip }, async () => {
  const env = makeEnv({ now: NOW });
  env.d1.db.exec(`INSERT INTO collector_sources (id, status) VALUES ('alamo', 'collected'); INSERT INTO collector_runs (id, source_id, started_at) VALUES (1, 'alamo', '${at(-1)}')`);
  const row = (title, h) => Object.assign(emptyItem(), {
    key: 'https://example.com/run', link: 'https://example.com/run', title, description: 'x', place: { ...PLACE }, sessions: live(at(h)), quotes: { title, time: 'TIME', place: PLACE.name, price: null },
  });
  await stageItems(await timerDeps(env), SOURCE_BY_ID.get('alamo'), { run_id: 1 }, 'https://example.com/', `Run Night Other TIME ${PLACE.name}`,
    [row('Run Night', 72), row('Run Night', 96), row('Other', 120)]);
  const [staged] = env.d1.rows('SELECT record FROM collector_staging');
  const record = JSON.parse(staged.record);
  assert.deepEqual([record.title, record.sessions.map((s) => s.start)], ['Run Night', [at(72), at(96)]]);
});

test('a changed record comes back from a skip that a new date or place can settle, and from no other', { skip }, async () => {
  const env = makeEnv({ now: NOW });
  const reasons = { a: NO_FUTURE_SESSION, b: NO_USABLE_SESSION, c: OUTSIDE_AREA, d: 'model: a business event', e: null };
  for (const [key, reason] of Object.entries(reasons)) ready(env, 'eventbrite', key, { state: 'skipped', reason });
  env.d1.db.exec(`INSERT INTO collector_sources (id, status) VALUES ('eventbrite', 'collected'); INSERT INTO collector_runs (id, source_id, started_at) VALUES (1, 'eventbrite', '${at(-1)}')`);
  const items = Object.keys(reasons).map((key) => Object.assign(emptyItem(), {
    key, link: `https://example.com/${key}`, title: 'Changed', description: 'x', place: { ...PLACE }, sessions: live(at(99)), quotes: { title: 'Changed', time: 'TIME', place: PLACE.name, price: null },
  }));
  await stageItems(await timerDeps(env), SOURCE_BY_ID.get('eventbrite'), { run_id: 1 }, 'https://example.com/', `Changed TIME ${PLACE.name}`, items);
  const got = Object.fromEntries(env.d1.rows('SELECT item_key, state, reason FROM collector_staging').map((r) => [r.item_key, [r.state, r.reason]]));
  assert.deepEqual(got, { a: ['staged', null], b: ['staged', null], c: ['staged', null], d: ['skipped', 'model: a business event'], e: ['skipped', null] });
});

// ---- Faults ----

test('a fault in the updates is reported and stops neither the slice nor the cards', { skip }, async () => {
  const env = makeEnv({ now: NOW });
  const good = ready(env, 'eventbrite', 'good');
  stored(env, 100, { title: 'Card', by: 'eventbrite' });
  env.d1.db.exec(`UPDATE collector_cards SET photo = 'https://example.com/p.jpg'`);
  env.d1.beforeEach = (sql) => {
    if (/INSERT OR IGNORE INTO sessions/.test(sql)) throw new Error('D1_ERROR: bad row');
  };
  const out = await runTimer(await timerDeps(env), NIGHT_CRON);
  assert.match(out.updates, /^failed: .*bad row/);
  assert.deepEqual(picked(env), [good]);
  assert.equal(out.cards, 1);
});

test('one session the table refuses does not stop the other records', { skip }, async () => {
  const env = makeEnv({ now: NOW });
  stored(env, 100, { title: 'A', by: 'cityguides' });
  stored(env, 101, { title: 'B', by: 'cityguides' });
  ready(env, 'cityguides', 'own-100', { activity: 100, owner: 1, title: 'A', sessions: [{ start: at(90), day: null, end: at(80), status: 'live' }] });
  ready(env, 'cityguides', 'own-101', { activity: 101, owner: 1, title: 'B', sessions: live(at(90)) });
  assert.equal(await applyUpdates(await timerDeps(env)), 2);
  assert.equal(sessions(env, 100).length, 1);
  assert.equal(sessions(env, 101).length, 2);
});

test('a record whose write to live fails for good is failed, and no later night picks it', { skip }, async () => {
  const env = makeEnv({ now: NOW });
  env.d1.db.exec(`INSERT INTO settings (id, active_embedding_version) VALUES (1, 'qwen3-embedding-0.6b-d512/texts-v1') ON CONFLICT (id) DO UPDATE SET active_embedding_version = excluded.active_embedding_version`);
  const id = ready(env, 'eventbrite', 'bad', { title: 'Loud Band' });
  const db = new Db(env.d1);
  const [job] = await addJobs(db, { sourceId: 'eventbrite', nowMs: env.nowMs }, [{ step: 'model', target: String(id) }]);
  env.d1.db.exec(`UPDATE collector_jobs SET state = 'sent', attempts = 2 WHERE id = ${job.id}`);
  env.d1.beforeEach = (sql) => {
    if (/INSERT INTO activity_vectors/.test(sql)) throw new Error('D1_ERROR: constraint failed');
  };
  assert.equal((await runJob({ ...env, db }, job.id)).outcome, 'failed');
  env.d1.beforeEach = () => {};
  assert.equal(staging(env, id).state, 'failed');
  assert.match(staging(env, id).reason, /constraint failed/);
  assert.equal((await timer(env, night)).out.models, 0);
});

test('an open listing\'s dates with one title and place each take a slot the same night', { skip }, async () => {
  const env = makeEnv({ now: NOW });
  const place = { name: 'The Blue Room', address: '1 Example St, London', lat: 51.5, lon: -0.12 };
  const first = ready(env, 'eventbrite-london', 'e1', { title: 'Salsa Night', place, sessions: live(at(48)) });
  const second = ready(env, 'eventbrite-london', 'e2', { title: 'Salsa Night', place, sessions: live(at(72)) });
  await timer(env, night);
  assert.deepEqual(picked(env), [first, second]);
});


// ---- The merge lookup and the run check ----

test('the merge lookup finds its twin among hundreds of events that start at the same moment', { skip }, async () => {
  const env = makeEnv({ now: NOW });
  const start = '2026-12-25T19:30:00Z';
  for (let k = 0; k < 400; k += 1) stored(env, 1000 + k, { title: `Pub Quiz ${k}`, place: `Pub ${k}`, city: k % 2 ? 'london' : 'watford', starts: [start] });
  stored(env, 5000, { title: 'Winter Jazz Quartet', place: 'The Blue Room', city: 'london', starts: [start] });
  const found = await findMerge(new Db(env.d1), recordOf('eventbrite-london', 'x', { title: 'The Winter Jazz Quartet', place: { name: 'The Blue Room', lat: null, lon: null }, sessions: live(start) }));
  assert.equal(found?.id, 5000);
});

test('the merge lookup reads a title with no usable words without a fault', { skip }, async () => {
  const env = makeEnv({ now: NOW });
  const start = '2026-12-25T19:30:00Z';
  stored(env, 5000, { title: '冬のジャズ', place: 'The Blue Room', city: 'london', starts: [start] });
  const found = await findMerge(new Db(env.d1), recordOf('eventbrite-london', 'x', { title: '冬のジャズ', place: { name: 'The Blue Room', lat: null, lon: null }, sessions: live(start) }));
  assert.equal(found, null);
});

test('a lower count is accepted as the new level after three alike runs with a good share', () => {
  const source = SOURCE_BY_ID.get('sfpl');
  const run = (items, filled = items) => ({ item_count: items, filled_count: filled });
  const before = (...counts) => counts.map((items) => ({ items, share: 1 }));
  assert.equal(judge(source, run(40), 100).passed, false);
  assert.equal(judge(source, run(40), 100, before(42)).passed, false);
  assert.equal(judge(source, run(40), 100, before(42, 41)).passed, true);
  assert.match(judge(source, run(40), 100, before(42, 41)).reason, /new level after 3 runs/);
  assert.equal(judge(source, run(40), 100, before(42, 10)).passed, false, 'counts that differ');
  assert.equal(judge(source, run(40), 100, [{ items: 42, share: 1 }, { items: 41, share: 0.1 }]).passed, false, 'a poor share before');
  assert.equal(judge(source, run(40, 4), 100, before(42, 41)).passed, false, 'a poor share now');
  assert.equal(judge(source, run(0), 100, before(0, 0)).passed, false, 'nothing found');
});

// ---- The 10:00 slice and the query limit ----

test('the 10:00 timer uses the neurons the night left, within the same caps, and sends no record twice', { skip }, async () => {
  const env = makeEnv({ now: NOW });
  for (let k = 0; k < 6; k += 1) ready(env, 'eventbrite', `n-${k}`, { title: `Night ${k}` });
  leaveNeurons(env, '2026-12-22', 10);
  assert.equal((await timer(env, night)).out.models, 6);
  // None of the 6 has run yet. 8 more records are ready at 10:00, and the day has room for 4 of them.
  for (let k = 0; k < 8; k += 1) ready(env, 'eventbrite', `m-${k}`, { title: `Morning ${k}` });
  env.nowMs = Date.parse('2026-12-22T10:00:00Z');
  env.d1.db.exec(`UPDATE collector_state SET last_discovery_on = '2026-12-22'`);
  assert.equal((await timer(env, morning)).out.models, 4);
  assert.equal(new Set(env.queue.sent.map((m) => m.body.id)).size, env.queue.sent.length);
  assert.equal(new Set(picked(env)).size, 10);
  env.d1.db.exec(`UPDATE collector_usage SET used = ${CAPS.neurons} WHERE counter = 'neurons'`);
  assert.match((await timer(env, morning)).out.slice, /no neurons/);
});

test('the fullest night and the fullest discovery morning stay inside the query limit', { skip }, async () => {
  const env = makeEnv({ now: NOW });
  const fill = (tag) => {
    for (const [i, s] of SOURCES.entries()) for (let k = 0; k < 4; k += 1) ready(env, s.id, `${tag}-${s.id}-${k}`, { title: `${tag} ${i} ${k % 2}`, sessions: live(at(30 + k * 24)) });
    ready(env, 'eventbrite', `${tag}-past`, { title: 'Past', sessions: live(at(-30)) });
  };
  fill('one');
  for (let k = 0; k < 5; k += 1) stored(env, 100 + k, { starts: [at(48 + k)], by: 'cityguides', card: `card/${k}` });
  env.d1.db.exec(`UPDATE collector_cards SET photo = 'https://example.com/p.jpg'; UPDATE collector_cards SET kv_key = NULL WHERE activity_id = 100`);
  ready(env, 'cityguides', 'join', { sessions: live(at(300)) });
  const stale = (source, days) => env.d1.db.prepare(`INSERT INTO collector_runs (source_id, started_at, item_count, filled_count) VALUES (?, ?, 5, 5) RETURNING id`).get(source, at(-24 * days)).id;
  for (const s of ['sfpl', 'funcheap', 'arcola']) {
    env.d1.db.prepare(`INSERT INTO collector_sources (id, status) VALUES (?, 'found')`).run(s);
    const id = stale(s, 2);
    env.d1.db.prepare(`INSERT INTO collector_jobs (run_id, source_id, step, target, state, created_at) VALUES (?, ?, 'item', ?, 'waiting', ?)`).run(id, s, `https://${s}.example.com/x`, at(-48));
  }
  // A run of the last day with a page left waiting, for the resend, and the alert email switched on.
  env.d1.db.exec(`INSERT INTO collector_sources (id, status) VALUES ('alamo', 'found'); INSERT INTO collector_runs (id, source_id, started_at) VALUES (900, 'alamo', '${at(-2)}');
    INSERT INTO collector_jobs (run_id, source_id, step, target, state, created_at) VALUES (900, 'alamo', 'item', 'https://drafthouse.com/x', 'waiting', '${at(-2)}')`);
  env.mail = { from: 'a@example.com', to: 'b@example.com', send: async () => {} };
  env.log.list = async () => ({ keys: [], list_complete: true });
  const first = await timer(env, night);
  assert.equal(first.out.resent, 1);
  assert.ok(first.queries <= QUERY_LIMIT, `night: ${first.queries} queries`);
  assert.ok(first.out.models > 0 && first.out.cards > 0, JSON.stringify(first.out));
  // The merge gives its queries to the other steps on a night this full.
  assert.equal(first.out.merged, 'no D1 queries left');
  for (const key of ['joined', 'retired', 'updates']) assert.equal(typeof first.out[key], 'number', key);

  fill('two');
  env.d1.db.exec(`UPDATE collector_jobs SET state = 'done' WHERE state = 'sent'`);
  env.nowMs = Date.parse('2026-12-22T10:00:00Z');
  const second = await timer(env, morning);
  assert.equal(typeof second.out.discovery, 'object');
  assert.ok(second.queries <= QUERY_LIMIT, `morning: ${second.queries} queries`);
  assert.ok(second.out.models > 0, JSON.stringify(second.out));

  // The next night closes no run, so the copies merge.
  env.d1.db.exec(`UPDATE collector_jobs SET state = 'done' WHERE state = 'sent'; UPDATE collector_runs SET result = 'passed'`);
  env.nowMs = Date.parse('2026-12-23T00:30:00Z');
  const third = await timer(env, night);
  assert.ok(third.queries <= QUERY_LIMIT, `second night: ${third.queries} queries`);
  assert.equal(third.out.merged, 4);
});

// Marks an activity as offered to someone.
function recommend(env, activityId) {
  const person = `u_${'0'.repeat(32)}`;
  env.d1.db.prepare(`INSERT INTO people (id, city) VALUES (?, 'san_francisco')`).run(person);
  const request = env.d1.db.prepare(`INSERT INTO requests (person_id, reason, received_at, inputs, local_day, time_zone, result)
    VALUES (?, 'daily', ?, '{}', '2026-12-20', 'America/Los_Angeles', 'pick')`).run(person, at(-48));
  env.d1.db.prepare(`INSERT INTO recommendations (request_id, person_id, reason, local_day, activity_id, created_at) VALUES (?, ?, 'daily', '2026-12-20', ?, ?)`)
    .run(request.lastInsertRowid, person, activityId, at(-48));
}
