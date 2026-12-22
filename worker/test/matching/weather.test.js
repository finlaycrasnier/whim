// The weather filter: outdoor activities and the bad_weather input. The tests insert their own rows into an empty
// in-memory database with the real migrations. inputs.test.js covers how the input is read, and
// request-inputs.test.js covers it through the tool.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { pickActivity, readRequestInputs, FILTERS, NOTHING_PASSED } from '../../src/matching/index.js';
import { SEND_NOTICE_MINUTES } from '../../src/matching/provisional.js';
import { FakeD1, sqliteAvailable } from '../support/fake-d1.js';
import { addActivity, addHours, addSession, CENTRE } from '../support/activities.js';

const skip = sqliteAvailable ? false : 'node:sqlite is not available in this Node version';

// Friday 11 December 2026, 10:00 in San Francisco (UTC-8). Every clock time below is that day, in San Francisco.
const NOW = new Date('2026-12-11T18:00:00Z');
const at = (clock) => `2026-12-11T${clock}:00-08:00`;
const ms = (clock) => Date.parse(at(clock));
const utc = (clock) => new Date(at(clock)).toISOString().replace('.000Z', 'Z');
const free = (start, end) => ({ start: at(start), end: at(end) });
const rain = free;
// At the venue, on foot: no travel time.
const HERE = { where: CENTRE, transport: 'walk' };

async function pick(d1, when, bad_weather, { reason = 'asked' } = {}) {
  const read = readRequestInputs({ when: [when].flat(), bad_weather, ...HERE }, NOW, { city: 'san_francisco' });
  assert.equal(read.ok, true, read.error);
  return pickActivity(d1, { personId: null, reason, inputs: read.value, now: NOW });
}

const removedBy = (out) => Object.entries(out.counts.removed).filter(([, n]) => n > 0);
const slot = (out) => [out.pick.slotStartsAt, out.pick.slotEndsAt];
// One activity in an empty database. A visit takes 60 minutes unless fields say otherwise.
function only(fields = {}, session = null) {
  const d1 = new FakeD1();
  const a = addActivity(d1, { setting: 'outdoors', sentiment_mark: 5, ...(session ? { hours_kind: null } : {}), ...fields });
  if (session) addSession(d1, a.id, session);
  return d1;
}
const event = (start, end, fields = {}) => only(fields, { starts_at: utc(start), ends_at: end === null ? null : utc(end) });

