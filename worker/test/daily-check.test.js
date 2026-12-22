// The daily check line, pause and resume, the agent on each request, the daily cap on tool calls, and the duration in
// the log. Whim cannot start a conversation, so daily picks need the agent's own scheduler: a result for a request the
// person made says "Daily check: not set up" when no daily call came for 3 days. The design is "Proactive
// recommendations" and "Pause and resume" in planning/03-architecture.md, and ARCHITECTURE.md 2.9 and 2.11.
// Every test drives the tool handlers the way the whim host does, on an in-memory D1 that runs the real migrations.
import { test, describe, mock } from 'node:test';
import assert from 'node:assert/strict';
import { mcpDeps } from '../src/index.js';
import { handleMcp, CALL_CAP, CALL_CAP_TEXT, LOG_DAILY_CALLS } from '../src/mcp.js';
import { BASE_PNGS } from './support/card-pngs.js';
import { FakeD1, sqliteAvailable } from './support/fake-d1.js';
import { addActivity, withSfZone } from './support/activities.js';
import { TIMED_KINDS } from './support/log.js';

const skip = sqliteAvailable ? false : 'node:sqlite is not available in this Node version';

const ORIGIN = 'https://whim.finlaycrasnier.com';
const PERSON = `u_${'d'.repeat(32)}`;
const LINE = 'Daily check: not set up';

class FakeKV {
  constructor() {
    this.map = new Map();
  }
  async put(key, value) {
    this.map.set(key, value);
  }
  async get(key) {
    return this.map.has(key) ? this.map.get(key) : null;
  }
  // The log entries as written, ms included.
  entries() {
    return [...this.map.entries()].filter(([k]) => k.startsWith('log:')).map(([, v]) => JSON.parse(v));
  }
}

// Two always-open activities, so a daily check and a later request each get a pick.
function makeEnv() {
  const DB = new FakeD1();
  addActivity(DB, { public_id: 'tm01', title: 'Harbour Museum', sentiment_mark: 5, price_amount: 2500 });
  addActivity(DB, { public_id: 'tm03', title: 'Night Market', kind: 'food_and_drink', sentiment_mark: 4, price_amount: 0 });
  return { LOG: new FakeKV(), DB };
}

// Noon in San Francisco on a date.
const noon = (date) => `${date}T20:00:00Z`;

// Calls one tool as PERSON at `at` (UTC text). agent is the agent's name as the sign-in layer passes it.
async function call(env, name, args = {}, { at = noon('2026-12-10'), agent = undefined, person = PERSON } = {}) {
  const request = new Request(`${ORIGIN}/mcp`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: withSfZone(name, args, env, person) } }),
  });
  const logData = agent === undefined ? { userId: person } : { userId: person, agent };
  const deps = { ...mcpDeps(env, request, { route: '/mcp', origin: ORIGIN, base: '', logData }), now: () => new Date(at), cardPngs: BASE_PNGS };
  return (await (await handleMcp(request, deps)).json()).result;
}

const recommend = (env, reason, opts) => call(env, 'get_activity_recommendation', reason ? { reason } : {}, opts);
const text = (out) => out.content[0].text;
const hasLine = (out) => text(out).endsWith(`\n\n${LINE}`) && out.structuredContent.daily_check === 'not_set_up';
const lacksLine = (out) => !text(out).includes(LINE) && !('daily_check' in (out.structuredContent ?? {}));
const shownAt = (env) => env.DB.rows('SELECT daily_check_shown_at AS at FROM people WHERE id = ?', PERSON)[0]?.at ?? null;
const requests = (env) => env.DB.rows('SELECT reason, result, result_reason, agent FROM requests ORDER BY id');
// Every pick leaves the museum out for 30 days, so the test that needs many picks adds fresh activities.
const addFresh = (env, n) => {
  for (let i = 0; i < n; i++) addActivity(env.DB, { public_id: `fr${String(i).padStart(2, '0')}`, title: `Fresh ${i}`, sentiment_mark: 5, price_amount: 0, kind: 'outdoors' });
};

