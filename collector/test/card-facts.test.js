// What a collected card says (when, cost, time, age, place) and when it is drawn again.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sqliteAvailable } from '../../worker/test/support/fake-d1.js';
import { collectedFacts } from '../../worker/scripts/cards/card-facts.mjs';
import { cardHtml, screenshotJob } from '../src/cards.js';
import { cleanup } from '../src/cleanup.js';
import { applyUpdates, modelJob } from '../src/golive.js';
import { addJobs } from '../src/jobs.js';
import { SHOWN, clearEnded } from '../src/redraw.js';
import { mergeRepeats } from '../src/repeats.js';
import { night } from '../src/timer.js';
import { drain, makeEnv, timerDeps } from './support.js';

const skip = !sqliteAvailable;
const NOW = '2026-12-20T00:30:00Z';
const OWN = 'https://img.example.org/p.jpg';
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4]);

// ---- The facts ----

const base = { public_id: 'x1', city: 'london', fixed_start: 1, currency: 'GBP', price_amount: null, price_text: null, min_age: null, id_required: null, duration_min_minutes: null, duration_max_minutes: null };
const session = (starts_at, ends_at = null, more = {}) => ({ starts_at, start_on: null, ends_at, status: 'live', is_past: 0, ...more });
const day = (start_on, more = {}) => ({ starts_at: null, start_on, ends_at: null, status: 'live', is_past: 0, ...more });
const facts = (activity, ...sessions) => collectedFacts({ ...base, ...activity }, sessions);

test('one date shows its day and start in the city\'s own time and order', () => {
  assert.equal(facts({}, session('2026-12-26T12:00:00Z')).when, 'Sat 26 Dec · 12pm');
  assert.equal(facts({}, session('2027-07-03T18:30:00Z')).when, 'Sat 3 Jul · 7:30pm', 'summer time');
  assert.equal(facts({ city: 'san_francisco', currency: 'USD' }, session('2026-12-27T04:00:00Z')).when, 'Sat Dec 26 · 8pm', 'the evening before in UTC terms');
  assert.equal(facts({}, day('2026-12-26')).when, 'Sat 26 Dec');
});

test('several dates say so, one start for two groups is one date, and no date is left out', () => {
  assert.equal(facts({}, session('2026-12-26T12:00:00Z'), session('2027-01-02T12:00:00Z')).when, 'Several dates');
  assert.equal(facts({}, session('2026-12-26T12:00:00Z'), day('2027-01-02')).when, 'Several dates');
  assert.equal(facts({}, session('2026-12-26T12:00:00Z'), session('2026-12-26T12:00:00Z')).when, 'Sat 26 Dec · 12pm');
  assert.equal(facts({}).when, '');
});

test('past, cancelled, sold-out and postponed dates do not count', () => {
  const keep = session('2026-12-26T12:00:00Z', null, { status: 'rescheduled' });
  const gone = ['cancelled', 'sold_out', 'postponed'].map((status, i) => session(`2027-01-0${i + 2}T12:00:00Z`, null, { status }));
  assert.equal(facts({}, session('2026-12-19T12:00:00Z', null, { is_past: 1 }), keep, ...gone).when, 'Sat 26 Dec · 12pm');
  assert.equal(facts({}, ...gone).when, '');
});

test('the cost is the price, Free only for a known zero, and left out when unknown', () => {
  assert.equal(facts({ price_amount: 0 }).cost, 'Free');
  assert.equal(facts({ price_amount: 1250, price_text: '£12.50 to £20' }).cost, 'From £13');
  assert.equal(facts({ price_amount: 950 }).cost, '£9.50');
  assert.equal(facts({}).cost, '');
});

test('the time comes from the duration, else from ends that agree, and is never guessed', () => {
  const s = (d, from, to) => session(`2026-12-${d}T${from}:00Z`, to && `2026-12-${d}T${to}:00Z`);
  assert.equal(facts({ duration_min_minutes: 90 }, s(26, '12:00', '13:00')).time, '90 min');
  assert.equal(facts({}, s(26, '12:00', '13:00')).time, '1 hour');
  assert.equal(facts({}, s(26, '12:00', '14:20')).time, '2.5 hours');
  assert.equal(facts({}, s(26, '12:00', '13:00'), s(27, '18:00', '19:00')).time, '1 hour');
  assert.equal(facts({}, s(26, '12:00', '13:00'), s(27, '18:00', '20:00')).time, '', 'different lengths');
  assert.equal(facts({}, s(26, '12:00', '13:00'), s(27, '18:00')).time, '', 'one end unknown');
  assert.equal(facts({}, s(26, '12:00')).time, '');
  assert.equal(facts({}, s(26, '12:00', '12:00')).time, '', 'an end equal to the start says nothing');
  assert.equal(facts({}, day('2026-12-26')).time, '');
  assert.equal(facts({}, s(26, '08:00', '20:00')).time, '12 hours');
  assert.equal(facts({}, s(26, '08:00', '20:01')).time, '', 'over 12 hours');
});

