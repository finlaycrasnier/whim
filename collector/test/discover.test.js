// Discovery starts every due source with a fixed number of queries, and orders them so no city waits behind another.
// D1's free plan allows 50 queries an invocation (src/db.js). The loop it replaced spent 4 queries a source and stopped
// after about 9 sources, so the 12 London and Watford sources behind San Francisco's 20 never ran.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sqliteAvailable } from '../../worker/test/support/fake-d1.js';
import { discover, startOrder, START_QUERIES } from '../src/runs.js';
import { isWriteLimitError } from '../src/limits.js';
import { SOURCES, SOURCE_BY_ID } from '../src/sources.js';
import { CAPS } from '../src/usage.js';
import { SEND_QUERIES } from '../src/jobs.js';
import { makeEnv, timerDeps } from './support.js';

const skip = !sqliteAvailable;
// The queries of one discover() call: the read of the source rows, the two batches, and sendJobs' writes.
const QUERIES = 1 + START_QUERIES + SEND_QUERIES;
const cityOf = (id) => SOURCE_BY_ID.get(id).city;

test('the register has sources in more than one city, which the tests below rely on', () => {
  assert.equal(SOURCES.length, 39);
  assert.deepEqual([...new Set(SOURCES.map((s) => s.city))], ['san_francisco', 'london', 'watford']);
});

test('one discover() starts all 39 due sources inside the query budget', { skip }, async () => {
  const env = makeEnv({ now: '2026-12-18T10:00:00Z' });
  const deps = await timerDeps(env);
  const before = deps.db.queries;
  const out = await discover(deps);
  assert.equal(out.started.length, SOURCES.length);
  assert.deepEqual(new Set(out.started.map((s) => s.source)), new Set(SOURCES.map((s) => s.id)));
  // The cost does not depend on the number of sources.
  assert.equal(deps.db.queries - before, QUERIES);
  assert.ok(deps.db.queriesLeft() >= 0);
  const one = await timerDeps(makeEnv({ now: '2026-12-18T10:00:00Z' }));
  const oneBefore = one.db.queries;
  await discover(one, { only: ['foopee'] });
  assert.equal(one.db.queries - oneBefore, QUERIES);

  // Every source has a run, its row points at it, and its pages are jobs of that run: list pages, and browser
  // pages for the sources that load by script.
  assert.equal(env.d1.count('collector_runs', "result = 'running' AND started_at = '2026-12-18T10:00:00Z'"), SOURCES.length);
  for (const s of out.started) {
    const row = env.d1.rows('SELECT last_run_id, last_started_at, status FROM collector_sources WHERE id = ?', s.source)[0];
    assert.deepEqual([row.last_run_id, row.last_started_at, row.status], [s.runId, '2026-12-18T10:00:00Z', 'found']);
    assert.ok(s.jobs.length >= 1, `${s.source} has jobs`);
    const stored = env.d1.rows('SELECT id, step, target, state FROM collector_jobs WHERE run_id = ? ORDER BY id', s.runId);
    assert.deepEqual(stored.map((j) => j.id).sort((a, b) => a - b), s.jobs.map((j) => j.id).sort((a, b) => a - b));
    const expected = SOURCE_BY_ID.get(s.source).browser ? 'browser' : 'list';
    assert.ok(stored.every((j) => j.step === expected && j.state === 'sent'), s.source);
  }
  assert.equal(env.d1.count('collector_jobs'), out.started.reduce((n, s) => n + s.jobs.length, 0));
  assert.equal(out.sent, env.d1.count('collector_jobs'));
  assert.equal(env.queue.sent.length, out.sent);
  // The UK sources start: the case that never ran.
  for (const id of ['thames21', 'vortex', 'eventbrite-london', 'thehorn', 'eventbrite-watford']) assert.ok(out.started.some((s) => s.source === id), id);
});

test('blocked sources are skipped, the only option names sources, and a source started now is not due', { skip }, async () => {
  const env = makeEnv({ now: '2026-12-18T10:00:00Z' });
  env.d1.db.exec(`INSERT INTO collector_sources (id, status, reason) VALUES ('eventbrite', 'blocked', 'refuses readers')`);
  env.d1.db.exec(`INSERT INTO collector_sources (id, status, last_started_at) VALUES ('vortex', 'collected', '2026-12-18T09:00:00Z')`);
  const out = await discover(await timerDeps(env));
  const ids = out.started.map((s) => s.source);
  assert.equal(ids.length, SOURCES.length - 2);
  assert.ok(!ids.includes('eventbrite') && !ids.includes('vortex'));
  // A blocked source stays out even when named.
  const only = await discover(await timerDeps(env), { only: ['eventbrite', 'vortex'] });
  assert.deepEqual(only.started.map((s) => s.source), ['vortex']);
  assert.equal(env.d1.rows("SELECT status FROM collector_sources WHERE id = 'eventbrite'")[0].status, 'blocked');
});

