// The alert email to the owner (src/alerts.js): what counts as a fault, the message, and the send path in the 00:30
// timer, with a stand-in for the send_email binding. Addresses here are made up (example.com).
import { test, beforeEach, afterEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import { sqliteAvailable } from '../../worker/test/support/fake-d1.js';
import {
  buildAlert, buildSummary, citiesOf, cityHistory, mailer, rawMessage, readLogErrors, LOG_SAMPLE_MAX,
} from '../src/alerts.js';
import { runTimer, NIGHT_CRON } from '../src/timer.js';
import { Db } from '../src/db.js';
import { AREA_LIST } from '../src/areas.js';
import { SOURCES_BY_CITY } from '../src/sources.js';
import { CAPS } from '../src/usage.js';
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
const ran = { scheduled: true, ran: true };
const TODAY = '2026-12-19';

// History rows for one city: [[day, passedRuns], ...], on the city's first source.
const rowsFor = (city, days) => days.map(([day, passed]) => ({ source_id: SOURCES_BY_CITY[city][0], day, runs: 1, passed }));
// Every city passing on each of the given days, except those in `except`.
const allCities = (days, except = {}) => CITY_KEYS.flatMap((k) => rowsFor(k, days.map((d) => [d, except[k]?.includes(d) ? 0 : 1])));
const alertFor = (over = {}, rows = allCities(['2026-12-16', '2026-12-17', '2026-12-18']), memoryFirst = {}) =>
  buildAlert({ data: data(), discovery: ran, cities: citiesOf(rows, memoryFirst, TODAY), today: TODAY, ...over });

test('a clean day has no fault and no email text', () => {
  const a = alertFor();
  assert.deepEqual(a.faults, []);
  assert.equal(a.subject, '');
  assert.equal(a.body, '');
});

test('a cap reached yesterday is a fault that names the limit in plain words and gives the number', () => {
  const a = alertFor({ data: data({ caps_hit: ['d1_rows_read'], used: { d1_rows_read: 1000000 } }) });
  assert.equal(a.faults.length, 1);
  assert.equal(a.subject, 'Whim: the collector stopped at its daily limit on database reads');
  assert.match(a.body, /- The collector reached its daily limit on database reads \(1,000,000 used, limit 1,000,000\)/);
  assert.match(a.body, /1 thing needs a look/);
});

test('the neuron cap alone is no fault and sends no email, and it stays in the status line; other caps still alert', () => {
  const line = '2026-12-18: 8 of 10 sources read well, 40 items seen; caps reached: neurons';
  const quiet = alertFor({ data: data({ caps_hit: ['neurons'], used: { neurons: 8169 }, line }) });
  assert.deepEqual(quiet.faults, []);
  assert.equal(quiet.subject, '');
  const both = alertFor({ data: data({ caps_hit: ['neurons', 'queue_ops'], used: { neurons: 8169, queue_ops: 6000 }, line }) });
  assert.deepEqual(both.faults.map((f) => f.code), ['cap:queue_ops']);
  assert.doesNotMatch(both.body, /AI model use/);
  assert.match(both.body, /caps reached: neurons/);
});

test('a discovery day with no source that passed is a fault, but a quiet day of an every-second-day cadence is not', () => {
  const quiet = data({ sources_read: 6, sources_passed: 0 });
  assert.equal(alertFor({ data: quiet }).faults[0].code, 'no_source_passed');
  assert.match(alertFor({ data: quiet }).faults[0].text, /0 of 6 passed/);
  // Every second day: no discovery was due and none ran.
  assert.deepEqual(alertFor({ data: data({ sources_read: 0, sources_passed: 0 }), discovery: { scheduled: false, ran: false } }).faults, []);
  // A discovery was due and the 10:00 run did not start.
  assert.equal(alertFor({ data: data({ sources_read: 0, sources_passed: 0 }), discovery: { scheduled: true, ran: false } }).faults[0].code, 'discovery_missing');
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

test('failed jobs above 0 are a fault', () => {
  const a = alertFor({ data: data({ failed_jobs: 3 }) });
  assert.equal(a.subject, 'Whim: 3 collector jobs failed');
  assert.match(a.body, /- 3 collector jobs failed three times yesterday/);
});

test('more than 20 model jobs ended failed or held is a fault, 20 is not', () => {
  assert.deepEqual(alertFor({ data: data({ records: { failed: 10, held: 10 } }) }).faults, []);
  const a = alertFor({ data: data({ records: { failed: 9, held: 12 } }) });
  assert.deepEqual(a.faults.map((f) => f.code), ['model_jobs']);
  assert.match(a.body, /21 records ended held or failed yesterday \(9 failed, 12 held/);
  // Records whose page does not say what they are do not count: the check did its work.
  assert.deepEqual(alertFor({ data: data({ records: { failed: 9, held: 60 }, unclear: 55 }) }).faults, []);
});

test('a source newly held or blocked is a fault, and one already known is not', () => {
  const held = data({ held: ['foopee'], blocked: ['eventbrite'] });
  const a = alertFor({ data: held });
  assert.equal(a.subject, 'Whim: 2 sources newly held or blocked');
  assert.match(a.body, /held \(its last run failed the check\): foopee; blocked \(the site refuses the collector\): eventbrite/);
  assert.deepEqual(alertFor({ data: held, known: ['foopee', 'eventbrite'] }).faults, []);
  assert.match(alertFor({ data: held, known: ['foopee'] }).body, /blocked .*: eventbrite\./);
});

test('database errors in the connector log are a fault, and say when only some of the log was read', () => {
  const a = alertFor({ logErrors: { errors: 2, checked: 20, total: 300 } });
  assert.equal(a.subject, 'Whim: the connector logged database errors');
  assert.match(a.body, /logged 2 database errors yesterday \(found in 20 of 300 log entries checked/);
  assert.deepEqual(alertFor({ logErrors: { errors: 0, checked: 20, total: 300 } }).faults, []);
  assert.deepEqual(alertFor({ logErrors: null }).faults, []);
});

test('the subject names the worst fault, counts the rest, and the body lists each with the status line', () => {
  const a = alertFor({
    data: data({ failed_jobs: 2, caps_hit: ['kv_writes'], used: { kv_writes: 100 } }),
    logErrors: { errors: 1, checked: 1, total: 1 },
  });
  assert.equal(a.subject, 'Whim: the connector logged database errors (and 2 more)');
  assert.equal(a.faults.length, 3);
  assert.match(a.body, /3 things need a look/);
  assert.match(a.body, /- The connector logged 1 database error yesterday/);
  assert.match(a.body, /- The collector reached its daily limit on log and card writes \(100 used/);
  assert.match(a.body, /- 2 collector jobs failed/);
  assert.ok(a.body.endsWith('2026-12-18: 8 of 10 sources read well, 40 items seen'));
  assert.doesNotMatch(a.body + a.subject, /\u2014/, 'no em dash');
});

test('the Monday email has one line for each city', () => {
  const weekly = AREA_LIST.map((area, i) => ({ area, passed: 3 + i, total: 9, collected: 12 * i, live: 1000 + i }));
  const m = buildSummary({ data: data(), weekly, today: '2026-12-21' });
  assert.equal(m.subject, 'Whim: all fine this week (21 December 2026)');
  assert.match(m.body, /^San Francisco: 3 of 9 sources read well, 0 new events collected, 1,000 activities live\.$/m);
  assert.match(m.body, /^Watford: 4 of 9 sources read well, 12 new events collected, 1,001 activities live\.$/m);
  assert.match(m.body, /^London: 5 of 9 sources read well, 24 new events collected, 1,002 activities live\.$/m);
  assert.match(m.body, /No fault email went out this week/);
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

test('a clean day on a Tuesday to Sunday sends nothing and leaves the alert days empty', { skip }, async () => {
  const env = healthy(NON_MONDAY);
  const mail = fakeMail();
  await night(env, mail);
  assert.equal(mail.sent.length, 0);
  assert.equal(statusData(env).alert, 'no faults');
  assert.equal(state(env).alert_fault_on, null);
  assert.equal(state(env).last_status_on, '2026-12-18');
});

test('a fault sends one email with the worst fault in the subject, and the day is remembered', { skip }, async () => {
  const env = healthy(NON_MONDAY);
  env.d1.db.exec("INSERT INTO collector_usage (day, counter, used) VALUES ('2026-12-18', 'd1_rows_read', 1000000)");
  const mail = fakeMail();
  await night(env, mail);
  assert.equal(mail.sent.length, 1);
  const { headers, body } = parts(mail.sent[0]);
  assert.equal(headers.Subject, 'Whim: the collector stopped at its daily limit on database reads');
  assert.equal(headers.To, TO);
  assert.match(flat(body), /daily limit on database reads \(1,000,000 used, limit 1,000,000\)/);
  assert.match(body, /2026-12-18: /, 'the status line is in the body');
  assert.equal(state(env).alert_fault_on, '2026-12-19');
  assert.equal(statusData(env).alert, 'fault email sent');
  assert.equal(statusData(env).faults.length, 1);
});

test('a second run on the same day sends nothing', { skip }, async () => {
  const env = healthy(NON_MONDAY);
  env.d1.db.exec("INSERT INTO collector_usage (day, counter, used) VALUES ('2026-12-18', 'd1_rows_read', 1000000)");
  const mail = fakeMail();
  await night(env, mail);
  // Run the status step again, as a repeated trigger would.
  env.d1.db.exec('UPDATE collector_state SET last_status_on = NULL WHERE id = 1');
  await night(env, mail);
  assert.equal(mail.sent.length, 1);
  assert.equal(statusData(env).alert, 'a fault email already went out today');
});

test('a source newly held is reported once, and again only after it recovered and failed again', { skip }, async () => {
  const env = healthy(NON_MONDAY);
  env.d1.db.exec("INSERT INTO collector_sources (id, status, reason) VALUES ('foopee', 'held', 'too few items')");
  const mail = fakeMail();
  await night(env, mail);
  assert.equal(mail.sent.length, 1);
  assert.match(flat(mail.sent[0]), /held \(its last run failed the check\): foopee/);
  // The next day it is still held: not new.
  env.nowMs = Date.parse('2026-12-20T00:30:00Z');
  env.d1.db.exec("INSERT INTO collector_runs (source_id, started_at, ended_at, result, item_count) SELECT source_id, '2026-12-19T10:00:05Z', '2026-12-19T10:05:00Z', 'passed', 5 FROM collector_runs WHERE started_at = '2026-12-18T10:00:05Z'");
  env.d1.db.exec("UPDATE collector_state SET last_discovery_on = '2026-12-19' WHERE id = 1");
  await night(env, mail);
  assert.equal(mail.sent.length, 1);
  // It recovers, then is held again.
  env.nowMs = Date.parse('2026-12-21T00:30:00Z');
  env.d1.db.exec("UPDATE collector_sources SET status = 'collected' WHERE id = 'foopee'");
  env.d1.db.exec("UPDATE collector_state SET last_discovery_on = '2026-12-20', alert_fault_on = '2026-12-19', alert_summary_on = '2026-12-21' WHERE id = 1");
  env.d1.db.exec("INSERT INTO collector_runs (source_id, started_at, ended_at, result, item_count) SELECT source_id, '2026-12-20T10:00:05Z', '2026-12-20T10:05:00Z', 'passed', 5 FROM collector_runs WHERE started_at = '2026-12-18T10:00:05Z'");
  await night(env, mail);
  assert.equal(mail.sent.length, 1, 'recovered: no email, and the known set is cleared');
  assert.deepEqual(JSON.parse(state(env).alert_memory).flagged, []);
  env.nowMs = Date.parse('2026-12-22T00:30:00Z');
  env.d1.db.exec("UPDATE collector_sources SET status = 'held' WHERE id = 'foopee'");
  env.d1.db.exec("INSERT INTO collector_runs (source_id, started_at, ended_at, result, item_count) SELECT source_id, '2026-12-21T10:00:05Z', '2026-12-21T10:05:00Z', 'passed', 5 FROM collector_runs WHERE started_at = '2026-12-18T10:00:05Z'");
  env.d1.db.exec("UPDATE collector_state SET last_discovery_on = '2026-12-21' WHERE id = 1");
  await night(env, mail);
  assert.equal(mail.sent.length, 2);
});

test('database errors in the connector log reach the email', { skip }, async () => {
  const env = healthy(NON_MONDAY);
  logEntry(env.log, '2026-12-18T09:00:00.000Z', 'tool_call');
  logEntry(env.log, '2026-12-18T09:01:00.000Z', 'db_error');
  const mail = fakeMail();
  await night(env, mail);
  assert.equal(parts(mail.sent[0]).headers.Subject, 'Whim: the connector logged database errors');
});

test('a quiet day of an every-second-day cadence is no fault, and a missed discovery on a daily cadence is', { skip }, async () => {
  const quiet = envAt(NON_MONDAY, { days: ['2026-12-16', '2026-12-17'], discoveredOn: '2026-12-17', everyDays: 2 });
  const mail = fakeMail();
  await night(quiet, mail);
  assert.equal(mail.sent.length, 0);
  const missed = envAt(NON_MONDAY, { days: ['2026-12-16', '2026-12-17'], discoveredOn: '2026-12-17', everyDays: 1 });
  await night(missed, mail);
  assert.equal(mail.sent.length, 1);
  assert.match(flat(mail.sent[0]), /did not start any source yesterday/);
});

test('a missed discovery that was due on an every-second-day cadence is a fault', { skip }, async () => {
  const env = envAt(NON_MONDAY, { days: ['2026-12-15', '2026-12-16'], discoveredOn: '2026-12-16', everyDays: 2 });
  const mail = fakeMail();
  await night(env, mail);
  assert.equal(mail.sent.length, 1);
  assert.match(flat(mail.sent[0]), /did not start any source yesterday/);
});

test('a failed send is caught, writes one log entry without the address, and leaves the day open for tomorrow', { skip }, async () => {
  const env = healthy(NON_MONDAY);
  env.d1.db.exec("INSERT INTO collector_usage (day, counter, used) VALUES ('2026-12-18', 'd1_rows_read', 1000000)");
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
});

test('with no sender set the collector sends nothing, reads no log and adds no query', { skip }, async () => {
  const off = healthy(NON_MONDAY);
  off.d1.db.exec("INSERT INTO collector_usage (day, counter, used) VALUES ('2026-12-18', 'd1_rows_read', 1000000)");
  const on = healthy(NON_MONDAY);
  on.d1.db.exec("INSERT INTO collector_usage (day, counter, used) VALUES ('2026-12-18', 'd1_rows_read', 1000000)");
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
  env.d1.db.exec("INSERT INTO collector_usage (day, counter, used) VALUES ('2026-12-18', 'd1_rows_read', 1000000)");
  const mail = fakeMail();
  const { out } = await night(env, mail);
  assert.equal(mail.sent.length, 0);
  assert.equal(out.status.startsWith('2026-12-18'), true);
  assert.equal(state(env).last_status_on, '2026-12-18');
});

test('a clean Monday sends the all-fine email with a line for each city', { skip }, async () => {
  const env = healthy(MONDAY);
  env.d1.db.exec(`INSERT INTO collector_staging (source_id, item_key, record, state, created_at, updated_at)
    VALUES ('${SOURCES_BY_CITY.san_francisco[0]}', 'k1', '{}', 'ready', '2026-12-18T11:00:00Z', '2026-12-18T11:00:00Z')`);
  const mail = fakeMail();
  const { deps } = await night(env, mail);
  assert.equal(mail.sent.length, 1);
  const { headers, body } = parts(mail.sent[0]);
  assert.equal(headers.Subject, 'Whim: all fine this week (21 December 2026)');
  for (const a of AREA_LIST) assert.match(flat(body), new RegExp(`${a.name}: 1 of ${SOURCES_BY_CITY[a.key].length} sources read well, \\d+ new events? collected, \\d+ activit`));
  assert.match(flat(body), /San Francisco: 1 of \d+ sources read well, 1 new event collected/);
  assert.equal(state(env).alert_summary_on, '2026-12-21');
  assert.equal(state(env).alert_fault_on, null);
  assert.equal(statusData(env).alert, 'weekly email sent');
  assert.equal(deps.db.queries > 0, true);
});

test('the Monday email is skipped when the week had a fault email, and sent when the last one was older', { skip }, async () => {
  for (const [faultOn, expected] of [['2026-12-16', 0], ['2026-12-20', 0], ['2026-12-14', 1], [null, 1]]) {
    const env = healthy(MONDAY);
    if (faultOn) env.d1.db.exec(`UPDATE collector_state SET alert_fault_on = '${faultOn}' WHERE id = 1`);
    const mail = fakeMail();
    await night(env, mail);
    assert.equal(mail.sent.length, expected, `fault email on ${faultOn}`);
  }
});

test('a Monday with a fault sends the fault email alone', { skip }, async () => {
  const env = healthy(MONDAY);
  env.d1.db.exec("INSERT INTO collector_usage (day, counter, used) VALUES ('2026-12-20', 'queue_ops', 6000)");
  const mail = fakeMail();
  await night(env, mail);
  assert.equal(mail.sent.length, 1);
  assert.match(parts(mail.sent[0]).headers.Subject, /daily limit on queue messages/);
  assert.equal(CAPS.queue_ops, 6000);
});

test('a night after a day that used the whole neuron cap sends no fault email, and the status line names the cap', { skip }, async () => {
  const env = healthy(NON_MONDAY);
  env.d1.db.exec("INSERT INTO collector_usage (day, counter, used) VALUES ('2026-12-18', 'neurons', 8169)");
  const mail = fakeMail();
  await night(env, mail);
  assert.equal(mail.sent.length, 0);
  assert.equal(statusData(env).alert, 'no faults');
  assert.deepEqual(statusData(env).caps_hit, ['neurons']);
  assert.match(statusData(env).line, /caps reached: neurons/);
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
