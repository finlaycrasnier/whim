// The alert email to the owner. The 00:30 UTC run already reads the day that ended (status.js); this file turns that
// data, and a little more, into a short plain-text email when something is wrong, and one "all fine" email on Mondays
// when the week held no fault email. Cloudflare's free send_email Worker binding sends it (Email Routing is on for
// the zone). The recipient is the secret ALERT_TO, the sender the var ALERT_FROM; with either or the binding missing
// the collector sends nothing and works as before. A failed send never fails a run.
//
// Cost of one status run, with the binding set: 1 D1 query (2 on a clean Monday), 1 KV list and at most 20 KV reads
// (LOG_SAMPLE_MAX), no D1 write of its own (the three alert columns go in the update the status run already makes),
// and 1 KV write only when a send fails.
import { CAPS, utcDay } from './usage.js';
import { AREA_LIST } from './areas.js';
import { SOURCES, SOURCE_BY_ID, SOURCES_BY_CITY } from './sources.js';

const DAY_MS = 86400000;
// Days of runs read for the city checks.
export const HISTORY_DAYS = 21;
// A city with no source that passed in this many of its latest runs is a fault.
export const CITY_RUNS = 3;
// A city with no pass more than this many days after it was first seen is a fault.
export const NEW_CITY_DAYS = 2;
// More model jobs than this ended failed or held in a day is a fault.
export const MODEL_PROBLEM_LIMIT = 20;
// Caps the collector reaches in normal work, which raise no alert.
export const EXPECTED_CAPS = Object.freeze(['neurons']);
// KV reads a status run may spend on yesterday's connector log.
export const LOG_SAMPLE_MAX = 20;
// The most keys one KV list call returns.
const LIST_LIMIT = 1000;

// ---- The message ----------------------------------------------------------------------------------------------

