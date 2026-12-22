// The filters that read the facts Whim holds about the person, and the must-know check on the best pick
// (src/matching/facts.js). Each filter is tested with the fact held and missing. A missing fact passes, and the
// pick then names the question.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { pickActivity, readRequestInputs } from '../../src/matching/index.js';
import { groupOf, noAccessNeeds, oldEnough, personGroup } from '../../src/matching/facts.js';
import { FakeD1, sqliteAvailable } from '../support/fake-d1.js';
import { addActivity, addHours, addRecommendation, addSession, CENTRE } from '../support/activities.js';

const skip = sqliteAvailable ? false : 'node:sqlite is not available in this Node version';

// Friday 11 December 2026, 10:00 in San Francisco.
const NOW = new Date('2026-12-11T18:00:00Z');
const at = (local) => `${local}-08:00`;
const utc = (local) => new Date(at(local)).toISOString().replace(/\.\d{3}Z$/, 'Z');
const free = (start, end) => ({ start: at(start), end: at(end) });
const SAT_EVENING = free('2026-12-12T19:00:00', '2026-12-12T23:00:00');
const HERE = { where: CENTRE, transport: 'walk' };
const PERSON = `u_${'a'.repeat(32)}`;

async function pick(d1, args = {}, { personId = PERSON, reason = 'asked' } = {}) {
  const read = readRequestInputs({ when: [SAT_EVENING], ...HERE, ...args }, NOW, { city: 'san_francisco' });
  assert.equal(read.ok, true, read.error);
  return pickActivity(d1, { personId, reason, inputs: read.value, now: NOW });
}
const picked = (out) => (out.pick ? out.pick.activity.public_id : null);
const removedBy = (out) => Object.fromEntries(Object.entries(out.counts.removed).filter(([, n]) => n > 0));
const questionOf = (out) => (out.pick && out.pick.question ? out.pick.question.fact : null);

function person(d1) {
  d1.db.prepare('INSERT INTO people (id) VALUES (?) ON CONFLICT (id) DO NOTHING').run(PERSON);
}
function fact(d1, name, value, source = 'person') {
  person(d1);
  d1.db
    .prepare("INSERT INTO person_facts (person_id, name, value, source, stated_at) VALUES (?, ?, ?, ?, '2026-12-10T00:00:00Z')")
    .run(PERSON, name, JSON.stringify(value), source);
}
// A question row on a recommendation of activity in the given state, with an outcome or none.
function asked(d1, activity, factName, { state = 'served', outcome = null, answeredAt = null } = {}) {
  const rec = addRecommendation(d1, { personId: PERSON, activityId: activity.id, state, createdAt: '2026-11-01T18:00:00Z', localDay: '2026-11-01' });
  d1.db
    .prepare("INSERT INTO questions_asked (person_id, fact, recommendation_id, asked_at, outcome, answered_at) VALUES (?, ?, ?, '2026-11-01T18:00:00Z', ?, ?)")
    .run(PERSON, factName, rec, outcome, outcome === null ? null : answeredAt ?? '2026-11-01T19:00:00Z');
  return rec;
}

describe('reading the words', () => {
  test('groups, genders and "no access needs"', () => {
    assert.deepEqual(['', 'all, swimsuit required', 'women', 'Men only', 'members only'].map(groupOf), ['open', 'open', 'women', 'men', 'other']);
    assert.deepEqual(['woman', 'Female', 'man', 'non-binary', 'f'].map(personGroup), ['women', 'women', 'men', 'other', 'women']);
    assert.equal(noAccessNeeds('None'), true);
    assert.equal(noAccessNeeds('wheelchair user'), false);
    // The age a birth year gives is the age reached this year.
    assert.equal(oldEnough(21, 2005, 2026), true);
    assert.equal(oldEnough(21, 2006, 2026), false);
    assert.equal(oldEnough(21, null, 2026), true);
  });
});

