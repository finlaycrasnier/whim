// The price factor (the cost half of effort scaling), the chill or go-big draw, and the score the ranking and the
// daily bar read. San Francisco's usual spend and cost step are both $28 (provisional.js).
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { drawNumber, goBigChance, pickActivity, priceFactor, readRequestInputs, BELOW_DAILY_BAR } from '../../src/matching/index.js';
import { BIG_FACTOR_BELOW, costStepCents, SCORE_VALUES_VERSION, USUAL_SPEND_CENTS } from '../../src/matching/provisional.js';
import { FakeD1, sqliteAvailable } from '../support/fake-d1.js';
import { addActivity, addHours, addPerson, addRecommendation, CENTRE } from '../support/activities.js';

const skip = sqliteAvailable ? false : 'node:sqlite is not available in this Node version';

// 10:00 on Friday 11 December 2026 in San Francisco.
const NOW = new Date('2026-12-11T18:00:00Z');
const TODAY = '2026-12-11';
const TZ = 'America/Los_Angeles';
const SAT_EVENING = { start: '2026-12-12T19:00:00-08:00', end: '2026-12-12T23:00:00-08:00' };
const HERE = { where: CENTRE, transport: 'walk' };
const PERSON = `u_${'a'.repeat(32)}`;
const personN = (n) => `u_${String(n).padStart(32, '0')}`;
const round2 = (x) => Math.round(x * 100) / 100;

async function pick(d1, args = {}, { personId = null, reason = 'asked', now = NOW } = {}) {
  const read = readRequestInputs({ when: [SAT_EVENING], ...HERE, ...args }, now, { firstPick: reason === 'first', city: 'san_francisco' });
  assert.equal(read.ok, true, read.error);
  return pickActivity(d1, { personId, reason, inputs: read.value, now });
}
const picked = (out) => (out.pick ? out.pick.activity.public_id : null);

// A person whose go-big chance is 1: they joined more than 14 days ago and no big pick went out.
function goBigPerson(d1, personId = PERSON) {
  addPerson(d1, personId, '2026-11-01T00:00:00Z');
  return personId;
}

// The live-test case: a mark-5 recital at $65, and a mark-4 activity at $20.
function recitalAndCheap(d1) {
  const recital = addActivity(d1, { public_id: 'recital', sentiment_mark: 5, price_amount: 6500 });
  const cheap = addActivity(d1, { public_id: 'cheap', sentiment_mark: 4, price_amount: 2000 });
  return { recital, cheap };
}

describe('the price factor', () => {
  test('the design\'s worked values: usual spend $25, step $25', () => {
    assert.equal(priceFactor(0, 2500, 2500), 1);
    assert.equal(round2(priceFactor(3000, 2500, 2500)), 0.87);
    assert.equal(round2(priceFactor(7200, 2500, 2500)), 0.27);
    assert.equal(round2(priceFactor(10000, 2500, 2500)), 0.13);
  });

  test('1 at or below the usual spend, and 1 with no price or no usual spend', () => {
    assert.equal(priceFactor(2500, 2500, 2500), 1);
    assert.equal(priceFactor(100, 2500, 2500), 1);
    assert.equal(priceFactor(null, 2500, 2500), 1);
    assert.equal(priceFactor(9000, null, null), 1);
  });

  test('San Francisco starts at $28 with a $28 step: $56 halves the factor, and only above it is big', () => {
    assert.equal(USUAL_SPEND_CENTS.san_francisco, 2800);
    assert.equal(costStepCents(USUAL_SPEND_CENTS.san_francisco), 2800);
    assert.equal(priceFactor(5600, 2800, 2800), 0.5);
    assert.equal(priceFactor(5600, 2800, 2800) < BIG_FACTOR_BELOW, false);
    assert.equal(priceFactor(5601, 2800, 2800) < BIG_FACTOR_BELOW, true);
    assert.equal(round2(priceFactor(6500, 2800, 2800)), 0.4);
  });
});

