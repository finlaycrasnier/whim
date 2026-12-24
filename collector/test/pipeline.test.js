// The whole path on saved pages: the morning timer starts a run, the consumer reads each page under the fetch rules,
// the run check passes, the night timer queues model jobs, and the records go live with sessions, a vector and a
// scene card. Then the caps, the merge rule and the status line.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sqliteAvailable } from '../../worker/test/support/fake-d1.js';
import { discover } from '../src/runs.js';
import { night, morning } from '../src/timer.js';
import { Db } from '../src/db.js';
import { Usage, CAPS } from '../src/usage.js';
import { runJob } from '../src/consumer.js';
import { sendJobs, addJobs } from '../src/jobs.js';
import { drain, fakeAi, fixture, makeEnv, timerDeps } from './support.js';

const skip = !sqliteAvailable;
const FOOPEE = 'http://www.foopee.com/punk/the-list/';
const VERSION = 'qwen3-embedding-0.6b-d512/texts-v1';

// The made-up foopee index lists 4 week pages; the test serves the first and answers 404 to the rest.
function foopeePages() {
  return {
    [FOOPEE]: { body: fixture('foopee-index.html') },
    [`${FOOPEE}by-date.0.html`]: { body: fixture('foopee-week.html') },
  };
}

async function setActiveVersion(env) {
  env.d1.db.prepare('UPDATE settings SET active_embedding_version = ?').run(VERSION);
  if (env.d1.count('settings') === 0) env.d1.db.prepare('INSERT INTO settings (id, active_embedding_version) VALUES (1, ?)').run(VERSION);
}

test('a run reads a source, passes its check and its records go live', { skip }, async () => {
  const env = makeEnv({ pages: foopeePages() });
  await setActiveVersion(env);
  const deps = await timerDeps(env);
  const found = await discover({ ...deps }, { only: ['foopee'] });
  await deps.usage.flush(deps.db);
  assert.equal(found.started.length, 1);
  const results = await drain(env);
  assert.ok(results.some((r) => r.outcome === 'done' && r.items > 0), 'the week page gave items');
  // 3 week pages answer 404: each is tried three times, then listed as failed.
  assert.equal(env.d1.count('collector_failed_jobs'), 3);
  const run = env.d1.rows('SELECT result, item_count, filled_count FROM collector_runs')[0];
  assert.equal(run.result, 'passed', JSON.stringify(run));
  assert.ok(env.d1.count('collector_staging', "state = 'ready'") >= 5);
  // robots.txt was read once for the host, and no page was asked twice in a row without the pause.
  assert.equal(env.fetchFn.requests.filter((u) => u.endsWith('/robots.txt')).length, 1);

  // The night slice: model jobs, then live records.
  env.nowMs = Date.parse('2026-12-14T00:30:00Z');
  const nightDeps = await timerDeps(env);
  const out = await night(nightDeps);
  await nightDeps.usage.flush(nightDeps.db);
  assert.ok(out.models >= 5);
  const done = await drain(env);
  const live = done.filter((r) => r.outcome === 'live');
  assert.ok(live.length >= 4, JSON.stringify(done.map((r) => r.outcome)));
  const a = env.d1.rows(`SELECT * FROM activities WHERE public_id = ?`, live[0].publicId)[0];
  assert.equal(a.kind, 'live_shows');
  assert.equal(a.city, 'san_francisco');
  assert.ok(a.description.length > 20);
  assert.ok(Number.isInteger(a.sentiment_mark));
  assert.equal(a.normal_reach_minutes, 30);
  assert.ok(env.d1.count('sessions', 'activity_id = ?', a.id) >= 1);
  const v = env.d1.rows('SELECT embedding_version, length(vector) AS n, read_by FROM activity_vectors WHERE activity_id = ?', a.id)[0];
  assert.deepEqual([v.embedding_version, v.n], [VERSION, 512 * 4]);
  const card = env.d1.rows('SELECT scene, kv_key FROM collector_cards WHERE activity_id = ?', a.id)[0];
  assert.ok(['gig', 'dj', 'jazz', 'theater', 'comedy'].includes(card.scene), card.scene);
  assert.equal(card.kv_key, null);
  // Each live record cost two model calls and a vector, within the plan's 30 neurons.
  for (const r of live) assert.ok(r.neurons > 0 && r.neurons < 30, String(r.neurons));
  // The same run again finds nothing new to stage.
  const again = await discover({ ...(await timerDeps(env)) }, { only: ['foopee'] });
  assert.equal(again.started.length, 1);
  const second = await drain(env);
  assert.ok(second.filter((r) => r.outcome === 'done').every((r) => r.changed === 0));
});