describe('the line "Daily check: not set up"', { skip }, () => {
  test('a first pick carries it, and so does a second first pick the same day', async () => {
    const env = makeEnv();
    const first = await recommend(env, 'first');
    assert.ok(first.structuredContent.recommendation_id);
    assert.ok(hasLine(first), text(first));
    assert.equal(shownAt(env), '2026-12-10T20:00:00Z');
    const again = await recommend(env, 'first', { at: '2026-12-10T21:00:00Z' });
    assert.ok(hasLine(again), 'a first pick always carries it');
    assert.equal(shownAt(env), '2026-12-10T21:00:00Z');
  });

  test('an ask carries it when no daily call came in the last 3 days, and then not again for 7 days', async () => {
    const env = makeEnv();
    addFresh(env, 4);
    // A daily call 4 days before is too old to count.
    await recommend(env, 'daily', { at: noon('2026-12-06') });
    const ask = await recommend(env, 'ask', { at: '2026-12-10T21:00:00Z' });
    assert.ok(ask.structuredContent.recommendation_id);
    assert.ok(hasLine(ask), text(ask));
    // A call with no reason is an ask too, and the line rests for 7 days.
    assert.ok(lacksLine(await recommend(env, null, { at: noon('2026-12-12') })));
    assert.ok(lacksLine(await recommend(env, 'ask', { at: '2026-12-17T20:59:59Z' })));
    assert.equal(shownAt(env), '2026-12-10T21:00:00Z');
    // 7 days after it went out, it comes back.
    assert.ok(hasLine(await recommend(env, 'ask', { at: '2026-12-17T21:00:00Z' })));
  });

  test('no line while a daily call came in the last 3 days, and no read of requests rows on a daily call', async () => {
    const env = makeEnv();
    env.DB.calls.length = 0;
    const daily = await recommend(env, 'daily', { at: noon('2026-12-08') });
    assert.ok(daily.structuredContent.recommendation_id);
    assert.ok(lacksLine(daily), 'never on a daily call');
    assert.equal(env.DB.calls.some((sql) => sql.includes("reason = 'daily' AND received_at >=")), false);
    const ask = await recommend(env, 'ask', { at: noon('2026-12-10') });
    assert.ok(ask.structuredContent.recommendation_id);
    assert.ok(lacksLine(ask));
    assert.equal(shownAt(env), null);
  });

  test('a nothing answer carries it too; a daily nothing never does, and its request counts as a running check', async () => {
    const env = { LOG: new FakeKV(), DB: new FakeD1() };
    const nothing = await recommend(env, 'ask');
    assert.deepEqual(nothing.structuredContent, { result: 'nothing', daily_check: 'not_set_up' });
    assert.equal(text(nothing), `Result: nothing fits\n\n${LINE}`);
    const daily = await recommend(env, 'daily', { at: noon('2026-12-18') });
    assert.deepEqual(daily, { content: [{ type: 'text', text: 'Result: nothing fits' }], structuredContent: { result: 'nothing' } });
    assert.ok(lacksLine(await recommend(env, 'ask', { at: noon('2026-12-19') })));
  });

  test('a could-not-pick answer to a first pick carries it', async () => {
    const env = makeEnv();
    const failing = { matchActivity: async () => { throw new Error('D1_ERROR: boom'); } };
    const request = new Request(`${ORIGIN}/mcp`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'get_activity_recommendation', arguments: withSfZone('get_activity_recommendation', { reason: 'first' }, env, PERSON) } }),
    });
    const deps = { ...mcpDeps(env, request, { route: '/mcp', origin: ORIGIN, base: '', logData: { userId: PERSON } }), now: () => new Date(noon('2026-12-10')), cardPngs: BASE_PNGS, ...failing };
    const out = (await (await handleMcp(request, deps)).json()).result;
    assert.equal(out.structuredContent.result, 'could_not_pick');
    // The fault turned the database off for the call, so the time it went out is not stored, and a first pick shows it anyway.
    assert.ok(hasLine(out));
    assert.equal(shownAt(env), null);
  });

  test('no line while the person paused daily picks; it can come back after resume', async () => {
    const env = makeEnv();
    assert.equal(text(await call(env, 'record_reply', { choice: 'pause' })), 'Daily picks: paused');
    assert.ok(lacksLine(await recommend(env, 'ask', { at: '2026-12-10T21:00:00Z' })));
    assert.ok(lacksLine(await recommend(env, 'first', { at: '2026-12-10T21:30:00Z' })), 'not even on a first pick');
    assert.equal(shownAt(env), null);
    assert.equal(text(await call(env, 'record_reply', { choice: 'resume' }, { at: '2026-12-10T22:00:00Z' })), 'Daily picks: on');
    assert.ok(hasLine(await recommend(env, 'ask', { at: '2026-12-10T22:30:00Z' })));
  });

  test('a refused write never fails the call: an ask then carries no line, a first pick still does', async () => {
    const env = makeEnv();
    env.DB.refuseWrites();
    const ask = await recommend(env, 'ask');
    assert.equal(ask.isError, undefined);
    assert.ok(ask.structuredContent.recommendation_id);
    assert.ok(lacksLine(ask), 'an unrecorded line could nag');
    const first = await recommend(env, 'first', { at: '2026-12-10T20:05:00Z' });
    assert.equal(first.isError, undefined);
    assert.ok(hasLine(first));
    assert.equal(shownAt(env), null);
  });

  test('record_person_data carries it with Interview: done, and not while a daily check runs', async () => {
    const env = makeEnv();
    // The Worker has no interview pictures here, so the interview is done at once.
    const done = await call(env, 'record_person_data', {});
    assert.deepEqual(text(done).split('\n').slice(-3), ['Interview: done', '', LINE]);
    assert.equal(done.structuredContent.daily_check, 'not_set_up');
    assert.equal(shownAt(env), '2026-12-10T20:00:00Z');

    const env2 = makeEnv();
    await recommend(env2, 'daily', { at: noon('2026-12-09') });
    const running = await call(env2, 'record_person_data', {});
    assert.equal(text(running).split('\n').at(-1), 'Interview: done');
    assert.equal('daily_check' in running.structuredContent, false);
  });

  test('a daily call Whim cannot place counts as a running daily check', async () => {
    const env = makeEnv();
    const placed = await recommend(env, 'daily', { at: noon('2026-12-08') });
    assert.ok(placed.structuredContent.recommendation_id);
    // The device is in Tokyo, far from the San Francisco home: the daily call is away and stores no request.
    const away = await call(env, 'get_activity_recommendation', { reason: 'daily', time_zone: 'Asia/Tokyo' }, { at: noon('2026-12-09') });
    assert.deepEqual(away.structuredContent, { result: 'nothing' });
    assert.equal(requests(env).filter((r) => r.reason === 'daily').length, 1);
    assert.deepEqual(env.DB.rows('SELECT last_daily_check_at AS at FROM people WHERE id = ?', PERSON), [{ at: '2026-12-09T20:00:00Z' }]);
    // More than 3 days after the stored daily request, only the away call shows the check runs.
    const ask = await recommend(env, 'ask', { at: '2026-12-11T21:00:00Z' });
    assert.ok(ask.structuredContent.recommendation_id);
    assert.ok(lacksLine(ask));
    assert.equal(shownAt(env), null);
  });

  test('a daily call while paused counts as a running daily check after resume', async () => {
    const env = makeEnv();
    await call(env, 'record_reply', { choice: 'pause' }, { at: noon('2026-12-08') });
    const daily = await recommend(env, 'daily', { at: noon('2026-12-09') });
    assert.deepEqual(daily.structuredContent, { result: 'nothing' });
    assert.deepEqual(env.DB.rows('SELECT last_daily_check_at AS at FROM people WHERE id = ?', PERSON), [{ at: '2026-12-09T20:00:00Z' }]);
    await call(env, 'record_reply', { choice: 'resume' }, { at: noon('2026-12-10') });
    assert.ok(lacksLine(await recommend(env, 'ask', { at: '2026-12-10T21:00:00Z' })));
    assert.equal(shownAt(env), null);
  });
});

