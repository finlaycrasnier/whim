// What the connector does once D1 refuses every write for the day (free plan: 100,000 rows written a day for the
// account). Reads still work. The fake D1 throws D1's own error for every INSERT, UPDATE and DELETE.
import { test, describe, beforeEach, afterEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import { mcpDeps } from '../src/index.js';
import { handleMcp, forgetUnsavedPicks, MCP_TOOLS } from '../src/mcp.js';
import { isWriteLimitError } from '../src/d1-limits.js';
import { BASE_PNGS } from './support/card-pngs.js';
import { D1_WRITE_LIMIT_ERROR, FakeD1, sqliteAvailable } from './support/fake-d1.js';
import { addActivity, withSfZone } from './support/activities.js';
import { withoutMs } from './support/log.js';

const skip = sqliteAvailable ? false : 'node:sqlite is not available in this Node version';
const ORIGIN = 'https://whim.finlaycrasnier.com';
const PERSON = `u_${'c'.repeat(32)}`;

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

function makeEnv() {
  const DB = new FakeD1();
  addActivity(DB, { public_id: 'tm01', title: 'Harbour Museum', sentiment_mark: 5, price_amount: 2500 });
  addActivity(DB, { public_id: 'tm03', title: 'Night Market', kind: 'food_and_drink', sentiment_mark: 4, price_amount: 0 });
  return { LOG: new FakeKV(), DB };
}

async function call(env, name, args, { date = '2026-12-10', at = '20:00:00' } = {}) {
  const request = new Request(`${ORIGIN}/mcp`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: withSfZone(name, args, env, PERSON) } }),
  });
  const deps = {
    ...mcpDeps(env, request, { route: '/mcp', origin: ORIGIN, base: '', logData: { userId: PERSON } }),
    now: () => new Date(`${date}T${at}Z`),
    cardPngs: BASE_PNGS,
  };
  return (await (await handleMcp(request, deps)).json()).result;
}

const WRITES = ['requests', 'recommendations', 'questions_asked', 'interview_choices', 'taste_numbers', 'outcomes', 'person_facts'];
const counts = (db) => Object.fromEntries(WRITES.map((t) => [t, db.count(t)]));
const idOf = (out) => out.structuredContent.recommendation_id;

test('isWriteLimitError knows D1\'s daily write limit error and nothing else', () => {
  assert.equal(isWriteLimitError(new Error(D1_WRITE_LIMIT_ERROR)), true);
  assert.equal(isWriteLimitError(new Error('D1_ERROR: Error: SQLITE_BUSY')), false);
  assert.equal(isWriteLimitError(undefined), false);
});

