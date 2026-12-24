// A page job (step list, item or browser): read one page under the fetch rules, parse it, and stage what changed.
// One page per queue run, so each run stays inside 10 ms of CPU. A big page is read in parts of PART_SIZE items: the
// first part keeps the page in D1, and each later part is its own job.
import { readPage, WAIT_MAX_MS } from './fetch-routine.js';
import { browserRead } from './browser.js';
import { siteStore } from './site-store.js';
import { PARSERS } from './parse/index.js';
import { SOURCE_BY_ID } from './sources.js';
import { FALSE_DAILY_RUN, extract, fingerprint, hasRequired, nextStart } from './extract.js';
import { addJobs, failTry, finishJob, sendJobs, sendLater } from './jobs.js';
import { closeRunIfDone, countItems } from './runs.js';
import { NO_FUTURE_SESSION, OUTSIDE_AREA } from './golive.js';
import { NO_USABLE_SESSION } from './repeats.js';
import { utcText } from './util.js';
import { joinPerformances } from './parse/common.js';

// 25, not 50: a part of 50 iCal events took about 9 ms of CPU on a busy machine (dry run, 14 December).
export const PART_SIZE = 25;
// D1 keeps a value of up to 2 MB; a larger page is read again for each part.
const KEEP_MAX = 1900000;
// An item page seen in the last 6 days is not read again unless its event starts in the next 7 days.
export const SEEN_DAYS = 6;
const NEAR_DAYS = 7;
// A skipped record comes back to staging when its source changes it and it was skipped for one of these reasons: a new
// date, or a new place, can settle them. A record skipped by the keep-or-skip rules or by the model stays skipped.
const SKIPS_THAT_END = JSON.stringify([NO_FUTURE_SESSION, NO_USABLE_SESSION, OUTSIDE_AREA]);
// collector_items rows are written again at most every 2 days when nothing changed, to save D1 writes.
const TOUCH_DAYS = 2;

function splitPart(target) {
  const m = /#part=(\d+)$/.exec(target);
  return m ? { url: target.slice(0, m.index), part: Number(m[1]) } : { url: target, part: 0 };
}

// The wait for a site that is busy for a few seconds (fetch-routine.js waitForSite). The Worker passes sleep and clock
// (index.js); without them, as in most tests, a busy site sends the job back to the queue at once.
const waitOf = (deps) => (deps.sleep ? { wait: { maxMs: WAIT_MAX_MS, sleep: deps.sleep }, clock: deps.clock ?? Date.now } : {});

// Reads the page of a job. Returns { body } or { done: true } when the job ended here (wait, skip, failure).
async function fetchBody(deps, job, source, url) {
  const { db, nowMs } = deps;
  const store = siteStore(db);
  const result = job.step === 'browser'
    ? await browserRead(deps, url, store)
    : await readPage(url, { store, fetchFn: deps.fetchFn, nowMs, accept: source.json ? 'application/json' : undefined, step: job.step, ...waitOf(deps) });
  if (result.kind === 'ok') return { body: result.body };
  if (result.kind === 'later') return { done: true, outcome: await sendLater(deps, job, result.waitMs) };
  if (result.kind === 'robots') {
    await finishJob(db, job, 'skipped', result.why, nowMs);
  } else if (result.kind === 'blocked') {
    await finishJob(db, job, 'skipped', result.why, nowMs);
    // The source's own first page refused: the source is blocked until an admin changes it.
    if (job.step !== 'item') await db.run(`UPDATE collector_sources SET status = 'blocked', reason = ?2 WHERE id = ?1`, source.id, result.why);
  } else if (result.kind === 'cap') {
    await db.run(`UPDATE collector_jobs SET state = 'waiting' WHERE id = ?1 AND state = 'sent'`, job.id);
    return { done: true, outcome: 'cap' };
  } else {
    const how = await failTry(deps, job, result.why ?? `HTTP ${result.status}`);
    // A run whose last open job failed for good closes here too.
    if (how === 'failed') await closeRunIfDone(db, job.run_id, nowMs);
    return { done: true, outcome: how };
  }
  await closeRunIfDone(db, job.run_id, nowMs);
  return { done: true, outcome: result.kind };
}