test('the night timer writes one status line about the day before', { skip }, async () => {
  const env = makeEnv({ pages: foopeePages() });
  const deps = await timerDeps(env);
  await discover(deps, { only: ['foopee'] });
  await deps.usage.flush(deps.db);
  await drain(env);
  env.nowMs = Date.parse('2026-12-14T00:30:00Z');
  const n = await timerDeps(env);
  const out = await night(n);
  await n.usage.flush(n.db);
  assert.match(out.status, /^2026-12-13: 1 of 1 sources read well, \d+ items seen/);
  const [key] = [...env.log.map.keys()];
  assert.match(key, /^log:2026-12-14T00:30:00\.000Z:[0-9a-f]{8}$/);
  const entry = JSON.parse(env.log.map.get(key));
  assert.equal(entry.kind, 'collector_run');
  assert.equal(entry.route, 'collector');
  assert.equal(entry.data.day, '2026-12-13');
  // A second night run the same day writes nothing more.
  const again = await night(await timerDeps(env));
  assert.equal(again.status, undefined);
  assert.equal(env.log.map.size, 1);
});

test('a hit neuron cap stops model jobs before any model call; they wait in D1', { skip }, async () => {
  const env = makeEnv({ pages: foopeePages() });
  await setActiveVersion(env);
  const deps = await timerDeps(env);
  await discover(deps, { only: ['foopee'] });
  await deps.usage.flush(deps.db);
  await drain(env);
  env.nowMs = Date.parse('2026-12-14T00:30:00Z');
  const n = await timerDeps(env);
  await night(n);
  await n.usage.flush(n.db);
  // The day's neurons are used up after the jobs were sent.
  env.d1.db.prepare(`INSERT INTO collector_usage (day, counter, used) VALUES ('2026-12-14', 'neurons', ?) ON CONFLICT DO UPDATE SET used = excluded.used`).run(CAPS.neurons - 5);
  const results = await drain(env);
  assert.ok(results.length > 0);
  assert.ok(results.every((r) => r.outcome === 'cap' || r.outcome === 'skipped' || r.outcome === 'merged'), JSON.stringify(results));
  assert.equal(env.ai.calls.length, 0);
  assert.ok(env.d1.count('collector_jobs', "step = 'model' AND state = 'waiting'") > 0);
  assert.equal(env.d1.count('activities'), 0);
});

test('a hit D1 or queue cap stops every job, and the queue cap stops sending', { skip }, async () => {
  const env = makeEnv({ pages: foopeePages() });
  const deps = await timerDeps(env);
  await discover(deps, { only: ['foopee'] });
  await deps.usage.flush(deps.db);
  env.d1.db.prepare(`INSERT INTO collector_usage (day, counter, used) VALUES ('2026-12-13', 'd1_rows_written', ?) ON CONFLICT DO UPDATE SET used = excluded.used`).run(CAPS.d1_rows_written);
  const results = await drain(env);
  assert.deepEqual([...new Set(results.map((r) => r.outcome))], ['cap']);
  assert.equal(env.fetchFn.requests.length, 0);
  assert.equal(env.d1.count('collector_jobs', "state = 'waiting'"), 1);

  // With the queue cap reached, nothing is sent and the jobs stay waiting.
  env.d1.db.prepare(`INSERT INTO collector_usage (day, counter, used) VALUES ('2026-12-13', 'queue_ops', ?) ON CONFLICT DO UPDATE SET used = excluded.used`).run(CAPS.queue_ops);
  const d = await timerDeps(env);
  const jobs = await addJobs(d.db, { sourceId: 'foopee', nowMs: env.nowMs }, [{ step: 'model', target: '999' }]);
  assert.equal(await sendJobs(d, jobs), 0);
  assert.equal(env.queue.sent.length, 0);
});

test('a model that fails three times leaves the record failed and listed, and costs no more tries', { skip }, async () => {
  const env = makeEnv({ pages: foopeePages(), ai: fakeAi({ failWrite: true }) });
  await setActiveVersion(env);
  const deps = await timerDeps(env);
  await discover(deps, { only: ['foopee'] });
  await deps.usage.flush(deps.db);
  await drain(env);
  env.nowMs = Date.parse('2026-12-14T00:30:00Z');
  const n = await timerDeps(env);
  await night(n);
  await n.usage.flush(n.db);
  await drain(env);
  const failed = env.d1.count('collector_staging', "state = 'failed'");
  assert.ok(failed > 0);
  assert.equal(env.d1.count('collector_failed_jobs', "step = 'model'"), failed);
});

