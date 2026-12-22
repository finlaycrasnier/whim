// The typed inputs of a request: defaults when Muse sends nothing, and a clear error for each bad value.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readRequestInputs, INPUT_ERRORS } from '../../src/matching/index.js';

// Friday 11 December 2026, 10:00 in San Francisco.
const NOW = new Date('2026-12-11T18:00:00Z');
const SAT = { start: '2026-12-12T19:00:00-08:00', end: '2026-12-12T23:00:00-08:00' };
const read = (args, now = NOW) => readRequestInputs(args, now, { city: 'san_francisco' });
const errorOf = (args) => {
  const out = read(args);
  assert.equal(out.ok, false, JSON.stringify(args));
  return out.error;
};

describe('defaults', () => {
  test('with no inputs the slot runs from now until 02:00 the next morning, at the city centre, by public transport', () => {
    const out = read({});
    assert.equal(out.ok, true);
    assert.deepEqual(out.value, {
      city: 'san_francisco',
      timeZone: 'America/Los_Angeles',
      localDay: '2026-12-11',
      freeTimes: [{ startMs: Date.parse('2026-12-11T18:00:00Z'), endMs: Date.parse('2026-12-12T10:00:00Z') }],
      badWeather: [],
      where: { latitude: 37.788, longitude: -122.4075 },
      budgetCents: null,
      company: null,
      transport: 'public_transport',
    });
  });

  test("in Watford the defaults are the city's: London time, the Watford centre, and a budget in pence", () => {
    const out = readRequestInputs({ budget: 20 }, NOW, { city: 'watford' });
    assert.equal(out.ok, true);
    assert.deepEqual(out.value, {
      city: 'watford',
      timeZone: 'Europe/London',
      localDay: '2026-12-11',
      // 18:00 in London until 02:00 the next morning.
      freeTimes: [{ startMs: Date.parse('2026-12-11T18:00:00Z'), endMs: Date.parse('2026-12-12T02:00:00Z') }],
      badWeather: [],
      where: { latitude: 51.6565, longitude: -0.3963 },
      budgetCents: 2000,
      company: null,
      transport: 'public_transport',
    });
  });

  test('a request with no city is refused: Whim never assumes one', () => {
    assert.throws(() => readRequestInputs({}, NOW), /needs a city/);
    assert.throws(() => readRequestInputs({}, NOW, { city: 'paris' }), /needs a city/);
  });

  test('after midnight the default slot ends at the coming 02:00', () => {
    // 01:00 on Saturday in San Francisco.
    const out = read({}, new Date('2026-12-12T09:00:00Z'));
    assert.deepEqual(out.value.freeTimes, [{ startMs: Date.parse('2026-12-12T09:00:00Z'), endMs: Date.parse('2026-12-12T10:00:00Z') }]);
    assert.equal(out.value.localDay, '2026-12-12');
  });

  test('a time zone sets the local day and the end of the default slot', () => {
    const out = read({ time_zone: 'Europe/London' });
    assert.equal(out.value.timeZone, 'Europe/London');
    assert.equal(out.value.localDay, '2026-12-11');
    // 02:00 in London on 12 December is 02:00 UTC.
    assert.equal(out.value.freeTimes[0].endMs, Date.parse('2026-12-12T02:00:00Z'));
  });

  test('null counts as absent for every input', () => {
    const out = read({ when: null, bad_weather: null, time_zone: null, where: null, budget: null, company: null, transport: null });
    assert.deepEqual(out, read({}));
  });
});

