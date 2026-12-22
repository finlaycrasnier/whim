// The placeholder ranking and the provisional rules: the mark order, the fixed tie-break, the 30-day rule,
// the bar for a daily check and the 7-day limit for an any-time activity in a daily check.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { pickActivity, readRequestInputs, BELOW_DAILY_BAR, NOTHING_PASSED } from '../../src/matching/index.js';
import { FakeD1, sqliteAvailable } from '../support/fake-d1.js';
import { addActivity, addRecommendation, addSession, CENTRE } from '../support/activities.js';

const skip = sqliteAvailable ? false : 'node:sqlite is not available in this Node version';

const NOW = new Date('2026-12-11T18:00:00Z');
const at = (local) => `${local}-08:00`;
const utc = (local) => new Date(at(local)).toISOString().replace('.000Z', 'Z');
const free = (start, end) => ({ start: at(start), end: at(end) });
const SAT_EVENING = free('2026-12-12T19:00:00', '2026-12-12T23:00:00');
const HERE = { where: CENTRE, transport: 'walk' };
const PERSON = `u_${'a'.repeat(32)}`;

async function pick(d1, args = {}, { personId = null, reason = 'asked', now = NOW } = {}) {
  const read = readRequestInputs(args, now, { city: 'san_francisco' });
  assert.equal(read.ok, true, read.error);
  return pickActivity(d1, { personId, reason, inputs: read.value, now });
}
const picked = (out) => (out.pick ? out.pick.activity.public_id : null);

describe('ranking', { skip }, () => {
  test('the highest mark wins, and a record with no mark ranks as a 3', async () => {
    const d1 = new FakeD1();
    addActivity(d1, { sentiment_mark: 3 });
    addActivity(d1, { sentiment_mark: null });
    const best = addActivity(d1, { sentiment_mark: 5 });
    addActivity(d1, { sentiment_mark: 4 });
    assert.equal(picked(await pick(d1, { when: [SAT_EVENING], ...HERE })), best.public_id);
  });

  test('a tie is broken by a fixed order: the same request gives the same pick, and people and days differ', async () => {
    const d1 = new FakeD1();
    for (let i = 0; i < 6; i++) addActivity(d1, { public_id: `tie${i}` });
    const first = picked(await pick(d1, { when: [SAT_EVENING], ...HERE }, { personId: PERSON }));
    for (let i = 0; i < 3; i++) assert.equal(picked(await pick(d1, { when: [SAT_EVENING], ...HERE }, { personId: PERSON })), first);
    const byPerson = new Set();
    for (let i = 0; i < 12; i++) byPerson.add(picked(await pick(d1, { when: [SAT_EVENING], ...HERE }, { personId: `u_${String(i).padStart(32, '0')}` })));
    assert.ok(byPerson.size > 1, 'every person got the same activity');
    const byDay = new Set();
    for (let d = 0; d < 8; d++) {
      const now = new Date(Date.parse('2026-12-11T18:00:00Z') + d * 86_400_000);
      byDay.add(picked(await pick(d1, {}, { personId: PERSON, now })));
    }
    assert.ok(byDay.size > 1, 'every day gave the same activity');
  });

  test('the tie-break is pinned: these ids and this person on this day give this order', async () => {
    const d1 = new FakeD1();
    for (const id of ['alpha', 'bravo', 'charlie']) addActivity(d1, { public_id: id });
    const out = await pick(d1, { when: [SAT_EVENING], ...HERE }, { personId: PERSON });
    assert.equal(picked(out), 'charlie');
  });
});

