// Helpers for the Workers runtime tests: rows written straight into the local D1 database, a call to the MCP handler
// without sign-in, and a wrapper that counts the queries a call makes.
import { env } from 'cloudflare:test';
import { mcpDeps } from '../src/index.js';
import { handleMcp } from '../src/mcp.js';

export const ORIGIN = 'https://whim.finlaycrasnier.com';
export const PERSON_A = `u_${'a'.repeat(32)}`;
export const PERSON_B = `u_${'b'.repeat(32)}`;
export const SF_ZONE = 'America/Los_Angeles';

// The Workers free plan allows 50 subrequests for each request. Every D1 call counts as one, a batch included.
export const QUERY_BUDGET = 50;

// Empties every table a test writes to. The schema and the settings row stay, so the database is at the migrated
// state. The deletes run in one batch with foreign keys deferred, so the order of the tables does not matter.
// A trigger forbids deleting an activity or a session, so the activities of earlier tests are marked ended: matching skips them.
export async function resetData() {
  const { results } = await env.DB.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all();
  const skip = (name) => name === 'settings' || name === 'activities' || name === 'sessions' || name === 'd1_migrations' || name.startsWith('sqlite_') || name.startsWith('_cf_');
  const deletes = results.map((t) => t.name).filter((name) => !skip(name)).map((name) => env.DB.prepare(`DELETE FROM ${name}`));
  await env.DB.batch([env.DB.prepare('PRAGMA defer_foreign_keys = on'), ...deletes, env.DB.prepare("UPDATE activities SET status = 'ended'")]);
}

async function insert(table, row) {
  const cols = Object.keys(row);
  const out = await env.DB.prepare(`INSERT INTO ${table} (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')}) RETURNING id`)
    .bind(...cols.map((c) => row[c]))
    .first();
  return out.id;
}

let counter = 0;

// An activity in San Francisco at Union Square, live, always open unless hours_kind is null. Returns its id.
export async function addActivity(fields = {}) {
  counter += 1;
  return insert('activities', {
    public_id: `rt${String(counter).padStart(4, '0')}`,
    city: 'san_francisco',
    title: `Runtime test activity ${counter}`,
    description: 'A test activity.',
    link: 'https://example.com/activity',
    place_name: `Runtime Hall ${counter}`,
    latitude: 37.788,
    longitude: -122.4075,
    kind: 'arts_and_culture',
    setting: 'indoors',
    status: 'live',
    currency: 'USD',
    duration_min_minutes: 60,
    sentiment_mark: 4,
    hours_kind: 'always_open',
    fixed_start: 1,
    ...fields,
  });
}

export async function addSession(activityId, fields = {}) {
  return insert('sessions', { activity_id: activityId, status: 'live', for_group: '', is_past: 0, ...fields });
}

// A person who signed up while Whim served only San Francisco (migration 0009 gives them that city).
export async function addSfPerson(personId) {
  await env.DB.prepare("INSERT INTO people (id, city) VALUES (?, 'san_francisco') ON CONFLICT (id) DO NOTHING").bind(personId).run();
}

// Noon in San Francisco on a date (UTC-8 in December).
export const noon = (date) => new Date(`${date}T20:00:00Z`);

// Wraps a D1 binding and counts what a call spends: calls (the subrequests Cloudflare counts, a batch as one) and
// statements (every statement run, a batch's statements each). Reset it between calls with counter.reset().
export function countingDb(db) {
  const counter = { calls: 0, statements: 0, reset() { this.calls = 0; this.statements = 0; } };
  const wrap = (statement) => ({
    inner: statement,
    bind: (...values) => wrap(statement.bind(...values)),
    first: (...args) => (counter.calls++, counter.statements++, statement.first(...args)),
    all: (...args) => (counter.calls++, counter.statements++, statement.all(...args)),
    run: (...args) => (counter.calls++, counter.statements++, statement.run(...args)),
    raw: (...args) => (counter.calls++, counter.statements++, statement.raw(...args)),
  });
  const counted = {
    prepare: (sql) => wrap(db.prepare(sql)),
    batch: (statements) => (counter.calls++, (counter.statements += statements.length), db.batch(statements.map((s) => s.inner ?? s))),
  };
  return { db: counted, counter };
}

// Calls one MCP tool the way the sign-in layer does after it accepts a request: handleMcp with the deps of a signed-in
// person, so the real tool code, the real D1 database and the real KV log run, and only the sign-in is skipped.
// The person is a San Francisco person and the clock is noon on `date`, San Francisco time.
export async function callTool(name, args, { person = PERSON_A, date = '2026-12-10', db = env.DB } = {}) {
  await addSfPerson(person);
  const withZone = name === 'get_activity_recommendation' && !('time_zone' in args) ? { ...args, time_zone: SF_ZONE } : args;
  const request = new Request(`${ORIGIN}/mcp`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: withZone } }),
  });
  const deps = {
    ...mcpDeps({ ...env, DB: db }, request, { route: '/mcp', origin: ORIGIN, base: '', logData: { userId: person } }),
    now: () => noon(date),
  };
  return (await (await handleMcp(request, deps)).json()).result;
}

export const rows = async (sql, ...values) => (await env.DB.prepare(sql).bind(...values).all()).results;
