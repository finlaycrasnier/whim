// Records whose source gives only a title. The register's own sentence says what the event is, so no model writes or
// checks a text for them, and they cost only the vector. Records that were waiting before their source had a sentence
// count too. Every record here is made up.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sqliteAvailable } from '../../worker/test/support/fake-d1.js';
import { SOURCES, SOURCE_BY_ID } from '../src/sources.js';
import { lineTexts, sourceLine } from '../src/source-line.js';
import { NEURONS_PER_EVENT, textProblems } from '../src/model.js';
import { extract, fingerprint } from '../src/extract.js';
import { PARSERS } from '../src/parse/index.js';
import { applyUpdates } from '../src/golive.js';
import { night } from '../src/timer.js';
import { addJobs } from '../src/jobs.js';
import { runJob } from '../src/consumer.js';
import { Db } from '../src/db.js';
import { CAPS } from '../src/usage.js';
import { fakeAi, makeEnv, timerDeps } from './support.js';

const skip = !sqliteAvailable;
const NOW = '2026-12-23T00:30:00Z';
const VERSION = 'qwen3-embedding-0.6b-d512/texts-v1';
const PLACE = { name: 'Example Square', address: '1 Example St, San Francisco, CA', lat: 37.79, lon: -122.4 };
const WALK = 'A free guided walking tour in San Francisco, led by local volunteers from San Francisco City Guides.';
const FREE = { cents: 0, text: 'Free, donations welcome' };

function setup(ai = fakeAi()) {
  const env = makeEnv({ now: NOW, ai });
  env.d1.db.prepare('UPDATE settings SET active_embedding_version = ?').run(VERSION);
  if (env.d1.count('settings') === 0) env.d1.db.prepare('INSERT INTO settings (id, active_embedding_version) VALUES (1, ?)').run(VERSION);
  return env;
}

// A record as the collector staged it before sources had sentences: the title alone.
function waiting(env, source, key, facts = {}) {
  const title = facts.title ?? 'Invented Alley Stories';
  const record = {
    source, sourceCity: SOURCE_BY_ID.get(source).city, key, link: `https://example.com/${key}`, title, description: null, photo: null, place: PLACE,
    sessions: [{ start: '2026-12-27T21:00:00Z', day: null, end: null, status: 'live' }], price: null, minAge: null, genre: null, category: null, organiser: null,
    act: null, approval: false, kind: SOURCE_BY_ID.get(source).kind ?? null, sourceText: title,
    evidence: { checked: '2026-12-20', facts: {}, empty: { price: 'not_published', min_age: 'not_published' } }, fetchedOn: '2026-12-20', ...facts,
  };
  env.d1.db.prepare(`INSERT INTO collector_items (source_id, item_key, fingerprint, first_seen_at, last_seen_at) VALUES (?, ?, 'f', ?, ?)`).run(source, key, NOW, NOW);
  return env.d1.db.prepare(`INSERT INTO collector_staging (source_id, item_key, record, state, created_at, updated_at) VALUES (?, ?, ?, 'ready', ?, ?) RETURNING id`)
    .get(source, key, JSON.stringify(record), NOW, NOW).id;
}

async function model(env, id) {
  const db = new Db(env.d1);
  const [job] = await addJobs(db, { nowMs: env.nowMs }, [{ step: 'model', target: String(id), sourceId: env.d1.rows('SELECT source_id FROM collector_staging WHERE id = ?', id)[0].source_id }]);
  env.d1.db.exec(`UPDATE collector_jobs SET state = 'sent' WHERE id = ${job.id}`);
  return runJob({ ...env, db }, job.id);
}

const live = (env) => env.d1.rows('SELECT a.*, v.activity_text, v.read_by FROM activities a JOIN activity_vectors v ON v.activity_id = a.id')[0];
const asked = (env) => env.ai.calls.map((m) => (m.includes('embedding') ? 'embed' : m.includes('gemma') ? 'check' : 'write'));

