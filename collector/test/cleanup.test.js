// The daily clean-up and the hold-back rule.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sqliteAvailable } from '../../worker/test/support/fake-d1.js';
import { cleanup, holdBack } from '../src/cleanup.js';
import { makeEnv, timerDeps } from './support.js';

const skip = !sqliteAvailable;
const NOW = '2026-12-20T10:00:00Z';

// Two collected activities, one from 19hz (seen today) and one from sfpl (seen 20 days ago), each owned by its item,
// and one hand-run activity the collector does not own.
function seed(env, { hzGood, sfplGood }) {
  const db = env.d1.db;
  db.exec(`INSERT INTO activities (id, public_id, city, title, currency) VALUES
    (1, 'sfc1', 'san_francisco', 'Club night', 'USD'), (2, 'sfc2', 'san_francisco', 'Library talk', 'USD'), (3, 'sf0001', 'san_francisco', 'Hand run', 'USD')`);
  db.exec(`INSERT INTO collector_sources (id, status, last_good_at) VALUES ('19hz', 'collected', ${hzGood ? `'2026-12-20T09:00:00Z'` : `'2026-11-01T09:00:00Z'`}),
    ('sfpl', 'held', ${sfplGood ? `'2026-12-19T09:00:00Z'` : `'2026-11-01T09:00:00Z'`})`);
  db.exec(`INSERT INTO collector_items (source_id, item_key, fingerprint, first_seen_at, last_seen_at, activity_id, owner) VALUES
    ('19hz', 'a', 'f', '2026-12-01T00:00:00Z', '2026-12-20T09:00:00Z', 1, 1),
    ('sfpl', 'b', 'f', '2026-11-01T00:00:00Z', '2026-11-30T09:00:00Z', 2, 1)`);
}

test('hold-back: a stale record is held while another source reads well', { skip }, async () => {
  const env = makeEnv({ now: NOW });
  seed(env, { hzGood: true, sfplGood: false });
  const r = await holdBack(await timerDeps(env));
  assert.deepEqual(r, { readingWell: 1, held: 1, cleared: 0 });
  assert.deepEqual(env.d1.rows('SELECT id, held_on FROM activities ORDER BY id'), [
    { id: 1, held_on: null }, { id: 2, held_on: '2026-12-20' }, { id: 3, held_on: null },
  ]);
});

test('hold-back: when no source reads well, every hold is cleared and records stay live until their dates', { skip }, async () => {
  const env = makeEnv({ now: NOW });
  seed(env, { hzGood: false, sfplGood: false });
  env.d1.db.exec(`UPDATE activities SET held_on = '2026-12-18' WHERE id IN (1, 2)`);
  const r = await holdBack(await timerDeps(env));
  assert.equal(r.readingWell, 0);
  assert.equal(env.d1.count('activities', 'held_on IS NOT NULL'), 0);
});

test('hold-back: a held record seen again is released', { skip }, async () => {
  const env = makeEnv({ now: NOW });
  seed(env, { hzGood: true, sfplGood: true });
  env.d1.db.exec(`UPDATE activities SET held_on = '2026-12-18' WHERE id = 2`);
  env.d1.db.exec(`UPDATE collector_items SET last_seen_at = '2026-12-19T09:00:00Z' WHERE item_key = 'b'`);
  const r = await holdBack(await timerDeps(env));
  assert.equal(r.cleared, 1);
  assert.equal(env.d1.count('activities', 'held_on IS NOT NULL'), 0);
});

test('hold-back: a daily item whose page is skipped as read lately stays live, and is held once truly stale', { skip }, async () => {
  const env = makeEnv({ now: NOW });
  seed(env, { hzGood: true, sfplGood: true });
  env.d1.db.exec(`INSERT INTO activities (id, public_id, city, title, currency) VALUES
    (4, 'sfc4', 'san_francisco', 'Street fair', 'USD'), (5, 'sfc5', 'san_francisco', 'Gone fair', 'USD')`);
  // Read 5 days ago, its event 3 weeks away: the page job has skipped its item page since (SEEN_DAYS).
  env.d1.db.exec(`INSERT INTO collector_items (source_id, item_key, fingerprint, first_seen_at, last_seen_at, next_start_at, activity_id, owner) VALUES
    ('funcheap', 'https://example.org/fair', 'f', '2026-12-15T09:00:00Z', '2026-12-15T09:00:00Z', '2027-01-10T20:00:00Z', 4, 1),
    ('funcheap', 'https://example.org/gone', 'f', '2026-12-01T09:00:00Z', '2026-12-10T09:00:00Z', '2027-01-10T20:00:00Z', 5, 1)`);
  await holdBack(await timerDeps(env));
  assert.deepEqual(env.d1.rows('SELECT id, held_on FROM activities WHERE id IN (4, 5) ORDER BY id'), [
    { id: 4, held_on: null }, { id: 5, held_on: '2026-12-20' },
  ]);
});

