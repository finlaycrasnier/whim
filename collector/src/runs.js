// Runs of a source and the run check (collector plan, sections 3 and 6). A source's run starts at discovery with its
// first pages, and ends when no job of the run is open. The check then compares the run with the source's last good
// run: a run that found nothing, lost most of its items or most of their required facts fails, and the source keeps
// its last good data and shows as held.
import { REQUIRED_DEFAULT, MIN_SHARE_DEFAULT, SOURCE_BY_ID, SOURCES, isDue } from './sources.js';
import { SEND_QUERIES, sendJobs } from './jobs.js';
import { AREA_LIST, areaOf } from './areas.js';
import { utcText } from './util.js';

// A run that finds under half the items of the last good run fails: the page most likely changed shape.
export const DROP_SHARE = 0.5;

// The end of the reason of a run that closed with most of its pages unread (cutVerdict).
const KEEPS_STATUS = '; the source keeps its status';

// The queries it takes to start every due source, whatever their number: one batch of two statements (the source rows
// and the runs) and one of two (the sources' last run and the first pages). Each statement counts as a query (db.js).
// sendJobs' writes (SEND_QUERIES) come on top, and the read of the source rows comes first. D1's free plan allows 50 queries an
// invocation (db.js), so this count must not grow with the register.
export const START_QUERIES = 4;

// The due sources in the order they start. In each city a source never started comes first, then the one that has
// waited longest (the oldest last start), then register order. The cities then take turns: the first of each city,
// then the second of each, and so on, and inside each turn the source that has waited longest goes first. So when
// anything limits the count (the queue room in sendJobs, a cap), no city's sources wait behind another city's.
export function startOrder(due, startedAt) {
  const wait = (s) => startedAt.get(s.id) ?? '';
  const rank = new Map(SOURCES.map((s, i) => [s.id, i]));
  const cmp = (a, b) => (wait(a) < wait(b) ? -1 : wait(a) > wait(b) ? 1 : rank.get(a.id) - rank.get(b.id));
  const byCity = new Map(AREA_LIST.map((a) => [a.key, []]));
  for (const s of due) {
    if (!byCity.has(s.city)) byCity.set(s.city, []);
    byCity.get(s.city).push(s);
  }
  const lines = [...byCity.values()].map((list) => list.sort(cmp));
  const out = [];
  for (let i = 0; lines.some((l) => i < l.length); i += 1) out.push(...lines.filter((l) => i < l.length).map((l) => l[i]).sort(cmp));
  return out;
}

