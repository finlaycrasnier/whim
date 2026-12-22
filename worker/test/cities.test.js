// Each request is for one city (src/cities.js), found from a map point (where the person is, or their stored home
// point), else their stored city, else their home area text, and a person is never served another city's activity. Every test drives the
// tool handlers against an in-memory D1 that runs the real migrations, as the whim host does.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { mcpDeps } from '../src/index.js';
import { handleMcp } from '../src/mcp.js';
import { CITIES, cityFromFilePrefix, cityFromPlaceName, cityNear } from '../src/cities.js';
import { costText, entryFromActivity, whenText } from '../src/activity-entry.js';
import { travelMinutes } from '../src/matching/travel.js';
import { BASE_PNGS } from './support/card-pngs.js';
import { FakeD1, MIGRATIONS, sqliteAvailable } from './support/fake-d1.js';
import { addActivity, asSfPerson, asWatfordPerson } from './support/activities.js';
import { withoutMs } from './support/log.js';

const skip = sqliteAvailable ? false : 'node:sqlite is not available in this Node version';

const ORIGIN = 'https://whim.finlaycrasnier.com';
const PERSON = `u_${'a'.repeat(32)}`;
// Noon in London on Thursday 10 December 2026 (04:00 in San Francisco).
const NOW = new Date('2026-12-10T12:00:00Z');
const WATFORD = CITIES.watford.centre;
const SF = CITIES.san_francisco.centre;
// About 2 km north of the Watford centre.
const NORTH_WATFORD = { latitude: WATFORD.latitude + 0.018, longitude: WATFORD.longitude };
const PARIS = { latitude: 48.8566, longitude: 2.3522 };
const MANCHESTER = { latitude: 53.4808, longitude: -2.2426 };
const LOS_ANGELES = { latitude: 34.0522, longitude: -118.2437 };
// A point 8 km south of the Watford centre, between Hatch End and Pinner. "Hatch End" is on no list of names.
const HATCH_END = { latitude: WATFORD.latitude - 0.072, longitude: WATFORD.longitude };
// 25 km west of the Watford centre, towards High Wycombe: inside Watford's 30 km cover.
const WEST_25KM = { latitude: WATFORD.latitude, longitude: WATFORD.longitude - 25 / 69.03 };
// Points around London: Harrow is nearer Watford, the others nearer Charing Cross. Brighton is in no cover.
const HARROW = { latitude: 51.5806, longitude: -0.342 };
const CAMDEN = { latitude: 51.539, longitude: -0.1426 };
const WEMBLEY = { latitude: 51.556, longitude: -0.2796 };
const CROYDON = { latitude: 51.3762, longitude: -0.0982 };
const BRIGHTON = { latitude: 50.8225, longitude: -0.1372 };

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

const watfordActivity = (d1, fields = {}) =>
  addActivity(d1, { city: 'watford', currency: 'GBP', latitude: NORTH_WATFORD.latitude, longitude: NORTH_WATFORD.longitude, ...fields });
const sfActivity = (d1, fields = {}) => addActivity(d1, { city: 'san_francisco', currency: 'USD', ...fields });

// Both cities: a Watford activity of mark 4 (enough for the daily bar) and a San Francisco activity of mark 5, both
// always open, so only the city keeps the better San Francisco one from a Watford person.
function bothCities() {
  const DB = new FakeD1();
  const wf = watfordActivity(DB, { public_id: 'wft1', title: 'Watford Climbing Wall', sentiment_mark: 4, price_amount: 1200 });
  const sf = sfActivity(DB, { public_id: 'sft1', title: 'Harbour Museum', sentiment_mark: 5, price_amount: 2500 });
  return { LOG: new FakeKV(), DB, wf, sf };
}

