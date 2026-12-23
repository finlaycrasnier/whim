// Texts that come back short. The write model's first answer is asked in parts; when it is short, one fix pass names
// the short parts with their word counts and takes back only the parts it changes. A text that is still a little short
// goes live at its floor; one that is far too short is held with a note. A fake model returns scripted parts, so the
// tests follow what goes live and what is held, and what the model was asked.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sqliteAvailable } from '../../worker/test/support/fake-d1.js';
import { discover } from '../src/runs.js';
import { Db } from '../src/db.js';
import { runJob } from '../src/consumer.js';
import { addJobs } from '../src/jobs.js';
import { fixNotes, textProblems } from '../src/model.js';
import { drain, fixture, makeEnv, timerDeps } from './support.js';

const skip = !sqliteAvailable;
const FOOPEE = 'http://www.foopee.com/punk/the-list/';
const VERSION = 'qwen3-embedding-0.6b-d512/texts-v1';

const words = (n, w = 'word') => Array(n).fill(w).join(' ');
const sentence = (n) => `${words(n - 1)} done`;
const DESCRIPTION = 'A night of live music by local bands. Guests stand near the stage and listen.';

// Parts with the given word counts, in key order, as the model would send them.
const rewriteParts = (c) => Object.fromEntries(['do', 'effort', 'social', 'setting', 'mood'].map((k, i) => [k, sentence(c[i])]));
const profileParts = (c) => Object.fromEntries(['feel', 'who', 'pace', 'sound'].map((k, i) => [k, sentence(c[i])]));
const GOOD = { description: DESCRIPTION, rewrite_parts: rewriteParts([10, 10, 10, 10, 10]), profile_parts: profileParts([9, 9, 9, 9]) };

// A fake Workers AI that answers the write call, the fix pass and the check from a script. The check model returns
// the texts it is given (or `checked` when set). `checked` may be a list, one answer for each check call in turn: an
// Error makes that call fail, and a string is an answer with no JSON. calls lists what was asked, with the user
// message of each.
function scriptedAi({ first, fix = null, checked = null }) {
  const calls = [];
  return {
    calls,
    async run(model, input) {
      const user = input.messages?.at(-1)?.content ?? '';
      if (model.includes('embedding')) {
        calls.push({ step: 'embed' });
        return { data: [Array.from({ length: 1024 }, (_, i) => Math.sin(i + 1))], usage: { prompt_tokens: 80 } };
      }
      let body;
      let step;
      if (model.includes('gemma')) {
        step = 'check';
        const answer = Array.isArray(checked) ? checked[calls.filter((c) => c.step === 'check').length] : checked;
        if (answer instanceof Error) {
          calls.push({ step, user });
          throw answer;
        }
        body = answer ?? JSON.parse(user.slice(user.indexOf('Texts to check: ') + 'Texts to check: '.length).split('\n\n')[0]);
      } else if (input.messages[0].content.includes('This is a fix pass')) {
        step = 'fix';
        body = fix;
      } else {
        step = 'write';
        body = { keep: true, why: '', kind: 'live_shows', ...first };
      }
      calls.push({ step, user });
      return { response: JSON.stringify(body), usage: { prompt_tokens: 900, completion_tokens: 250 } };
    },
  };
}

// Reads the first staged record of the foopee fixtures through to "ready", then runs its model job once. source: the
// record is taken as this source's (foopee has rank 1, eventbrite rank 0).
async function modelJobFor(ai, { source = null, edit = null } = {}) {
  const env = makeEnv({
    pages: { [FOOPEE]: { body: fixture('foopee-index.html') }, [`${FOOPEE}by-date.0.html`]: { body: fixture('foopee-week.html') } },
    ai,
  });
  env.d1.db.prepare('UPDATE settings SET active_embedding_version = ?').run(VERSION);
  if (env.d1.count('settings') === 0) env.d1.db.prepare('INSERT INTO settings (id, active_embedding_version) VALUES (1, ?)').run(VERSION);
  const deps = await timerDeps(env);
  await discover(deps, { only: ['foopee'] });
  await deps.usage.flush(deps.db);
  await drain(env);
  const db = new Db(env.d1);
  const [row] = env.d1.rows(`SELECT id FROM collector_staging WHERE state = 'ready' ORDER BY id LIMIT 1`);
  if (source) env.d1.db.prepare(`UPDATE collector_staging SET record = json_set(record, '$.source', ?) WHERE id = ?`).run(source, row.id);
  if (edit) edit(env, row.id);
  const [job] = await addJobs(db, { sourceId: 'foopee', nowMs: env.nowMs }, [{ step: 'model', target: String(row.id) }]);
  env.d1.db.exec(`UPDATE collector_jobs SET state = 'sent' WHERE id = ${job.id}`);
  const result = await runJob({ ...env, db }, job.id);
  const staging = env.d1.rows('SELECT state, reason, texts FROM collector_staging WHERE id = ?', row.id)[0];
  const jobRow = env.d1.rows('SELECT state, attempts, note FROM collector_jobs WHERE id = ?', job.id)[0];
  return { env, result, staging, jobRow, calls: ai.calls, steps: ai.calls.map((c) => c.step) };
}

