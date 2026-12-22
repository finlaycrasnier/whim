// Each filter of matching, with the case that passes, the case that removes, and the case of a missing fact.
// The tests insert their own rows into an empty in-memory database that runs the real migration.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { pickActivity, readRequestInputs, FILTERS, NOTHING_PASSED } from '../../src/matching/index.js';
import { FakeD1, sqliteAvailable } from '../support/fake-d1.js';
import { addActivity, addClosedDate, addHours, addSession, CENTRE } from '../support/activities.js';

const skip = sqliteAvailable ? false : 'node:sqlite is not available in this Node version';

// Friday 11 December 2026, 10:00 in San Francisco.
const NOW = new Date('2026-12-11T18:00:00Z');
// San Francisco is UTC-8 in December.
const at = (local) => `${local}-08:00`;
const utc = (local) => new Date(at(local)).toISOString().replace('.000Z', 'Z');
const free = (start, end) => ({ start: at(start), end: at(end) });
// Saturday 12 December, 19:00 to 23:00.
const SAT_EVENING = free('2026-12-12T19:00:00', '2026-12-12T23:00:00');
// At the venue, on foot: no travel time.
const HERE = { where: CENTRE, transport: 'walk' };

async function pick(d1, args = {}, { personId = null, reason = 'asked', now = NOW } = {}) {
  const read = readRequestInputs(args, now, { city: 'san_francisco' });
  assert.equal(read.ok, true, read.error);
  return pickActivity(d1, { personId, reason, inputs: read.value, now });
}

const removedBy = (out) => Object.entries(out.counts.removed).filter(([, n]) => n > 0);
const picked = (out) => (out.pick ? out.pick.activity.public_id : null);

describe('scope and the facts needed to recommend', { skip }, () => {
  test('a complete activity passes, and each missing needed fact removes it', async () => {
    const d1 = new FakeD1();
    const ok = addActivity(d1);
    addActivity(d1, { title: null });
    addActivity(d1, { place_name: '  ' });
    addActivity(d1, { link: null });
    addActivity(d1, { latitude: null, longitude: null });
    // No time at all: no session, no opening hours and not always open.
    addActivity(d1, { hours_kind: 'unknown' });
    const out = await pick(d1, { when: [SAT_EVENING], ...HERE });
    assert.equal(picked(out), ok.public_id);
    assert.deepEqual(removedBy(out), [['needed_facts', 5]]);
    assert.deepEqual(out.counts, { considered: 6, removed: { ...out.counts.removed }, passed: 1 });
  });

  test('a link that is not an http: or https: URL counts as no link, and an http: link passes', async () => {
    const d1 = new FakeD1();
    const plain = addActivity(d1, { link: 'http://example.com/old-site', sentiment_mark: 3 });
    for (const link of ['javascript:alert(1)', 'data:text/html,hi', 'mailto:a@example.com', 'not a url', 'ftp://example.com/x'])
      addActivity(d1, { link, sentiment_mark: 5 });
    const out = await pick(d1, { when: [SAT_EVENING], ...HERE });
    assert.equal(picked(out), plain.public_id);
    assert.deepEqual(removedBy(out), [['needed_facts', 5]]);
    assert.equal(out.counts.passed, 1);
    assert.equal(out.counts.considered, 6);
  });

  test('another city and a merged activity are not considered at all', async () => {
    const d1 = new FakeD1();
    const ok = addActivity(d1);
    addActivity(d1, { city: 'watford' });
    addActivity(d1, { merged_into_id: ok.id });
    const out = await pick(d1, { when: [SAT_EVENING], ...HERE });
    assert.equal(out.counts.considered, 1);
    assert.equal(picked(out), ok.public_id);
  });

  test('the counts list every filter, and removed plus passed equals considered', async () => {
    const d1 = new FakeD1();
    addActivity(d1);
    addActivity(d1, { status: 'sold_out' });
    addActivity(d1, { title: null });
    const out = await pick(d1, { when: [SAT_EVENING], ...HERE });
    assert.deepEqual(Object.keys(out.counts.removed), FILTERS);
    const total = Object.values(out.counts.removed).reduce((a, b) => a + b, 0) + out.counts.passed;
    assert.equal(total, out.counts.considered);
  });
});

