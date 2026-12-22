// Job rows and queue messages. Every page, model step and card is a job row in D1 (collector_jobs); the queue carries
// only the row's id (and a mark on a job sent again after a wait). Queue messages expire after a day, so waiting work
// lives in D1 and the timer sends it again.
import { OPS_PER_MESSAGE } from './usage.js';
import { pauseFor, siteOf } from './fetch-rules.js';
import { utcText } from './util.js';

export const MAX_ATTEMPTS = 3;
// The longest delay a queue message can carry (Queues: 12 hours).
export const MAX_DELAY_S = 12 * 3600;
// The queries of one sendJobs call: the booking of slots and the mark.
export const SEND_QUERIES = 2;
// Messages per sendBatch call (Queues: 100).
const SEND_BATCH = 100;

// Creates job rows and returns those that are new (a page already in the run, or a record or card with an open job,
// is skipped by the unique indexes). jobs: [{ step, target, context, sourceId }]. A job's own sourceId counts before
// the call's, so one statement adds the jobs of many sources.
export async function addJobs(db, { runId = null, sourceId = null, nowMs }, jobs) {
  if (jobs.length === 0) return [];
  const rows = jobs.map((j) => ({ step: j.step, target: j.target, context: j.context ? JSON.stringify(j.context) : null, source: j.sourceId ?? null }));
  return db.all(
    `INSERT INTO collector_jobs (run_id, source_id, step, target, context, created_at)
     SELECT ?1, coalesce(json_extract(value, '$.source'), ?2), json_extract(value, '$.step'), json_extract(value, '$.target'), json_extract(value, '$.context'), ?3
     FROM json_each(?4) WHERE true
     ON CONFLICT DO NOTHING
     RETURNING id, step, target`,
    runId, sourceId, utcText(nowMs), JSON.stringify(rows),
  );
}

// The time one request to a site takes, allowed for when jobs are spaced.
export const REQUEST_ALLOW_MS = 1000;
// The gap between two model jobs, which use no outside site of their own.
const LOCAL_GAP_MS = 3000;
// Browser Rendering opens one new browser every 20 seconds on the free plan.
const BROWSER_GAP_MS = 25000;
// The prefix of a lane's booking row in collector_sites (see bookSlots).
export const BOOK = 'book:';

// The gap of jobs to one site: the site's pause plus a second for the request itself, in whole seconds (a queue delay
// is whole seconds). Closer spacing makes jobs find the site busy and send themselves again, which costs queue
// operations: the dry run of 13 December sent 250 messages for 41 pages with a 1.5 second gap. A longer crawl delay in
// the site's robots.txt is noted in its booking row when robots.txt is read (site-store.js notePause), and so is a
// request that took longer than REQUEST_ALLOW_MS (noteSlow); bookSlots uses the longer gap.
export const gapOf = (pauseMs) => Math.ceil((pauseMs + REQUEST_ALLOW_MS) / 1000) * 1000;
export const siteGap = (site) => gapOf(pauseFor(site, null));

// The lane of a job: the jobs that must not run at once, and the gap between two of them. A page job's lane is its
// site; browser and card jobs share the browser; model jobs share one local lane. booked: the lane's next free time
// is kept in D1, so jobs sent in different batches and by different runs do not meet (bookSlots).
export function laneOf(job) {
  if (job.step === 'browser' || job.step === 'screenshot') return { key: 'browser', site: null, gap: BROWSER_GAP_MS, booked: true };
  if (job.step === 'list' || job.step === 'item') {
    try {
      const site = siteOf(new URL(job.target).hostname);
      return { key: site, site, gap: siteGap(site), booked: true };
    } catch {
      return { key: 'bad', site: null, gap: LOCAL_GAP_MS, booked: false };
    }
  }
  return { key: 'local', site: null, gap: LOCAL_GAP_MS, booked: false };
}

// The lane of a site that a job reads for another step (a model job's place search, a card's photo).
export const siteLane = (site) => ({ key: site, site, gap: siteGap(site), booked: true });