describe('age', { skip }, () => {
  test('held: too young is removed under eligibility; old enough passes with no question', async () => {
    const d1 = new FakeD1();
    const bar = addActivity(d1, { min_age: 21, sentiment_mark: 5 });
    const other = addActivity(d1, { sentiment_mark: 3 });
    fact(d1, 'birth_year', 2008);
    const young = await pick(d1);
    assert.equal(picked(young), other.public_id);
    assert.deepEqual(removedBy(young), { eligibility: 1 });

    const d2 = new FakeD1();
    const bar2 = addActivity(d2, { min_age: 21 });
    fact(d2, 'birth_year', 1990);
    const old = await pick(d2);
    assert.equal(picked(old), bar2.public_id);
    assert.equal(questionOf(old), null);
    assert.ok(bar);
  });

  test('missing: an age limit above 18 passes and names the age; 18 or under assumes an adult and asks nothing', async () => {
    const d1 = new FakeD1();
    const bar = addActivity(d1, { min_age: 21 });
    const out = await pick(d1);
    assert.equal(picked(out), bar.public_id);
    assert.deepEqual(out.pick.question, { fact: 'age', needs: { min_age: 21, visit_year: 2026 } });
    assert.deepEqual(removedBy(out), {});

    const d2 = new FakeD1();
    addActivity(d2, { min_age: 18 });
    assert.equal(questionOf(await pick(d2)), null);
  });
});

describe('gender', { skip }, () => {
  test('held: a session for the other gender is removed; the same gender passes with no question', async () => {
    const d1 = new FakeD1();
    const a = addActivity(d1, { hours_kind: null, sentiment_mark: 5 });
    addSession(d1, a.id, { starts_at: utc('2026-12-12T20:00:00'), for_group: 'women' });
    const other = addActivity(d1, { sentiment_mark: 3 });
    fact(d1, 'gender', 'man');
    const out = await pick(d1);
    assert.equal(picked(out), other.public_id);
    assert.deepEqual(removedBy(out), { eligibility: 1 });

    const d2 = new FakeD1();
    const b = addActivity(d2, { hours_kind: null });
    addSession(d2, b.id, { starts_at: utc('2026-12-12T20:00:00'), for_group: 'women' });
    fact(d2, 'gender', 'woman');
    const yes = await pick(d2);
    assert.equal(picked(yes), b.public_id);
    assert.equal(questionOf(yes), null);
  });

  test('missing: a session for one gender passes and names the gender with its group', async () => {
    const d1 = new FakeD1();
    const a = addActivity(d1, { hours_kind: null });
    addSession(d1, a.id, { starts_at: utc('2026-12-12T20:00:00'), for_group: 'women' });
    const out = await pick(d1);
    assert.equal(picked(out), a.public_id);
    assert.deepEqual(out.pick.question, { fact: 'gender', needs: { group: 'women' } });
  });

  test('missing: a time open to everyone wins over a time for one gender, so no question is needed', async () => {
    const d1 = new FakeD1();
    const a = addActivity(d1, { hours_kind: 'listed' });
    addHours(d1, a.id, ['sat'], '10:00', '22:00', { for_group: 'men' });
    addHours(d1, a.id, ['sun'], '10:00', '22:00');
    const out = await pick(d1, { when: [SAT_EVENING, free('2026-12-13T12:00:00', '2026-12-13T15:00:00')] });
    assert.equal(picked(out), a.public_id);
    assert.equal(out.pick.slotStartsAt, utc('2026-12-13T12:00:00'));
    assert.equal(questionOf(out), null);
  });

  test('missing: a time for one gender still wins when the times open to everyone fail a later filter', async () => {
    const d1 = new FakeD1();
    const a = addActivity(d1, { hours_kind: null, booking_lead_hours: 48, booking_required: 1 });
    addSession(d1, a.id, { starts_at: utc('2026-12-12T20:00:00') });
    addSession(d1, a.id, { starts_at: utc('2026-12-14T20:00:00'), for_group: 'women' });
    const out = await pick(d1, { when: [SAT_EVENING, free('2026-12-14T19:00:00', '2026-12-14T23:00:00')] });
    assert.equal(picked(out), a.public_id);
    assert.equal(out.pick.slotStartsAt, utc('2026-12-14T20:00:00'));
    assert.deepEqual(out.pick.question, { fact: 'gender', needs: { group: 'women' } });
  });
});

