// The request inputs added on 18 December 2026: the person's own words (context), a stated distance limit
// (max_distance_km), and the follow-ups cheaper and closer to an earlier pick. Also the times of bad weather
// (bad_weather), the safe repeats that let get_activity_recommendation keep readOnlyHint and record_reply carry
// idempotentHint, and the check-in outcome "unknown" with its source. Every test drives the tool handlers the way the whim host does, on an in-memory D1
// that runs the real migrations.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { mcpDeps } from '../src/index.js';
import { handleMcp } from '../src/mcp.js';
import { FakeD1, sqliteAvailable } from './support/fake-d1.js';
import { addActivity, addSession, CENTRE, withSfZone } from './support/activities.js';
import { withoutMs } from './support/log.js';

const skip = sqliteAvailable ? false : 'node:sqlite is not available in this Node version';

const ORIGIN = 'https://whim.finlaycrasnier.com';
const PERSON_A = `u_${'a'.repeat(32)}`;
const PERSON_B = `u_${'b'.repeat(32)}`;
const WRITE_RE = /^\s*(?:INSERT|UPDATE|DELETE|REPLACE)\b/i;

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
  raw() {
    return [...this.map.values()].join('\n');
  }
}

// A point north of the city centre, km kilometres away (one degree of latitude is about 111.2 km).
const north = (km) => ({ latitude: CENTRE.latitude + km / 111.2, longitude: CENTRE.longitude });

const newEnv = () => ({ LOG: new FakeKV(), DB: new FakeD1() });

// Calls one tool as `person` at noon in San Francisco on 10 December, or at `at` (a UTC text) when given.
async function call(env, name, args, { person = PERSON_A, at = '2026-12-10T20:00:00Z' } = {}) {
  const request = new Request(`${ORIGIN}/mcp`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: withSfZone(name, args, env, person) } }),
  });
  const deps = {
    ...mcpDeps(env, request, { route: '/mcp', origin: ORIGIN, base: '', logData: { userId: person } }),
    now: () => new Date(at),
  };
  return (await (await handleMcp(request, deps)).json()).result;
}

// A request the person makes. Each test that asks twice changes the time, so the second is a new question.
const ask = (env, args = {}, opts = {}) => call(env, 'get_activity_recommendation', { reason: 'ask', ...args }, opts);
const daily = (env, opts = {}) => call(env, 'get_activity_recommendation', { reason: 'daily' }, opts);
const idOf = (result) => result.structuredContent.recommendation_id;
const ideaOf = (result) => result.structuredContent.idea;
const text = (result) => result.content[0].text;
const requests = (env) => env.DB.rows('SELECT * FROM requests ORDER BY id');
const lastCounts = (env) => JSON.parse(requests(env).at(-1).filter_counts);
const LATER = '2026-12-10T20:05:00Z';

describe('context: the user\'s own words for a request', { skip }, () => {
  test('is stored with the request, trimmed and cut to 300 characters, and never reaches the KV log', async () => {
    const env = newEnv();
    addActivity(env.DB, { title: 'Harbour Museum', sentiment_mark: 5 });
    const words = `  something calm after a long week ${'x'.repeat(400)}  `;
    const out = await ask(env, { context: words });
    assert.equal(ideaOf(out), 'Harbour Museum');
    const stored = JSON.parse(requests(env)[0].inputs);
    assert.equal(Array.from(stored.context).length, 300);
    assert.ok(stored.context.startsWith('something calm after a long week x'));
    assert.equal(env.LOG.raw().includes('long week'), false);
  });

  test('empty words are left out, and a value that is not text is refused before anything is written', async () => {
    const env = newEnv();
    addActivity(env.DB, { sentiment_mark: 5 });
    await ask(env, { context: '   ' });
    assert.equal('context' in JSON.parse(requests(env)[0].inputs), false);
    const bad = await ask(env, { context: 42 }, { at: LATER });
    assert.equal(bad.isError, true);
    assert.equal(text(bad), 'Invalid context: use text, or leave it out.');
    assert.equal(requests(env).length, 1);
  });

  test('the same words asked again within 60 seconds get the same pick', async () => {
    const env = newEnv();
    addActivity(env.DB, { sentiment_mark: 5 });
    addActivity(env.DB, { sentiment_mark: 4, kind: 'film' });
    const first = await ask(env, { context: 'something tonight' });
    const again = await ask(env, { context: 'something tonight' }, { at: '2026-12-10T20:00:30Z' });
    assert.equal(idOf(again), idOf(first));
    assert.equal(env.DB.count('recommendations'), 1);
  });
});

