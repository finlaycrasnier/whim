// The daily (unasked) pick: its send-by time, Muse's report with report_recommendation, the states the report
// moves, and a pick held back while a check-in is due. The design is "Proactive recommendations", "The report",
// "States of a recommendation" and "One unasked message a day" in planning/03-architecture.md.
// Every test drives the tool handlers the way the whim host does, on an in-memory D1 that runs the real migrations.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { mcpDeps } from '../src/index.js';
import { handleMcp } from '../src/mcp.js';
import { DAY_HELD, SAME_ASK } from '../src/records.js';
import { NOTHING_PASSED } from '../src/matching/index.js';
import { BASE_PNGS } from './support/card-pngs.js';
import { FakeD1, sqliteAvailable } from './support/fake-d1.js';
import { addActivity, addSession, withSfZone } from './support/activities.js';
import { withoutMs } from './support/log.js';

const skip = sqliteAvailable ? false : 'node:sqlite is not available in this Node version';

const ORIGIN = 'https://whim.finlaycrasnier.com';
const PERSON_A = `u_${'a'.repeat(32)}`;
const PERSON_B = `u_${'b'.repeat(32)}`;
const UNKNOWN = 'Unknown recommendation_id: use the value returned by get_activity_recommendation, for example r_5f0c3e9a1b7d4e2f8a6c0b9d3e1f7a2c.';
const SAVE_FAILED = 'Whim could not save that. Try again later.';
const NOTHING = { result: 'nothing' };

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
  entries() {
    return [...this.map.entries()].filter(([k]) => k.startsWith('log:')).map(([, v]) => withoutMs(JSON.parse(v)));
  }
}

// The museum (mark 5, always open) wins a check at noon. The market (mark 4, always open, another kind, so the
// same-kind step after a museum pick leaves it at 4) comes next.
function makeEnv() {
  const DB = new FakeD1();
  addActivity(DB, { public_id: 'tm01', title: 'Harbour Museum', place_name: 'Harbour Museum', sentiment_mark: 5, price_amount: 2500 });
  addActivity(DB, { public_id: 'tm03', title: 'Night Market', place_name: 'Market Hall', kind: 'food_and_drink', sentiment_mark: 4, price_amount: 0 });
  return { LOG: new FakeKV(), DB };
}

// A database with one activity only.
function envWith(fields, sessions = []) {
  const DB = new FakeD1();
  const a = addActivity(DB, { public_id: 'ev01', title: 'Only Event', sentiment_mark: 5, price_amount: 1000, ...fields });
  for (const s of sessions) addSession(DB, a.id, s);
  return { LOG: new FakeKV(), DB };
}

// Noon in San Francisco on a date, which is that date there.
const noon = (date) => new Date(`${date}T20:00:00Z`);

// Calls one tool as `person` at noon on `date`, or at `at` (a UTC text) when given.
async function call(env, name, args, { person = PERSON_A, date = '2026-12-10', at = null } = {}) {
  const request = new Request(`${ORIGIN}/mcp`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: withSfZone(name, args, env, person) } }),
  });
  const deps = {
    ...mcpDeps(env, request, { route: '/mcp', origin: ORIGIN, base: '', logData: { userId: person } }),
    now: () => (at ? new Date(at) : noon(date)),
    cardPngs: BASE_PNGS,
  };
  return (await (await handleMcp(request, deps)).json()).result;
}

const daily = (env, opts = {}) => call(env, 'get_activity_recommendation', { reason: 'daily', ...(opts.args ?? {}) }, opts);
const ask = (env, opts = {}) => call(env, 'get_activity_recommendation', { reason: 'ask', ...(opts.args ?? {}) }, opts);
const report = (env, id, value, opts = {}) => call(env, 'report_recommendation', { recommendation_id: id, report: value }, opts);
const idOf = (result) => result.structuredContent.recommendation_id;
const ideaOf = (result) => result.structuredContent.idea;
const lines = (result) => result.content[0].text.split('\n');
const rec = (env, id) => env.DB.rows('SELECT * FROM recommendations WHERE id = ?', id)[0];
const requests = (env) => env.DB.rows('SELECT * FROM requests ORDER BY id');
const reportLogs = (env) => env.LOG.entries().filter((e) => e.kind === 'report').map((e) => e.data);