describe('access needs', { skip }, () => {
  test('held: a venue marked not step-free is removed under ability; an unknown mark passes; the score alone ranks', async () => {
    const d1 = new FakeD1();
    addActivity(d1, { step_free: 0, sentiment_mark: 5 });
    const unknown = addActivity(d1, { step_free: null, sentiment_mark: 5 });
    addActivity(d1, { step_free: 1, sentiment_mark: 3 });
    fact(d1, 'access_needs', 'I use a wheelchair');
    const out = await pick(d1);
    assert.equal(picked(out), unknown.public_id);
    assert.deepEqual(removedBy(out), { ability: 1 });
    assert.equal(out.counts.passed, 2);
    assert.equal(out.pick.accessUnconfirmed, true);
    assert.equal(questionOf(out), null);
  });

  test('held: with only unknown marks the pick goes out, marked as access not confirmed', async () => {
    const d1 = new FakeD1();
    const unknown = addActivity(d1, { step_free: null, sentiment_mark: 5 });
    fact(d1, 'access_needs', 'I use a wheelchair');
    const out = await pick(d1);
    assert.equal(picked(out), unknown.public_id);
    assert.equal(out.pick.accessUnconfirmed, true);
  });

  test('held as none: nothing is removed; missing: a venue not step-free passes and names access needs', async () => {
    const d1 = new FakeD1();
    const a = addActivity(d1, { step_free: 0 });
    fact(d1, 'access_needs', 'none');
    const none = await pick(d1);
    assert.equal(picked(none), a.public_id);
    assert.equal(questionOf(none), null);

    const d2 = new FakeD1();
    const b = addActivity(d2, { step_free: 0 });
    const missing = await pick(d2);
    assert.equal(picked(missing), b.public_id);
    assert.equal(questionOf(missing), 'access_needs');
    // An unknown mark asks nothing: most records lack it.
    const d3 = new FakeD1();
    addActivity(d3, { step_free: null });
    assert.equal(questionOf(await pick(d3)), null);
  });
});

describe('company', { skip }, () => {
  test('alone in the request removes it; with others passes with no question; not sent names company', async () => {
    const d1 = new FakeD1();
    const duo = addActivity(d1, { company: 'needs_company', sentiment_mark: 5 });
    const other = addActivity(d1, { sentiment_mark: 3 });
    const alone = await pick(d1, { company: 'alone' });
    assert.equal(picked(alone), other.public_id);
    assert.deepEqual(removedBy(alone), { company: 1 });
    const withOthers = await pick(d1, { company: 'with_others' });
    assert.equal(picked(withOthers), duo.public_id);
    assert.equal(questionOf(withOthers), null);
    const unsent = await pick(d1);
    assert.equal(picked(unsent), duo.public_id);
    assert.equal(questionOf(unsent), 'company');
  });

  test('a no to the company question removes that activity under company; a new pick of another one asks again', async () => {
    const d1 = new FakeD1();
    const duo = addActivity(d1, { company: 'needs_company', sentiment_mark: 5 });
    const trio = addActivity(d1, { company: 'needs_company', sentiment_mark: 4 });
    asked(d1, duo, 'company', { state: 'waiting', outcome: 'ruled_out', answeredAt: '2026-12-10T19:00:00Z' });
    d1.db.prepare("UPDATE recommendations SET state = 'withdrawn' WHERE activity_id = ?").run(duo.id);
    const out = await pick(d1);
    assert.equal(picked(out), trio.public_id);
    assert.deepEqual(removedBy(out), { company: 1 });
    assert.equal(questionOf(out), 'company');
  });
});

describe('drinks', { skip }, () => {
  test('missing: an activity centred on alcohol names drinks; a fact from Muse counts as held and asks nothing', async () => {
    const d1 = new FakeD1();
    const pub = addActivity(d1, { alcohol_centred: 1 });
    const out = await pick(d1);
    assert.equal(picked(out), pub.public_id);
    assert.equal(questionOf(out), 'drinks');
    fact(d1, 'drinks', false, 'muse');
    const muse = await pick(d1);
    assert.equal(picked(muse), pub.public_id, 'only the person can rule it out');
    assert.equal(questionOf(muse), null);
  });

  test("the person's no is a stated no for alcohol, which removes the activity", async () => {
    const d1 = new FakeD1();
    addActivity(d1, { alcohol_centred: 1, sentiment_mark: 5 });
    const other = addActivity(d1, { sentiment_mark: 3 });
    person(d1);
    d1.db
      .prepare("INSERT INTO stated_no (person_id, target_type, target_id, quote, stated_at) VALUES (?, 'alcohol', 'alcohol_centred', 'no', '2026-12-10T00:00:00Z')")
      .run(PERSON);
    const out = await pick(d1);
    assert.equal(picked(out), other.public_id);
    assert.deepEqual(removedBy(out), { stated_no: 1 });
    assert.equal(questionOf(out), null);
  });
});