describe('the score: rank mark times the price factor', { skip }, () => {
  test('chill: a mark-5 activity at $65 loses to a mark-4 activity at $20', async () => {
    const d1 = new FakeD1();
    const { cheap } = recitalAndCheap(d1);
    for (const personId of [null, PERSON]) {
      const out = await pick(d1, {}, { personId });
      assert.equal(picked(out), cheap.public_id, String(personId));
      assert.equal(out.pick.draw, 'chill');
      assert.equal(out.pick.score, 4);
      assert.equal(out.pick.isBig, false);
    }
  });

  test('go big: the $65 activity wins on its mark, and it counts as big', async () => {
    const d1 = new FakeD1();
    const { recital } = recitalAndCheap(d1);
    const personId = goBigPerson(d1);
    const out = await pick(d1, {}, { personId });
    assert.equal(picked(out), recital.public_id);
    assert.deepEqual(
      [out.pick.draw, out.pick.goBigChance, out.pick.score, round2(out.pick.priceFactor), out.pick.factorApplied, out.pick.isBig],
      ['go_big', 1, 5, 0.4, 1, true],
    );
    assert.deepEqual(out.ranking, { draw: 'go_big', goBigChance: 1, version: SCORE_VALUES_VERSION });
  });

  test('go big forces nothing: when the best activity is cheap, it still wins', async () => {
    const d1 = new FakeD1();
    addActivity(d1, { sentiment_mark: 3, price_amount: 9000 });
    const best = addActivity(d1, { sentiment_mark: 5, price_amount: 0 });
    const out = await pick(d1, {}, { personId: goBigPerson(d1) });
    assert.equal(picked(out), best.public_id);
    assert.equal(out.pick.draw, 'go_big');
    assert.equal(out.pick.isBig, false);
  });

  test('an unknown price uses the normal price; with both unknown the factor is 1', async () => {
    // A venue with listed hours: open land (always_open) with no price counts as free instead.
    const ALL_WEEK = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];
    const d1 = new FakeD1();
    const venue = addActivity(d1, { sentiment_mark: 5, price_amount: null, normal_price_amount: 6500, hours_kind: 'listed' });
    addHours(d1, venue.id, ALL_WEEK, '00:00', '23:59');
    const out = await pick(d1);
    assert.equal(round2(out.pick.priceFactor), 0.4);
    assert.equal(out.pick.isBig, true);
    assert.deepEqual([out.pick.scoreParts.price_cents, out.pick.scoreParts.price_source], [6500, 'normal']);
    // The normal price makes it lose to a $20 mark 4, as a $65 price would.
    const cheap = addActivity(d1, { sentiment_mark: 4, price_amount: 2000 });
    assert.equal(picked(await pick(d1)), cheap.public_id);

    const d2 = new FakeD1();
    const other = addActivity(d2, { sentiment_mark: 5, price_amount: null, normal_price_amount: null, hours_kind: 'listed' });
    addHours(d2, other.id, ALL_WEEK, '00:00', '23:59');
    const none = await pick(d2);
    assert.deepEqual([none.pick.priceFactor, none.pick.score, none.pick.isBig], [1, 5, false]);
    assert.deepEqual([none.pick.scoreParts.price_cents, none.pick.scoreParts.price_source], [null, 'none']);
    // A known price wins over the normal price, free included.
    const d3 = new FakeD1();
    addActivity(d3, { sentiment_mark: 5, price_amount: 0, normal_price_amount: 9000 });
    const free = await pick(d3);
    assert.deepEqual([free.pick.priceFactor, free.pick.scoreParts.price_source, free.pick.scoreParts.price_cents], [1, 'price', 0]);
  });

  test('a budget sets the factor to 1 for every activity, and the cost filter still removes what costs more', async () => {
    const d1 = new FakeD1();
    const { recital, cheap } = recitalAndCheap(d1);
    const within = await pick(d1, { budget: 100 });
    assert.equal(picked(within), recital.public_id);
    assert.equal(within.pick.draw, 'chill');
    assert.equal(within.pick.factorApplied, 1);
    assert.equal(within.pick.score, 5);
    // The chill factor and the big mark are still worked out.
    assert.equal(round2(within.pick.priceFactor), 0.4);
    assert.equal(within.pick.isBig, true);
    assert.equal(within.pick.scoreParts.budget_stated, true);

    const below = await pick(d1, { budget: 50 });
    assert.equal(picked(below), cheap.public_id);
    assert.equal(below.counts.removed.cost, 1);
  });

  test('the daily bar reads the score: a lone mark-5 $65 activity goes out only when asked, or on a go-big draw', async () => {
    const d1 = new FakeD1();
    addActivity(d1, { public_id: 'recital', sentiment_mark: 5, price_amount: 6500 });
    const daily = await pick(d1, {}, { reason: 'daily' });
    assert.equal(daily.pick, null);
    assert.equal(daily.resultReason, BELOW_DAILY_BAR);
    assert.deepEqual(daily.ranking, { draw: 'chill', goBigChance: 0, version: SCORE_VALUES_VERSION });

    const asked = await pick(d1, {}, { reason: 'asked' });
    assert.equal(picked(asked), 'recital');
    assert.equal(round2(asked.pick.score), 2);
    assert.equal(asked.pick.bar, null);

    const goBig = await pick(d1, {}, { reason: 'daily', personId: goBigPerson(d1) });
    assert.equal(picked(goBig), 'recital');
    assert.deepEqual([goBig.pick.draw, goBig.pick.score, goBig.pick.bar], ['go_big', 5, 4]);
  });

  test('score_parts holds every part of the score', async () => {
    const d1 = new FakeD1();
    // About 3.2 km from the city centre: on foot that is 52 minutes each way, past a normal reach of 30.
    addActivity(d1, { latitude: 37.7599, longitude: -122.4148, normal_reach_minutes: 30, sentiment_mark: 5, price_amount: 4200 });
    const out = await pick(d1, {}, { personId: PERSON });
    const parts = out.pick.scoreParts;
    assert.deepEqual(
      { ...parts, price_factor: round2(parts.price_factor), factor_applied: round2(parts.factor_applied) },
      {
        mark: 5,
        far_step: 1,
        like_step: 0,
        same_kind_step: 0,
        rank_mark: 4,
        price_cents: 4200,
        price_source: 'price',
        usual_spend_cents: 2800,
        cost_step_cents: 2800,
        usual_spend_source: 'city',
        spend_yeses: 0,
        price_factor: 0.71,
        factor_applied: 0.71,
        draw: 'chill',
        go_big_chance: 0,
        budget_stated: false,
        // The person stated no dislikes, so the model check did not run.
        check: { answer: 'skipped', factor: 1, why: 'no_dislikes' },
      },
    );
    assert.equal(out.pick.score, 4 * parts.price_factor);
    assert.equal(out.pick.rankMark, 4);
  });

  test('nothing passed the filters: no draw ran', async () => {
    const d1 = new FakeD1();
    const out = await pick(d1);
    assert.equal(out.pick, null);
    assert.equal(out.ranking, null);
  });
});