describe('availability: status and sessions', { skip }, () => {
  test('a live activity passes, an unknown status passes, and sold out, cancelled, postponed and ended are removed', async () => {
    const d1 = new FakeD1();
    addActivity(d1, { status: 'live' });
    addActivity(d1, { status: null });
    for (const status of ['sold_out', 'cancelled', 'postponed', 'ended']) addActivity(d1, { status });
    const out = await pick(d1, { when: [SAT_EVENING], ...HERE });
    assert.equal(out.counts.passed, 2);
    assert.deepEqual(removedBy(out), [['availability', 4]]);
  });

  test('an activity the collector held back is removed as not available, and is picked again once released', async () => {
    const d1 = new FakeD1();
    const held = addActivity(d1, { sentiment_mark: 5 });
    const other = addActivity(d1, { sentiment_mark: 2 });
    d1.db.prepare('UPDATE activities SET held_on = ? WHERE id = ?').run('2026-12-10', held.id);
    const out = await pick(d1, { when: [SAT_EVENING], ...HERE });
    assert.equal(picked(out), other.public_id);
    assert.deepEqual(removedBy(out), [['availability', 1]]);
    d1.db.prepare('UPDATE activities SET held_on = NULL WHERE id = ?').run(held.id);
    const again = await pick(d1, { when: [SAT_EVENING], ...HERE });
    assert.deepEqual(removedBy(again), []);
    assert.equal(again.counts.passed, 2);
  });

  test('a dated activity needs a live session that is not past and starts in the slot', async () => {
    const d1 = new FakeD1();
    const event = (session) => {
      const a = addActivity(d1, { hours_kind: null });
      addSession(d1, a.id, session);
      return a;
    };
    const inSlot = event({ starts_at: utc('2026-12-12T20:00:00'), ends_at: utc('2026-12-12T21:00:00') });
    const unknownStatus = event({ starts_at: utc('2026-12-12T20:00:00'), status: null });
    event({ starts_at: utc('2026-12-12T17:00:00'), ends_at: utc('2026-12-12T18:00:00') }); // before the slot
    event({ starts_at: utc('2026-12-13T20:00:00'), ends_at: utc('2026-12-13T21:00:00') }); // the next day
    event({ starts_at: utc('2026-12-12T20:00:00'), status: 'cancelled' });
    event({ starts_at: utc('2026-12-12T20:00:00'), status: 'sold_out' });
    event({ starts_at: utc('2026-12-12T20:00:00'), is_past: 1 });
    const out = await pick(d1, { when: [SAT_EVENING], ...HERE });
    assert.equal(out.counts.passed, 2);
    assert.deepEqual(removedBy(out), [['availability', 5]]);
    assert.ok([inSlot.public_id, unknownStatus.public_id].includes(picked(out)));
  });

  test('a session that already started is removed, and a drop-in session that is still on passes', async () => {
    const d1 = new FakeD1();
    const started = addActivity(d1, { hours_kind: null });
    addSession(d1, started.id, { starts_at: utc('2026-12-11T09:00:00'), ends_at: utc('2026-12-11T12:00:00') });
    const dropIn = addActivity(d1, { hours_kind: null, fixed_start: 0 });
    addSession(d1, dropIn.id, { starts_at: utc('2026-12-11T09:00:00'), ends_at: utc('2026-12-11T14:00:00') });
    const out = await pick(d1, { when: [free('2026-12-11T10:00:00', '2026-12-11T13:00:00')], ...HERE });
    assert.equal(picked(out), dropIn.public_id);
    assert.equal(out.counts.removed.availability, 1);
    // The drop-in shows its own session times, and the slot is the part of the free time the visit can use.
    assert.deepEqual(out.pick.session, { id: out.pick.session.id, startsAt: utc('2026-12-11T09:00:00'), endsAt: utc('2026-12-11T14:00:00'), startOn: null });
    assert.deepEqual([out.pick.slotStartsAt, out.pick.slotEndsAt], [utc('2026-12-11T10:00:00'), utc('2026-12-11T13:00:00')]);
  });

  test('the earliest session that works is chosen', async () => {
    const d1 = new FakeD1();
    const a = addActivity(d1, { hours_kind: null });
    addSession(d1, a.id, { starts_at: utc('2026-12-12T21:00:00') });
    addSession(d1, a.id, { starts_at: utc('2026-12-12T19:30:00') });
    const out = await pick(d1, { when: [SAT_EVENING], ...HERE });
    assert.equal(out.pick.session.startsAt, utc('2026-12-12T19:30:00'));
    assert.equal(out.pick.session.endsAt, null);
  });
});