test('every source sentence keeps the text rules, with a hand-written rewrite and profile at full length', () => {
  const kinds = { castro: ['film', 'live music', 'comedy'] };
  const lines = SOURCES.filter((s) => s.about).flatMap((s) => (kinds[s.id] ?? [null]).map((category) => [s.id, lineTexts({ source: s.id, title: 'X', description: null, category })]));
  assert.equal(lines.length, 13);
  for (const [id, texts] of lines) assert.deepEqual(textProblems(texts), [], id);
});

test('a waiting City Guides walk with only a title goes live with the source sentence, free, and with no model writing', { skip }, async () => {
  // As staged before the sentence, with the sentence of before, and with a description that only repeats the title.
  for (const description of [null, 'A guided walking tour led by San Francisco City Guides volunteers.', 'Invented Alley Stories']) {
    const env = setup();
    const out = await model(env, waiting(env, 'cityguides', 'w1', { description }));
    assert.equal(out.outcome, 'live', JSON.stringify(out));
    assert.deepEqual(asked(env), ['embed']);
    assert.ok(out.neurons < 1, String(out.neurons));
    const a = live(env);
    assert.equal(a.description, WALK);
    assert.equal(a.kind, 'outdoors');
    assert.equal(a.read_by, 'collector:source-line');
    assert.match(a.activity_text, /^Invented Alley Stories\. You walk /);
    assert.deepEqual([a.price_amount, a.price_text], [FREE.cents, FREE.text]);
    // The evidence says where the price comes from, and quotes nothing.
    const { facts, empty } = JSON.parse(a.evidence);
    assert.equal(facts.price.from, 'source register');
    assert.equal('quote' in facts.price, false);
    assert.deepEqual(empty, { min_age: 'not_published' });
  }
});

test('a walk whose page describes it is still written and checked', { skip }, async () => {
  const env = setup();
  await model(env, waiting(env, 'cityguides', 'w1', { description: 'A walk past invented murals.', sourceText: 'Invented Alley Stories. A walk past invented murals.' }));
  assert.deepEqual(asked(env), ['write', 'check', 'embed']);
  assert.equal(live(env).read_by, 'collector:checked');
});

test('the Castro: the category gives the sentence and the kind, and a category that names no kind goes to the models', { skip }, async () => {
  for (const [category, kind, opening] of [['film', 'film', 'A film screening at'], ['live music', 'live_shows', 'A concert at'], ['comedy', 'live_shows', 'A comedy show at'], ['comedy, film', 'film', 'A film screening at']]) {
    const env = setup();
    await model(env, waiting(env, 'castro', 'c1', { category }));
    assert.deepEqual(asked(env), ['embed'], category);
    assert.equal(live(env).kind, kind);
    assert.equal(live(env).description, `${opening} the Castro Theatre, a historic theatre in San Francisco's Castro district.`);
  }
  const env = setup();
  await model(env, waiting(env, 'castro', 'c1', { category: 'community' }));
  assert.deepEqual(asked(env), ['write', 'check', 'embed']);
});

test('a title from a source with no sentence keeps the models, which are told a title supports only what it says', { skip }, async () => {
  const prompts = [];
  const ai = fakeAi();
  const env = setup({ ...ai, run: (m, input) => { if (input.messages) prompts.push(input.messages); return ai.run(m, input); } });
  await model(env, waiting(env, 'presidio', 'p1', { kind: 'outdoors' }));
  assert.deepEqual(ai.calls.length, 3);
  assert.match(prompts[0][0].content, /a source with only a title supports only what the title says/);
  assert.doesNotMatch(prompts[0][1].content, /listing/);
});