describe('the draw', { skip }, () => {
  test('the chance: 0 on the day a big pick went out, 0.5 after 7 days, 1 after 14 days or more', () => {
    const big = (lastBigAt) => ({ joinedAt: '2026-01-01T00:00:00Z', lastBigAt });
    // 09:00 and 23:59 on 11 December in San Francisco.
    assert.equal(goBigChance(big('2026-12-11T17:00:00Z'), TODAY, TZ), 0);
    assert.equal(goBigChance(big('2026-12-12T07:59:00Z'), TODAY, TZ), 0);
    assert.equal(goBigChance(big('2026-12-04T17:00:00Z'), TODAY, TZ), 0.5);
    assert.equal(goBigChance(big('2026-11-27T17:00:00Z'), TODAY, TZ), 1);
    assert.equal(goBigChance(big('2026-10-01T17:00:00Z'), TODAY, TZ), 1);
    // With no big pick, it counts from when the person joined. With no row, the person joins now.
    assert.equal(goBigChance({ joinedAt: '2026-12-04T17:00:00Z', lastBigAt: null }, TODAY, TZ), 0.5);
    assert.equal(goBigChance({ joinedAt: '2026-12-11T17:00:00Z', lastBigAt: null }, TODAY, TZ), 0);
    assert.equal(goBigChance(null, TODAY, TZ), 0);
    // A join time later than the request (clock drift) gives 0.
    assert.equal(goBigChance({ joinedAt: '2026-12-20T00:00:00Z', lastBigAt: null }, TODAY, TZ), 0);
  });

  test('the chance comes from the database: the last served big pick, else the join time', async () => {
    const d1 = new FakeD1();
    const a = addActivity(d1, { sentiment_mark: 3 });
    addActivity(d1, { sentiment_mark: 4 });
    const chance = async (personId) => (await pick(d1, {}, { personId })).ranking.goBigChance;

    // Joined 7 days ago, no big pick.
    addPerson(d1, personN(1), '2026-12-04T18:00:00Z');
    assert.equal(await chance(personN(1)), 0.5);

    // A big pick served this morning.
    addPerson(d1, personN(2), '2026-11-01T00:00:00Z');
    addRecommendation(d1, { personId: personN(2), activityId: a.id, createdAt: '2026-12-11T16:00:00Z', localDay: TODAY, servedAt: '2026-12-11T16:00:00Z', isBig: 1 });
    assert.equal(await chance(personN(2)), 0);

    // A big pick served 7 days ago, and an older one before it.
    addPerson(d1, personN(3), '2026-11-01T00:00:00Z');
    addRecommendation(d1, { personId: personN(3), activityId: a.id, createdAt: '2026-11-20T18:00:00Z', localDay: '2026-11-20', servedAt: '2026-11-20T18:00:00Z', isBig: 1 });
    addRecommendation(d1, { personId: personN(3), activityId: a.id, createdAt: '2026-12-04T18:00:00Z', localDay: '2026-12-04', servedAt: '2026-12-04T18:00:00Z', isBig: 1 });
    assert.equal(await chance(personN(3)), 0.5);

    // A pick that is not big, served yesterday, does not reset the chance: a go-big draw that picked a cheap activity.
    addPerson(d1, personN(4), '2026-11-01T00:00:00Z');
    addRecommendation(d1, { personId: personN(4), activityId: a.id, createdAt: '2026-12-10T18:00:00Z', localDay: '2026-12-10', servedAt: '2026-12-10T18:00:00Z', isBig: 0 });
    assert.equal(await chance(personN(4)), 1);

    // A big pick that was dropped never went out, so it does not reset it either.
    addPerson(d1, personN(5), '2026-11-01T00:00:00Z');
    addRecommendation(d1, { personId: personN(5), activityId: a.id, state: 'dropped', reason: 'daily', createdAt: '2026-12-09T18:00:00Z', localDay: '2026-12-09', isBig: 1 });
    assert.equal(await chance(personN(5)), 1);

    // A big daily pick the person never answered (still waiting) went out, so it resets it.
    addPerson(d1, personN(7), '2026-11-01T00:00:00Z');
    addRecommendation(d1, { personId: personN(7), activityId: a.id, state: 'waiting', reason: 'daily', createdAt: '2026-12-04T18:00:00Z', localDay: '2026-12-04', isBig: 1 });
    assert.equal(await chance(personN(7)), 0.5);

    // Another person's big pick does not count.
    addPerson(d1, personN(6), '2026-11-01T00:00:00Z');
    assert.equal(await chance(personN(6)), 1);
  });

  test('the draw is the same for the same person and day, and goes big when its number is below the chance', async () => {
    const d1 = new FakeD1();
    recitalAndCheap(d1);
    // Joined 7 days ago: a chance of 0.5. Find one person whose number for today is below it and one above.
    let low = null;
    let high = null;
    for (let i = 10; i < 200 && (low === null || high === null); i++) {
      const n = drawNumber(personN(i), TODAY);
      assert.ok(n >= 0 && n < 1);
      if (n < 0.5 && low === null) low = personN(i);
      if (n >= 0.5 && high === null) high = personN(i);
    }
    addPerson(d1, low, '2026-12-04T18:00:00Z');
    addPerson(d1, high, '2026-12-04T18:00:00Z');
    for (let i = 0; i < 3; i++) {
      const a = await pick(d1, {}, { personId: low });
      assert.deepEqual([a.pick.draw, a.pick.goBigChance, picked(a)], ['go_big', 0.5, 'recital']);
      const b = await pick(d1, {}, { personId: high });
      assert.deepEqual([b.pick.draw, b.pick.goBigChance, picked(b)], ['chill', 0.5, 'cheap']);
    }
    assert.equal(drawNumber(PERSON, TODAY), drawNumber(PERSON, TODAY));
    assert.notEqual(drawNumber(PERSON, TODAY), drawNumber(PERSON, '2026-12-12'));
  });

  test('a first pick is always chill; a request with no person is chill with a chance of 0', async () => {
    const d1 = new FakeD1();
    const { cheap } = recitalAndCheap(d1);
    const personId = goBigPerson(d1);
    const first = await pick(d1, {}, { personId, reason: 'first' });
    assert.equal(picked(first), cheap.public_id);
    // The chance is still worked out, for the log.
    assert.deepEqual([first.pick.draw, first.pick.goBigChance], ['chill', 1]);

    const nobody = await pick(d1, {}, { personId: null });
    assert.deepEqual([nobody.pick.draw, nobody.pick.goBigChance, picked(nobody)], ['chill', 0, cheap.public_id]);
  });
});