test('an event with no fixed start shows its window and no time; a stay of days shows no window', () => {
  const window = facts({ fixed_start: 0 }, session('2026-12-26T11:00:00Z', '2026-12-26T14:00:00Z'));
  assert.deepEqual([window.when, window.time], ['Sat 26 Dec · 11am–2pm', '']);
  const stay = facts({ fixed_start: 0 }, session('2026-12-26T10:00:00Z', '2027-01-09T17:00:00Z'));
  assert.deepEqual([stay.when, stay.time], ['Sat 26 Dec · 10am', '']);
});

test('the age limit is a badge, with ID when it is asked for', () => {
  assert.equal(facts({ min_age: 21 }).age, '21+');
  assert.equal(facts({ min_age: 18, id_required: 1 }).age, '18+ · ID');
  assert.equal(facts({}).age, '');
});

// ---- The page ----

const page = (more) => cardHtml({ title: 'T', line: 'L', place: '', when: '', cost: '', time: '', age: '', ...more }, { type: 'image/jpeg', base64: 'AA==' }, { w500: '', w800: '' });
const labels = (html) => [...html.matchAll(/<\/svg>([A-Z]+)<\/div><div class="value">([^<]*)</g)].map((m) => [m[1], m[2]]);

test('the card shows where, when, cost and time in order, and closes up over a missing one', () => {
  assert.deepEqual(labels(page({ place: 'Bar', when: 'Sat 26 Dec', cost: 'Free', time: '1 hour' })), [['WHERE', 'Bar'], ['WHEN', 'Sat 26 Dec'], ['COST', 'Free'], ['TIME', '1 hour']]);
  assert.deepEqual(labels(page({ place: 'Bar', cost: 'Free' })), [['WHERE', 'Bar'], ['COST', 'Free']]);
  assert.ok(!page({}).includes('class="facts"'));
  assert.ok(page({ age: '21+' }).includes('<div class="age">21+</div>') && !page({}).includes('class="age"'));
});

test('every fact is escaped', () => {
  const bad = '"><script>x()</script>';
  const html = page({ title: bad, line: bad, place: bad, when: bad, cost: bad, time: bad, age: bad });
  assert.equal(html.includes('<script>x()'), false);
  assert.equal(html.split('&quot;&gt;&lt;script&gt;x()&lt;/script&gt;').length - 1, 7);
});

// ---- Drawing and drawing again ----

