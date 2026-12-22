// The questions after connect, end to end through the tools: the question that rides with a pick, the record
// that it was asked, the answer through record_person_data, and what the answer does to the pick.
// Every test drives the tool handlers the way the whim host does, over an in-memory D1 that runs every migration,
// with the real matching.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { mcpDeps } from '../src/index.js';
import { handleMcp } from '../src/mcp.js';
import { QUESTION_WORDING } from '../src/question-wording.js';
import { BASE_PNGS, withCards } from './support/card-pngs.js';
import { FakeD1, sqliteAvailable } from './support/fake-d1.js';
import { addActivity, addSession, withSfZone } from './support/activities.js';

const skip = sqliteAvailable ? false : 'node:sqlite is not available in this Node version';

const ORIGIN = 'https://whim.finlaycrasnier.com';
const PERSON = `u_${'a'.repeat(32)}`;
const NOW = new Date('2026-12-10T20:00:00Z'); // noon in San Francisco
const LATER = new Date('2026-12-10T20:30:00Z');
const AGE_LINE = "This one's for people aged 21 or over. How old are you?";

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
  logs() {
    return [...this.map.entries()].filter(([k]) => k.startsWith('log:')).map(([, v]) => JSON.parse(v));
  }
}

// A database with a 21-and-over bar (mark 5) and a museum (mark 3).
function makeEnv(barFields = {}) {
  const DB = new FakeD1();
  const bar = addActivity(DB, { public_id: 'bar', title: 'Late Bar Quiz', sentiment_mark: 5, min_age: 21, ...barFields });
  const museum = addActivity(DB, { public_id: 'museum', title: 'Harbour Museum', sentiment_mark: 3 });
  return { env: { LOG: new FakeKV(), DB }, bar, museum };
}

async function call(env, name, args = {}, { now = NOW, cards = BASE_PNGS } = {}) {
  const request = new Request(`${ORIGIN}/mcp`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: withSfZone(name, args, env, PERSON) } }),
  });
  const deps = {
    ...mcpDeps(env, request, { route: '/mcp', origin: ORIGIN, base: '', logData: { userId: PERSON } }),
    now: () => now,
    cardPngs: cards,
  };
  return (await (await handleMcp(request, deps)).json()).result;
}
const recommend = (env, args = {}, opts) => call(env, 'get_activity_recommendation', { reason: 'ask', ...args }, opts);
const record = (env, args, opts) => call(env, 'record_person_data', args, { now: LATER, ...opts });
const lines = (result) => result.content[0].text.split('\n');
const idea = (result) => result.structuredContent.idea;
const questions = (env) => env.DB.rows('SELECT fact, recommendation_id, needs, outcome FROM questions_asked ORDER BY id');
const stateOf = (env, id) => env.DB.rows('SELECT state FROM recommendations WHERE id = ?', id)[0].state;

