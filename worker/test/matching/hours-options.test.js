// The opening-hours step of a pick gives the same options as the plain loop it replaced on 21 December 2026
// (test/support/old-hours-options.js), for every activity with opening hours: the hand-made ones and made-up ones in
// each city, because the collected records are not in the repo.
// A pick also brings back the hours of its own city only.
import { describe, test, before } from 'node:test';
import assert from 'node:assert/strict';
import { FakeD1, sqliteAvailable } from '../support/fake-d1.js';
import { addActivity, addClosedDate, addHours } from '../support/activities.js';
import { OLD_CLOSED_SQL, OLD_HOURS_SQL, oldHoursOptions } from '../support/old-hours-options.js';
import { hoursOptions, planFreeTimes } from '../../src/matching/hours.js';
import { pickActivity } from '../../src/matching/index.js';
import { readRequestInputs } from '../../src/matching/inputs.js';
import { readCandidates } from '../../src/matching/query.js';
import { addDays, DAY_MS, utcText, zonedMoment } from '../../src/matching/time.js';
import { CITIES, cityByKey } from '../../src/cities.js';

const skip = sqliteAvailable ? false : 'node:sqlite is not available in this Node version';

const span = (timeZone, day, from, to) => ({ startMs: zonedMoment(day, from, timeZone), endMs: zonedMoment(day, to, timeZone) });
const daily = (timeZone, first, n, from, to) => Array.from({ length: n }, (_, i) => span(timeZone, addDays(first, i), from, to));

// [name, now, free times in a city's zone, days until the horizon or null]
const REQUESTS = [
  ['14 free times over Christmas and New Year', '2026-12-18T09:30:00Z', (z) => daily(z, '2026-12-19', 14, 600, 1320), null],
  ['14 free times, placed within 7 days', '2026-12-18T09:30:00Z', (z) => daily(z, '2026-12-18', 14, 540, 1380), 7],
  ['late nights past midnight', '2026-12-11T18:00:00Z', (z) => daily(z, '2026-12-11', 5, 1260, 1620), null],
  ['one free time of five days, already started', '2026-12-13T13:07:00Z', (z) => [span(z, '2026-12-12', 540, 540 + 5 * 1440)], null],
  ['two that overlap, out of order', '2026-12-11T18:00:00Z', (z) => [span(z, '2026-12-14', 600, 1200), span(z, '2026-12-13', 900, 2400)], 7],
  ['the clock change in March', '2027-03-10T12:00:00Z', (z) => daily(z, '2027-03-12', 20, 30, 1430), null],
];

const WEEKDAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];
// [opens, closes] spans of one day. null is a day the place is open with no times given.
const DAYS = [
  [['09:00', '17:00']],
  [['10:30', '14:00'], ['17:30', '22:45']],
  [['18:00', '02:00']],
  [[null, null]],
  [['00:00', '00:00']],
  [['07:15', '19:05']],
];

// Adds 60 places to a city: open on 1 to 7 days, with every kind of day above, some with an end date, closed dates or
// hours for one group only.
function addPlaces(d1, city) {
  const timeZone = cityByKey(city).timeZone;
  for (let i = 0; i < 60; i += 1) {
    const { id } = addActivity(d1, { city, hours_kind: i % 6 === 0 ? 'always_open' : null, ends_on: i % 5 === 0 ? '2026-12-24' : null });
    WEEKDAYS.forEach((weekday, w) => {
      if ((i + w) % 7 > i % 7) return;
      const fields = { time_zone: timeZone, for_group: i % 9 === 0 && w > 4 ? 'women' : '' };
      for (const [opens, closes] of DAYS[(i + w * (i % 4)) % DAYS.length]) addHours(d1, id, [weekday], opens, closes, fields);
    });
    if (i % 4 === 0) for (const day of ['2026-12-19', '2026-12-26', '2027-03-14']) addClosedDate(d1, id, day);
  }
}