test('clean-up: marks passed sessions, drops old cards and old jobs, keeps the rest', { skip }, async () => {
  const env = makeEnv({ now: NOW });
  const db = env.d1.db;
  db.exec(`INSERT INTO activities (id, public_id, city, title, currency) VALUES (1, 'sfc1', 'san_francisco', 'Past', 'USD'), (2, 'sfc2', 'san_francisco', 'Coming', 'USD')`);
  db.exec(`INSERT INTO sessions (activity_id, starts_at) VALUES (1, '2026-12-19T04:00:00Z'), (2, '2026-12-27T04:00:00Z')`);
  db.exec(`INSERT INTO sessions (activity_id, start_on) VALUES (2, '2026-12-19')`);
  db.exec(`INSERT INTO collector_cards (activity_id, scene, kv_key, updated_at) VALUES
    (1, 'gig', 'card/sfc1-0000aaaa', '2026-12-01T00:00:00Z'), (2, 'dj', 'card/sfc2-0000bbbb', '2026-12-20T00:00:00Z')`);
  await env.cards.put('card/sfc1-0000aaaa', 'x');
  await env.cards.put('card/sfc2-0000bbbb', 'y');
  db.exec(`INSERT INTO collector_jobs (source_id, step, target, state, created_at) VALUES
    ('foopee', 'list', 'http://a/', 'done', '2026-12-01T00:00:00Z'), ('foopee', 'list', 'http://b/', 'done', '2026-12-19T00:00:00Z'),
    ('foopee', 'list', 'http://c/', 'waiting', '2026-12-01T00:00:00Z')`);
  const deps = await timerDeps(env);
  const r = await cleanup(deps);
  assert.equal(r.past, 2);
  assert.deepEqual(env.d1.rows('SELECT activity_id, is_past FROM sessions ORDER BY id'), [
    { activity_id: 1, is_past: 1 }, { activity_id: 2, is_past: 0 }, { activity_id: 2, is_past: 1 },
  ]);
  assert.equal(r.cards, 1);
  assert.deepEqual([...env.cards.map.keys()], ['card/sfc2-0000bbbb']);
  assert.deepEqual(env.d1.rows('SELECT activity_id FROM collector_cards'), [{ activity_id: 2 }]);
  assert.equal(r.jobs, 1);
  assert.equal(env.d1.count('collector_jobs'), 2, 'recent and waiting jobs stay');
  assert.equal(deps.usage.total('kv_deletes'), 1);
  // Nothing is deleted from activities or sessions.
  assert.equal(env.d1.count('activities'), 2);
  assert.equal(env.d1.count('sessions'), 3);
});

test('hold-back: an item merged into a hand-made record never holds it, even when stale', { skip }, async () => {
  const env = makeEnv({ now: NOW });
  seed(env, { hzGood: true, sfplGood: false });
  // A stale Eventbrite copy merged into the hand-made activity 3 (owner 0).
  env.d1.db.exec(`INSERT INTO collector_items (source_id, item_key, fingerprint, first_seen_at, last_seen_at, activity_id, owner)
    VALUES ('eventbrite', 'copy', 'f', '2026-11-01T00:00:00Z', '2026-11-02T00:00:00Z', 3, 0)`);
  // An owned activity with a stale owner and a fresh merged copy: the copy does not keep it live.
  env.d1.db.exec(`INSERT INTO collector_items (source_id, item_key, fingerprint, first_seen_at, last_seen_at, activity_id, owner)
    VALUES ('19hz', 'copy-of-b', 'f', '2026-12-01T00:00:00Z', '2026-12-20T09:00:00Z', 2, 0)`);
  // A hold left on the hand-made record (from before) is cleared.
  env.d1.db.exec(`UPDATE activities SET held_on = '2026-12-01' WHERE id = 3`);
  await holdBack(await timerDeps(env));
  assert.deepEqual(env.d1.rows('SELECT id, held_on FROM activities ORDER BY id'), [
    { id: 1, held_on: null }, { id: 2, held_on: '2026-12-20' }, { id: 3, held_on: null },
  ]);
});
