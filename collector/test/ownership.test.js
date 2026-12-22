// Which item may change a stored activity. Only the item that owns it (created it, or took it over from a less
// trusted source) sets its status, price and session statuses, or holds it back. A copy merged into another record,
// such as an event someone posts on a listing site, may add sessions and fill empty facts only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sqliteAvailable } from '../../worker/test/support/fake-d1.js';
import { stageItems } from '../src/pages.js';
import { SOURCE_BY_ID, rankOf } from '../src/sources.js';
import { addJobs } from '../src/jobs.js';
import { runJob } from '../src/consumer.js';
import { applyUpdates } from '../src/golive.js';
import { holdBack } from '../src/cleanup.js';
import { Db } from '../src/db.js';
import { emptyItem } from '../src/parse/common.js';
import { makeEnv, timerDeps } from './support.js';

const skip = !sqliteAvailable;
const DAY = 86400000;
const PLACE = { name: 'Example Tavern', address: '100 Example St, San Francisco', lat: 37.7719, lon: -122.4371 };
const TUE = '2026-12-23T04:00:00Z';

let runs = 0;
// Reads one item from a source, as a page job would, and makes it ready.
async function read(env, sourceId, { key, title = 'Tuesday Trivia Night', sessions = [[TUE, 'live']], price = null, link = key, photo = null }) {
  const source = SOURCE_BY_ID.get(sourceId);
  runs += 1;
  env.d1.db.prepare(`INSERT OR IGNORE INTO collector_sources (id, status, last_good_at) VALUES (?, 'collected', ?)`).run(sourceId, new Date(env.nowMs).toISOString().replace(/\.\d+Z$/, 'Z'));
  env.d1.db.prepare(`INSERT INTO collector_runs (id, source_id, started_at) VALUES (?, ?, ?)`).run(runs, sourceId, `2026-12-01T00:00:${String(runs).padStart(2, '0')}Z`);
  const item = emptyItem();
  Object.assign(item, { key, link, title, description: 'Trivia in teams.', price, photo });
  item.place = { ...PLACE };
  item.sessions = sessions.map(([start, status]) => ({ start, day: null, end: null, status }));
  item.quotes = { title, time: 'TIME', place: PLACE.name, price: price ? 'PRICE' : null };
  const deps = await timerDeps(env);
  await stageItems(deps, source, { run_id: runs }, link, `${title} TIME ${PLACE.name} PRICE`, [item]);
  env.d1.db.exec(`UPDATE collector_staging SET state = 'ready' WHERE state = 'staged'`);
  return env.d1.rows('SELECT id, activity_id FROM collector_staging WHERE source_id = ? AND item_key = ?', sourceId, key)[0];
}

async function modelRun(env, stagingId) {
  const db = new Db(env.d1);
  const [job] = await addJobs(db, { sourceId: 'x', nowMs: env.nowMs }, [{ step: 'model', target: String(stagingId) }]);
  env.d1.db.exec(`UPDATE collector_jobs SET state = 'sent' WHERE id = ${job.id}`);
  return runJob({ ...env, db }, job.id);
}

async function slice(env) {
  const deps = await timerDeps(env);
  const n = await applyUpdates(deps);
  await deps.usage.flush(deps.db);
  return n;
}

const activity = (env, id) => env.d1.rows('SELECT status, price_amount, price_text, link, held_on FROM activities WHERE id = ?', id)[0];
const sessions = (env, id) => env.d1.rows('SELECT starts_at, status FROM sessions WHERE activity_id = ? ORDER BY starts_at', id);
const items = (env) => env.d1.rows('SELECT source_id, activity_id, owner FROM collector_items ORDER BY source_id');

function handMade(env, { price = 1000 } = {}) {
  env.d1.db.exec(`INSERT INTO activities (id, public_id, city, title, place_name, latitude, longitude, link, currency, status, price_amount, price_text)
    VALUES (100, 'sf0001', 'san_francisco', 'Tuesday Trivia Night', 'Example Tavern', 37.7719, -122.4371, 'https://example.com/tavern', 'USD', 'live',
      ${price === null ? 'NULL' : price}, ${price === null ? 'NULL' : `'$${price / 100}'`})`);
  env.d1.db.exec(`INSERT INTO sessions (activity_id, starts_at) VALUES (100, '${TUE}'), (100, '2026-12-30T04:00:00Z')`);
}

