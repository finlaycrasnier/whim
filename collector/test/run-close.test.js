// Runs always close (runs.js closeStaleRuns). A run gives up the page jobs it still has open when it is a day old,
// and is checked on what it read: a small tail does not stop its records going live, and a run the queue starved
// does not hold a healthy source. The resend sends the oldest jobs first, and the 00:30 timer gives parked page jobs
// a second chance each day. Rows here are invented.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sqliteAvailable } from '../../worker/test/support/fake-d1.js';
import { closeStaleRuns, cutVerdict, RUN_MAX_AGE_MS } from '../src/runs.js';
import { morning, night, resendStale } from '../src/timer.js';
import { runJob } from '../src/consumer.js';
import { Db } from '../src/db.js';
import { SOURCE_BY_ID } from '../src/sources.js';
import { NEURONS_PER_EVENT } from '../src/model.js';
import { makeEnv, timerDeps } from './support.js';

const skip = !sqliteAvailable;
const HOUR = 3600000;
const iso = (ms) => new Date(ms).toISOString().slice(0, 19) + 'Z';
const HORN = (k) => `https://www.thehornstalbans.com/event/show-${k}/`;

// A source row, a run started at startedAt with its counts, and its page jobs: done, waiting and sent, by number.
function addRun(env, { source, startedAt, items = 0, filled = items, done = 0, waiting = 0, sent = 0, status = 'found', lastGood = null, host = 'https://www.example.com/p/' }) {
  env.d1.db.prepare(`INSERT INTO collector_sources (id, status, last_good_items) VALUES (?, ?, ?)
    ON CONFLICT (id) DO UPDATE SET status = excluded.status, last_good_items = excluded.last_good_items`).run(source, status, lastGood);
  const runId = env.d1.db.prepare(`INSERT INTO collector_runs (source_id, started_at, item_count, filled_count) VALUES (?, ?, ?, ?) RETURNING id`)
    .get(source, startedAt, items, filled).id;
  const add = (state, n, from) => {
    for (let k = 0; k < n; k += 1) {
      env.d1.db.prepare(`INSERT INTO collector_jobs (run_id, source_id, step, target, state, created_at, sent_at) VALUES (?, ?, 'item', ?, ?, ?, ?)`)
        .run(runId, source, `${host}${runId}-${from + k}`, state, startedAt, state === 'sent' ? startedAt : null);
    }
  };
  add('done', done, 0);
  add('waiting', waiting, done);
  add('sent', sent, done + waiting);
  return runId;
}

// A staged record with one coming session.
const recordOf = (title, start) => JSON.stringify({ title, place: { name: 'Example Hall' }, sessions: [{ start, day: null, end: null, status: 'live' }] });

function stage(env, source, runId, n, state = 'staged') {
  for (let k = 0; k < n; k += 1) {
    env.d1.db.prepare(`INSERT INTO collector_staging (source_id, item_key, run_id, record, state, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)`)
      .run(source, `item-${runId}-${k}`, runId, recordOf(`Event ${k}`, '2027-01-20T19:00:00Z'), state, '2026-12-17T10:00:00Z', '2026-12-17T10:00:00Z');
  }
}

const run = (env, id) => env.d1.rows('SELECT result, reason, ended_at FROM collector_runs WHERE id = ?', id)[0];
const source = (env, id) => env.d1.rows('SELECT status, reason, last_good_items FROM collector_sources WHERE id = ?', id)[0];
const staging = (env, id) => Object.fromEntries(env.d1.rows('SELECT state, count(*) AS n FROM collector_staging WHERE source_id = ? GROUP BY state', id).map((r) => [r.state, r.n]));
const jobStates = (env, runId) => Object.fromEntries(env.d1.rows('SELECT state, count(*) AS n FROM collector_jobs WHERE run_id = ? GROUP BY state', runId).map((r) => [r.state, r.n]));

test('the verdict on a closed run: a small tail passes, a starved run stays neutral, a run that read most and found little fails', () => {
  const horn = SOURCE_BY_ID.get('thehorn');
  assert.deepEqual(cutVerdict(horn, { item_count: 122, filled_count: 122 }, null, { read: 122, unread: 8 }),
    { result: 'passed', reason: '8 of 130 pages unread when the run closed', hold: false, ready: true });
  // The last good run found 140: 122 of 130 read scales that to 131, so 122 items are no drop.
  assert.equal(cutVerdict(horn, { item_count: 122, filled_count: 122 }, 140, { read: 122, unread: 8 }).result, 'passed');
  const starved = cutVerdict(horn, { item_count: 0, filled_count: 0 }, 50, { read: 1, unread: 12 });
  assert.equal(starved.result, 'failed');
  assert.equal(starved.hold, false);
  assert.equal(starved.ready, false);
  assert.match(starved.reason, /12 of 13 pages unread/);
  const broken = cutVerdict(horn, { item_count: 0, filled_count: 0 }, 50, { read: 9, unread: 1 });
  assert.deepEqual([broken.result, broken.hold], ['failed', true]);
  assert.match(broken.reason, /the run found no items/);
  // Nothing given up: the usual check.
  assert.equal(cutVerdict(horn, { item_count: 0, filled_count: 0 }, null, { read: 3, unread: 0 }).hold, true);
});

