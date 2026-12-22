// The person vector: the weights per piece of evidence, one weight per activity, the removal by "went, and would
// not go again", the starting profile counted as 8, the scaling to length 1, a person with no vector, the input
// counter and the rebuild rule.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildPersonVector,
  ensurePersonVector,
  recommendationEvidence,
  weighActivities,
} from '../../src/learning/taste.js';
import { dot, scaleToUnit, vectorFromHex, vectorToHex } from '../../src/learning/vectors.js';
import { saveDetailsRequest, saveOutcome, saveReply } from '../../src/records.js';
import { TASTE_SCORE_VALUES_VERSION } from '../../src/matching/provisional.js';
import { FakeD1, sqliteAvailable } from '../support/fake-d1.js';
import {
  addActivity,
  addInterviewAnswer,
  addPerson,
  addRecommendation,
  addVector,
  setActiveVersion,
  TASTE_VERSION,
} from '../support/activities.js';

const skip = sqliteAvailable ? false : 'node:sqlite is not available in this Node version';
const PERSON = `u_${'a'.repeat(32)}`;
const OTHER = `u_${'b'.repeat(32)}`;
const NOW = '2026-12-12T12:00:00Z';
const close = (a, b, eps = 1e-6) => assert.ok(Math.abs(a - b) < eps, `${a} is not ${b}`);
const length = (v) => Math.sqrt(dot(v, v));
const e = (i, n = 4) => Float32Array.from({ length: n }, (_, j) => (j === i ? 1 : 0));
const none = { yesAt: null, signAt: null, detailsAt: null, outcome: null, wouldGoAgain: null, reportedAt: null };

describe('the weight of one recommendation', () => {
  test('each kind of evidence has its weight from the design', () => {
    assert.deepEqual(recommendationEvidence({ ...none, outcome: 'went', wouldGoAgain: 1, reportedAt: 't3' }), { weight: 1, at: 't3' });
    assert.deepEqual(recommendationEvidence({ ...none, yesAt: 't1' }), { weight: 0.3, at: 't1' });
    assert.deepEqual(recommendationEvidence({ ...none, yesAt: 't1', outcome: 'unknown', reportedAt: 't2' }), { weight: 0.3, at: 't1' });
    assert.deepEqual(recommendationEvidence({ ...none, yesAt: 't1', outcome: 'went', reportedAt: 't2' }), { weight: 0.3, at: 't2' });
    assert.deepEqual(recommendationEvidence({ ...none, yesAt: 't1', outcome: 'did_not_go', reportedAt: 't2' }), { weight: 0.1, at: 't2' });
    assert.deepEqual(recommendationEvidence({ ...none, detailsAt: 't1' }), { weight: 0.1, at: 't1' });
    assert.deepEqual(recommendationEvidence({ ...none, signAt: 't1' }), { weight: 0.1, at: 't1' });
  });

  test('a yes outweighs a request for details on the same pick', () => {
    assert.deepEqual(recommendationEvidence({ ...none, detailsAt: 't1', yesAt: 't2' }), { weight: 0.3, at: 't2' });
  });

  test('"went, and would not go again" is a removal, and no evidence gives nothing', () => {
    assert.deepEqual(recommendationEvidence({ ...none, yesAt: 't1', outcome: 'went', wouldGoAgain: 0, reportedAt: 't2' }), { remove: true, at: 't2' });
    assert.equal(recommendationEvidence(none), null);
    assert.equal(recommendationEvidence({ ...none, outcome: 'did_not_go', reportedAt: 't2' }), null);
  });
});