describe('the send-by time of a daily pick', { skip }, () => {
  test('a session that needs booking: the booking close minus the notice comes first', async () => {
    // 20:00 to 22:00 tonight, booking two hours ahead: the booking closes at 18:00, so the send-by time is 17:00.
    // The start minus the 10 minute trip and the 60 minute notice would be 18:50.
    const env = envWith({ hours_kind: null, booking_required: 1, booking_lead_hours: 2 }, [
      { starts_at: '2026-12-11T04:00:00Z', ends_at: '2026-12-11T06:00:00Z' },
    ]);
    const out = await daily(env);
    assert.equal(out.structuredContent.send_by, '2026-12-10T17:00:00-08:00');
    assert.equal(out.structuredContent.booking_closes, '2026-12-10T18:00:00-08:00');
    const ls = lines(out);
    const ask = ls.indexOf('Ask: whether they want to go');
    // The send-by lines come right after the Ask, before the details for later.
    assert.deepEqual(ls.slice(ask + 1, ask + 3), ['Send by: 2026-12-10T17:00:00-08:00', 'Booking closes: 2026-12-10T18:00:00-08:00']);
    const row = rec(env, idOf(out));
    assert.deepEqual([row.state, row.send_by_at, row.booking_closes_at], ['waiting', '2026-12-11T01:00:00Z', '2026-12-11T02:00:00Z']);
  });

  test('an event weeks ahead must still go out by the end of the day', async () => {
    const env = envWith({ hours_kind: null }, [{ starts_at: '2027-01-10T04:00:00Z', ends_at: '2027-01-10T06:00:00Z' }]);
    const out = await daily(env, { args: { when: [{ start: '2027-01-09T18:00:00-08:00', end: '2027-01-09T23:00:00-08:00' }] } });
    assert.equal(ideaOf(out), 'Only Event');
    assert.equal(out.structuredContent.send_by, '2026-12-11T00:00:00-08:00');
    assert.equal(rec(env, idOf(out)).send_by_at, '2026-12-11T08:00:00Z');
  });

  test('a daily check leaves out an activity whose send-by time is already past; a request still gets it', async () => {
    // 13:00 today, checked at noon: 13:00 minus the trip and the notice is 11:50, already past.
    const env = envWith({ hours_kind: null }, [{ starts_at: '2026-12-10T21:00:00Z', ends_at: '2026-12-10T22:00:00Z' }]);
    const out = await daily(env);
    assert.deepEqual(out.structuredContent, NOTHING);
    const [req] = requests(env);
    assert.deepEqual([req.result, req.result_reason, JSON.parse(req.filter_counts).send_by], ['nothing', NOTHING_PASSED, 1]);
    const asked = await ask(env);
    assert.equal(ideaOf(asked), 'Only Event');
    // A pick the person asked for carries no send-by time.
    assert.equal('send_by' in asked.structuredContent, false);
    assert.equal(lines(asked).some((l) => l.startsWith('Send by:')), false);
    assert.equal(rec(env, idOf(asked)).send_by_at, null);
  });

  test('a repeat of the waiting pick shows the same send-by time', async () => {
    const env = makeEnv();
    const first = await daily(env);
    const again = await daily(env, { at: '2026-12-10T23:00:00Z' });
    assert.equal(idOf(again), idOf(first));
    assert.equal(again.structuredContent.send_by, first.structuredContent.send_by);
  });
});