// Starts a run for every due source that is not blocked, in startOrder. Returns [{ source, runId, jobs }], in that
// order. The sources, their runs and their first pages go in with set statements (json_each), so the cost is the same
// for 3 sources or 300. The runs share one start time, and a source whose run of that time exists already is skipped.
export async function discover(deps, { only = null } = {}) {
  const { db, nowMs, everyDays = 1 } = deps;
  const known = await db.all('SELECT id, status, last_started_at FROM collector_sources');
  const byId = new Map(known.map((r) => [r.id, r]));
  const due = SOURCES.filter((s) => {
    if (only && !only.includes(s.id)) return false;
    const row = byId.get(s.id);
    if (row && row.status === 'blocked') return false;
    if (only) return true;
    // At every second day, a daily source is read every two days.
    return isDue({ ...s, every: Math.max(s.every, everyDays) }, row?.last_started_at ?? null, nowMs);
  });
  if (due.length === 0 || db.queriesLeft() < START_QUERIES + SEND_QUERIES) return { started: [], sent: 0 };
  const ordered = startOrder(due, new Map(known.filter((r) => r.last_started_at).map((r) => [r.id, r.last_started_at])));
  const startedAt = utcText(nowMs);

  // The runs. RETURNING lists only the runs this call created.
  const [, created] = await db.batch([
    [`INSERT INTO collector_sources (id) SELECT value FROM json_each(?1) WHERE true ON CONFLICT (id) DO NOTHING`, JSON.stringify(ordered.map((s) => s.id))],
    [`INSERT INTO collector_runs (source_id, started_at) SELECT value, ?2 FROM json_each(?1) WHERE true ON CONFLICT (source_id, started_at) DO NOTHING RETURNING id, source_id`,
      JSON.stringify(ordered.map((s) => s.id)), startedAt],
  ]);
  const runOf = new Map(created.map((r) => [r.source_id, r.id]));
  const runs = ordered.filter((s) => runOf.has(s.id));
  if (runs.length === 0) return { started: [], sent: 0 };

  // Each run's first pages, in the same order, one row each.
  const pages = runs.flatMap((source) => source.start(nowMs, areaOf(source)).map((p) => ({
    run: runOf.get(source.id), source: source.id, step: p.step ?? (source.browser ? 'browser' : 'list'), target: p.url,
  })));
  const [, added] = await db.batch([
    [`UPDATE collector_sources SET last_run_id = (SELECT json_extract(value, '$.run') FROM json_each(?1) WHERE json_extract(value, '$.source') = collector_sources.id), last_started_at = ?2
      WHERE id IN (SELECT json_extract(value, '$.source') FROM json_each(?1))`,
      JSON.stringify(runs.map((s) => ({ run: runOf.get(s.id), source: s.id }))), startedAt],
    [`INSERT INTO collector_jobs (run_id, source_id, step, target, created_at)
      SELECT json_extract(value, '$.run'), json_extract(value, '$.source'), json_extract(value, '$.step'), json_extract(value, '$.target'), ?2
      FROM json_each(?1) WHERE true
      ON CONFLICT DO NOTHING
      RETURNING id, run_id, step, target`,
      JSON.stringify(pages), startedAt],
  ]);

  // Back in the order of the pages: each source's jobs together, the sources in startOrder.
  const place = new Map(pages.map((p, i) => [`${p.run}\n${p.step}\n${p.target}`, i]));
  const jobsOf = new Map(runs.map((s) => [runOf.get(s.id), []]));
  for (const j of [...added].sort((a, b) => place.get(`${a.run_id}\n${a.step}\n${a.target}`) - place.get(`${b.run_id}\n${b.step}\n${b.target}`))) {
    jobsOf.get(j.run_id).push({ id: j.id, step: j.step, target: j.target });
  }
  const started = runs.map((s) => ({ source: s.id, runId: runOf.get(s.id), jobs: jobsOf.get(runOf.get(s.id)) }));
  const sent = await sendJobs(deps, interleaveJobs(started, runs));
  return { started, sent };
}

// The jobs in the order they go to the queue: the cities take turns, one source's page at a time, so a queue cap
// that stops the list part way stops each city's last pages, not one city's whole share. Within a city the
// sources keep startOrder.
export function interleaveJobs(started, sources) {
  const cityOf = new Map(sources.map((s) => [s.id, s.city]));
  const lines = new Map();
  for (const s of started) {
    const city = cityOf.get(s.source);
    lines.set(city, [...(lines.get(city) ?? []), ...s.jobs]);
  }
  const queues = [...lines.values()];
  const out = [];
  for (let i = 0; queues.some((q) => i < q.length); i += 1) for (const q of queues) if (i < q.length) out.push(q[i]);
  return out;
}

// Adds what one job found to its run's counts.
export async function countItems(db, runId, seen, filled) {
  if (!runId || (seen === 0 && filled === 0)) return;
  await db.run(`UPDATE collector_runs SET item_count = item_count + ?2, filled_count = filled_count + ?3 WHERE id = ?1`, runId, seen, filled);
}

// A source that now gives under half its old count is held. When this many runs in a row, the current one included,
// find about the same count with a good share of their facts, that count is the source's new level and the run passes.
export const NEW_LEVEL_RUNS = 3;
// Counts are about the same when the smallest is at least this share of the largest.
const SAME_LEVEL_SHARE = 0.75;

