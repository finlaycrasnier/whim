// The taste score: the old ranking while no embedding version is active, the score with and without a person
// vector, the activities held back for want of a vector, the daily bar of 0.5 and the parts each pick logs.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { pickActivity, readRequestInputs, squash, BELOW_DAILY_BAR, FILTERS, NOTHING_PASSED } from '../../src/matching/index.js';
import { DAILY_BAR_MARK, SCORE_VALUES_VERSION, TASTE_BAR, TASTE_SCORE_VALUES_VERSION, TASTE_VALUES } from '../../src/matching/provisional.js';
import { FakeD1, sqliteAvailable } from '../support/fake-d1.js';
import { addActivity, addInterviewAnswer, addPerson, addVector, CENTRE, setActiveVersion, TASTE_VERSION } from '../support/activities.js';

const skip = sqliteAvailable ? false : 'node:sqlite is not available in this Node version';

const NOW = new Date('2026-12-11T18:00:00Z');
const at = (local) => `${local}-08:00`;
const free = (start, end) => ({ start: at(start), end: at(end) });
const SAT_EVENING = free('2026-12-12T19:00:00', '2026-12-12T23:00:00');
const HERE = { when: [SAT_EVENING], where: CENTRE, transport: 'walk' };
const PERSON = `u_${'a'.repeat(32)}`;
const { offset: OFFSET, weight: WEIGHT } = TASTE_VALUES[TASTE_VERSION];
// An interview answer two days before NOW: the tile rests for 7 days, so it is not a candidate itself.
const RESTING = '2026-12-09T18:00:00Z';
const close = (a, b, eps = 1e-6) => assert.ok(Math.abs(a - b) < eps, `${a} is not ${b}`);

async function pick(d1, args = HERE, { personId = null, reason = 'asked', now = NOW } = {}) {
  const read = readRequestInputs(args, now, { city: 'san_francisco' });
  assert.equal(read.ok, true, read.error);
  return pickActivity(d1, { personId, reason, inputs: read.value, now });
}
const picked = (out) => (out.pick ? out.pick.activity.public_id : null);

// Vectors in 4 numbers. Their dot products with LIKED: NEAR 0.98, MID 0.6, FAR 0.
const LIKED = [1, 0, 0, 0];
const NEAR = [0.98, Math.sqrt(1 - 0.98 ** 2), 0, 0];
const MID = [0.6, 0.8, 0, 0];
const FAR = [0, 0, 1, 0];

describe('no active embedding version: the ranking from before', { skip }, () => {
  test('vectors in the table change nothing while settings names no version', async () => {
    const d1 = new FakeD1();
    const low = addActivity(d1, { sentiment_mark: 3 });
    const high = addActivity(d1, { sentiment_mark: 5 });
    addVector(d1, low.id, LIKED);
    const out = await pick(d1);
    assert.equal(picked(out), high.public_id);
    assert.equal(out.pick.score, 5);
    assert.equal(out.ranking.version, SCORE_VALUES_VERSION);
    assert.deepEqual(Object.keys(out.counts.removed), FILTERS);
    assert.equal('taste_match' in out.pick.scoreParts, false);
    const daily = await pick(d1, HERE, { reason: 'daily' });
    assert.equal(daily.pick.bar, DAILY_BAR_MARK);
  });

  test('an activity with no vector is not held back, and no taste_numbers row is written', async () => {
    const d1 = new FakeD1();
    addPerson(d1, PERSON, '2026-12-01T00:00:00Z');
    const only = addActivity(d1);
    const out = await pick(d1, HERE, { personId: PERSON });
    assert.equal(picked(out), only.public_id);
    assert.equal(d1.count('taste_numbers'), 0);
    assert.equal(d1.calls.some((sql) => sql.includes('activity_vectors') || sql.includes('taste_numbers')), false);
  });

  test('an active version with no measured taste values runs the ranking from before', async () => {
    const d1 = new FakeD1();
    const a = addActivity(d1, { sentiment_mark: 5 });
    setActiveVersion(d1, 'some-model/texts-v9');
    const out = await pick(d1);
    assert.equal(picked(out), a.public_id);
    assert.equal(out.ranking.version, SCORE_VALUES_VERSION);
    assert.equal(out.pick.score, 5);
  });
});