describe('a pick that needs one fact', { skip }, () => {
  test('returns the pick, then names the fact with its question, and records that it asked', async () => {
    const { env } = makeEnv();
    const r = await recommend(env);
    assert.equal(idea(r), 'Late Bar Quiz');
    assert.deepEqual(r.structuredContent.question, { fact: 'age', asks: AGE_LINE });
    // The question lines come after the pick. The daily check line, last, says no daily check runs yet.
    assert.deepEqual(lines(r).slice(-4), ['Question: age', `Question asks: ${AGE_LINE}`, '', 'Daily check: not set up']);
    // The pick comes first: the card lines start the text.
    assert.match(lines(r)[0], /^Photo: /);
    assert.deepEqual(questions(env), [{ fact: 'age', recommendation_id: r.structuredContent.recommendation_id, needs: '{"min_age":21,"visit_year":2026}', outcome: null }]);
    const view = env.LOG.logs().find((e) => e.kind === 'view');
    assert.equal(view.data.question, 'age');
    assert.equal(view.data.filters.ability, 0);
  });

  test("Lift's picture goes with the question when the Worker has it, and no picture when it does not", async () => {
    const { env } = makeEnv();
    const r = await recommend(env, {}, { cards: withCards('lift') });
    assert.equal(r.structuredContent.question.photo_url, `${ORIGIN}/cards/lift-44444444.png`);
    assert.equal(lines(r).at(-3), `Question photo: ${ORIGIN}/cards/lift-44444444.png`);
    const { env: env2 } = makeEnv();
    assert.equal('photo_url' in (await recommend(env2)).structuredContent.question, false);
  });

  test('a pick with a question carries no interview picture', async () => {
    const { env } = makeEnv();
    const r = await recommend(env, {}, { cards: withCards('interview1') });
    assert.equal(r.structuredContent.question.fact, 'age');
    assert.equal('interview' in r.structuredContent, false);
  });

  test('the question is asked once: the next pick that needs the age asks nothing', async () => {
    const { env } = makeEnv();
    await recommend(env);
    addActivity(env.DB, { public_id: 'club', title: 'Night Club', sentiment_mark: 5, min_age: 21 });
    const again = await recommend(env, {}, { now: LATER });
    assert.equal(idea(again), 'Night Club');
    assert.equal('question' in again.structuredContent, false);
  });

  test('a fact Muse sent first counts as held, so the person sees no question', async () => {
    const { env } = makeEnv();
    await record(env, { facts: [{ name: 'birth_year', value: 1990, source: 'muse' }] }, { now: NOW });
    const r = await recommend(env, {}, { now: LATER });
    assert.equal(idea(r), 'Late Bar Quiz');
    assert.equal('question' in r.structuredContent, false);
  });

  test('a pick whose record names kit asks nothing and returns the kit text in its details', async () => {
    const DB = new FakeD1();
    addActivity(DB, { public_id: 'rink', title: 'Ice Rink', kit_or_skill: 'Skates; rentals sell out' });
    const env = { LOG: new FakeKV(), DB };
    const r = await recommend(env);
    assert.equal(idea(r), 'Ice Rink');
    assert.equal('question' in r.structuredContent, false);
    assert.equal(r.structuredContent.details.bring, 'Skates; rentals sell out');
    assert.ok(lines(r).includes('Bring: Skates; rentals sell out'));
    assert.deepEqual(questions(env), []);
  });
});

