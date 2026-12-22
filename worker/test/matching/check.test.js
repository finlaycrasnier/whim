// The model check (ARCHITECTURE.md 7.8, src/matching/check.js): after the ranking, a stubbed Workers AI model reads the
// best activities against what the person said they dislike, and can only lower a score. It fails open on an error,
// a timeout, a missing binding or the daily neuron cap, and it never sees the person's id.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { pickActivity, readRequestInputs, ALL_CHECKED_CONFLICT, NONE_CHECKED_FITS } from '../../src/matching/index.js';
import { dislikeLines, readAnswer } from '../../src/matching/check.js';
import { CHECK_DAILY_NEURONS, CHECK_MODEL, MAX_CHECKS } from '../../src/matching/provisional.js';
import { FakeD1, sqliteAvailable } from '../support/fake-d1.js';
import { addActivity, addFact } from '../support/activities.js';

const skip = sqliteAvailable ? false : 'node:sqlite is not available in this Node version';

const NOW = new Date('2026-12-11T18:00:00Z');
const TODAY_UTC = '2026-12-11';
const PERSON = `u_${'e'.repeat(32)}`;
const ARGS = { when: [{ start: '2026-12-12T09:00:00-08:00', end: '2026-12-12T21:00:00-08:00' }], transport: 'walk' };

async function pick(d1, { reason = 'asked', ai = null, checkMs } = {}) {
  const read = readRequestInputs(ARGS, NOW, { city: 'san_francisco' });
  assert.equal(read.ok, true, read.error);
  return pickActivity(d1, { personId: PERSON, reason, inputs: read.value, now: NOW, ai, ...(checkMs ? { checkMs } : {}) });
}
const picked = (out) => out.pick?.activity.title ?? null;

// A stub of the AI binding. answer(userText, n) gives the model's raw answer for the nth call.
function stubAi(answer) {
  const calls = [];
  return {
    calls,
    async run(model, input) {
      calls.push({ model, input });
      return answer(input.messages[1].content, calls.length);
    },
  };
}
const said = (answer, line = 0) => ({ response: JSON.stringify({ answer, line }), usage: { prompt_tokens: 300, completion_tokens: 12 } });
// Conflicts with line 1 for the punk gig, fits for the rest.
const punkConflicts = stubAi((text) => (text.includes('Punk gig') ? said('conflicts', 1) : said('fits')));
const neuronsToday = (d1) => d1.rows("SELECT used FROM connector_usage WHERE day = ? AND counter = 'neurons'", TODAY_UTC)[0]?.used ?? 0;

// A loud gig (mark 5) and a quiet bath house (mark 4), for a person who said "nothing loud".
function seed({ dislike = true } = {}) {
  const d1 = new FakeD1();
  const gig = addActivity(d1, { title: 'Punk gig', description: 'A loud punk show in a packed basement.', kind: 'live_shows', sentiment_mark: 5 });
  const bath = addActivity(d1, { title: 'Bath house', description: 'Warm pools and a quiet sauna.', kind: 'wellbeing', sentiment_mark: 4 });
  if (dislike) addFact(d1, PERSON, 'things_to_avoid', 'nothing loud');
  else d1.db.prepare('INSERT INTO people (id) VALUES (?)').run(PERSON);
  return { d1, gig, bath };
}