// Books the next free slots of some lanes, in one statement, so two runs that book at once never get the same slot.
// wants: [{ lane, n, fromMs }]. A lane's slots start at the latest of fromMs, the end of the slots booked before, and
// the site's own next request time and rest (collector_sites). Slots past the queue's longest delay are not booked,
// and a lane with no slot inside it keeps its bookings as they were. Returns, in the order of wants,
// { startMs, count, gap }: count slots at startMs, startMs + gap, and so on.
//
// Each lane's bookings live in a row of collector_sites named book:<lane>, which the fetch routine never reads:
// next_at is the end of the booked time, rest_until the start of the slots booked last, and slow_count the gap in ms
// (the longer of the lane's own gap and the one robots.txt sets). No migration was needed for them.
export async function bookSlots(db, nowMs, wants) {
  if (wants.length === 0) return [];
  const limit = nowMs + MAX_DELAY_S * 1000;
  const rows = await db.all(
    `INSERT INTO collector_sites (site, next_at, rest_until, slow_count)
     SELECT key, start + k * gap, start, gap FROM (
       SELECT key, gap, start, CASE WHEN start > ?2 THEN 0 ELSE min(n, CAST((?2 - start) / gap AS INTEGER) + 1) END AS k FROM (
         SELECT ?3 || json_extract(w.value, '$.key') AS key, json_extract(w.value, '$.n') AS n,
           max(json_extract(w.value, '$.gap'), coalesce(b.slow_count, 0)) AS gap,
           max(json_extract(w.value, '$.from'), coalesce(b.next_at, 0), coalesce(s.next_at, 0), coalesce(s.rest_until, 0)) AS start
         FROM json_each(?1) w
         LEFT JOIN collector_sites b ON b.site = ?3 || json_extract(w.value, '$.key')
         LEFT JOIN collector_sites s ON s.site = json_extract(w.value, '$.site')
       )
     ) WHERE k > 0
     ON CONFLICT (site) DO UPDATE SET next_at = excluded.next_at, rest_until = excluded.rest_until, slow_count = excluded.slow_count
     RETURNING site, next_at, rest_until, slow_count`,
    JSON.stringify(wants.map((w) => ({ key: w.lane.key, site: w.lane.site, n: w.n, gap: w.lane.gap, from: Math.ceil(w.fromMs) }))), limit, BOOK,
  );
  const byKey = new Map(rows.map((r) => [r.site.slice(BOOK.length), r]));
  return wants.map((w) => {
    const r = byKey.get(w.lane.key);
    return r ? { startMs: r.rest_until, count: Math.round((r.next_at - r.rest_until) / r.slow_count), gap: r.slow_count } : { startMs: limit + 1, count: 0, gap: w.lane.gap };
  });
}

// The delay in whole seconds of each job, or null for a job that cannot go out inside the queue's longest delay.
// Jobs of a booked lane take its next free slots; jobs of other lanes are spaced from fromMs.
async function plan(db, nowMs, jobs, fromMs) {
  const lanes = new Map();
  jobs.forEach((j, i) => {
    const lane = laneOf(j);
    if (!lanes.has(lane.key)) lanes.set(lane.key, { lane, at: [] });
    lanes.get(lane.key).at.push(i);
  });
  const booked = [...lanes.values()].filter((l) => l.lane.booked);
  const slots = await bookSlots(db, nowMs, booked.map((l) => ({ lane: l.lane, n: l.at.length, fromMs })));
  const delays = new Array(jobs.length).fill(null);
  booked.forEach((l, b) => {
    const { startMs, count, gap } = slots[b];
    l.at.slice(0, count).forEach((i, k) => {
      delays[i] = Math.max(0, Math.ceil((startMs + k * gap - nowMs) / 1000));
    });
  });
  for (const l of lanes.values()) {
    if (l.lane.booked) continue;
    l.at.forEach((i, k) => {
      delays[i] = Math.max(0, Math.ceil((fromMs + k * l.lane.gap - nowMs) / 1000));
    });
  }
  return delays.map((d) => (d !== null && d <= MAX_DELAY_S ? d : null));
}

// Marks jobs sent, then sends them to the queue, each with a delay that lands in a free slot of its lane. Stops when
// the day's queue cap is reached; the rest stay waiting. A job whose slot would pass the queue's longest delay also
// stays waiting, at no queue cost, for the next morning's resend. Returns the number sent. extraDelayS: no job goes
// sooner than this.
//
// The booking and the mark come first: when D1 refuses them (its daily write limit, d1-limits.js), no message goes
// out. A send that fails after the mark leaves its jobs 'sent', and resendStale sends them again once their sent_at
// is older than a queue message lives.
export async function sendJobs(deps, jobs, extraDelayS = 0) {
  const { db, queue, usage, nowMs } = deps;
  const room = Math.floor(usage.left('queue_ops') / OPS_PER_MESSAGE);
  const fit = jobs.slice(0, Math.max(0, room));
  if (fit.length === 0) return 0;
  const delays = await plan(db, nowMs, fit, nowMs + extraDelayS * 1000);
  const go = fit.map((j, i) => ({ id: j.id, delay: delays[i] })).filter((j) => j.delay !== null);
  if (go.length === 0) return 0;
  await db.run(
    `UPDATE collector_jobs SET state = 'sent', sent_at = ?1 WHERE id IN (SELECT value FROM json_each(?2))`,
    utcText(nowMs), JSON.stringify(go.map((j) => j.id)),
  );
  for (let i = 0; i < go.length; i += SEND_BATCH) {
    await queue.sendBatch(go.slice(i, i + SEND_BATCH).map((j) => ({ body: { id: j.id }, delaySeconds: j.delay })));
  }
  usage.add('queue_ops', go.length * OPS_PER_MESSAGE);
  return go.length;
}