test('a copy merged into a hand-made record cannot change its status, price or sessions, nor hold it back', { skip }, async () => {
  const env = makeEnv({ now: '2026-12-14T00:30:00Z' });
  handMade(env);
  const copy = 'https://www.eventbrite.com/e/trivia-copy-1';
  const first = await read(env, 'eventbrite', { key: copy, price: { cents: 1000, text: '$10' } });
  assert.equal((await modelRun(env, first.id)).outcome, 'merged');
  assert.deepEqual(items(env), [{ source_id: 'eventbrite', activity_id: 100, owner: 0 }]);

  // The copy is read again: sold out, free, and with one more night, which an open listing site cannot add.
  env.nowMs += DAY;
  await read(env, 'eventbrite', { key: copy, price: { cents: 0, text: 'Free' }, sessions: [[TUE, 'sold_out'], ['2027-01-06T04:00:00Z', 'sold_out']] });
  assert.equal(await slice(env), 1);
  assert.deepEqual(activity(env, 100), { status: 'live', price_amount: 1000, price_text: '$10', link: 'https://example.com/tavern', held_on: null });
  assert.deepEqual(sessions(env, 100), [
    { starts_at: TUE, status: null }, { starts_at: '2026-12-30T04:00:00Z', status: null },
  ]);

  // The copy is deleted and goes stale while other sources read well: the hand-made record stays.
  env.nowMs += 10 * DAY;
  env.d1.db.prepare(`UPDATE collector_sources SET last_good_at = ?`).run(new Date(env.nowMs).toISOString().replace(/\.\d+Z$/, 'Z'));
  const hold = await holdBack(await timerDeps(env));
  assert.equal(hold.held, 0);
  assert.equal(activity(env, 100).held_on, null);
});

test('a merged copy fills a price the record lacks, and nothing else', { skip }, async () => {
  const env = makeEnv({ now: '2026-12-14T00:30:00Z' });
  handMade(env, { price: null });
  const copy = 'https://www.eventbrite.com/e/trivia-copy-2';
  const first = await read(env, 'eventbrite', { key: copy });
  await modelRun(env, first.id);
  env.nowMs += DAY;
  await read(env, 'eventbrite', { key: copy, price: { cents: 1500, text: '$15' }, sessions: [[TUE, 'cancelled']] });
  await slice(env);
  assert.deepEqual(activity(env, 100), { status: 'live', price_amount: 1500, price_text: '$15', link: 'https://example.com/tavern', held_on: null });
  assert.equal(sessions(env, 100)[0].status, null);
});

test('an activity the collector created still follows its own item, and is held when that goes stale', { skip }, async () => {
  const env = makeEnv({ now: '2026-12-14T00:30:00Z' });
  env.d1.db.exec(`INSERT INTO activities (id, public_id, city, title, place_name, currency, status, price_amount, price_text)
    VALUES (200, 'sfc0000000001', 'san_francisco', 'Example Goth Night', 'Example Lounge', 'USD', 'live', 500, '$5')`);
  env.d1.db.exec(`INSERT INTO sessions (activity_id, starts_at, status) VALUES (200, '${TUE}', 'live')`);
  const key = 'dna-1';
  await read(env, 'dnalounge', { key, title: 'Example Goth Night', price: { cents: 500, text: '$5' } });
  env.d1.db.exec(`UPDATE collector_items SET activity_id = 200, owner = 1`);
  env.nowMs += DAY;
  const row = await read(env, 'dnalounge', { key, title: 'Example Goth Night', price: { cents: 800, text: '$8' }, sessions: [[TUE, 'sold_out']] });
  assert.equal(row.activity_id, 200);
  await slice(env);
  assert.deepEqual(activity(env, 200), { status: 'sold_out', price_amount: 800, price_text: '$8', link: null, held_on: null });
  assert.deepEqual(sessions(env, 200), [{ starts_at: TUE, status: 'sold_out' }]);
  // Its item goes stale while another source reads well.
  env.nowMs += 10 * DAY;
  env.d1.db.prepare(`INSERT INTO collector_sources (id, status, last_good_at) VALUES ('19hz', 'collected', ?)`).run(new Date(env.nowMs).toISOString().replace(/\.\d+Z$/, 'Z'));
  const hold = await holdBack(await timerDeps(env));
  assert.equal(hold.held, 1);
  assert.notEqual(activity(env, 200).held_on, null);
});