async function call(env, name, args, { now = NOW, deps: extra = {} } = {}) {
  const request = new Request(`${ORIGIN}/mcp`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
  });
  const deps = {
    ...mcpDeps(env, request, { route: '/mcp', origin: ORIGIN, base: '', logData: { userId: PERSON } }),
    now: () => now,
    cardPngs: BASE_PNGS,
    ...extra,
  };
  return (await (await handleMcp(request, deps)).json()).result;
}

const recommend = (env, args = {}, opts) => call(env, 'get_activity_recommendation', args, opts);
const saveHome = (env, value) => call(env, 'record_person_data', { facts: [{ name: 'home_area', value, source: 'person' }] });
const saveHomeAt = (env, value, point) =>
  call(env, 'record_person_data', { facts: [{ name: 'home_area', value, source: 'person' }], home_location: point });
const homeOf = (env) => env.DB.rows('SELECT city, home_latitude, home_longitude FROM people WHERE id = ?', PERSON)[0];
const cityOf = (env) => env.DB.rows('SELECT city FROM people WHERE id = ?', PERSON)[0]?.city ?? null;
const recommendations = (env) =>
  env.DB.rows('SELECT r.*, a.public_id, a.city FROM recommendations r JOIN activities a ON a.id = r.activity_id ORDER BY r.id');
const lastRequest = (env) => env.DB.rows('SELECT * FROM requests ORDER BY id DESC LIMIT 1')[0];
const line = (result, label) => result.content[0].text.split('\n').find((l) => l.startsWith(`${label}: `))?.slice(label.length + 2);