describe('opening hours against the free times', { skip }, () => {
  let d1;
  before(() => {
    d1 = new FakeD1({ activities: true });
    for (const city of Object.keys(CITIES)) addPlaces(d1, city);
  });

  for (const city of Object.keys(CITIES)) {
    test(`${city}: the same options as before, for every activity with opening hours`, () => {
      const { timeZone } = cityByKey(city);
      const activities = d1.rows('SELECT id, city, ends_on, hours_kind FROM activities WHERE city = ?', city);
      const hours = Map.groupBy(d1.rows(OLD_HOURS_SQL), (h) => h.activity_id);
      let compared = 0;
      let options = 0;
      for (const [name, nowText, freeTimesIn, horizonDays] of REQUESTS) {
        const nowMs = Date.parse(nowText);
        const freeTimes = freeTimesIn(timeZone);
        const horizonMs = horizonDays === null ? null : nowMs + horizonDays * DAY_MS;
        const planFor = planFreeTimes(freeTimes, nowMs, horizonMs);
        const closed = Map.groupBy(d1.rows(OLD_CLOSED_SQL, addDays(nowText.slice(0, 10), -1)), (c) => c.activity_id);
        for (const activity of activities) {
          const rows = hours.get(activity.id);
          if (!rows) continue;
          const dates = (closed.get(activity.id) ?? []).map((c) => c.closed_on);
          const old = oldHoursOptions(activity, rows, new Set(dates), freeTimes, nowMs, horizonMs);
          const now = hoursOptions(activity, rows.map((h) => [h.weekday, h.opens, h.closes, h.time_zone, h.for_group]), dates, planFor);
          assert.deepEqual(now, old, `${name}: activity ${activity.id}`);
          compared += 1;
          options += old.length;
        }
      }
      assert.ok(compared >= 60 * REQUESTS.length, String(compared));
      assert.ok(options > 1000, String(options));
    });
  }

  test('hours past midnight, two spans a day, a day with no times and a row in another time zone', () => {
    const freeTimes = daily('Europe/London', '2026-12-11', 10, 0, 1440);
    const nowMs = Date.parse('2026-12-11T00:30:00Z');
    const row = (weekday, opens, closes, zone = 'Europe/London', group = '') => ({ weekday, opens, closes, time_zone: zone, for_group: group });
    const rows = [
      row('fri', '22:00', '03:00'), row('fri', '09:00', '12:00'), row('sat', null, null), row('sat', '10:00', '10:00'),
      row('sun', '10:00', '16:00', 'America/Los_Angeles'), row('mon', '10:00', '16:00', 'Europe/London', 'women'),
    ];
    for (const endsOn of [null, '2026-12-13']) {
      for (const hoursKind of [null, 'always_open']) {
        const activity = { id: 1, city: 'watford', ends_on: endsOn, hours_kind: hoursKind };
        const old = oldHoursOptions(activity, rows, new Set(['2026-12-18']), freeTimes, nowMs, null);
        assert.ok(old.length > 5);
        const arrays = rows.map((h) => [h.weekday, h.opens, h.closes, h.time_zone, h.for_group]);
        assert.deepEqual(hoursOptions(activity, arrays, ['2026-12-18'], planFreeTimes(freeTimes, nowMs, null)), old);
      }
    }
  });
});

describe('the hours a pick reads', { skip }, () => {
  // Watches every row the database sends back.
  const watching = (d1) => {
    const sent = [];
    const watched = Object.create(d1);
    watched.batch = async (statements) => {
      const out = await d1.batch(statements);
      for (const r of out) sent.push(...r.results.map((row) => JSON.stringify(row)));
      return out;
    };
    return { watched, sent };
  };

  test('come from the city of the request only', async () => {
    const d1 = new FakeD1();
    const here = addActivity(d1, { city: 'san_francisco', hours_kind: null }).id;
    const there = addActivity(d1, { city: 'london', hours_kind: null, latitude: 51.5, longitude: -0.1, currency: 'GBP' }).id;
    addHours(d1, here, ['fri'], '10:00', '21:00');
    addHours(d1, there, ['fri'], '10:01', '21:01');
    const now = new Date('2026-12-11T18:00:00Z');
    const inputs = readRequestInputs({ when: [{ start: '2026-12-11T12:00:00-08:00', end: '2026-12-11T20:00:00-08:00' }] }, now, { city: 'san_francisco' }).value;
    const { watched, sent } = watching(d1);
    const out = await pickActivity(watched, { personId: null, reason: 'asked', inputs, now });
    assert.equal(out.pick.activity.id, here);
    assert.ok(sent.some((row) => row.includes('10:00')));
    assert.ok(!sent.some((row) => row.includes('10:01')), 'the hours of a London activity came back for San Francisco');
  });

  test('carry the closed dates from the day before now, and nothing for an activity with no hours', async () => {
    const d1 = new FakeD1();
    const withHours = addActivity(d1, { hours_kind: null }).id;
    const open = addActivity(d1, { hours_kind: 'always_open' }).id;
    addHours(d1, withHours, ['sat'], null, null);
    addHours(d1, withHours, ['fri'], '10:00', '21:00');
    for (const day of ['2026-12-09', '2026-12-10', '2026-12-25']) addClosedDate(d1, withHours, day);
    const nowMs = Date.parse('2026-12-11T18:00:00Z');
    const { candidates } = await readCandidates(d1, {
      now: utcText(nowMs), budgetCents: null, company: null, personId: null, recentCutoff: utcText(nowMs), localDay: '2026-12-11', reason: 'asked',
      freeTimes: JSON.stringify([{ s: utcText(nowMs), e: utcText(nowMs + DAY_MS) }]), city: 'san_francisco', lastEnd: utcText(nowMs + DAY_MS),
      interviewRestCutoff: utcText(nowMs), samePlaceCutoff: utcText(nowMs),
    });
    const row = (id) => candidates.find((c) => c.id === id);
    assert.deepEqual(JSON.parse(row(withHours).hours_json), [
      ['sat', null, null, 'America/Los_Angeles', ''],
      ['fri', '10:00', '21:00', 'America/Los_Angeles', ''],
    ]);
    assert.deepEqual(JSON.parse(row(withHours).closed_json).sort(), ['2026-12-10', '2026-12-25']);
    assert.equal(row(open).hours_json, null);
  });
});