describe('availability: opening hours', { skip }, () => {
  test('open in the slot passes, and a weekday it is not open is removed', async () => {
    const d1 = new FakeD1();
    const sat = addActivity(d1, { hours_kind: 'listed' });
    addHours(d1, sat.id, ['sat'], '10:00', '22:00');
    const sun = addActivity(d1, { hours_kind: 'listed' });
    addHours(d1, sun.id, ['sun'], '10:00', '22:00');
    const out = await pick(d1, { when: [SAT_EVENING], ...HERE });
    assert.equal(picked(out), sat.public_id);
    assert.deepEqual(removedBy(out), [['availability', 1]]);
    // The visit runs from the start of the free time to closing time.
    assert.equal(out.pick.session, null);
    assert.deepEqual([out.pick.slotStartsAt, out.pick.slotEndsAt], [utc('2026-12-12T19:00:00'), utc('2026-12-12T22:00:00')]);
  });

  test('a closed date removes it, and the end date of a standing activity removes it after that date', async () => {
    const d1 = new FakeD1();
    const closed = addActivity(d1, { hours_kind: 'listed' });
    addHours(d1, closed.id, ['sat'], '10:00', '22:00');
    addClosedDate(d1, closed.id, '2026-12-12');
    const ended = addActivity(d1, { hours_kind: 'listed', ends_on: '2026-12-11' });
    addHours(d1, ended.id, ['sat'], '10:00', '22:00');
    const out = await pick(d1, { when: [SAT_EVENING], ...HERE });
    assert.equal(out.pick, null);
    assert.equal(out.resultReason, NOTHING_PASSED);
    assert.deepEqual(removedBy(out), [['availability', 2]]);
  });

  test('hours that run past midnight fit a slot that crosses midnight', async () => {
    const d1 = new FakeD1();
    const late = addActivity(d1, { hours_kind: 'listed' });
    addHours(d1, late.id, ['sat'], '20:00', '02:00');
    const out = await pick(d1, { when: [free('2026-12-12T23:00:00', '2026-12-13T01:30:00')], ...HERE });
    assert.equal(picked(out), late.public_id);
    assert.deepEqual([out.pick.slotStartsAt, out.pick.slotEndsAt], [utc('2026-12-12T23:00:00'), utc('2026-12-13T01:30:00')]);
  });

  test('a session after midnight in a slot that crosses midnight passes', async () => {
    const d1 = new FakeD1();
    const a = addActivity(d1, { hours_kind: null });
    addSession(d1, a.id, { starts_at: utc('2026-12-13T00:15:00'), ends_at: utc('2026-12-13T01:00:00') });
    const out = await pick(d1, { when: [free('2026-12-12T23:00:00', '2026-12-13T01:30:00')], ...HERE });
    assert.equal(picked(out), a.public_id);
  });

  test('a day listed with no times counts as open that day (a missing fact passes), and always open passes', async () => {
    const d1 = new FakeD1();
    const untimed = addActivity(d1, { hours_kind: 'unknown', sentiment_mark: 5 });
    addHours(d1, untimed.id, ['sat'], null, null);
    addActivity(d1, { hours_kind: 'always_open', sentiment_mark: 3 });
    const out = await pick(d1, { when: [SAT_EVENING], ...HERE });
    assert.equal(out.counts.passed, 2);
    assert.equal(picked(out), untimed.public_id);
  });
});