describe('the city of a request', { skip }, () => {
  test('a person whose home area is Watford gets a Watford pick: London times, a price in pounds, travel from the Watford centre', async () => {
    const env = bothCities();
    await saveHome(env, 'Watford');
    assert.equal(cityOf(env), 'watford');
    const out = await recommend(env, { reason: 'ask' });
    assert.notEqual(out.isError, true);
    assert.equal(out.structuredContent.idea, 'Watford Climbing Wall');
    assert.equal(out.structuredContent.cost, '£12');
    const [rec] = recommendations(env);
    assert.deepEqual([rec.public_id, rec.city, rec.currency, rec.price_amount], ['wft1', 'watford', 'GBP', 1200]);
    const travel = travelMinutes(WATFORD, NORTH_WATFORD, 'public_transport', 'watford');
    assert.equal(rec.travel_minutes, travel);
    // The default slot runs from noon to 02:00 in London, so the visit starts after the trip from the centre.
    const arrive = new Date(NOW.getTime() + travel * 60_000).toISOString().slice(11, 16);
    assert.equal(rec.slot_starts_at, `2026-12-10T${arrive}:00Z`);
    assert.equal(line(out, 'When'), `Thu 10 Dec 2026, between ${arrive} and ${new Date(Date.parse('2026-12-11T02:00:00Z') - travel * 60_000).toISOString().slice(11, 16)}`);
    assert.deepEqual([lastRequest(env).time_zone, lastRequest(env).local_day], ['Europe/London', '2026-12-10']);
    const view = env.LOG.entries().filter((e) => e.kind === 'view').at(-1).data;
    assert.equal(view.scoreParts.usual_spend_cents, 1800);
  });

  test('a time zone alone never places a person: Europe/London with no home gives home area needed', async () => {
    const env = bothCities();
    const out = await recommend(env, { reason: 'ask', time_zone: 'Europe/London' });
    assert.deepEqual(out.structuredContent, { result: 'home_area_needed' });
    assert.deepEqual((await recommend(env, { reason: 'ask', time_zone: 'America/Los_Angeles' })).structuredContent, { result: 'home_area_needed' });
    assert.equal(env.DB.count('recommendations'), 0);
  });

  test('a Watford person in San Francisco gets a San Francisco pick, and their city stays Watford', async () => {
    const env = bothCities();
    await saveHome(env, 'Watford');
    const out = await recommend(env, { reason: 'ask', where: { latitude: 37.79, longitude: -122.41 }, time_zone: 'America/Los_Angeles' });
    assert.equal(out.structuredContent.idea, 'Harbour Museum');
    assert.equal(out.structuredContent.cost, '$25');
    assert.equal(recommendations(env)[0].city, 'san_francisco');
    assert.equal(cityOf(env), 'watford');
  });

  test('with no home area, no zone and no place the answer is "home area needed", and nothing is written', async () => {
    const env = bothCities();
    const out = await recommend(env, { reason: 'ask' });
    assert.equal(out.content[0].text, 'Result: home area needed');
    assert.deepEqual(out.structuredContent, { result: 'home_area_needed' });
    assert.equal(env.DB.count('recommendations'), 0);
    assert.equal(env.DB.count('requests'), 0);
    // A zone that is no city's says nothing about home either.
    assert.deepEqual((await recommend(env, { time_zone: 'Asia/Tokyo' })).structuredContent, { result: 'home_area_needed' });
    // A daily check the person did not ask for gets the plain nothing answer.
    assert.deepEqual((await recommend(env, { reason: 'daily' })).structuredContent, { result: 'nothing' });
    assert.equal(env.DB.count('recommendations'), 0);
    assert.deepEqual(
      env.LOG.entries().filter((e) => e.kind === 'view').map((e) => e.data.result),
      ['home_area_needed', 'home_area_needed', 'home_area_needed'],
    );
  });

  test('a place in Paris is not covered, even for a Watford person', async () => {
    const env = bothCities();
    const out = await recommend(env, { reason: 'ask', where: PARIS, time_zone: 'Europe/Paris' });
    assert.equal(out.content[0].text, 'Result: not covered here');
    assert.deepEqual(out.structuredContent, { result: 'not_covered' });
    await saveHome(env, 'Watford');
    assert.deepEqual((await recommend(env, { reason: 'ask', where: PARIS })).structuredContent, { result: 'not_covered' });
    assert.equal(env.DB.count('recommendations'), 0);
    assert.equal(cityOf(env), 'watford');
  });

  test('saving a home area moves the stored city, and one that names no city clears it', async () => {
    const env = bothCities();
    await saveHome(env, 'Watford');
    assert.equal(cityOf(env), 'watford');
    await saveHome(env, 'San Francisco');
    assert.equal(cityOf(env), 'san_francisco');
    assert.equal((await recommend(env, { reason: 'ask' })).structuredContent.idea, 'Harbour Museum');
    await saveHome(env, 'Paris');
    assert.equal(cityOf(env), null);
  });

  test("Muse's home area sets the city only while the person has given none of their own", async () => {
    const env = bothCities();
    const museHome = (value) => call(env, 'record_person_data', { facts: [{ name: 'home_area', value, source: 'muse' }] });
    await museHome('Bushey, WD23');
    assert.equal(cityOf(env), 'watford');
    await museHome('San Francisco');
    assert.equal(cityOf(env), 'san_francisco');
    await saveHome(env, 'Watford');
    assert.equal(cityOf(env), 'watford');
    await museHome('San Francisco');
    assert.equal(cityOf(env), 'watford');
  });

  test('a budget of 20 in Watford is 2000 pence', async () => {
    const env = { LOG: new FakeKV(), DB: new FakeD1() };
    watfordActivity(env.DB, { public_id: 'wfa', title: 'At the limit', sentiment_mark: 3, price_amount: 2000 });
    watfordActivity(env.DB, { public_id: 'wfb', title: 'One penny over', sentiment_mark: 5, price_amount: 2001 });
    await saveHome(env, 'Watford');
    const out = await recommend(env, { reason: 'ask', budget: 20 });
    assert.equal(out.structuredContent.idea, 'At the limit');
    assert.equal(JSON.parse(lastRequest(env).filter_counts).cost, 1);
  });

  test("a Watford person's first pick after the interview and daily pick are Watford activities", async () => {
    const env = bothCities();
    await saveHome(env, 'Watford');
    const first = await recommend(env, { reason: 'first' });
    assert.equal(first.structuredContent.idea, 'Watford Climbing Wall');
    // A daily check for another Watford person, 18:00 to 22:00 in London. The San Francisco activity ranks higher and
    // is open, and is never picked.
    const other = bothCities();
    await saveHome(other, 'Watford');
    const now = new Date('2026-12-11T09:00:00Z');
    const daily = await recommend(other, { reason: 'daily', when: [{ start: '2026-12-11T18:00:00Z', end: '2026-12-11T22:00:00Z' }] }, { now });
    assert.equal(daily.structuredContent.idea, 'Watford Climbing Wall');
    assert.deepEqual([...recommendations(env), ...recommendations(other)].map((r) => [r.reason, r.city]), [['asked', 'watford'], ['daily', 'watford']]);
  });
});