describe('report_recommendation and the states it moves', { skip }, () => {
  test('served: the pick is served, the report is kept, and the day gets nothing more', async () => {
    const env = makeEnv();
    const id = idOf(await daily(env));
    const out = await report(env, id, 'served', { at: '2026-12-10T21:00:00Z' });
    assert.deepEqual(out.content, [{ type: 'text', text: 'Recorded: served' }]);
    assert.deepEqual(out.structuredContent, { recorded: 'served' });
    const row = rec(env, id);
    assert.deepEqual([row.state, row.served_at, row.report, row.reported_at], ['served', '2026-12-10T21:00:00Z', 'served', '2026-12-10T21:00:00Z']);
    assert.deepEqual((await daily(env, { at: '2026-12-11T03:00:00Z' })).structuredContent, NOTHING);
    assert.equal(requests(env)[1].result_reason, DAY_HELD);
    assert.deepEqual(reportLogs(env), [{ source: 'mcp', recommendationId: id, report: 'served', recorded: 'served', state: 'served', userId: PERSON_A }]);
  });

  test('dropped before the send-by time: the day is free, and the fresh pick leaves out the dropped activity', async () => {
    const env = makeEnv();
    const first = await daily(env);
    assert.equal(ideaOf(first), 'Harbour Museum');
    const out = await report(env, idOf(first), 'dropped', { at: '2026-12-10T22:00:00Z' });
    assert.equal(out.structuredContent.recorded, 'dropped');
    const row = rec(env, idOf(first));
    assert.deepEqual([row.state, row.dropped_at, row.report], ['dropped', '2026-12-10T22:00:00Z', 'dropped']);
    const fresh = await daily(env, { at: '2026-12-10T23:00:00Z' });
    assert.notEqual(idOf(fresh), idOf(first));
    assert.equal(ideaOf(fresh), 'Night Market');
    assert.equal(rec(env, idOf(fresh)).state, 'waiting');
  });

  test('a repeat of the same report changes nothing and gets the same answer; a different later report keeps the first', async () => {
    const env = makeEnv();
    const id = idOf(await daily(env));
    await report(env, id, 'served', { at: '2026-12-10T21:00:00Z' });
    const before = rec(env, id);
    const again = await report(env, id, 'served', { at: '2026-12-10T22:00:00Z' });
    assert.equal(again.content[0].text, 'Recorded: served');
    assert.deepEqual(rec(env, id), before);
    const other = await report(env, id, 'dropped', { at: '2026-12-10T22:30:00Z' });
    assert.equal(other.content[0].text, 'Recorded: served');
    assert.deepEqual(rec(env, id), before);
  });

  test('a late served counts as served, and never reopens the day', async () => {
    const env = makeEnv();
    const id = idOf(await daily(env));
    const sendBy = rec(env, id).send_by_at;
    assert.equal(sendBy, '2026-12-11T07:40:00Z');
    // A daily check after the send-by time expires the pick and gets nothing.
    assert.deepEqual((await daily(env, { at: '2026-12-11T07:45:00Z' })).structuredContent, NOTHING);
    assert.deepEqual([rec(env, id).state, rec(env, id).expired_at], ['expired', sendBy]);
    // The report arrives late: expired becomes served.
    assert.equal((await report(env, id, 'served', { at: '2026-12-11T07:50:00Z' })).structuredContent.recorded, 'served');
    assert.deepEqual([rec(env, id).state, rec(env, id).served_at, rec(env, id).report], ['served', '2026-12-11T07:50:00Z', 'served']);
    assert.deepEqual((await daily(env, { at: '2026-12-11T07:55:00Z' })).structuredContent, NOTHING);
  });

  test('a late dropped is kept as the report, and the state stays expired so the day stays held', async () => {
    const env = makeEnv();
    const id = idOf(await daily(env));
    // No check ran after the send-by time, so the pick still waits when the late report arrives.
    assert.equal((await report(env, id, 'dropped', { at: '2026-12-11T07:41:00Z' })).structuredContent.recorded, 'dropped');
    const row = rec(env, id);
    assert.deepEqual([row.state, row.expired_at, row.dropped_at, row.report], ['expired', '2026-12-11T07:40:00Z', null, 'dropped']);
    assert.deepEqual((await daily(env, { at: '2026-12-11T07:45:00Z' })).structuredContent, NOTHING);
  });

  test('served, dropped and withdrawn are final: a report on them is kept and the state stays', async () => {
    const env = makeEnv();
    const servedId = idOf(await daily(env));
    await call(env, 'record_reply', { recommendation_id: servedId, choice: 'not-now' });
    assert.equal((await report(env, servedId, 'dropped')).structuredContent.recorded, 'dropped');
    assert.deepEqual([rec(env, servedId).state, rec(env, servedId).report], ['served', 'dropped']);

    const withdrawn = makeEnv();
    const wid = idOf(await daily(withdrawn));
    withdrawn.DB.db.prepare("UPDATE recommendations SET state = 'withdrawn' WHERE id = ?").run(wid);
    assert.equal((await report(withdrawn, wid, 'served')).structuredContent.recorded, 'served');
    assert.deepEqual([rec(withdrawn, wid).state, rec(withdrawn, wid).served_at, rec(withdrawn, wid).report], ['withdrawn', null, 'served']);
  });

  test('a report on a pick the person asked for is kept, and the pick stays served', async () => {
    const env = makeEnv();
    const id = idOf(await ask(env));
    assert.equal((await report(env, id, 'dropped')).structuredContent.recorded, 'dropped');
    assert.deepEqual([rec(env, id).state, rec(env, id).report], ['served', 'dropped']);
  });

  test("an unknown id, an old-format id and another person's id get the same error and change nothing", async () => {
    const env = makeEnv();
    const id = idOf(await daily(env));
    for (const [rid, person] of [
      [`r_${'0'.repeat(32)}`, PERSON_A],
      ['sf24-2026-12-01', PERSON_A],
      [id, PERSON_B],
    ]) {
      const out = await report(env, rid, 'served', { person });
      assert.equal(out.isError, true, rid);
      assert.equal(out.content[0].text, UNKNOWN, rid);
    }
    assert.deepEqual([rec(env, id).state, rec(env, id).report], ['waiting', null]);
    assert.deepEqual(reportLogs(env), []);
  });

  test('a bad input is refused before anything is written', async () => {
    const env = makeEnv();
    const id = idOf(await daily(env));
    const bad = await report(env, id, 'ignored');
    assert.deepEqual([bad.isError, bad.content[0].text], [true, "Invalid report: use 'served' or 'dropped'."]);
    const badId = await call(env, 'report_recommendation', { recommendation_id: 'x', report: 'served' });
    assert.equal(badId.isError, true);
    assert.match(badId.content[0].text, /^Invalid recommendation_id/);
    assert.equal(rec(env, id).report, null);
  });

  test('a database fault answers that Whim could not save the report', async () => {
    const env = makeEnv();
    const id = idOf(await daily(env));
    const db = env.DB;
    env.DB = { prepare: () => ({ bind: () => ({}) }), batch: async () => { throw new Error('D1_ERROR: boom'); } };
    const out = await report(env, id, 'served');
    assert.deepEqual([out.isError, out.content[0].text], [true, SAVE_FAILED]);
    env.DB = db;
    assert.equal(rec(env, id).report, null);
  });
});