describe('fits the slot', { skip }, () => {
  test('travel there, the shortest duration and travel back must fit in the free time', async () => {
    const d1 = new FakeD1();
    // About 3.3 km from the city centre: 3.3 x 1.3 / 15 km/h is 17 minutes, plus a 10 minute wait: 27 each way.
    const far = { latitude: 37.7599, longitude: -122.4148 };
    const short = addActivity(d1, { ...far, duration_min_minutes: 30 });
    addActivity(d1, { ...far, duration_min_minutes: 90 });
    const out = await pick(d1, { when: [free('2026-12-11T12:00:00', '2026-12-11T13:30:00')] });
    assert.equal(picked(out), short.public_id);
    assert.deepEqual(removedBy(out), [['fits_slot', 1]]);
    assert.equal(out.pick.travelMinutes, 27);
    // The visit window starts after the trip there and ends in time for the trip back.
    assert.deepEqual([out.pick.slotStartsAt, out.pick.slotEndsAt], [utc('2026-12-11T12:27:00'), utc('2026-12-11T13:03:00')]);
  });

  test('a session must start after the person can arrive', async () => {
    const d1 = new FakeD1();
    const a = addActivity(d1, { hours_kind: null });
    addSession(d1, a.id, { starts_at: utc('2026-12-12T19:05:00'), ends_at: utc('2026-12-12T20:00:00') });
    // By public transport from the centre to the centre: a 10 minute wait each way.
    const out = await pick(d1, { when: [SAT_EVENING] });
    assert.equal(out.pick, null);
    assert.deepEqual(removedBy(out), [['fits_slot', 1]]);
    assert.equal(picked(await pick(d1, { when: [SAT_EVENING], ...HERE })), a.public_id);
  });

  test('a session that starts inside the slot and ends after it is removed', async () => {
    const d1 = new FakeD1();
    const a = addActivity(d1, { hours_kind: null });
    addSession(d1, a.id, { starts_at: utc('2026-12-12T22:00:00'), ends_at: utc('2026-12-12T23:30:00') });
    const out = await pick(d1, { when: [SAT_EVENING], ...HERE });
    assert.equal(out.pick, null);
    assert.deepEqual(removedBy(out), [['fits_slot', 1]]);
  });

  test('a session with no end uses the shortest duration, and with no duration the normal length for its kind', async () => {
    const d1 = new FakeD1();
    const at2130 = utc('2026-12-12T21:30:00');
    // 21:30 plus 60 minutes ends at 22:30, inside the slot.
    const withDuration = addActivity(d1, { hours_kind: null, duration_min_minutes: 60, sentiment_mark: 3 });
    addSession(d1, withDuration.id, { starts_at: at2130 });
    // 21:30 plus the normal 150 minutes of a live show ends at 00:00, after the slot.
    const show = addActivity(d1, { hours_kind: null, duration_min_minutes: null, kind: 'live_shows', sentiment_mark: 5 });
    addSession(d1, show.id, { starts_at: at2130 });
    const out = await pick(d1, { when: [SAT_EVENING], ...HERE });
    assert.equal(picked(out), withDuration.public_id);
    assert.deepEqual(removedBy(out), [['fits_slot', 1]]);
  });

  test('a one-hour slot fits a short visit and not a long one', async () => {
    const d1 = new FakeD1();
    addActivity(d1, { duration_min_minutes: 90 });
    const out = await pick(d1, { when: [free('2026-12-11T19:00:00', '2026-12-11T20:00:00')], ...HERE });
    assert.equal(out.pick, null);
    assert.deepEqual(removedBy(out), [['fits_slot', 1]]);
  });
});

describe('cost', { skip }, () => {
  test('with a budget, a price above it is removed, and a price at it or unknown passes', async () => {
    const d1 = new FakeD1();
    addActivity(d1, { price_amount: 2500 });
    addActivity(d1, { price_amount: 2000 });
    addActivity(d1, { price_amount: null });
    const out = await pick(d1, { when: [SAT_EVENING], budget: 20, ...HERE });
    assert.equal(out.counts.passed, 2);
    assert.deepEqual(removedBy(out), [['cost', 1]]);
  });

  test('a budget of 0 keeps free and unknown prices', async () => {
    const d1 = new FakeD1();
    addActivity(d1, { price_amount: 0 });
    addActivity(d1, { price_amount: null });
    addActivity(d1, { price_amount: 100 });
    const out = await pick(d1, { when: [SAT_EVENING], budget: 0, ...HERE });
    assert.equal(out.counts.passed, 2);
  });

  test('with no budget, cost removes nothing', async () => {
    const d1 = new FakeD1();
    addActivity(d1, { price_amount: 50000 });
    const out = await pick(d1, { when: [SAT_EVENING], ...HERE });
    assert.equal(out.counts.passed, 1);
    assert.equal(out.counts.removed.cost, 0);
  });
});

