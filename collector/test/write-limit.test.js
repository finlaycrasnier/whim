// What the collector does once D1 refuses every write for the day (the account's 100,000 rows written on the free
// plan, shared with the connector). The fake D1 throws D1's own error for every INSERT, UPDATE and DELETE.
import { test, beforeEach, afterEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import { sqliteAvailable } from '../../worker/test/support/fake-d1.js';
import { addJobs, sendLater } from '../src/jobs.js';
import { runJob } from '../src/consumer.js';
import { runTimer, NIGHT_CRON } from '../src/timer.js';
import { Db } from '../src/db.js';
import { CAPS } from '../src/usage.js';
import { makeEnv, timerDeps } from './support.js';

const skip = !sqliteAvailable;
const MORNING_CRON = '0 10 * * *';

let warn;
beforeEach(() => {
  warn = mock.method(console, 'warn', () => {});
});
afterEach(() => warn.mock.restore());

// An env with two jobs waiting (a cap stopped them yesterday), which the 10:00 timer would send again.
async function withWaitingJobs(now) {
  const env = makeEnv({ now });
  const db = new Db(env.d1);
  const jobs = await addJobs(db, { sourceId: 'foopee', nowMs: env.nowMs }, [
    { step: 'item', target: 'https://example.com/a' },
    { step: 'item', target: 'https://example.com/b' },
  ]);
  return { env, jobs };
}

const statusEntries = (env) => [...env.log.map.values()].map((v) => JSON.parse(v)).filter((e) => e.kind === 'collector_run');

test('the collector keeps its own daily cap of 45,000 rows written', () => {
  assert.equal(CAPS.d1_rows_written, 45000);
});

test('the 10:00 timer stops at its first write, sends nothing, and its status says why', { skip }, async () => {
  const { env } = await withWaitingJobs('2026-12-15T10:00:00Z');
  // Discovery ran earlier today, so the first write is the booking of slots for the waiting jobs, before their send.
  env.d1.db.exec("UPDATE collector_state SET last_discovery_on = '2026-12-15' WHERE id = 1");
  env.d1.refuseWrites();
  const out = await runTimer(await timerDeps(env), MORNING_CRON);
  assert.equal(out.stopped, 'd1_write_limit');
  assert.equal(env.queue.sent.length, 0);
  assert.equal(env.d1.rows("SELECT count(*) AS n FROM collector_jobs WHERE state = 'waiting'")[0].n, 2);
  const [status] = statusEntries(env);
  assert.equal(statusEntries(env).length, 1);
  assert.equal(status.data.stopped, 'd1_write_limit');
  assert.match(status.data.line, /10:00 UTC collector run stopped early/);
  assert.match(status.data.line, /daily limit of 100,000 rows written/);
  assert.equal(warn.mock.callCount(), 1);
});

test('the 00:30 timer stops the same way, and the next night runs as usual', { skip }, async () => {
  const env = makeEnv({ now: '2026-12-15T00:30:00Z' });
  env.d1.refuseWrites();
  const out = await runTimer(await timerDeps(env), NIGHT_CRON);
  assert.equal(out.stopped, 'd1_write_limit');
  assert.match(statusEntries(env)[0].data.line, /00:30 UTC collector run stopped early/);
  // Nothing was written, so the next run does the whole night's work.
  env.d1.beforeEach = () => {};
  env.nowMs = Date.parse('2026-12-16T00:30:00Z');
  const next = await runTimer(await timerDeps(env), NIGHT_CRON);
  assert.equal(next.stopped, undefined);
  assert.equal(env.d1.rows('SELECT last_slice_on FROM collector_state WHERE id = 1')[0].last_slice_on, '2026-12-16');
});

test('another fault in a timer still throws', { skip }, async () => {
  const env = makeEnv({ now: '2026-12-15T10:00:00Z' });
  env.d1.refuseWrites('D1_ERROR: Error: SQLITE_BUSY');
  await assert.rejects(runTimer(await timerDeps(env), MORNING_CRON), /SQLITE_BUSY/);
});

test('a queued job stops before any work, is not counted as a failure, and stays sent for a later run', { skip }, async () => {
  const { env, jobs } = await withWaitingJobs('2026-12-15T11:00:00Z');
  env.d1.db.exec("UPDATE collector_jobs SET state = 'sent', sent_at = '2026-12-15T10:00:00Z'");
  env.d1.refuseWrites();
  const r = await runJob({ ...env, db: new Db(env.d1) }, jobs[0].id);
  assert.equal(r.outcome, 'cap');
  assert.match(r.why, /daily limit of 100,000 rows written/);
  assert.deepEqual(env.d1.rows('SELECT state, runs, attempts FROM collector_jobs WHERE id = ?', jobs[0].id), [{ state: 'sent', runs: 0, attempts: 0 }]);
  assert.equal(env.d1.count('collector_failed_jobs'), 0);
  assert.equal(env.fetchFn.requests.length, 0);
});

test('a job sent again after a wait sends no message when D1 refuses its write', { skip }, async () => {
  const { env, jobs } = await withWaitingJobs('2026-12-15T11:00:00Z');
  env.d1.db.exec("UPDATE collector_jobs SET state = 'sent', sent_at = '2026-12-15T10:00:00Z'");
  const deps = await timerDeps(env);
  env.d1.refuseWrites();
  await assert.rejects(sendLater(deps, jobs[0], 60000), /exceeded/i);
  assert.equal(env.queue.sent.length, 0);
});