describe('the city of a request by map point', { skip }, () => {
  test('Hatch End, saved with a point 8 km from Watford, gets a Watford pick with travel from that point, and no loop', async () => {
    const env = bothCities();
    const saved = await saveHomeAt(env, 'Hatch End', HATCH_END);
    assert.equal(saved.content[0].text.includes('Home:'), false);
    assert.equal('home' in saved.structuredContent, false);
    assert.deepEqual(homeOf(env), { city: 'watford', home_latitude: HATCH_END.latitude, home_longitude: HATCH_END.longitude });
    const out = await recommend(env, { reason: 'ask', time_zone: 'Europe/London' });
    assert.equal(out.structuredContent.idea, 'Watford Climbing Wall');
    assert.equal(recommendations(env)[0].travel_minutes, travelMinutes(HATCH_END, NORTH_WATFORD, 'public_transport', 'watford'));
  });

  test('Hatch End as text with no point gets home area needed once, and a pick once the point is saved', async () => {
    const env = bothCities();
    await saveHome(env, 'Hatch End');
    assert.equal(cityOf(env), null);
    assert.deepEqual((await recommend(env, { reason: 'ask', time_zone: 'Europe/London' })).structuredContent, { result: 'home_area_needed' });
    await saveHomeAt(env, 'Hatch End', HATCH_END);
    const out = await recommend(env, { reason: 'ask', time_zone: 'Europe/London' });
    assert.equal(out.structuredContent.idea, 'Watford Climbing Wall');
  });

  for (const [town, point, zone, idea] of [
    ['Manchester', MANCHESTER, 'Europe/London', 'Watford Climbing Wall'],
    ['Los Angeles', LOS_ANGELES, 'America/Los_Angeles', 'Harbour Museum'],
  ]) {
    test(`a ${town} home point is not covered at setup and at every request, and never gets ${idea}`, async () => {
      const env = bothCities();
      const saved = await saveHomeAt(env, town, point);
      assert.ok(saved.content[0].text.split('\n').includes('Home: not covered'));
      assert.equal(saved.structuredContent.home, 'not_covered');
      assert.equal(cityOf(env), null);
      for (const reason of ['ask', 'first']) {
        const out = await recommend(env, { reason, time_zone: zone });
        assert.equal(out.content[0].text, 'Result: not covered here');
        assert.deepEqual(out.structuredContent, { result: 'not_covered' });
      }
      assert.deepEqual((await recommend(env, { reason: 'daily', time_zone: zone })).structuredContent, { result: 'nothing' });
      assert.equal(env.DB.count('recommendations'), 0);
      assert.equal(env.DB.count('requests'), 0);
    });
  }

  test('a Watford person in Paris with no where gets location needed on an ask, nothing on a daily check, and not covered with Paris coordinates', async () => {
    const env = bothCities();
    await saveHomeAt(env, 'Watford', WATFORD);
    const asked = await recommend(env, { reason: 'ask', time_zone: 'Europe/Paris' });
    assert.equal(asked.content[0].text, 'Result: location needed');
    assert.deepEqual(asked.structuredContent, { result: 'location_needed' });
    assert.deepEqual((await recommend(env, { reason: 'first', time_zone: 'Europe/Paris' })).structuredContent, { result: 'location_needed' });
    assert.deepEqual((await recommend(env, { reason: 'daily', time_zone: 'Europe/Paris' })).structuredContent, { result: 'nothing' });
    assert.deepEqual((await recommend(env, { reason: 'ask', time_zone: 'Europe/Paris', where: PARIS })).structuredContent, { result: 'not_covered' });
    assert.equal(env.DB.count('recommendations'), 0);
    assert.equal(env.DB.count('requests'), 0);
    assert.deepEqual(
      env.LOG.entries().filter((e) => e.kind === 'view').map((e) => e.data.result),
      ['location_needed', 'location_needed', 'location_needed', 'not_covered'],
    );
    // Back home in the London zone, the pick is Watford's again.
    assert.equal((await recommend(env, { reason: 'ask', time_zone: 'Europe/London' })).structuredContent.idea, 'Watford Climbing Wall');
  });

  test("a home 25 km from Watford's centre is inside its 30 km cover", async () => {
    const env = bothCities();
    await saveHomeAt(env, 'Somewhere west', WEST_25KM);
    assert.equal(cityOf(env), 'watford');
    assert.equal((await recommend(env, { reason: 'ask', time_zone: 'Europe/London' })).structuredContent.idea, 'Watford Climbing Wall');
  });

  test('an existing San Francisco person with no point still gets San Francisco picks', async () => {
    const env = bothCities();
    asSfPerson(env.DB, PERSON);
    const out = await recommend(env, { reason: 'ask', time_zone: 'America/Los_Angeles' });
    assert.equal(out.structuredContent.idea, 'Harbour Museum');
    assert.equal(recommendations(env)[0].travel_minutes, travelMinutes(SF, SF, 'public_transport', 'san_francisco'));
  });

  test('migration 0009 gives every person with no city San Francisco, and adds an empty home point', async () => {
    const { DatabaseSync } = await import('node:sqlite');
    const db = new DatabaseSync(':memory:');
    db.exec('PRAGMA foreign_keys = ON');
    const at = MIGRATIONS.findIndex((m) => m.includes('home_latitude'));
    for (const sql of MIGRATIONS.slice(0, at)) db.exec(sql);
    db.prepare('INSERT INTO people (id) VALUES (?)').run(PERSON);
    db.prepare("INSERT INTO people (id, city) VALUES (?, 'watford')").run(`u_${'b'.repeat(32)}`);
    db.exec(MIGRATIONS[at]);
    assert.deepEqual(
      db.prepare('SELECT city, home_latitude, home_longitude FROM people ORDER BY id').all().map((r) => ({ ...r })),
      [
        { city: 'san_francisco', home_latitude: null, home_longitude: null },
        { city: 'watford', home_latitude: null, home_longitude: null },
      ],
    );
  });

  test('a new home area with no point clears the old point, and its name decides the city', async () => {
    const env = bothCities();
    await saveHomeAt(env, 'Manchester', MANCHESTER);
    await saveHome(env, 'Watford');
    assert.deepEqual(homeOf(env), { city: 'watford', home_latitude: null, home_longitude: null });
    assert.equal((await recommend(env, { reason: 'ask', time_zone: 'Europe/London' })).structuredContent.idea, 'Watford Climbing Wall');
  });

  test('a bad home_location is refused and nothing is stored', async () => {
    const env = bothCities();
    const out = await call(env, 'record_person_data', { home_location: { latitude: 120, longitude: 0 } });
    assert.equal(out.isError, true);
    // The call cap counted the call (calls_count). Nothing else about the person is stored.
    assert.deepEqual(env.DB.rows('SELECT city, home_latitude, home_longitude, calls_count FROM people'), [{ city: null, home_latitude: null, home_longitude: null, calls_count: 1 }]);
  });
});