describe('when D1 refuses every write (the daily write limit)', { skip }, () => {
  let warn;
  beforeEach(() => {
    forgetUnsavedPicks();
    warn = mock.method(console, 'warn', () => {});
  });
  afterEach(() => warn.mock.restore());

  test('a request the person made still gets its pick, unsaved, with one console line and no KV log of a fault', async () => {
    const env = makeEnv();
    env.DB.refuseWrites();
    const before = counts(env.DB);
    const out = await call(env, 'get_activity_recommendation', {});
    assert.equal(out.isError, undefined);
    assert.match(idOf(out), /^r_u[0-9a-f]{32}$/);
    assert.ok(['Harbour Museum', 'Night Market'].includes(out.structuredContent.idea));
    // No question: Whim cannot record that it asked one.
    assert.deepEqual(out.structuredContent.asks ?? [], []);
    assert.deepEqual(counts(env.DB), before);
    assert.equal(warn.mock.callCount(), 1);
    assert.match(warn.mock.calls[0].arguments[0], /history not saved/);
    const kinds = env.LOG.entries().map((e) => e.kind ?? e.type);
    assert.equal(env.LOG.entries().some((e) => JSON.stringify(e).includes('db_error')), false, JSON.stringify(kinds));
    const view = env.LOG.entries().find((e) => JSON.stringify(e).includes('"saved":false'));
    assert.ok(view, 'the view log says the pick was not saved');
  });

  test('the same question within 60 seconds gets the same unsaved pick; after that, a new one', async () => {
    const env = makeEnv();
    env.DB.refuseWrites();
    const first = await call(env, 'get_activity_recommendation', {}, { at: '20:00:00' });
    const again = await call(env, 'get_activity_recommendation', {}, { at: '20:00:59' });
    assert.equal(idOf(again), idOf(first));
    assert.equal(again.structuredContent.idea, first.structuredContent.idea);
    const later = await call(env, 'get_activity_recommendation', {}, { at: '20:02:00' });
    assert.notEqual(idOf(later), idOf(first));
  });

  test('a pick saved before the limit is given again for the same question within 60 seconds', async () => {
    const env = makeEnv();
    const saved = await call(env, 'get_activity_recommendation', {}, { at: '20:00:00' });
    assert.equal(env.DB.count('recommendations'), 1);
    env.DB.refuseWrites();
    const again = await call(env, 'get_activity_recommendation', {}, { at: '20:00:30' });
    assert.equal(idOf(again), idOf(saved));
  });

  test('a pick saved on an earlier day still holds its activity back for 30 days when the other one fits', async () => {
    const env = makeEnv();
    const saved = await call(env, 'get_activity_recommendation', {}, { date: '2026-12-09' });
    env.DB.refuseWrites();
    const next = await call(env, 'get_activity_recommendation', {}, { date: '2026-12-10' });
    assert.notEqual(next.structuredContent.idea, saved.structuredContent.idea);
  });

  test('a daily check gets the nothing answer, as for any fault', async () => {
    const env = makeEnv();
    env.DB.refuseWrites();
    const out = await call(env, 'get_activity_recommendation', { reason: 'daily' });
    assert.deepEqual(out.structuredContent, { result: 'nothing' });
  });

  test('record_person_data says plainly that nothing was saved, and why', async () => {
    const env = makeEnv();
    env.DB.refuseWrites();
    const out = await call(env, 'record_person_data', { facts: [{ name: 'gender', value: 'woman', source: 'person' }] });
    assert.equal(out.isError, true);
    assert.match(out.content[0].text, /could not save/);
    assert.match(out.content[0].text, /00:00 UTC/);
    assert.doesNotMatch(out.content[0].text, /^Recorded|Saved/);
  });

  test('record_feedback on a saved pick says it could not save, never that it recorded', async () => {
    const env = makeEnv();
    const pick = await call(env, 'get_activity_recommendation', {});
    env.DB.refuseWrites();
    const out = await call(env, 'record_feedback', { recommendation_id: idOf(pick), done: true });
    assert.equal(out.isError, true);
    assert.match(out.content[0].text, /could not save/);
    assert.equal(env.DB.count('outcomes'), 0);
  });

  test('record_reply on a saved pick says it could not save, with the reset time, never that it recorded', async () => {
    const env = makeEnv();
    const pick = await call(env, 'get_activity_recommendation', {});
    env.DB.refuseWrites();
    for (const choice of ['yes', 'not-now']) {
      const out = await call(env, 'record_reply', { recommendation_id: idOf(pick), choice });
      assert.equal(out.isError, true, choice);
      assert.match(out.content[0].text, /could not save/, choice);
      assert.match(out.content[0].text, /00:00 UTC/, choice);
      assert.doesNotMatch(out.content[0].text, /Recorded/, choice);
      assert.equal(out.structuredContent, undefined, choice);
    }
    assert.equal(env.DB.count('replies'), 0);
    // The details of a yes are one call away: get_activity_details still answers when its own write fails.
    const details = await call(env, 'get_activity_details', { recommendation_id: idOf(pick) });
    assert.notEqual(details.isError, true);
  });

  test('an unsaved pick carries its booking details and the bare line Saved: no', async () => {
    const env = makeEnv();
    env.DB.refuseWrites();
    const out = await call(env, 'get_activity_recommendation', {});
    assert.equal(out.structuredContent.saved, false);
    const text = out.content[0].text;
    // Data only: Muse rejects instructions inside a result. The rule is in the tool descriptions.
    assert.equal(text.split('\n').at(-1), 'Saved: no');
    assert.doesNotMatch(text, /do not|don't|record_|get_activity/i);
    const described = (name) => MCP_TOOLS.find((t) => t.name === name).description;
    assert.match(described('get_activity_recommendation'), /Saved: no/);
    assert.match(described('record_feedback'), /Saved: no/);
    // Every detail get_activity_details gives for the same activity on the same day is in the answer. The yardstick
    // is a saved pick of it at the same moment, made once writes work again in a fresh isolate (the unsaved pick
    // holds nothing back).
    env.DB.beforeEach = () => {};
    env.DB.db.exec(`UPDATE activities SET status = 'ended' WHERE title != '${out.structuredContent.idea.replace(/'/g, "''")}'`);
    forgetUnsavedPicks();
    const saved = await call(env, 'get_activity_recommendation', {});
    assert.equal(saved.structuredContent.idea, out.structuredContent.idea);
    const details = await call(env, 'get_activity_details', { recommendation_id: idOf(saved) });
    assert.notEqual(details.isError, true);
    for (const [key, value] of Object.entries(details.structuredContent)) {
      if (key === 'recommendation_id' || key === 'activity') continue;
      assert.ok(text.includes(value), key);
    }
    assert.ok(Object.keys(out.structuredContent.details).length > 0);
  });

  test('every tool that takes an id says an unsaved pick was not saved, and looks nothing up', async () => {
    const env = makeEnv();
    env.DB.refuseWrites();
    const pick = await call(env, 'get_activity_recommendation', {});
    const id = idOf(pick);
    const calls = [
      ['get_activity_details', { recommendation_id: id }],
      ['record_reply', { recommendation_id: id, choice: 'yes' }],
      ['record_reply', { recommendation_id: id, choice: 'not-now' }],
      ['record_feedback', { recommendation_id: id, done: true }],
      ['report_recommendation', { recommendation_id: id, report: 'served' }],
    ];
    // Writes come back, so a tool that tried to save would succeed: none does.
    env.DB.beforeEach = () => {};
    const before = counts(env.DB);
    for (const [name, args] of calls) {
      const out = await call(env, name, args);
      assert.equal(out.isError, true, name);
      assert.match(out.content[0].text, /did not save that pick/, name);
      assert.match(out.content[0].text, /00:00 UTC/, name);
      assert.doesNotMatch(out.content[0].text, /do not|don't|record_feedback/i, name);
      assert.doesNotMatch(out.content[0].text, /Unknown recommendation_id|Recorded/, name);
    }
    assert.deepEqual(counts(env.DB), before);
  });

  test('another write fault still gives "Whim could not pick", as before', async () => {
    const env = makeEnv();
    env.DB.refuseWrites('D1_ERROR: Error: SQLITE_BUSY');
    const out = await call(env, 'get_activity_recommendation', {});
    assert.deepEqual(out.structuredContent, { result: 'could_not_pick' });
  });
});