describe('the model check', { skip }, () => {
  test('a person with no stated dislikes gets no model call, and the pick is the ranking alone', async () => {
    const { d1 } = seed({ dislike: false });
    const ai = stubAi(() => said('conflicts', 1));
    const out = await pick(d1, { ai });
    assert.equal(picked(out), 'Punk gig');
    assert.equal(ai.calls.length, 0);
    assert.deepEqual(out.pick.scoreParts.check, { answer: 'skipped', factor: 1, why: 'no_dislikes' });
    assert.equal(neuronsToday(d1), 0);
  });

  test('a conflict with the person\'s words rules the top activity out, and the next one goes out', async () => {
    const { d1, gig } = seed();
    const ai = stubAi((text) => (text.includes('Punk gig') ? said('conflicts', 1) : said('fits')));
    const out = await pick(d1, { ai });
    assert.equal(picked(out), 'Bath house');
    assert.equal(ai.calls.length, 2);
    assert.equal(ai.calls[0].input.messages[1].content.includes('nothing loud'), true);
    assert.equal(ai.calls[0].model, CHECK_MODEL);
    assert.deepEqual(out.pick.scoreParts.check, { answer: 'fits', factor: 1 });
    assert.equal(out.pick.score, 4);
    // The next ten keep the ruled-out gig with its score and the check's answer.
    assert.deepEqual(out.pick.nextTen, [[gig.id, 5, 'conflicts']]);
    // Two calls of 300 tokens in and 12 out: (300 x 5,500 + 12 x 36,364) / 1,000,000 neurons each.
    assert.ok(Math.abs(neuronsToday(d1) - 2 * ((300 * 5500 + 12 * 36364) / 1e6)) < 1e-9);
  });

  test('the model reads only the dislike lines and the activity\'s public facts, never the person\'s id', async () => {
    const { d1 } = seed();
    const ai = stubAi(() => said('fits'));
    await pick(d1, { ai });
    const sent = JSON.stringify(ai.calls);
    assert.equal(sent.includes(PERSON), false);
    assert.equal(sent.includes(PERSON.slice(2)), false);
    assert.match(ai.calls[0].input.messages[1].content, /^Lines:\n1\. \(the person\) nothing loud\n\nActivity:\n\{"title":"Punk gig"/);
    assert.equal(/price|score|2026/.test(ai.calls[0].input.messages[1].content), false);
  });

  test('a conflict with a line the agent sent counts only as unsure, which halves the score', async () => {
    const { d1 } = seed({ dislike: false });
    d1.db
      .prepare("INSERT INTO profile_sentences (person_id, sentence, source, created_at) VALUES (?, 'Things to avoid: loud places', 'muse', '2026-12-01T12:00:00Z')")
      .run(PERSON);
    const ai = stubAi((text) => (text.includes('Punk gig') ? said('conflicts', 1) : said('fits')));
    const out = await pick(d1, { ai });
    assert.match(ai.calls[0].input.messages[1].content, /1\. \(their assistant\) loud places/);
    // The gig drops to 5 x 0.5 = 2.5, below the bath house's 4, which the check then reads and passes.
    assert.equal(picked(out), 'Bath house');
    assert.equal(ai.calls.length, 2);
  });

  test('an unsure answer lowers the score but keeps a pick that still wins', async () => {
    const d1 = new FakeD1();
    addActivity(d1, { title: 'Punk gig', kind: 'live_shows', sentiment_mark: 5 });
    const low = addActivity(d1, { title: 'Bingo', kind: 'social_and_games', sentiment_mark: 2 });
    addFact(d1, PERSON, 'things_to_avoid', 'nothing loud');
    const ai = stubAi(() => said('unsure', 1));
    const out = await pick(d1, { ai });
    // 5 x 0.5 = 2.5 still beats 2, so the check stops after one call.
    assert.equal(picked(out), 'Punk gig');
    assert.equal(ai.calls.length, 1);
    assert.equal(out.pick.score, 2.5);
    assert.deepEqual(out.pick.scoreParts.check, { answer: 'unsure', factor: 0.5, line: 1, score_before_check: 5 });
    assert.deepEqual(out.pick.nextTen, [[low.id, 2]]);
  });

  test('a model error fails open: the pick goes out unchecked, and the call still counts', async () => {
    const { d1 } = seed();
    const ai = stubAi(() => {
      throw new Error('AI error 3040');
    });
    const out = await pick(d1, { ai });
    assert.equal(picked(out), 'Punk gig');
    assert.equal(ai.calls.length, 1);
    assert.deepEqual(out.pick.scoreParts.check, { answer: 'failed', factor: 1, why: 'error' });
    assert.ok(neuronsToday(d1) > 0);
  });

  test('a slow model fails open at the time limit', async () => {
    const { d1 } = seed();
    const ai = stubAi(() => new Promise(() => {}));
    const started = Date.now();
    const out = await pick(d1, { ai, checkMs: 40 });
    assert.ok(Date.now() - started < 1500);
    assert.equal(picked(out), 'Punk gig');
    assert.deepEqual(out.pick.scoreParts.check, { answer: 'failed', factor: 1, why: 'timeout' });
  });

  test('an answer the code cannot read fails open', async () => {
    const { d1 } = seed();
    const ai = stubAi(() => ({ response: 'I am not sure what you mean.' }));
    const out = await pick(d1, { ai });
    assert.equal(picked(out), 'Punk gig');
    assert.deepEqual(out.pick.scoreParts.check, { answer: 'failed', factor: 1, why: 'bad_answer' });
  });

  test('with no AI binding the check is skipped', async () => {
    const { d1 } = seed();
    const out = await pick(d1, { ai: null });
    assert.equal(picked(out), 'Punk gig');
    assert.deepEqual(out.pick.scoreParts.check, { answer: 'skipped', factor: 1, why: 'no_binding' });
  });

  test('at the daily neuron cap the check is skipped and writes nothing', async () => {
    const { d1 } = seed();
    d1.db.prepare("INSERT INTO connector_usage (day, counter, used) VALUES (?, 'neurons', ?)").run(TODAY_UTC, CHECK_DAILY_NEURONS - 0.5);
    const ai = stubAi(() => said('conflicts', 1));
    const out = await pick(d1, { ai });
    assert.equal(ai.calls.length, 0);
    assert.equal(picked(out), 'Punk gig');
    assert.deepEqual(out.pick.scoreParts.check, { answer: 'skipped', factor: 1, why: 'capped' });
    assert.equal(neuronsToday(d1), CHECK_DAILY_NEURONS - 0.5);
  });

  test('a request the person made gets nothing when every checked activity conflicts, after five checks at most', async () => {
    const d1 = new FakeD1();
    for (let i = 0; i < 7; i++) addActivity(d1, { title: `Loud night ${i}`, sentiment_mark: 5 - (i % 2) });
    addFact(d1, PERSON, 'things_to_avoid', 'nothing loud');
    const ai = stubAi(() => said('conflicts', 1));
    const out = await pick(d1, { ai });
    assert.equal(out.pick, null);
    assert.equal(out.resultReason, ALL_CHECKED_CONFLICT);
    assert.equal(ai.calls.length, MAX_CHECKS);
  });

  test('a daily check sends only an activity that fits and clears the bar', async () => {
    // The gig conflicts, and the bath house (mark 3) is below the daily bar of 4: nothing goes out.
    const d1 = new FakeD1();
    addActivity(d1, { title: 'Punk gig', kind: 'live_shows', sentiment_mark: 5 });
    addActivity(d1, { title: 'Bath house', kind: 'wellbeing', sentiment_mark: 3 });
    addFact(d1, PERSON, 'things_to_avoid', 'nothing loud');
    const out = await pick(d1, { reason: 'daily', ai: punkConflicts });
    assert.equal(out.pick, null);
    assert.equal(out.resultReason, NONE_CHECKED_FITS);

    // An unsure answer is not enough for an unasked pick: the next activity that fits goes out.
    const { d1: d2 } = seed();
    const ai = stubAi((text) => (text.includes('Punk gig') ? said('unsure', 1) : said('fits')));
    const daily = await pick(d2, { reason: 'daily', ai });
    assert.equal(picked(daily), 'Bath house');
    assert.equal(daily.pick.score, 4);
  });
});

describe('the check\'s parts', () => {
  test('dislike lines: the person\'s words first, the agent\'s avoid lines, and only sentences that state a dislike', () => {
    const rows = [
      { kind: 'sentence', source: 'person', text: 'I love long walks.' },
      { kind: 'sentence', source: 'muse', text: 'Things to avoid: crowds' },
      { kind: 'sentence', source: 'muse', text: 'Works late on Fridays.' },
      { kind: 'avoid', source: 'person', text: '"nothing loud"' },
      { kind: 'never', source: 'person', text: 'Never jazz' },
      { kind: 'never', source: 'person', text: 'never jazz' },
      { kind: 'sentence', source: 'person', text: "I don't like crowds" },
      { kind: 'sentence', source: 'person', text: 'Never suggest: anything with clowns' },
      { kind: 'sentence', source: 'person', text: 'I have no car' },
      { kind: 'sentence', source: 'person', text: "I'm not free on Mondays" },
      { kind: 'sentence', source: 'person', text: 'Coffee without milk' },
    ];
    assert.deepEqual(dislikeLines(rows), [
      { text: 'nothing loud', source: 'person' },
      { text: 'Never jazz', source: 'person' },
      { text: "I don't like crowds", source: 'person' },
      { text: 'anything with clowns', source: 'person' },
      { text: 'crowds', source: 'muse' },
    ]);
    assert.deepEqual(dislikeLines([]), []);
  });

  test('the answer is read from JSON, from text, or not at all', () => {
    assert.deepEqual(readAnswer({ response: '{"answer": "Conflicts", "line": 2}' }), { answer: 'conflicts', line: 2 });
    assert.deepEqual(readAnswer({ response: { answer: 'fits', line: 0 } }), { answer: 'fits', line: 0 });
    assert.deepEqual(readAnswer({ choices: [{ message: { content: '<think>x</think>{"answer":"unsure","line":"1"}' } }] }), { answer: 'unsure', line: 1 });
    assert.deepEqual(readAnswer({ response: 'It fits.' }), { answer: 'fits', line: 0 });
    assert.equal(readAnswer({ response: 'No idea.' }), null);
    assert.equal(readAnswer({ response: 'It conflicts? No, it fits.' }), null);
    assert.equal(readAnswer(null), null);
  });
});