describe('pause and resume with record_reply', { skip }, () => {
  test('a pause withdraws the waiting daily pick; a paused daily check gets nothing, stored with reason paused', async () => {
    const env = makeEnv();
    const daily = await recommend(env, 'daily', { at: '2026-12-10T17:00:00Z' });
    const id = daily.structuredContent.recommendation_id;
    const paused = await call(env, 'record_reply', { choice: 'pause' }, { at: '2026-12-10T18:00:00Z' });
    assert.deepEqual(paused.content, [{ type: 'text', text: 'Daily picks: paused' }]);
    assert.deepEqual(paused.structuredContent, { recorded: 'pause', daily_picks: 'paused' });
    assert.deepEqual(env.DB.rows('SELECT state, withdrawn_at FROM recommendations WHERE id = ?', id), [{ state: 'withdrawn', withdrawn_at: '2026-12-10T18:00:00Z' }]);
    assert.deepEqual(env.DB.rows('SELECT paused, pause_ends_on FROM people WHERE id = ?', PERSON), [{ paused: 1, pause_ends_on: null }]);
    assert.deepEqual(env.DB.rows('SELECT kind, details FROM history'), [{ kind: 'pause', details: null }]);

    const later = await recommend(env, 'daily', { at: noon('2026-12-11') });
    assert.deepEqual(later.structuredContent, { result: 'nothing' });
    assert.equal(requests(env).at(-1).result_reason, 'paused');
    assert.deepEqual(requests(env).at(-1), { reason: 'daily', result: 'nothing', result_reason: 'paused', agent: null });
    const view = env.LOG.entries().filter((e) => e.kind === 'view').at(-1).data;
    assert.equal(view.paused, true);

    // A request the person makes is always answered.
    const ask = await recommend(env, 'ask', { at: '2026-12-11T21:00:00Z' });
    assert.ok(ask.structuredContent.recommendation_id);

    const resumed = await call(env, 'record_reply', { choice: 'resume' }, { at: '2026-12-11T22:00:00Z' });
    assert.deepEqual(resumed.content, [{ type: 'text', text: 'Daily picks: on' }]);
    assert.deepEqual(resumed.structuredContent, { recorded: 'resume', daily_picks: 'on' });
    assert.deepEqual(env.DB.rows('SELECT paused, pause_ends_on FROM people WHERE id = ?', PERSON), [{ paused: 0, pause_ends_on: null }]);
    const back = await recommend(env, 'daily', { at: noon('2026-12-12') });
    assert.ok(back.structuredContent.recommendation_id, 'daily picks are on again');
  });

  test('a pause with an end date ends on that date, by the person\'s local day', async () => {
    const env = makeEnv();
    const out = await call(env, 'record_reply', { choice: 'pause', until: '2026-12-12' });
    assert.equal(text(out), 'Daily picks: paused until 2026-12-12');
    assert.deepEqual(out.structuredContent, { recorded: 'pause', daily_picks: 'paused', until: '2026-12-12' });
    assert.deepEqual(env.DB.rows('SELECT details FROM history'), [{ details: '{"until":"2026-12-12"}' }]);
    // 23:00 on 11 December in San Francisco is 12 December in UTC: still the 11th there, so still paused.
    assert.deepEqual((await recommend(env, 'daily', { at: '2026-12-12T07:00:00Z' })).structuredContent, { result: 'nothing' });
    const on = await recommend(env, 'daily', { at: noon('2026-12-12') });
    assert.ok(on.structuredContent.recommendation_id);
  });

  test('pause and resume need no recommendation_id, and a bad end date is refused before anything is stored', async () => {
    const env = makeEnv();
    for (const until of ['2026-13-01', '12/12/2026', '2026-12-08', '2027-12-11', 20261212]) {
      const out = await call(env, 'record_reply', { choice: 'pause', until });
      assert.equal(out.isError, true, String(until));
      assert.match(text(out), /^Invalid until: use the local date daily picks start again, as YYYY-MM-DD, at most 365 days ahead/);
    }
    assert.equal(env.DB.count('history'), 0);
    assert.ok((await call(env, 'record_reply', { choice: 'pause', until: '2027-12-10' })).structuredContent.until);
    assert.match(text(await call(env, 'record_reply', { choice: 'maybe' })), /^Invalid recommendation_id/);
    assert.match(text(await call(env, 'record_reply', { recommendation_id: 'sf01-2026-12-01', choice: 'maybe' })), /'pause' or 'resume'/);
    // No signed-in person: nothing can be stored, and the answer says so.
    const none = await call(env, 'record_reply', { choice: 'pause' }, { person: 'u_test' });
    assert.deepEqual(none, { content: [{ type: 'text', text: 'Whim could not save that. Try again later.' }], isError: true });
  });

  test('a pause refused by the daily write limit says nothing was saved', async () => {
    const env = makeEnv();
    env.DB.refuseWrites();
    const out = await call(env, 'record_reply', { choice: 'pause' });
    assert.equal(out.isError, true);
    assert.match(text(out), /it has used its database writes for today/);
  });
});