test('a run with a small tail that cannot finish closes when a day old, passes, and its staged records become ready', { skip }, async () => {
  const env = makeEnv({ now: '2026-12-17T10:00:00Z' });
  const runId = addRun(env, { source: 'thehorn', startedAt: '2026-12-17T10:00:00Z', items: 122, done: 122, waiting: 7, sent: 1, host: HORN('') });
  stage(env, 'thehorn', runId, 122);
  // The last job of the tail is still on the queue.
  const queued = env.d1.rows("SELECT id FROM collector_jobs WHERE run_id = ? AND state = 'sent'", runId)[0].id;

  // At 00:30 the run is 14.5 hours old and stays open.
  env.nowMs = Date.parse('2026-12-18T00:30:00Z');
  assert.deepEqual(await closeStaleRuns(await timerDeps(env)), []);
  assert.equal(run(env, runId).result, 'running');

  // At the next 10:00 timer it closes, before discovery.
  env.nowMs = Date.parse('2026-12-18T10:00:00Z');
  const out = await morning(await timerDeps(env));
  assert.deepEqual(out.closed.map((c) => [c.source, c.result, c.unread]), [['thehorn', 'passed', 8]]);
  assert.equal(run(env, runId).result, 'passed');
  assert.equal(run(env, runId).ended_at, '2026-12-18T10:00:00Z');
  assert.deepEqual(jobStates(env, runId), { done: 122, skipped: 8 });
  assert.deepEqual(staging(env, 'thehorn'), { ready: 122 });
  assert.equal(source(env, 'thehorn').status, 'collected');
  assert.equal(source(env, 'thehorn').last_good_items, 122);

  // The message still on the queue finds no job to run and reads nothing.
  const late = await runJob({ ...env, db: new Db(env.d1) }, queued);
  assert.equal(late.outcome, 'ignored');
  assert.equal(env.fetchFn.requests.filter((u) => u.startsWith(HORN(''))).length, 0);
});

test('a run that read nothing because its jobs never ran does not put the source on hold', { skip }, async () => {
  const env = makeEnv({ now: '2026-12-19T10:00:00Z' });
  // A healthy source whose last run passed with 50 items; this run's list page never got to run.
  const never = addRun(env, { source: 'harrowarts', startedAt: '2026-12-18T10:00:00Z', waiting: 1, status: 'collected', lastGood: 50 });
  stage(env, 'harrowarts', never, 3);
  // A source whose list page ran and whose 12 item pages never did.
  const starved = addRun(env, { source: 'headstone', startedAt: '2026-12-18T10:00:00Z', done: 1, waiting: 12, status: 'collected', lastGood: 9 });
  // A source whose run read 9 of 10 pages and found nothing is held, as before.
  const broken = addRun(env, { source: 'radlett', startedAt: '2026-12-18T10:00:00Z', done: 9, waiting: 1, status: 'collected', lastGood: 11 });

  const closed = await closeStaleRuns(await timerDeps(env));
  assert.deepEqual(closed.map((c) => [c.source, c.result]), [['harrowarts', 'failed'], ['headstone', 'failed'], ['radlett', 'failed']]);
  for (const [id, sourceId] of [[never, 'harrowarts'], [starved, 'headstone']]) {
    assert.match(run(env, id).reason, /pages unread when the run closed; the source keeps its status/);
    assert.deepEqual(source(env, sourceId), { status: 'collected', reason: null, last_good_items: sourceId === 'harrowarts' ? 50 : 9 });
  }
  // Its staged records wait for the next run that passes.
  assert.deepEqual(staging(env, 'harrowarts'), { staged: 3 });
  assert.equal(source(env, 'radlett').status, 'held');
  assert.match(source(env, 'radlett').reason, /the run found no items/);
});

test('the runs left open on 17 and 19 December all close at the first timer run after deploy, with no manual step', { skip }, async () => {
  const env = makeEnv({ now: '2026-12-21T10:00:00Z' });
  const ids = {
    funcheap17: addRun(env, { source: 'funcheap', startedAt: '2026-12-17T10:00:00Z', items: 400, done: 400, waiting: 50 }),
    funcheap19: addRun(env, { source: 'funcheap', startedAt: '2026-12-19T10:00:00Z', items: 300, done: 300, waiting: 60 }),
    watford: addRun(env, { source: 'eventbrite-watford', startedAt: '2026-12-19T10:00:00Z', items: 40, done: 20, waiting: 77 }),
    thehorn: addRun(env, { source: 'thehorn', startedAt: '2026-12-19T10:00:00Z', items: 122, done: 122, waiting: 8, host: HORN('') }),
  };
  stage(env, 'funcheap', ids.funcheap19, 158);
  stage(env, 'eventbrite-watford', ids.watford, 26);
  stage(env, 'thehorn', ids.thehorn, 122);
  // One run of today stays open.
  const today = addRun(env, { source: 'arcola', startedAt: '2026-12-21T09:00:00Z', items: 5, done: 5, waiting: 2 });

  env.nowMs = Date.parse('2026-12-22T00:30:00Z');
  const out = await night(await timerDeps(env));
  assert.deepEqual(out.closed.map((c) => c.source), ['funcheap', 'funcheap', 'eventbrite-watford', 'thehorn']);
  assert.deepEqual(Object.values(ids).map((id) => run(env, id).result), ['passed', 'passed', 'failed', 'passed']);
  assert.deepEqual(staging(env, 'funcheap'), { ready: 158 });
  assert.deepEqual(staging(env, 'thehorn'), { ready: 122 });
  // Watford read 20 of 97 pages: neutral. Its records wait, and the source is not held.
  assert.deepEqual(staging(env, 'eventbrite-watford'), { staged: 26 });
  assert.notEqual(source(env, 'eventbrite-watford').status, 'held');
  assert.equal(run(env, today).result, 'running');
  for (const id of Object.values(ids)) assert.equal(jobStates(env, id).waiting, undefined);
});

