// The nightly status line lists held and blocked sources from the register only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sqliteAvailable } from '../../worker/test/support/fake-d1.js';
import { dayStatus } from '../src/status.js';
import { Db } from '../src/db.js';
import { makeEnv } from './support.js';

const skip = !sqliteAvailable;

test('a held or blocked source that is no longer in the register is left out of the status line', { skip }, async () => {
  const env = makeEnv({ now: '2026-12-19T00:30:00Z' });
  env.d1.db.exec(`INSERT INTO collector_sources (id, status, reason) VALUES
    ('luma', 'blocked', 'HTTP 403'), ('sfzc', 'held', '0% filled'), ('19hz', 'blocked', 'HTTP 429'), ('foopee', 'collected', NULL)`);
  const status = await dayStatus(new Db(env.d1), '2026-12-18');
  assert.deepEqual(status.held, ['sfzc']);
  assert.deepEqual(status.blocked, ['19hz']);
  assert.match(status.line, /; held: sfzc; blocked: 19hz/);
  assert.doesNotMatch(status.line, /luma/);
});

test('the status line says how many held records do not say what they are', { skip }, async () => {
  const env = makeEnv({ now: '2026-12-19T00:30:00Z' });
  env.d1.db.exec(`INSERT INTO collector_staging (source_id, item_key, record, state, reason, created_at, updated_at) VALUES
    ('eventbrite', 'a', '{}', 'held', 'the source does not say what it is', '2026-12-18T01:00:00Z', '2026-12-18T01:00:00Z'),
    ('eventbrite', 'b', '{}', 'held', 'no place', '2026-12-18T01:00:00Z', '2026-12-18T01:00:00Z')`);
  const status = await dayStatus(new Db(env.d1), '2026-12-18');
  assert.equal(status.unclear, 1);
  assert.match(status.line, /2 held \(1 do not say what they are\)/);
});
