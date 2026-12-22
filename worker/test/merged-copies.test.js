// The collector merges a duplicate activity into a kept one: it sets merged_into_id on the copy, copies the sessions to
// the kept activity and leaves the copy's own row and sessions as they were. A person's rows still name the copy.
// Every rule must read them as rows on the kept activity (src/merged.js), and a pick of the copy keeps working.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { mcpDeps } from '../src/index.js';
import { handleMcp } from '../src/mcp.js';
import { pickActivity, readRequestInputs } from '../src/matching/index.js';
import { readPersonFacts } from '../src/matching/facts.js';
import { readEvidence } from '../src/learning/taste.js';
import { BASE_PNGS } from './support/card-pngs.js';
import { FakeD1, sqliteAvailable } from './support/fake-d1.js';
import { addActivity, addInterviewAnswer, addPerson, addRecommendation, addSession, withSfZone } from './support/activities.js';

const skip = sqliteAvailable ? false : 'node:sqlite is not available in this Node version';
const ORIGIN = 'https://whim.finlaycrasnier.com';
const PERSON = `u_${'a'.repeat(32)}`;
const noon = (date) => new Date(`${date}T20:00:00Z`);
const TODAY = '2026-12-10';

// The copy and the kept activity are the same jazz night. The market is something else.
function makeEnv(fields = {}) {
  const DB = new FakeD1();
  const jazz = { title: 'Jazz Night', place_name: 'Blue Room', kind: 'live_shows', ...fields };
  const copy = addActivity(DB, { ...jazz, public_id: 'copy', sentiment_mark: 5 });
  const kept = addActivity(DB, { ...jazz, public_id: 'kept', sentiment_mark: 5, description: 'The kept one.' });
  const market = addActivity(DB, { public_id: 'market', title: 'Night Market', kind: 'food_and_drink', sentiment_mark: 4 });
  // Out of the way until the merge, so the first pick is always the copy.
  DB.db.prepare("UPDATE activities SET held_on = '2026-12-01' WHERE id = ?").run(kept.id);
  addPerson(DB, PERSON, '2026-12-01T12:00:00Z');
  return { env: { DB, LOG: { put: async () => {}, get: async () => null } }, copy, kept, market };
}

function merge({ env, copy, kept }) {
  env.DB.db.prepare('UPDATE activities SET held_on = NULL WHERE id = ?').run(kept.id);
  env.DB.db
    .prepare(
      `INSERT INTO sessions (activity_id, starts_at, start_on, ends_at, for_group, status, is_past)
       SELECT ?, starts_at, start_on, ends_at, for_group, status, is_past FROM sessions WHERE activity_id = ? ON CONFLICT DO NOTHING`,
    )
    .run(kept.id, copy.id);
  env.DB.db.prepare('UPDATE activities SET merged_into_id = ? WHERE id = ?').run(kept.id, copy.id);
}

async function pick(env, reason = 'asked', date = TODAY, args = {}) {
  const inputs = readRequestInputs({ time_zone: 'America/Los_Angeles', ...args }, noon(date), { city: 'san_francisco' }).value;
  return pickActivity(env.DB, { personId: PERSON, reason, inputs, now: noon(date) });
}

async function call(env, name, args = {}, date = TODAY) {
  const request = new Request(`${ORIGIN}/mcp`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: withSfZone(name, args, env, PERSON) } }),
  });
  const deps = { ...mcpDeps(env, request, { route: '/mcp', origin: ORIGIN, base: '', logData: { userId: PERSON } }), now: () => noon(date), cardPngs: BASE_PNGS };
  return (await (await handleMcp(request, deps)).json()).result;
}
const idOf = (out) => out.structuredContent.recommendation_id;
const lines = (out) => out.content[0].text.split('\n');
const recommend = (env, reason, date, args = {}) => call(env, 'get_activity_recommendation', { reason, ...args }, date);