describe('max_distance_km: a distance limit the person stated', { skip }, () => {
  test('removes every activity past the limit by street (straight line times 1.3), counted as reach', async () => {
    const env = newEnv();
    addActivity(env.DB, { title: 'Far Museum', sentiment_mark: 5, ...north(4) });
    addActivity(env.DB, { title: 'Near Gallery', sentiment_mark: 3, kind: 'film', ...north(1) });
    // 3 km by straight line is 3.9 km by street, past a 3.5 km limit.
    addActivity(env.DB, { title: 'Edge Hall', sentiment_mark: 4, kind: 'live_shows', ...north(3) });
    const out = await ask(env, { max_distance_km: 3.5, where: CENTRE });
    assert.equal(ideaOf(out), 'Near Gallery');
    assert.equal(lastCounts(env).reach, 2);
    assert.equal(JSON.parse(requests(env)[0].inputs).max_distance_km, 3.5);
  });

  test('with nothing inside the limit the answer is nothing fits', async () => {
    const env = newEnv();
    addActivity(env.DB, { sentiment_mark: 5, ...north(10) });
    const out = await ask(env, { max_distance_km: 2, where: CENTRE });
    assert.equal(out.structuredContent.result, 'nothing');
    assert.equal(lastCounts(env).reach, 1);
  });

  test('a value out of range or not a number is refused', async () => {
    const env = newEnv();
    addActivity(env.DB, { sentiment_mark: 5 });
    for (const km of [0, 0.05, 501, '5', -1]) {
      const out = await ask(env, { max_distance_km: km });
      assert.equal(out.isError, true, String(km));
      assert.equal(text(out), 'Invalid max_distance_km: send a number of kilometres from 0.1 to 500, or leave it out.');
    }
    assert.equal(requests(env).length, 0);
  });
});

describe('bad_weather: the times with bad weather in the forecast', { skip }, () => {
  // Thursday 10 December, noon to 20:00 in San Francisco.
  const AFTERNOON = { start: '2026-12-10T12:00:00-08:00', end: '2026-12-10T20:00:00-08:00' };
  const WET = [{ start: '2026-12-10T12:00:00-08:00', end: '2026-12-10T15:00:00-08:00' }];
  const inputsOf = (env) => JSON.parse(requests(env).at(-1).inputs);

  test('removes an outdoor event in the rain, counted as weather, and the indoor one goes out', async () => {
    const env = newEnv();
    const outdoor = addActivity(env.DB, { title: 'Garden Tour', setting: 'outdoors', sentiment_mark: 5, hours_kind: null });
    addSession(env.DB, outdoor.id, { starts_at: '2026-12-10T22:00:00Z', ends_at: '2026-12-10T23:00:00Z' });
    addActivity(env.DB, { title: 'Harbour Museum', sentiment_mark: 3, kind: 'film' });
    assert.equal(ideaOf(await ask(env, { when: [AFTERNOON], bad_weather: [] })), 'Garden Tour');
    const other = newEnv();
    const same = addActivity(other.DB, { title: 'Garden Tour', setting: 'outdoors', sentiment_mark: 5, hours_kind: null });
    addSession(other.DB, same.id, { starts_at: '2026-12-10T22:00:00Z', ends_at: '2026-12-10T23:00:00Z' });
    addActivity(other.DB, { title: 'Harbour Museum', sentiment_mark: 3, kind: 'film' });
    assert.equal(ideaOf(await ask(other, { when: [AFTERNOON], bad_weather: WET })), 'Harbour Museum');
    assert.equal(lastCounts(other).weather, 1);
    assert.equal(other.LOG.entries().at(-1).data.filters.weather, 1);
  });

  test('an open-air place shows the dry hours, and the stored slot is the same', async () => {
    const env = newEnv();
    addActivity(env.DB, { title: 'Hill Walk', setting: 'outdoors', sentiment_mark: 5 });
    const out = await ask(env, { when: [AFTERNOON], bad_weather: WET, where: CENTRE });
    assert.equal(ideaOf(out), 'Hill Walk');
    assert.match(out.structuredContent.time, /between 15:00 and /);
    assert.equal(env.DB.rows('SELECT slot_starts_at FROM recommendations')[0].slot_starts_at, '2026-12-10T23:00:00Z');
  });

  test('the request keeps the list as sent, an empty list as empty, and no list as no list', async () => {
    const env = newEnv();
    addActivity(env.DB, { sentiment_mark: 5 });
    await ask(env, { bad_weather: WET });
    assert.deepEqual(inputsOf(env).bad_weather, WET);
    await ask(env, { bad_weather: [] }, { at: LATER });
    assert.deepEqual(inputsOf(env).bad_weather, []);
    await ask(env, {}, { at: '2026-12-10T20:10:00Z' });
    assert.equal('bad_weather' in inputsOf(env), false);
  });

  test('a daily check and a follow-up read it too', async () => {
    for (const reason of ['daily', 'first']) {
      const env = newEnv();
      addActivity(env.DB, { setting: 'outdoors', sentiment_mark: 5 });
      const out = await call(env, 'get_activity_recommendation', { reason, when: [AFTERNOON], bad_weather: [AFTERNOON] });
      assert.equal(out.structuredContent.result, 'nothing', reason);
      assert.equal(lastCounts(env).weather, 1, reason);
    }
    const env = newEnv();
    addActivity(env.DB, { title: 'Harbour Museum', sentiment_mark: 5, price_amount: 2500 });
    await ask(env, { when: [AFTERNOON] });
    addActivity(env.DB, { title: 'Hill Walk', setting: 'outdoors', sentiment_mark: 5, price_amount: 0 });
    addActivity(env.DB, { title: 'Small Gallery', sentiment_mark: 3, kind: 'film', price_amount: 1000 });
    const out = await ask(env, { when: [AFTERNOON], change: 'cheaper', bad_weather: [AFTERNOON] }, { at: LATER });
    assert.equal(ideaOf(out), 'Small Gallery');
    assert.equal(lastCounts(env).weather, 1);
  });

  test('a bad value is refused before anything is written', async () => {
    const env = newEnv();
    addActivity(env.DB, { sentiment_mark: 5 });
    const out = await ask(env, { bad_weather: 'rain after lunch' });
    assert.equal(out.isError, true);
    assert.match(text(out), /^Invalid bad_weather: /);
    assert.equal(requests(env).length, 0);
  });
});