describe('one weight per activity', () => {
  test('the strongest positive evidence stands, and a later weaker one does not lower it', () => {
    const { own } = weighActivities([
      { activityId: 1, kind: 'own', weight: 0.3, at: '2026-12-01' },
      { activityId: 1, kind: 'own', weight: 1, at: '2026-12-02' },
      { activityId: 1, kind: 'own', weight: 0.1, at: '2026-12-03' },
      { activityId: 2, kind: 'own', weight: 0.1, at: '2026-12-01' },
      { activityId: 2, kind: 'own', weight: 0.3, at: '2026-12-02' },
    ]);
    assert.deepEqual([...own], [[1, 1], [2, 0.3]]);
  });

  test('"went, and would not go again" removes every earlier like, inside the starting profile too', () => {
    const out = weighActivities([
      { activityId: 1, kind: 'profile_like', at: '2026-12-01' },
      { activityId: 1, kind: 'remove', at: '2026-12-05' },
      { activityId: 2, kind: 'own', weight: 1, at: '2026-12-02' },
      { activityId: 2, kind: 'remove', at: '2026-12-06' },
      { activityId: 3, kind: 'profile_like', at: '2026-12-01' },
    ]);
    assert.deepEqual(out.profile, [3]);
    assert.deepEqual([...out.own], []);
  });

  test('a like after the removal counts again', () => {
    const out = weighActivities([
      { activityId: 1, kind: 'remove', at: '2026-12-01' },
      { activityId: 1, kind: 'own', weight: 1, at: '2026-12-09' },
    ]);
    assert.deepEqual([...out.own], [[1, 1]]);
  });

  test('an activity in the starting profile counts there only', () => {
    const out = weighActivities([
      { activityId: 1, kind: 'profile_like', at: '2026-12-01' },
      { activityId: 1, kind: 'own', weight: 1, at: '2026-12-02' },
    ]);
    assert.deepEqual(out.profile, [1]);
    assert.equal(out.own.size, 0);
  });
});

describe('building the vector', () => {
  test('the result has length 1', () => {
    const vectors = new Map([
      [1, scaleToUnit([1, 2, 0, 0])],
      [2, scaleToUnit([0, 1, 3, 1])],
    ]);
    const v = buildPersonVector({ profile: [1], own: new Map([[2, 0.3]]) }, vectors);
    close(length(v), 1);
  });

  test('the starting profile is scaled to length 1 and counts as 8 likes', () => {
    const vectors = new Map([[1, e(0)], [2, e(1)], [3, e(2)]]);
    // Two interview likes: the profile is (e0 + e1) / √2, times 8. One outing they would repeat adds e2 once.
    const v = buildPersonVector({ profile: [1, 2], own: new Map([[3, 1]]) }, vectors);
    const s = 8 / Math.SQRT2;
    const n = Math.sqrt(2 * s * s + 1);
    close(v[0], s / n, 1e-6);
    close(v[1], s / n, 1e-6);
    close(v[2], 1 / n, 1e-6);
  });

  test('with no starting profile the first like sets the profile alone', () => {
    const vectors = new Map([[1, e(0)], [2, e(1)]]);
    const v = buildPersonVector({ profile: [], own: new Map([[1, 0.1]]) }, vectors);
    assert.deepEqual(Array.from(v), [1, 0, 0, 0]);
    const two = buildPersonVector({ profile: [], own: new Map([[1, 1], [2, 0.3]]) }, vectors);
    close(two[0] / two[1], 1 / 0.3);
  });

  test('no evidence, or evidence with no vector, gives no person vector', () => {
    assert.equal(buildPersonVector({ profile: [], own: new Map() }, new Map([[1, e(0)]])), null);
    assert.equal(buildPersonVector({ profile: [9], own: new Map([[8, 1]]) }, new Map([[1, e(0)]])), null);
    assert.equal(buildPersonVector({ profile: [1], own: new Map() }, new Map()), null);
  });

  test('a vector survives the hex round trip that storage uses', () => {
    const v = scaleToUnit([0.1, -0.2, 0.3, 0.4]);
    assert.deepEqual(vectorFromHex(vectorToHex(v)), v);
    assert.equal(vectorFromHex(''), null);
    assert.equal(vectorFromHex('ABC'), null);
  });
});