test('a second discover() at the same second adds no run and no job', { skip }, async () => {
  const env = makeEnv({ now: '2026-12-18T10:00:00Z' });
  const first = await discover(await timerDeps(env), { only: ['foopee', 'thehorn'] });
  assert.equal(first.started.length, 2);
  const again = await discover(await timerDeps(env), { only: ['foopee', 'thehorn'] });
  assert.deepEqual(again, { started: [], sent: 0 });
  assert.equal(env.d1.count('collector_runs'), 2);
  assert.equal(env.d1.count('collector_jobs'), first.started.reduce((n, s) => n + s.jobs.length, 0));
});

test('with too few queries left, discover() starts nothing and writes nothing', { skip }, async () => {
  const env = makeEnv({ now: '2026-12-18T10:00:00Z' });
  const deps = await timerDeps(env);
  deps.db.queries = 50 - 4 - START_QUERIES;
  assert.deepEqual(await discover(deps), { started: [], sent: 0 });
  assert.equal(env.d1.count('collector_runs'), 0);
});

test('a refused write stops discovery as a whole, and the error is the write limit', { skip }, async () => {
  const env = makeEnv({ now: '2026-12-18T10:00:00Z' });
  env.d1.refuseWrites();
  await assert.rejects(discover(await timerDeps(env)), (err) => isWriteLimitError(err));
  assert.equal(env.d1.count('collector_runs'), 0);
  assert.equal(env.d1.count('collector_jobs'), 0);
  assert.equal(env.queue.sent.length, 0);
});

test('sources never started go first, then the longest waiting, and the cities take turns', () => {
  const started = new Map([['19hz', '2026-12-12T10:00:00Z'], ['foopee', '2026-12-11T10:00:00Z'], ['vortex', '2026-12-13T10:00:00Z']]);
  const order = startOrder(SOURCES, started).map((s) => s.id);
  assert.equal(order.length, SOURCES.length);
  // Within a city: never started in register order, then the oldest start first.
  const inCity = (city) => order.filter((id) => cityOf(id) === city);
  const sf = inCity('san_francisco');
  assert.deepEqual(sf.slice(-2), ['foopee', '19hz']);
  assert.deepEqual(sf.slice(0, 3), ['presidio', 'jccsf', 'fortmason']);
  assert.equal(inCity('london').at(-1), 'vortex');
  // In the first turn each city has one source, and the sources never started lead.
  assert.deepEqual(order.slice(0, 3), ['presidio', 'thames21', 'thehorn']);
  // In every turn each city with sources left appears once.
  const cities = order.map(cityOf);
  for (let i = 0; i + 3 <= 15; i += 3) assert.deepEqual(new Set(cities.slice(i, i + 3)), new Set(['san_francisco', 'london', 'watford']));
  // Watford's 5 sources are all in the first 15, and the last ones are San Francisco's.
  assert.equal(order.slice(0, 15).filter((id) => cityOf(id) === 'watford').length, 5);
  assert.ok(order.slice(-8).every((id) => cityOf(id) === 'san_francisco'));
});

test('in each turn the source that waited longest goes first, whatever its city', () => {
  const started = new Map([['19hz', '2026-12-17T10:00:00Z'], ['thames21', '2026-12-10T10:00:00Z'], ['thehorn', '2026-12-12T10:00:00Z']]);
  const due = SOURCES.filter((s) => ['19hz', 'thames21', 'thehorn', 'foopee', 'vortex'].includes(s.id));
  // First turn: foopee and vortex never started, then thehorn. Second turn: thames21 (10 December) before 19hz (17 December).
  assert.deepEqual(startOrder(due, started).map((s) => s.id), ['foopee', 'vortex', 'thehorn', 'thames21', '19hz']);
});

test('when the queue has room for few jobs, every city sends some', { skip }, async () => {
  const env = makeEnv({ now: '2026-12-18T10:00:00Z' });
  const deps = await timerDeps(env);
  deps.usage.add('queue_ops', CAPS.queue_ops - 27); // room for 9 jobs
  const out = await discover(deps);
  assert.equal(out.sent, 9);
  const sentByCity = env.d1.rows("SELECT source_id FROM collector_jobs WHERE state = 'sent'").map((r) => cityOf(r.source_id));
  for (const city of ['san_francisco', 'london', 'watford']) assert.equal(sentByCity.filter((c) => c === city).length, 3, city);
  // The rest wait in D1 for the next run.
  assert.equal(env.d1.count('collector_jobs', "state = 'waiting'"), env.d1.count('collector_jobs') - 9);
});