describe('two calls at the same moment', { skip }, () => {
  test('served and dropped reported at once: only one wins, and both answers name it', async () => {
    const env = makeEnv();
    const id = idOf(await daily(env));
    const [a, b] = await Promise.all([report(env, id, 'served'), report(env, id, 'dropped')]);
    const row = rec(env, id);
    assert.equal(a.structuredContent.recorded, b.structuredContent.recorded);
    assert.equal(row.report, a.structuredContent.recorded);
    // The state matches the report that won, and only that report's time is set.
    if (row.report === 'served') assert.deepEqual([row.state, row.dropped_at === null], ['served', true]);
    else assert.deepEqual([row.state, row.served_at === null], ['dropped', true]);
  });

  test('the same state change twice at once: one write changes the row, the other changes nothing', async () => {
    const env = makeEnv();
    const id = idOf(await daily(env));
    const [a, b] = await Promise.all([report(env, id, 'dropped', { at: '2026-12-10T21:00:00Z' }), report(env, id, 'dropped', { at: '2026-12-10T21:00:05Z' })]);
    assert.deepEqual([a.structuredContent.recorded, b.structuredContent.recorded], ['dropped', 'dropped']);
    const row = rec(env, id);
    // One report won: its time is both the report time and the drop time.
    assert.equal(row.state, 'dropped');
    assert.equal(row.reported_at, row.dropped_at);
    assert.ok(['2026-12-10T21:00:00Z', '2026-12-10T21:00:05Z'].includes(row.reported_at));
  });

  test('two daily checks at once get one pick with one id', async () => {
    const env = makeEnv();
    const [a, b] = await Promise.all([daily(env), daily(env)]);
    assert.equal(idOf(a), idOf(b));
    assert.equal(env.DB.count('recommendations'), 1);
    assert.deepEqual(requests(env).map((r) => r.result).sort(), ['pick', 'repeat']);
  });

  test('two identical asks at once get one pick with one id', async () => {
    const env = makeEnv();
    const [a, b] = await Promise.all([ask(env), ask(env)]);
    assert.equal(idOf(a), idOf(b));
    assert.equal(env.DB.count('recommendations'), 1);
    assert.deepEqual(requests(env).map((r) => [r.result, r.result_reason]).sort(), [['pick', null], ['repeat', SAME_ASK]]);
  });
});

