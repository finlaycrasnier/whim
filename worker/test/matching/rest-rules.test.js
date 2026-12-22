// The rest rules for unasked picks (ARCHITECTURE.md 7.9): a daily check skips an activity the person said yes to
// while its outcome is due, and an activity they declined twice in the last 60 days. A request the person makes still
// gets either one. The 30-day rule in the query already covers the 14 days without an unasked repeat.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { pickActivity, readRequestInputs } from '../../src/matching/index.js';
import { DECLINE_REST_DAYS, UNASKED_REPEAT_DAYS, RECENT_PICK_DAYS, YES_WAIT_DAYS } from '../../src/matching/provisional.js';
import { FakeD1, sqliteAvailable } from '../support/fake-d1.js';
import { addActivity, addRecommendation } from '../support/activities.js';

const skip = sqliteAvailable ? false : 'node:sqlite is not available in this Node version';

// 10:00 in San Francisco on 11 December 2026.
const NOW = new Date('2026-12-11T18:00:00Z');
const PERSON = `u_${'d'.repeat(32)}`;
const DAY_MS = 86_400_000;
const daysAgo = (n) => new Date(NOW.getTime() - n * DAY_MS).toISOString().replace('.000Z', 'Z');
const dayOf = (text) => text.slice(0, 10);
// A whole free day in the next week, so an always-open activity fits for either reason.
const ARGS = { when: [{ start: '2026-12-12T09:00:00-08:00', end: '2026-12-12T21:00:00-08:00' }], transport: 'walk' };

async function pick(d1, reason) {
  const read = readRequestInputs(ARGS, NOW, { city: 'san_francisco' });
  assert.equal(read.ok, true, read.error);
  return pickActivity(d1, { personId: PERSON, reason, inputs: read.value, now: NOW });
}

// A served pick of the activity to the person, n days ago, with a reply (or none) and an outcome (or none).
function served(d1, activityId, n, { answer = null, outcome = null, slotEndsAt = null } = {}) {
  const at = daysAgo(n);
  const id = addRecommendation(d1, { personId: PERSON, activityId, state: 'served', createdAt: at, servedAt: at, localDay: dayOf(at) });
  if (slotEndsAt !== null) d1.db.prepare('UPDATE recommendations SET slot_starts_at = ?, slot_ends_at = ? WHERE id = ?').run(slotEndsAt, slotEndsAt, id);
  if (answer !== null)
    d1.db.prepare('INSERT INTO replies (recommendation_id, person_id, answer, replied_at) VALUES (?, ?, ?, ?)').run(id, PERSON, answer, at);
  if (outcome !== null)
    d1.db
      .prepare("INSERT INTO outcomes (recommendation_id, person_id, outcome, source, reported_at) VALUES (?, ?, ?, 'person', ?)")
      .run(id, PERSON, outcome, at);
  return id;
}

// Two activities: the favourite (mark 5) wins unless a rule rests it, and then the other (mark 4) goes out. The
// favourite has no kind, so the same-kind step after its served picks changes no mark.
function seed() {
  const d1 = new FakeD1();
  const favourite = addActivity(d1, { sentiment_mark: 5, kind: null });
  const other = addActivity(d1, { sentiment_mark: 4, kind: 'film' });
  return { d1, favourite, other };
}
const picked = (out) => out.pick?.activity.public_id ?? null;