describe('the agent on each request', { skip }, () => {
  test('the agent name from the sign-in is stored on the request and in every log entry', async () => {
    const env = makeEnv();
    await recommend(env, 'ask', { agent: 'meta ai' });
    await call(env, 'record_reply', { choice: 'pause' }, { agent: 'meta ai', at: '2026-12-10T21:00:00Z' });
    await recommend(env, 'daily', { agent: 'meta ai', at: noon('2026-12-11') });
    assert.deepEqual(requests(env).map((r) => r.agent), ['meta ai', 'meta ai']);
    const entries = env.LOG.entries();
    assert.ok(entries.length >= 3);
    for (const e of entries) assert.equal(e.data.agent, 'meta ai', e.kind);
  });

  test('a grant with no agent stores null and logs null', async () => {
    const env = makeEnv();
    await recommend(env, 'ask', { agent: null });
    assert.deepEqual(requests(env).map((r) => r.agent), [null]);
    for (const e of env.LOG.entries()) assert.equal(e.data.agent, null, e.kind);
  });
});

describe('the daily cap on tool calls', { skip }, () => {
  const setCount = (env, day, n) => env.DB.db.prepare('UPDATE people SET calls_day = ?, calls_count = ? WHERE id = ?').run(day, n, PERSON);
  const countOf = (env) => env.DB.rows('SELECT calls_day, calls_count FROM people WHERE id = ?', PERSON)[0];

  test('a person with no row yet is counted from the first call', async () => {
    const env = makeEnv();
    const out = await call(env, 'record_reply', { recommendation_id: 'sf01-2026-12-01', choice: 'no' });
    assert.equal(out.isError, true);
    assert.deepEqual(countOf(env), { calls_day: '2026-12-10', calls_count: 1 });
    await call(env, 'record_reply', { recommendation_id: 'sf01-2026-12-01', choice: 'not-now' });
    assert.deepEqual(countOf(env), { calls_day: '2026-12-10', calls_count: 2 });
  });

  test(`call ${CALL_CAP} goes ahead; later calls that day are refused with no other work and one log entry`, async () => {
    const env = makeEnv();
    await call(env, 'record_reply', { choice: 'resume' });
    setCount(env, '2026-12-10', CALL_CAP - 1);
    assert.ok((await recommend(env, 'ask')).structuredContent.recommendation_id, `call ${CALL_CAP}`);
    assert.equal(countOf(env).calls_count, CALL_CAP);
    const requestsBefore = env.DB.count('requests');
    env.DB.calls.length = 0;
    for (const at of ['2026-12-10T21:00:00Z', '2026-12-10T22:00:00Z', '2026-12-10T23:00:00Z']) {
      const out = await recommend(env, 'ask', { at });
      assert.deepEqual(out, { content: [{ type: 'text', text: CALL_CAP_TEXT }], isError: true });
    }
    // One statement per refused call, the count, and no other database work.
    assert.equal(env.DB.calls.length, 3);
    assert.ok(env.DB.calls.every((sql) => sql.includes('calls_count')));
    assert.equal(env.DB.count('requests'), requestsBefore);
    // The count stops at the first refusal, so later refusals write nothing.
    assert.equal(countOf(env).calls_count, CALL_CAP + 1);
    const capLogs = env.LOG.entries().filter((e) => e.kind === 'call_cap');
    assert.deepEqual(capLogs.map((e) => e.data), [{ source: 'mcp', tool: 'get_activity_recommendation', cap: CALL_CAP, userId: PERSON }]);
    // A new UTC day starts the count again.
    assert.ok((await recommend(env, 'ask', { at: noon('2026-12-11') })).structuredContent.recommendation_id);
    assert.deepEqual(countOf(env), { calls_day: '2026-12-11', calls_count: 1 });
  });

  test('when D1 refuses the count for its daily write limit, the call goes ahead', async () => {
    const env = makeEnv();
    await call(env, 'record_reply', { choice: 'resume' });
    setCount(env, '2026-12-10', CALL_CAP + 1);
    env.DB.refuseWrites();
    const out = await recommend(env, 'ask');
    assert.equal(out.isError, undefined);
    assert.ok(out.structuredContent.recommendation_id);
  });
});

