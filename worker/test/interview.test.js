// record_person_data and the interview at connect: what each input stores, the bad inputs it refuses, the
// picture steps and their two-send cap, picture 1 with a recommendation, the first pick, and what the log keeps.
// Every test drives the tool handlers the way the whim host does, over an in-memory D1 that runs every migration.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { mcpDeps } from '../src/index.js';
import { handleMcp } from '../src/mcp.js';
import { CATALOGUE } from '../src/catalogue.js';
import { INTERVIEW_PICTURES } from '../src/interview-tiles.js';
import { pickActivity, readRequestInputs } from '../src/matching/index.js';
import { BASE_PNGS, FAKE_DESIGNED_SF24, FAKE_PNGS, withCards } from './support/card-pngs.js';
import { FakeD1, sqliteAvailable } from './support/fake-d1.js';
import { addActivity, withSfZone } from './support/activities.js';
import { withoutMs } from './support/log.js';

const skip = sqliteAvailable ? false : 'node:sqlite is not available in this Node version';

const ORIGIN = 'https://whim.finlaycrasnier.com';
const PERSON_A = `u_${'a'.repeat(32)}`;
const PERSON_B = `u_${'b'.repeat(32)}`;
const NOW = new Date('2026-12-10T20:00:00Z'); // noon in San Francisco
const AT = '2026-12-10T20:00:00Z';
const PICTURES = withCards('interview1', 'interview2');
// A time this many minutes after NOW, as the options of a call. A hand-out more than 10 minutes after the last one
// is a new send (PICTURE_SAME_SEND_MINUTES).
const MINUTE_MS = 60_000;
const after = (minutes) => ({ now: new Date(NOW.getTime() + minutes * MINUTE_MS) });
const atAfter = (minutes) => after(minutes).now.toISOString().replace(/\.\d{3}Z$/, 'Z');
const [P1, P2] = INTERVIEW_PICTURES;
const P1_IDS = P1.tiles.map((t) => t.id);
const P2_IDS = P2.tiles.map((t) => t.id);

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

// A database with an activity for every tile (mark 5, so a tile would win when it is in play) and two plain
// activities: the museum (mark 4) and the park (mark 3, outdoors).
function makeEnv({ tiles = true } = {}) {
  const DB = new FakeD1();
  if (tiles) {
    const kinds = ['outdoors', 'exercise_and_sport', 'arts_and_culture', 'food_and_drink', 'live_shows', 'volunteering', 'social_and_games', 'wellbeing'];
    for (const p of INTERVIEW_PICTURES)
      p.tiles.forEach((t, i) => addActivity(DB, { public_id: t.id, title: t.label, sentiment_mark: 5, kind: kinds[i], alcohol_centred: 0 }));
  }
  addActivity(DB, { public_id: 'museum', title: 'Harbour Museum', sentiment_mark: 4, kind: 'arts_and_culture', alcohol_centred: 0 });
  addActivity(DB, { public_id: 'park', title: 'Quiet Park', sentiment_mark: 3, kind: 'outdoors', alcohol_centred: 0 });
  return { LOG: new FakeKV(), DB };
}

async function call(env, name, args = {}, { person = PERSON_A, cards = PICTURES, now = NOW, deps: extra = {} } = {}) {
  const request = new Request(`${ORIGIN}/mcp`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: withSfZone(name, args, env, person) } }),
  });
  const deps = {
    ...mcpDeps(env, request, { route: '/mcp', origin: ORIGIN, base: '', logData: { userId: person } }),
    now: () => now,
    cardPngs: cards,
    ...extra,
  };
  return (await (await handleMcp(request, deps)).json()).result;
}

const record = (env, args, opts) => call(env, 'record_person_data', args, opts);
const recommend = (env, args, opts) => call(env, 'get_activity_recommendation', args, opts);
const text = (result) => result.content[0].text;
const lines = (result) => text(result).split('\n');
const people = (env) => env.DB.rows('SELECT id, input_counter, picture_sent_count, picture_answered FROM people');
const choices = (env, person = PERSON_A) =>
  env.DB.rows(
    `SELECT c.picture, c.position, a.public_id AS id, c.answer, c.shown_at, c.answered_at
     FROM interview_choices c JOIN activities a ON a.id = c.activity_id WHERE c.person_id = ? ORDER BY c.picture, c.position`,
    person,
  );
const PERSON_TABLES = ['person_facts', 'profile_sentences', 'stated_no', 'interview_choices', 'history'];
const personRows = (env) => Object.fromEntries(PERSON_TABLES.map((t) => [t, env.DB.count(t)]));

const pictureLines = (p, hash) => [
  `Interview: picture ${p.picture}`,
  `Photo: ${ORIGIN}/cards/${p.key}-${hash}.png`,
  `Ask: ${p.ask}`,
  ...p.tiles.map((t, i) => `Tile ${i + 1}: ${t.id} | ${t.label}`),
];
const RECORDED_NOTHING = ['Recorded facts: 0', 'Recorded statements: 0', 'Recorded never suggest: 0', 'Recorded picture answer: none'];
// The lines an Interview: done result ends with while no daily check runs (daily-check.test.js).
const DAILY_LINES = ['', 'Daily check: not set up'];
// A result's text without that line, for tests about other lines.
const noDailyLine = (t) => t.replace(/\n\nDaily check: not set up$/, '');
// The person's row when the call cap counted the call and nothing else was stored.
const COUNT_ONLY = [{ id: PERSON_A, input_counter: 0, picture_sent_count: 0, picture_answered: 0 }];

