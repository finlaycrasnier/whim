// The data layer and the pick against a real local D1 database (workerd's SQLite) with the real migrations, and
// the real KV log. The tool handlers run as they do live, with the sign-in skipped (runtime/support.js). What
// the node --test suite checks on a stand-in, these checks run on the real thing: D1's rules for bound values,
// batches and foreign keys, the unique indexes, and the number of queries a call makes.
import { env } from 'cloudflare:test';
import { beforeEach, describe, expect, test } from 'vitest';
import { PERSON_A, PERSON_B, QUERY_BUDGET, addActivity, addSession, callTool, countingDb, resetData, rows } from './support.js';

let runNumber = 0;
const idOf = (result) => result.structuredContent.recommendation_id;

// Three activities that pass for a request at noon in San Francisco: the museum has the best mark and wins.
async function seed() {
  const museum = await addActivity({ title: 'Harbour Museum', place_name: 'Harbour Museum', sentiment_mark: 5, price_amount: 2500, link: 'https://example.com/museum' });
  const market = await addActivity({ title: 'Night Market', place_name: 'Market Hall', kind: 'food_and_drink', sentiment_mark: 4, price_amount: 0 });
  const cinema = await addActivity({ title: 'Rooftop Cinema', place_name: 'Rooftop', hours_kind: null, kind: 'film', sentiment_mark: 3, price_amount: 1500 });
  await addSession(cinema, { starts_at: '2026-12-11T03:00:00Z', ends_at: '2026-12-11T05:00:00Z' });
  return { museum, market, cinema };
}

beforeEach(async () => {
  await resetData();
});

describe('the database in the Workers runtime', () => {
  test('every migration is applied, and the schema holds the tables the code reads', async () => {
    const applied = await rows('SELECT name FROM d1_migrations ORDER BY id');
    expect(applied.length).toBe(env.TEST_MIGRATIONS.length);
    expect(applied.at(-1).name).toMatch(/^\d{4}_/);
    const tables = (await rows("SELECT name FROM sqlite_master WHERE type = 'table'")).map((t) => t.name);
    for (const name of ['activities', 'sessions', 'people', 'requests', 'recommendations', 'replies', 'history', 'collector_state']) {
      expect(tables).toContain(name);
    }
  });

  test('D1 refuses what the schema forbids: an unknown activity, a duplicate daily pick, an undefined value', async () => {
    const { museum } = await seed();
    await env.DB.prepare('INSERT INTO people (id) VALUES (?)').bind(PERSON_A).run();
    const requestId = (
      await env.DB.prepare(
        "INSERT INTO requests (person_id, reason, received_at, inputs, local_day, time_zone, result) VALUES (?, 'daily', '2026-12-10T20:00:00Z', '{}', '2026-12-10', 'America/Los_Angeles', 'pick') RETURNING id",
      ).bind(PERSON_A).first()
    ).id;
    const insertPick = (activityId) =>
      env.DB.prepare(
        "INSERT INTO recommendations (request_id, person_id, reason, local_day, activity_id, state, created_at) VALUES (?, ?, 'daily', '2026-12-10', ?, 'waiting', '2026-12-10T20:00:00Z')",
      ).bind(requestId, PERSON_A, activityId).run();

    // A recommendation for an activity that does not exist fails on the foreign key.
    await expect(insertPick(999999)).rejects.toThrow(/FOREIGN KEY/i);
    await insertPick(museum);
    // A second unasked pick for the same person and day fails on the unique index.
    await expect(insertPick(museum)).rejects.toThrow(/UNIQUE/i);
    // D1 refuses undefined as a bound value, so the code binds only null, numbers and strings.
    expect(() => env.DB.prepare('SELECT ?').bind(undefined)).toThrow();
  });

  test('a batch that fails changes nothing', async () => {
    await expect(
      env.DB.batch([
        env.DB.prepare('INSERT INTO people (id) VALUES (?)').bind(PERSON_B),
        env.DB.prepare('INSERT INTO people (id) VALUES (?)').bind('not a person id'),
      ]),
    ).rejects.toThrow();
    expect(await rows('SELECT id FROM people')).toEqual([]);
  });
});