export async function pageJob(deps, job) {
  const { db, nowMs } = deps;
  const source = SOURCE_BY_ID.get(job.source_id);
  if (!source) {
    await finishJob(db, job, 'skipped', 'source not in the register', nowMs);
    return { outcome: 'skipped' };
  }
  const { url, part } = splitPart(job.target);
  let body = null;
  if (part > 0) body = (await db.first(`SELECT body FROM collector_pages WHERE run_id = ?1 AND url = ?2`, job.run_id, url))?.body ?? null;
  if (body === null) {
    const got = await fetchBody(deps, job, source, url);
    if (got.done) return { outcome: got.outcome };
    body = got.body;
  }

  const step = job.step === 'item' ? 'item' : 'list';
  const parser = PARSERS[step === 'item' ? source.itemParser ?? 'jsonld' : source.parser];
  const context = job.context ? JSON.parse(job.context) : null;
  const out = parser(body, { url, nowMs, source, context, step, from: part * PART_SIZE, limit: PART_SIZE });

  const followUps = [];
  if (Number.isInteger(out.total) && out.total > (part + 1) * PART_SIZE) {
    if (part === 0 && body.length <= KEEP_MAX) {
      await db.run(
        `INSERT INTO collector_pages (run_id, url, body, fetched_at) VALUES (?1, ?2, ?3, ?4) ON CONFLICT DO NOTHING`,
        job.run_id, url, body, utcText(nowMs),
      );
    }
    followUps.push({ step: job.step === 'browser' ? 'list' : job.step, target: `${url}#part=${part + 1}`, context });
  }

  const staged = await stageItems(deps, source, job, url, body, out.items);

  // Item pages to read next, leaving out those read lately whose event is not near.
  const pages = out.pages ?? [];
  let known = 0;
  if (pages.some((p) => p.step === 'item')) {
    const keys = pages.filter((p) => p.step === 'item').map((p) => p.url);
    const fresh = await db.all(
      `SELECT item_key FROM collector_items WHERE source_id = ?1 AND item_key IN (SELECT value FROM json_each(?2))
       AND last_seen_at >= ?3 AND (next_start_at IS NULL OR next_start_at > ?4)`,
      source.id, JSON.stringify(keys), utcText(nowMs - SEEN_DAYS * 86400000), utcText(nowMs + NEAR_DAYS * 86400000),
    );
    const skip = new Set(fresh.map((r) => r.item_key));
    known = skip.size;
    for (const p of pages) if (!(p.step === 'item' && skip.has(p.url))) followUps.push({ step: p.step, target: p.url, context: p.context ?? null });
  } else {
    for (const p of pages) followUps.push({ step: p.step, target: p.url, context: p.context ?? null });
  }
  if (followUps.length) {
    const added = await addJobs(db, { runId: job.run_id, sourceId: source.id, nowMs }, followUps);
    await sendJobs(deps, added);
  }

  // Known item pages left unread count as seen and filled: their last read passed.
  await countItems(db, job.run_id, staged.seen + known, staged.filled + known);
  await finishJob(db, job, 'done', `${staged.seen} items, ${staged.changed} changed, ${followUps.length} pages`, nowMs);
  await closeRunIfDone(db, job.run_id, nowMs);
  return { outcome: 'done', items: staged.seen, changed: staged.changed, pages: followUps.length, dropped: staged.dropped };
}

// The items of a page with one key as one item. Items that also share a name are the dates of one event (a listing
// that gives each night of a run its own row with the same link), so the item takes all their sessions. An item
// with another name under the same key (a listing that repeats a featured event) is left out: the first counts.
function joinByKey(items) {
  const groups = new Map();
  const name = (it) => String(it.title ?? '').trim().toLowerCase();
  for (const it of items) {
    const group = groups.get(it.key);
    if (!group) groups.set(it.key, [it]);
    else if (name(group[0]) === name(it)) group.push(it);
  }
  return [...groups.values()].map((group) => joinPerformances(group, group[0].key));
}