// Muse sometimes calls twice for one question (live test, 12 December 2026). The second call gets the first pick again,
// so the person never loses an activity they did not see to the recent-pick rule.
describe('the same question asked twice', { skip }, () => {
  const WHEN = [{ start: '2026-12-10T18:00:00-08:00', end: '2026-12-10T22:00:00-08:00' }];
  const LATER = [{ start: '2026-12-11T18:00:00-08:00', end: '2026-12-11T22:00:00-08:00' }];

  test('the same ask 10 seconds later gets the same recommendation and stores no new one', async () => {
    const env = makeEnv();
    const first = await ask(env, { args: { when: WHEN }, at: '2026-12-10T20:00:00Z' });
    const again = await ask(env, { args: { when: WHEN }, at: '2026-12-10T20:00:10Z' });
    assert.equal(idOf(again), idOf(first));
    assert.equal(ideaOf(again), 'Harbour Museum');
    // The first answer says no daily check runs. The line rests for 7 days, so the repeat is the pick alone.
    assert.deepEqual(again.content[0].text, first.content[0].text.replace(/\n\nDaily check: not set up$/, ''));
    assert.notEqual(again.content[0].text, first.content[0].text);
    assert.equal(env.DB.count('recommendations'), 1);
    const [a, b] = requests(env);
    assert.deepEqual([a.result, b.result, b.result_reason, b.draw], ['pick', 'repeat', SAME_ASK, null]);
    const views = env.LOG.entries().filter((e) => e.kind === 'view').map((e) => e.data.result ?? 'pick');
    assert.deepEqual(views, ['pick', 'repeat']);
  });

  test('exactly 60 seconds later still repeats; 61 seconds later makes a new pick', async () => {
    const env = makeEnv();
    const first = await ask(env, { args: { when: WHEN }, at: '2026-12-10T20:00:00Z' });
    assert.equal(idOf(await ask(env, { args: { when: WHEN }, at: '2026-12-10T20:01:00Z' })), idOf(first));
    const late = await ask(env, { args: { when: WHEN }, at: '2026-12-10T20:01:01Z' });
    assert.notEqual(idOf(late), idOf(first));
    // The museum was picked a minute ago, so the recent-pick rule leaves it out.
    assert.equal(ideaOf(late), 'Night Market');
    assert.equal(env.DB.count('recommendations'), 2);
  });

  test('a different when makes a new pick', async () => {
    const env = makeEnv();
    const first = await ask(env, { args: { when: WHEN }, at: '2026-12-10T20:00:00Z' });
    const other = await ask(env, { args: { when: LATER }, at: '2026-12-10T20:00:10Z' });
    assert.notEqual(idOf(other), idOf(first));
    assert.equal(env.DB.count('recommendations'), 2);
  });

  test("another person's identical ask makes their own pick", async () => {
    const env = makeEnv();
    const a = await ask(env, { args: { when: WHEN }, at: '2026-12-10T20:00:00Z' });
    const b = await ask(env, { args: { when: WHEN }, at: '2026-12-10T20:00:05Z', person: PERSON_B });
    assert.notEqual(idOf(b), idOf(a));
    assert.equal(rec(env, idOf(b)).person_id, PERSON_B);
  });

  test('an ask that served the waiting daily pick gives that pick again, and the daily pick is not served twice', async () => {
    const env = makeEnv();
    const waiting = await daily(env, { at: '2026-12-10T19:00:00Z' });
    const first = await ask(env, { at: '2026-12-10T20:00:00Z' });
    assert.equal(idOf(first), idOf(waiting));
    const again = await ask(env, { at: '2026-12-10T20:00:20Z' });
    assert.equal(idOf(again), idOf(waiting));
    assert.equal(env.DB.count('recommendations'), 1);
    assert.equal(rec(env, idOf(waiting)).served_at, '2026-12-10T20:00:00Z');
  });

  test('a daily check is never a repeat of an ask', async () => {
    const env = makeEnv();
    const asked = await ask(env, { at: '2026-12-10T20:00:00Z' });
    const out = await daily(env, { at: '2026-12-10T20:00:10Z' });
    assert.notEqual(idOf(out), idOf(asked));
  });
});