// Activity 5 of a venue's own site, with a drawn card. sessions: [start, end, status].
function setup({ sessions = [['2026-12-26T04:00:00Z', '2026-12-26T06:00:00Z']], price = 1500, drawn = '2026-12-19T00:00:00Z', owner = 'alamo' } = {}) {
  const env = makeEnv({ now: NOW, pages: { [OWN]: { body: JPEG } } });
  env.html = [];
  env.launch = async () => ({
    async newPage() {
      return { async setViewport() {}, async setContent(html) { env.html.push(html); await env.whileDrawing?.(); }, async evaluate() {}, async screenshot() { return JPEG; } };
    },
    async close() {},
  });
  env.clock = () => env.nowMs;
  env.sleep = async (ms) => { env.nowMs += ms; };
  const { db } = env.d1;
  db.prepare(`INSERT INTO activities (id, public_id, city, title, description, place_name, address, latitude, longitude, currency, status, fixed_start, price_amount, price_text, photo)
    VALUES (5, 'sfc5', 'san_francisco', 'Loud Band', 'A loud band.', 'Example Hall', '1 Old Rd, San Francisco', 37.79, -122.41, 'USD', 'live', 1, ?, '$15', ?)`).run(price, OWN);
  for (const [start, end = null, status = 'live'] of sessions) db.prepare(`INSERT INTO sessions (activity_id, starts_at, ends_at, status) VALUES (5, ?, ?, ?)`).run(start, end, status);
  db.prepare(`INSERT INTO collector_cards (activity_id, scene, photo, kv_key, updated_at) VALUES (5, 'gig', ?, 'card/sfc5-00000001', ?)`).run(OWN, drawn);
  db.prepare(`INSERT INTO collector_items (source_id, item_key, fingerprint, first_seen_at, last_seen_at, activity_id, owner) VALUES (?, 'k5', 'f', ?, ?, 5, 1)`).run(owner, NOW, NOW);
  env.cards.map.set('card/sfc5-00000001', 'old');
  return env;
}
const record = (sessions, more = {}) => ({
  source: 'alamo', sourceCity: 'san_francisco', key: 'k5', link: 'https://example.com/5', title: 'Loud Band', description: 'A loud band.', photo: null,
  place: { name: 'Example Hall', address: '1 Old Rd, San Francisco', lat: 37.79, lon: -122.41 }, price: { cents: 1500, text: '$15' }, minAge: null, genre: null, category: null,
  organiser: null, act: null, approval: false, kind: 'live_shows', sourceText: 'Loud Band.', evidence: {}, fetchedOn: '2026-12-20',
  sessions: sessions.map(([start, end = null, status = 'live']) => ({ start, day: null, end, status })), ...more,
});
async function update(env, rec) {
  env.d1.db.prepare(`INSERT INTO collector_staging (source_id, item_key, record, state, created_at, updated_at, activity_id) VALUES ('alamo', 'k5', ?, 'ready', ?, ?, 5)
    ON CONFLICT (source_id, item_key) DO UPDATE SET record = excluded.record, state = 'ready'`).run(JSON.stringify(rec), NOW, NOW);
  assert.equal(await applyUpdates(await timerDeps(env)), 1);
}
const keyOf = (env) => env.d1.rows('SELECT kv_key FROM collector_cards WHERE activity_id = 5')[0].kv_key;
const FIRST = ['2026-12-26T04:00:00Z', '2026-12-26T06:00:00Z'];
const LATER = ['2026-12-28T04:00:00Z', '2026-12-28T06:00:00Z'];

for (const [name, sessions, more, redrawn] of [
  ['the same facts', [FIRST], {}, false],
  ['a new price', [FIRST], { price: { cents: 2000, text: '$20' } }, true],
  ['a price that rounds to the same amount', [FIRST], { price: { cents: 1520, text: '$15.20' } }, false],
  ['a price text that says the same', [FIRST], { price: { cents: 1500, text: '$15 on the door' } }, false],
  ['a price that became a starting price', [FIRST], { price: { cents: 1500, text: 'from $15' } }, true],
  ['a moved date', [LATER], {}, true],
  ['a second date', [FIRST, LATER], {}, true],
  ['a cancelled second date', [FIRST, [...LATER, 'cancelled']], {}, false],
  ['a new link', [FIRST], { link: 'https://example.com/other' }, false],
  ['a new title', [FIRST], { title: 'Louder Band' }, true],
]) {
  test(`${name} ${redrawn ? 'clears' : 'keeps'} the drawn card`, { skip }, async () => {
    const env = setup();
    await update(env, record(sessions, more));
    assert.equal(keyOf(env), redrawn ? null : 'card/sfc5-00000001');
    assert.equal(env.cards.map.size, redrawn ? 0 : 1, 'the old picture leaves KV with it');
    assert.equal(env.cards.deletes, redrawn ? 1 : 0);
  });
}

test('one more date on a card that already says several keeps it', { skip }, async () => {
  const env = setup({ sessions: [FIRST, LATER] });
  await update(env, record([FIRST, LATER, ['2026-12-30T04:00:00Z', '2026-12-30T06:00:00Z']]));
  assert.equal(keyOf(env), 'card/sfc5-00000001');
});