describe('change: cheaper or closer than an earlier pick', { skip }, () => {
  test('cheaper: only a known price below the earlier pick passes, and the earlier pick never comes back', async () => {
    const env = newEnv();
    addActivity(env.DB, { title: 'Harbour Museum', sentiment_mark: 5, price_amount: 2500 });
    const museum = await ask(env);
    assert.equal(ideaOf(museum), 'Harbour Museum');
    addActivity(env.DB, { title: 'Open Park', sentiment_mark: 5, kind: 'outdoors', price_amount: null });
    addActivity(env.DB, { title: 'Big Concert', sentiment_mark: 5, kind: 'live_shows', price_amount: 6000 });
    addActivity(env.DB, { title: 'Small Gallery', sentiment_mark: 3, kind: 'film', price_amount: 1000 });
    const out = await ask(env, { change: 'cheaper', recommendation_id: idOf(museum) }, { at: LATER });
    assert.equal(ideaOf(out), 'Small Gallery');
    assert.notEqual(idOf(out), idOf(museum));
    // The park (no known price) and the concert (dearer) fail cost. The museum was served, so recent_pick has it.
    const counts = lastCounts(env);
    assert.deepEqual([counts.cost, counts.recent_pick], [2, 1]);
    const stored = JSON.parse(requests(env).at(-1).inputs);
    assert.deepEqual([stored.change, stored.recommendation_id], ['cheaper', idOf(museum)]);
  });

  test('the same request without change picks the stronger activity that cheaper left out', async () => {
    const env = newEnv();
    addActivity(env.DB, { title: 'Harbour Museum', sentiment_mark: 5, price_amount: 2500 });
    await ask(env);
    addActivity(env.DB, { title: 'Open Park', sentiment_mark: 5, kind: 'outdoors', price_amount: null });
    addActivity(env.DB, { title: 'Small Gallery', sentiment_mark: 3, kind: 'film', price_amount: 1000 });
    assert.equal(ideaOf(await ask(env, {}, { at: LATER })), 'Open Park');
  });

  test('closer: the new pick is nearer to where the person is than the earlier one, and with no id the latest served pick counts', async () => {
    const env = newEnv();
    addActivity(env.DB, { title: 'Harbour Museum', sentiment_mark: 5, ...north(3) });
    const museum = await ask(env, { where: CENTRE });
    assert.equal(ideaOf(museum), 'Harbour Museum');
    addActivity(env.DB, { title: 'Hill Garden', sentiment_mark: 5, kind: 'outdoors', ...north(5) });
    addActivity(env.DB, { title: 'Corner Cafe', sentiment_mark: 3, kind: 'food_and_drink', ...north(1) });
    const out = await ask(env, { change: 'closer', where: CENTRE }, { at: LATER });
    assert.equal(ideaOf(out), 'Corner Cafe');
    assert.equal(lastCounts(env).reach, 1);
  });

  test('an earlier pick with no known price sets no cost limit, but its own activity still stays out', async () => {
    const env = newEnv();
    addActivity(env.DB, { title: 'Open Park', sentiment_mark: 5, price_amount: null });
    // The park is a daily pick that still waits. The query lets a waiting daily pick through for a request, so only
    // the follow-up's own rule keeps it out.
    const park = await daily(env);
    assert.equal(ideaOf(park), 'Open Park');
    addActivity(env.DB, { title: 'Big Concert', sentiment_mark: 5, kind: 'live_shows', price_amount: 6000 });
    const out = await ask(env, { change: 'cheaper', recommendation_id: idOf(park) }, { at: LATER });
    assert.equal(ideaOf(out), 'Big Concert');
    assert.deepEqual([lastCounts(env).cost, lastCounts(env).recent_pick], [0, 1]);
    assert.equal(env.DB.rows('SELECT state FROM recommendations WHERE id = ?', idOf(park))[0].state, 'waiting');
  });

  test('another person\'s id, an unknown id, an unsaved id or an old id is ignored: the request is answered as normal', async () => {
    const env = newEnv();
    addActivity(env.DB, { title: 'Harbour Museum', sentiment_mark: 5, price_amount: 2500 });
    addActivity(env.DB, { title: 'Big Concert', sentiment_mark: 4, kind: 'live_shows', price_amount: 6000 });
    const theirs = await ask(env, {}, { person: PERSON_B });
    const ids = [idOf(theirs), `r_${'0'.repeat(32)}`, `r_u${'1'.repeat(32)}`, 'sf01-2026-12-01'];
    for (const [i, id] of ids.entries()) {
      const out = await ask(env, { change: 'cheaper', recommendation_id: id, when: [{ start: `2026-12-1${i + 1}T18:00:00-08:00`, end: `2026-12-1${i + 1}T22:00:00-08:00` }] });
      assert.equal(out.isError, undefined, id);
      assert.equal(lastCounts(env).cost, 0, id);
    }
  });

  test('a bad change or a malformed id is refused before anything is written', async () => {
    const env = newEnv();
    addActivity(env.DB, { sentiment_mark: 5 });
    const badChange = await ask(env, { change: 'nicer' });
    assert.equal(text(badChange), "Invalid change: use 'cheaper' or 'closer', or leave it out.");
    const badId = await ask(env, { change: 'closer', recommendation_id: 'r_123' });
    assert.match(text(badId), /^Invalid recommendation_id: use the value returned by get_activity_recommendation/);
    assert.equal(requests(env).length, 0);
  });

  test('cost per call: change adds one query and no row written; the other new inputs add neither', async () => {
    const counted = async (args) => {
      const env = newEnv();
      addActivity(env.DB, { title: 'Harbour Museum', sentiment_mark: 5, price_amount: 2500 });
      const first = await ask(env);
      addActivity(env.DB, { title: 'Small Gallery', sentiment_mark: 3, kind: 'film', price_amount: 1000 });
      const before = env.DB.calls.length;
      const extra = typeof args === 'function' ? args(idOf(first)) : args;
      await ask(env, extra, { at: LATER });
      const calls = env.DB.calls.slice(before);
      return { queries: calls.length, writes: calls.filter((sql) => WRITE_RE.test(sql)).length };
    };
    const plain = await counted({});
    const withChange = await counted((id) => ({ change: 'cheaper', recommendation_id: id }));
    const withOthers = await counted({ context: 'something cheap', max_distance_km: 20, bad_weather: [] });
    assert.deepEqual(withChange, { queries: plain.queries + 1, writes: plain.writes });
    assert.deepEqual(withOthers, plain);
  });
});