test('the venue\'s own source takes over an event a listing site created; a listing copy never takes over', { skip }, async () => {
  assert.ok(rankOf('dnalounge') > rankOf('foopee') && rankOf('foopee') > rankOf('eventbrite'));
  assert.equal(rankOf('eventbrite'), 0);
  const env = makeEnv({ now: '2026-12-14T00:30:00Z' });
  // A listing copy owns activity 300, with a drawn card.
  env.d1.db.exec(`INSERT INTO activities (id, public_id, city, title, place_name, latitude, longitude, link, currency, status, price_amount, price_text)
    VALUES (300, 'sfc0000000300', 'san_francisco', 'Tuesday Trivia Night', 'Example Tavern', 37.7719, -122.4371, 'https://www.eventbrite.com/e/copy', 'USD', 'sold_out', 0, 'Free')`);
  env.d1.db.exec(`INSERT INTO sessions (activity_id, starts_at, status) VALUES (300, '${TUE}', 'sold_out')`);
  env.d1.db.exec(`INSERT INTO collector_cards (activity_id, scene, kv_key, photo, updated_at) VALUES (300, 'social', 'card/sfc0000000300-0000abcd', 'https://example.com/copy.jpg', '2026-12-13T00:00:00Z')`);
  await env.cards.put('card/sfc0000000300-0000abcd', 'x');
  await read(env, 'eventbrite', { key: 'evt-copy', link: 'https://www.eventbrite.com/e/copy' });
  env.d1.db.exec(`UPDATE collector_items SET activity_id = 300, owner = 1 WHERE source_id = 'eventbrite'`);

  // The venue's own feed (rank 2) reads the same event and takes it over from Eventbrite (rank 0).
  const venue = await read(env, 'dnalounge', { key: 'venue-1', link: 'https://example.com/tavern/trivia', price: { cents: 1200, text: '$12' }, photo: 'https://example.com/tavern/p.jpg' });
  const r = await modelRun(env, venue.id);
  assert.equal(r.outcome, 'took_over');
  assert.deepEqual(activity(env, 300), { status: 'live', price_amount: 1200, price_text: '$12', link: 'https://example.com/tavern/trivia', held_on: null });
  assert.deepEqual(sessions(env, 300), [{ starts_at: TUE, status: 'live' }]);
  assert.deepEqual(items(env), [{ source_id: 'dnalounge', activity_id: 300, owner: 1 }, { source_id: 'eventbrite', activity_id: 300, owner: 0 }]);
  assert.deepEqual(env.d1.rows('SELECT kv_key, photo FROM collector_cards'), [{ kv_key: null, photo: 'https://example.com/tavern/p.jpg' }]);
  assert.equal(env.cards.map.size, 0, 'the copy\'s card is deleted');

  // Now the Eventbrite copy says sold out and free again: it no longer owns the activity, so nothing changes.
  env.nowMs += DAY;
  await read(env, 'eventbrite', { key: 'evt-copy', link: 'https://www.eventbrite.com/e/copy', price: { cents: 0, text: 'Free' }, sessions: [[TUE, 'sold_out']] });
  await slice(env);
  assert.deepEqual(activity(env, 300), { status: 'live', price_amount: 1200, price_text: '$12', link: 'https://example.com/tavern/trivia', held_on: null });

  // Another listing copy (Eventbrite, rank 0) of the venue's event only merges.
  const other = await read(env, 'eventbrite', { key: 'https://www.eventbrite.com/e/trivia-copy-3' });
  assert.equal((await modelRun(env, other.id)).outcome, 'merged');
  assert.equal(items(env).find((i) => i.source_id === 'eventbrite').owner, 0);
});
