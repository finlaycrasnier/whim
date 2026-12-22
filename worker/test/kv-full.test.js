// A full KV never breaks a call. The free plan allows 1,000 KV writes a day, and once they run out every put
// throws. The log is best-effort (requestLog in src/index.js): each tool still saves to D1 and answers normally,
// initialize still answers, and the log writes go out after the answer, never before a database write.
import { test, describe, mock, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mcpDeps } from '../src/index.js';
import { handleMcp } from '../src/mcp.js';
import { BASE_PNGS } from './support/card-pngs.js';
import { FakeD1, sqliteAvailable } from './support/fake-d1.js';
import { addActivity, withSfZone } from './support/activities.js';

const skip = sqliteAvailable ? false : 'node:sqlite is not available in this Node version';

const ORIGIN = 'https://whim.finlaycrasnier.com';
const PERSON = `u_${'a'.repeat(32)}`;
const NOON = new Date('2026-12-10T20:00:00Z');

// A KV store whose every write fails, as when the day's writes have run out. Reads work.
class FullKV {
  constructor() {
    this.puts = 0;
    this.logPuts = 0;
  }
  async put(key) {
    this.puts += 1;
    if (key.startsWith('log:')) this.logPuts += 1;
    throw new Error('KV put() limit exceeded for the day.');
  }
  async get() {
    return null;
  }
}

// Two always-open activities, so a request gets a pick from the real matching, and so does a daily check the
// day after (the recent-pick filter leaves out the first pick).
function makeEnv(LOG = new FullKV()) {
  const DB = new FakeD1();
  addActivity(DB, { public_id: 'tm01', title: 'Harbour Museum', place_name: 'Harbour Museum', sentiment_mark: 5, price_amount: 2500 });
  addActivity(DB, { public_id: 'tm03', title: 'Night Market', place_name: 'Market Hall', kind: 'food_and_drink', sentiment_mark: 4, price_amount: 0 });
  return { LOG, DB };
}

async function send(env, body, { ctx, now = NOON } = {}) {
  const request = new Request(`${ORIGIN}/mcp`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const deps = { ...mcpDeps(env, request, { route: '/mcp', origin: ORIGIN, base: '', logData: { userId: PERSON }, ctx }), now: () => now, cardPngs: BASE_PNGS };
  const res = await handleMcp(request, deps);
  assert.equal(res.status, 200);
  return res.json();
}

const call = async (env, name, args, opts) => {
  const out = await send(env, { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: withSfZone(name, args, env, PERSON) } }, opts);
  assert.equal(out.error, undefined);
  return out.result;
};
const ok = (result) => {
  assert.notEqual(result.isError, true, JSON.stringify(result.content));
  return result;
};