describe('the person vector in the database', { skip }, () => {
  // Three activities with orthogonal vectors, and a person who joined on 1 December.
  function setup() {
    const d1 = new FakeD1();
    const a = addActivity(d1);
    const b = addActivity(d1);
    const c = addActivity(d1);
    addVector(d1, a.id, [1, 0, 0, 0]);
    addVector(d1, b.id, [0, 1, 0, 0]);
    addVector(d1, c.id, [0, 0, 1, 0]);
    addPerson(d1, PERSON, '2026-12-01T00:00:00Z');
    setActiveVersion(d1);
    return { d1, a, b, c };
  }
  const tasteRow = (d1) => d1.rows('SELECT * FROM taste_numbers WHERE person_id = ?', PERSON)[0];
  const counter = (d1, p = PERSON) => d1.rows('SELECT input_counter FROM people WHERE id = ?', p)[0].input_counter;

  test('a person with no evidence has no vector, and the empty build is stored with its version', async () => {
    const { d1 } = setup();
    const out = await ensurePersonVector(d1, PERSON, TASTE_VERSION, NOW);
    assert.deepEqual(out, { vector: null, built: true });
    const row = tasteRow(d1);
    assert.equal(row.person_vector, null);
    assert.equal(row.embedding_version, null);
    assert.equal(row.built_with_embedding_version, TASTE_VERSION);
    assert.equal(row.score_values_version, TASTE_SCORE_VALUES_VERSION);
    assert.equal(row.built_at_counter, 0);
    // Nothing changed, so the next request reads the stored row and builds nothing.
    assert.deepEqual(await ensurePersonVector(d1, PERSON, TASTE_VERSION, NOW), { vector: null, built: false });
  });

  test('when D1 refuses writes for its daily limit, the build is used and not stored; another write fault still throws', async () => {
    const { d1 } = setup();
    d1.refuseWrites();
    assert.deepEqual(await ensurePersonVector(d1, PERSON, TASTE_VERSION, NOW), { vector: null, built: true });
    assert.equal(d1.count('taste_numbers'), 0);
    d1.refuseWrites('D1_ERROR: the operation exceeded its timeout');
    await assert.rejects(ensurePersonVector(d1, PERSON, TASTE_VERSION, NOW), /timeout/);
  });

  test('no person, or no people row yet, builds nothing and writes nothing', async () => {
    const { d1 } = setup();
    assert.deepEqual(await ensurePersonVector(d1, null, TASTE_VERSION, NOW), { vector: null, built: false });
    assert.deepEqual(await ensurePersonVector(d1, OTHER, TASTE_VERSION, NOW), { vector: null, built: false });
    assert.equal(d1.count('taste_numbers'), 0);
  });

  test('interview likes build the vector, and a "would not do" adds nothing', async () => {
    const { d1, a, b, c } = setup();
    addInterviewAnswer(d1, { personId: PERSON, activityId: a.id, position: 1 });
    addInterviewAnswer(d1, { personId: PERSON, activityId: b.id, position: 2 });
    addInterviewAnswer(d1, { personId: PERSON, activityId: c.id, picture: 2, answer: 'would_not_do' });
    const { vector, built } = await ensurePersonVector(d1, PERSON, TASTE_VERSION, NOW);
    assert.equal(built, true);
    close(vector[0], Math.SQRT1_2);
    close(vector[1], Math.SQRT1_2);
    assert.equal(vector[2], 0);
    const stored = vectorFromHex(d1.rows('SELECT hex(person_vector) AS h FROM taste_numbers')[0].h);
    assert.deepEqual(stored, vector);
    assert.equal(tasteRow(d1).embedding_version, TASTE_VERSION);
  });

  test('the counter rises with each reply, outcome and request for details, and only for the person\'s own pick', async () => {
    const { d1, a } = setup();
    const rec = addRecommendation(d1, { personId: PERSON, activityId: a.id, createdAt: '2026-12-10T12:00:00Z', localDay: '2026-12-10' });
    addPerson(d1, OTHER, '2026-12-01T00:00:00Z');
    await saveReply(d1, { personId: PERSON, id: rec, answer: 'yes', at: '2026-12-10T13:00:00Z' });
    assert.equal(counter(d1), 1);
    await saveOutcome(d1, { personId: PERSON, id: rec, went: true, again: true, at: '2026-12-11T13:00:00Z' });
    assert.equal(counter(d1), 2);
    await saveDetailsRequest(d1, { personId: PERSON, id: rec, at: '2026-12-11T14:00:00Z' });
    assert.equal(counter(d1), 3);
    // Another person sending this person's id writes nothing and raises nothing.
    await saveReply(d1, { personId: OTHER, id: rec, answer: 'yes', at: '2026-12-10T13:00:00Z' });
    await saveOutcome(d1, { personId: OTHER, id: rec, went: true, at: '2026-12-11T13:00:00Z' });
    await saveDetailsRequest(d1, { personId: OTHER, id: rec, at: '2026-12-11T14:00:00Z' });
    assert.equal(counter(d1, OTHER), 0);
    assert.equal(counter(d1), 3);
  });

  test('a raised counter makes the next request build again, from the newest rows', async () => {
    const { d1, a, b } = setup();
    addInterviewAnswer(d1, { personId: PERSON, activityId: a.id });
    const first = await ensurePersonVector(d1, PERSON, TASTE_VERSION, NOW);
    assert.deepEqual(Array.from(first.vector), [1, 0, 0, 0]);

    const rec = addRecommendation(d1, { personId: PERSON, activityId: b.id, createdAt: '2026-12-10T12:00:00Z', localDay: '2026-12-10' });
    await saveOutcome(d1, { personId: PERSON, id: rec, went: true, again: true, at: '2026-12-11T13:00:00Z' });
    const second = await ensurePersonVector(d1, PERSON, TASTE_VERSION, NOW);
    assert.equal(second.built, true);
    // 8 × the starting profile plus 1 × the outing.
    close(second.vector[0], 8 / Math.sqrt(65));
    close(second.vector[1], 1 / Math.sqrt(65));
    assert.equal(tasteRow(d1).built_at_counter, 1);
    assert.equal((await ensurePersonVector(d1, PERSON, TASTE_VERSION, NOW)).built, false);
  });

  test('"went, and would not go again" removes the interview like of that activity', async () => {
    const { d1, a, b } = setup();
    addInterviewAnswer(d1, { personId: PERSON, activityId: a.id, at: '2026-12-01T12:00:00Z' });
    addInterviewAnswer(d1, { personId: PERSON, activityId: b.id, position: 2, at: '2026-12-01T12:00:00Z' });
    const rec = addRecommendation(d1, { personId: PERSON, activityId: a.id, createdAt: '2026-12-10T12:00:00Z', localDay: '2026-12-10' });
    await saveReply(d1, { personId: PERSON, id: rec, answer: 'yes', at: '2026-12-10T13:00:00Z' });
    await saveOutcome(d1, { personId: PERSON, id: rec, went: true, again: false, at: '2026-12-11T13:00:00Z' });
    const { vector } = await ensurePersonVector(d1, PERSON, TASTE_VERSION, NOW);
    assert.deepEqual(Array.from(vector), [0, 1, 0, 0]);
  });

  test('a yes counts 0.3, a request for details 0.1, and the newest outcome counts', async () => {
    const { d1, a, b, c } = setup();
    const r1 = addRecommendation(d1, { personId: PERSON, activityId: a.id, createdAt: '2026-12-08T12:00:00Z', localDay: '2026-12-08' });
    const r2 = addRecommendation(d1, { personId: PERSON, activityId: b.id, createdAt: '2026-12-09T12:00:00Z', localDay: '2026-12-09' });
    const r3 = addRecommendation(d1, { personId: PERSON, activityId: c.id, createdAt: '2026-12-10T12:00:00Z', localDay: '2026-12-10' });
    await saveReply(d1, { personId: PERSON, id: r1, answer: 'yes', at: '2026-12-08T13:00:00Z' });
    await saveDetailsRequest(d1, { personId: PERSON, id: r2, at: '2026-12-09T13:00:00Z' });
    await saveReply(d1, { personId: PERSON, id: r3, answer: 'not_now', at: '2026-12-10T13:00:00Z' });
    let { vector } = await ensurePersonVector(d1, PERSON, TASTE_VERSION, NOW);
    close(vector[0] / vector[1], 3);
    assert.equal(vector[2], 0);
    // A first report says they did not go, a newer one says they went and would go again: the newer counts.
    await saveOutcome(d1, { personId: PERSON, id: r2, went: false, at: '2026-12-10T09:00:00Z' });
    await saveOutcome(d1, { personId: PERSON, id: r2, went: true, again: true, at: '2026-12-11T09:00:00Z' });
    ({ vector } = await ensurePersonVector(d1, PERSON, TASTE_VERSION, NOW));
    close(vector[1] / vector[0], 1 / 0.3);
  });

  test('an unknown outcome, or one the agent only inferred, never counts as a visit; the person\'s own answer does', async () => {
    const { d1, a, b } = setup();
    const r1 = addRecommendation(d1, { personId: PERSON, activityId: a.id, createdAt: '2026-12-08T12:00:00Z', localDay: '2026-12-08' });
    const r2 = addRecommendation(d1, { personId: PERSON, activityId: b.id, createdAt: '2026-12-09T12:00:00Z', localDay: '2026-12-09' });
    await saveReply(d1, { personId: PERSON, id: r1, answer: 'yes', at: '2026-12-08T13:00:00Z' });
    await saveReply(d1, { personId: PERSON, id: r2, answer: 'yes', at: '2026-12-09T13:00:00Z' });
    // Newer than the yes: an inferred "went, would go again" on a, an unknown from the person on b.
    await saveOutcome(d1, { personId: PERSON, id: r1, outcome: 'went', source: 'muse', again: true, at: '2026-12-10T09:00:00Z' });
    await saveOutcome(d1, { personId: PERSON, id: r2, outcome: 'unknown', at: '2026-12-10T09:00:00Z' });
    let { vector } = await ensurePersonVector(d1, PERSON, TASTE_VERSION, NOW);
    // Both still weigh as a yes (0.3), so they are equal.
    close(vector[0] / vector[1], 1);
    // The person then says they went to a and would go again: that counts 1, over b's yes.
    await saveOutcome(d1, { personId: PERSON, id: r1, outcome: 'went', source: 'person', again: true, at: '2026-12-10T10:00:00Z' });
    ({ vector } = await ensurePersonVector(d1, PERSON, TASTE_VERSION, NOW));
    close(vector[0] / vector[1], 1 / 0.3);
    // A later inferred "did not go" does not undo what the person said.
    await saveOutcome(d1, { personId: PERSON, id: r1, outcome: 'did_not_go', source: 'muse', at: '2026-12-11T10:00:00Z' });
    ({ vector } = await ensurePersonVector(d1, PERSON, TASTE_VERSION, NOW));
    close(vector[0] / vector[1], 1 / 0.3);
  });

  test('a new embedding version or a new score values version makes the next request build again', async () => {
    const { d1, a } = setup();
    addInterviewAnswer(d1, { personId: PERSON, activityId: a.id });
    await ensurePersonVector(d1, PERSON, TASTE_VERSION, NOW);
    // A new version with no vector for the liked activity: the build finds nothing to average.
    const next = await ensurePersonVector(d1, PERSON, 'other-model/texts-v9', NOW);
    assert.deepEqual(next, { vector: null, built: true });
    assert.equal(tasteRow(d1).built_with_embedding_version, 'other-model/texts-v9');
    assert.equal((await ensurePersonVector(d1, PERSON, TASTE_VERSION, NOW)).built, true);
    d1.db.prepare("UPDATE taste_numbers SET score_values_version = 'p0'").run();
    const again = await ensurePersonVector(d1, PERSON, TASTE_VERSION, NOW);
    assert.equal(again.built, true);
    assert.deepEqual(Array.from(again.vector), [1, 0, 0, 0]);
  });

  test('a build does not overwrite numbers when the counter moved during it', async () => {
    const { d1, a } = setup();
    addInterviewAnswer(d1, { personId: PERSON, activityId: a.id });
    // Raise the counter between the read of the state and the write, as a reply arriving at the same moment would.
    let raised = false;
    d1.beforeEach = (sql) => {
      if (!raised && sql.includes('INSERT INTO taste_numbers')) {
        raised = true;
        d1.db.prepare('UPDATE people SET input_counter = input_counter + 1 WHERE id = ?').run(PERSON);
      }
    };
    await ensurePersonVector(d1, PERSON, TASTE_VERSION, NOW);
    assert.equal(d1.count('taste_numbers'), 0);
    d1.beforeEach = () => {};
    assert.equal((await ensurePersonVector(d1, PERSON, TASTE_VERSION, NOW)).built, true);
    assert.equal(tasteRow(d1).built_at_counter, 1);
  });
});
