// The picking-quality steps through the MCP tools: the model check on a pick (with a stubbed AI binding), the pick
// record (the next ten activities and the check's answer), the neuron count, and the rest rules of a daily check.
// The tool results keep the same lines: the check and the rest rules only change which activity goes out.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { mcpDeps } from '../src/index.js';
import { handleMcp } from '../src/mcp.js';
import { BASE_PNGS } from './support/card-pngs.js';
import { FakeD1, sqliteAvailable } from './support/fake-d1.js';
import { addActivity, addRecommendation, withSfZone } from './support/activities.js';
import { withoutMs } from './support/log.js';

const skip = sqliteAvailable ? false : 'node:sqlite is not available in this Node version';

const ORIGIN = 'https://whim.finlaycrasnier.com';
const PERSON = `u_${'f'.repeat(32)}`;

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

// A stub of the AI binding: conflicts with line 1 for the loud gig, fits for the rest.
function stubAi() {
  const calls = [];
  return {
    calls,
    async run(model, input) {
      calls.push(input.messages[1].content);
      const loud = input.messages[1].content.includes('Loud Gig');
      return { response: JSON.stringify({ answer: loud ? 'conflicts' : 'fits', line: loud ? 1 : 0 }), usage: { prompt_tokens: 250, completion_tokens: 10 } };
    },
  };
}

// A loud gig (mark 5) and a quiet garden (mark 4), both always open and free.
function makeEnv({ ai = null } = {}) {
  const DB = new FakeD1();
  const gig = addActivity(DB, { public_id: 'pq01', title: 'Loud Gig', description: 'A loud rock show.', place_name: 'Gig Hall', kind: 'live_shows', sentiment_mark: 5, price_amount: 0 });
  const garden = addActivity(DB, { public_id: 'pq02', title: 'Quiet Garden', description: 'A calm walled garden.', place_name: 'Garden', kind: 'outdoors', sentiment_mark: 4, price_amount: 0 });
  return { DB, LOG: new FakeKV(), ...(ai ? { AI: ai } : {}), gig, garden };
}

const noon = (date) => new Date(`${date}T20:00:00Z`);

async function call(env, name, args, { date = '2026-12-10' } = {}) {
  const request = new Request(`${ORIGIN}/mcp`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: withSfZone(name, args, env, PERSON) } }),
  });
  const deps = {
    ...mcpDeps(env, request, { route: '/mcp', origin: ORIGIN, base: '', logData: { userId: PERSON } }),
    now: () => noon(date),
    cardPngs: BASE_PNGS,
  };
  return (await (await handleMcp(request, deps)).json()).result;
}

const avoidLoud = (env) => call(env, 'record_person_data', { facts: [{ name: 'things_to_avoid', value: 'nothing loud', source: 'person' }] });
const lastRec = (env) => env.DB.rows('SELECT * FROM recommendations ORDER BY created_at DESC, rowid DESC LIMIT 1')[0];
// The result's text lines with the id and the title taken out, so two results compare by their shape.
const shape = (result) => result.content[0].text.split('\n').map((l) => l.split(':')[0]);

describe('the model check through the tools', { skip }, () => {
  test('a pick the person asked for skips the activity that conflicts, and the record keeps the next ten and the answer', async () => {
    const ai = stubAi();
    const env = makeEnv({ ai });
    assert.notEqual((await avoidLoud(env)).isError, true);
    const out = await call(env, 'get_activity_recommendation', {});
    assert.notEqual(out.isError, true);
    assert.equal(out.structuredContent.idea, 'Quiet Garden');
    assert.equal(ai.calls.length, 2);
    for (const prompt of ai.calls) assert.equal(prompt.includes(PERSON), false);

    const rec = lastRec(env);
    assert.deepEqual(JSON.parse(rec.next_ten), [[env.gig.id, 5, 'conflicts']]);
    assert.deepEqual(JSON.parse(rec.score_parts).check, { answer: 'fits', factor: 1 });
    assert.ok(rec.next_ten.length < 200, String(rec.next_ten.length));
    const [usage] = env.DB.rows('SELECT day, counter, used FROM connector_usage');
    assert.equal(usage.day, '2026-12-10');
    assert.ok(Math.abs(usage.used - 2 * ((250 * 5500 + 10 * 36364) / 1e6)) < 1e-9);

    // The log holds numbers and fixed words only: never the person's words.
    assert.equal(JSON.stringify(env.LOG.entries()).includes('nothing loud'), false);
  });

  test('the result has the same lines with and without the check', async () => {
    const plain = makeEnv();
    const checked = makeEnv({ ai: stubAi() });
    // The same calls in both, so the once-a-week line falls the same way.
    await call(plain, 'record_person_data', { facts: [{ name: 'transport', value: 'walk', source: 'person' }] });
    await avoidLoud(checked);
    const a = await call(plain, 'get_activity_recommendation', {});
    const b = await call(checked, 'get_activity_recommendation', {});
    assert.equal(a.structuredContent.idea, 'Loud Gig');
    assert.equal(b.structuredContent.idea, 'Quiet Garden');
    assert.deepEqual(shape(b), shape(a));
    assert.deepEqual(Object.keys(b.structuredContent).sort(), Object.keys(a.structuredContent).sort());
    // Without a binding the record still keeps the next ten, and says the check was skipped.
    const rec = lastRec(plain);
    assert.deepEqual(JSON.parse(rec.next_ten), [[plain.garden.id, 4]]);
    assert.deepEqual(JSON.parse(rec.score_parts).check, { answer: 'skipped', factor: 1, why: 'no_dislikes' });
  });

  test('a model that fails still lets the pick go out', async () => {
    const env = makeEnv({
      ai: {
        async run() {
          throw new Error('AI down');
        },
      },
    });
    await avoidLoud(env);
    const out = await call(env, 'get_activity_recommendation', {});
    assert.notEqual(out.isError, true);
    assert.equal(out.structuredContent.idea, 'Loud Gig');
    assert.deepEqual(JSON.parse(lastRec(env).score_parts).check, { answer: 'failed', factor: 1, why: 'error' });
  });
});

describe('the rest rules through the tools', { skip }, () => {
  test('a daily check skips an activity declined twice, and stores the count; a request the person makes still gets it', async () => {
    const env = makeEnv();
    // No kind for the gig, so the same-kind step after its served picks leaves its mark at 5.
    env.DB.db.prepare('UPDATE activities SET kind = NULL WHERE id = ?').run(env.gig.id);
    for (const [at, answer] of [['2026-09-20T20:00:00Z', 'not_now'], ['2026-11-01T20:00:00Z', 'something_else']]) {
      const id = addRecommendation(env.DB, { personId: PERSON, activityId: env.gig.id, state: 'served', createdAt: at, servedAt: at, localDay: at.slice(0, 10) });
      env.DB.db.prepare('INSERT INTO replies (recommendation_id, person_id, answer, replied_at) VALUES (?, ?, ?, ?)').run(id, PERSON, answer, at);
    }
    const daily = await call(env, 'get_activity_recommendation', { reason: 'daily' });
    assert.equal(daily.structuredContent.idea, 'Quiet Garden');
    const [req] = env.DB.rows("SELECT filter_counts FROM requests WHERE reason = 'daily' AND result = 'pick'");
    assert.equal(JSON.parse(req.filter_counts).declined_rest, 1);

    const asked = await call(env, 'get_activity_recommendation', { transport: 'walk' });
    assert.equal(asked.structuredContent.idea, 'Loud Gig');
  });
});