describe('the weather filter: which activities it tests', { skip }, () => {
  const ALL_DAY = [rain('00:00', '23:59')];

  test('it has its own count, after fits_slot and before send_by', () => {
    assert.deepEqual(FILTERS.slice(-3), ['fits_slot', 'weather', 'send_by']);
  });

  test('only an outdoor activity is removed: indoors, both and no mark pass', async () => {
    const d1 = new FakeD1();
    for (const setting of ['outdoors', 'indoors', 'both', null]) addActivity(d1, { setting });
    const out = await pick(d1, free('12:00', '16:00'), ALL_DAY);
    assert.equal(out.counts.passed, 3);
    assert.deepEqual(removedBy(out), [['weather', 1]]);
    assert.notEqual(out.pick.activity.setting, 'outdoors');
  });

  test('an empty list, null and no list pass everything, and change no time', async () => {
    for (const list of [undefined, null, []]) {
      const out = await pick(only(), free('12:00', '16:00'), list);
      assert.deepEqual(removedBy(out), []);
      assert.deepEqual(slot(out), [utc('12:00'), utc('16:00')]);
    }
  });

  test('a visit between the listed times passes', async () => {
    const out = await pick(only(), free('12:00', '16:00'), [rain('08:00', '11:00'), rain('18:00', '20:00')]);
    assert.deepEqual(slot(out), [utc('12:00'), utc('16:00')]);
  });

  test('bad weather today removes the event today and leaves the one next week, with free times on both days', async () => {
    const d1 = new FakeD1();
    const today = addActivity(d1, { setting: 'outdoors', hours_kind: null, sentiment_mark: 5 });
    addSession(d1, today.id, { starts_at: utc('14:00'), ends_at: utc('15:00') });
    const nextWeek = addActivity(d1, { setting: 'outdoors', hours_kind: null, sentiment_mark: 3 });
    addSession(d1, nextWeek.id, { starts_at: '2026-12-18T22:00:00Z', ends_at: '2026-12-18T23:00:00Z' });
    const when = [free('12:00', '18:00'), { start: '2026-12-18T12:00:00-08:00', end: '2026-12-18T18:00:00-08:00' }];
    const out = await pick(d1, when, ALL_DAY);
    assert.deepEqual(removedBy(out), [['weather', 1]]);
    assert.equal(out.pick.activity.public_id, nextWeek.public_id);
    assert.deepEqual(slot(out), ['2026-12-18T22:00:00Z', '2026-12-18T23:00:00Z']);
    // With no bad weather both pass, and the higher mark wins.
    assert.equal((await pick(d1, when, [])).pick.activity.public_id, today.public_id);
  });

  test('an outdoor event later than every listed time passes', async () => {
    const out = await pick(event('17:00', '18:00'), free('12:00', '20:00'), [rain('12:00', '13:00'), rain('14:00', '16:00')]);
    assert.deepEqual(removedBy(out), []);
    assert.deepEqual(slot(out), [utc('17:00'), utc('18:00')]);
  });

  test('when bad weather removes everything, the answer is the usual nothing', async () => {
    const out = await pick(only(), free('12:00', '16:00'), ALL_DAY);
    assert.deepEqual([out.pick, out.result, out.resultReason], [null, 'nothing', NOTHING_PASSED]);
  });
});

describe('the weather filter: a session with a set start', { skip }, () => {
  test('it is removed when bad weather overlaps any part of it, though the venue set the time', async () => {
    for (const span of [rain('13:00', '14:01'), rain('15:59', '18:00'), rain('14:30', '15:00'), rain('12:00', '18:00')]) {
      const out = await pick(event('14:00', '16:00'), free('12:00', '18:00'), [span]);
      assert.deepEqual(removedBy(out), [['weather', 1]]);
    }
  });

  test('it passes when bad weather ends at its start or starts at its end', async () => {
    const out = await pick(event('14:00', '16:00'), free('12:00', '18:00'), [rain('12:00', '14:00'), rain('16:00', '18:00')]);
    assert.deepEqual(slot(out), [utc('14:00'), utc('16:00')]);
  });

  test('a session with no known end is tested over its visit length', async () => {
    const start = event('14:00', null, { duration_min_minutes: 90 });
    assert.deepEqual(removedBy(await pick(start, free('12:00', '18:00'), [rain('15:00', '16:00')])), [['weather', 1]]);
    assert.equal((await pick(start, free('12:00', '18:00'), [rain('15:30', '16:00')])).counts.passed, 1);
  });

  test('a later clear session of the same activity is picked', async () => {
    const d1 = new FakeD1();
    const a = addActivity(d1, { setting: 'outdoors', hours_kind: null });
    addSession(d1, a.id, { starts_at: utc('12:00'), ends_at: utc('13:00') });
    addSession(d1, a.id, { starts_at: utc('15:00'), ends_at: utc('16:00') });
    const out = await pick(d1, free('11:00', '18:00'), [rain('11:00', '14:00')]);
    assert.deepEqual(slot(out), [utc('15:00'), utc('16:00')]);
    assert.equal(out.pick.session.startsAt, utc('15:00'));
  });
});

