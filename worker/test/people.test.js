// People who are not the builder in San Francisco: a Watford person, a person with access needs, a driver, and a
// person who keeps getting picks. Every test drives the tool handlers against an in-memory D1 that runs the real
// migrations, as the whim host does.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { mcpDeps } from '../src/index.js';
import { handleMcp } from '../src/mcp.js';
import { CITIES } from '../src/cities.js';
import { distanceKm as travelKm, travelMinutes } from '../src/matching/travel.js';
import { BASE_PNGS } from './support/card-pngs.js';
import { FakeD1, sqliteAvailable } from './support/fake-d1.js';
import { addActivity, addHours, addSession, asDriver, asSfPerson, asWatfordPerson, withAccessNeeds } from './support/activities.js';
import { withoutMs } from './support/log.js';

const skip = sqliteAvailable ? false : 'node:sqlite is not available in this Node version';

const ORIGIN = 'https://whim.finlaycrasnier.com';
const PERSON = `u_${'c'.repeat(32)}`;
// Noon in London on Thursday 10 December 2026.
const NOW = new Date('2026-12-10T12:00:00Z');
const WATFORD = CITIES.watford.centre;
const SF = CITIES.san_francisco.centre;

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

const newEnv = () => ({ LOG: new FakeKV(), DB: new FakeD1() });

async function call(env, name, args, { now = NOW, person = PERSON } = {}) {
  const request = new Request(`${ORIGIN}/mcp`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
  });
  const deps = { ...mcpDeps(env, request, { route: '/mcp', origin: ORIGIN, base: '', logData: { userId: person } }), now: () => now, cardPngs: BASE_PNGS };
  return (await (await handleMcp(request, deps)).json()).result;
}

const recommend = (env, args = {}, opts) => call(env, 'get_activity_recommendation', args, opts);
const recommendations = (env) => env.DB.rows('SELECT r.*, a.public_id FROM recommendations r JOIN activities a ON a.id = r.activity_id ORDER BY r.id');
const line = (result, label) => result.content[0].text.split('\n').find((l) => l.startsWith(`${label}: `))?.slice(label.length + 2);
const watfordActivity = (d1, fields = {}) => addActivity(d1, { city: 'watford', currency: 'GBP', latitude: WATFORD.latitude, longitude: WATFORD.longitude, ...fields });

describe('how the person travels', { skip }, () => {
  // About 10 km east of Union Square, across the bay.
  const FAR = { latitude: 37.788, longitude: -122.4075 + 10 / 87.9 };

  test('a driver with no transport in the request travels by car, and a transport in the request wins', async () => {
    const env = newEnv();
    addActivity(env.DB, { public_id: 'far', title: 'Far Gallery', latitude: FAR.latitude, longitude: FAR.longitude });
    asSfPerson(env.DB, PERSON);
    asDriver(env.DB, PERSON);
    await recommend(env, { reason: 'ask', time_zone: 'America/Los_Angeles' });
    assert.equal(recommendations(env)[0].travel_minutes, travelMinutes(SF, FAR, 'car', 'san_francisco'));
    const env2 = newEnv();
    addActivity(env2.DB, { public_id: 'far', title: 'Far Gallery', latitude: FAR.latitude, longitude: FAR.longitude });
    asSfPerson(env2.DB, PERSON);
    asDriver(env2.DB, PERSON);
    await recommend(env2, { reason: 'ask', time_zone: 'America/Los_Angeles', transport: 'bike' });
    assert.equal(recommendations(env2)[0].travel_minutes, travelMinutes(SF, FAR, 'bike', 'san_francisco'));
  });

  test('a person with no stored transport and none in the request travels by public transport', async () => {
    const env = newEnv();
    addActivity(env.DB, { public_id: 'far', title: 'Far Gallery', latitude: FAR.latitude, longitude: FAR.longitude });
    asSfPerson(env.DB, PERSON);
    await recommend(env, { reason: 'ask', time_zone: 'America/Los_Angeles' });
    assert.equal(recommendations(env)[0].travel_minutes, travelMinutes(SF, FAR, 'public_transport', 'san_francisco'));
  });
});