describe('a person\'s rows on a merged copy count for the kept activity', { skip }, () => {
  // Each filter: the row on the copy, and the label the kept activity is removed with.
  const filters = [
    ['recent_pick', ({ env, copy }) => addRecommendation(env.DB, { personId: PERSON, activityId: copy.id, createdAt: '2026-12-05T20:00:00Z', localDay: '2026-12-05', servedAt: '2026-12-05T20:00:00Z' })],
    ['would_not_do', ({ env, copy }) => addInterviewAnswer(env.DB, { personId: PERSON, activityId: copy.id, answer: 'would_not_do', at: '2026-11-01T12:00:00Z' })],
    ['interview_rest', ({ env, copy }) => addInterviewAnswer(env.DB, { personId: PERSON, activityId: copy.id, answer: 'would_do', at: '2026-12-09T12:00:00Z' })],
    ['stated_no', ({ env }) => env.DB.db.prepare("INSERT INTO stated_no (person_id, target_type, target_id, quote, stated_at) VALUES (?, 'activity', 'copy', 'no', '2026-12-01T12:00:00Z')").run(PERSON)],
  ];
  for (const [label, add] of filters) {
    test(label, async () => {
      const world = makeEnv();
      add(world);
      merge(world);
      const out = await pick(world.env);
      assert.equal(out.counts.removed[label], 1);
      assert.equal(out.pick.activity.public_id, 'market');
    });
  }

  test('the rest after two declines, one on each of the two', async () => {
    const world = makeEnv();
    for (const [a, day] of [[world.copy, '2026-10-20'], [world.kept, '2026-11-08']])
      addRecommendation(world.env.DB, { personId: PERSON, activityId: a.id, reason: 'daily', createdAt: `${day}T20:00:00Z`, localDay: day, servedAt: `${day}T20:00:00Z` });
    merge(world);
    const out = await pick(world.env, 'daily');
    assert.equal(out.counts.removed.declined_rest, 1);
    assert.equal(out.pick.activity.public_id, 'market');
  });

  test('a pick ruled out by the answer to its question', async () => {
    const world = makeEnv();
    const id = addRecommendation(world.env.DB, { personId: PERSON, activityId: world.copy.id, createdAt: '2026-12-05T20:00:00Z', localDay: '2026-12-05' });
    world.env.DB.db
      .prepare("INSERT INTO questions_asked (person_id, fact, recommendation_id, needs, asked_at, answered_at, outcome) VALUES (?, 'company', ?, '{}', ?, ?, 'ruled_out')")
      .run(PERSON, id, '2026-12-05T20:00:00Z', '2026-12-05T20:01:00Z');
    merge(world);
    const facts = await readPersonFacts(world.env.DB, PERSON, noon(TODAY).getTime());
    assert.deepEqual([...facts.ruledOut.keys()], [world.kept.id]);
  });

  test('taste evidence from an interview answer, a pick and a no', async () => {
    const world = makeEnv();
    addInterviewAnswer(world.env.DB, { personId: PERSON, activityId: world.copy.id });
    const id = addRecommendation(world.env.DB, { personId: PERSON, activityId: world.copy.id, createdAt: '2026-12-05T20:00:00Z', localDay: '2026-12-05', servedAt: '2026-12-05T20:00:00Z' });
    world.env.DB.db.prepare("INSERT INTO replies (recommendation_id, person_id, answer, replied_at) VALUES (?, ?, 'yes', '2026-12-05T20:05:00Z')").run(id, PERSON);
    world.env.DB.db.prepare("INSERT INTO stated_no (person_id, target_type, target_id, quote, stated_at) VALUES (?, 'activity', 'copy', 'no', '2026-12-01T12:00:00Z')").run(PERSON);
    merge(world);
    const events = await readEvidence(world.env.DB, PERSON);
    assert.equal(events.length, 3);
    assert.deepEqual([...new Set(events.map((e) => e.activityId))], [world.kept.id]);
  });

  test('a follow-up to a pick of the copy leaves the kept activity out', async () => {
    const world = makeEnv({ price_amount: 2000 });
    world.env.DB.db.prepare("UPDATE activities SET price_amount = 100, sentiment_mark = 1 WHERE public_id = 'market'").run();
    world.env.DB.db.prepare("UPDATE activities SET price_amount = 100 WHERE public_id = 'kept'").run();
    const first = await recommend(world.env, 'ask', '2026-10-01');
    assert.equal(first.structuredContent.idea, 'Jazz Night');
    merge(world);
    const out = await recommend(world.env, 'ask', TODAY, { change: 'cheaper', recommendation_id: idOf(first) });
    assert.equal(out.structuredContent.idea, 'Night Market');
  });
});