describe('company', { skip }, () => {
  test('alone removes an activity that needs company; with others, or no input, passes it', async () => {
    const d1 = new FakeD1();
    addActivity(d1, { company: 'needs_company' });
    addActivity(d1, { company: 'better_with_company' });
    addActivity(d1, { company: null });
    const alone = await pick(d1, { when: [SAT_EVENING], company: 'alone', ...HERE });
    assert.equal(alone.counts.passed, 2);
    assert.deepEqual(removedBy(alone), [['company', 1]]);
    for (const args of [{ company: 'with_others' }, {}]) {
      const out = await pick(d1, { when: [SAT_EVENING], ...HERE, ...args });
      assert.equal(out.counts.passed, 3, JSON.stringify(args));
    }
  });
});

// A session for one gender passes while Whim does not hold the person's gender, and the pick names the question
// (design, "Questions after connect"; test/matching/facts.test.js covers it). A group that is not a gender fails.
describe('eligibility: sessions and hours for one group', { skip }, () => {
  test('a session for a group that is not a gender fails', async () => {
    const d1 = new FakeD1();
    const a = addActivity(d1, { hours_kind: null });
    addSession(d1, a.id, { starts_at: utc('2026-12-12T20:00:00'), for_group: 'members only' });
    const out = await pick(d1, { when: [SAT_EVENING], ...HERE });
    assert.equal(out.pick, null);
    assert.deepEqual(removedBy(out), [['eligibility', 1]]);
  });

  test('hours for a group that is not a gender fail, and hours for everyone on another day pass', async () => {
    const d1 = new FakeD1();
    const a = addActivity(d1, { hours_kind: 'listed' });
    addHours(d1, a.id, ['sat'], '10:00', '22:00', { for_group: 'members only' });
    addHours(d1, a.id, ['sun'], '10:00', '22:00');
    const sat = await pick(d1, { when: [SAT_EVENING], ...HERE });
    assert.deepEqual(removedBy(sat), [['eligibility', 1]]);
    const both = await pick(d1, { when: [SAT_EVENING, free('2026-12-13T12:00:00', '2026-12-13T15:00:00')], ...HERE });
    assert.equal(picked(both), a.public_id);
    assert.equal(both.pick.slotStartsAt, utc('2026-12-13T12:00:00'));
  });
});

describe('lead time', { skip }, () => {
  test('booking further ahead than the time left removes it; enough time, no booking needed or no lead time passes', async () => {
    const d1 = new FakeD1();
    const event = (fields, local) => {
      const a = addActivity(d1, { hours_kind: null, ...fields });
      addSession(d1, a.id, { starts_at: utc(local) });
      return a;
    };
    // Saturday 08:00 is 22 hours after now.
    event({ booking_lead_hours: 24, booking_required: 1 }, '2026-12-12T08:00:00');
    event({ booking_lead_hours: 24, booking_required: 1 }, '2026-12-14T08:00:00');
    event({ booking_lead_hours: 24, booking_required: 0 }, '2026-12-12T08:00:00');
    event({ booking_lead_hours: null, booking_required: 1 }, '2026-12-12T08:00:00');
    const out = await pick(d1, { when: [free('2026-12-12T07:00:00', '2026-12-14T12:00:00')], ...HERE });
    assert.equal(out.counts.passed, 3);
    assert.deepEqual(removedBy(out), [['lead_time', 1]]);
  });

  test('for opening hours, the visit moves later to leave the booking time', async () => {
    const d1 = new FakeD1();
    addActivity(d1, { hours_kind: 'always_open', booking_lead_hours: 3, booking_required: 1 });
    const out = await pick(d1, { when: [free('2026-12-11T10:00:00', '2026-12-11T15:00:00')], ...HERE });
    assert.equal(out.pick.slotStartsAt, utc('2026-12-11T13:00:00'));
  });
});