const readBy = (env) => env.d1.rows('SELECT read_by FROM activity_vectors')[0]?.read_by;

test('texts that pass at the first answer cost no fix pass', { skip }, async () => {
  const { result, steps, env } = await modelJobFor(scriptedAi({ first: GOOD }));
  assert.equal(result.outcome, 'live');
  assert.deepEqual(steps, ['write', 'check', 'embed']);
  assert.equal(readBy(env), 'collector:checked');
});

test('a short first answer is fixed by one pass that names the short parts and takes back only those', { skip }, async () => {
  // rewrite: 8 + 4 + 8 + 9 + 5 = 34 words; profile: 9 + 9 + 4 + 9 = 31 words (passes).
  const first = { ...GOOD, rewrite_parts: rewriteParts([8, 4, 8, 9, 5]), profile_parts: profileParts([9, 9, 9, 9]) };
  const fix = { rewrite_parts: { effort: sentence(11), mood: sentence(10) } };
  const ai = scriptedAi({ first, fix });
  const { result, steps, calls, staging, env } = await modelJobFor(ai);
  assert.equal(result.outcome, 'live', JSON.stringify(result));
  assert.deepEqual(steps, ['write', 'fix', 'check', 'embed']);
  // The fix pass shows the model its own answer and the count of each short part, and names no part that is long enough.
  const ask = calls.find((c) => c.step === 'fix').user;
  assert.match(ask, /rewrite has 34 words, needs 40 to 80/);
  assert.match(ask, /effort has 4 words, mood has 5 words/);
  assert.doesNotMatch(ask, /do has \d+ words|profile has/);
  assert.match(ask, /Your last answer: /);
  // The other parts stay word for word; the two lengthened parts are in.
  const live = JSON.parse(staging.texts);
  assert.equal(staging.state, 'live');
  assert.equal(live.rewrite.split(/\s+/).length, 8 + 11 + 8 + 9 + 10);
  assert.ok(live.rewrite.startsWith(first.rewrite_parts.do));
  assert.equal(live.profile, Object.values(profileParts([9, 9, 9, 9])).map((p) => `${p}.`).join(' '));
  assert.equal(live.readBy, 'checked');
  assert.equal(readBy(env), 'collector:checked');
  assert.deepEqual(textProblems(live), []);
});

test('a text still a little short after the fix pass goes live at its floor and is marked', { skip }, async () => {
  // After the fix: rewrite 7 + 7 + 7 + 7 + 7 = 35 words (floor 30), profile 7 + 7 + 6 + 6 = 26 words (floor 24).
  const first = { ...GOOD, rewrite_parts: rewriteParts([6, 6, 6, 6, 6]), profile_parts: profileParts([6, 6, 6, 6]) };
  const fix = { rewrite_parts: rewriteParts([7, 7, 7, 7, 7]), profile_parts: profileParts([7, 7, 6, 6]) };
  const { result, steps, staging, env } = await modelJobFor(scriptedAi({ first, fix }));
  assert.equal(result.outcome, 'live', JSON.stringify(result));
  assert.deepEqual(steps, ['write', 'fix', 'check', 'check', 'embed']);
  assert.equal(staging.state, 'live');
  assert.equal(readBy(env), 'collector:checked-short');
  const live = JSON.parse(staging.texts);
  assert.equal(live.rewrite.split(/\s+/).length, 35);
  assert.equal(live.profile.split(/\s+/).length, 26);
});

