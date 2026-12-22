// The usual spend: the city's value, raised by the prices of the activities the person said yes to
// (src/learning/spend.js). Each test stores past picks and yeses, then reads what a pick applied. San Francisco
// starts at $28, Watford at £18 and London at £17.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { mcpDeps } from '../../src/index.js';
import { handleMcp } from '../../src/mcp.js';
import { pickActivity, readRequestInputs } from '../../src/matching/index.js';
import { YES_PRICES_SQL } from '../../src/matching/query.js';
import { CITIES } from '../../src/cities.js';
import { FakeD1, sqliteAvailable } from '../support/fake-d1.js';
import { addActivity, addPerson, addRecommendation, addVector, setActiveVersion, withSfZone } from '../support/activities.js';

const skip = sqliteAvailable ? false : 'node:sqlite is not available in this Node version';

const NOW = new Date('2026-12-11T18:00:00Z');
const PERSON = `u_${'a'.repeat(32)}`;
const OTHER = `u_${'b'.repeat(32)}`;

// People who join now, so their go-big chance is 0 and the draw is chill. joinedAt moves it.
function database(joinedAt = '2026-12-11T18:00:00Z') {
  const d1 = new FakeD1();
  addPerson(d1, PERSON, joinedAt);
  addPerson(d1, OTHER, joinedAt);
  return d1;
}

// A past activity, which matching no longer offers. fields.price_amount is what a yes to it counts, unless given.
const past = (d1, fields = {}) => addActivity(d1, { kind: 'film', status: 'ended', ...fields });

let clock = 0;
// A yes to a past pick, stored as savePick stores it: the price the score used in score_parts, and the listed price
// with its currency. Each yes is a day later than the one before. used: undefined stores no score_parts.
function sayYes(d1, { activity, used, listed = null, currency = 'USD', personId = PERSON, answer = 'yes' }) {
  clock += 1;
  const at = new Date(Date.parse('2026-08-01T18:00:00Z') + clock * 86_400_000).toISOString().replace('.000Z', 'Z');
  const id = addRecommendation(d1, { personId, activityId: activity.id, createdAt: at, servedAt: at, localDay: at.slice(0, 10), isBig: 0 });
  d1.db
    .prepare('UPDATE recommendations SET price_amount = ?, currency = ?, score_parts = ? WHERE id = ?')
    .run(listed, listed === null ? null : currency, used === undefined ? null : JSON.stringify({ price_cents: used }), id);
  d1.db.prepare('INSERT INTO replies (recommendation_id, person_id, answer, replied_at) VALUES (?, ?, ?, ?)').run(id, personId, answer, at);
}
// One yes for each price, each to its own activity.
const sayYesTo = (d1, prices) => {
  for (const cents of prices) sayYes(d1, { activity: past(d1), used: cents, listed: cents });
};

async function pick(d1, { personId = PERSON, city = 'san_francisco', reason = 'asked', ...args } = {}) {
  const read = readRequestInputs({ where: CITIES[city].centre, transport: 'walk', ...args }, NOW, { city });
  assert.equal(read.ok, true, read.error);
  return pickActivity(d1, { personId, reason, inputs: read.value, now: NOW });
}

// What a pick applied: [usual spend, cost step, source, yeses].
async function applied(d1, opts = {}) {
  const city = opts.city ?? 'san_francisco';
  if (d1.rows('SELECT id FROM activities WHERE city = ? AND status = ?', city, 'live').length === 0) {
    addActivity(d1, { city, currency: CITIES[city].currency, ...CITIES[city].centre, price_amount: 0 });
  }
  const p = (await pick(d1, opts)).pick.scoreParts;
  return [p.usual_spend_cents, p.cost_step_cents, p.usual_spend_source, p.spend_yeses];
}