describe('record_person_data stores each input', { skip }, () => {
  test('facts: one row per name and source, with typed JSON values and the quote', async () => {
    const env = makeEnv();
    const out = await record(env, {
      facts: [
        { name: 'home_area', value: '  Mission District ', source: 'muse' },
        { name: 'birth_year', value: 1991, source: 'person', quote: 'I was born in 91' },
        { name: 'gender', value: 'woman', source: 'muse' },
        { name: 'transport', value: 'bike', source: 'person' },
        { name: 'access_needs', value: 'No stairs', source: 'person' },
        { name: 'things_to_avoid', value: 'Crowds', source: 'person' },
      ],
    });
    assert.notEqual(out.isError, true);
    assert.deepEqual(lines(out).slice(0, 4), ['Recorded facts: 6', 'Recorded statements: 0', 'Recorded never suggest: 0', 'Recorded picture answer: none']);
    assert.deepEqual(
      env.DB.rows('SELECT name, value, source, stated_at, quote FROM person_facts WHERE person_id = ? ORDER BY id', PERSON_A),
      [
        { name: 'home_area', value: '"Mission District"', source: 'muse', stated_at: AT, quote: null },
        { name: 'birth_year', value: '1991', source: 'person', stated_at: AT, quote: 'I was born in 91' },
        { name: 'gender', value: '"woman"', source: 'muse', stated_at: AT, quote: null },
        { name: 'transport', value: '"bike"', source: 'person', stated_at: AT, quote: null },
        { name: 'access_needs', value: '"No stairs"', source: 'person', stated_at: AT, quote: null },
        { name: 'things_to_avoid', value: '"Crowds"', source: 'person', stated_at: AT, quote: null },
      ],
    );
    assert.equal(env.DB.count('profile_sentences'), 0);
    assert.equal(people(env)[0].input_counter, 1);
  });

  test('a newer fact from the same source replaces the older one, and another source keeps its own row', async () => {
    const env = makeEnv();
    await record(env, { facts: [{ name: 'home_area', value: 'Mission', source: 'muse' }] });
    await record(env, { facts: [{ name: 'home_area', value: 'Sunset', source: 'person', quote: 'I live in the Sunset' }] });
    const later = new Date('2026-12-11T20:00:00Z');
    await record(env, { facts: [{ name: 'home_area', value: 'Richmond', source: 'muse' }] }, { now: later });
    assert.deepEqual(env.DB.rows('SELECT value, source, stated_at, quote FROM person_facts ORDER BY source'), [
      { value: '"Richmond"', source: 'muse', stated_at: '2026-12-11T20:00:00Z', quote: null },
      { value: '"Sunset"', source: 'person', stated_at: AT, quote: 'I live in the Sunset' },
    ]);
  });

  test('things to avoid from Muse goes to the text profile only', async () => {
    const env = makeEnv();
    await record(env, { facts: [{ name: 'things_to_avoid', value: 'loud bars', source: 'muse' }] });
    assert.equal(env.DB.count('person_facts'), 0);
    assert.equal(env.DB.count('stated_no'), 0);
    assert.deepEqual(env.DB.rows('SELECT sentence, source FROM profile_sentences'), [{ sentence: 'Things to avoid: loud bars', source: 'muse' }]);
  });

  test('statements become profile sentences with their source, and an exact repeat is stored once', async () => {
    const env = makeEnv();
    const statements = [
      { text: 'Likes quiet mornings', source: 'person' },
      { text: 'Runs most weekends', source: 'muse' },
      { text: 'Likes quiet mornings', source: 'person' },
    ];
    const out = await record(env, { statements });
    assert.equal(lines(out)[1], 'Recorded statements: 3');
    await record(env, { statements: [statements[0]] });
    assert.deepEqual(env.DB.rows('SELECT sentence, source, created_at FROM profile_sentences ORDER BY id'), [
      { sentence: 'Likes quiet mornings', source: 'person', created_at: AT },
      { sentence: 'Runs most weekends', source: 'muse', created_at: AT },
    ]);
  });

  test('never_suggest: each named target is one stated_no row with the quote, and words with no target go to the text profile', async () => {
    const env = makeEnv();
    const out = await record(env, {
      never_suggest: [
        { quote: "I don't drink", alcohol: true },
        { quote: 'No gigs or karaoke please', kinds: ['live_shows'], activity_ids: ['sf0055'] },
        { quote: 'Nothing loud' },
        { quote: 'not a drinker', alcohol: false },
      ],
    });
    assert.equal(lines(out)[2], 'Recorded never suggest: 4');
    assert.deepEqual(env.DB.rows('SELECT target_type, target_id, quote, stated_at FROM stated_no ORDER BY id'), [
      { target_type: 'alcohol', target_id: 'alcohol_centred', quote: "I don't drink", stated_at: AT },
      { target_type: 'kind', target_id: 'live_shows', quote: 'No gigs or karaoke please', stated_at: AT },
      { target_type: 'activity', target_id: 'sf0055', quote: 'No gigs or karaoke please', stated_at: AT },
    ]);
    assert.deepEqual(env.DB.rows('SELECT sentence, source FROM profile_sentences ORDER BY id'), [
      { sentence: 'Never suggest: Nothing loud', source: 'person' },
      { sentence: 'Never suggest: not a drinker', source: 'person' },
    ]);
    // A repeat of a target keeps one row with the newest quote.
    await record(env, { never_suggest: [{ quote: 'No live music', kinds: ['live_shows'] }] });
    assert.deepEqual(env.DB.rows("SELECT quote FROM stated_no WHERE target_type = 'kind'"), [{ quote: 'No live music' }]);
  });

  // The activities a request passes over for a stated no, by the count of the filter.
  const passing = async (env) => {
    const inputs = readRequestInputs({ time_zone: 'America/Los_Angeles' }, NOW, { city: 'san_francisco' }).value;
    const out = await pickActivity(env.DB, { personId: PERSON_A, reason: 'asked', inputs, now: NOW });
    return out.counts.removed;
  };
  const nos = (env) => env.DB.rows('SELECT target_type, target_id FROM stated_no ORDER BY id').map((r) => `${r.target_type}:${r.target_id}`);

  const drinks = (env, value, more = {}) => call(env, 'record_person_data', { facts: [{ name: 'drinks', value, source: 'person', ...more }] });
  const quotes = (env) => Object.fromEntries(env.DB.rows('SELECT target_id, quote FROM stated_no').map((r) => [r.target_id, r.quote]));

  test('drinks true from the person takes back the no for alcohol that drinks false set', async () => {
    const env = makeEnv();
    addActivity(env.DB, { public_id: 'bar', title: 'Wine Bar', alcohol_centred: 1 });
    // With no quote, with a quote, with a quote that changed since, and as the answers to a question.
    const sets = [
      () => drinks(env, false),
      () => drinks(env, false, { quote: "I don't drink" }),
      async () => (await drinks(env, false, { quote: 'off the booze' }), drinks(env, false, { quote: 'still off it' })),
      () => call(env, 'record_person_data', { question_answer: { fact: 'drinks', value: false, quote: 'no, never' } }),
    ];
    for (const set of sets) {
      await set();
      assert.equal((await passing(env)).stated_no, 1);
      // The agent's own guess lifts nothing.
      const guess = await call(env, 'record_person_data', { facts: [{ name: 'drinks', value: true, source: 'agent' }] });
      assert.doesNotMatch(text(guess), /Removed/);
      assert.equal((await passing(env)).stated_no, 1);
      const out = await drinks(env, true);
      assert.ok(text(out).split('\n').includes('Removed never suggest: 1'));
      assert.deepEqual(nos(env), []);
    }
    // With nothing to lift, the result claims no removal.
    assert.doesNotMatch(text(await drinks(env, true)), /Removed/);
    await drinks(env, false);
    await call(env, 'record_person_data', { question_answer: { fact: 'drinks', value: true } });
    assert.deepEqual(nos(env), []);
    // A new no in the same call stands.
    await call(env, 'record_person_data', { facts: [{ name: 'drinks', value: true, source: 'person' }], never_suggest: [{ quote: 'I drink, but no bars please', alcohol: true }] });
    assert.deepEqual(nos(env), ['alcohol:alcohol_centred']);
  });

  test('drinks true never takes back a no the person said in other words', async () => {
    const said = { never_suggest: [{ quote: 'never take me to a bar', alcohol: true }] };
    // On its own, with drinks false before it, and with drinks false after it.
    for (const before of [[said], [{ facts: [{ name: 'drinks', value: false, source: 'person' }] }, said], [said, { facts: [{ name: 'drinks', value: false, source: 'person', quote: 'I do not drink' }] }]]) {
      const env = makeEnv();
      for (const args of before) await call(env, 'record_person_data', args);
      const out = await drinks(env, true);
      assert.doesNotMatch(text(out), /Removed/);
      assert.deepEqual(quotes(env), { alcohol_centred: 'never take me to a bar' });
    }
    // The word alcohol as the quote of another no, or in a sentence, is no match either.
    const env = makeEnv();
    await call(env, 'record_person_data', { never_suggest: [{ quote: 'alcohol', kinds: ['food_and_drink'] }, { quote: 'Alcohol' }] });
    await drinks(env, true);
    assert.deepEqual(nos(env), ['kind:food_and_drink']);
    assert.equal(env.DB.count('profile_sentences'), 1);
  });

  test('a quote that covers several things takes back none of them, and naming one leaves the others in their own words', async () => {
    const env = makeEnv();
    const quote = 'no films, no gyms, no booze and not that one';
    await call(env, 'record_person_data', { never_suggest: [{ quote, kinds: ['film', 'exercise_and_sport'], alcohol: true, activity_ids: [P1_IDS[0]] }, { quote: 'no clubs', kinds: ['live_shows'] }] });
    const all = await call(env, 'record_person_data', { suggest_again: [quote] });
    assert.ok(text(all).includes('Removed never suggest: 0\nNever suggest not found: 1'));
    assert.equal(nos(env).length, 5);
    assert.equal((await call(env, 'record_person_data', { suggest_again: ['film'] })).structuredContent.removed_never_suggest, 1);
    // The model check reads the quotes: none may still say films.
    assert.deepEqual(quotes(env), { exercise_and_sport: 'exercise and sport', alcohol_centred: 'alcohol', [P1_IDS[0]]: P1.tiles[0].label, live_shows: 'no clubs' });
    // A quote for one thing still works, and so does the name in words.
    assert.equal((await call(env, 'record_person_data', { suggest_again: ['No clubs', 'exercise and sport'] })).structuredContent.removed_never_suggest, 2);
    assert.deepEqual(Object.keys(quotes(env)).sort(), [P1_IDS[0], 'alcohol_centred'].sort());
  });

  test('drinks true still works after another no with the same quote is taken back', async () => {
    const env = makeEnv();
    const quote = 'I do not drink or do sport';
    await call(env, 'record_person_data', { facts: [{ name: 'drinks', value: false, source: 'person', quote }], never_suggest: [{ quote, kinds: ['exercise_and_sport', 'film'] }] });
    // Said again, it changes no other no's words.
    await drinks(env, false, { quote });
    assert.deepEqual(new Set(Object.values(quotes(env))), new Set([quote]));
    await call(env, 'record_person_data', { suggest_again: ['film'] });
    await drinks(env, true);
    assert.deepEqual(quotes(env), { exercise_and_sport: 'exercise and sport' });
  });

  test('suggest_again lifts a no for a kind, alcohol, an activity, a genre, a venue or the words', async () => {
    const env = makeEnv();
    env.DB.db.prepare("UPDATE activities SET genre = 'jazz', venue_id = 'v9' WHERE public_id = 'museum'").run();
    await call(env, 'record_person_data', {
      never_suggest: [
        { quote: 'no sport', kinds: ['exercise_and_sport'] },
        { quote: 'no booze', alcohol: true },
        { quote: 'not that one', activity_ids: [P1_IDS[0]] },
        { quote: 'nothing with clowns' },
      ],
      picture_answer: { picture: 1, would_not_do: [P1_IDS[1]] },
    });
    for (const [type, target] of [['genre', 'jazz'], ['venue', 'v9']])
      env.DB.db.prepare("INSERT INTO stated_no (person_id, target_type, target_id, quote, stated_at) VALUES (?, ?, ?, 'x', ?)").run(PERSON_A, type, target, AT);
    const lift = async (...values) => call(env, 'record_person_data', { suggest_again: values });
    assert.equal(nos(env).length, 5);
    const out = await lift('exercise_and_sport');
    assert.ok(text(out).split('\n').includes('Removed never suggest: 1'));
    assert.deepEqual([out.structuredContent.removed_never_suggest, 'never_suggest_not_found' in out.structuredContent], [1, false]);
    assert.equal(nos(env).includes('kind:exercise_and_sport'), false);
    // Two that exist and one that does not: the result says which changed nothing.
    const mixed = await lift('alcohol', 'Jazz', 'film');
    assert.ok(text(mixed).includes('Removed never suggest: 2\nNever suggest not found: 1'));
    assert.deepEqual(mixed.structuredContent.never_suggest_not_found, 1);
    await lift('v9', P1_IDS[0]);
    assert.deepEqual(nos(env), []);
    // A tile the person said they would not do is a no for that activity too.
    assert.equal((await passing(env)).would_not_do, 1);
    assert.equal((await lift(P1_IDS[1])).structuredContent.removed_never_suggest, 1);
    assert.equal((await passing(env)).would_not_do, 0);
    // Words that named nothing exact are found by the words.
    assert.equal(env.DB.count('profile_sentences'), 1);
    assert.equal((await lift('Nothing with clowns')).structuredContent.removed_never_suggest, 1);
    assert.equal(env.DB.count('profile_sentences'), 0);
  });

  test('suggest_again that finds nothing never says it recorded or removed something', async () => {
    const env = makeEnv();
    await call(env, 'record_person_data', { never_suggest: [{ quote: 'no sport', kinds: ['exercise_and_sport'] }] }, { person: PERSON_B });
    const out = await call(env, 'record_person_data', { suggest_again: ['exercise_and_sport'] });
    assert.ok(text(out).includes('Removed never suggest: 0\nNever suggest not found: 1'));
    // Another person's no stays.
    assert.equal(env.DB.count('stated_no', 'person_id = ?', PERSON_B), 1);
  });

  test('suggest_again refuses bad input, and the same thing in both lists', async () => {
    const env = makeEnv();
    for (const bad of ['film', [1], [''], ['x'.repeat(301)], Array(11).fill('film')]) {
      const out = await call(env, 'record_person_data', { suggest_again: bad });
      assert.equal(out.isError, true, JSON.stringify(bad).slice(0, 40));
      assert.match(text(out), /^Invalid suggest_again/);
    }
    const both = await call(env, 'record_person_data', { suggest_again: ['film'], never_suggest: [{ quote: 'no films', kinds: ['film'] }] });
    assert.match(text(both), /^Invalid suggest_again: it names something that is also in never_suggest/);
    assert.equal(env.DB.count('stated_no'), 0);
  });

  test('never_suggest with no target reaches the model check as a dislike line, and a conflict rules the activity out', async () => {
    const env = makeEnv();
    env.DB.db.prepare("UPDATE activities SET sentiment_mark = 2 WHERE public_id GLOB 'sf*'").run();
    addActivity(env.DB, { public_id: 'clowns', title: 'Clown show', description: 'Clowns juggle and honk horns.', sentiment_mark: 5, kind: 'live_shows', alcohol_centred: 0 });
    await record(env, { never_suggest: [{ quote: 'anything with clowns' }], statements: [{ text: 'I have no car', source: 'person' }] });
    const calls = [];
    const ai = {
      async run(model, input) {
        calls.push(input.messages[1].content);
        const answer = input.messages[1].content.includes('Clown show') ? 'conflicts' : 'fits';
        return { response: JSON.stringify({ answer, line: answer === 'conflicts' ? 1 : 0 }) };
      },
    };
    const out = await recommend(env, {}, { deps: { matchActivity: pickActivity, ai } });
    assert.equal(out.structuredContent.idea, 'Harbour Museum');
    assert.match(calls[0], /^Lines:\n1\. \(the person\) anything with clowns\n\nActivity:\n\{"title":"Clown show"/);
    assert.equal(calls.some((c) => c.includes('no car')), false);
  });

  test('picture_answer: the picture rows get answered_at, named tiles get their answer, and the rest stay neutral', async () => {
    const env = makeEnv();
    const out = await record(env, { picture_answer: { picture: 1, would_do: ['sf2719', 'sf0989', 'sf2719'], would_not_do: ['sf17'] } });
    assert.equal(lines(out)[3], 'Recorded picture answer: picture 1');
    const rows = choices(env).filter((r) => r.picture === 1);
    assert.equal(rows.length, 8);
    assert.deepEqual(rows.map((r) => [r.position, r.id]), P1_IDS.map((id, i) => [i + 1, id]));
    for (const r of rows) {
      assert.equal(r.answered_at, AT, r.id);
      assert.equal(r.shown_at, AT, r.id);
    }
    assert.deepEqual(
      Object.fromEntries(rows.filter((r) => r.answer !== null).map((r) => [r.id, r.answer])),
      { sf2719: 'would_do', sf0989: 'would_do', sf17: 'would_not_do' },
    );
    // The answer raised the input counter. The step after it handed out picture 2, which the column does not count.
    assert.deepEqual(people(env), [{ id: PERSON_A, input_counter: 1, picture_sent_count: 0, picture_answered: 1 }]);
  });

  test('picture_answer with two empty lists still counts as an answer (the person said none)', async () => {
    const env = makeEnv();
    const out = await record(env, { picture_answer: { picture: 1, would_do: [], would_not_do: [] } });
    assert.equal(out.isError, undefined);
    assert.equal(choices(env).filter((r) => r.answered_at === AT && r.answer === null).length, 8);
    assert.equal(people(env)[0].picture_answered, 1);
    assert.equal(lines(out)[4], 'Interview: picture 2');
  });

  test('a picture 2 like is stored, and a tile from the other picture updates that picture\'s row only', async () => {
    const env = makeEnv();
    await record(env, { picture_answer: { picture: 1, would_do: ['sf22'] } });
    await record(env, { picture_answer: { picture: 2, would_do: ['sf0996'], would_not_do: ['sf0055', 'sf2719'] } });
    const rows = choices(env);
    const byId = Object.fromEntries(rows.map((r) => [r.id, r]));
    assert.equal(byId.sf0996.answer, 'would_do');
    assert.equal(byId.sf0055.answer, 'would_not_do');
    // The picture 1 tile named in the picture 2 answer changed its answer and kept picture 1's place.
    assert.deepEqual([byId.sf2719.picture, byId.sf2719.answer], [1, 'would_not_do']);
    assert.equal(byId.sf22.answer, 'would_do');
    assert.equal(rows.filter((r) => r.picture === 2 && r.answered_at !== null).length, 8);
    assert.equal(people(env)[0].input_counter, 2);
  });
});

describe('record_person_data refuses a bad input, names the field and stores nothing', { skip }, () => {
  const long = 'x'.repeat(301);
  const cases = [
    [{ facts: 'home' }, /^Invalid facts: send a list of at most 12 items/],
    [{ facts: Array(13).fill({ name: 'gender', value: 'x', source: 'muse' }) }, /^Invalid facts:/],
    [{ facts: [{ name: 'favourite_colour', value: 'red', source: 'person' }] }, /^Invalid facts\[0\]\.name: use one of home_area, birth_year/],
    [{ facts: [{ name: 'gender', value: 'x', source: 'friend' }] }, /^Invalid facts\[0\]\.source: use 'person' or 'agent'\.$/],
    [{ facts: [{ name: 'birth_year', value: '1990', source: 'person' }] }, /^Invalid facts\[0\]\.value: use a whole number from 1900 to 2026 for birth_year\.$/],
    [{ facts: [{ name: 'birth_year', value: 1850, source: 'person' }] }, /^Invalid facts\[0\]\.value:/],
    [{ facts: [{ name: 'birth_year', value: 2030, source: 'person' }] }, /^Invalid facts\[0\]\.value:/],
    [{ facts: [{ name: 'birth_year', value: 1990.5, source: 'person' }] }, /^Invalid facts\[0\]\.value:/],
    [{ facts: [{ name: 'transport', value: 'jetpack', source: 'person' }] }, /^Invalid facts\[0\]\.value: use one of walk, bike, public_transport, car for transport\.$/],
    [{ facts: [{ name: 'home_area', value: 'y'.repeat(201), source: 'muse' }] }, /^Invalid facts\[0\]\.value: use text of 1 to 200 characters for home_area\.$/],
    [{ facts: [{ name: 'gender', value: '   ', source: 'muse' }] }, /^Invalid facts\[0\]\.value:/],
    [{ facts: [{ name: 'gender', value: 'w', source: 'muse', quote: long }] }, /^Invalid facts\[0\]\.quote: use text of 1 to 300 characters\.$/],
    [{ statements: [{ text: long, source: 'person' }] }, /^Invalid statements\[0\]\.text:/],
    [{ statements: [{ text: 'hi', source: 'profile' }] }, /^Invalid statements\[0\]\.source:/],
    [{ statements: Array(11).fill({ text: 'a', source: 'person' }) }, /^Invalid statements:/],
    [{ never_suggest: [{ kinds: ['film'] }] }, /^Invalid never_suggest\[0\]\.quote:/],
    [{ never_suggest: [{ quote: 'no', kinds: ['raves'] }] }, /^Invalid never_suggest\[0\]\.kinds:/],
    [{ never_suggest: [{ quote: 'no', alcohol: 'yes' }] }, /^Invalid never_suggest\[0\]\.alcohol:/],
    [{ never_suggest: [{ quote: 'no', activity_ids: ['museum'] }] }, /^Invalid never_suggest\[0\]\.activity_ids: send a list of at most 16 ids from the Tile lines/],
    [{ picture_answer: { picture: 3 } }, /^Invalid picture_answer: send \{"picture": 1 or 2/],
    [{ picture_answer: [1] }, /^Invalid picture_answer:/],
    [{ picture_answer: { picture: 1, would_do: ['sf99'] } }, /^Invalid picture_answer\.would_do: send a list of at most 16 ids from the Tile lines/],
    [{ picture_answer: { picture: 1, would_not_do: 'sf22' } }, /^Invalid picture_answer\.would_not_do:/],
    [{ picture_answer: { picture: 1, would_do: ['sf22'], would_not_do: ['sf22'] } }, /^Invalid picture_answer: a tile id is in both would_do and would_not_do\./],
  ];
  test('each bad value', async () => {
    for (const [args, pattern] of cases) {
      const env = makeEnv();
      // A good fact rides along, so a partial write would show.
      const out = await record(env, { statements: [{ text: 'fine', source: 'person' }], ...args });
      assert.equal(out.isError, true, JSON.stringify(args).slice(0, 80));
      assert.match(text(out), pattern, JSON.stringify(args).slice(0, 80));
      assert.deepEqual(people(env), COUNT_ONLY, 'no person data');
      assert.deepEqual(personRows(env), { person_facts: 0, profile_sentences: 0, stated_no: 0, interview_choices: 0, history: 0 });
      assert.deepEqual(env.LOG.entries(), []);
    }
  });

  test('a database fault stores nothing and says so, and a call with no person is refused', async () => {
    const env = makeEnv();
    env.DB.beforeEach = (sql) => {
      if (sql.includes('INSERT INTO stated_no')) throw new Error('D1_ERROR: boom');
    };
    const out = await record(env, { facts: [{ name: 'gender', value: 'woman', source: 'muse' }], never_suggest: [{ quote: 'x', kinds: ['film'] }] });
    assert.deepEqual(out, { content: [{ type: 'text', text: 'Whim could not save that. Try again later.' }], isError: true });
    assert.deepEqual(personRows(env), { person_facts: 0, profile_sentences: 0, stated_no: 0, interview_choices: 0, history: 0 });
    assert.deepEqual(people(env), COUNT_ONLY);
    const noPerson = await record(makeEnv(), {}, { person: 'u_test' });
    assert.equal(noPerson.isError, true);
  });
});

describe('the interview steps', { skip }, () => {
  test('picture 1 goes out at most twice while unanswered, then the answer is done', async () => {
    const env = makeEnv();
    const first = await record(env, {});
    assert.deepEqual(lines(first), [...RECORDED_NOTHING, ...pictureLines(P1, FAKE_PNGS.interview1.hash)]);
    assert.deepEqual(first.structuredContent, {
      recorded: { facts: 0, statements: 0, never_suggest: 0, picture_answer: null },
      interview: {
        step: 'picture',
        picture: 1,
        photo_url: `${ORIGIN}/cards/interview1-11111111.png`,
        ask: P1.ask,
        tiles: P1.tiles.map((t, i) => ({ number: i + 1, id: t.id, label: t.label })),
      },
    });
    assert.deepEqual(people(env), [{ id: PERSON_A, input_counter: 0, picture_sent_count: 1, picture_answered: 0 }]);
    assert.deepEqual(env.DB.rows('SELECT kind, details, at FROM history'), [{ kind: 'picture_handed_out', details: '{"picture":1}', at: AT }]);
    assert.deepEqual(choices(env).map((r) => [r.picture, r.position, r.id, r.answer, r.answered_at]), P1_IDS.map((id, i) => [1, i + 1, id, null, null]));

    assert.equal(lines(await record(env, {}, after(11)))[4], 'Interview: picture 1');
    assert.equal(people(env)[0].picture_sent_count, 2);
    assert.equal(env.DB.count('interview_choices'), 8, 'the rows are made once');
    const third = await record(env, {}, after(22));
    assert.deepEqual(lines(third), [...RECORDED_NOTHING, 'Interview: done', ...DAILY_LINES]);
    assert.deepEqual(third.structuredContent.interview, { step: 'done' });
    assert.equal(env.DB.count('history'), 2);
  });

  test('after a picture went out, a call with only facts, statements or never_suggest hands out nothing', async () => {
    const env = makeEnv();
    await record(env, {});
    const before = choices(env);
    const later = new Date(NOW.getTime() + 86400000);
    const out = await record(
      env,
      { facts: [{ name: 'gender', value: 'woman', source: 'muse' }], statements: [{ text: 'Early riser', source: 'person' }], never_suggest: [{ quote: "I don't drink", alcohol: true }] },
      { now: later },
    );
    assert.equal(lines(out)[4], 'Interview: none');
    assert.equal(lines(out).length, 5);
    assert.deepEqual(out.structuredContent.interview, { step: 'none' });
    assert.equal(people(env)[0].picture_sent_count, 1);
    assert.equal(env.DB.count('history'), 1);
    assert.deepEqual(choices(env), before);
    assert.equal(env.LOG.entries().filter((e) => e.kind === 'person_data').at(-1).data.interview, 'none');
  });

  test('the connect call with facts hands out picture 1', async () => {
    const env = makeEnv();
    const out = await record(env, { facts: [{ name: 'gender', value: 'woman', source: 'muse' }] });
    assert.equal(lines(out)[4], 'Interview: picture 1');
    assert.equal(people(env)[0].picture_sent_count, 1);
  });

  test('after picture 1 is answered, picture 2 goes out once, and its answer ends the interview', async () => {
    const env = makeEnv();
    await record(env, {});
    const afterOne = await record(env, { picture_answer: { picture: 1, would_do: ['sf22'] } });
    assert.deepEqual(lines(afterOne).slice(4), pictureLines(P2, FAKE_PNGS.interview2.hash));
    // Picture 2 counts in history; the column counts picture 1 only.
    assert.equal(people(env)[0].picture_sent_count, 1);
    assert.equal(lines(await record(env, { statements: [{ text: 'Early riser', source: 'muse' }] }))[4], 'Interview: none');
    assert.equal(lines(await record(env, {}, after(11)))[4], 'Interview: done');
    assert.equal(env.DB.count('history', "json_extract(details, '$.picture') = 2"), 1);
    // Answering picture 2 late still ends the interview.
    const answered = await record(env, { picture_answer: { picture: 2, would_not_do: ['sf0293'] } });
    assert.equal(lines(answered)[4], 'Interview: done');
  });

  test('picture 2 answered goes straight to done', async () => {
    const env = makeEnv();
    await record(env, {});
    await record(env, { picture_answer: { picture: 1 } });
    const done = await record(env, { picture_answer: { picture: 2, would_do: [], would_not_do: ['sf0055'] } });
    assert.equal(lines(done)[4], 'Interview: done');
    assert.equal(env.DB.count('history', "json_extract(details, '$.picture') = 2"), 1);
  });

  test('a missing picture image gives done and writes nothing, so no broken link goes out', async () => {
    const env = makeEnv();
    const out = await record(env, {}, { cards: BASE_PNGS });
    assert.deepEqual(lines(out), [...RECORDED_NOTHING, 'Interview: done', ...DAILY_LINES]);
    assert.deepEqual(people(env), COUNT_ONLY);
    assert.equal(env.DB.count('history'), 0);
    // Picture 2 missing: picture 1 answered gives done.
    const env2 = makeEnv();
    const out2 = await record(env2, { picture_answer: { picture: 1 } }, { cards: withCards('interview1') });
    assert.equal(lines(out2)[4], 'Interview: done');
    assert.ok(!text(out2).includes('/cards/interview2'));
  });

  test('tiles whose activity the database lacks are skipped in the rows and counted in one log entry', async () => {
    const env = makeEnv({ tiles: false });
    const out = await record(env, {});
    assert.deepEqual(lines(out).slice(4), pictureLines(P1, FAKE_PNGS.interview1.hash));
    assert.equal(env.DB.count('interview_choices'), 0);
    const answered = await record(env, { picture_answer: { picture: 1, would_do: ['sf22'] } });
    assert.equal(answered.isError, undefined);
    assert.equal(people(env)[0].picture_answered, 1);
    assert.equal(lines(answered)[4], 'Interview: picture 2');
    const missing = env.LOG.entries().filter((e) => e.kind === 'interview_tiles_missing');
    assert.deepEqual(missing.map((e) => e.data), [
      { source: 'mcp', missing: 8, userId: PERSON_A },
      { source: 'mcp', missing: 16, userId: PERSON_A },
    ]);
  });

  test('a database fault while handing out a picture gives done', async () => {
    const env = makeEnv();
    env.DB.beforeEach = (sql) => {
      if (sql.includes("'picture_handed_out', json_object")) throw new Error('D1_ERROR: boom');
    };
    const out = await record(env, {});
    assert.equal(lines(out)[4], 'Interview: done');
    assert.deepEqual(people(env), COUNT_ONLY);
  });

  test('each person sees only their own interview state', async () => {
    const env = makeEnv();
    await record(env, { picture_answer: { picture: 1 } }, { person: PERSON_B });
    await record(env, { picture_answer: { picture: 2 } }, { person: PERSON_B });
    const a = await record(env, {});
    assert.equal(lines(a)[4], 'Interview: picture 1');
    assert.equal(choices(env, PERSON_A).every((r) => r.answered_at === null), true);
  });
});

describe('picture 1 with a recommendation', { skip }, () => {
  // The tiles rank below the museum here, so the pick is known before any picture has gone out.
  const ask = (env, opts) => {
    env.DB.db.prepare("UPDATE activities SET sentiment_mark = 2 WHERE public_id GLOB 'sf*'").run();
    return recommend(env, {}, { deps: { matchActivity: pickActivity }, ...opts });
  };

  test('the first recommendation carries picture 1 after the pick, and counts as a send', async () => {
    const env = makeEnv();
    const out = await ask(env);
    assert.equal(out.isError, undefined);
    const t = noDailyLine(text(out));
    assert.notEqual(t, text(out), 'a first ask says no daily check runs');
    const [pick, ...rest] = t.split('\n\nInterview: ');
    assert.match(pick, /^Photo: .*\/cards\/placeholder-/);
    assert.ok(pick.includes('Activity: Harbour Museum'), 'the pick comes first, and it is no tile');
    assert.deepEqual(`Interview: ${rest.join('')}`.split('\n'), pictureLines(P1, FAKE_PNGS.interview1.hash));
    assert.equal(out.structuredContent.interview.step, 'picture');
    assert.equal(out.structuredContent.idea, 'Harbour Museum');
    assert.equal(people(env)[0].picture_sent_count, 1);
  });

  test('after the picture went out at connect, it goes out once more with the first recommendation, and never again', async () => {
    const env = makeEnv();
    await record(env, {});
    assert.ok(text(await ask(env, after(11))).includes('Interview: picture 1'));
    assert.equal(people(env)[0].picture_sent_count, 2);
    const third = await ask(env, after(22));
    assert.equal(text(third).includes('Interview'), false);
    assert.equal('interview' in third.structuredContent, false);
    assert.equal(people(env)[0].picture_sent_count, 2);
  });

  test('an answered picture 1, a pending picture 2, or a missing image adds nothing', async () => {
    const env = makeEnv();
    // The answer hands out picture 2, which a recommendation never carries.
    await record(env, { picture_answer: { picture: 1 } });
    const historyBefore = env.DB.count('history');
    const out = await ask(env);
    assert.equal(text(out).includes('Interview'), false);
    assert.equal(env.DB.count('history'), historyBefore);
    const env2 = makeEnv();
    const plain = await ask(env2, { cards: BASE_PNGS });
    assert.equal(text(plain).includes('Interview'), false);
    assert.equal(env2.DB.rows('SELECT picture_sent_count FROM people')[0].picture_sent_count, 0);
  });

  test('a result with no pick carries no picture', async () => {
    const env = makeEnv();
    const out = await recommend(env, { reason: 'daily' }, { deps: { matchActivity: async () => ({ pick: null, counts: { considered: 0, removed: {}, passed: 0 }, result: 'nothing', resultReason: 'x' }) } });
    assert.deepEqual(out.structuredContent, { result: 'nothing' });
    assert.equal(env.DB.rows('SELECT picture_sent_count FROM people')[0].picture_sent_count, 0);
  });
});

describe('the same send: a hand-out within 10 minutes of the last one counts once', { skip }, () => {
  // The tiles rank below the museum, so each recommendation has a pick.
  const ask = (env, args, opts) => {
    env.DB.db.prepare("UPDATE activities SET sentiment_mark = 2 WHERE public_id GLOB 'sf*'").run();
    return recommend(env, args, { deps: { matchActivity: pickActivity }, ...opts });
  };
  const handouts = (env, picture) => env.DB.count('history', `kind = 'picture_handed_out' AND json_extract(details, '$.picture') = ${picture}`);
  const SECONDS_20 = { now: new Date(NOW.getTime() + 20_000) };
  const WEEKEND = [
    { start: '2026-12-12T10:00:00-08:00', end: '2026-12-12T22:00:00-08:00' },
    { start: '2026-12-13T10:00:00-08:00', end: '2026-12-13T22:00:00-08:00' },
  ];

  test('the live sequence: two recommendation calls 20 seconds apart both carry picture 1, and count one send', async () => {
    const env = makeEnv();
    const one = await ask(env, {});
    const two = await ask(env, { when: WEEKEND }, SECONDS_20);
    for (const out of [one, two]) {
      assert.ok(out.structuredContent.recommendation_id, 'each call has a pick');
      assert.deepEqual(noDailyLine(text(out)).split('\n\n').at(-1).split('\n'), pictureLines(P1, FAKE_PNGS.interview1.hash));
      assert.equal(out.structuredContent.interview.step, 'picture');
      assert.equal(out.structuredContent.interview.picture, 1);
    }
    assert.equal(people(env)[0].picture_sent_count, 1);
    assert.equal(handouts(env, 1), 1);
    for (const r of choices(env)) assert.equal(r.shown_at, AT, r.id);
    const same = env.LOG.entries().filter((e) => e.kind === 'interview_same_send');
    assert.deepEqual(same.map((e) => e.data), [{ source: 'mcp', picture: 1, userId: PERSON_A }]);

    // 11 minutes after the first hand-out is send 2, with a new history row and a new shown_at.
    assert.ok(text(await ask(env, {}, after(11))).includes('Interview: picture 1'));
    assert.equal(people(env)[0].picture_sent_count, 2);
    assert.equal(handouts(env, 1), 2);
    for (const r of choices(env)) assert.equal(r.shown_at, atAfter(11), r.id);

    // At the cap, a call within 10 minutes of send 2 still carries the picture and writes nothing.
    assert.ok(text(await ask(env, {}, after(15))).includes('Interview: picture 1'));
    assert.equal(people(env)[0].picture_sent_count, 2);
    assert.equal(handouts(env, 1), 2);

    // At the cap and outside the window, no picture.
    const late = await ask(env, {}, after(22));
    assert.ok(late.structuredContent.recommendation_id);
    assert.equal(text(late).includes('Interview'), false);
    assert.equal('interview' in late.structuredContent, false);
    assert.equal(handouts(env, 1), 2);
  });

  test('a picture from record_person_data and a recommendation soon after are one send', async () => {
    const env = makeEnv();
    await record(env, {});
    const out = await ask(env, {}, SECONDS_20);
    assert.ok(text(out).includes('Interview: picture 1'));
    assert.equal(people(env)[0].picture_sent_count, 1);
    assert.equal(handouts(env, 1), 1);
    // An empty call inside the window repeats the picture too.
    assert.deepEqual(lines(await record(env, {}, after(5))).slice(4), pictureLines(P1, FAKE_PNGS.interview1.hash));
    assert.equal(people(env)[0].picture_sent_count, 1);
  });

  test('picture 2 follows the same rule', async () => {
    const env = makeEnv();
    const answered = await record(env, { picture_answer: { picture: 1 } });
    assert.equal(lines(answered)[4], 'Interview: picture 2');
    assert.deepEqual(lines(await record(env, {}, SECONDS_20)).slice(4), pictureLines(P2, FAKE_PNGS.interview2.hash));
    assert.equal(handouts(env, 2), 1);
    // Picture 2 goes out once: the first hand-out is its cap, and inside the window it is the same send.
    assert.equal(lines(await record(env, {}, after(9)))[4], 'Interview: picture 2', 'the same send at the cap');
    assert.equal(handouts(env, 2), 1);
    const done = await record(env, {}, after(11));
    assert.deepEqual(lines(done).slice(4), ['Interview: done', ...DAILY_LINES]);
    assert.equal(handouts(env, 2), 1);
    assert.equal(people(env)[0].picture_sent_count, 0, 'the column counts picture 1 only');
  });

  test('inside the window, facts alone still get none, and an answered picture never goes out again', async () => {
    const env = makeEnv();
    await record(env, {});
    const facts = await record(env, { facts: [{ name: 'gender', value: 'woman', source: 'muse' }] }, after(1));
    assert.equal(lines(facts)[4], 'Interview: none');
    // The answer hands out picture 2. Picture 1 is answered, so neither path carries it again.
    const answer = await record(env, { picture_answer: { picture: 1 } }, after(2));
    assert.equal(lines(answer)[4], 'Interview: picture 2');
    const rec = await ask(env, {}, after(3));
    assert.equal(text(rec).includes('Interview'), false);
    assert.equal(lines(await record(env, {}, after(4)))[4], 'Interview: picture 2');
    assert.equal(handouts(env, 1), 1);
    // Picture 2 answered inside its window gives done.
    const end = await record(env, { picture_answer: { picture: 2 } }, after(5));
    assert.equal(lines(end)[4], 'Interview: done');
    assert.equal(lines(await record(env, {}, after(6)))[4], 'Interview: done');
  });
});

// The stall the readiness review found (14 December 2026): picture 2 went out, the person moved on without answering,
// and no result ever said done, so the first pick never came. Now the next record_person_data result after the
// same-send window says done once, until a request for a recommendation comes.
describe('an interview that stalls on picture 2', { skip }, () => {
  const LATER_FACT = { statements: [{ text: 'Likes early mornings', source: 'person' }] };
  const handouts = (env, picture) => env.DB.count('history', `kind = 'picture_handed_out' AND json_extract(details, '$.picture') = ${picture}`);
  const answerPicture1 = async (env) => {
    await record(env, {});
    const out = await record(env, { picture_answer: { picture: 1, would_do: ['sf22'] } }, after(1));
    assert.equal(lines(out)[4], 'Interview: picture 2');
  };

  test('a later call with only a statement says done, so the agent makes the first pick', async () => {
    const env = makeEnv();
    await answerPicture1(env);
    const out = await record(env, LATER_FACT, after(30));
    assert.equal(lines(out)[4], 'Interview: done');
    assert.deepEqual(out.structuredContent.interview, { step: 'done' });
    assert.equal(handouts(env, 2), 1, 'picture 2 is not sent again');
    assert.equal(env.LOG.entries().filter((e) => e.kind === 'person_data').at(-1).data.interview, 'done');
  });

  test('a call with no inputs after the window says done and sends picture 2 no more', async () => {
    const env = makeEnv();
    await answerPicture1(env);
    assert.deepEqual(lines(await record(env, {}, after(30))).slice(4), ['Interview: done', ...DAILY_LINES]);
    assert.equal(handouts(env, 2), 1);
  });

  test('inside the same-send window the person may still be answering, so a statement gets none', async () => {
    const env = makeEnv();
    await answerPicture1(env);
    assert.equal(lines(await record(env, LATER_FACT, after(5)))[4], 'Interview: none');
  });

  test('once the first pick is asked for, a later statement gets none again', async () => {
    const env = makeEnv();
    await answerPicture1(env);
    assert.equal(lines(await record(env, LATER_FACT, after(30)))[4], 'Interview: done');
    const pick = await recommend(env, { reason: 'first' }, { ...after(31), deps: { matchActivity: pickActivity } });
    assert.ok(pick.structuredContent.recommendation_id);
    assert.equal(lines(await record(env, LATER_FACT, after(40)))[4], 'Interview: none');
  });

  test('a pick the person asked for after picture 2 takes its place: no done after it', async () => {
    const env = makeEnv();
    await answerPicture1(env);
    const pick = await recommend(env, {}, after(20));
    assert.ok(pick.structuredContent.recommendation_id);
    assert.equal(text(pick).includes('Interview'), false);
    assert.equal(lines(await record(env, LATER_FACT, after(30)))[4], 'Interview: none');
  });

  test('picture 1 unanswered never counts as a stall on picture 2', async () => {
    const env = makeEnv();
    await record(env, {});
    assert.equal(lines(await record(env, LATER_FACT, after(30)))[4], 'Interview: none');
  });

  test('picture 2 answered late still ends the interview with done', async () => {
    const env = makeEnv();
    await answerPicture1(env);
    const out = await record(env, { picture_answer: { picture: 2, would_not_do: ['sf0055'] } }, after(60));
    assert.equal(lines(out)[4], 'Interview: done');
  });
});

describe('reason first', { skip }, () => {
  const first = (env, args = {}, opts = {}) => recommend(env, { reason: 'first', ...args }, { deps: { matchActivity: pickActivity }, ...opts });

  test('is stored as asked, served at once, is never one of the sixteen, and uses the first-pick card', async () => {
    const env = makeEnv();
    await record(env, { picture_answer: { picture: 1 } });
    await record(env, { picture_answer: { picture: 2 } });
    const out = await first(env, {}, { cards: withCards('interview1', 'interview2', 'placeholderfirst') });
    assert.equal(out.isError, undefined);
    assert.equal(out.structuredContent.idea, 'Harbour Museum');
    assert.equal(out.structuredContent.image_url, `${ORIGIN}/cards/placeholderfirst-33333333.png`);
    assert.match(text(out), /^Photo: https:\/\/whim\.finlaycrasnier\.com\/cards\/placeholderfirst-33333333\.png\n/);
    const [req] = env.DB.rows('SELECT reason, result, filter_counts, inputs FROM requests');
    assert.equal(req.reason, 'asked');
    assert.equal(req.result, 'pick');
    assert.equal(JSON.parse(req.filter_counts).interview_rest, 16);
    assert.deepEqual(JSON.parse(req.inputs), { reason: 'first', time_zone: 'America/Los_Angeles' });
    const [rec] = env.DB.rows('SELECT reason, state, facts_shown FROM recommendations');
    assert.deepEqual([rec.reason, rec.state], ['asked', 'served']);
    assert.equal(JSON.parse(rec.facts_shown).image_url, `${ORIGIN}/cards/placeholderfirst-33333333.png`);
    const view = env.LOG.entries().find((e) => e.kind === 'view');
    assert.equal(view.data.via, 'first');
  });

  test('falls back to the normal placeholder without its own card, and a designed card stays', async () => {
    const env = makeEnv();
    const out = await first(env);
    assert.match(out.structuredContent.image_url, /\/cards\/placeholder-[0-9a-f]{8}\.png$/);
    const env2 = makeEnv();
    const sf24 = CATALOGUE.find((e) => e.id === 'sf24');
    addActivity(env2.DB, { public_id: 'sf24', title: sf24.title, sentiment_mark: 5, link: sf24.sourceUrl, place_name: sf24.place.name });
    await record(env2, { picture_answer: { picture: 1 } });
    // No designed card ships today, so the test gives sf24 a fake one (test/support/card-pngs.js).
    const designed = await first(env2, {}, { cards: { ...withCards('placeholderfirst'), sf24: FAKE_DESIGNED_SF24 } });
    assert.equal(designed.structuredContent.image_url, `${ORIGIN}/cards/sf24-${FAKE_DESIGNED_SF24.hash}.${FAKE_DESIGNED_SF24.ext}`);
  });

  test('a picture shown again or answered days later rests from that later time', async () => {
    const env = makeEnv();
    const day0 = new Date(NOW.getTime() - 10 * 86400000);
    await record(env, {}, { now: day0 });
    assert.equal(people(env)[0].picture_sent_count, 1);
    await record(env, { picture_answer: { picture: 1, would_do: [P1_IDS[0]] } });
    await record(env, { picture_answer: { picture: 2 } });
    for (const r of choices(env)) assert.equal(r.shown_at, AT, `${r.picture}:${r.id}`);
    const out = await first(env);
    assert.equal(JSON.parse(env.DB.rows('SELECT filter_counts FROM requests')[0].filter_counts).interview_rest, 16);
  });

  test('has no daily bar', async () => {
    const env = makeEnv();
    await record(env, { picture_answer: { picture: 1 } });
    await record(env, { picture_answer: { picture: 2 } });
    // Only the park (mark 3) is left once the museum is a stated no: below the daily bar.
    await record(env, { never_suggest: [{ quote: 'no museums', kinds: ['arts_and_culture'] }] });
    const daily = await recommend(env, { reason: 'daily' }, { deps: { matchActivity: pickActivity } });
    assert.deepEqual(daily.structuredContent, { result: 'nothing' });
    const out = await first(env);
    assert.equal(out.structuredContent.idea, 'Quiet Park');
    // The stated no runs before the interview rest, so it also counts the two arts tiles.
    assert.equal(JSON.parse(env.DB.rows("SELECT filter_counts FROM requests WHERE reason = 'asked'")[0].filter_counts).stated_no, 3);
  });

  test('sits outside the daily limit: the day keeps its one unasked pick', async () => {
    const env = makeEnv();
    addActivity(env.DB, { public_id: 'cinema', title: 'Rooftop Cinema', sentiment_mark: 4, kind: 'film' });
    await record(env, { picture_answer: { picture: 1 } });
    await record(env, { picture_answer: { picture: 2 } });
    const firstPick = await first(env);
    const daily = await recommend(env, { reason: 'daily' }, { deps: { matchActivity: pickActivity } });
    assert.ok(daily.structuredContent.recommendation_id, 'the daily check still gets a pick');
    assert.notEqual(daily.structuredContent.idea, firstPick.structuredContent.idea);
    assert.deepEqual(env.DB.rows('SELECT reason, state FROM recommendations ORDER BY created_at, reason'), [
      { reason: 'asked', state: 'served' },
      { reason: 'daily', state: 'waiting' },
    ]);
  });

  test('a like from picture 1 changes which activity wins', async () => {
    // The museum and the park both have mark 4. Without a like the fixed order picks one of them. A like for a
    // tile of the other one's kind makes that one win.
    const build = async (wouldDo) => {
      const env = makeEnv();
      env.DB.db.prepare("UPDATE activities SET sentiment_mark = 4 WHERE public_id = 'park'").run();
      await record(env, { picture_answer: { picture: 1, would_do: wouldDo } });
      await record(env, { picture_answer: { picture: 2 } });
      return env;
    };
    const plainWinner = (await first(await build([]))).structuredContent.idea;
    // sf22 is an outdoors tile here (like the park), sf1002 an arts tile (like the museum).
    const likeLoser = plainWinner === 'Harbour Museum' ? 'sf22' : 'sf1002';
    const liked = (await first(await build([likeLoser]))).structuredContent.idea;
    assert.notEqual(liked, plainWinner);
    assert.ok(['Harbour Museum', 'Quiet Park'].includes(liked));
  });
});

describe('the log keeps counts and names only', { skip }, () => {
  test('no fact value, quote, statement or tile id reaches the log', async () => {
    const env = makeEnv();
    const secrets = ['Secretville', 'SECRET-QUOTE', 'Hates mimes deeply', 'never karaoke ever', 'sf2719', 'sf0055', 'nonbinaryish', 'Wheelchair user'];
    await record(env, {
      facts: [
        { name: 'home_area', value: 'Secretville', source: 'muse', quote: 'SECRET-QUOTE' },
        { name: 'gender', value: 'nonbinaryish', source: 'person' },
        { name: 'access_needs', value: 'Wheelchair user', source: 'person' },
        { name: 'birth_year', value: 1987, source: 'person' },
      ],
      statements: [{ text: 'Hates mimes deeply', source: 'person' }],
      never_suggest: [{ quote: 'never karaoke ever', activity_ids: ['sf0055'] }],
      picture_answer: { picture: 1, would_do: ['sf2719'] },
    });
    const logText = JSON.stringify(env.LOG.entries());
    for (const s of [...secrets, '1987']) assert.equal(logText.includes(s), false, s);
    const entry = env.LOG.entries().find((e) => e.kind === 'person_data');
    assert.deepEqual(entry.data, {
      source: 'mcp',
      facts: 4,
      factNames: ['home_area', 'gender', 'access_needs', 'birth_year'],
      statements: 1,
      neverSuggest: 1,
      statedNo: 1,
      picture: 1,
      wouldDo: 1,
      wouldNotDo: 0,
      interview: 'picture_2',
      userId: PERSON_A,
    });
  });
});