describe('the effort step (provisional)', { skip }, () => {
  // About 3.2 km from the city centre: on foot that is 52 minutes each way.
  const FAR = { latitude: 37.7599, longitude: -122.4148 };

  test('a far activity loses to a near one with the same mark', async () => {
    const d1 = new FakeD1();
    // Several far activities, so the hash cannot hand the win to a far one by chance.
    for (let i = 0; i < 4; i++) addActivity(d1, { ...FAR, sentiment_mark: 5, normal_reach_minutes: 30 });
    const near = addActivity(d1, { sentiment_mark: 5, normal_reach_minutes: 30 });
    for (let i = 0; i < 6; i++) {
      const out = await pick(d1, { when: [SAT_EVENING], ...HERE }, { personId: `u_${String(i).padStart(32, '0')}` });
      assert.equal(picked(out), near.public_id, String(i));
      assert.equal(out.pick.rankMark, 5);
    }
  });

  test('a far 5 ties with a near 4, and the hash decides', async () => {
    const d1 = new FakeD1();
    const far = addActivity(d1, { ...FAR, sentiment_mark: 5, normal_reach_minutes: 30 });
    const near = addActivity(d1, { sentiment_mark: 4, normal_reach_minutes: 30 });
    addActivity(d1, { sentiment_mark: 3 });
    const winners = new Set();
    for (let i = 0; i < 16; i++) {
      const out = await pick(d1, { when: [SAT_EVENING], ...HERE }, { personId: `u_${String(i).padStart(32, '0')}` });
      assert.equal(out.pick.rankMark, 4);
      winners.add(picked(out));
    }
    assert.deepEqual([...winners].sort(), [far.public_id, near.public_id].sort());
  });

  test('an empty normal reach, or a trip within it, changes nothing', async () => {
    const d1 = new FakeD1();
    const far = addActivity(d1, { ...FAR, sentiment_mark: 5, normal_reach_minutes: null });
    addActivity(d1, { sentiment_mark: 4 });
    const out = await pick(d1, { when: [SAT_EVENING], ...HERE });
    assert.equal(picked(out), far.public_id);
    assert.equal(out.pick.rankMark, 5);
    assert.equal(out.pick.travelMinutes, 52);

    const d2 = new FakeD1();
    const within = addActivity(d2, { ...FAR, sentiment_mark: 5, normal_reach_minutes: 52 });
    addActivity(d2, { sentiment_mark: 4 });
    assert.equal(picked(await pick(d2, { when: [SAT_EVENING], ...HERE })), within.public_id);
  });

  test('the daily bar reads the mark after the step', async () => {
    const d1 = new FakeD1();
    addActivity(d1, { ...FAR, sentiment_mark: 4, normal_reach_minutes: 30 });
    const daily = await pick(d1, { when: [SAT_EVENING], ...HERE }, { reason: 'daily' });
    assert.equal(daily.pick, null);
    assert.equal(daily.resultReason, BELOW_DAILY_BAR);
    // By car the trip takes about 10 minutes, within the normal reach, and the 4 clears the bar.
    const byCar = await pick(d1, { when: [SAT_EVENING], where: CENTRE, transport: 'car' }, { reason: 'daily' });
    assert.equal(byCar.result, 'pick');
  });
});

describe('the 30-day rule (provisional)', { skip }, () => {
  const setup = () => {
    const d1 = new FakeD1();
    const top = addActivity(d1, { sentiment_mark: 5 });
    const next = addActivity(d1, { sentiment_mark: 4 });
    return { d1, top, next };
  };

  test('an activity the person got in the last 30 days is left out; after 30 days it is back', async () => {
    const { d1, top, next } = setup();
    addRecommendation(d1, { personId: PERSON, activityId: top.id, createdAt: '2026-11-20T18:00:00Z', localDay: '2026-11-20' });
    const out = await pick(d1, { when: [SAT_EVENING], ...HERE }, { personId: PERSON });
    assert.equal(picked(out), next.public_id);
    assert.equal(out.counts.removed.recent_pick, 1);

    const { d1: d2, top: top2 } = setup();
    addRecommendation(d2, { personId: PERSON, activityId: top2.id, createdAt: '2026-11-10T18:00:00Z', localDay: '2026-11-10' });
    assert.equal(picked(await pick(d2, { when: [SAT_EVENING], ...HERE }, { personId: PERSON })), top2.public_id);
  });

  test('another person\'s pick and a request with no person are not affected', async () => {
    const { d1, top } = setup();
    addRecommendation(d1, { personId: `u_${'b'.repeat(32)}`, activityId: top.id, createdAt: '2026-12-10T18:00:00Z', localDay: '2026-12-10' });
    assert.equal(picked(await pick(d1, { when: [SAT_EVENING], ...HERE }, { personId: PERSON })), top.public_id);
    addRecommendation(d1, { personId: PERSON, activityId: top.id, createdAt: '2026-12-10T18:00:00Z', localDay: '2026-12-10' });
    assert.equal(picked(await pick(d1, { when: [SAT_EVENING], ...HERE }, { personId: null })), top.public_id);
  });

  test('a pick dropped today is left out today and back tomorrow; a withdrawn pick does not count', async () => {
    const { d1, top, next } = setup();
    addRecommendation(d1, { personId: PERSON, activityId: top.id, state: 'dropped', reason: 'daily', createdAt: '2026-12-11T16:00:00Z', localDay: '2026-12-11' });
    assert.equal(picked(await pick(d1, { when: [SAT_EVENING], ...HERE }, { personId: PERSON })), next.public_id);
    const tomorrow = new Date('2026-12-12T18:00:00Z');
    assert.equal(picked(await pick(d1, {}, { personId: PERSON, now: tomorrow })), top.public_id);

    const { d1: d2, top: top2 } = setup();
    addRecommendation(d2, { personId: PERSON, activityId: top2.id, state: 'withdrawn', createdAt: '2026-12-10T16:00:00Z', localDay: '2026-12-10' });
    assert.equal(picked(await pick(d2, { when: [SAT_EVENING], ...HERE }, { personId: PERSON })), top2.public_id);
  });

  test('today\'s waiting daily pick stays open to a request the person makes, so the same-day repeat rule can apply', async () => {
    const { d1, top, next } = setup();
    addRecommendation(d1, { personId: PERSON, activityId: top.id, state: 'waiting', reason: 'daily', createdAt: '2026-12-11T16:00:00Z', localDay: '2026-12-11' });
    assert.equal(picked(await pick(d1, { when: [SAT_EVENING], ...HERE }, { personId: PERSON, reason: 'asked' })), top.public_id);
    assert.equal(picked(await pick(d1, { when: [SAT_EVENING], ...HERE }, { personId: PERSON, reason: 'daily' })), next.public_id);
  });
});