describe('the answer', { skip }, () => {
  test('an age that rules the pick out stores a birth year, says so, and the next call gives the next best pick', async () => {
    const { env } = makeEnv();
    const first = await recommend(env);
    const id = first.structuredContent.recommendation_id;
    const a = await record(env, { question_answer: { fact: 'age', value: 19, quote: "I'm 19" } });
    assert.notEqual(a.isError, true, JSON.stringify(a));
    assert.deepEqual(a.structuredContent.question, { fact: 'age', pick: 'ruled_out' });
    assert.deepEqual(lines(a).slice(-2), ['Question answered: age', 'Pick: ruled out']);
    assert.deepEqual(env.DB.rows('SELECT name, value, source, quote FROM person_facts'), [{ name: 'birth_year', value: '2007', source: 'person', quote: "I'm 19" }]);
    assert.equal(questions(env)[0].outcome, 'ruled_out');
    // A pick the person asked for is served, and served is final.
    assert.equal(stateOf(env, id), 'served');
    const next = await recommend(env, {}, { now: LATER });
    assert.equal(idea(next), 'Harbour Museum');
    assert.equal('question' in next.structuredContent, false);
  });

  test('an age that leaves the pick standing ends with the stored line; with Skip in the Worker, its picture', async () => {
    const { env } = makeEnv();
    await recommend(env);
    const a = await record(env, { question_answer: { fact: 'age', value: 30 } });
    assert.deepEqual(a.structuredContent.question, { fact: 'age', pick: 'stands', stored: QUESTION_WORDING.stored });
    assert.deepEqual(lines(a).slice(-3), ['Question answered: age', 'Pick: stands', `Stored: ${QUESTION_WORDING.stored}`]);

    const { env: env2 } = makeEnv();
    await recommend(env2);
    const b = await record(env2, { question_answer: { fact: 'age', value: 30 } }, { cards: withCards('skip') });
    assert.equal(b.structuredContent.question.photo_url, `${ORIGIN}/cards/skip-55555555.png`);
    assert.equal(lines(b).at(-1), `Stored photo: ${ORIGIN}/cards/skip-55555555.png`);
  });

  test('a skipped question stores nothing, keeps the pick, and is never asked again', async () => {
    const { env } = makeEnv();
    await recommend(env);
    const a = await record(env, { question_answer: { fact: 'age', skipped: true } });
    assert.deepEqual(a.structuredContent.question, { fact: 'age', pick: 'stands', stored: QUESTION_WORDING.stored });
    assert.equal(env.DB.count('person_facts'), 0);
    assert.equal(questions(env)[0].outcome, 'skipped');
    addActivity(env.DB, { public_id: 'club', title: 'Night Club', sentiment_mark: 5, min_age: 21 });
    const again = await recommend(env, {}, { now: new Date('2026-12-10T21:00:00Z') });
    assert.equal(idea(again), 'Night Club');
    assert.equal('question' in again.structuredContent, false);
  });

  test('a birth year sent as a fact also settles the open age question', async () => {
    const { env } = makeEnv();
    await recommend(env);
    const a = await record(env, { facts: [{ name: 'birth_year', value: 2010, source: 'person' }] });
    assert.deepEqual(a.structuredContent.question, { fact: 'age', pick: 'ruled_out' });
  });

  test('a daily pick still waiting is withdrawn when the answer rules it out, so the next daily check picks again', async () => {
    const { env } = makeEnv();
    const daily = await recommend(env, { reason: 'daily' });
    const id = daily.structuredContent.recommendation_id;
    assert.equal(daily.structuredContent.question.fact, 'age');
    assert.equal(stateOf(env, id), 'waiting');
    await record(env, { question_answer: { fact: 'age', value: 17 } });
    assert.equal(stateOf(env, id), 'withdrawn');
    // The museum has a mark of 3, under the daily bar, so add one that clears it.
    addActivity(env.DB, { public_id: 'gallery', title: 'Open Gallery', sentiment_mark: 4 });
    const next = await recommend(env, { reason: 'daily' }, { now: LATER });
    assert.equal(idea(next), 'Open Gallery');
    assert.notEqual(next.structuredContent.recommendation_id, id);
  });

  test('a question answer with no open question is stored and gets the stored line', async () => {
    const { env } = makeEnv();
    const a = await record(env, { question_answer: { fact: 'gender', value: 'woman' } });
    assert.deepEqual(a.structuredContent.question, { fact: 'gender', pick: 'none', stored: QUESTION_WORDING.stored });
    assert.deepEqual(env.DB.rows('SELECT name, value FROM person_facts'), [{ name: 'gender', value: '"woman"' }]);
  });

  test('an answer to a question hands out no interview picture', async () => {
    const { env } = makeEnv();
    await recommend(env);
    const a = await record(env, { question_answer: { fact: 'age', value: 30 } }, { cards: withCards('interview1', 'interview2') });
    assert.deepEqual(a.structuredContent.interview, { step: 'none' });
    assert.equal(env.DB.count('history'), 0);
  });

  test('a facts-only call with no question open answers as before, with no question field', async () => {
    const { env } = makeEnv();
    const a = await record(env, { facts: [{ name: 'gender', value: 'man', source: 'muse' }] });
    assert.equal('question' in a.structuredContent, false);
  });

  test('bad answers are refused and store nothing', async () => {
    const { env } = makeEnv();
    for (const bad of [
      { fact: 'height', value: 2 },
      { fact: 'age', value: '21' },
      { fact: 'age', value: 200 },
      { fact: 'drinks', value: 'no' },
      { fact: 'age', value: 21, skipped: true },
      { fact: 'company' },
    ]) {
      const r = await record(env, { question_answer: bad });
      assert.equal(r.isError, true, JSON.stringify(bad));
      assert.match(r.content[0].text, /^Invalid question_answer/);
    }
    assert.equal(env.DB.count('person_facts'), 0);
  });
});