describe('a pick, through the tool handlers', () => {
  test('a daily check picks the best activity and records the person, the request and a waiting pick', async () => {
    const { museum } = await seed();
    const out = await callTool('get_activity_recommendation', { reason: 'daily' });
    expect(out.isError).not.toBe(true);
    expect(out.structuredContent.idea).toBe('Harbour Museum');
    expect(idOf(out)).toMatch(/^r_[0-9a-f]{32}$/);

    const [request] = await rows('SELECT reason, local_day, result, filter_counts FROM requests');
    expect(request).toMatchObject({ reason: 'daily', local_day: '2026-12-10', result: 'pick' });
    expect(JSON.parse(request.filter_counts)).toMatchObject({ passed: 3 });
    const [pick] = await rows('SELECT id, person_id, activity_id, state, local_day FROM recommendations');
    expect(pick).toMatchObject({ id: idOf(out), person_id: PERSON_A, activity_id: museum, state: 'waiting', local_day: '2026-12-10' });
  });

  test('a request for tonight is served, and the same request again within 60 seconds gives the same pick', async () => {
    await seed();
    const first = await callTool('get_activity_recommendation', {});
    const again = await callTool('get_activity_recommendation', {});
    expect(idOf(again)).toBe(idOf(first));
    expect(await rows('SELECT id FROM recommendations')).toHaveLength(1);
    const results = (await rows('SELECT result FROM requests ORDER BY id')).map((r) => r.result);
    expect(results).toEqual(['pick', 'repeat']);
  });

  test('a yes records the reply and moves the pick to served', async () => {
    await seed();
    const out = await callTool('get_activity_recommendation', {});
    const reply = await callTool('record_reply', { recommendation_id: idOf(out), choice: 'yes' });
    expect(reply.isError).not.toBe(true);
    const [pick] = await rows('SELECT state FROM recommendations WHERE id = ?', idOf(out));
    expect(pick.state).toBe('served');
    const replies = await rows('SELECT recommendation_id, answer FROM replies');
    expect(replies).toEqual([{ recommendation_id: idOf(out), answer: 'yes' }]);
  });

  test('another person cannot reply to a pick that is not theirs', async () => {
    await seed();
    const out = await callTool('get_activity_recommendation', {}, { person: PERSON_A });
    const reply = await callTool('record_reply', { recommendation_id: idOf(out), choice: 'yes' }, { person: PERSON_B });
    expect(reply.isError).toBe(true);
    expect(await rows('SELECT id FROM replies')).toEqual([]);
  });

  test('the call writes its log entries to the real KV store', async () => {
    await seed();
    await callTool('get_activity_recommendation', {});
    const { keys } = await env.LOG.list({ prefix: 'log:' });
    expect(keys.length).toBeGreaterThan(0);
    const entry = JSON.parse(await env.LOG.get(keys[0].name));
    expect(entry.route).toBe('/mcp');
    expect(entry.data.userId).toBe(PERSON_A);
  });
});

describe('the query budget', () => {
  // The free plan allows 50 subrequests for each request, and every D1 call is one. A call that goes over fails.
  test.each([
    ['a daily check', 'get_activity_recommendation', { reason: 'daily' }],
    ['a request for tonight', 'get_activity_recommendation', {}],
  ])('%s stays under the budget', async (_label, name, args) => {
    await seed();
    const { db, counter } = countingDb(env.DB);
    const out = await callTool(name, args, { db });
    expect(out.isError).not.toBe(true);
    expect(counter.calls).toBeGreaterThan(0);
    expect(counter.calls).toBeLessThanOrEqual(QUERY_BUDGET);
    // Even when a batch counts for each of its statements, the pick stays inside the budget.
    expect(counter.statements).toBeLessThanOrEqual(QUERY_BUDGET);
  });

  test('a reply and a request for details stay under the budget', async () => {
    await seed();
    const picked = await callTool('get_activity_recommendation', {});
    const { db, counter } = countingDb(env.DB);
    await callTool('get_activity_details', { recommendation_id: idOf(picked) }, { db });
    const afterDetails = counter.calls;
    counter.reset();
    await callTool('record_reply', { recommendation_id: idOf(picked), choice: 'yes' }, { db });
    expect(afterDetails).toBeLessThanOrEqual(QUERY_BUDGET);
    expect(counter.calls).toBeLessThanOrEqual(QUERY_BUDGET);
  });

  test('a pick on a catalogue with hundreds of activities makes the same number of queries as one on three', async () => {
    await seed();
    const small = countingDb(env.DB);
    await callTool('get_activity_recommendation', { reason: 'daily' }, { db: small.db });
    await resetData();
    await seed();
    runNumber += 1;
    const batch = [];
    for (let i = 0; i < 300; i++) {
      batch.push(
        env.DB.prepare(
          "INSERT INTO activities (public_id, city, title, description, link, place_name, latitude, longitude, kind, setting, status, currency, duration_min_minutes, sentiment_mark, hours_kind, fixed_start) VALUES (?, 'san_francisco', ?, 'x', 'https://example.com/a', ?, 37.788, -122.4075, 'arts_and_culture', 'indoors', 'live', 'USD', 60, 3, 'always_open', 1)",
        ).bind(`rtb${String(runNumber)}-${i}`, `Bulk ${i}`, `Bulk Hall ${i}`),
      );
    }
    await env.DB.batch(batch);
    const large = countingDb(env.DB);
    const out = await callTool('get_activity_recommendation', { reason: 'daily' }, { db: large.db });
    expect(out.isError).not.toBe(true);
    expect(large.counter.calls).toBe(small.counter.calls);
  });
});