test('the model skips a record that is not a Whim activity', { skip }, async () => {
  const env = makeEnv({ pages: {}, ai: fakeAi({ keep: false }) });
  await setActiveVersion(env);
  const db = new Db(env.d1);
  const record = {
    source: 'eventbrite', key: 'evt-1', link: 'https://www.eventbrite.com/e/x', title: 'Founders pitch practice', description: 'Pitch your startup.', photo: null,
    place: { name: 'A Loft', address: '1 Market St, San Francisco, CA', lat: 37.79, lon: -122.39 },
    sessions: [{ start: '2026-12-20T02:00:00Z', day: null, end: null, status: 'live' }], price: null, minAge: null, genre: null,
    category: null, organiser: null, act: null, approval: false, kind: null, sourceText: 'Founders pitch practice. Pitch your startup.',
    evidence: { checked: '2026-12-13', facts: {} }, fetchedOn: '2026-12-13',
  };
  env.d1.db.prepare(`INSERT INTO collector_staging (source_id, item_key, record, state, created_at, updated_at) VALUES ('eventbrite', 'evt-1', ?, 'ready', '2026-12-13T00:00:00Z', '2026-12-13T00:00:00Z')`).run(JSON.stringify(record));
  const [job] = await addJobs(db, { sourceId: 'eventbrite', nowMs: env.nowMs }, [{ step: 'model', target: '1' }]);
  env.d1.db.prepare(`UPDATE collector_jobs SET state = 'sent'`).run();
  const r = await runJob({ ...env, db }, job.id);
  assert.equal(r.outcome, 'skipped');
  assert.match(r.why, /^model: /);
  assert.equal(env.d1.count('activities'), 0);
  assert.equal(env.ai.calls.length, 1, 'one write call, no check and no vector');
});

// A staged Eventbrite record with its model job sent, and the job's run.
async function stagedJob(env, more = {}) {
  const db = new Db(env.d1);
  const record = {
    source: 'eventbrite', key: 'evt-1', link: 'https://www.eventbrite.com/e/x', title: 'Winter Quiz Night', description: 'A quiz.', photo: null,
    place: { name: 'A Loft', address: '1 Market St, San Francisco, CA', lat: 37.79, lon: -122.39 },
    sessions: [{ start: '2026-12-20T02:00:00Z', day: null, end: null, status: 'live' }], price: null, minAge: null, genre: null,
    category: null, organiser: null, act: null, approval: false, kind: null, sourceText: 'Winter Quiz Night. A quiz.',
    evidence: { checked: '2026-12-13', facts: {} }, fetchedOn: '2026-12-13', ...more,
  };
  env.d1.db.prepare(`INSERT INTO collector_staging (source_id, item_key, record, state, created_at, updated_at) VALUES ('eventbrite', 'evt-1', ?, 'ready', '2026-12-13T00:00:00Z', '2026-12-13T00:00:00Z')`).run(JSON.stringify(record));
  const [job] = await addJobs(db, { sourceId: 'eventbrite', nowMs: env.nowMs }, [{ step: 'model', target: '1' }]);
  env.d1.db.prepare(`UPDATE collector_jobs SET state = 'sent'`).run();
  return runJob({ ...env, db }, job.id);
}

test('a record whose title holds a web address, an email address or a phone number never goes live', { skip }, async () => {
  const env = makeEnv({ pages: {}, ai: fakeAi() });
  await setActiveVersion(env);
  const r = await stagedJob(env, { title: 'Winter Quiz Night at www.example.com' });
  assert.equal(r.outcome, 'skipped');
  assert.match(r.why, /title has a web address/);
  assert.equal(env.d1.count('activities'), 0);
});

test('a Workers AI outage parks the model job for the next timer at no try, and the record stays ready', { skip }, async () => {
  const env = makeEnv({ pages: {}, ai: fakeAi({ down: true }) });
  await setActiveVersion(env);
  assert.equal((await stagedJob(env)).outcome, 'waiting');
  assert.deepEqual(env.d1.rows('SELECT state, attempts FROM collector_jobs')[0], { state: 'waiting', attempts: 0 });
  assert.equal(env.d1.rows('SELECT state FROM collector_staging')[0].state, 'ready');
  assert.equal(env.queue.sent.length, 0);
});