test('a record merged from another site clears the card when it fills the price, and not when it adds nothing', { skip }, async () => {
  for (const [price, want] of [[null, null], [1500, 'card/sfc5-00000001']]) {
    const env = setup({ price });
    env.d1.db.exec(`INSERT INTO collector_staging (id, source_id, item_key, record, state, created_at, updated_at) VALUES (9, 'eventbrite', 'e1', '${JSON.stringify(record([FIRST], { source: 'eventbrite', key: 'e1' }))}', 'ready', '${NOW}', '${NOW}')`);
    const deps = await timerDeps(env);
    const [job] = await addJobs(deps.db, { nowMs: env.nowMs }, [{ step: 'model', target: '9', sourceId: 'eventbrite' }]);
    assert.equal((await modelJob(deps, job)).outcome, 'merged');
    assert.equal(keyOf(env), want);
    assert.equal(env.cards.map.size, want ? 1 : 0);
  }
});

test('a merged copy that brings a second date clears the kept card', { skip }, async () => {
  const env = setup({ owner: 'cityguides' });
  env.d1.db.exec(`INSERT INTO activities (id, public_id, city, title, place_name, currency, status) VALUES (6, 'sfc6', 'san_francisco', 'Loud Band', 'Example Hall', 'USD', 'live');
    INSERT INTO sessions (activity_id, starts_at) VALUES (6, '${LATER[0]}');
    INSERT INTO collector_items (source_id, item_key, fingerprint, first_seen_at, last_seen_at, activity_id, owner) VALUES ('cityguides', 'k6', 'f', '${NOW}', '${NOW}', 6, 1);
    INSERT INTO collector_cards (activity_id, scene, updated_at) VALUES (6, 'gig', '${NOW}')`);
  assert.equal(await mergeRepeats(await timerDeps(env), 1000), 1);
  assert.equal(keyOf(env), null);
  assert.equal(env.cards.map.size, 0);
});

test('a date that passes clears a card that showed it, at night and in the clean-up, and only once', { skip }, async () => {
  const passed = ['2026-12-19T20:00:00Z', '2026-12-19T22:00:00Z'];
  for (const run of [clearEnded, cleanup, night]) {
    const env = setup({ sessions: [passed, FIRST] });
    await run(await timerDeps(env));
    assert.equal(keyOf(env), null, run.name);
    const several = setup({ sessions: [passed, FIRST, LATER] });
    await run(await timerDeps(several));
    assert.equal(keyOf(several), 'card/sfc5-00000001', `${run.name}: still several dates`);
    const after = setup({ sessions: [passed, FIRST], drawn: '2026-12-19T23:00:00Z' });
    await run(await timerDeps(after));
    assert.equal(keyOf(after), 'card/sfc5-00000001', `${run.name}: drawn after that date`);
  }
});

test('a cleared card is drawn the same night with the new facts, then stays', { skip }, async () => {
  // The first date ended last evening; the clean-up has not marked it past yet.
  const env = setup({ sessions: [['2026-12-19T20:00:00Z', '2026-12-19T22:00:00Z'], FIRST] });
  const run = async () => {
    const deps = await timerDeps(env);
    const out = await night(deps);
    await deps.usage.flush(deps.db);
    await drain(env);
    return out;
  };
  assert.equal((await run()).cards, 1);
  assert.deepEqual(labels(env.html[0]), [['WHERE', 'Example Hall'], ['WHEN', 'Fri Dec 25 · 8pm'], ['COST', '$15'], ['TIME', '2 hours']]);
  assert.match(keyOf(env), /^card\/sfc5-[0-9a-f]{8}$/);
  const drawn = keyOf(env);
  env.nowMs = Date.parse('2026-12-21T00:30:00Z');
  await update(env, record([FIRST]));
  assert.equal((await run()).cards, 0);
  await cleanup(await timerDeps(env));
  assert.equal(keyOf(env), drawn);
});