const ADDRESS = /^[A-Za-z0-9._%+'-]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}$/;
export const validAddress = (v) => typeof v === 'string' && v.length <= 254 && ADDRESS.test(v);

// ASCII only, one line: a header must hold no line break, and the message is sent as plain us-ascii text.
const oneLine = (v) => String(v).replace(/\s+/g, ' ').replace(/[^\x20-\x7e]/g, '?').trim();

// Wraps a line at 76 characters on spaces, so a mail reader shows it whole. A word longer than that stays whole.
function wrap(line, width = 76) {
  const out = [];
  let cur = '';
  for (const word of line.split(' ')) {
    if (cur && cur.length + 1 + word.length > width) {
      out.push(cur);
      cur = word;
    } else {
      cur = cur ? `${cur} ${word}` : word;
    }
  }
  out.push(cur);
  return out;
}

const randomHex = (bytes) => [...crypto.getRandomValues(new Uint8Array(bytes))].map((b) => b.toString(16).padStart(2, '0')).join('');

// The raw RFC 5322 message, written by hand: plain text, CRLF line ends. id is for tests; it is random otherwise.
export function rawMessage({ from, to, subject, body, nowMs, id = randomHex(8) }) {
  if (!validAddress(from) || !validAddress(to)) throw new Error('alert email: an address is not valid');
  const domain = from.split('@')[1];
  const headers = [
    `From: Whim <${from}>`,
    `To: ${to}`,
    `Subject: ${oneLine(subject)}`,
    `Date: ${new Date(nowMs).toUTCString().replace('GMT', '+0000')}`,
    `Message-ID: <${id}@${domain}>`,
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=us-ascii',
    'Content-Transfer-Encoding: 7bit',
  ];
  const lines = String(body).replace(/\r\n?/g, '\n').split('\n').flatMap((l) => wrap(l.replace(/[^\x20-\x7e\t]/g, '?')));
  return `${headers.join('\r\n')}\r\n\r\n${lines.join('\r\n')}\r\n`;
}

// The sender the collector uses, or null when the binding, the secret or the sender is missing or not an address.
// send(raw) hands the message to the binding. EmailMessage comes from 'cloudflare:email', which only the Worker can
// import, so index.js passes it in.
export function mailer(env, EmailMessage) {
  const binding = env?.ALERT;
  if (!binding || typeof binding.send !== 'function' || typeof EmailMessage !== 'function') return null;
  const from = env.ALERT_FROM;
  const to = env.ALERT_TO;
  if (to === undefined || to === null || to === '') return null;
  if (!validAddress(from) || !validAddress(to)) {
    console.warn('collector: ALERT_TO or ALERT_FROM is not a valid address, so no alert email is sent');
    return null;
  }
  return { from, to, send: (raw) => binding.send(new EmailMessage(from, to, raw)) };
}

// ---- What counts as a fault (pure) ---------------------------------------------------------------------------------

const CAP_WORDS = {
  neurons: 'AI model use',
  browser_ms: 'browser time',
  d1_rows_written: 'database writes',
  d1_rows_read: 'database reads',
  queue_ops: 'queue messages',
  kv_writes: 'log and card writes',
  kv_deletes: 'card deletes',
  requests: 'page requests',
};
const num = (n) => String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
const plural = (n, one, many = `${one}s`) => `${num(n)} ${n === 1 ? one : many}`;
const list = (items) => items.join(', ');
const daysBetween = (fromDay, toDay) => Math.round((Date.parse(toDay) - Date.parse(fromDay)) / DAY_MS);
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
export const longDay = (day) => `${Number(day.slice(8, 10))} ${MONTHS[Number(day.slice(5, 7)) - 1]} ${day.slice(0, 4)}`;

// One city's runs: days is [{ day, runs, passed }] newest first, one entry for each day the city read a source.
// firstSeen is the day the city's sources first appeared. Returns a fault or null.
export function cityFault(area, days, firstSeen, today) {
  if (!days.some((d) => d.passed > 0)) {
    if (daysBetween(firstSeen, today) <= NEW_CITY_DAYS) return null;
    const when = longDay(firstSeen);
    return days.length === 0
      ? { code: `city:${area.key}`, short: `no ${area.name} source has run`, text: `No ${area.name} source has run since ${when}, which is ${plural(daysBetween(firstSeen, today), 'day')}.` }
      : { code: `city:${area.key}`, short: `no ${area.name} source has ever read well`, text: `No ${area.name} source has read well in its ${plural(days.length, 'run')} since ${when}.` };
  }
  const last = days.slice(0, CITY_RUNS);
  if (last.length === CITY_RUNS && last.every((d) => d.passed === 0)) {
    return {
      code: `city:${area.key}`,
      short: `no ${area.name} source read well in ${CITY_RUNS} runs`,
      text: `No ${area.name} source read well in its last ${CITY_RUNS} runs (${list(last.map((d) => d.day).reverse())}).`,
    };
  }
  return null;
}

// The status data of a day, plus what the run knows besides, turned into the faults and the email. Pure.
//   data        the status data (status.js dayStatus): day, caps_hit, used, sources_read, sources_passed, failed_jobs,
//               records, held, blocked, line
//   discovery   { scheduled, ran }: whether a discovery was due that day and whether the 10:00 run started one
//   cities      [{ area, days, firstSeen }] for each city, from cityHistory
//   today       the UTC day of this run (the day after data.day)
//   known       the sources held or blocked when the last email decision was made
//   logErrors   { errors, checked, total } for the connector log of that day, or null when it was not read
export function buildAlert({ data, discovery, cities = [], today, known = [], logErrors = null }) {
  const faults = [];
  if (logErrors && logErrors.errors > 0) {
    const part = logErrors.checked < logErrors.total ? ` (found in ${logErrors.checked} of ${logErrors.total} log entries checked, so there may be more)` : '';
    faults.push({
      code: 'db_error',
      short: 'the connector logged database errors',
      text: `The connector logged ${plural(logErrors.errors, 'database error')} yesterday${part}. People may have got no pick.`,
    });
  }
  // The neuron cap is the planned throttle: while records wait, the model jobs use all of it every day. It stays in
  // the status line and is no fault.
  for (const k of (data.caps_hit ?? []).filter((c) => !EXPECTED_CAPS.includes(c))) {
    faults.push({
      code: `cap:${k}`,
      short: `the collector stopped at its daily limit on ${CAP_WORDS[k] ?? k}`,
      text: `The collector reached its daily limit on ${CAP_WORDS[k] ?? k} (${num(data.used?.[k] ?? CAPS[k])} used, limit ${num(CAPS[k])}) and stopped that work until tomorrow.`,
    });
  }
  if (discovery.scheduled && !discovery.ran) {
    faults.push({ code: 'discovery_missing', short: 'the collector did not read any sources', text: 'The 10:00 UTC run did not start any source yesterday, and a run was due.' });
  } else if (discovery.ran && data.sources_passed === 0) {
    faults.push({
      code: 'no_source_passed',
      short: 'no source read well yesterday',
      text: `No source read well yesterday (${data.sources_passed} of ${data.sources_read} passed).`,
    });
  }
  for (const c of cities) {
    const f = cityFault(c.area, c.days, c.firstSeen, today);
    if (f) faults.push(f);
  }
  if (data.failed_jobs > 0) {
    faults.push({ code: 'failed_jobs', short: `${plural(data.failed_jobs, 'collector job')} failed`, text: `${plural(data.failed_jobs, 'collector job')} failed three times yesterday and stopped (table collector_failed_jobs).` });
  }
  // A record held because its page does not say what the event is (status.js: unclear) is the text check at work.
  const heldRecords = (data.records?.held ?? 0) - (data.unclear ?? 0);
  const modelProblems = (data.records?.failed ?? 0) + heldRecords;
  if (modelProblems > MODEL_PROBLEM_LIMIT) {
    faults.push({
      code: 'model_jobs',
      short: `${modelProblems} records ended held or failed`,
      text: `${modelProblems} records ended held or failed yesterday (${data.records?.failed ?? 0} failed, ${heldRecords} held; more than ${MODEL_PROBLEM_LIMIT} is a fault).`,
    });
  }
  const seen = new Set(known);
  const newHeld = (data.held ?? []).filter((id) => !seen.has(id));
  const newBlocked = (data.blocked ?? []).filter((id) => !seen.has(id));
  if (newHeld.length + newBlocked.length > 0) {
    const parts = [];
    if (newHeld.length) parts.push(`held (its last run failed the check): ${list(newHeld)}`);
    if (newBlocked.length) parts.push(`blocked (the site refuses the collector): ${list(newBlocked)}`);
    faults.push({
      code: 'sources_stopped',
      short: `${plural(newHeld.length + newBlocked.length, 'source')} newly held or blocked`,
      text: `New sources stopped reading: ${parts.join('; ')}.`,
    });
  }
  if (faults.length === 0) return { faults, subject: '', body: '' };
  const more = faults.length - 1;
  const subject = `Whim: ${faults[0].short}${more > 0 ? ` (and ${more} more)` : ''}`;
  const body = [
    `Whim collector, ${longDay(data.day)} (UTC day).`,
    '',
    faults.length === 1 ? '1 thing needs a look:' : `${faults.length} things need a look:`,
    ...faults.map((f) => `- ${f.text}`),
    '',
    'The day in one line:',
    data.line,
  ].join('\n');
  return { faults, subject, body };
}

// The Monday "all fine" email. weekly: [{ area, passed, total, collected, live }]. Pure.
export function buildSummary({ data, weekly, today }) {
  const body = [
    `Whim collector, week to ${longDay(data.day)} (UTC).`,
    '',
    'No fault email went out this week. This email shows the alerts still work.',
    '',
    ...weekly.map((w) => `${w.area.name}: ${w.passed} of ${w.total} sources read well, ${plural(w.collected, 'new event')} collected, ${plural(w.live, 'activity', 'activities')} live.`),
    '',
    'The last day in one line:',
    data.line,
  ].join('\n');
  return { subject: `Whim: all fine this week (${longDay(today)})`, body };
}

// ---- What the run reads --------------------------------------------------------------------------------------------

// One query: the runs of each source by day over the last HISTORY_DAYS, through the (source_id, started_at) index, so
// it reads the rows it counts and no more. Returns rows { source_id, day, runs, passed }.
export function cityHistory(db, today) {
  const from = `${utcDay(Date.parse(`${today}T00:00:00Z`) - HISTORY_DAYS * DAY_MS)}T00:00:00Z`;
  return db.all(
    `SELECT source_id, substr(started_at, 1, 10) AS day, count(*) AS runs, sum(result = 'passed') AS passed
     FROM collector_runs WHERE source_id IN (SELECT value FROM json_each(?1)) AND started_at >= ?2 AND started_at < ?3
     GROUP BY source_id, day`,
    JSON.stringify(SOURCES.map((s) => s.id)), from, `${today}T00:00:00Z`,
  );
}

// Groups the history rows by city: [{ area, days, firstSeen }] with days newest first, and the day each city was
// first seen: the earliest of the remembered day and its first run, or today when it is new.
export function citiesOf(rows, memoryFirst, today) {
  const out = [];
  for (const area of AREA_LIST) {
    if (!(SOURCES_BY_CITY[area.key]?.length > 0)) continue;
    const byDay = new Map();
    for (const r of rows) {
      if (SOURCE_BY_ID.get(r.source_id)?.city !== area.key) continue;
      const d = byDay.get(r.day) ?? { day: r.day, runs: 0, passed: 0 };
      d.runs += r.runs;
      d.passed += r.passed;
      byDay.set(r.day, d);
    }
    const days = [...byDay.values()].sort((a, b) => (a.day < b.day ? 1 : -1));
    const first = [memoryFirst?.[area.key], days.length ? days[days.length - 1].day : null, today].filter(Boolean).sort()[0];
    out.push({ area, days, firstSeen: first });
  }
  return out;
}

// Mondays only: new records and live activities for each city, in one query.
export async function weeklyNumbers(db, rows, today) {
  const weekFrom = `${utcDay(Date.parse(`${today}T00:00:00Z`) - 7 * DAY_MS)}T00:00:00Z`;
  const counts = await db.all(
    `SELECT 'new' AS kind, source_id AS key, count(*) AS n FROM collector_staging WHERE created_at >= ?1 GROUP BY source_id
     UNION ALL
     SELECT 'live', a.city, count(*) FROM activities a
     WHERE a.status = 'live' AND a.merged_into_id IS NULL AND a.held_on IS NULL
       AND EXISTS (SELECT 1 FROM sessions s WHERE s.activity_id = a.id AND s.is_past = 0)
     GROUP BY a.city`,
    weekFrom,
  );
  return AREA_LIST.filter((a) => SOURCES_BY_CITY[a.key]?.length > 0).map((area) => {
    const passed = new Set(rows.filter((r) => r.day >= weekFrom.slice(0, 10) && r.passed > 0 && SOURCE_BY_ID.get(r.source_id)?.city === area.key).map((r) => r.source_id));
    return {
      area,
      passed: passed.size,
      total: SOURCES_BY_CITY[area.key].length,
      collected: counts.filter((c) => c.kind === 'new' && SOURCE_BY_ID.get(c.key)?.city === area.key).reduce((n, c) => n + c.n, 0),
      live: counts.filter((c) => c.kind === 'live' && c.key === area.key).reduce((n, c) => n + c.n, 0),
    };
  });
}

// Reads yesterday's connector log for db_error entries. The keys are log:<ISO time>:<random>, so one list call with
// the day as prefix lists the day. A key carries no kind, so each entry read costs one KV read: at most max entries,
// spread evenly over the day's keys. Returns { errors, checked, total }, or null when the log cannot be read.
export async function readLogErrors(log, day, max = LOG_SAMPLE_MAX) {
  if (!log || typeof log.list !== 'function') return null;
  try {
    const listed = await log.list({ prefix: `log:${day}T`, limit: LIST_LIMIT });
    const keys = (listed.keys ?? []).map((k) => k.name);
    const picked = keys.length <= max ? keys : Array.from({ length: max }, (_, i) => keys[Math.floor((i * keys.length) / max)]);
    let errors = 0;
    for (const key of picked) {
      const raw = await log.get(key);
      try {
        if (raw && JSON.parse(raw).kind === 'db_error') errors += 1;
      } catch {
        // An entry that is not JSON is not a db_error.
      }
    }
    return { errors, checked: picked.length, total: keys.length };
  } catch (err) {
    console.warn('collector: could not read the connector log for the alert check', err?.name);
    return null;
  }
}

// ---- The run -------------------------------------------------------------------------------------------------------

// The alert columns exist once worker/migrations/0012 is applied. Without them the alerts stay off, so a collector
// deployed before the migration still runs.
export const hasAlertColumns = (s) => s && 'alert_memory' in s && 'alert_fault_on' in s && 'alert_summary_on' in s;

function parseMemory(text) {
  try {
    const m = JSON.parse(text);
    return m && typeof m === 'object' && !Array.isArray(m) ? m : {};
  } catch {
    return {};
  }
}

// Writes the one log entry of a failed send. The message loses the recipient's address.
async function logSendFailure(deps, err, to) {
  const { log, usage, nowMs } = deps;
  const message = String(err?.message ?? err).split(to).join('<recipient>').slice(0, 300);
  console.warn(`collector: the alert email was not sent: ${message}`);
  if (!log || !usage.has('kv_writes', 1)) return;
  try {
    const ts = new Date(nowMs).toISOString();
    await log.put(`log:${ts}:${randomHex(4)}`, JSON.stringify({ ts, kind: 'collector_alert', method: 'CRON', route: 'collector', data: { sent: false, message } }));
    usage.add('kv_writes', 1);
  } catch (e) {
    console.warn('collector: the alert failure could not be logged', e?.name);
  }
}

// Decides and sends the night's alert about data.day. s is the collector_state row before this run's update.
// Never throws. Returns null when the alerts are off (no sender, or the migration is not applied); otherwise
// { faultOn, summaryOn, memory, result, faults }: the values for the three alert columns, and what happened.
export async function nightAlerts(deps, data, s) {
  const { db, nowMs, mail, log } = deps;
  if (!mail || !hasAlertColumns(s)) return null;
  const today = utcDay(nowMs);
  try {
    if (db.queriesLeft() < 3) return null;
    const memory = parseMemory(s.alert_memory);
    const rows = await cityHistory(db, today);
    const cities = citiesOf(rows, memory.first, today);
    const logErrors = await readLogErrors(log, data.day);
    const ran = s.last_discovery_on === data.day;
    const dayBefore = utcDay(Date.parse(`${data.day}T00:00:00Z`) - DAY_MS);
    const discovery = { ran, scheduled: ran || s.every_days !== 2 || s.last_discovery_on !== dayBefore };
    const current = [...(data.held ?? []), ...(data.blocked ?? [])];
    const alert = buildAlert({ data, discovery, cities, today, known: memory.flagged ?? [], logErrors });
    const next = { flagged: memory.flagged ?? [], first: Object.fromEntries(cities.map((c) => [c.area.key, c.firstSeen])) };
    const out = { faultOn: s.alert_fault_on ?? null, summaryOn: s.alert_summary_on ?? null, memory: next, result: 'no faults', faults: alert.faults.map((f) => f.text) };

    let message = null;
    if (alert.faults.length > 0) {
      if (s.alert_fault_on === today) out.result = 'a fault email already went out today';
      else message = { ...alert, kind: 'fault' };
    } else {
      next.flagged = current;
      const monday = new Date(nowMs).getUTCDay() === 1;
      const weekStart = utcDay(nowMs - 6 * DAY_MS);
      const faultInWeek = s.alert_fault_on && s.alert_fault_on >= weekStart;
      if (monday && !faultInWeek && s.alert_summary_on !== today) {
        const summary = buildSummary({ data, weekly: await weeklyNumbers(db, rows, today), today });
        message = { ...summary, kind: 'summary' };
      }
    }
    if (message) {
      try {
        await mail.send(rawMessage({ from: mail.from, to: mail.to, subject: message.subject, body: message.body, nowMs }));
        out.result = message.kind === 'fault' ? 'fault email sent' : 'weekly email sent';
        if (message.kind === 'fault') {
          out.faultOn = today;
          next.flagged = current;
        } else {
          out.summaryOn = today;
        }
      } catch (err) {
        out.result = 'send failed';
        await logSendFailure(deps, err, mail.to);
      }
    }
    return { ...out, memory: JSON.stringify(next) };
  } catch (err) {
    console.warn('collector: the alert check failed', err?.name, err?.message);
    return null;
  }
}