describe('a person is never served another city', { skip }, () => {
  test('a Watford person with only San Francisco activities gets nothing fits, and no recommendation row', async () => {
    const env = { LOG: new FakeKV(), DB: new FakeD1() };
    sfActivity(env.DB, { sentiment_mark: 5 });
    await saveHome(env, 'Watford');
    const out = await recommend(env, { reason: 'ask' });
    assert.equal(out.content[0].text, 'Result: nothing fits');
    assert.equal(env.DB.count('recommendations'), 0);
  });

  test('a San Francisco person with only Watford activities gets nothing fits, and no recommendation row', async () => {
    const env = { LOG: new FakeKV(), DB: new FakeD1() };
    watfordActivity(env.DB, { sentiment_mark: 5 });
    await saveHome(env, 'Mission District, San Francisco');
    const out = await recommend(env, { reason: 'ask' });
    assert.equal(out.content[0].text, 'Result: nothing fits');
    assert.equal(env.DB.count('recommendations'), 0);
  });

  test('the guard: a pick from another city is dropped as nothing, logged, and never saved', async () => {
    const env = bothCities();
    await saveHome(env, 'Watford');
    // Matching that returns the San Francisco activity for a Watford request, as a faulty query would.
    const [sfRow] = env.DB.rows("SELECT * FROM activities WHERE public_id = 'sft1'");
    const leaky = async () => ({
      pick: { activity: sfRow, session: null, slotStartsAt: '2026-12-10T13:00:00Z', slotEndsAt: '2026-12-10T15:00:00Z', travelMinutes: 10, score: 5 },
      counts: { considered: 1, removed: {}, passed: 1 },
      result: 'pick',
      resultReason: null,
      ranking: { draw: 'chill', goBigChance: 0, version: 'p1' },
      top: [],
    });
    const out = await recommend(env, { reason: 'ask' }, { deps: { matchActivity: leaky } });
    assert.equal(out.content[0].text, 'Result: nothing fits');
    assert.equal(env.DB.count('recommendations'), 0);
    assert.deepEqual([lastRequest(env).result, lastRequest(env).result_reason], ['nothing', "the pick was in another city than the request's"]);
    const mismatch = env.LOG.entries().filter((e) => e.kind === 'city_mismatch');
    assert.deepEqual(mismatch.map((e) => [e.data.requestCity, e.data.activityCity]), [['watford', 'san_francisco']]);
  });

  test("the day's waiting Watford pick is not shown again to a daily check made in San Francisco", async () => {
    const env = bothCities();
    await saveHome(env, 'Watford');
    const now = new Date('2026-12-10T09:00:00Z');
    const evening = [{ start: '2026-12-10T18:00:00Z', end: '2026-12-10T22:00:00Z' }];
    const waiting = await recommend(env, { reason: 'daily', when: evening }, { now });
    assert.equal(waiting.structuredContent.idea, 'Watford Climbing Wall');
    // Later that day, a daily check from San Francisco on the same local day.
    const later = new Date('2026-12-10T10:00:00Z');
    const there = await recommend(
      env,
      { reason: 'daily', where: SF, time_zone: 'Europe/London', when: [{ start: '2026-12-10T22:00:00Z', end: '2026-12-11T06:00:00Z' }] },
      { now: later },
    );
    assert.deepEqual(there.structuredContent, { result: 'nothing' });
    assert.equal(env.LOG.entries().filter((e) => e.kind === 'city_mismatch').length, 1);
    // The Watford pick still waits, and a daily check back home gets it again.
    assert.equal(recommendations(env).length, 1);
    assert.equal((await recommend(env, { reason: 'daily', when: evening }, { now: later })).structuredContent.idea, 'Watford Climbing Wall');
  });
});