// The ended runs of the source of run r before it, newest first, as JSON [{ items, share }]: what judge needs to accept
// a new level. A run that closed with most pages unread tells nothing, so it is left out (cutVerdict).
const EARLIER_RUNS = `(SELECT json_group_array(json_object('items', p.item_count, 'share', p.filled_share)) FROM (
  SELECT e.item_count, e.filled_share FROM collector_runs e
  WHERE e.source_id = r.source_id AND e.started_at < r.started_at AND e.result <> 'running' AND coalesce(e.reason, '') NOT LIKE '%${KEEPS_STATUS}'
  ORDER BY e.started_at DESC LIMIT ${NEW_LEVEL_RUNS - 1}) p)`;

// The check's verdict on a run's numbers. earlier: the ended runs before it, newest first ([{ items, share }]).
// Returns { passed, reason }.
export function judge(source, run, lastGoodItems, earlier = []) {
  const minShare = source?.minShare ?? MIN_SHARE_DEFAULT;
  if (run.item_count === 0) return { passed: false, reason: 'the run found no items' };
  const share = run.filled_count / run.item_count;
  if (share < minShare) return { passed: false, reason: `only ${Math.round(share * 100)}% of items had ${(source?.required ?? REQUIRED_DEFAULT).join(', ')}` };
  if (Number.isInteger(lastGoodItems) && lastGoodItems >= 10 && run.item_count < lastGoodItems * DROP_SHARE) {
    const found = `found ${run.item_count} items, the last good run found ${lastGoodItems}`;
    const before = earlier.slice(0, NEW_LEVEL_RUNS - 1);
    const counts = [run.item_count, ...before.map((r) => r.items)];
    const steady = counts.length === NEW_LEVEL_RUNS && before.every((r) => r.share >= minShare) && Math.min(...counts) >= Math.max(...counts) * SAME_LEVEL_SHARE;
    return steady ? { passed: true, reason: `${found}; accepted as the new level after ${NEW_LEVEL_RUNS} runs` } : { passed: false, reason: found };
  }
  return { passed: true, reason: null };
}

// Ends a run when none of its jobs is open, and applies the check. Returns the verdict, or null while jobs remain.
export async function closeRunIfDone(db, runId, nowMs) {
  if (!runId) return null;
  const open = await db.first(
    `SELECT (SELECT count(*) FROM collector_jobs WHERE run_id = ?1 AND state IN ('waiting', 'sent')) AS open,
            r.source_id, r.result, r.item_count, r.filled_count, s.last_good_items, ${EARLIER_RUNS} AS earlier
     FROM collector_runs r JOIN collector_sources s ON s.id = r.source_id WHERE r.id = ?1`,
    runId,
  );
  if (!open || open.open > 0 || open.result !== 'running') return null;
  const verdict = judge(SOURCE_BY_ID.get(open.source_id), open, open.last_good_items, JSON.parse(open.earlier));
  const now = utcText(nowMs);
  const share = open.item_count > 0 ? open.filled_count / open.item_count : null;
  const statements = [
    [`UPDATE collector_runs SET result = ?2, ended_at = ?3, filled_share = ?4, reason = ?5 WHERE id = ?1 AND result = 'running'`,
      runId, verdict.passed ? 'passed' : 'failed', now, share, verdict.reason],
    [`DELETE FROM collector_pages WHERE run_id = ?1`, runId],
  ];
  if (verdict.passed) {
    statements.push(
      [`UPDATE collector_sources SET status = 'collected', reason = NULL, last_good_at = ?2, last_good_items = ?3, last_good_share = ?4 WHERE id = ?1 AND status <> 'blocked'`,
        open.source_id, now, open.item_count, share],
      // Every staged record of the source becomes ready, also those from a run that failed: their item has not
      // changed since, so this run did not stage it again, and each passed the quote check when it was read.
      [`UPDATE collector_staging SET state = 'ready', updated_at = ?2 WHERE source_id = ?1 AND state = 'staged'`, open.source_id, now],
    );
  } else {
    statements.push([`UPDATE collector_sources SET status = 'held', reason = ?2 WHERE id = ?1 AND status <> 'blocked'`, open.source_id, verdict.reason]);
  }
  await db.batch(statements);
  return verdict;
}