describe('kit or skill', { skip }, () => {
  test('a pick whose record names kit or a skill asks nothing (Finlay, 12 December 2026)', async () => {
    const d1 = new FakeD1();
    const rink = addActivity(d1, { kit_or_skill: 'Skates; you need to be able to skate' });
    const out = await pick(d1);
    assert.equal(picked(out), rink.public_id);
    assert.equal(out.pick.question, null);
  });
});

describe('the must-know check', { skip }, () => {
  test('a best pick that needs two missing facts loses to the next best that needs one', async () => {
    const d1 = new FakeD1();
    addActivity(d1, { min_age: 21, alcohol_centred: 1, sentiment_mark: 5 });
    const next = addActivity(d1, { min_age: 21, sentiment_mark: 4 });
    const out = await pick(d1);
    assert.equal(picked(out), next.public_id);
    assert.equal(questionOf(out), 'age');
    assert.equal(out.factsSkipped, 1);
  });

  test('when every pick needs two missing facts, the best one goes out with the first question', async () => {
    const d1 = new FakeD1();
    const only = addActivity(d1, { min_age: 21, alcohol_centred: 1 });
    const out = await pick(d1);
    assert.equal(picked(out), only.public_id);
    assert.equal(questionOf(out), 'age');
  });

  test('price, distance and transport never cause a question', async () => {
    const d1 = new FakeD1();
    const far = addActivity(d1, { price_amount: 50_000, latitude: 37.75, longitude: -122.5, normal_reach_minutes: 5 });
    const out = await pick(d1, { transport: 'walk', when: [free('2026-12-12T08:00:00', '2026-12-12T23:00:00')] });
    assert.equal(picked(out), far.public_id);
    assert.equal(out.pick.question, null);
  });

  test('each lasting question once: asked on a served or waiting pick, or answered, it is not asked again', async () => {
    for (const [state, outcome] of [['served', null], ['waiting', null], ['dropped', 'skipped']]) {
      const d1 = new FakeD1();
      const old = addActivity(d1, { sentiment_mark: 1 });
      const bar = addActivity(d1, { min_age: 21, sentiment_mark: 5 });
      asked(d1, old, 'age', { state, outcome });
      const out = await pick(d1);
      assert.equal(picked(out), bar.public_id, state);
      assert.equal(questionOf(out), null, `${state} ${outcome}`);
    }
  });

  test('a lasting question on a pick that was never served and got no answer can be asked again', async () => {
    for (const state of ['dropped', 'expired']) {
      const d1 = new FakeD1();
      const old = addActivity(d1, { sentiment_mark: 1 });
      addActivity(d1, { min_age: 21, sentiment_mark: 5 });
      asked(d1, old, 'age', { state });
      assert.equal(questionOf(await pick(d1)), 'age', state);
    }
  });

  test('a fact Muse sent counts as held: no question, and the filter tests it', async () => {
    const d1 = new FakeD1();
    const a = addActivity(d1, { hours_kind: null });
    addSession(d1, a.id, { starts_at: utc('2026-12-12T20:00:00'), for_group: 'women' });
    fact(d1, 'gender', 'female', 'muse');
    const out = await pick(d1);
    assert.equal(picked(out), a.public_id);
    assert.equal(questionOf(out), null);
  });

  test("the person's words win over Muse's for the same fact", async () => {
    const d1 = new FakeD1();
    addActivity(d1, { min_age: 21 });
    fact(d1, 'birth_year', 1990, 'muse');
    fact(d1, 'birth_year', 2010, 'person');
    const out = await pick(d1);
    assert.equal(out.pick, null);
    assert.deepEqual(removedBy(out), { eligibility: 1 });
  });

  test('a daily check applies the bar to the chosen pick', async () => {
    const d1 = new FakeD1();
    addActivity(d1, { min_age: 21, alcohol_centred: 1, sentiment_mark: 5 });
    addActivity(d1, { sentiment_mark: 3 });
    const out = await pick(d1, {}, { reason: 'daily' });
    assert.equal(out.pick, null);
    assert.equal(out.factsSkipped, 1);
  });
});