describe('Watford formatting', () => {
  const row = (fields) => ({ public_id: 'wf1', city: 'watford', title: 'Quiz', currency: 'GBP', link: 'https://example.com', ...fields });

  test('dates read day first and prices carry the pound sign', () => {
    const session = { session: { startsAt: '2026-12-12T19:30:00Z', endsAt: '2026-12-12T21:00:00Z', startOn: null }, slotStartsAt: '2026-12-12T19:30:00Z', slotEndsAt: '2026-12-12T21:00:00Z' };
    const entry = entryFromActivity(row({ price_amount: 550 }), session);
    assert.equal(entry.whenDetail, 'Sat 12 Dec 2026, 19:30-21:00');
    assert.equal(entry.cost, '£5.50');
    assert.equal(entry.date, '2026-12-12');
    const dayOnly = { session: { startsAt: null, endsAt: null, startOn: '2026-12-13' }, slotStartsAt: '2026-12-13T10:00:00Z', slotEndsAt: '2026-12-13T12:00:00Z' };
    assert.equal(entryFromActivity(row({}), dayOnly).whenDetail, 'Sun 13 Dec 2026, time not listed');
    // In summer the clock is London's, an hour after UTC.
    assert.equal(whenText({ session: null, slotStartsAt: '2027-06-05T09:00:00Z', slotEndsAt: '2027-06-05T11:00:00Z' }, 'Europe/London', true), 'Sat 5 Jun 2027, between 10:00 and 12:00');
  });

  test('"£0" and "£0.00" count as free text', () => {
    for (const price_text of ['£0', '£0.00', 'free', '0']) assert.equal(costText(row({ price_amount: 0, price_text })), 'Free', price_text);
    assert.equal(costText(row({ price_amount: 0, price_text: 'Free, donations welcome' })), 'Free, donations welcome');
  });

  test('San Francisco keeps the ISO date and the dollar sign', () => {
    const session = { session: { startsAt: '2026-12-13T03:30:00Z', endsAt: null, startOn: null }, slotStartsAt: '2026-12-13T03:30:00Z', slotEndsAt: '2026-12-13T05:30:00Z' };
    const entry = entryFromActivity({ ...row({ price_amount: 0, price_text: '$0' }), city: 'san_francisco', currency: 'USD' }, session);
    assert.equal(entry.whenDetail, 'Sat 2026-12-12, 19:30');
    assert.equal(entry.cost, 'Free');
  });
});