// A run gives up the page jobs it still has open at the first timer run when it is at least this old (closeStaleRuns).
// The timers run at 00:30 and 10:00 UTC, so a run that starts with the 10:00 discovery closes at the next 10:00
// discovery, before its source's next run starts, and its parked jobs get the 00:30 resend first. A run started at
// another time closes at most RUN_MAX_AGE_MS plus 14.5 hours (the longer gap between the timers) after its start.
export const RUN_MAX_AGE_MS = 23 * 3600000;
// A closed run that read under this share of its pages (the others given up) is neither passed nor held: the queue
// starved it, so it tells nothing about the source.
export const CUT_READ_MIN = 0.5;
// The most runs one timer run closes. The statements are set statements, so this bounds rows, not queries.
export const CLOSE_MAX = 100;
// The queries of closeStaleRuns: one read, then one batch of six statements.
export const CLOSE_QUERIES = 7;

// The verdict on a run whose open page jobs were given up. read: its jobs that ended (done, failed or skipped);
// unread: those given up. Returns { result, reason, hold, ready }: the run's result, its reason, whether the source
// is held, and whether the source's staged records become ready.
//   - Nothing given up: the usual check (judge).
//   - Under CUT_READ_MIN of the pages read: 'failed' with a reason that says so, and the source keeps its status and
//     its staged records. A healthy source is never held because its jobs did not get to run.
//   - Otherwise the usual check, where the item drop compares with the last good run's count scaled by the share
//     read: a run that read 122 of 130 pages passes, and one that read most pages and found few items fails.
export function cutVerdict(source, run, lastGoodItems, { read, unread }, earlier = []) {
  const total = read + unread;
  if (unread === 0) {
    const v = judge(source, run, lastGoodItems, earlier);
    return { result: v.passed ? 'passed' : 'failed', reason: v.reason, hold: !v.passed, ready: v.passed };
  }
  const share = read / total;
  const gaveUp = `${unread} of ${total} pages unread when the run closed`;
  if (share < CUT_READ_MIN) return { result: 'failed', reason: `${gaveUp}${KEEPS_STATUS}`, hold: false, ready: false };
  const scaled = Number.isInteger(lastGoodItems) ? Math.floor(lastGoodItems * share) : lastGoodItems;
  const v = judge(source, run, scaled, earlier);
  return v.passed
    ? { result: 'passed', reason: v.reason ? `${v.reason} (${gaveUp})` : gaveUp, hold: false, ready: true }
    : { result: 'failed', reason: `${v.reason} (${gaveUp})`, hold: true, ready: false };
}