test('a run that never had its last job close (no open job left) closes at the sweep with the usual check', { skip }, async () => {
  const env = makeEnv({ now: '2026-12-20T10:00:00Z' });
  const id = addRun(env, { source: 'cafedunord', startedAt: '2026-12-19T09:00:00Z', items: 40, done: 41 });
  const closed = await closeStaleRuns(await timerDeps(env));
  assert.deepEqual(closed.map((c) => [c.source, c.result, c.unread]), [['cafedunord', 'passed', 0]]);
  assert.equal(run(env, id).reason, null);
});

test('the resend sends old waiting jobs before newer ones when the limit bites', { skip }, async () => {
  const env = makeEnv({ now: '2026-12-20T10:00:00Z' });
  const deps = await timerDeps(env);
  const old = addRun(env, { source: 'harrowarts', startedAt: '2026-12-19T10:00:00Z', done: 1, waiting: 3, host: 'https://harrowarts.example.org/e/' });
  // A newer run's list pages and item pages, all waiting.
  const newer = addRun(env, { source: 'funcheap', startedAt: '2026-12-20T09:00:00Z', waiting: 5, host: 'https://sf.funcheap.com/day-' });
  env.d1.db.exec(`UPDATE collector_jobs SET step = 'list' WHERE run_id = ${newer} AND id % 2 = 0`);
  const sent = await resendStale(deps, ['list', 'browser', 'item'], 0, 4);
  assert.equal(sent, 4);
  assert.deepEqual(jobStates(env, old), { done: 1, sent: 3 });
  assert.deepEqual(jobStates(env, newer), { sent: 1, waiting: 4 });
});

test('the 00:30 timer sends parked page jobs again, so a parked job gets a second chance before its run closes', { skip }, async () => {
  const env = makeEnv({ now: '2026-12-21T00:30:00Z' });
  const id = addRun(env, { source: 'funcheap', startedAt: '2026-12-20T10:00:00Z', items: 10, done: 10, waiting: 5, host: 'https://sf.funcheap.com/show-' });
  const out = await night(await timerDeps(env));
  assert.equal(out.resent, 5);
  assert.deepEqual(jobStates(env, id), { done: 10, sent: 5 });
  assert.equal(run(env, id).result, 'running');
  assert.equal(env.queue.sent.length >= 5, true);
  assert.ok(RUN_MAX_AGE_MS > 14.5 * HOUR);
});

test('the night\'s model jobs go to the records whose events come soonest; those within 24 hours go last, those that passed never', { skip }, async () => {
  const env = makeEnv({ now: '2026-12-21T00:30:00Z' });
  const add = (key, start) => String(env.d1.db.prepare(`INSERT INTO collector_staging (source_id, item_key, record, state, created_at, updated_at)
    VALUES ('eventbrite', ?, ?, 'ready', '2026-12-20T10:00:00Z', '2026-12-20T10:00:00Z') RETURNING id`).get(key, recordOf(key, start)).id);
  const later = add('in-a-month', '2027-01-20T19:00:00Z');
  add('passed', '2026-12-19T19:00:00Z');
  const tonight = add('tonight', '2026-12-21T19:00:00Z');
  const soon = add('in-two-days', '2026-12-23T19:00:00Z');
  const latest = add('in-two-months', '2027-02-20T19:00:00Z');
  const picked = () => env.d1.rows("SELECT target FROM collector_jobs WHERE step = 'model' ORDER BY id").map((r) => r.target);
  // Room for two model jobs tonight, then for all.
  env.d1.db.prepare(`INSERT INTO collector_usage (day, counter, used) VALUES ('2026-12-21', 'neurons', ?)`).run(8000 - 2 * NEURONS_PER_EVENT);
  assert.equal((await night(await timerDeps(env))).models, 2);
  assert.deepEqual(picked(), [soon, later]);
  env.d1.db.exec("DELETE FROM collector_jobs; DELETE FROM collector_usage; UPDATE collector_state SET last_slice_on = NULL");
  assert.equal((await night(await timerDeps(env))).models, 4);
  assert.deepEqual(picked(), [soon, later, latest, tonight]);
});