// A fault of a service the collector calls (the place search, Workers AI), not of the record. The job waits for the
// next timer instead of using up its tries, and its staged record stays ready.
export class ServiceFault extends Error {}

// Parks a job in D1: it waits for the next timer run, which sends it again at no cost until then. A job that ended
// meanwhile (its run gave up its open jobs, runs.js closeStaleRuns) stays as it is.
async function park(db, jobId) {
  await db.run(`UPDATE collector_jobs SET state = 'waiting' WHERE id = ?1 AND state = 'sent'`, jobId);
  return 'waiting';
}

// Sends one job again after a wait (a busy site, a 429, a place search that waits, a failed try), in the first free
// slot of its lane no sooner than waitMs. The row stays 'sent'. As in sendJobs, the D1 writes come first, so a
// refused write sends no message. Returns 'later' when the job went back to the queue, or 'waiting' when it waits in
// D1 instead: the queue cap is reached, the slot would pass the queue's longest delay, or this run of the job was
// itself sent after a wait (deps.again), so a job never goes round the queue twice in a row for a busy site.
// options: site, the site the job waited on when it is not the job's own page (a place search, a photo); retry, a
// failed try that goes back whatever the run was.
export async function sendLater(deps, job, waitMs, { site = null, retry = false } = {}) {
  const { queue, usage, db, nowMs } = deps;
  if (!usage.has('queue_ops', OPS_PER_MESSAGE)) return park(db, job.id);
  if (deps.again && !retry) return park(db, job.id);
  const lane = site ? siteLane(site) : laneOf(job);
  const fromMs = nowMs + Math.max(1000, waitMs);
  const [slot] = lane.booked ? await bookSlots(db, nowMs, [{ lane, n: 1, fromMs }]) : [{ startMs: fromMs, count: 1 }];
  const delay = Math.ceil((slot.startMs - nowMs) / 1000);
  if (slot.count === 0 || delay > MAX_DELAY_S) return park(db, job.id);
  await db.run(`UPDATE collector_jobs SET sent_at = ?2 WHERE id = ?1`, job.id, utcText(nowMs));
  await queue.send(retry ? { id: job.id } : { id: job.id, again: 1 }, { delaySeconds: delay });
  usage.add('queue_ops', OPS_PER_MESSAGE);
  return 'later';
}

export async function finishJob(db, job, state, note, nowMs) {
  await db.run(
    `UPDATE collector_jobs SET state = ?2, note = ?3, finished_at = ?4 WHERE id = ?1`,
    job.id, state, note ? String(note).slice(0, 300) : null, utcText(nowMs),
  );
}

// A failed try: the job waits and is sent again after a wait, or after three tries it is failed and listed for the
// admin. The staged record of a failed model job is failed too, whatever step failed (the texts, the vector, the write
// that makes it live), so no later night picks it again. It comes back when its source changes it (pages.js). A
// ServiceFault takes no try: the job is parked.
export async function failTry(deps, job, fault) {
  const { db, nowMs } = deps;
  if (fault instanceof ServiceFault) return park(db, job.id);
  const error = fault?.message ?? fault;
  const attempts = job.attempts + 1;
  if (attempts >= MAX_ATTEMPTS) {
    await db.batch([
      [`UPDATE collector_jobs SET state = 'failed', attempts = ?2, note = ?3, finished_at = ?4 WHERE id = ?1`, job.id, attempts, String(error).slice(0, 300), utcText(nowMs)],
      [`INSERT INTO collector_failed_jobs (job_id, source_id, step, target, error, failed_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6) ON CONFLICT (job_id) DO NOTHING`,
        job.id, job.source_id, job.step, job.target, String(error).slice(0, 500), utcText(nowMs)],
      ...(job.step === 'model' ? [[`UPDATE collector_staging SET state = 'failed', reason = ?2, updated_at = ?3 WHERE id = ?1 AND state = 'ready'`,
        Number(job.target), String(error).slice(0, 200), utcText(nowMs)]] : []),
    ]);
    return 'failed';
  }
  await db.run(`UPDATE collector_jobs SET attempts = ?2, note = ?3 WHERE id = ?1`, job.id, attempts, String(error).slice(0, 300));
  await sendLater(deps, job, 5 * 60 * 1000 * attempts, { retry: true });
  return 'retry';
}