describe('the usual spend a pick applies', { skip }, () => {
  test('with no yes it is the city\'s value, and so it is for a request with no person', async () => {
    const d1 = database();
    assert.deepEqual(await applied(d1), [2800, 2800, 'city', 0]);
    sayYesTo(d1, Array(6).fill(9000));
    assert.deepEqual(await applied(d1, { personId: null }), [2800, 2800, 'city', 0]);
    // Another person's yeses count for them alone.
    assert.deepEqual(await applied(d1, { personId: OTHER }), [2800, 2800, 'city', 0]);
  });

  test('four expensive yeses change nothing, and five move it halfway to the lowest of them', async () => {
    const d1 = database();
    sayYesTo(d1, [9000, 7001, 8000, 20000]);
    assert.deepEqual(await applied(d1), [2800, 2800, 'city', 4]);
    sayYesTo(d1, [30000]);
    // The two middle values are 2800 and 7001. Their mean, 4900.5, rounds to a whole cent.
    assert.deepEqual(await applied(d1), [4901, 4901, 'learned', 5]);
  });

  test('six expensive yeses raise it to the lowest of them, and the cost step with it', async () => {
    const d1 = database();
    sayYesTo(d1, [9000, 7000, 8000, 20000, 7500, 30000]);
    assert.deepEqual(await applied(d1), [7000, 7000, 'learned', 6]);
  });

  test('cheap and free yeses never lower it', async () => {
    const d1 = database();
    sayYesTo(d1, [0, 0, 0, 500, 500, 1000, 1000, 1500, 0, 0, 0, 0]);
    assert.deepEqual(await applied(d1), [2800, 2800, 'city', 12]);
  });

  test('one very expensive yes does not move it', async () => {
    const d1 = database();
    sayYesTo(d1, [90000]);
    assert.deepEqual(await applied(d1), [2800, 2800, 'city', 1]);
    // Nor once the value has risen.
    sayYesTo(d1, [6000, 6000, 6000, 6000, 6000, 6000]);
    assert.deepEqual(await applied(d1), [6000, 6000, 'learned', 7]);
  });

  test('only a yes counts', async () => {
    const d1 = database();
    for (const answer of ['not_now', 'something_else']) {
      for (let i = 0; i < 6; i++) sayYes(d1, { activity: past(d1), used: 9000, listed: 9000, answer });
    }
    assert.deepEqual(await applied(d1), [2800, 2800, 'city', 0]);
  });

  test('one activity counts once, with its newest yes', async () => {
    const d1 = database();
    const gig = past(d1);
    for (let i = 0; i < 6; i++) sayYes(d1, { activity: gig, used: 9000, listed: 9000 });
    assert.deepEqual(await applied(d1), [2800, 2800, 'city', 1]);
    // Five more activities make six. The newest yes to the gig is at $40, so $40 is the middle value.
    sayYesTo(d1, Array(5).fill(9000));
    sayYes(d1, { activity: gig, used: 4000, listed: 4000 });
    assert.deepEqual(await applied(d1), [4000, 4000, 'learned', 6]);
  });

  test('a merged copy and its kept activity count once', async () => {
    const d1 = database();
    const kept = past(d1);
    const copies = Array.from({ length: 5 }, () => past(d1));
    for (const a of [kept, ...copies]) sayYes(d1, { activity: a, used: 9000, listed: 9000 });
    assert.deepEqual(await applied(d1), [9000, 9000, 'learned', 6]);
    for (const c of copies) d1.db.prepare('UPDATE activities SET merged_into_id = ? WHERE id = ?').run(kept.id, c.id);
    assert.deepEqual(await applied(d1), [2800, 2800, 'city', 1]);
  });

  test('the price is the one the score used, else the listed price, and a yes with neither is skipped', async () => {
    const d1 = database();
    // Three with a normal price and no listed one, two from before score_parts, one where the two differ.
    for (let i = 0; i < 3; i++) sayYes(d1, { activity: past(d1), used: 6000 });
    for (let i = 0; i < 2; i++) sayYes(d1, { activity: past(d1), listed: 6000 });
    sayYes(d1, { activity: past(d1), used: 5000, listed: 9000 });
    assert.deepEqual(await applied(d1), [5000, 5000, 'learned', 6]);
    // No price known: the yes does not count.
    sayYes(d1, { activity: past(d1), used: null });
    sayYes(d1, { activity: past(d1) });
    assert.deepEqual(await applied(d1), [5000, 5000, 'learned', 6]);
  });

  test('only yeses in the request city\'s currency count, and Watford and London share pounds', async () => {
    const d1 = database();
    const uk = (city) => past(d1, { city, currency: 'GBP', ...CITIES[city].centre });
    // Three listed prices in Watford. Three in London with a normal price only, so no stored currency: the
    // activity's city gives it.
    for (let i = 0; i < 3; i++) sayYes(d1, { activity: uk('watford'), used: 5000, listed: 5000, currency: 'GBP' });
    for (let i = 0; i < 3; i++) sayYes(d1, { activity: uk('london'), used: 5000 });
    assert.deepEqual(await applied(d1), [2800, 2800, 'city', 0]);
    assert.deepEqual(await applied(d1, { city: 'watford' }), [5000, 5000, 'learned', 6]);
    assert.deepEqual(await applied(d1, { city: 'london' }), [5000, 5000, 'learned', 6]);
    // Dollar yeses stay out of the pounds.
    sayYesTo(d1, Array(12).fill(20000));
    assert.deepEqual(await applied(d1, { city: 'london' }), [5000, 5000, 'learned', 6]);
  });
});