// Extracts the items, and writes those whose facts changed to staging. Every item seen updates collector_items.
export async function stageItems(deps, source, job, pageUrl, body, items) {
  const { db, nowMs } = deps;
  const records = [];
  const dropped = [];
  const falseRuns = [];
  for (const item of joinByKey(items)) {
    const got = extract(item, { source, pageUrl, body, nowMs });
    if (got.record) records.push(got.record);
    else dropped.push(got.dropped);
    if (got.dropped === FALSE_DAILY_RUN) falseRuns.push(String(item.key).slice(0, 500));
  }
  // Such an item is kept as a skipped staging row, and a record staged from it before stops here. Skipped for this
  // reason it stays skipped (SKIPS_THAT_END), so the last few days of the run, too few to tell apart, do not bring it
  // back. A row already skipped, live or merged is left as it is.
  if (falseRuns.length) {
    await db.run(
      `INSERT INTO collector_staging (source_id, item_key, run_id, record, state, reason, created_at, updated_at)
       SELECT ?1, value, ?3, '{}', 'skipped', ?4, ?5, ?5 FROM json_each(?2) WHERE true
       ON CONFLICT (source_id, item_key) DO UPDATE SET state = 'skipped', reason = excluded.reason, updated_at = excluded.updated_at
       WHERE collector_staging.state IN ('staged', 'ready', 'held', 'failed')`,
      source.id, JSON.stringify([...new Set(falseRuns)]), job.run_id ?? null, FALSE_DAILY_RUN, utcText(nowMs),
    );
  }
  // Two keys can end alike once cut to their length: the first counts.
  const unique = records.filter((r, i) => records.findIndex((x) => x.key === r.key) === i);
  if (unique.length === 0) return { seen: 0, filled: 0, changed: 0, dropped };
  const fps = unique.map((r) => fingerprint(r));
  const before = await db.all(
    `SELECT item_key, fingerprint FROM collector_items WHERE source_id = ?1 AND item_key IN (SELECT value FROM json_each(?2))`,
    source.id, JSON.stringify(unique.map((r) => r.key)),
  );
  const old = new Map(before.map((r) => [r.item_key, r.fingerprint]));
  const changed = unique.filter((r, i) => old.get(r.key) !== fps[i]);
  const now = utcText(nowMs);
  const statements = [
    [
      `INSERT INTO collector_items (source_id, item_key, fingerprint, first_seen_at, last_seen_at, next_start_at)
       SELECT ?1, json_extract(value, '$.key'), json_extract(value, '$.fp'), ?2, ?2, json_extract(value, '$.next')
       FROM json_each(?3) WHERE true
       ON CONFLICT (source_id, item_key) DO UPDATE SET fingerprint = excluded.fingerprint, last_seen_at = excluded.last_seen_at,
         next_start_at = excluded.next_start_at
       WHERE collector_items.fingerprint <> excluded.fingerprint OR collector_items.last_seen_at < ?4`,
      source.id, now, JSON.stringify(unique.map((r, i) => ({ key: r.key, fp: fps[i], next: nextStart(r, nowMs) }))), utcText(nowMs - TOUCH_DAYS * 86400000),
    ],
  ];
  if (changed.length) {
    const staysSkipped = `collector_staging.state = 'skipped' AND coalesce(collector_staging.reason, '') NOT IN (SELECT value FROM json_each(?5))`;
    statements.push([
      `INSERT INTO collector_staging (source_id, item_key, run_id, record, state, created_at, updated_at, activity_id)
       SELECT ?1, json_extract(j.value, '$.key'), ?2, json_extract(j.value, '$.record'), 'staged', ?3, ?3, ci.activity_id
       FROM json_each(?4) j LEFT JOIN collector_items ci ON ci.source_id = ?1 AND ci.item_key = json_extract(j.value, '$.key')
       WHERE true
       ON CONFLICT (source_id, item_key) DO UPDATE SET run_id = excluded.run_id, record = excluded.record, updated_at = excluded.updated_at,
         state = CASE WHEN ${staysSkipped} THEN 'skipped' ELSE 'staged' END,
         reason = CASE WHEN ${staysSkipped} THEN collector_staging.reason END,
         activity_id = coalesce(collector_staging.activity_id, excluded.activity_id)`,
      source.id, job.run_id, now, JSON.stringify(changed.map((r) => ({ key: r.key, record: JSON.stringify(r) }))), SKIPS_THAT_END,
    ]);
  }
  await db.batch(statements);
  const filled = unique.filter((r) => hasRequired(r, source.required)).length;
  return { seen: unique.length, filled, changed: changed.length, dropped };
}