// A stored pick is shown again only while its activity can still be attended. The matching of the second call still
// finds a live activity (the market), so the call reaches the stored pick through the repeat rule.
describe('a stored pick that can no longer be attended', { skip }, () => {
  const goneLogs = (env) => env.LOG.entries().filter((e) => e.kind === 'stored_pick_gone').map((e) => e.data);

  test('a live waiting pick is shown again as before', async () => {
    const env = makeEnv();
    const first = await daily(env, { at: '2026-12-10T19:00:00Z' });
    const again = await daily(env, { at: '2026-12-10T20:00:00Z' });
    assert.equal(idOf(again), idOf(first));
    assert.equal(ideaOf(again), 'Harbour Museum');
    assert.deepEqual(goneLogs(env), []);
  });

  test('a waiting daily pick whose activity was withdrawn gives nothing, and the pick keeps waiting', async () => {
    const env = makeEnv();
    const first = await daily(env, { at: '2026-12-10T19:00:00Z' });
    assert.equal(ideaOf(first), 'Harbour Museum');
    env.DB.db.prepare("UPDATE activities SET status = 'cancelled' WHERE public_id = 'tm01'").run();
    const again = await daily(env, { at: '2026-12-10T20:00:00Z' });
    assert.deepEqual(again.structuredContent, NOTHING);
    assert.equal(rec(env, idOf(first)).state, 'waiting');
    assert.equal(env.DB.count('recommendations'), 1);
    assert.deepEqual(goneLogs(env), [
      { source: 'mcp', gone: 'activity_unavailable', recommendationId: idOf(first), activityId: rec(env, idOf(first)).activity_id, reason: 'daily', shown: false, userId: PERSON_A },
    ]);
  });

  test('a waiting daily pick that the collector holds back gives nothing', async () => {
    const env = makeEnv();
    await daily(env, { at: '2026-12-10T19:00:00Z' });
    env.DB.db.prepare("UPDATE activities SET held_on = '2026-12-10' WHERE public_id = 'tm01'").run();
    assert.deepEqual((await daily(env, { at: '2026-12-10T20:00:00Z' })).structuredContent, NOTHING);
    assert.equal(goneLogs(env)[0].gone, 'activity_unavailable');
  });

  test('a waiting daily pick whose visit slot ended gives nothing', async () => {
    const env = makeEnv();
    const first = await daily(env, { at: '2026-12-10T19:00:00Z' });
    env.DB.db.prepare('UPDATE recommendations SET slot_ends_at = ? WHERE id = ?').run('2026-12-10T19:30:00Z', idOf(first));
    assert.deepEqual((await daily(env, { at: '2026-12-10T20:00:00Z' })).structuredContent, NOTHING);
    assert.equal(goneLogs(env)[0].gone, 'ended');
  });

  test('a waiting daily pick whose session ended or is marked past gives nothing; a live session is shown again', async () => {
    const env = envWith({ hours_kind: null }, [{ starts_at: '2026-12-11T04:00:00Z', ends_at: '2026-12-11T06:00:00Z' }]);
    addActivity(env.DB, { public_id: 'ev02', title: 'Other Event', sentiment_mark: 3, hours_kind: null });
    const first = await daily(env, { at: '2026-12-10T19:00:00Z' });
    assert.equal(ideaOf(first), 'Only Event');
    assert.equal(idOf(await daily(env, { at: '2026-12-10T19:30:00Z' })), idOf(first));
    env.DB.db.prepare('UPDATE sessions SET starts_at = ?, ends_at = ?').run('2026-12-10T19:00:00Z', '2026-12-10T19:45:00Z');
    assert.deepEqual((await daily(env, { at: '2026-12-10T20:00:00Z' })).structuredContent, NOTHING);
    assert.equal(goneLogs(env)[0].gone, 'ended');
    env.DB.db.prepare('UPDATE sessions SET starts_at = ?, ends_at = ?, is_past = 1').run('2026-12-11T04:00:00Z', '2026-12-11T06:00:00Z');
    assert.deepEqual((await daily(env, { at: '2026-12-10T20:10:00Z' })).structuredContent, NOTHING);
    assert.equal(goneLogs(env)[1].gone, 'session_unavailable');
    assert.equal(rec(env, idOf(first)).state, 'waiting');
  });

  test('a request the person made never gets nothing from this check: the stored pick is shown and the log says so', async () => {
    const env = makeEnv();
    const first = await ask(env, { at: '2026-12-10T20:00:00Z' });
    env.DB.db.prepare("UPDATE activities SET status = 'cancelled' WHERE public_id = 'tm01'").run();
    const again = await ask(env, { at: '2026-12-10T20:00:20Z' });
    assert.equal(idOf(again), idOf(first));
    assert.equal(ideaOf(again), 'Harbour Museum');
    assert.deepEqual(goneLogs(env).map((d) => [d.gone, d.reason, d.shown]), [['activity_unavailable', 'asked', true]]);
  });
});