describe('the daily cap on the log', { skip }, () => {
  test('past the cap, calls by everyone together write no log entry and still work', async () => {
    const env = makeEnv();
    const other = env.DB.db.prepare('INSERT INTO people (id, calls_day, calls_count) VALUES (?, ?, ?)');
    // Yesterday's calls do not count.
    other.run(`u_${'1'.repeat(32)}`, '2026-12-10', CALL_CAP);
    other.run(`u_${'2'.repeat(32)}`, '2026-12-10', LOG_DAILY_CALLS - CALL_CAP - 1);
    other.run(`u_${'3'.repeat(32)}`, '2026-12-09', CALL_CAP);
    await call(env, 'record_reply', { choice: 'resume' });
    const before = env.LOG.entries().length;
    assert.equal(before, 1);
    const warn = mock.method(console, 'warn', () => {});
    try {
      assert.ok((await recommend(env, 'ask')).structuredContent.recommendation_id);
      await call(env, 'record_reply', { choice: 'resume' });
      assert.equal(warn.mock.calls.length, 1);
    } finally {
      warn.mock.restore();
    }
    assert.equal(env.LOG.entries().length, before);
    // A new UTC day starts again.
    await recommend(env, 'ask', { at: noon('2026-12-11') });
    assert.ok(env.LOG.entries().length > before);
  });
});

describe('the duration of each tool call in the log', { skip }, () => {
  test('view, person_data, reply, feedback, report and details entries carry ms, and feedback carries no words', async () => {
    const env = makeEnv();
    const daily = await recommend(env, 'daily');
    const id = daily.structuredContent.recommendation_id;
    await call(env, 'report_recommendation', { recommendation_id: id, report: 'served' });
    await call(env, 'get_activity_details', { recommendation_id: id });
    await call(env, 'record_reply', { recommendation_id: id, choice: 'yes' });
    await call(env, 'record_feedback', { recommendation_id: id, done: true, liked: 'the ships', comment: 'great day out' });
    await call(env, 'record_person_data', {});
    const entries = env.LOG.entries();
    assert.deepEqual([...new Set(entries.map((e) => e.kind))].sort(), [...TIMED_KINDS].sort());
    for (const e of entries) assert.ok(Number.isInteger(e.data.ms) && e.data.ms >= 0, e.kind);
    const feedback = entries.find((e) => e.kind === 'feedback').data;
    assert.deepEqual(feedback.texts, ['liked', 'comment']);
    const all = JSON.stringify(entries);
    for (const words of ['the ships', 'great day out']) assert.equal(all.includes(words), false, words);
  });
});