test('a price that changes while the card is drawn leaves no card of the old price', { skip }, async () => {
  const env = setup();
  env.d1.db.exec('UPDATE collector_cards SET kv_key = NULL');
  env.cards.map.clear();
  const deps = await timerDeps(env);
  const [job] = await addJobs(deps.db, { sourceId: 'cards', nowMs: env.nowMs }, [{ step: 'screenshot', target: '5' }]);
  env.whileDrawing = () => update(env, record([FIRST], { price: { cents: 3000, text: '$30' } }));
  assert.equal((await screenshotJob(deps, job)).outcome, 'waiting');
  assert.ok(env.html[0].includes('$15'));
  assert.deepEqual([keyOf(env), env.cards.map.size], [null, 0]);
  env.whileDrawing = null;
  env.nowMs = Date.parse('2026-12-21T00:30:00Z');
  await night(await timerDeps(env));
  await drain(env);
  assert.ok(env.html[1].includes('$30'));
  assert.match(keyOf(env), /^card\//);
});

test('a place with no name shows the first part of its address', { skip }, async () => {
  const env = setup();
  env.d1.db.exec(`UPDATE activities SET place_name = NULL; UPDATE collector_cards SET kv_key = NULL`);
  const deps = await timerDeps(env);
  const [job] = await addJobs(deps.db, { sourceId: 'cards', nowMs: env.nowMs }, [{ step: 'screenshot', target: '5' }]);
  assert.equal((await screenshotJob(deps, job)).outcome, 'done');
  assert.deepEqual(labels(env.html[0])[0], ['WHERE', '1 Old Rd']);
});

test('the SQL that decides a redraw changes exactly when the words on the card change', { skip }, async () => {
  const env = makeEnv({ now: NOW });
  const { db } = env.d1;
  const prices = [[null, null], [0, 'Free'], [0, 'from free'], [950, '£9.50'], [951, '£9.51'], [1200, '£12'], [1240, '£12.40'], [1250, '£12.50'], [1200, 'From £12'], [1200, '£12 to £20'], [1200, '£12+'],
    [1200, '£12 – £20'], [1200, '12 - 20'], [1200, '$12 - $20'], [1200, '£12-£20'], [1200, 'up to £12'], [1200, 'stop at £12'], [1200, 'platform\u00a0£12'], [1200, 'free\u00a0to\u00a0£12']];
  const S = '2026-12-26T12:00:00Z';
  const ends = (...minutes) => minutes.map((m, i) => ({ s: new Date(Date.parse(S) + i * 86400000).toISOString().slice(0, 19) + 'Z', m }));
  const times = [[], [{ d: '2026-12-26' }], ends(null), ends(0), ends(45), ends(60), ends(119), ends(120), ends(134), ends(135), ends(149), ends(150), ends(720), ends(721), ends(1500), ends(60, 60), ends(60, 90), ends(60, null)];
  const cases = [];
  for (const [amount, words] of prices) cases.push({ amount, words, sessions: ends(60) });
  for (const sessions of times) for (const fixed of [1, 0, null]) for (const duration of [[null, null], [90, null], [60, 120]]) cases.push({ amount: null, words: null, sessions, fixed, duration });
  for (const [min_age, id] of [[0, null], [18, null], [18, 1], [21, 0]]) cases.push({ amount: null, words: null, sessions: ends(60), min_age, id });
  const seen = [];
  cases.forEach((c, i) => {
    const id = i + 1;
    db.prepare(`INSERT INTO activities (id, public_id, city, title, place_name, currency, price_amount, price_text, fixed_start, duration_min_minutes, duration_max_minutes, min_age, id_required)
      VALUES (?, ?, 'london', 'T', 'P', 'GBP', ?, ?, ?, ?, ?, ?, ?)`).run(id, `l${id}`, c.amount, c.words, c.fixed === undefined ? 1 : c.fixed, c.duration?.[0] ?? null, c.duration?.[1] ?? null, c.min_age ?? null, c.id ?? null);
    for (const x of c.sessions) db.prepare('INSERT INTO sessions (activity_id, starts_at, start_on, ends_at) VALUES (?, ?, ?, ?)')
      .run(id, x.s ?? null, x.d ?? null, x.s && x.m !== null ? new Date(Date.parse(x.s) + x.m * 60000).toISOString().slice(0, 19) + 'Z' : null);
    const a = env.d1.rows('SELECT * FROM activities WHERE id = ?', id)[0];
    const words = JSON.stringify(collectedFacts(a, env.d1.rows('SELECT * FROM sessions WHERE activity_id = ?', id)));
    const sql = env.d1.rows(`SELECT ${SHOWN('?1', '?2')} AS shown`, id, NOW)[0].shown;
    if (c.sessions.length === 0) assert.equal(sql, null);
    else seen.push({ c, words, sql });
  });
  for (const x of seen) for (const y of seen) {
    if (x.words !== y.words) assert.notEqual(x.sql, y.sql, `stale: ${JSON.stringify([x, y])}`);
    // The end of an open window of a day or more is in the SQL and not on the card, and 1–2 hours can be written twice.
    else if (![x, y].some((z) => z.c.fixed === 0)) assert.equal(x.sql, y.sql, `needless: ${JSON.stringify([x, y])}`);
  }
});