describe('free times', () => {
  test('times with an offset or Z are read as moments, sorted, and a started one counts from now', () => {
    const out = read({
      when: [
        { start: '2026-12-12T19:00:00-08:00', end: '2026-12-12T23:00:00-08:00' },
        { start: '2026-12-11T09:00:00-08:00', end: '2026-12-11T12:30:00-08:00' },
        { start: '2026-12-13T18:00Z', end: '2026-12-13T21:00:00.500Z' },
      ],
    });
    assert.equal(out.ok, true);
    assert.deepEqual(out.value.freeTimes, [
      { startMs: Date.parse('2026-12-11T18:00:00Z'), endMs: Date.parse('2026-12-11T20:30:00Z') },
      { startMs: Date.parse('2026-12-13T03:00:00Z'), endMs: Date.parse('2026-12-13T07:00:00Z') },
      { startMs: Date.parse('2026-12-13T18:00:00Z'), endMs: Date.parse('2026-12-13T21:00:00Z') },
    ]);
  });

  test('60 free times are accepted and 61 are refused', () => {
    const item = { start: '2026-12-12T19:00:00-08:00', end: '2026-12-12T23:00:00-08:00' };
    assert.equal(read({ when: Array(60).fill(item) }).ok, true);
    assert.equal(errorOf({ when: Array(61).fill(item) }), INPUT_ERRORS.when);
  });

  test('a free time lasts at most 7 days and ends at most 365 days from now', () => {
    assert.equal(read({ when: [{ start: '2026-12-12T10:00:00-08:00', end: '2026-12-19T10:00:00-08:00' }] }).ok, true);
    assert.equal(
      errorOf({ when: [SAT, { start: '2026-12-12T10:00:00-08:00', end: '2026-12-20T10:00:00-08:00' }] }),
      'Invalid when: free time 2 lasts more than 7 days.',
    );
    assert.equal(
      errorOf({ when: [{ start: '2998-12-31T20:00:00Z', end: '2999-01-01T00:00:00Z' }] }),
      'Invalid when: free time 1 ends more than 365 days from now.',
    );
    assert.equal(read({ when: [{ start: '2027-12-10T10:00:00-08:00', end: '2027-12-11T09:00:00-08:00' }] }).ok, true);
  });

  test('a bad list gets a clear error', () => {
    for (const when of ['tonight', [], {}, [null], ['2026-12-12T19:00:00-08:00']]) assert.equal(errorOf({ when }), INPUT_ERRORS.when, JSON.stringify(when));
    const needs = 'Invalid when: free time 1 needs a start and an end in ISO 8601 with an offset, for example 2026-12-12T19:00:00+01:00.';
    for (const item of [
      { start: '2026-12-12T19:00:00', end: '2026-12-12T23:00:00' },
      { start: '2026-12-12T19:00:00-08:00' },
      { start: '2026-02-30T19:00:00-08:00', end: '2026-03-01T19:00:00-08:00' },
      { start: '2026-12-12T24:00:00-08:00', end: '2026-12-12T23:00:00-08:00' },
      { start: 1765594800000, end: 1765609200000 },
    ])
      assert.equal(errorOf({ when: [item] }), needs, JSON.stringify(item));
    assert.equal(
      errorOf({ when: [{ start: '2026-12-12T19:00:00-08:00', end: '2026-12-12T23:00:00-08:00' }, { start: '2026-12-12T23:00:00-08:00', end: '2026-12-12T19:00:00-08:00' }] }),
      'Invalid when: free time 2 ends before it starts.',
    );
  });

  test('a free time that has ended is left out, and only a list with none left is refused', () => {
    const ended = { start: '2026-12-10T19:00:00-08:00', end: '2026-12-10T23:00:00-08:00' };
    const out = read({ when: [ended, SAT, ended] });
    assert.equal(out.ok, true);
    assert.deepEqual(out.value.freeTimes, read({ when: [SAT] }).value.freeTimes);
    assert.equal(errorOf({ when: [ended] }), 'Invalid when: every free time has already ended.');
    assert.equal(errorOf({ when: [ended, ended] }), 'Invalid when: every free time has already ended.');
    // The rest of the list is still checked, and an error names the place in the list the caller sent.
    assert.equal(errorOf({ when: [ended, { start: SAT.end, end: SAT.start }] }), 'Invalid when: free time 2 ends before it starts.');
  });
});

