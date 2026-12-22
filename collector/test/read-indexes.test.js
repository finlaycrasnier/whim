// The collector's lookups in facts.js read only the rows they need (worker migration 0010). Each query ran as a full
// table scan before: 9,186 rows for the merge lookup, 5,689 for the venue lookup and 5,695 for the venue's sentiment
// median, each time a record was staged, which used up the collector's daily cap of rows read. These tests run the
// real functions on the full record set and ask SQLite for the plan of each statement they send.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sqliteAvailable } from '../../worker/test/support/fake-d1.js';
import { findMerge, sentimentFor, venueFromRegister } from '../src/facts.js';
import { Db } from '../src/db.js';
import { makeEnv } from './support.js';

const skip = !sqliteAvailable;

// A Db on the env's database that records the plan of every SELECT it sends, with the values it binds.
function planning(d1) {
  const plans = [];
  const prepare = d1.prepare.bind(d1);
  d1.prepare = (sql) => {
    const stmt = prepare(sql);
    if (!/^\s*SELECT/i.test(sql)) return stmt;
    return {
      bind(...values) {
        plans.push(d1.db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...values).map((r) => r.detail).join('\n'));
        return stmt.bind(...values);
      },
    };
  };
  return { db: new Db(d1), plans };
}

// What no plan may do: walk a whole table.
const scans = (plan) => plan.split('\n').filter((line) => /^SCAN (a|s|activities|sessions)\b/.test(line));

const record = (extra) => ({ source: 'foopee', title: 'x', place: { name: 'x', lat: null, lon: null }, sessions: [], ...extra });

test('a merge lookup for a timed record reads sessions through the starts_at index', { skip }, async () => {
  const env = makeEnv({ activities: true });
  const { db, plans } = planning(env.d1);
  const stored = env.d1.rows(
    `SELECT a.title, a.place_name, a.latitude, a.longitude, s.starts_at FROM sessions s JOIN activities a ON a.id = s.activity_id
     WHERE a.city = 'san_francisco' AND a.merged_into_id IS NULL AND a.latitude IS NOT NULL AND s.starts_at IS NOT NULL LIMIT 1`,
  )[0];
  const found = await findMerge(db, record({
    title: stored.title,
    place: { name: stored.place_name, lat: stored.latitude, lon: stored.longitude },
    sessions: [{ start: stored.starts_at }],
  }));
  assert.equal(found?.title, stored.title, 'the stored activity is still found');
  // foopee is a recurring source, so its own records at the venue are asked first, through the place index.
  assert.equal(plans.length, 2);
  assert.match(plans[0], /SEARCH a USING INDEX activities_place_city \(<expr>=\? AND city=\?\)/);
  assert.match(plans[1], /SEARCH s USING INDEX sessions_starts_at \(starts_at>\? AND starts_at<\?\)/);
  for (const plan of plans) assert.deepEqual(scans(plan), []);
});

test('a merge lookup for a day-only record reads sessions through the start_on index', { skip }, async () => {
  const env = makeEnv({ activities: true });
  const { db, plans } = planning(env.d1);
  const stored = env.d1.rows(
    `SELECT a.title, a.place_name, a.latitude, a.longitude, s.start_on FROM sessions s JOIN activities a ON a.id = s.activity_id
     WHERE a.city = 'watford' AND a.merged_into_id IS NULL AND a.latitude IS NOT NULL AND s.start_on IS NOT NULL LIMIT 1`,
  )[0];
  const found = await findMerge(db, record({
    source: 'radlett',
    title: stored.title,
    place: { name: stored.place_name, lat: stored.latitude, lon: stored.longitude },
    sessions: [{ day: stored.start_on }],
  }));
  assert.equal(found?.title, stored.title);
  assert.equal(plans.length, 1);
  assert.match(plans[0], /SEARCH s USING INDEX sessions_start_on \(start_on=\?\)/);
  assert.deepEqual(scans(plans[0]), []);
});

test('the venue register and the venue median find a venue through the place index', { skip }, async () => {
  const env = makeEnv({ activities: true });
  const { db, plans } = planning(env.d1);
  const stored = env.d1.rows(
    `SELECT city, place_name FROM activities WHERE city = 'london' AND place_name IS NOT NULL AND latitude IS NOT NULL AND merged_into_id IS NULL LIMIT 1`,
  )[0];
  // The name in other letters: both lookups match without regard to case.
  const name = stored.place_name.toUpperCase();
  const venue = await venueFromRegister(db, name, stored.city);
  assert.ok(Number.isFinite(venue?.lat), 'the register still finds the venue');
  await sentimentFor(db, { actId: null, organiserId: null, placeName: name, city: stored.city });
  // The register's query and the venue's median.
  assert.equal(plans.length, 2, 'no act or organiser lookup runs without an id');
  for (const plan of plans) {
    assert.match(plan, /SEARCH activities USING INDEX activities_place_city \(<expr>=\? AND city=\?\)/);
    assert.deepEqual(scans(plan), []);
  }
});

// The latest mark of an act or an organiser: an index seek that already holds the order, so no sort follows.
for (const [column, index, id] of [['act_id', 'activities_act_sentiment', 'actId'], ['organiser_id', 'activities_organiser_sentiment', 'organiserId']]) {
  test(`the sentiment lookup by ${column} reads one index entry and sorts nothing`, { skip }, async () => {
    const env = makeEnv({ activities: true });
    const { db, plans } = planning(env.d1);
    const stored = env.d1.rows(
      `SELECT ${column} AS id, sentiment_mark AS mark FROM activities WHERE ${column} IS NOT NULL AND sentiment_mark IS NOT NULL ORDER BY sentiment_on DESC LIMIT 1`,
    )[0];
    const got = await sentimentFor(db, { [id]: stored.id, placeName: null, city: 'san_francisco' });
    assert.equal(got.mark, stored.mark, 'the mark is the stored latest one');
    assert.match(got.reason, new RegExp(id === 'actId' ? 'the act' : 'the organiser'));
    // This lookup and the venue's, which runs in the same batch.
    assert.equal(plans.length, 2);
    const [plan] = plans;
    assert.match(plan, new RegExp(`SEARCH activities USING INDEX ${index} \\(${column}=\\?\\)`));
    assert.doesNotMatch(plan, /TEMP B-TREE/);
    assert.deepEqual(scans(plan), []);
  });
}

test('a record with neither act nor organiser asks only for its venue, and the marks fall back as before', { skip }, async () => {
  const env = makeEnv({ activities: true });
  const { db, plans } = planning(env.d1);
  assert.deepEqual(await sentimentFor(db, { placeName: 'No Such Place', city: 'london' }), { mark: 3, reason: 'no stored record of the act, organiser or venue; the middle mark' });
  assert.equal(plans.length, 1);
  assert.match(plans[0], /activities_place_city/);
  // An act with no stored mark falls to the organiser, then the venue.
  const unknown = await sentimentFor(db, { actId: 'act_nobody', organiserId: 'org_nobody', placeName: 'No Such Place', city: 'london' });
  assert.equal(unknown.mark, 3);
});