describe('the drinks question', { skip }, () => {
  test("a no stores the person's words as a stated no for alcohol, rules the pick out, and the next pick is another", async () => {
    const { env } = makeEnv({ min_age: null, alcohol_centred: 1, title: 'Wine Tasting' });
    const first = await recommend(env);
    assert.deepEqual(first.structuredContent.question, { fact: 'drinks', asks: QUESTION_WORDING.drinks });
    const a = await record(env, { question_answer: { fact: 'drinks', value: false, quote: "I don't drink" } });
    assert.deepEqual(a.structuredContent.question, { fact: 'drinks', pick: 'ruled_out' });
    assert.deepEqual(env.DB.rows('SELECT target_type, target_id, quote FROM stated_no'), [{ target_type: 'alcohol', target_id: 'alcohol_centred', quote: "I don't drink" }]);
    assert.deepEqual(env.DB.rows('SELECT name, value, source FROM person_facts'), [{ name: 'drinks', value: 'false', source: 'person' }]);
    const next = await recommend(env, {}, { now: LATER });
    assert.equal(idea(next), 'Harbour Museum');
  });

  test('a yes stores that they drink, so Whim never asks again', async () => {
    const { env } = makeEnv({ min_age: null, alcohol_centred: 1 });
    await recommend(env);
    const a = await record(env, { question_answer: { fact: 'drinks', value: true } });
    assert.equal(a.structuredContent.question.pick, 'stands');
    assert.equal(env.DB.count('stated_no'), 0);
    addActivity(env.DB, { public_id: 'pub', title: 'Pub Crawl', sentiment_mark: 5, alcohol_centred: 1 });
    const again = await recommend(env, {}, { now: LATER });
    assert.equal(idea(again), 'Pub Crawl');
    assert.equal('question' in again.structuredContent, false);
  });

  test('Muse saying the person does not drink stops the question but writes no stated no', async () => {
    const { env } = makeEnv({ min_age: null, alcohol_centred: 1 });
    await record(env, { facts: [{ name: 'drinks', value: false, source: 'muse' }] }, { now: NOW });
    assert.equal(env.DB.count('stated_no'), 0);
    const r = await recommend(env, {}, { now: LATER });
    assert.equal(r.structuredContent.idea, 'Late Bar Quiz');
    assert.equal('question' in r.structuredContent, false);
  });
});

describe('the company question', { skip }, () => {
  test('no one to bring rules the pick out and the next call gives another; a new pick that needs company asks again', async () => {
    const { env } = makeEnv({ min_age: null, company: 'needs_company', title: 'Doubles Tennis' });
    addActivity(env.DB, { public_id: 'duo', title: 'Tandem Ride', sentiment_mark: 4, company: 'needs_company' });
    const first = await recommend(env);
    assert.equal(idea(first), 'Doubles Tennis');
    assert.deepEqual(first.structuredContent.question, { fact: 'company', asks: "This one's done in pairs or a group. Do you have someone to bring?" });
    const a = await record(env, { question_answer: { fact: 'company', value: false } });
    assert.deepEqual(a.structuredContent.question, { fact: 'company', pick: 'ruled_out' });
    const next = await recommend(env, {}, { now: LATER });
    assert.equal(idea(next), 'Tandem Ride');
    assert.equal(next.structuredContent.question.fact, 'company');
    const yes = await record(env, { question_answer: { fact: 'company', value: true } }, { now: new Date('2026-12-10T20:40:00Z') });
    assert.deepEqual(yes.structuredContent.question, { fact: 'company', pick: 'stands', stored: QUESTION_WORDING.stored_for_pick });
  });

  test('company sent with the request counts as held', async () => {
    const { env } = makeEnv({ min_age: null, company: 'needs_company' });
    const r = await recommend(env, { company: 'with_others' });
    assert.equal(idea(r), 'Late Bar Quiz');
    assert.equal('question' in r.structuredContent, false);
  });
});

describe('a session for one gender', { skip }, () => {
  test('names the group in the question, and an answer of another gender rules the pick out', async () => {
    const DB = new FakeD1();
    const swim = addActivity(DB, { public_id: 'swim', title: "Women's Swim", hours_kind: null, sentiment_mark: 5 });
    addSession(DB, swim.id, { starts_at: '2026-12-11T02:00:00Z', for_group: 'women' });
    addActivity(DB, { public_id: 'museum', title: 'Harbour Museum', sentiment_mark: 3 });
    const env = { LOG: new FakeKV(), DB };
    const r = await recommend(env);
    assert.equal(idea(r), "Women's Swim");
    assert.equal(r.structuredContent.question.asks, 'This session is just for women. How do you describe your gender?');
    const a = await record(env, { question_answer: { fact: 'gender', value: 'man' } });
    assert.equal(a.structuredContent.question.pick, 'ruled_out');
    assert.equal(idea(await recommend(env, {}, { now: LATER })), 'Harbour Museum');
  });
});