describe('the city lookup', () => {
  test('a home area matches place names as whole words in any case, and a postcode alone names no city', () => {
    for (const text of ['Watford', 'north watford', "King's Langley", 'Kings Langley, Herts', 'St. Albans', 'Hemel Hempstead'])
      assert.equal(cityFromPlaceName(text)?.key, 'watford', text);
    for (const text of ['San Francisco', 'the Bay Area', 'SF', 'Oakland, CA', 'Daly City']) assert.equal(cityFromPlaceName(text)?.key, 'san_francisco', text);
    // No whole word: "Harrowgate" is not Harrow, "Sfax" is not SF. Two cities, or none, name no city.
    for (const text of ['Harrowgate', 'Sfax', 'Paris', 'Mission', 'from SF, now Watford', 'WD17 1AB', '', null]) assert.equal(cityFromPlaceName(text), null, String(text));
  });

  test("a place belongs to the nearest centre whose own cover reaches it", () => {
    assert.equal(cityNear(HATCH_END)?.key, 'watford');
    assert.equal(cityNear(WEST_25KM)?.key, 'watford');
    assert.equal(cityNear({ latitude: 37.8044, longitude: -122.2712 })?.key, 'san_francisco'); // Oakland
    assert.equal(cityNear(PARIS), null);
    assert.equal(cityNear(MANCHESTER), null);
    assert.equal(cityNear(LOS_ANGELES), null);
    assert.equal(cityNear({ latitude: 51.4543, longitude: -0.9781 }), null); // Reading, about 46 km
    assert.equal(cityNear({ latitude: 52.2053, longitude: 0.1218 }), null); // Cambridge, about 71 km
  });

  test('London: a point in both covers goes to the nearer centre', () => {
    assert.equal(cityNear(HARROW)?.key, 'watford');
    assert.equal(cityNear(CAMDEN)?.key, 'london');
    assert.equal(cityNear(WEMBLEY)?.key, 'london');
    assert.equal(cityNear(CROYDON)?.key, 'london');
    assert.equal(cityNear(CITIES.london.centre)?.key, 'london');
    assert.equal(cityNear(BRIGHTON), null);
    for (const text of ['Camden', 'Tower Hamlets', 'south London', 'Wembley']) assert.equal(cityFromPlaceName(text)?.key, 'london', text);
    assert.equal(cityFromPlaceName('Harrow')?.key, 'watford');
    assert.equal(cityFromPlaceName('Watford, near London'), null);
    // London named after a Watford place is the wider area: the specific place decides. Specific places in two cities name none.
    for (const text of ['Harrow, London', 'Pinner, London', 'Harrow, London, UK', 'Harrow London', 'Pinner, Greater London']) {
      assert.equal(cityFromPlaceName(text)?.key, 'watford', text);
    }
    assert.equal(cityFromPlaceName('Camden, London')?.key, 'london');
    for (const text of ['Watford and Camden', 'from SF, now London']) assert.equal(cityFromPlaceName(text), null, text);
    // The load and card scripts read london-*.json files by the prefix.
    for (const prefix of ['london', 'london-collected']) assert.equal(cityFromFilePrefix(prefix)?.key, 'london', prefix);
  });
});

