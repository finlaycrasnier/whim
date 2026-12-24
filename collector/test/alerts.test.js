// The alert email to the owner (src/alerts.js): what counts as a fault, the message, and the send path in the 00:30
// timer, with a stand-in for the send_email binding. Addresses here are made up (example.com).
import { test, beforeEach, afterEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import { sqliteAvailable } from '../../worker/test/support/fake-d1.js';
import {
  buildAlert, citiesOf, cityHistory, mailer, rawMessage, readLogErrors, DB_ERROR_MIN, DISCOVERY_GAP_DAYS, LOG_SAMPLE_MAX,
} from '../src/alerts.js';
import { runTimer, NIGHT_CRON } from '../src/timer.js';
import { Db } from '../src/db.js';
import { AREA_LIST } from '../src/areas.js';
import { SOURCES_BY_CITY } from '../src/sources.js';
import { fakeKv, makeEnv, timerDeps } from './support.js';

const skip = !sqliteAvailable;
const TO = 'owner@example.com';
const FROM = 'whim@example.com';
const CITY_KEYS = AREA_LIST.map((a) => a.key);

let warn;
beforeEach(() => {
  warn = mock.method(console, 'warn', () => {});
});
afterEach(() => warn.mock.restore());

// ---- Pure: what counts as a fault ----

const data = (over = {}) => ({
  day: '2026-12-18', sources_read: 10, sources_passed: 8, failed_jobs: 0, records: { live: 5 }, held: [], blocked: [],
  used: {}, caps_hit: [], line: '2026-12-18: 8 of 10 sources read well, 40 items seen', ...over,
});
const TODAY = '2026-12-19';

// History rows for one city: [[day, passedRuns], ...], on the city's first source.
const rowsFor = (city, days) => days.map(([day, passed]) => ({ source_id: SOURCES_BY_CITY[city][0], day, runs: 1, passed }));
// Every city passing on each of the given days, except those in `except`.
const allCities = (days, except = {}) => CITY_KEYS.flatMap((k) => rowsFor(k, days.map((d) => [d, except[k]?.includes(d) ? 0 : 1])));
const alertFor = (over = {}, rows = allCities(['2026-12-16', '2026-12-17', '2026-12-18']), memoryFirst = {}) =>
  buildAlert({ data: data(), lastDiscovery: '2026-12-18', cities: citiesOf(rows, memoryFirst, TODAY), today: TODAY, ...over });

test('a clean day has no fault and no email text', () => {
  const a = alertFor();
  assert.deepEqual(a.faults, []);
  assert.equal(a.subject, '');
  assert.equal(a.body, '');
});

test('the removed faults send nothing: caps, a day with no pass, failed jobs, model jobs, stopped sources', () => {
  const a = alertFor({
    data: data({
      caps_hit: ['d1_rows_read', 'queue_ops', 'neurons'], used: { d1_rows_read: 1000000 }, sources_read: 6, sources_passed: 0,
      failed_jobs: 30, records: { failed: 90, held: 90 }, held: ['foopee'], blocked: ['eventbrite'],
    }),
  });
  assert.deepEqual(a.faults, []);
  assert.equal(a.subject, '');
});

test('no discovery for 3 days is a fault, and 2 days, a quiet day or no discovery yet is not', () => {
  assert.equal(DISCOVERY_GAP_DAYS, 3);
  assert.deepEqual(alertFor({ lastDiscovery: '2026-12-17' }).faults, [], 'the quiet day of an every-second-day cadence');
  assert.deepEqual(alertFor({ lastDiscovery: '2026-12-16' }).faults, [], '2 days');
  assert.deepEqual(alertFor({ lastDiscovery: null }).faults, []);
  const a = alertFor({ lastDiscovery: '2026-12-15' });
  assert.deepEqual(a.faults.map((f) => f.code), ['discovery_missing']);
  assert.match(a.body, /has not started any source since 15 December 2026/);
});

test('a city with no pass in its last 3 runs is a fault, and one pass among them clears it', () => {
  const none = alertFor({}, allCities(['2026-12-14', '2026-12-16', '2026-12-17', '2026-12-18'], { london: ['2026-12-16', '2026-12-17', '2026-12-18'] }));
  assert.deepEqual(none.faults.map((f) => f.code), ['city:london']);
  assert.match(none.faults[0].text, /No London source read well in its last 3 runs \(2026-12-16, 2026-12-17, 2026-12-18\)/);
  assert.equal(none.subject, 'Whim: no London source read well in 3 runs');
  // The pass on the 16th is among the last three runs.
  assert.deepEqual(alertFor({}, allCities(['2026-12-16', '2026-12-17', '2026-12-18'], { london: ['2026-12-17', '2026-12-18'] })).faults, []);
  // Two failing runs after a pass are not three.
  assert.deepEqual(alertFor({}, allCities(['2026-12-15', '2026-12-17', '2026-12-18'], { london: ['2026-12-17', '2026-12-18'] })).faults, []);
});

test('the last 3 runs are the days the city read, so a gap of days between them counts as one run each', () => {
  // London read on the 10th, 14th and 18th only (a weekly cadence or a skipped day), and none passed.
  const a = alertFor({}, [
    ...allCities(['2026-12-16', '2026-12-17', '2026-12-18'], {}).filter((r) => SOURCES_BY_CITY.london[0] !== r.source_id),
    ...rowsFor('london', [['2026-12-10', 0], ['2026-12-14', 0], ['2026-12-18', 0]]),
  ]);
  assert.deepEqual(a.faults.map((f) => f.code), ['city:london']);
});

test('a city that never had a pass is a fault only more than 2 days after it was first seen', () => {
  const watfordFailing = (first) => alertFor({}, [...allCities(['2026-12-17', '2026-12-18']).filter((r) => r.source_id !== SOURCES_BY_CITY.watford[0]), ...rowsFor('watford', [['2026-12-17', 0], ['2026-12-18', 0]])], { watford: first });
  assert.deepEqual(watfordFailing('2026-12-17').faults, [], 'first seen 2 days ago');
  const late = watfordFailing('2026-12-16');
  assert.deepEqual(late.faults.map((f) => f.code), ['city:watford']);
  assert.match(late.faults[0].text, /No Watford source has read well in its 2 runs since 16 December 2026/);
  assert.equal(late.subject, 'Whim: no Watford source has ever read well');
});

test('a city whose sources never ran at all is a fault after 2 days, from the day it was first seen', () => {
  const rows = allCities(['2026-12-17', '2026-12-18']).filter((r) => SOURCES_BY_CITY.london[0] !== r.source_id);
  assert.deepEqual(alertFor({}, rows, { london: '2026-12-17' }).faults, []);
  const a = alertFor({}, rows, { london: '2026-12-15' });
  assert.deepEqual(a.faults.map((f) => f.code), ['city:london']);
  assert.match(a.faults[0].text, /No London source has run since 15 December 2026, which is 4 days/);
  // A city never seen before is new today: no fault.
  assert.deepEqual(alertFor({}, rows, {}).faults, []);
});

test('3 database errors in the connector log are a fault, 2 are not, and the text says when only some was read', () => {
  assert.equal(DB_ERROR_MIN, 3);
  const a = alertFor({ logErrors: { errors: 3, checked: 20, total: 300 } });
  assert.equal(a.subject, 'Whim: the connector logged database errors');
  assert.match(a.body, /logged 3 database errors yesterday \(found in 20 of 300 log entries checked/);
  assert.deepEqual(alertFor({ logErrors: { errors: 2, checked: 20, total: 300 } }).faults, []);
  assert.deepEqual(alertFor({ logErrors: null }).faults, []);
});

test('the email lists only the faults not yet sent, and names the first in the subject', () => {
  const over = { logErrors: { errors: 3, checked: 3, total: 3 }, lastDiscovery: '2026-12-15' };
  const both = alertFor(over);
  assert.equal(both.subject, 'Whim: the connector logged database errors (and 1 more)');
  assert.match(both.body, /2 things need a look/);
  assert.ok(both.body.endsWith('2026-12-18: 8 of 10 sources read well, 40 items seen'));
  assert.doesNotMatch(both.body + both.subject, /\u2014/, 'no em dash');
  const one = alertFor({ ...over, sent: ['db_error'] });
  assert.equal(one.faults.length, 2);
  assert.deepEqual(one.fresh.map((f) => f.code), ['discovery_missing']);
  assert.equal(one.subject, 'Whim: the collector stopped reading sources');
  assert.doesNotMatch(one.body, /database error/);
  assert.equal(alertFor({ ...over, sent: ['db_error', 'discovery_missing'] }).subject, '');
});

// ---- The message ----

// A body with its wrapped lines joined, for matching a phrase.
const flat = (text) => text.replace(/\s+/g, ' ');
const parts = (raw) => {
  const [head, ...rest] = raw.split('\r\n\r\n');
  return { headers: Object.fromEntries(head.split('\r\n').map((l) => [l.slice(0, l.indexOf(':')), l.slice(l.indexOf(':') + 2)])), body: rest.join('\r\n\r\n') };
};

test('the raw message has the headers a mail server needs, CRLF line ends and plain ASCII text', () => {
  const body = `A short line.\n${'word '.repeat(60).trim()}\nlast`;
  const raw = rawMessage({ from: FROM, to: TO, subject: 'Whim: test', body, nowMs: Date.parse('2026-12-19T00:30:00Z'), id: 'abc123' });
  assert.doesNotMatch(raw, /(?<!\r)\n/, 'no bare line feed');
  const { headers, body: text } = parts(raw);
  assert.equal(headers.From, `Whim <${FROM}>`);
  assert.equal(headers.To, TO);
  assert.equal(headers.Subject, 'Whim: test');
  assert.equal(headers.Date, 'Sat, 19 Dec 2026 00:30:00 +0000');
  assert.equal(headers['Message-ID'], '<abc123@example.com>');
  assert.equal(headers['MIME-Version'], '1.0');
  assert.match(headers['Content-Type'], /^text\/plain; charset=us-ascii$/);
  assert.ok(text.endsWith('\r\n'));
  for (const line of text.split('\r\n')) assert.ok(line.length <= 76, `line of ${line.length}`);
  assert.equal(text.split('\r\n').filter((l) => l.startsWith('word')).length > 1, true, 'the long line is wrapped');
});

test('a subject cannot add a header, and text outside ASCII is replaced', () => {
  const raw = rawMessage({ from: FROM, to: TO, subject: 'Whim: caf\u00e9\r\nBcc: other@example.com', body: 'Caf\u00e9 \u2014 open', nowMs: 0 });
  const { headers, body } = parts(raw);
  assert.equal(headers.Bcc, undefined);
  assert.equal(headers.Subject, 'Whim: caf? Bcc: other@example.com');
  assert.equal(body, 'Caf? ? open\r\n');
  assert.throws(() => rawMessage({ from: FROM, to: 'a b@example.com', subject: 's', body: 'b', nowMs: 0 }), /not valid/);
  assert.throws(() => rawMessage({ from: FROM, to: 'x@example.com\r\nBcc: y@example.com', subject: 's', body: 'b', nowMs: 0 }), /not valid/);
});

test('the sender exists only when the binding, the secret and the sender are all set and valid', () => {
  class Message {
    constructor(from, to, raw) {
      Object.assign(this, { from, to, raw });
    }
  }
  const sent = [];
  const binding = { send: async (m) => sent.push(m) };
  assert.equal(mailer({}, Message), null, 'nothing set');
  assert.equal(mailer({ ALERT: binding, ALERT_FROM: FROM }, Message), null, 'no secret');
  assert.equal(mailer({ ALERT_TO: TO, ALERT_FROM: FROM }, Message), null, 'no binding');
  assert.equal(mailer({ ALERT: binding, ALERT_TO: TO }, Message), null, 'no sender');
  assert.equal(warn.mock.callCount(), 1, 'a bad address is warned about once, without the address');
  assert.equal(mailer({ ALERT: binding, ALERT_TO: 'not an address', ALERT_FROM: FROM }, Message), null);
  assert.ok(warn.mock.calls.every((c) => !JSON.stringify(c.arguments).includes('not an address')));
  const m = mailer({ ALERT: binding, ALERT_TO: TO, ALERT_FROM: FROM }, Message);
  return m.send('raw text').then(() => {
    assert.equal(sent.length, 1);
    assert.deepEqual({ ...sent[0] }, { from: FROM, to: TO, raw: 'raw text' });
  });
});

// ---- The log read ----

// A key-value store that can list by prefix, as the LOG store does.
function listingLog() {
  const kv = fakeKv();
  kv.lists = [];
  kv.gets = 0;
  const get = kv.get.bind(kv);
  kv.get = async (key, type) => {
    kv.gets += 1;
    return get(key, type);
  };
  kv.list = async ({ prefix, limit = 1000 }) => {
    kv.lists.push({ prefix, limit });
    const keys = [...kv.map.keys()].filter((k) => k.startsWith(prefix)).sort().slice(0, limit).map((name) => ({ name }));
    return { keys, list_complete: true };
  };
  return kv;
}
const logEntry = (kv, ts, kind) => kv.map.set(`log:${ts}:aa${kv.map.size}`, JSON.stringify({ ts, kind }));

test('the log read lists one day with one call and reads at most 20 entries, spread over the day', async () => {
  const kv = listingLog();
  for (let i = 0; i < 100; i += 1) logEntry(kv, `2026-12-18T${String(Math.floor(i / 5)).padStart(2, '0')}:${String((i % 5) * 10).padStart(2, '0')}:00.000Z`, i === 50 ? 'db_error' : 'tool_call');
  logEntry(kv, '2026-12-17T23:59:00.000Z', 'db_error');
  logEntry(kv, '2026-12-19T00:01:00.000Z', 'db_error');
  const out = await readLogErrors(kv, '2026-12-18');
  assert.deepEqual(kv.lists, [{ prefix: 'log:2026-12-18T', limit: 1000 }]);
  assert.equal(kv.gets, LOG_SAMPLE_MAX);
  assert.equal(out.total, 100);
  assert.equal(out.checked, 20);
  assert.equal(out.errors, 1, 'entry 50 is one of every fifth entry');
});

test('a small log is read whole, and a log that cannot be read gives null', async () => {
  const kv = listingLog();
  logEntry(kv, '2026-12-18T01:00:00.000Z', 'tool_call');
  logEntry(kv, '2026-12-18T02:00:00.000Z', 'db_error');
  logEntry(kv, '2026-12-18T03:00:00.000Z', 'db_error');
  assert.deepEqual(await readLogErrors(kv, '2026-12-18'), { errors: 2, checked: 3, total: 3 });
  assert.equal(await readLogErrors(null, '2026-12-18'), null);
  assert.equal(await readLogErrors({ list: async () => { throw new Error('KV down'); } }, '2026-12-18'), null);
});

// ---- The send path in the 00:30 timer ----

function fakeMail({ fail = false } = {}) {
  const sent = [];
  return {
    from: FROM,
    to: TO,
    sent,
    async send(raw) {
      if (fail) throw new Error(`the destination ${TO} is not verified`);
      sent.push(raw);
    },
  };
}

// An env at `now` (UTC text) with each city's first source having run on `days`, passed unless listed in failing.
function envAt(now, { days = [], failing = {}, discoveredOn = null, everyDays = 1 } = {}) {
  const env = makeEnv({ now });
  env.log = listingLog();
  for (const d of days) {
    for (const k of CITY_KEYS) {
      const id = SOURCES_BY_CITY[k][0];
      env.d1.db.exec(`INSERT OR IGNORE INTO collector_sources (id) VALUES ('${id}')`);
      env.d1.db.exec(`INSERT INTO collector_runs (source_id, started_at, ended_at, result, item_count) VALUES ('${id}', '${d}T10:00:05Z', '${d}T10:05:00Z', '${failing[k]?.includes(d) ? 'failed' : 'passed'}', 5)`);
    }
  }
  env.d1.db.exec(`UPDATE collector_state SET every_days = ${everyDays}, last_discovery_on = ${discoveredOn ? `'${discoveredOn}'` : 'NULL'} WHERE id = 1`);
  return env;
}
const healthy = (now, extra = {}) => {
  const day = (offset) => new Date(Date.parse(now) - offset * 86400000).toISOString().slice(0, 10);
  return envAt(now, { days: [day(3), day(2), day(1)], discoveredOn: day(1), ...extra });
};
const night = async (env, mail) => {
  const deps = { ...(await timerDeps(env)), mail };
  const out = await runTimer(deps, NIGHT_CRON);
  return { out, deps };
};
const state = (env) => env.d1.rows('SELECT * FROM collector_state WHERE id = 1')[0];
const statusData = (env) => [...env.log.map.values()].map((v) => JSON.parse(v)).filter((e) => e.kind === 'collector_run').at(-1)?.data;
const NON_MONDAY = '2026-12-19T00:30:00Z';
const MONDAY = '2026-12-21T00:30:00Z';

const DAY = 86400000;
const iso = (ms) => new Date(ms).toISOString().slice(0, 10);
const memoryOf = (env) => JSON.parse(state(env).alert_memory);
const dbErrors = (env, day, n = DB_ERROR_MIN) => {
  for (let i = 0; i < n; i += 1) logEntry(env.log, `${day}T09:0${i}:00.000Z`, 'db_error');
};
// Moves to the next night. Each city's first source reads on the day that ended, unless it is in `failing`.
function nextNight(env, { failing = [], discovery = true } = {}) {
  env.nowMs += DAY;
  const day = iso(env.nowMs - DAY);
  for (const k of CITY_KEYS) {
    env.d1.db.exec(`INSERT INTO collector_runs (source_id, started_at, ended_at, result, item_count) VALUES ('${SOURCES_BY_CITY[k][0]}', '${day}T10:00:05Z', '${day}T10:05:00Z', '${failing.includes(k) ? 'failed' : 'passed'}', 5)`);
  }
  if (discovery) env.d1.db.exec(`UPDATE collector_state SET last_discovery_on = '${day}' WHERE id = 1`);
}

test('a clean night sends nothing, on a Monday as on any day', { skip }, async () => {
  for (const now of [NON_MONDAY, MONDAY]) {
    const env = healthy(now);
    const mail = fakeMail();
    await night(env, mail);
    assert.equal(mail.sent.length, 0);
    assert.equal(statusData(env).alert, 'no faults');
    assert.equal(state(env).alert_fault_on, null);
    assert.equal(state(env).alert_summary_on, null);
    assert.equal(state(env).last_status_on, iso(Date.parse(now) - DAY));
    assert.deepEqual(memoryOf(env).sent, []);
  }
});

test('the removed faults send nothing at night, and stay in the status line', { skip }, async () => {
  const env = healthy(NON_MONDAY);
  env.d1.db.exec("INSERT INTO collector_usage (day, counter, used) VALUES ('2026-12-18', 'd1_rows_read', 1000000)");
  env.d1.db.exec("INSERT INTO collector_usage (day, counter, used) VALUES ('2026-12-18', 'neurons', 8169)");
  env.d1.db.exec("INSERT INTO collector_sources (id, status, reason) VALUES ('foopee', 'held', 'too few items')");
  dbErrors(env, '2026-12-18', DB_ERROR_MIN - 1);
  const mail = fakeMail();
  await night(env, mail);
  assert.equal(mail.sent.length, 0);
  assert.equal(statusData(env).alert, 'no faults');
  assert.equal(statusData(env).faults, undefined);
  assert.match(statusData(env).line, /held: foopee; caps reached: neurons, d1_rows_read/);
});

test('a fault that lasts emails once, and again only after it cleared and came back', { skip }, async () => {
  const env = healthy(NON_MONDAY);
  dbErrors(env, '2026-12-18');
  const mail = fakeMail();
  await night(env, mail);
  assert.equal(mail.sent.length, 1);
  assert.equal(parts(mail.sent[0]).headers.To, TO);
  assert.equal(parts(mail.sent[0]).headers.Subject, 'Whim: the connector logged database errors');
  assert.match(mail.sent[0], /2026-12-18: /, 'the status line is in the body');
  assert.equal(state(env).alert_fault_on, '2026-12-19');
  assert.deepEqual(memoryOf(env).sent, ['db_error']);
  nextNight(env);
  dbErrors(env, '2026-12-19');
  await night(env, mail);
  assert.equal(mail.sent.length, 1, 'still there: no email');
  assert.equal(statusData(env).alert, 'no new faults');
  assert.equal(statusData(env).faults.length, 1);
  nextNight(env);
  await night(env, mail);
  assert.equal(mail.sent.length, 1);
  assert.deepEqual(memoryOf(env).sent, [], 'cleared: forgotten');
  nextNight(env);
  dbErrors(env, '2026-12-21');
  await night(env, mail);
  assert.equal(mail.sent.length, 2);
});

test('a new fault during an old one sends one email that lists only the new one', { skip }, async () => {
  const env = healthy(NON_MONDAY);
  dbErrors(env, '2026-12-18');
  const mail = fakeMail();
  await night(env, mail);
  for (let i = 0; i < 3; i += 1) {
    nextNight(env, { failing: ['london'] });
    dbErrors(env, iso(env.nowMs - DAY));
    await night(env, mail);
  }
  assert.equal(mail.sent.length, 2);
  assert.equal(parts(mail.sent[1]).headers.Subject, 'Whim: no London source read well in 3 runs');
  assert.doesNotMatch(mail.sent[1], /database error/);
  assert.deepEqual(memoryOf(env).sent, ['db_error', 'city:london']);
});

test('a second run on the same day sends nothing, and a new fault waits for the next night', { skip }, async () => {
  const env = healthy(NON_MONDAY);
  env.d1.db.exec("UPDATE collector_state SET alert_fault_on = '2026-12-19' WHERE id = 1");
  dbErrors(env, '2026-12-18');
  const mail = fakeMail();
  await night(env, mail);
  assert.equal(mail.sent.length, 0);
  assert.equal(statusData(env).alert, 'a fault email already went out today');
  assert.deepEqual(memoryOf(env).sent, []);
});

test('a night with a log that cannot be read does not forget the database fault', { skip }, async () => {
  const env = healthy(NON_MONDAY);
  env.d1.db.exec(`UPDATE collector_state SET alert_memory = '{"sent":["db_error"]}' WHERE id = 1`);
  env.log.list = async () => {
    throw new Error('KV down');
  };
  await night(env, fakeMail());
  assert.deepEqual(memoryOf(env).sent, ['db_error']);
});

test('a discovery that stopped emails at 3 days and not before, through the night run', { skip }, async () => {
  const mail = fakeMail();
  const two = envAt(NON_MONDAY, { days: ['2026-12-15', '2026-12-16'], discoveredOn: '2026-12-16' });
  await night(two, mail);
  assert.equal(mail.sent.length, 0);
  nextNight(two, { discovery: false });
  two.d1.db.exec("DELETE FROM collector_runs WHERE started_at >= '2026-12-19'");
  await night(two, mail);
  assert.equal(mail.sent.length, 1);
  assert.match(flat(mail.sent[0]), /has not started any source since 16 December 2026/);
});

test('an old alert_memory value parses, keeps the day each city was first seen, and a bad one does no harm', { skip }, async () => {
  const env = healthy(NON_MONDAY);
  env.d1.db.exec(`UPDATE collector_state SET alert_memory = '{"flagged":["foopee"],"first":{"london":"2026-12-01"}}' WHERE id = 1`);
  const mail = fakeMail();
  await night(env, mail);
  assert.equal(mail.sent.length, 0);
  assert.equal(memoryOf(env).first.london, '2026-12-01');
  assert.equal(memoryOf(env).flagged, undefined);
  for (const bad of ['{}', '[1]', '{"sent":"db_error"}', 'null']) {
    const other = healthy(NON_MONDAY);
    other.d1.db.exec(`UPDATE collector_state SET alert_memory = '${bad}' WHERE id = 1`);
    await night(other, mail);
    assert.deepEqual(memoryOf(other).sent, [], bad);
  }
});

test('a failed send is caught, writes one log entry without the address, and leaves the day open for tomorrow', { skip }, async () => {
  const env = healthy(NON_MONDAY);
  dbErrors(env, '2026-12-18');
  const { out } = await night(env, fakeMail({ fail: true }));
  assert.equal(out.status.startsWith('2026-12-18'), true, 'the status line is still written');
  const entries = [...env.log.map.values()].map((v) => JSON.parse(v)).filter((e) => e.kind === 'collector_alert');
  assert.equal(entries.length, 1);
  assert.equal(entries[0].data.sent, false);
  assert.match(entries[0].data.message, /the destination <recipient> is not verified/);
  assert.equal(JSON.stringify([...env.log.map.values()]).includes(TO), false);
  assert.equal(state(env).alert_fault_on, null, 'no email went out, so the day is not marked');
  assert.equal(state(env).last_status_on, '2026-12-18');
  assert.equal(statusData(env).alert, 'send failed');
  assert.deepEqual(memoryOf(env).sent, [], 'a failed send marks nothing as sent');
  nextNight(env);
  dbErrors(env, '2026-12-19');
  const mail = fakeMail();
  await night(env, mail);
  assert.equal(mail.sent.length, 1, 'retried the next night');
  assert.deepEqual(memoryOf(env).sent, ['db_error']);
});

test('with no sender set the collector sends nothing, reads no log and adds no query', { skip }, async () => {
  const off = healthy(NON_MONDAY);
  dbErrors(off, '2026-12-18');
  const on = healthy(NON_MONDAY);
  dbErrors(on, '2026-12-18');
  const a = await night(off, null);
  const b = await night(on, fakeMail());
  assert.equal(off.log.lists.length, 0);
  assert.equal(off.log.gets, 0);
  assert.equal(statusData(off).alert, undefined);
  assert.equal(state(off).alert_fault_on, null);
  assert.equal(state(off).alert_memory, null);
  assert.equal(b.deps.db.queries - a.deps.db.queries, 1, 'one query more with the sender set');
  assert.equal(on.log.lists.length, 1);
});

test('a database without the alert columns still runs, and sends nothing', { skip }, async () => {
  const env = healthy(NON_MONDAY);
  env.d1.db.exec('ALTER TABLE collector_state DROP COLUMN alert_fault_on');
  env.d1.db.exec('ALTER TABLE collector_state DROP COLUMN alert_summary_on');
  env.d1.db.exec('ALTER TABLE collector_state DROP COLUMN alert_memory');
  dbErrors(env, '2026-12-18');
  const mail = fakeMail();
  const { out } = await night(env, mail);
  assert.equal(mail.sent.length, 0);
  assert.equal(out.status.startsWith('2026-12-18'), true);
  assert.equal(state(env).last_status_on, '2026-12-18');
});

test('the city history reads the runs through the source index, with no table scan', { skip }, async () => {
  const env = healthy(NON_MONDAY);
  const plans = [];
  const prepare = env.d1.prepare.bind(env.d1);
  env.d1.prepare = (sql) => {
    const stmt = prepare(sql);
    return {
      bind(...values) {
        if (/FROM collector_runs/.test(sql)) plans.push(env.d1.db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...values).map((r) => r.detail).join('\n'));
        return stmt.bind(...values);
      },
    };
  };
  const rows = await cityHistory(new Db(env.d1), '2026-12-19');
  assert.equal(rows.length, 9, 'three cities, three days');
  assert.equal(plans.length, 1);
  assert.match(plans[0], /SEARCH (collector_runs|r) USING (COVERING )?INDEX sqlite_autoindex_collector_runs_1 \(source_id=\? AND started_at>\? AND started_at<\?\)/);
  assert.doesNotMatch(plans[0], /SCAN (collector_runs|r)\b/);
});