describe('the taste score', { skip }, () => {
  test('an activity with no vector of the active version is held back', async () => {
    const d1 = new FakeD1();
    setActiveVersion(d1);
    const best = addActivity(d1, { sentiment_mark: 5 });
    const kept = addActivity(d1, { sentiment_mark: 3 });
    const other = addActivity(d1, { sentiment_mark: 5 });
    addVector(d1, kept.id, MID);
    addVector(d1, other.id, MID, { version: 'some-model/texts-v9' });
    const out = await pick(d1);
    assert.equal(picked(out), kept.public_id);
    assert.equal(out.counts.removed.no_vector, 2);
    assert.equal(out.counts.passed, 1);
    assert.notEqual(picked(out), best.public_id);
  });

  test('when no activity has a vector, nothing passes', async () => {
    const d1 = new FakeD1();
    setActiveVersion(d1);
    addActivity(d1, { sentiment_mark: 5 });
    const out = await pick(d1);
    assert.equal(out.pick, null);
    assert.equal(out.resultReason, NOTHING_PASSED);
    assert.equal(out.counts.removed.no_vector, 1);
  });

  test('with no person vector the score is the squashed appeal times the price factor', async () => {
    const d1 = new FakeD1();
    setActiveVersion(d1);
    // Joined now, so the go-big chance is 0 and the draw is chill.
    addPerson(d1, PERSON, '2026-12-11T18:00:00Z');
    const a = addActivity(d1, { sentiment_mark: 5 });
    const b = addActivity(d1, { sentiment_mark: 4, price_amount: 5600 });
    addVector(d1, a.id, MID);
    addVector(d1, b.id, NEAR);
    const out = await pick(d1, HERE, { personId: PERSON });
    assert.equal(picked(out), a.public_id);
    close(out.pick.score, squash(0.5));
    const p = out.pick.scoreParts;
    assert.equal(p.taste_match, null);
    assert.equal(p.taste_term, 0);
    assert.equal(p.appeal, 0.5);
    assert.equal(p.person_vector, 'none');
    assert.equal(out.ranking.version, TASTE_SCORE_VALUES_VERSION);
    assert.equal(out.ranking.personVector, 'none');
    // b: mark 4 at twice the usual spend: squash(0.25) × 0.5.
    close(out.top[1].score, squash(0.25) * 0.5);
  });

  test('with no person vector the daily bar keeps today\'s strictness: a 4 or 5 clears it, a 3 does not', async () => {
    for (const [mark, clears] of [[5, true], [4, true], [3, false], [null, false]]) {
      const d1 = new FakeD1();
      setActiveVersion(d1);
      const a = addActivity(d1, { sentiment_mark: mark });
      addVector(d1, a.id, MID);
      const out = await pick(d1, HERE, { reason: 'daily' });
      assert.equal(out.pick !== null, clears, `mark ${mark}`);
      if (clears) assert.equal(out.pick.bar, TASTE_BAR);
      else assert.equal(out.resultReason, BELOW_DAILY_BAR);
    }
  });

  test('a far trip lowers the sum by one mark of appeal, so a far 4 stays under the bar', async () => {
    const d1 = new FakeD1();
    setActiveVersion(d1);
    // About 3.2 km from the city centre: 52 minutes on foot.
    const a = addActivity(d1, { latitude: 37.7599, longitude: -122.4148, sentiment_mark: 4, normal_reach_minutes: 30 });
    addVector(d1, a.id, MID);
    const out = await pick(d1, HERE, { reason: 'daily' });
    assert.equal(out.pick, null);
    assert.equal(out.top[0].scoreParts.reach_term, -0.25);
    close(out.top[0].score, 0.5);
  });

  test('with a person vector the taste match ranks, and outweighs a better mark', async () => {
    const d1 = new FakeD1();
    setActiveVersion(d1);
    const liked = addActivity(d1, { kind: 'outdoors' });
    addVector(d1, liked.id, LIKED);
    addInterviewAnswer(d1, { personId: PERSON, activityId: liked.id, at: RESTING });
    const near = addActivity(d1, { sentiment_mark: 3, kind: 'film' });
    const mid = addActivity(d1, { sentiment_mark: 5, kind: 'film' });
    const far = addActivity(d1, { sentiment_mark: 5, kind: 'outdoors' });
    addVector(d1, near.id, NEAR);
    addVector(d1, mid.id, MID);
    addVector(d1, far.id, FAR);
    const out = await pick(d1, HERE, { personId: PERSON });
    assert.equal(picked(out), near.public_id);
    const p = out.pick.scoreParts;
    close(p.taste_match, 0.98, 1e-6);
    close(p.taste_term, WEIGHT * (0.98 - OFFSET), 1e-5);
    assert.equal(p.appeal, 0);
    assert.equal(p.like_step, 0, 'the like step goes once the person has a vector');
    assert.equal(p.like_term, 0);
    assert.equal(p.person_vector, 'built');
    close(out.pick.score, squash(WEIGHT * (0.98 - OFFSET)), 1e-5);
    assert.deepEqual(out.top.map((t) => t.activity.public_id), [near.public_id, mid.public_id, far.public_id]);
    close(out.top[2].score, squash(WEIGHT * (0 - OFFSET) + 0.5), 1e-5);
    // The second request reads the stored vector.
    const again = await pick(d1, HERE, { personId: PERSON });
    assert.equal(again.pick.scoreParts.person_vector, 'stored');
    assert.equal(picked(again), near.public_id);
  });

  test('a poor taste match stays under the daily bar even with a top mark', async () => {
    const d1 = new FakeD1();
    setActiveVersion(d1);
    const liked = addActivity(d1);
    addVector(d1, liked.id, LIKED);
    addInterviewAnswer(d1, { personId: PERSON, activityId: liked.id, at: RESTING });
    const far = addActivity(d1, { sentiment_mark: 5 });
    addVector(d1, far.id, FAR);
    const out = await pick(d1, HERE, { personId: PERSON, reason: 'daily' });
    assert.equal(out.pick, null);
    assert.equal(out.resultReason, BELOW_DAILY_BAR);
    assert.ok(out.top[0].score < TASTE_BAR);
  });

  test('a person whose likes have no vector keeps the like step as one mark of appeal', async () => {
    const d1 = new FakeD1();
    setActiveVersion(d1);
    const liked = addActivity(d1, { kind: 'film' });
    addInterviewAnswer(d1, { personId: PERSON, activityId: liked.id, at: RESTING });
    const film = addActivity(d1, { sentiment_mark: 3, kind: 'film' });
    addVector(d1, film.id, MID);
    const out = await pick(d1, HERE, { personId: PERSON, reason: 'daily' });
    assert.equal(picked(out), film.public_id);
    assert.equal(out.pick.scoreParts.like_term, 0.25);
    close(out.pick.score, squash(0.25));
  });

  test('a go-big draw and a budget still set the price factor to 1', async () => {
    const d1 = new FakeD1();
    setActiveVersion(d1);
    const dear = addActivity(d1, { sentiment_mark: 5, price_amount: 10000 });
    addVector(d1, dear.id, MID);
    const chill = await pick(d1);
    assert.ok(chill.pick.factorApplied < 1);
    const budget = await pick(d1, { ...HERE, budget: 200 });
    assert.equal(budget.pick.factorApplied, 1);
    close(budget.pick.score, squash(0.5));
  });
});