describe('a daily pick held back while a check-in is due', { skip }, () => {
  // A yes on 10 December to the museum, whose slot ends at 01:50 on 11 December.
  async function yesYesterday(env) {
    const yes = idOf(await ask(env, { date: '2026-12-10' }));
    await call(env, 'record_reply', { recommendation_id: yes, choice: 'yes' }, { date: '2026-12-10' });
    return yes;
  }

  test('the next daily pick carries Check-in first, with no Open check-in, and the row names the check-in', async () => {
    const env = makeEnv();
    const yes = await yesYesterday(env);
    const out = await daily(env, { date: '2026-12-11' });
    assert.equal(ideaOf(out), 'Night Market');
    const checkIn = { activity: 'Harbour Museum', asks: 'how it went, and whether they would go again', recommendation_id: yes };
    assert.deepEqual(out.structuredContent.check_in_first, checkIn);
    assert.equal('open_check_in' in out.structuredContent, false);
    const ls = lines(out);
    assert.deepEqual(ls.slice(ls.indexOf('Ask: whether they want to go') + 2, ls.indexOf('Ask: whether they want to go') + 5), [
      'Check-in first: Harbour Museum',
      'Check-in asks: how it went, and whether they would go again',
      `Check-in id: ${yes}`,
    ]);
    assert.equal(ls.some((l) => l.startsWith('Open check-in')), false);
    assert.equal(rec(env, idOf(out)).check_in_first_for, yes);
    assert.equal(env.LOG.entries().filter((e) => e.kind === 'view').at(-1).data.checkInFirst, true);
  });

  test('a repeat keeps the check-in until the person answers it, then shows the pick alone', async () => {
    const env = makeEnv();
    const yes = await yesYesterday(env);
    const id = idOf(await daily(env, { date: '2026-12-11' }));
    const again = await daily(env, { at: '2026-12-11T21:00:00Z' });
    assert.equal(idOf(again), id);
    assert.equal(again.structuredContent.check_in_first.recommendation_id, yes);
    await call(env, 'record_feedback', { recommendation_id: yes, done: true, again: true }, { at: '2026-12-11T22:00:00Z' });
    const after = await daily(env, { at: '2026-12-11T23:00:00Z' });
    assert.equal(idOf(after), id);
    assert.equal('check_in_first' in after.structuredContent, false);
  });

  test('a held pick that Muse drops ends the day; the next day gets a pick with no hold', async () => {
    const env = makeEnv();
    await yesYesterday(env);
    const id = idOf(await daily(env, { date: '2026-12-11' }));
    assert.equal((await report(env, id, 'dropped', { at: '2026-12-11T23:00:00Z' })).structuredContent.recorded, 'dropped');
    const later = await daily(env, { at: '2026-12-12T01:00:00Z' });
    assert.deepEqual(later.structuredContent, NOTHING);
    assert.equal(requests(env).at(-1).result_reason, DAY_HELD);
    // The check-in held back one pick. It holds back no more, even with no answer.
    const next = await daily(env, { date: '2026-12-12' });
    assert.equal(next.isError, undefined);
    assert.ok(idOf(next));
    assert.equal('check_in_first' in next.structuredContent, false);
    assert.equal(rec(env, idOf(next)).check_in_first_for, null);
  });

  test('no hold before the activity has ended, after an answer, or without a yes', async () => {
    // The yes is for Saturday, so on Friday it has not ended.
    const notEnded = makeEnv();
    const sat = idOf(await ask(notEnded, { args: { when: [{ start: '2026-12-12T10:00:00-08:00', end: '2026-12-12T14:00:00-08:00' }] } }));
    await call(notEnded, 'record_reply', { recommendation_id: sat, choice: 'yes' });
    assert.equal('check_in_first' in (await daily(notEnded, { date: '2026-12-11' })).structuredContent, false);

    const answered = makeEnv();
    const yes = await yesYesterday(answered);
    await call(answered, 'record_feedback', { recommendation_id: yes, done: false, reason: 'rain' }, { date: '2026-12-10' });
    assert.equal('check_in_first' in (await daily(answered, { date: '2026-12-11' })).structuredContent, false);

    const noYes = makeEnv();
    const other = idOf(await ask(noYes));
    await call(noYes, 'record_reply', { recommendation_id: other, choice: 'not-now' });
    assert.equal('check_in_first' in (await daily(noYes, { date: '2026-12-11' })).structuredContent, false);
  });

  test('a later "not now" or "something else" ends the check-in, and a yes after it brings it back', async () => {
    for (const choice of ['not-now', 'other']) {
      const env = makeEnv();
      const yes = await yesYesterday(env);
      await call(env, 'record_reply', { recommendation_id: yes, choice }, { at: '2026-12-10T21:00:00Z' });
      const out = await daily(env, { date: '2026-12-11' });
      assert.ok(idOf(out), choice);
      assert.equal('check_in_first' in out.structuredContent, false, choice);
      assert.equal(rec(env, idOf(out)).check_in_first_for, null);
    }
    const back = makeEnv();
    const yes = await yesYesterday(back);
    await call(back, 'record_reply', { recommendation_id: yes, choice: 'not-now' }, { at: '2026-12-10T21:00:00Z' });
    await call(back, 'record_reply', { recommendation_id: yes, choice: 'yes' }, { at: '2026-12-10T22:00:00Z' });
    assert.equal((await daily(back, { date: '2026-12-11' })).structuredContent.check_in_first.recommendation_id, yes);
    // A yes sent twice in a row keeps the time of the first.
    await call(back, 'record_reply', { recommendation_id: yes, choice: 'yes' }, { at: '2026-12-10T23:00:00Z' });
    assert.deepEqual(back.DB.rows('SELECT answer, replied_at FROM replies ORDER BY replied_at'), [
      { answer: 'not_now', replied_at: '2026-12-10T21:00:00Z' },
      { answer: 'yes', replied_at: '2026-12-10T22:00:00Z' },
    ]);
  });

  test('a "not now" after the check-in went out drops it from the repeat of that day', async () => {
    const env = makeEnv();
    const yes = await yesYesterday(env);
    const id = idOf(await daily(env, { date: '2026-12-11' }));
    await call(env, 'record_reply', { recommendation_id: yes, choice: 'not-now' }, { at: '2026-12-11T21:00:00Z' });
    const again = await daily(env, { at: '2026-12-11T22:00:00Z' });
    assert.equal(idOf(again), id);
    assert.equal('check_in_first' in again.structuredContent, false);
  });

  test('an outing that ended more than 7 days ago is not asked about, and the pick goes out as normal', async () => {
    const inTime = makeEnv();
    const yes = await yesYesterday(inTime);
    assert.equal(rec(inTime, yes).slot_ends_at, '2026-12-11T09:50:00Z');
    assert.equal((await daily(inTime, { date: '2026-12-17' })).structuredContent.check_in_first.recommendation_id, yes);
    const late = makeEnv();
    await yesYesterday(late);
    const out = await daily(late, { date: '2026-12-18' });
    assert.equal(ideaOf(out), 'Night Market');
    assert.equal('check_in_first' in out.structuredContent, false);
  });

  test('an outing that was cancelled after the yes is not asked about', async () => {
    const env = makeEnv();
    await yesYesterday(env);
    env.DB.db.prepare("UPDATE activities SET status = 'cancelled' WHERE public_id = 'tm01'").run();
    assert.equal('check_in_first' in (await daily(env, { date: '2026-12-11' })).structuredContent, false);
  });

  test('a check-in goes out once: with no answer, it is not asked again on any later day', async () => {
    const env = makeEnv();
    addActivity(env.DB, { public_id: 'tm04', title: 'Old Cinema', kind: 'film', sentiment_mark: 4 });
    addActivity(env.DB, { public_id: 'tm05', title: 'Sculpture Walk', kind: 'outdoors', sentiment_mark: 4 });
    await yesYesterday(env);
    const first = await daily(env, { date: '2026-12-11' });
    assert.ok(first.structuredContent.check_in_first);
    await report(env, idOf(first), 'served', { date: '2026-12-11' });
    for (const date of ['2026-12-12', '2026-12-13']) {
      const out = await daily(env, { date });
      assert.ok(idOf(out), date);
      assert.equal('check_in_first' in out.structuredContent, false, date);
    }
  });

  test('a request the person makes is never held back', async () => {
    const env = makeEnv();
    await yesYesterday(env);
    const out = await ask(env, { date: '2026-12-11' });
    assert.equal('check_in_first' in out.structuredContent, false);
  });
});