describe('a repeated call is safe', { skip }, () => {
  test('a second daily call on the same local day returns the waiting pick with the same id and writes no second pick', async () => {
    const env = newEnv();
    addActivity(env.DB, { title: 'Harbour Museum', sentiment_mark: 5 });
    const first = await daily(env, { at: '2026-12-10T17:00:00Z' });
    // A stronger activity arrives before the second call. The waiting pick still comes back.
    addActivity(env.DB, { title: 'Night Market', sentiment_mark: 5, kind: 'food_and_drink' });
    const again = await daily(env, { at: '2026-12-10T22:00:00Z' });
    assert.equal(idOf(again), idOf(first));
    assert.equal(ideaOf(again), 'Harbour Museum');
    assert.equal(again.structuredContent.send_by, first.structuredContent.send_by);
    assert.equal(env.DB.count('recommendations'), 1);
    assert.deepEqual(requests(env).map((r) => r.result), ['pick', 'repeat']);
    assert.equal(env.DB.rows('SELECT state FROM recommendations')[0].state, 'waiting');
  });

  test('record_reply: the same answer twice is stored once, and a repeated pause or resume writes no second history row', async () => {
    const env = newEnv();
    addActivity(env.DB, { sentiment_mark: 5 });
    const id = idOf(await ask(env));
    for (let i = 0; i < 2; i++) assert.equal(text(await call(env, 'record_reply', { recommendation_id: id, choice: 'yes' })).split('\n')[0], 'Recorded: yes');
    assert.equal(env.DB.count('replies'), 1);
    for (let i = 0; i < 2; i++) await call(env, 'record_reply', { choice: 'pause', until: '2026-12-20' });
    assert.equal(env.DB.count('history', "kind = 'pause'"), 1);
    // A pause with a new end date is a change, and so is the resume after it.
    await call(env, 'record_reply', { choice: 'pause', until: '2026-12-24' });
    for (let i = 0; i < 2; i++) await call(env, 'record_reply', { choice: 'resume' });
    assert.equal(env.DB.count('history', "kind = 'pause'"), 2);
    assert.equal(env.DB.count('history', "kind = 'resume'"), 1);
    assert.deepEqual(env.DB.rows('SELECT paused, pause_ends_on FROM people WHERE id = ?', PERSON_A)[0], { paused: 0, pause_ends_on: null });
  });
});