describe('bad weather', () => {
  const moments = (args) => read(args).value.badWeather.map((b) => [new Date(b.startMs).toISOString(), new Date(b.endMs).toISOString()]);
  const span = (start, end) => ({ start: `2026-12-12T${start}:00-08:00`, end: `2026-12-12T${end}:00-08:00` });

  test('the times are read as moments, in order, and those that overlap or touch become one', () => {
    assert.deepEqual(moments({ bad_weather: [span('15:00', '16:00'), span('09:00', '11:00'), span('10:00', '10:30'), span('11:00', '12:00')] }), [
      ['2026-12-12T17:00:00.000Z', '2026-12-12T20:00:00.000Z'],
      ['2026-12-12T23:00:00.000Z', '2026-12-13T00:00:00.000Z'],
    ]);
  });

  test('an empty list is accepted, and a time that has ended is left out, also when it is the only one', () => {
    const ended = { start: '2026-12-10T19:00:00-08:00', end: '2026-12-10T23:00:00-08:00' };
    assert.deepEqual(moments({ bad_weather: [] }), []);
    assert.deepEqual(moments({ bad_weather: [ended] }), []);
    assert.equal(moments({ bad_weather: [ended, span('09:00', '11:00')] }).length, 1);
  });

  test('it does not touch the free times, and may lie outside them', () => {
    const out = read({ when: [SAT], bad_weather: [span('09:00', '11:00')] });
    assert.deepEqual(out.value.freeTimes, read({ when: [SAT] }).value.freeTimes);
    assert.equal(out.value.badWeather.length, 1);
  });

  test('a bad value gets a clear error under its own name', () => {
    assert.equal(read({ bad_weather: Array(30).fill(SAT) }).ok, true);
    for (const bad of ['rain', true, {}, [null], ['2026-12-12T19:00:00-08:00'], Array(31).fill(SAT)])
      assert.equal(errorOf({ bad_weather: bad }), INPUT_ERRORS.badWeather, JSON.stringify(bad).slice(0, 60));
    assert.match(INPUT_ERRORS.badWeather, /^Invalid bad_weather: send a list of 0 to 30 times, .*, or leave it out\.$/);
    assert.equal(
      errorOf({ bad_weather: [SAT, { start: '2026-12-12T19:00:00', end: '2026-12-12T23:00:00' }] }),
      'Invalid bad_weather: time 2 needs a start and an end in ISO 8601 with an offset, for example 2026-12-12T19:00:00+01:00.',
    );
    assert.equal(errorOf({ bad_weather: [{ start: SAT.end, end: SAT.start }] }), 'Invalid bad_weather: time 1 ends before it starts.');
    assert.equal(
      errorOf({ bad_weather: [{ start: '2026-12-12T10:00:00-08:00', end: '2026-12-20T10:00:00-08:00' }] }),
      'Invalid bad_weather: time 1 lasts more than 7 days.',
    );
    assert.equal(
      errorOf({ bad_weather: [{ start: '2998-12-31T20:00:00Z', end: '2999-01-01T00:00:00Z' }] }),
      'Invalid bad_weather: time 1 ends more than 365 days from now.',
    );
  });
});

describe('the other inputs', () => {
  test('good values are read', () => {
    const out = read({ where: { latitude: 37.7599, longitude: -122.4148 }, budget: 19.99, company: 'alone', transport: 'walk', time_zone: 'America/New_York' });
    assert.deepEqual(
      [out.value.where, out.value.budgetCents, out.value.company, out.value.transport],
      [{ latitude: 37.7599, longitude: -122.4148 }, 1999, 'alone', 'walk'],
    );
    assert.equal(read({ budget: 0 }).value.budgetCents, 0);
  });

  test('a bad value gets a clear error', () => {
    for (const where of ['Mission', { latitude: 91, longitude: 0 }, { latitude: 37.7 }, { latitude: '37.7', longitude: '-122.4' }, [37.7, -122.4]])
      assert.equal(errorOf({ where }), INPUT_ERRORS.where, JSON.stringify(where));
    for (const budget of [-1, '20', 100001, Number.NaN, true]) assert.equal(errorOf({ budget }), INPUT_ERRORS.budget, String(budget));
    for (const company of ['friends', true, 1]) assert.equal(errorOf({ company }), INPUT_ERRORS.company);
    for (const transport of ['train', 'Walk', '__proto__']) assert.equal(errorOf({ transport }), INPUT_ERRORS.transport);
    for (const time_zone of ['Mars/Olympus', '', 5, 'x'.repeat(65)]) assert.equal(errorOf({ time_zone }), INPUT_ERRORS.timeZone);
  });

  test('the error texts name the allowed values', () => {
    assert.equal(INPUT_ERRORS.company, "Invalid company: use 'alone' or 'with_others', or leave it out.");
    assert.equal(INPUT_ERRORS.transport, "Invalid transport: use 'walk', 'bike', 'public_transport' or 'car', or leave it out.");
  });
});