test('the morning timer runs discovery once a day, and every second day when the cadence says so', { skip }, async () => {
  const env = makeEnv({ now: '2026-12-13T10:00:00Z' });
  const d1 = await timerDeps(env);
  const first = await morning(d1);
  await d1.usage.flush(d1.db);
  assert.ok(first.discovery.sources.length > 5);
  const again = await morning(await timerDeps(env));
  assert.equal(again.discovery, 'already ran today');
  env.d1.db.prepare('UPDATE collector_state SET every_days = 2').run();
  env.nowMs = Date.parse('2026-12-14T10:00:00Z');
  const next = await morning(await timerDeps(env));
  assert.equal(next.discovery, 'every second day: not today');
});

test('usage counters add up across runs and stay per UTC day', { skip }, async () => {
  const env = makeEnv();
  const db = new Db(env.d1);
  const u = await Usage.load(db, Date.parse('2026-12-13T23:00:00Z'));
  u.add('neurons', 12.5);
  await u.flush(db);
  const u2 = await Usage.load(db, Date.parse('2026-12-13T23:30:00Z'));
  u2.add('neurons', 7.5);
  await u2.flush(db);
  const u3 = await Usage.load(db, Date.parse('2026-12-14T00:10:00Z'));
  assert.equal((await Usage.load(db, Date.parse('2026-12-13T23:59:00Z'))).total('neurons'), 20);
  assert.equal(u3.total('neurons'), 0);
  assert.ok(u3.has('kv_writes', 100));
  assert.equal(u3.has('kv_writes', 101), false, 'the KV write cap is 100 a day');
});

test('the usage write counts its own rows, once', { skip }, async () => {
  const env = makeEnv();
  const db = new Db(env.d1);
  const at = Date.parse('2026-12-13T12:00:00Z');
  const stored = () => Object.fromEntries(env.d1.rows('SELECT counter, used FROM collector_usage').map((r) => [r.counter, r.used]));
  const u = await Usage.load(db, at);
  // Nothing used: no write.
  await u.flush(db);
  assert.equal(env.d1.count('collector_usage'), 0);
  // No other row written. The write makes two new rows, and each new row has an index entry.
  u.add('neurons', 5);
  await u.flush(db);
  assert.deepEqual(stored(), { neurons: 5, d1_rows_written: 4 });
  assert.equal(u.total('d1_rows_written'), 4);
  await u.flush(db);
  assert.deepEqual(stored(), { neurons: 5, d1_rows_written: 4 });
  // Both rows exist now: one row each, on top of the 3 rows this invocation wrote.
  db.rowsWritten = 3;
  u.add('neurons', 1);
  await u.flush(db);
  await u.flush(db);
  assert.deepEqual(stored(), { neurons: 6, d1_rows_written: 9 });
  // Only the written rows: one existing row, which counts itself.
  db.rowsWritten = 2;
  await u.flush(db);
  assert.deepEqual(stored(), { neurons: 6, d1_rows_written: 12 });
});

test('texts the writer leaves too short go live when the check model fixes them, and are held when it does not', { skip }, async () => {
  const { WRITTEN } = await import('./support.js');
  const short = { ...WRITTEN, rewrite: 'Guests listen to bands on a small stage. The mood is loud and lively.' };
  for (const [checked, outcome] of [[WRITTEN, 'live'], [short, 'held']]) {
    const env = makeEnv({ pages: foopeePages(), ai: fakeAi({ written: short, texts: checked }) });
    await setActiveVersion(env);
    const deps = await timerDeps(env);
    await discover(deps, { only: ['foopee'] });
    await deps.usage.flush(deps.db);
    await drain(env);
    const db = new Db(env.d1);
    const [row] = env.d1.rows(`SELECT id FROM collector_staging WHERE state = 'ready' ORDER BY id LIMIT 1`);
    const [job] = await addJobs(db, { sourceId: 'foopee', nowMs: env.nowMs }, [{ step: 'model', target: String(row.id) }]);
    env.d1.db.exec(`UPDATE collector_jobs SET state = 'sent' WHERE id = ${job.id}`);
    const r = await runJob({ ...env, db }, job.id);
    assert.equal(r.outcome, outcome, JSON.stringify(r));
    if (outcome === 'live') assert.equal(env.d1.rows('SELECT read_by FROM activity_vectors')[0].read_by, 'collector:checked');
  }
});