describe('travel time by public transport differs by city', { skip }, () => {
  test('San Francisco keeps its numbers: the distance by street at 15 km/h, plus a 10-minute wait', () => {
    for (const km of [0, 0.4, 1, 2.5, 6, 9.99, 25, 60]) {
      const to = { latitude: SF.latitude, longitude: SF.longitude + km / 87.9 };
      const before = Math.ceil(((travelKm(SF, to) * 1.3) / 15) * 60 + 10);
      assert.equal(travelMinutes(SF, to, 'public_transport', 'san_francisco'), before, String(km));
    }
  });

  test("a Watford person whose home is 25 km out reaches the centre in 45 to 70 minutes, as the stored travel time shows", async () => {
    const env = newEnv();
    watfordActivity(env.DB, { public_id: 'wfc', title: 'Watford Museum' });
    // 25 km west of the Watford centre.
    const home = { latitude: WATFORD.latitude, longitude: WATFORD.longitude - 25 / 69.03 };
    asWatfordPerson(env.DB, PERSON, home);
    const out = await recommend(env, { reason: 'ask', time_zone: 'Europe/London' });
    assert.equal(out.structuredContent.idea, 'Watford Museum');
    const minutes = recommendations(env)[0].travel_minutes;
    assert.ok(minutes >= 45 && minutes <= 70, String(minutes));
    // Short trips stay on the bus speed: 2 km takes 18 minutes with the wait.
    const near = { latitude: WATFORD.latitude + 2 / 111.2, longitude: WATFORD.longitude };
    assert.equal(travelMinutes(WATFORD, near, 'public_transport', 'watford'), 18);
  });

  test('London public transport runs at 25 km/h at every distance, plus the wait: 10 km takes 34 minutes', () => {
    const london = CITIES.london.centre;
    const tenKm = { latitude: london.latitude + 10 / 111.2, longitude: london.longitude };
    assert.equal(travelMinutes(london, tenKm, 'public_transport', 'london'), 34);
  });

  test('public transport needs the city', () => {
    assert.throws(() => travelMinutes(SF, SF, 'public_transport'), /needs a city/);
  });
});

describe('daylight', { skip }, () => {
  const ALL_WEEK = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];
  const parkEnv = () => {
    const env = newEnv();
    const park = watfordActivity(env.DB, { public_id: 'park', title: 'Cassiobury Park', setting: 'outdoors', after_dark: 'daylight_only', kind: 'outdoors', price_amount: 0 });
    addHours(env.DB, park.id, ALL_WEEK, '00:00', '23:59', { time_zone: 'Europe/London' });
    asWatfordPerson(env.DB, PERSON);
    return env;
  };

  test('a park marked daylight only, listed as open 00:00 to 23:59, is not offered after dark on 20 December', async () => {
    const env = parkEnv();
    const out = await recommend(env, { reason: 'ask', time_zone: 'Europe/London', when: [{ start: '2026-12-20T17:30:00Z', end: '2026-12-20T20:00:00Z' }] });
    // The person has had no daily check, so the answer says so (daily-check.test.js).
    assert.deepEqual(out.structuredContent, { result: 'nothing', daily_check: 'not_set_up' });
    assert.equal(env.DB.count('recommendations'), 0);
  });

  test('the same park is offered at noon on 20 December', async () => {
    const env = parkEnv();
    const out = await recommend(env, { reason: 'ask', time_zone: 'Europe/London', when: [{ start: '2026-12-20T11:30:00Z', end: '2026-12-20T14:00:00Z' }] });
    assert.equal(out.structuredContent.idea, 'Cassiobury Park');
  });
});