describe('the weather filter: a window', { skip }, () => {
  test('the visit moves to after the bad weather', async () => {
    const out = await pick(only(), free('12:00', '18:00'), [rain('11:00', '14:00')]);
    assert.deepEqual(slot(out), [utc('14:00'), utc('18:00')]);
  });

  test('the visit ends before bad weather that comes later', async () => {
    const out = await pick(only(), free('12:00', '18:00'), [rain('15:00', '20:00')]);
    assert.deepEqual(slot(out), [utc('12:00'), utc('15:00')]);
  });

  test('a clear part that is too short is skipped, and one that just fits is used', async () => {
    const spans = [rain('12:59', '14:00'), rain('15:00', '18:00')];
    const out = await pick(only(), free('12:00', '18:00'), spans);
    assert.deepEqual(slot(out), [utc('14:00'), utc('15:00')]);
  });

  test('a window with no clear part long enough is removed', async () => {
    const out = await pick(only({ duration_min_minutes: 90 }), free('12:00', '18:00'), [rain('13:00', '14:00'), rain('15:00', '17:00')]);
    assert.deepEqual(removedBy(out), [['weather', 1]]);
  });

  test('listed times in any order that overlap, touch or repeat count as one', async () => {
    const spans = [rain('14:00', '15:00'), rain('12:00', '14:30'), rain('12:30', '13:00'), rain('15:00', '16:00'), rain('12:00', '14:30')];
    const out = await pick(only(), free('12:00', '18:00'), spans);
    assert.deepEqual(slot(out), [utc('16:00'), utc('18:00')]);
  });

  test('stated opening hours and a drop-in session are cut too', async () => {
    const hours = new FakeD1();
    addHours(hours, addActivity(hours, { setting: 'outdoors', hours_kind: 'listed' }).id, ['fri'], '11:00', '17:00');
    const dropIn = event('11:00', '17:00', { fixed_start: 0 });
    for (const d1 of [hours, dropIn]) {
      const out = await pick(d1, free('12:00', '18:00'), [rain('12:00', '15:30')]);
      assert.deepEqual(slot(out), [utc('15:30'), utc('17:00')]);
    }
  });

  test('daylight and bad weather cut the same window', async () => {
    // Sunset in San Francisco on 11 December is about 16:51.
    const trail = { after_dark: 'daylight_only' };
    const out = await pick(only(trail), free('12:00', '21:00'), [rain('12:00', '15:00')]);
    assert.equal(out.pick.slotStartsAt, utc('15:00'));
    assert.match(out.pick.slotEndsAt, /^2026-12-12T00:5\d:\d\dZ$/);
    // From 16:00 there is less than an hour of light, and the clear evening does not count.
    assert.deepEqual(removedBy(await pick(only(trail), free('12:00', '21:00'), [rain('12:00', '16:00')])), [['weather', 1]]);
    // The same weather leaves an activity with no daylight mark its evening.
    assert.deepEqual(slot(await pick(only(), free('12:00', '21:00'), [rain('12:00', '16:00')])), [utc('16:00'), utc('21:00')]);
  });
});

describe('the weather filter: a daily check', { skip }, () => {
  test('the send-by time comes from the last start before the bad weather', async () => {
    const notice = SEND_NOTICE_MINUTES * 60_000;
    const text = (t) => new Date(t).toISOString().replace('.000Z', 'Z');
    const dry = await pick(only(), free('12:00', '20:00'), [], { reason: 'daily' });
    assert.equal(dry.pick.sendByAt, text(ms('19:00') - notice));
    const wet = await pick(only(), free('12:00', '20:00'), [rain('15:00', '20:00')], { reason: 'daily' });
    assert.deepEqual(slot(wet), [utc('12:00'), utc('15:00')]);
    assert.equal(wet.pick.sendByAt, text(ms('14:00') - notice));
  });

  test('a clear part whose send-by time is past gives way to a later one, and alone counts under send_by', async () => {
    // At 10:00 the only start in the first clear part is 10:00, too late to send with notice.
    const later = await pick(only(), free('10:00', '20:00'), [rain('11:00', '15:00')], { reason: 'daily' });
    assert.deepEqual(slot(later), [utc('15:00'), utc('20:00')]);
    const none = await pick(only(), free('10:00', '20:00'), [rain('11:00', '20:00')], { reason: 'daily' });
    assert.deepEqual(removedBy(none), [['send_by', 1]]);
  });
});