describe('what the learned spend does to a pick', { skip }, () => {
  // A mark-5 recital at $65 and a mark-4 activity at $20. At $28 the recital's factor is 0.40, so the $20 one wins.
  function recitalAndCheap(d1) {
    addActivity(d1, { public_id: 'recital', sentiment_mark: 5, price_amount: 6500 });
    addActivity(d1, { public_id: 'cheap', sentiment_mark: 4, price_amount: 2000 });
  }
  const idOf = (out) => out.pick.activity.public_id;

  test('six expensive yeses change the winner, and the activity stops being big', async () => {
    const d1 = database();
    recitalAndCheap(d1);
    const before = await pick(d1);
    assert.equal(idOf(before), 'cheap');
    sayYesTo(d1, Array(6).fill(7000));
    const after = await pick(d1);
    assert.deepEqual([idOf(after), after.pick.draw, after.pick.factorApplied, after.pick.isBig], ['recital', 'chill', 1, false]);
    assert.equal(idOf(await pick(d1, { personId: OTHER })), 'cheap');
  });

  test('the taste score applies it too', async () => {
    const d1 = database();
    recitalAndCheap(d1);
    for (const a of d1.rows('SELECT id FROM activities')) addVector(d1, a.id, [1, 0, 0, 0]);
    setActiveVersion(d1);
    assert.equal(idOf(await pick(d1)), 'cheap');
    sayYesTo(d1, Array(6).fill(7000));
    const after = await pick(d1);
    assert.equal(idOf(after), 'recital');
    assert.deepEqual([after.pick.scoreParts.usual_spend_cents, after.pick.scoreParts.usual_spend_source], [7000, 'learned']);
  });

  test('a stated budget and a go-big draw still apply a factor of 1', async () => {
    // Usual spend $40, so a $130 activity has a chill factor of about 0.21.
    const d1 = database();
    addActivity(d1, { public_id: 'dear', sentiment_mark: 5, price_amount: 13000 });
    sayYesTo(d1, Array(6).fill(4000));
    const plain = (await pick(d1)).pick;
    assert.equal(plain.factorApplied, 0.5 ** (9000 / 4000));
    const budget = (await pick(d1, { budget: 200 })).pick;
    assert.deepEqual([budget.factorApplied, budget.isBig, budget.priceFactor], [1, true, plain.priceFactor]);

    // Joined over 14 days ago with no big pick since: the draw is go big.
    d1.db.prepare("UPDATE people SET joined_at = '2026-11-01T00:00:00Z'").run();
    const goBig = (await pick(d1)).pick;
    assert.deepEqual([goBig.draw, goBig.factorApplied, goBig.isBig, goBig.priceFactor], ['go_big', 1, true, plain.priceFactor]);
  });

  test('through the tools: a yes to a pick counts on the next pick, and score_parts stores what was used', async () => {
    const DB = database();
    const env = { DB, LOG: { put: async () => {}, get: async () => null } };
    sayYesTo(DB, Array(5).fill(6000));
    // A venue with a normal price and no listed one, so the recommendation stores no price and no currency.
    const venue = addActivity(DB, { sentiment_mark: 5, price_amount: null, normal_price_amount: 5500, hours_kind: 'listed' });
    for (const day of ['thu', 'fri', 'sat']) {
      DB.db
        .prepare("INSERT INTO opening_hours (activity_id, weekday, opens, closes, time_zone, for_group) VALUES (?, ?, '00:00', '23:59', 'America/Los_Angeles', '')")
        .run(venue.id, day);
    }
    const call = async (name, args, now) => {
      const request = new Request('https://whim.finlaycrasnier.com/mcp', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: withSfZone(name, args, env, PERSON) } }),
      });
      const deps = { ...mcpDeps(env, request, { route: '/mcp', origin: 'https://whim.finlaycrasnier.com', base: '', logData: { userId: PERSON } }), now: () => now };
      const out = (await (await handleMcp(request, deps)).json()).result;
      assert.notEqual(out.isError, true);
      return out;
    };
    const stored = () => DB.rows('SELECT price_amount, currency, score_parts FROM recommendations ORDER BY rowid DESC LIMIT 1')[0];

    const first = await call('get_activity_recommendation', { reason: 'ask' }, NOW);
    const row = stored();
    assert.deepEqual([row.price_amount, row.currency], [null, null]);
    const parts = JSON.parse(row.score_parts);
    assert.deepEqual(
      [parts.price_cents, parts.usual_spend_cents, parts.cost_step_cents, parts.usual_spend_source, parts.spend_yeses],
      [5500, 4400, 4400, 'learned', 5],
    );
    await call('record_reply', { recommendation_id: first.structuredContent.recommendation_id, choice: 'yes' }, NOW);

    addActivity(DB, { sentiment_mark: 5, price_amount: 0 });
    await call('get_activity_recommendation', { reason: 'ask' }, new Date(NOW.getTime() + 3_600_000));
    const next = JSON.parse(stored().score_parts);
    assert.deepEqual([next.usual_spend_cents, next.cost_step_cents, next.usual_spend_source, next.spend_yeses], [5500, 5500, 'learned', 6]);
    // Nothing is stored for the person outside the pick's own record.
    assert.equal(DB.rows('SELECT count(*) AS n FROM taste_numbers WHERE usual_spend_amount IS NOT NULL')[0].n, 0);
  });
});

test('SQLite reads the person\'s replies by index and scans no table', { skip }, () => {
  const d1 = new FakeD1({ activities: true });
  const plan = d1.rows(`EXPLAIN QUERY PLAN ${YES_PRICES_SQL.replace('?1', 'NULL')}`).map((r) => r.detail).join('\n');
  assert.match(plan, /SEARCH y USING INDEX replies_person \(person_id=\?\)/);
  assert.doesNotMatch(plan, /SCAN/);
});