describe('public holidays', { skip }, () => {
  const ALL_WEEK = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];
  // Friday 25 December 2026, 10:00 to 15:00 in London.
  const dayIn = (day) => [{ start: `2026-12-${day}T10:00:00Z`, end: `2026-12-${day}T15:00:00Z` }];
  const one = (build) => {
    const env = newEnv();
    build(env.DB);
    asWatfordPerson(env.DB, PERSON);
    return env;
  };
  const museum = (d1) => {
    const m = watfordActivity(d1, { public_id: 'museum', title: 'Watford Museum', hours_kind: 'listed' });
    addHours(d1, m.id, ALL_WEEK, '10:00', '17:00', { time_zone: 'Europe/London' });
  };

  test('a museum offered through its weekday hours is not offered on 25 or 26 December in Watford, and is on 24 December', async () => {
    for (const [day, open] of [['24', true], ['25', false], ['26', false], ['27', true]]) {
      const env = one(museum);
      const out = await recommend(env, { reason: 'ask', time_zone: 'Europe/London', when: dayIn(day) });
      assert.equal(out.structuredContent.idea === 'Watford Museum', open, day);
      if (!open) assert.equal(env.DB.count('recommendations'), 0);
    }
  });

  test('open land is offered on 25 December', async () => {
    const env = one((d1) => {
      const p = watfordActivity(d1, { public_id: 'park', title: 'Cassiobury Park', setting: 'outdoors', hours_kind: 'always_open', price_amount: 0 });
      addHours(d1, p.id, ALL_WEEK, '00:00', '23:59', { time_zone: 'Europe/London' });
    });
    const out = await recommend(env, { reason: 'ask', time_zone: 'Europe/London', when: dayIn('25') });
    assert.equal(out.structuredContent.idea, 'Cassiobury Park');
  });

  test('a dated event on 25 December is offered', async () => {
    const env = one((d1) => {
      const e = watfordActivity(d1, { public_id: 'swim', title: 'Christmas Day Swim', hours_kind: null });
      addSession(d1, e.id, { starts_at: '2026-12-25T11:00:00Z', ends_at: '2026-12-25T12:00:00Z' });
    });
    const out = await recommend(env, { reason: 'ask', time_zone: 'Europe/London', when: dayIn('25') });
    assert.equal(out.structuredContent.idea, 'Christmas Day Swim');
  });

  test('San Francisco closes its listed hours on 25 December, not on 26 December', async () => {
    for (const [day, open] of [['25', false], ['26', true]]) {
      const env = newEnv();
      const m = addActivity(env.DB, { public_id: 'sfm', title: 'Harbour Museum', hours_kind: 'listed' });
      addHours(env.DB, m.id, ALL_WEEK, '09:00', '17:00');
      asSfPerson(env.DB, PERSON);
      const out = await recommend(env, { reason: 'ask', time_zone: 'America/Los_Angeles', when: [{ start: `2026-12-${day}T18:00:00Z`, end: `2026-12-${day}T23:00:00Z` }] });
      assert.equal(out.structuredContent.idea === 'Harbour Museum', open, day);
    }
  });
});

describe('open public land', { skip }, () => {
  const ALL_WEEK = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];
  const land = (fields) => {
    const env = newEnv();
    const p = watfordActivity(env.DB, { public_id: 'common', title: 'Bushey Heath Common', setting: 'outdoors', kind: 'outdoors', hours_kind: 'always_open', normal_price_amount: 5000, ...fields });
    addHours(env.DB, p.id, ALL_WEEK, '00:00', '23:59', { time_zone: 'Europe/London' });
    asWatfordPerson(env.DB, PERSON);
    return env;
  };

  test('with no price it reads free to walk, and the score counts it as free', async () => {
    const env = land({ price_amount: null });
    const out = await recommend(env, { reason: 'ask', time_zone: 'Europe/London' });
    assert.equal(line(out, 'Cost'), 'free to walk (open public land)');
    assert.equal(out.structuredContent.cost, 'free to walk (open public land)');
    const parts = JSON.parse(recommendations(env)[0].score_parts);
    assert.deepEqual([parts.price_cents, parts.price_source, parts.price_factor], [0, 'open_land', 1]);
  });

  test('a stated price shows as stated', async () => {
    const env = land({ price_amount: 300, price_text: 'Car park £3' });
    const out = await recommend(env, { reason: 'ask', time_zone: 'Europe/London' });
    assert.equal(line(out, 'Cost'), 'Car park £3');
    assert.equal(JSON.parse(recommendations(env)[0].score_parts).price_source, 'price');
  });
});