describe('conditions: daylight', { skip }, () => {
  // Sunset in San Francisco on 11 December 2026 is at about 16:51.
  const trail = (d1, fields = {}) => addActivity(d1, { setting: 'outdoors', after_dark: 'daylight_only', ...fields });

  test('outdoors and daylight only is removed after dark and passes in daylight', async () => {
    const d1 = new FakeD1();
    trail(d1);
    const evening = await pick(d1, { when: [free('2026-12-11T18:00:00', '2026-12-11T21:00:00')], ...HERE });
    assert.deepEqual(removedBy(evening), [['conditions', 1]]);
    const midday = await pick(d1, { when: [free('2026-12-11T12:00:00', '2026-12-11T15:00:00')], ...HERE });
    assert.equal(midday.counts.passed, 1);
  });

  test('the visit must end before sunset, and before dawn it is dark', async () => {
    const d1 = new FakeD1();
    trail(d1, { duration_min_minutes: 60 });
    // 16:00 to 18:00: the daylight part is 16:00 to 16:51, too short for 60 minutes.
    const late = await pick(d1, { when: [free('2026-12-11T16:00:00', '2026-12-11T18:00:00')], ...HERE });
    assert.deepEqual(removedBy(late), [['fits_slot', 1]]);
    // 15:30 to 18:00: 15:30 to 16:51 fits, and the visit window ends at sunset.
    const ok = await pick(d1, { when: [free('2026-12-11T15:30:00', '2026-12-11T18:00:00')], ...HERE });
    assert.equal(ok.counts.passed, 1);
    assert.match(ok.pick.slotEndsAt, /^2026-12-12T00:5\d:\d\dZ$/);
    // 03:00 to 05:00 on Saturday is before sunrise.
    const night = await pick(d1, { when: [free('2026-12-12T03:00:00', '2026-12-12T05:00:00')], ...HERE });
    assert.deepEqual(removedBy(night), [['conditions', 1]]);
  });

  test('when the first day of a long free time has too little daylight, a later day is used', async () => {
    const d1 = new FakeD1();
    trail(d1, { duration_min_minutes: 120 });
    // Friday 16:30 to Monday 22:00: Friday has about 20 minutes of daylight left, Saturday fits.
    const out = await pick(d1, { when: [free('2026-12-11T16:30:00', '2026-12-14T22:00:00')], ...HERE });
    assert.equal(out.counts.passed, 1);
    assert.match(out.pick.slotStartsAt, /^2026-12-12T15:\d\d:\d\dZ$/);
    assert.match(out.pick.slotEndsAt, /^2026-12-13T00:5\d:\d\dZ$/);
  });

  test('a missing mark passes, indoors passes, and a session time overrides the mark', async () => {
    const d1 = new FakeD1();
    addActivity(d1, { setting: 'outdoors', after_dark: null });
    addActivity(d1, { setting: 'indoors', after_dark: 'daylight_only' });
    const outdoorCinema = trail(d1, { hours_kind: null });
    addSession(d1, outdoorCinema.id, { starts_at: utc('2026-12-11T20:00:00'), ends_at: utc('2026-12-11T21:00:00') });
    const out = await pick(d1, { when: [free('2026-12-11T18:00:00', '2026-12-11T22:00:00')], ...HERE });
    assert.equal(out.counts.passed, 3);
  });

  test('stated opening hours do not override the mark: only a session time does', async () => {
    const d1 = new FakeD1();
    const trailWithHours = trail(d1, { hours_kind: 'listed' });
    addHours(d1, trailWithHours.id, ['fri'], '17:30', '21:00');
    const out = await pick(d1, { when: [free('2026-12-11T18:00:00', '2026-12-11T21:00:00')], ...HERE });
    assert.equal(out.counts.passed, 0);
    assert.equal(out.counts.removed.conditions, 1);
  });
});