test('a text far too short after the fix pass is held with a note and is not tried again', { skip }, async () => {
  // After the fix: rewrite 5 x 5 = 25 words (below 30), profile 4 x 5 = 20 words (below 24).
  const first = { ...GOOD, rewrite_parts: rewriteParts([4, 4, 4, 4, 4]), profile_parts: profileParts([4, 4, 4, 4]) };
  const fix = { rewrite_parts: rewriteParts([5, 5, 5, 5, 5]), profile_parts: profileParts([5, 5, 5, 5]) };
  const { result, steps, staging, jobRow, env } = await modelJobFor(scriptedAi({ first, fix }));
  assert.equal(result.outcome, 'held', JSON.stringify(result));
  assert.deepEqual(steps, ['write', 'fix', 'check', 'check'], 'no vector is made');
  assert.equal(staging.state, 'held');
  assert.match(staging.reason, /too short after the fix pass/);
  assert.match(staging.reason, /rewrite has 25 words, needs 40 to 80 \(the floor is 30\)/);
  assert.match(staging.reason, /profile has 20 words, needs 30 to 60 \(the floor is 24\)/);
  assert.equal(jobRow.state, 'done');
  assert.equal(jobRow.attempts, 0);
  assert.equal(env.d1.count('activities'), 0);
});

test('the floor never relaxes the banned words: a short text with one is tried again, not accepted', { skip }, async () => {
  const first = { ...GOOD, rewrite_parts: rewriteParts([7, 7, 7, 7, 7]), profile_parts: profileParts([7, 7, 7, 7]) };
  const fix = { rewrite_parts: { mood: 'The mood is calm and not loud at all today' } };
  const { result, steps, staging, jobRow } = await modelJobFor(scriptedAi({ first, fix }));
  assert.equal(result.outcome, 'retry', JSON.stringify(result));
  assert.deepEqual(steps, ['write', 'fix', 'check', 'check']);
  assert.notEqual(staging.state, 'live');
  assert.match(jobRow.note, /texts break the rules/);
  assert.match(jobRow.note, /negation/);
});

// ---- The second check ----

// A check model's answer with the given word counts. tail makes it break a rule.
const answer = (rewrite, profile, { w = 'checked', tail = '' } = {}) =>
  ({ description: DESCRIPTION, rewrite: `${words(rewrite - 1, w)} done${tail}`, profile: `${words(profile - 1, w)} done` });
const NEGATED = answer(50, 40, { tail: ' with no music' });
const liveRewrite = (staging) => JSON.parse(staging.texts).rewrite;

test('a check answer that breaks a rule is checked once more, with its problems named', { skip }, async () => {
  const second = answer(50, 40, { w: 'better' });
  const ai = scriptedAi({ first: GOOD, checked: [NEGATED, second] });
  const { result, steps, calls, staging, env } = await modelJobFor(ai, { source: 'eventbrite' });
  assert.equal(result.outcome, 'live', JSON.stringify(result));
  assert.deepEqual(steps, ['write', 'check', 'check', 'embed']);
  const ask = calls.filter((c) => c.step === 'check')[1].user;
  assert.ok(ask.includes(NEGATED.rewrite), 'it checks the checked texts, not the written ones');
  assert.match(ask, /These texts break rules; fix them too: rewrite has a negation \(no\)/);
  assert.equal(liveRewrite(staging), second.rewrite);
  assert.equal(readBy(env), 'collector:checked');
});

test('a checked text at its floor goes live before an unchecked text of full length', { skip }, async () => {
  for (const source of ['eventbrite', 'foopee']) {
    const { result, staging, env } = await modelJobFor(scriptedAi({ first: GOOD, checked: [answer(35, 40), answer(37, 40)] }), { source });
    assert.equal(result.outcome, 'live', JSON.stringify(result));
    assert.equal(liveRewrite(staging).split(/\s+/).length, 37, 'the second answer comes first');
    assert.equal(readBy(env), 'collector:checked-short');
  }
});

test('a second check that fails or gives nothing leaves the first answer in place', { skip }, async () => {
  const cases = [
    ['eventbrite', 'sorry'], ['eventbrite', new Error('down')], ['foopee', 'sorry'], ['foopee', new Error('down')],
    // A second answer that breaks a rule does not displace the first.
    ['eventbrite', NEGATED],
  ];
  for (const [source, second] of cases) {
    const { result, staging, jobRow, env } = await modelJobFor(scriptedAi({ first: GOOD, checked: [answer(35, 40), second] }), { source });
    assert.equal(result.outcome, 'live', JSON.stringify(result));
    assert.equal(liveRewrite(staging), answer(35, 40).rewrite);
    assert.equal(readBy(env), 'collector:checked-short');
    assert.equal(jobRow.attempts, 0);
  }
});