test('the slice and the job reserve only the vector for a record with a source sentence', { skip }, async () => {
  const env = setup();
  const full = [waiting(env, 'eventbrite', 'e1', { title: 'One', sourceText: 'One. A talk.', description: 'A talk.' }), waiting(env, 'eventbrite', 'e2', { title: 'Two', description: 'A talk.' })];
  const lines = ['a', 'b', 'c'].map((k) => waiting(env, 'cityguides', k, { title: `Walk ${k}` }));
  // Room for one full record and four neurons more.
  env.d1.db.prepare(`INSERT INTO collector_usage (day, counter, used) VALUES ('2026-12-23', 'neurons', ?)`).run(CAPS.neurons - NEURONS_PER_EVENT - 4);
  const out = await night(await timerDeps(env));
  assert.equal(out.models, 4);
  assert.deepEqual(env.d1.rows(`SELECT CAST(target AS INTEGER) AS id FROM collector_jobs WHERE step = 'model' ORDER BY id`).map((r) => r.id), [full[0], ...lines]);
  // With 4 neurons left the job of a title-only walk still runs, and a full record waits.
  env.d1.db.exec(`DELETE FROM collector_jobs; UPDATE collector_usage SET used = ${CAPS.neurons - 4} WHERE counter = 'neurons'`);
  assert.equal((await model(env, lines[0])).outcome, 'live');
  assert.equal((await model(env, full[0])).outcome, 'cap');
});

// ---- Reading again ----

const feed = (source, event) => PARSERS.tribe(JSON.stringify({ events: [{
  id: 1, status: 'publish', url: 'https://example.org/event/1', title: 'Invented Alley Stories', description: '', all_day: false,
  start_date: '2027-01-10 10:00:00', utc_start_date: '2027-01-10 18:00:00', end_date: '2027-01-10 12:00:00', utc_end_date: '2027-01-10 20:00:00',
  venue: { venue: 'Example Square', address: '1 Example St', city: 'San Francisco', geo_lat: '37.79', geo_lng: '-122.40' }, ...event }] }),
{ url: 'https://example.org/feed', nowMs: Date.parse(NOW), source: SOURCE_BY_ID.get(source) }).items[0];
const read = (source, event) => extract(feed(source, event), { source: SOURCE_BY_ID.get(source), pageUrl: 'https://example.org/feed', body: '', nowMs: Date.parse(NOW) }).record;

test('City Guides: a tour with no price is free, and a price in the feed counts first', () => {
  assert.deepEqual(read('cityguides', { cost: '' }).price, FREE);
  assert.deepEqual(read('cityguides', { cost: '$10', cost_details: { values: ['10'] } }).price, { cents: 1000, text: '$10' });
  assert.equal(read('presidio', { cost: '' }).price, null);
});

test('a source that gets a sentence does not make its stored items count as changed', () => {
  for (const id of ['thehorn', 'roxie', 'gamh', 'cityguides']) {
    const bare = { ...read('presidio', {}), source: id };
    const withLine = { ...bare, description: sourceLine(SOURCE_BY_ID.get(id), bare) };
    assert.ok(withLine.description, id);
    assert.equal(fingerprint(withLine), fingerprint(bare), id);
    assert.notEqual(fingerprint({ ...bare, description: 'The page now says more.' }), fingerprint(bare), id);
  }
});

test('a live walk read again takes the free price and keeps its stored description', { skip }, async () => {
  const env = setup();
  env.d1.db.exec(`INSERT INTO activities (id, public_id, city, title, description, place_name, address, latitude, longitude, link, currency, status)
    VALUES (7, 'sfc7', 'san_francisco', 'Invented Alley Stories', 'You explore a mining town.', 'Example Square', '1 Example St', 37.79, -122.4, 'https://example.com/w1', 'USD', 'live')`);
  const id = waiting(env, 'cityguides', 'w1', { description: WALK, price: FREE });
  env.d1.db.exec(`UPDATE collector_items SET activity_id = 7, owner = 1; UPDATE collector_staging SET activity_id = 7 WHERE id = ${id}`);
  assert.equal(await applyUpdates(await timerDeps(env)), 1);
  const [a] = env.d1.rows('SELECT description, price_amount, price_text FROM activities WHERE id = 7');
  assert.deepEqual([a.description, a.price_amount, a.price_text], ['You explore a mining town.', 0, FREE.text]);
});