describe('a full KV', { skip }, () => {
  // Each failed log write prints one console line. Keep the test output clean.
  let errors;
  beforeEach(() => {
    errors = mock.method(console, 'error', () => {});
  });
  afterEach(() => errors.mock.restore());

  test('initialize answers, and writes no log entry', async () => {
    const env = makeEnv();
    const out = await send(env, { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', clientInfo: { name: 'Muse' } } });
    assert.equal(out.error, undefined);
    assert.equal(out.result.protocolVersion, '2025-06-18');
    assert.equal(out.result.serverInfo.name, 'whim');
    assert.equal(env.LOG.puts, 0);
  });

  test('every tool answers normally and saves its row in D1', async () => {
    const env = makeEnv();
    const count = (table) => env.DB.count(table, 'person_id = ?', PERSON);

    const pick = ok(await call(env, 'get_activity_recommendation', { reason: 'ask' }));
    const id = pick.structuredContent.recommendation_id;
    assert.match(id, /^r_[0-9a-f]{32}$/);
    assert.equal(pick.structuredContent.idea, 'Harbour Museum');
    assert.equal(count('recommendations'), 1);
    assert.equal(count('requests'), 1);

    ok(await call(env, 'get_activity_details', { recommendation_id: id }));
    assert.equal(env.DB.count('history', "person_id = ? AND kind = 'details_request'", PERSON), 1);

    const reply = ok(await call(env, 'record_reply', { recommendation_id: id, choice: 'yes' }));
    assert.match(reply.content[0].text, /^Recorded: yes/);
    assert.deepEqual(env.DB.rows('SELECT answer FROM replies WHERE person_id = ?', PERSON), [{ answer: 'yes' }]);

    const feedback = ok(await call(env, 'record_feedback', { recommendation_id: id, done: true, rating: 4 }));
    assert.equal(feedback.content[0].text, 'Recorded feedback: done yes');
    assert.deepEqual(env.DB.rows('SELECT outcome, rating FROM outcomes WHERE person_id = ?', PERSON), [{ outcome: 'went', rating: 4 }]);

    ok(await call(env, 'record_person_data', { facts: [{ name: 'home_area', value: 'Mission', source: 'muse' }] }));
    assert.deepEqual(env.DB.rows('SELECT name FROM person_facts WHERE person_id = ?', PERSON), [{ name: 'home_area' }]);

    // A daily pick the next day, and Muse's report on it.
    const nextNoon = new Date('2026-12-11T20:00:00Z');
    const daily = ok(await call(env, 'get_activity_recommendation', { reason: 'daily' }, { now: nextNoon }));
    const dailyId = daily.structuredContent.recommendation_id;
    assert.match(dailyId, /^r_[0-9a-f]{32}$/);
    const report = ok(await call(env, 'report_recommendation', { recommendation_id: dailyId, report: 'served' }, { now: nextNoon }));
    assert.deepEqual(report.structuredContent, { recorded: 'served' });
    assert.deepEqual(env.DB.rows('SELECT state, report FROM recommendations WHERE id = ?', dailyId), [{ state: 'served', report: 'served' }]);

    // Each tool tried to log, and each failed write was dropped with one console line. The yes also tried to save
    // the check-in state, which was already best-effort.
    assert.ok(env.LOG.logPuts >= 7, String(env.LOG.logPuts));
    assert.equal(errors.mock.calls.filter((c) => c.arguments[0] === 'whim: log write failed').length, env.LOG.logPuts);
    // No database fault came of it: the failed writes never reached the database code.
    assert.equal(env.DB.count('recommendations'), 2);
  });
});

describe('the log goes out after the answer', { skip }, () => {
  test('with a ctx, the call answers while the KV write is still pending, and hands the write to waitUntil', async () => {
    // A KV that never finishes a write.
    const LOG = { puts: 0, put() { this.puts += 1; return new Promise(() => {}); }, async get() { return null; } };
    const env = makeEnv(LOG);
    const waits = [];
    const ctx = { waitUntil: (p) => waits.push(p), passThroughOnException() {} };
    const out = await call(env, 'get_activity_recommendation', { reason: 'ask' }, { ctx });
    ok(out);
    assert.equal(env.DB.count('recommendations'), 1);
    assert.equal(waits.length, 1);
    assert.equal(LOG.puts, 1);
  });

  test('a log write runs only after the database writes of the call', async () => {
    const env = makeEnv({ get: async () => null, put: async () => {} });
    const id = ok(await call(env, 'get_activity_recommendation', { reason: 'ask' })).structuredContent.recommendation_id;
    // Each log write records the rows the database held at that moment.
    const seen = [];
    env.LOG.put = async (key, value) => {
      if (!key.startsWith('log:')) return; // the check-in state, which is not a log entry
      seen.push({ kind: JSON.parse(value).kind, replies: env.DB.count('replies'), outcomes: env.DB.count('outcomes'), history: env.DB.count('history') });
    };
    ok(await call(env, 'get_activity_details', { recommendation_id: id }));
    ok(await call(env, 'record_reply', { recommendation_id: id, choice: 'yes' }));
    ok(await call(env, 'record_feedback', { recommendation_id: id, done: true }));
    assert.deepEqual(
      seen.map((s) => [s.kind, s.history > 0, s.replies, s.outcomes]),
      [
        ['details', true, 0, 0],
        ['reply', true, 1, 0],
        ['feedback', true, 1, 1],
      ],
    );
  });

  test('a ctx whose waitUntil throws: the call awaits the writes itself and still answers', async () => {
    const env = makeEnv({ puts: 0, async put() { this.puts += 1; }, async get() { return null; } });
    const ctx = { waitUntil() { throw new Error('no waitUntil here'); } };
    ok(await call(env, 'get_activity_recommendation', { reason: 'ask' }, { ctx }));
    assert.equal(env.LOG.puts, 1);
  });
});