test('an open listing\'s texts never go live unchecked: the try fails and runs again', { skip }, async () => {
  const ai = scriptedAi({ first: GOOD, checked: [NEGATED, NEGATED] });
  const { result, staging, jobRow, env } = await modelJobFor(ai, { source: 'eventbrite' });
  assert.equal(result.outcome, 'retry', JSON.stringify(result));
  assert.equal(staging.state, 'ready');
  assert.equal(jobRow.attempts, 1);
  assert.match(jobRow.note, /texts break the rules: rewrite has a negation/);
  assert.equal(env.d1.count('activities'), 0);
});

test('a venue\'s or a curated listing\'s written texts still go live when no checked text passes', { skip }, async () => {
  const { result, staging, env } = await modelJobFor(scriptedAi({ first: GOOD, checked: [NEGATED, NEGATED] }));
  assert.equal(result.outcome, 'live', JSON.stringify(result));
  assert.equal(liveRewrite(staging), Object.values(GOOD.rewrite_parts).map((p) => `${p}.`).join(' '));
  assert.equal(readBy(env), 'collector:written');
});

test('when the second check finds the service down and nothing else may go live, the job waits and uses no try', { skip }, async () => {
  const { jobRow, staging, env } = await modelJobFor(scriptedAi({ first: GOOD, checked: [NEGATED, new Error('down')] }), { source: 'eventbrite' });
  assert.equal(jobRow.attempts, 0);
  assert.notEqual(jobRow.state, 'done');
  assert.equal(staging.state, 'ready');
  assert.equal(env.d1.count('activities'), 0);
});

test('an open listing\'s texts that are all far too short are held, not tried again', { skip }, async () => {
  const first = { ...GOOD, rewrite_parts: rewriteParts([4, 4, 4, 4, 4]), profile_parts: profileParts([4, 4, 4, 4]) };
  const { result, staging, jobRow } = await modelJobFor(scriptedAi({ first, checked: [answer(20, 20), answer(22, 20)] }), { source: 'eventbrite' });
  assert.equal(result.outcome, 'held', JSON.stringify(result));
  assert.match(staging.reason, /too short after the fix pass/);
  assert.equal(jobRow.attempts, 0);
});

test('the fix pass says which parts are short, or missing, and leaves long enough parts out', () => {
  const parts = { rewrite: { ...rewriteParts([8, 3, 8, 9, 5]), social: null }, profile: profileParts([9, 9, 9, 9]) };
  const texts = { description: DESCRIPTION, rewrite: 'x '.repeat(33).trim(), profile: Object.values(parts.profile).join(' ') };
  assert.deepEqual(fixNotes(texts, parts), [
    'rewrite has 33 words, needs 40 to 80. These parts are too short: effort has 3 words, social is missing, mood has 5 words. ' +
    'Lengthen only these parts to 10 to 12 words each with plain facts the source supports, and send back only these parts',
  ]);
  // A text with no parts (the model sent one string) gets the plain count.
  assert.deepEqual(fixNotes(texts, { rewrite: null, profile: null }), ['rewrite has 33 words, needs 40 to 80']);
});

// The Watford area covers St Albans too. Without the address the models put a St Albans venue in Watford.
test('every model call that writes or checks a text carries the address of the event', { skip }, async () => {
  const first = { ...GOOD, rewrite_parts: rewriteParts([8, 4, 8, 9, 5]) };
  const address = '12 Example Street, San Francisco';
  const edit = (env, id) => env.d1.db.prepare(`UPDATE collector_staging SET record = json_set(record, '$.place.address', ?) WHERE id = ?`).run(address, id);
  const { calls, staging } = await modelJobFor(scriptedAi({ first, fix: { rewrite_parts: rewriteParts([10, 10, 10, 10, 10]) } }), { edit });
  assert.equal(staging.state, 'live');
  const texts = calls.filter((c) => c.step !== 'embed');
  assert.deepEqual(texts.map((c) => c.step), ['write', 'fix', 'check']);
  for (const c of texts) assert.ok(c.user.includes(JSON.stringify(address)), `the ${c.step} call has the address`);
});