describe('record_feedback: an unknown outcome, and who it came from', { skip }, () => {
  const outcomes = (env) => env.DB.rows('SELECT outcome, source, would_go_again, liked FROM outcomes ORDER BY id');
  const feedbackLogs = (env) => env.LOG.entries().filter((e) => e.kind === 'feedback').map((e) => e.data);

  test("done 'unknown' stores an unknown outcome, and source agent stores an inferred one", async () => {
    const env = newEnv();
    addActivity(env.DB, { sentiment_mark: 5 });
    const id = idOf(await ask(env));
    const unknown = await call(env, 'record_feedback', { recommendation_id: id, done: 'unknown' });
    assert.equal(text(unknown), 'Recorded feedback: done unknown');
    const inferred = await call(env, 'record_feedback', { recommendation_id: id, done: true, source: 'agent', liked: 'the view' });
    assert.equal(text(inferred), 'Recorded feedback: done yes');
    await call(env, 'record_feedback', { recommendation_id: id, done: false, source: 'person' });
    assert.deepEqual(outcomes(env), [
      { outcome: 'unknown', source: 'person', would_go_again: null, liked: null },
      { outcome: 'went', source: 'muse', would_go_again: null, liked: 'the view' },
      { outcome: 'did_not_go', source: 'person', would_go_again: null, liked: null },
    ]);
    // The log holds fixed words only: the answer, and that the agent inferred it. Never the person's words.
    assert.deepEqual(feedbackLogs(env).map((d) => [d.done, d.inferred ?? false]), [['unknown', false], ['yes', true], ['no', false]]);
    assert.equal(env.LOG.raw().includes('the view'), false);
  });

  test('a bad done or source is refused and stores nothing', async () => {
    const env = newEnv();
    addActivity(env.DB, { sentiment_mark: 5 });
    const id = idOf(await ask(env));
    const badDone = await call(env, 'record_feedback', { recommendation_id: id, done: 'maybe' });
    assert.equal(text(badDone), "Invalid done: use true, false or 'unknown'.");
    const badSource = await call(env, 'record_feedback', { recommendation_id: id, done: true, source: 'muse' });
    assert.equal(text(badSource), "Invalid source: use 'person' or 'agent', or leave it out.");
    assert.equal(env.DB.count('outcomes'), 0);
  });

  test('an unknown outcome ends a due check-in, so the agent never asks twice', async () => {
    const env = newEnv();
    addActivity(env.DB, { title: 'Harbour Museum', sentiment_mark: 5 });
    addActivity(env.DB, { title: 'Night Market', sentiment_mark: 4, kind: 'food_and_drink' });
    const yes = idOf(await ask(env));
    await call(env, 'record_reply', { recommendation_id: yes, choice: 'yes' });
    await call(env, 'record_feedback', { recommendation_id: yes, done: 'unknown' }, { at: '2026-12-11T18:00:00Z' });
    const next = await daily(env, { at: '2026-12-11T20:00:00Z' });
    assert.equal('check_in_first' in next.structuredContent, false);
  });
});