describe('the daily check', { skip }, () => {
  test('a daily check returns nothing unless the best activity has a mark of 4 or more (provisional bar)', async () => {
    const d1 = new FakeD1();
    addActivity(d1, { sentiment_mark: 3 });
    const daily = await pick(d1, { when: [SAT_EVENING], ...HERE }, { reason: 'daily' });
    assert.equal(daily.pick, null);
    assert.equal(daily.result, 'nothing');
    assert.equal(daily.resultReason, BELOW_DAILY_BAR);
    assert.equal(daily.counts.passed, 1);
    // A request the person made has no bar.
    const asked = await pick(d1, { when: [SAT_EVENING], ...HERE }, { reason: 'asked' });
    assert.equal(asked.result, 'pick');
    // A mark of 4 clears it.
    const good = addActivity(d1, { sentiment_mark: 4 });
    assert.equal(picked(await pick(d1, { when: [SAT_EVENING], ...HERE }, { reason: 'daily' })), good.public_id);
  });

  test('an any-time activity goes only into a free time in the next 7 days; a dated event can be weeks ahead', async () => {
    const d1 = new FakeD1();
    addActivity(d1, { hours_kind: 'always_open', sentiment_mark: 5 });
    const later = free('2026-12-30T19:00:00', '2026-12-30T23:00:00');
    const daily = await pick(d1, { when: [later], ...HERE }, { reason: 'daily' });
    assert.equal(daily.pick, null);
    assert.equal(daily.resultReason, NOTHING_PASSED);
    assert.equal(daily.counts.removed.availability, 1);
    // A request the person made for that evening has no such limit.
    assert.equal((await pick(d1, { when: [later], ...HERE }, { reason: 'asked' })).result, 'pick');
    const concert = addActivity(d1, { hours_kind: null, sentiment_mark: 4 });
    addSession(d1, concert.id, { starts_at: utc('2026-12-30T20:00:00'), ends_at: utc('2026-12-30T22:00:00') });
    assert.equal(picked(await pick(d1, { when: [later], ...HERE }, { reason: 'daily' })), concert.public_id);
  });

  test('with several free times, an any-time activity goes into the earliest one that works', async () => {
    const d1 = new FakeD1();
    addActivity(d1, { hours_kind: 'always_open', duration_min_minutes: 120 });
    const out = await pick(
      d1,
      { when: [free('2026-12-11T12:00:00', '2026-12-11T13:00:00'), free('2026-12-13T10:00:00', '2026-12-13T13:00:00'), free('2026-12-12T10:00:00', '2026-12-12T13:00:00')], ...HERE },
      { reason: 'daily' },
    );
    assert.equal(out.pick.slotStartsAt, utc('2026-12-12T10:00:00'));
  });
});