// Closes every run still open that started before nowMs - maxAgeMs: its open page jobs become 'skipped', and the run
// is checked on what it read (cutVerdict). Called by both timers, so no run stays open for good, and the runs left
// open before this rule existed close at the first timer run after it is deployed. A message still in the queue for a
// skipped job finds no job to run (consumer.js). Costs CLOSE_QUERIES queries however many runs close. Returns
// [{ runId, source, result, reason, unread }], oldest run first.
export async function closeStaleRuns(deps, { maxAgeMs = RUN_MAX_AGE_MS } = {}) {
  const { db, nowMs } = deps;
  if (db.queriesLeft() < CLOSE_QUERIES) return [];
  const runs = await db.all(
    `SELECT r.id, r.source_id, r.item_count, r.filled_count, s.last_good_items, ${EARLIER_RUNS} AS earlier,
       (SELECT count(*) FROM collector_jobs j WHERE j.run_id = r.id AND j.state IN ('waiting', 'sent')) AS unread,
       (SELECT count(*) FROM collector_jobs j WHERE j.run_id = r.id AND j.state NOT IN ('waiting', 'sent')) AS read
     FROM collector_runs r JOIN collector_sources s ON s.id = r.source_id
     WHERE r.result = 'running' AND r.started_at < ?1
     ORDER BY r.started_at, r.id LIMIT ?2`,
    utcText(nowMs - maxAgeMs), CLOSE_MAX,
  );
  if (runs.length === 0) return [];
  const now = utcText(nowMs);
  const out = runs.map((r) => {
    const v = cutVerdict(SOURCE_BY_ID.get(r.source_id), r, r.last_good_items, { read: r.read, unread: r.unread }, JSON.parse(r.earlier));
    return { ...v, runId: r.id, source: r.source_id, unread: r.unread, share: r.item_count > 0 ? r.filled_count / r.item_count : null, items: r.item_count };
  });
  // A source with several runs closing takes the status of the latest run that passed or was held, and its staged
  // records become ready when any of them passed.
  const status = new Map();
  for (const v of out) {
    if (v.ready) status.set(v.source, { status: 'collected', items: v.items, share: v.share });
    else if (v.hold) status.set(v.source, { status: 'held', reason: v.reason });
  }
  const collected = [...status].filter(([, s]) => s.status === 'collected').map(([id, s]) => ({ id, items: s.items, share: s.share }));
  const held = [...status].filter(([, s]) => s.status === 'held').map(([id, s]) => ({ id, reason: s.reason }));
  const ready = [...new Set(out.filter((v) => v.ready).map((v) => v.source))];
  const ids = JSON.stringify(out.map((v) => v.runId));
  const pick = (field) => `(SELECT json_extract(value, '$.${field}') FROM json_each(?1) WHERE json_extract(value, '$.id') = `;
  await db.batch([
    [`UPDATE collector_jobs SET state = 'skipped', note = 'given up: the run closed', finished_at = ?2
      WHERE run_id IN (SELECT value FROM json_each(?1)) AND state IN ('waiting', 'sent')`, ids, now],
    [`UPDATE collector_runs SET result = ${pick('result')}collector_runs.id), reason = ${pick('reason')}collector_runs.id),
        filled_share = ${pick('share')}collector_runs.id), ended_at = ?2
      WHERE id IN (SELECT json_extract(value, '$.id') FROM json_each(?1)) AND result = 'running'`,
      JSON.stringify(out.map((v) => ({ id: v.runId, result: v.result, reason: v.reason, share: v.share }))), now],
    [`DELETE FROM collector_pages WHERE run_id IN (SELECT value FROM json_each(?1))`, ids],
    [`UPDATE collector_sources SET status = 'collected', reason = NULL, last_good_at = ?2,
        last_good_items = ${pick('items')}collector_sources.id), last_good_share = ${pick('share')}collector_sources.id)
      WHERE id IN (SELECT json_extract(value, '$.id') FROM json_each(?1)) AND status <> 'blocked'`, JSON.stringify(collected), now],
    // As in closeRunIfDone: every staged record of a source that passed becomes ready.
    [`UPDATE collector_staging SET state = 'ready', updated_at = ?2 WHERE source_id IN (SELECT value FROM json_each(?1)) AND state = 'staged'`,
      JSON.stringify(ready), now],
    [`UPDATE collector_sources SET status = 'held', reason = ${pick('reason')}collector_sources.id)
      WHERE id IN (SELECT json_extract(value, '$.id') FROM json_each(?1)) AND status <> 'blocked'`, JSON.stringify(held)],
  ]);
  return out.map((v) => ({ runId: v.runId, source: v.source, result: v.result, reason: v.reason, unread: v.unread }));
}