// A record with no address of its own goes live with its venue's address from the register, so the models see that one.
test('the models see the register address that goes live when the record has none', { skip }, async () => {
  const where = '1 Register Street, St Albans';
  const edit = (env, id) => {
    const { place } = JSON.parse(env.d1.rows('SELECT record FROM collector_staging WHERE id = ?', id)[0].record);
    env.d1.db.prepare(`UPDATE collector_staging SET record = json_set(record, '$.place.address', NULL, '$.place.lat', NULL, '$.place.lon', NULL) WHERE id = ?`).run(id);
    env.d1.db.prepare(`INSERT INTO activities (public_id, city, title, place_name, address, latitude, longitude, currency)
      VALUES ('sfreg1', 'san_francisco', 'Earlier show', ?, ?, 37.77, -122.42, 'USD')`).run(place.name, where);
  };
  const { calls, staging, env } = await modelJobFor(scriptedAi({ first: GOOD }), { edit });
  assert.equal(staging.state, 'live');
  assert.equal(env.d1.rows(`SELECT address FROM activities WHERE public_id != 'sfreg1'`)[0].address, where);
  const texts = calls.filter((c) => c.step !== 'embed');
  assert.deepEqual(texts.map((c) => c.step), ['write', 'check']);
  for (const c of texts) assert.ok(c.user.includes(JSON.stringify(where)), `the ${c.step} call has the register address`);
});

// ---- Does it say what it is ----

const GUESS = answer(50, 40);

test('a record whose checked description still leaves a stranger guessing is held, with the reason', { skip }, async () => {
  for (const clear of [false, 'false']) {
    const { result, steps, staging, env } = await modelJobFor(scriptedAi({ first: GOOD, checked: { ...GUESS, clear } }), { source: 'eventbrite' });
    assert.equal(result.outcome, 'held', JSON.stringify(result));
    assert.deepEqual(steps, ['write', 'check'], 'no second check and no vector');
    assert.deepEqual([staging.state, staging.reason], ['held', 'the source does not say what it is']);
    assert.equal(env.d1.count('activities'), 0);
  }
});

test('a clear description, and an answer that leaves clear out, go live', { skip }, async () => {
  for (const extra of [{ clear: true }, {}]) {
    const { result, env } = await modelJobFor(scriptedAi({ first: GOOD, checked: { ...GUESS, ...extra } }), { source: 'eventbrite' });
    assert.equal(result.outcome, 'live', JSON.stringify(result));
    assert.equal(readBy(env), 'collector:checked');
  }
});

test('the answer whose texts are used decides: a second check can make a description clear, or find it unclear', { skip }, async () => {
  const first = (clear) => ({ ...NEGATED, clear });
  const cleared = await modelJobFor(scriptedAi({ first: GOOD, checked: [first(false), { ...GUESS, clear: true }] }), { source: 'eventbrite' });
  assert.equal(cleared.result.outcome, 'live', JSON.stringify(cleared.result));
  assert.equal(cleared.calls.filter((c) => c.step === 'check')[1].user.includes('"clear"'), false, 'the verdict is not one of the texts to check');
  const unclear = await modelJobFor(scriptedAi({ first: GOOD, checked: [first(true), { ...GUESS, clear: false }] }), { source: 'eventbrite' });
  assert.equal(unclear.result.outcome, 'held', JSON.stringify(unclear.result));
});

test('a venue\'s written texts wait for the same verdict, and go live when no check answers', { skip }, async () => {
  const bad = { ...NEGATED, clear: false };
  const held = await modelJobFor(scriptedAi({ first: GOOD, checked: [bad, bad] }));
  assert.deepEqual([held.result.outcome, held.staging.reason], ['held', 'the source does not say what it is']);
  const live = await modelJobFor(scriptedAi({ first: GOOD, checked: 'sorry' }));
  assert.equal(live.result.outcome, 'live', JSON.stringify(live.result));
  assert.equal(readBy(live.env), 'collector:written');
});

test('a venue whose page describes an event but not its kind tells the models what it lists', { skip }, async () => {
  const edit = (env, id) => env.d1.db.prepare(`UPDATE collector_staging SET record = json_set(record, '$.description', 'Doors at 7pm.') WHERE id = ?`).run(id);
  const { calls, steps } = await modelJobFor(scriptedAi({ first: GOOD }), { source: 'thehorn', edit });
  assert.deepEqual(steps, ['write', 'check', 'embed']);
  for (const c of calls.slice(0, 2)) assert.match(c.user, /"listing":"A music night at The Horn/);
});