describe('London as a third area', { skip }, () => {
  const londonActivity = (d1, fields = {}) =>
    addActivity(d1, { city: 'london', currency: 'GBP', latitude: CAMDEN.latitude, longitude: CAMDEN.longitude, ...fields });

  test('a Camden person gets a London pick, and never a Watford one', async () => {
    const env = bothCities();
    londonActivity(env.DB, { public_id: 'ldn1', title: 'Camden Market Walk', sentiment_mark: 3 });
    const saved = await saveHomeAt(env, 'Camden', CAMDEN);
    assert.equal(saved.content[0].text.includes('Home:'), false);
    assert.deepEqual(homeOf(env), { city: 'london', home_latitude: CAMDEN.latitude, home_longitude: CAMDEN.longitude });
    const out = await recommend(env, { reason: 'ask', time_zone: 'Europe/London' });
    assert.equal(out.structuredContent.idea, 'Camden Market Walk');
    assert.match(line(out, 'Cost'), /^£|Free|free/);
  });

  test('a Camden person with only Watford activities gets nothing fits, and no recommendation row', async () => {
    const env = bothCities();
    await saveHomeAt(env, 'Camden', CAMDEN);
    const out = await recommend(env, { reason: 'ask', time_zone: 'Europe/London' });
    assert.equal(out.structuredContent.result, 'nothing');
    assert.equal(recommendations(env).length, 0);
    assert.equal(cityOf(env), 'london');
  });

  test('a Watford person with only London activities gets nothing fits, and no recommendation row', async () => {
    const env = { LOG: new FakeKV(), DB: new FakeD1() };
    londonActivity(env.DB, { public_id: 'ldn1', title: 'Camden Market Walk', sentiment_mark: 5 });
    await saveHomeAt(env, 'Watford', WATFORD);
    const out = await recommend(env, { reason: 'ask', time_zone: 'Europe/London' });
    assert.equal(out.structuredContent.result, 'nothing');
    assert.equal(recommendations(env).length, 0);
  });

  test('a Brighton home point is not covered, with no pick and no recommendation row', async () => {
    const env = bothCities();
    londonActivity(env.DB, { public_id: 'ldn1', title: 'Camden Market Walk', sentiment_mark: 5 });
    const saved = await saveHomeAt(env, 'Brighton', BRIGHTON);
    assert.equal(saved.structuredContent.home, 'not_covered');
    assert.deepEqual((await recommend(env, { reason: 'ask', time_zone: 'Europe/London' })).structuredContent, { result: 'not_covered' });
    assert.equal(recommendations(env).length, 0);
  });
});