describe('a person with access needs', { skip }, () => {
  test('gets a venue with an unknown step-free mark, with the Access line; never one marked not step-free', async () => {
    const env = newEnv();
    addActivity(env.DB, { public_id: 'steps', title: 'Crypt Tour', step_free: 0, sentiment_mark: 5 });
    addActivity(env.DB, { public_id: 'unknown', title: 'Harbour Museum', step_free: null, sentiment_mark: 4 });
    asSfPerson(env.DB, PERSON);
    withAccessNeeds(env.DB, PERSON);
    const out = await recommend(env, { reason: 'ask', time_zone: 'America/Los_Angeles' });
    assert.equal(out.structuredContent.idea, 'Harbour Museum');
    assert.ok(out.content[0].text.split('\n').includes('Access: step-free access not confirmed'));
    assert.equal(out.structuredContent.access, 'step_free_not_confirmed');
  });

  test('gets a confirmed step-free venue when it scores best, with no Access line', async () => {
    const env = newEnv();
    addActivity(env.DB, { public_id: 'unknown', title: 'Harbour Museum', step_free: null, sentiment_mark: 3 });
    addActivity(env.DB, { public_id: 'ramp', title: 'Level Gallery', step_free: 1, sentiment_mark: 5 });
    asSfPerson(env.DB, PERSON);
    withAccessNeeds(env.DB, PERSON);
    const out = await recommend(env, { reason: 'ask', time_zone: 'America/Los_Angeles' });
    assert.equal(out.structuredContent.idea, 'Level Gallery');
    assert.equal(out.content[0].text.includes('Access:'), false);
    assert.equal('access' in out.structuredContent, false);
  });

  test('the same question asked again at once gets the same pick with the Access line', async () => {
    const env = newEnv();
    addActivity(env.DB, { public_id: 'unknown', title: 'Harbour Museum', step_free: null, sentiment_mark: 5 });
    asSfPerson(env.DB, PERSON);
    withAccessNeeds(env.DB, PERSON);
    const args = { reason: 'ask', time_zone: 'America/Los_Angeles' };
    const first = await recommend(env, args);
    const again = await recommend(env, args);
    assert.equal(again.structuredContent.recommendation_id, first.structuredContent.recommendation_id);
    assert.equal(again.structuredContent.idea, first.structuredContent.idea);
    assert.equal(first.structuredContent.access, 'step_free_not_confirmed');
    assert.equal(again.structuredContent.access, 'step_free_not_confirmed');
    assert.ok(again.content[0].text.split('\n').includes('Access: step-free access not confirmed'));
  });

  test('a person with no access needs gets no Access line', async () => {
    const env = newEnv();
    addActivity(env.DB, { public_id: 'unknown', title: 'Harbour Museum', step_free: null });
    asSfPerson(env.DB, PERSON);
    const out = await recommend(env, { reason: 'ask', time_zone: 'America/Los_Angeles' });
    assert.equal(out.content[0].text.includes('Access:'), false);
  });
});

describe("the agent's source", { skip }, () => {
  test("'agent' and the older 'muse' are both stored as the agent's word", async () => {
    const env = newEnv();
    const save = (source, value) => call(env, 'record_person_data', { facts: [{ name: 'transport', value, source }], statements: [{ text: `Likes ${value}`, source }] });
    assert.notEqual((await save('agent', 'bike')).isError, true);
    assert.notEqual((await save('muse', 'car')).isError, true);
    assert.deepEqual(env.DB.rows('SELECT name, value, source FROM person_facts'), [{ name: 'transport', value: '"car"', source: 'muse' }]);
    assert.deepEqual(env.DB.rows('SELECT source FROM profile_sentences ORDER BY id').map((r) => r.source), ['muse', 'muse']);
    const bad = await call(env, 'record_person_data', { facts: [{ name: 'transport', value: 'car', source: 'friend' }] });
    assert.equal(bad.content[0].text, "Invalid facts[0].source: use 'person' or 'agent'.");
  });
});