describe('rest rules for unasked picks', { skip }, () => {
  test('the first values are the design values, and the 30-day rule covers the 14 days', () => {
    assert.deepEqual([UNASKED_REPEAT_DAYS, DECLINE_REST_DAYS, YES_WAIT_DAYS], [14, 60, 14]);
    assert.ok(RECENT_PICK_DAYS >= UNASKED_REPEAT_DAYS);
  });

  test('two declines rest an activity for 60 days from the latest, for a daily check only', async () => {
    const { d1, favourite, other } = seed();
    served(d1, favourite.id, 90, { answer: 'not_now' });
    served(d1, favourite.id, 40, { answer: 'something_else' });
    const daily = await pick(d1, 'daily');
    assert.equal(picked(daily), other.public_id);
    assert.equal(daily.counts.removed.declined_rest, 1);
    assert.equal(daily.counts.removed.yes_wait, 0);
    // The person asks: an activity at rest stays available.
    const asked = await pick(d1, 'asked');
    assert.equal(picked(asked), favourite.public_id);
    assert.equal(asked.counts.removed.declined_rest, 0);
  });

  test('a served pick with no reply counts as a decline from the next day', async () => {
    const { d1, favourite, other } = seed();
    served(d1, favourite.id, 50);
    served(d1, favourite.id, 35);
    assert.equal(picked(await pick(d1, 'daily')), other.public_id);
  });

  test('one decline does not rest an activity, and two declines stop resting after 60 days', async () => {
    const one = seed();
    served(one.d1, one.favourite.id, 40, { answer: 'not_now' });
    assert.equal(picked(await pick(one.d1, 'daily')), one.favourite.public_id);

    const old = seed();
    served(old.d1, old.favourite.id, 100, { answer: 'not_now' });
    served(old.d1, old.favourite.id, 61, { answer: 'not_now' });
    const out = await pick(old.d1, 'daily');
    assert.equal(picked(out), old.favourite.public_id);
    assert.equal(out.counts.removed.declined_rest, 0);
  });

  test('a yes is not a decline', async () => {
    const { d1, favourite } = seed();
    served(d1, favourite.id, 90, { answer: 'yes', outcome: 'went' });
    served(d1, favourite.id, 40, { answer: 'yes', outcome: 'went' });
    assert.equal(picked(await pick(d1, 'daily')), favourite.public_id);
  });

  test('after a yes, the activity waits for its outcome until 14 days after its slot', async () => {
    const { d1, favourite, other } = seed();
    // Picked 40 days ago (past the 30-day rule) for a slot that ended 10 days ago, and no outcome yet.
    const id = served(d1, favourite.id, 40, { answer: 'yes', slotEndsAt: daysAgo(10) });
    const daily = await pick(d1, 'daily');
    assert.equal(picked(daily), other.public_id);
    assert.equal(daily.counts.removed.yes_wait, 1);
    // The person asks: it stays available.
    assert.equal(picked(await pick(d1, 'asked')), favourite.public_id);
    // The outcome arrives: the wait ends.
    d1.db
      .prepare("INSERT INTO outcomes (recommendation_id, person_id, outcome, source, reported_at) VALUES (?, ?, 'went', 'person', ?)")
      .run(id, PERSON, daysAgo(1));
    assert.equal(picked(await pick(d1, 'daily')), favourite.public_id);
  });

  test('an unknown or agent-inferred outcome does not end the wait after a yes, as learning does not count it', async () => {
    const { d1, favourite, other } = seed();
    const id = served(d1, favourite.id, 40, { answer: 'yes', slotEndsAt: daysAgo(10) });
    const addOutcome = (outcome, source) =>
      d1.db
        .prepare('INSERT INTO outcomes (recommendation_id, person_id, outcome, source, reported_at) VALUES (?, ?, ?, ?, ?)')
        .run(id, PERSON, outcome, source, daysAgo(1));
    addOutcome('unknown', 'person');
    addOutcome('went', 'muse');
    const daily = await pick(d1, 'daily');
    assert.equal(picked(daily), other.public_id);
    assert.equal(daily.counts.removed.yes_wait, 1);
    // The person states it: the wait ends.
    addOutcome('did_not_go', 'person');
    assert.equal(picked(await pick(d1, 'daily')), favourite.public_id);
  });

  test('with no outcome, the activity returns 14 days after its slot', async () => {
    const { d1, favourite } = seed();
    served(d1, favourite.id, 45, { answer: 'yes', slotEndsAt: daysAgo(15) });
    const out = await pick(d1, 'daily');
    assert.equal(picked(out), favourite.public_id);
    assert.equal(out.counts.removed.yes_wait, 0);
  });
});