describe('a stored pick of a merged copy still works', { skip }, () => {
  const EVENING = { when: [{ start: '2026-12-10T18:00:00-08:00', end: '2026-12-10T23:00:00-08:00' }] };
  function sessionWorld() {
    const world = makeEnv({ hours_kind: null });
    addSession(world.env.DB, world.copy.id, { starts_at: '2026-12-11T03:00:00Z', ends_at: '2026-12-11T05:00:00Z' });
    return world;
  }

  test('details, a yes and feedback answer as before, and nothing reads as gone', async () => {
    const world = sessionWorld();
    const first = await recommend(world.env, 'ask', TODAY, EVENING);
    assert.equal(first.structuredContent.idea, 'Jazz Night');
    const id = idOf(first);
    merge(world);
    // What the collector later writes on the copy no longer matters.
    world.env.DB.db.prepare("UPDATE activities SET status = 'ended', held_on = '2026-12-10' WHERE id = ?").run(world.copy.id);
    world.env.DB.db.prepare("UPDATE sessions SET status = 'cancelled' WHERE activity_id = ?").run(world.copy.id);
    const details = await call(world.env, 'get_activity_details', { recommendation_id: id });
    assert.equal(details.structuredContent.status, undefined);
    assert.equal(details.structuredContent.about, 'The kept one.');
    assert.equal(details.structuredContent.hours, 'Thu 2026-12-10, 19:00-21:00');
    const yes = await call(world.env, 'record_reply', { recommendation_id: id, choice: 'yes' });
    assert.equal(lines(yes).some((l) => l.startsWith('Status')), false);
    assert.ok(lines(yes).at(-1).startsWith('Check-in: '));
    const daily = await recommend(world.env, 'daily', '2026-12-12');
    assert.equal(daily.structuredContent.check_in_first?.recommendation_id, id);
    const feedback = await call(world.env, 'record_feedback', { done: true }, '2026-12-12');
    assert.notEqual(feedback.isError, true);
    assert.equal(world.env.DB.count('outcomes', 'recommendation_id = ?', id), 1);
  });

  test('a cancellation on the kept activity is what counts', async () => {
    const world = sessionWorld();
    const id = idOf(await recommend(world.env, 'ask', TODAY, EVENING));
    merge(world);
    world.env.DB.db.prepare("UPDATE sessions SET status = 'cancelled' WHERE activity_id = ?").run(world.kept.id);
    const yes = await call(world.env, 'record_reply', { recommendation_id: id, choice: 'yes' });
    assert.equal(lines(yes)[1], 'Status: no longer available');
    // And nobody is asked how a cancelled night went.
    const daily = await recommend(world.env, 'daily', '2026-12-12');
    assert.equal(daily.structuredContent.check_in_first, undefined);
  });

  test('the same question again, and a request while the daily pick waits, give the stored pick', async () => {
    const world = makeEnv();
    const daily = await recommend(world.env, 'daily', TODAY);
    assert.equal(daily.structuredContent.idea, 'Jazz Night');
    merge(world);
    const again = await recommend(world.env, 'daily', TODAY);
    assert.equal(idOf(again), idOf(daily));
    const ask = await recommend(world.env, 'ask', TODAY);
    assert.equal(idOf(ask), idOf(daily));
    assert.equal(world.env.DB.count('recommendations'), 1);
  });

  test('a request while a daily pick of a dated session waits: the pick moves to the kept activity', async () => {
    const world = sessionWorld();
    world.env.DB.db.prepare('UPDATE activities SET held_on = ? WHERE id = ?').run(TODAY, world.market.id);
    const daily = await recommend(world.env, 'daily', TODAY, EVENING);
    assert.equal(daily.structuredContent.idea, 'Jazz Night');
    merge(world);
    const ask = await recommend(world.env, 'ask', TODAY, EVENING);
    assert.equal(idOf(ask), idOf(daily));
    const [row] = world.env.DB.rows('SELECT r.activity_id, s.activity_id AS session_of, r.state FROM recommendations r JOIN sessions s ON s.id = r.session_id');
    assert.deepEqual(row, { activity_id: world.kept.id, session_of: world.kept.id, state: 'served' });
  });
});