describe('a person who keeps getting picks', { skip }, () => {
  const ask = (env, date) => recommend(env, { reason: 'ask', time_zone: 'America/Los_Angeles' }, { now: new Date(`${date}T20:00:00Z`) });
  const lastCounts = (env) => JSON.parse(env.DB.rows('SELECT filter_counts FROM requests ORDER BY id DESC LIMIT 1')[0].filter_counts);

  test('gets nothing else at the same venue for 7 days, then the venue comes back', async () => {
    const env = newEnv();
    addActivity(env.DB, { public_id: 'talk1', title: 'Theatre Talk', venue_id: 'v_theatre', place_name: 'Grand Theatre', sentiment_mark: 5 });
    addActivity(env.DB, { public_id: 'talk2', title: 'Theatre Tour', venue_id: 'v_theatre', place_name: 'Grand Theatre', sentiment_mark: 4, kind: 'live_shows' });
    addActivity(env.DB, { public_id: 'park', title: 'Rose Garden', venue_id: 'v_garden', place_name: 'Rose Garden', sentiment_mark: 3, kind: 'outdoors' });
    asSfPerson(env.DB, PERSON);
    assert.equal((await ask(env, '2026-12-10')).structuredContent.idea, 'Theatre Talk');
    const next = await ask(env, '2026-12-11');
    assert.equal(next.structuredContent.idea, 'Rose Garden');
    assert.equal(lastCounts(env).same_place, 1);
    // Eight days after the theatre pick, the tour is offered again. The talk stays out under the 30-day rule.
    assert.equal((await ask(env, '2026-12-18')).structuredContent.idea, 'Theatre Tour');
  });

  test('with no venue id, the same place name in another case or spacing counts as the same place', async () => {
    const env = newEnv();
    addActivity(env.DB, { public_id: 'show1', title: 'Panto', venue_id: null, place_name: 'Watford  Colosseum', sentiment_mark: 5 });
    addActivity(env.DB, { public_id: 'show2', title: 'Comedy Night', venue_id: null, place_name: ' watford colosseum', sentiment_mark: 4, kind: 'live_shows' });
    addActivity(env.DB, { public_id: 'walk', title: 'Canal Walk', venue_id: null, place_name: 'Grand Union Canal', sentiment_mark: 3, kind: 'outdoors' });
    asSfPerson(env.DB, PERSON);
    assert.equal((await ask(env, '2026-12-10')).structuredContent.idea, 'Panto');
    assert.equal((await ask(env, '2026-12-11')).structuredContent.idea, 'Canal Walk');
  });

  test('another person\'s picks change nothing', async () => {
    const env = newEnv();
    const other = `u_${'d'.repeat(32)}`;
    addActivity(env.DB, { public_id: 'talk2', title: 'Theatre Tour', venue_id: 'v_theatre', place_name: 'Grand Theatre', sentiment_mark: 4 });
    addActivity(env.DB, { public_id: 'talk1', title: 'Theatre Talk', venue_id: 'v_theatre', place_name: 'Grand Theatre', sentiment_mark: 5 });
    asSfPerson(env.DB, PERSON);
    asSfPerson(env.DB, other);
    const theirs = await recommend(env, { reason: 'ask', time_zone: 'America/Los_Angeles' }, { now: new Date('2026-12-09T20:00:00Z'), person: other });
    assert.equal(theirs.structuredContent.idea, 'Theatre Talk');
    assert.equal((await ask(env, '2026-12-10')).structuredContent.idea, 'Theatre Talk');
  });

  test('an activity of the same kind as the last pick ranks one mark lower', async () => {
    const env = newEnv();
    addActivity(env.DB, { public_id: 'film1', title: 'Old Film', kind: 'film', sentiment_mark: 5 });
    asSfPerson(env.DB, PERSON);
    assert.equal((await ask(env, '2026-12-10')).structuredContent.idea, 'Old Film');
    addActivity(env.DB, { public_id: 'film2', title: 'New Film', kind: 'film', sentiment_mark: 5 });
    addActivity(env.DB, { public_id: 'gig', title: 'Jazz Night', kind: 'live_shows', sentiment_mark: 5 });
    assert.equal((await ask(env, '2026-12-11')).structuredContent.idea, 'Jazz Night');
    const parts = (title) => JSON.parse(env.DB.rows('SELECT r.score_parts FROM recommendations r JOIN activities a ON a.id = r.activity_id WHERE a.title = ?', title)[0].score_parts);
    assert.equal(parts('Jazz Night').same_kind_step, 0);
    // With only a film left, the film is still offered, one mark lower.
    const env2 = newEnv();
    addActivity(env2.DB, { public_id: 'film1', title: 'Old Film', kind: 'film', sentiment_mark: 5 });
    asSfPerson(env2.DB, PERSON);
    await ask(env2, '2026-12-10');
    addActivity(env2.DB, { public_id: 'film2', title: 'New Film', kind: 'film', sentiment_mark: 5 });
    assert.equal((await ask(env2, '2026-12-11')).structuredContent.idea, 'New Film');
    const film = JSON.parse(env2.DB.rows("SELECT score_parts FROM recommendations ORDER BY rowid DESC LIMIT 1")[0].score_parts);
    assert.deepEqual([film.same_kind_step, film.rank_mark], [1, 4]);
  });
});
