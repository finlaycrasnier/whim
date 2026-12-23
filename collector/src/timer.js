// The two daily timers (collector plan, section 3).
//   10:00 UTC (2 am in San Francisco, 10 am in London): the runs that are a day old close, then discovery of due
//     sources, the page jobs left waiting, the clean-up, and a second model slice with the neurons the night left.
//   00:30 UTC, just after the free allowances reset: the status line about the day that ended and the cadence check,
//     the runs that are a day old close, the page jobs left waiting (a second chance each day), the merge of copies of
//     repeating events, the model slice (updates, then model jobs within the neuron cap, shared fairly between the
//     cities), and the card jobs within the browser and KV caps.
// Each timer run writes job rows and queue messages only; the work happens in the queue consumer, one job a run.
import { SEND_QUERIES, addJobs, sendJobs } from './jobs.js';
import { closeStaleRuns, discover } from './runs.js';
import { cleanup } from './cleanup.js';
import { APPLY_QUERIES, applyUpdates } from './golive.js';
import { ENDED_QUERIES, clearEnded } from './redraw.js';
import { JOB_LIFE_MS, MERGE_QUERIES, MODEL_QUEUE_SQL, joinRepeats, mergeRepeats, retireUnusable, sourceFacts } from './repeats.js';
import { dayStatus, writeStatus } from './status.js';
import { CAPS, BROWSER_READ_RESERVE_MS, OPS_PER_MESSAGE, utcDay } from './usage.js';
import { NEURONS_PER_EVENT } from './model.js';
import { utcText } from './util.js';
import { AREA_LIST } from './areas.js';
import { nightAlerts } from './alerts.js';
import { flushUsage, isWriteLimitError, WRITE_LIMIT_WHY } from './limits.js';

const DAY_MS = 86400000;
// A card takes about 3.3 s of browser time (plan: 45 cards in 2.5 minutes); 5 s is planned.
export const BROWSER_MS_PER_CARD = 5000;
// Messages older than this have expired from the queue (24 hours), so their jobs are sent again.
const EXPIRED_MS = JOB_LIFE_MS;
// The most jobs one timer run sends again.
export const RESEND_MAX = 400;
// The queries of resendStale: the read, then sendJobs' two.
const RESEND_QUERIES = 3;
// The queries of the card jobs: the cards whose date passed, two reads, the new jobs, then sendJobs' two.
const CARD_QUERIES = 5 + ENDED_QUERIES;

async function state(db) {
  // All columns: the alert columns (migration 0012) are read when they exist, and a collector deployed before the
  // migration still runs (alerts.js hasAlertColumns).
  return (await db.first('SELECT * FROM collector_state WHERE id = 1')) ?? { every_days: 1 };
}

// Sends again the jobs left waiting (a cap or a second wait stopped them) and those whose message expired, oldest
// first: a job of an older run goes before any job of a newer run, so no job waits behind the limit for days. A run
// gives up its open jobs when it is a day old (runs.js closeStaleRuns), so the oldest are the nearest to that end.
// Within one moment, list pages go before item pages.
export async function resendStale(deps, steps, extraDelayS = 0, limit = RESEND_MAX) {
  const { db, nowMs } = deps;
  const rows = await db.all(
    `SELECT id, step, target FROM collector_jobs
     WHERE step IN (SELECT value FROM json_each(?3)) AND (state = 'waiting' OR (state = 'sent' AND sent_at < ?1))
     ORDER BY created_at, CASE step WHEN 'list' THEN 0 WHEN 'browser' THEN 1 WHEN 'item' THEN 2 WHEN 'model' THEN 3 ELSE 4 END, id
     LIMIT ?2`,
    utcText(nowMs - EXPIRED_MS), limit, JSON.stringify(steps),
  );
  return sendJobs(deps, rows, extraDelayS);
}

const PAGE_STEPS = ['list', 'browser', 'item'];

// Shares the night's model jobs between the cities: each gets an equal share, and the share a city cannot use (it has
// fewer records waiting) goes to the others, in rounds, within the same night. A pick left over after equal shares
// goes to the cities in list order. demand: { city: records waiting }. Returns { city: jobs }.
export function fairShare(total, demand) {
  const keys = Object.keys(demand);
  const out = Object.fromEntries(keys.map((k) => [k, 0]));
  let left = Math.max(0, Math.floor(total));
  let open = keys.filter((k) => demand[k] > 0);
  while (left > 0 && open.length > 0) {
    const each = Math.floor(left / open.length);
    for (const k of open) {
      if (left === 0) break;
      const give = Math.min(Math.max(each, 1), demand[k] - out[k], left);
      out[k] += give;
      left -= give;
    }
    open = open.filter((k) => out[k] < demand[k]);
  }
  return out;
}

// The queries of one model slice: the read, the new jobs, then sendJobs' own.
const SLICE_QUERIES = 2 + SEND_QUERIES;
// The most model jobs one timer run sends.
const MODELS_MAX = 300;

// The model jobs that the day's neuron cap and queue cap leave room for.
function modelRoom(usage) {
  const byNeurons = Math.floor(usage.left('neurons') / NEURONS_PER_EVENT);
  const byQueue = Math.floor(usage.left('queue_ops') / OPS_PER_MESSAGE / 2);
  return Math.max(0, Math.min(byNeurons, byQueue, MODELS_MAX));
}

// Sends model jobs for ready records, shared between the cities by fairShare, so a big London day cannot starve San
// Francisco. MODEL_QUEUE_SQL (repeats.js) says which records may go and in what order within a city. A record goes to
// its source's city. Records whose model job waits (a cap stopped it) or whose message expired are picked like new
// ones, and their job is sent again; a record whose job is on its way is left out, and that job's neurons count as
// used. The jobs go out in turns, one city after another, so a cap reached late in the day stops each city's last
// jobs, not one city's. It costs SLICE_QUERIES queries however many sources and cities have records.
async function modelSlice(deps, room) {
  const { db, nowMs } = deps;
  const rows = room > 0
    ? await db.all(MODEL_QUEUE_SQL, sourceFacts(nowMs), utcText(nowMs), utcText(nowMs - JOB_LIFE_MS), utcText(nowMs + DAY_MS), room)
    : [];
  const picked = Object.fromEntries(AREA_LIST.map((a) => [a.key, rows.filter((r) => r.city === a.key)]));
  const share = fairShare(room - (rows[0]?.in_flight ?? 0), Object.fromEntries(Object.entries(picked).map(([k, list]) => [k, list.length])));
  const queues = Object.entries(picked).map(([city, list]) => list.slice(0, share[city]));
  const order = [];
  for (let i = 0; queues.some((q) => i < q.length); i += 1) for (const q of queues) if (i < q.length) order.push(q[i]);
  const added = await addJobs(db, { nowMs }, order.filter((r) => r.job_id === null).map((r) => ({ step: 'model', target: r.target, sourceId: r.source_id })));
  const idOf = new Map(added.map((j) => [j.target, j.id]));
  const jobs = order.map((r) => ({ id: r.job_id ?? idOf.get(r.target), step: 'model', target: r.target })).filter((j) => j.id !== undefined);
  return { share, sent: await sendJobs(deps, jobs) };
}

// The most D1 rows the steps before a model slice may write on repeats and on records with nothing to attend, by
// timer and by whether pages are read that day (the 10:00 discovery). A discovery day already writes about 27,000 of
// the 30,000 rows a day, another day about 10,000. So a long queue (the first night of these steps) clears over a few
// nights: at most 1,900 rows more on a discovery day and 13,300 on another day. After that, a day needs far less.
export const CATCH_UP = Object.freeze({
  night: { discovery: { merge: 400, join: 800, retire: 300 }, quiet: { merge: 3000, join: 6000, retire: 2400 } },
  morning: { discovery: { merge: 0, join: 300, retire: 100 }, quiet: { merge: 0, join: 1500, retire: 400 } },
});
// The queries of prepareQueue: join, retire, then the updates.
const PREPARE_QUERIES = 2 + APPLY_QUERIES;

// Runs one step that must not stop the run: a fault is logged and goes into the timer output in place of the step's
// result. D1's daily write limit still stops the run (runTimer).
async function step(name, run) {
  try {
    return await run();
  } catch (err) {
    if (isWriteLimitError(err)) throw err;
    const why = String(err?.message ?? err).slice(0, 200);
    console.error(`collector: the ${name} step failed:`, why);
    return `failed: ${why}`;
  }
}

// The steps before a model slice: the ready records that repeat a stored activity join it, those with no session left
// to attend are skipped, and the changes to stored activities are applied.
async function prepareQueue(deps, budget, out) {
  out.joined = await step('join', () => joinRepeats(deps, budget.join));
  out.retired = await step('retire', () => retireUnusable(deps, budget.retire));
  out.updates = await step('updates', () => applyUpdates(deps));
}

// The 10:00 timer.
export async function morning(deps) {
  const { db, nowMs, usage } = deps;
  const today = utcDay(nowMs);
  const s = await state(db);
  const out = { today };
  // The runs a day old close first, so a daily source's run from the last 10:00 timer is closed before its next starts.
  out.closed = await closeStaleRuns(deps);
  // Every second day: skip the day after a discovery.
  const yesterday = utcDay(nowMs - DAY_MS);
  if (s.last_discovery_on === today) out.discovery = 'already ran today';
  else if (s.every_days === 2 && s.last_discovery_on === yesterday) out.discovery = 'every second day: not today';
  else {
    await db.run('UPDATE collector_state SET last_discovery_on = ?1 WHERE id = 1', today);
    const found = await discover({ ...deps, everyDays: s.every_days });
    out.discovery = { sources: found.started.map((x) => x.source), sent: found.sent };
  }
  out.resent = await resendStale(deps, PAGE_STEPS);
  out.cleanup = await cleanup(deps);

  // A second model slice with the neurons the night left, so the records of runs that closed since then (above, or
  // after 00:30) do not wait for the next night. It uses the same day's caps, and leaves out the records whose job is
  // on its way.
  if (usage.stopped() || modelRoom(usage) === 0) out.slice = 'no neurons, queue room or D1 rows left today';
  else if (db.queriesLeft() < PREPARE_QUERIES + SLICE_QUERIES) out.slice = 'no D1 queries left';
  else {
    await prepareQueue(deps, CATCH_UP.morning[typeof out.discovery === 'object' ? 'discovery' : 'quiet'], out);
    const slice = await modelSlice(deps, modelRoom(usage));
    out.models = slice.sent;
    out.modelShare = slice.share;
  }
  return out;
}

// The cadence rule: when a counter was above half its cap on each of the last two days, read every second day; when
// every counter was under half on both days, read daily again.
export function cadence(dayA, dayB, current) {
  const over = (u) => Object.keys(CAPS).some((k) => (u[k] ?? 0) > CAPS[k] / 2);
  if (over(dayA) && over(dayB)) return 2;
  if (!over(dayA) && !over(dayB)) return 1;
  return current;
}

// The 00:30 timer.
export async function night(deps) {
  const { db, nowMs, usage } = deps;
  const today = utcDay(nowMs);
  const s = await state(db);
  const out = { today };

  // The status line and the cadence, about the day that ended.
  const yesterday = utcDay(nowMs - DAY_MS);
  let every = s.every_days ?? 1;
  if (s.last_status_on !== yesterday) {
    const data = await dayStatus(db, yesterday);
    const before = await db.all('SELECT counter, used FROM collector_usage WHERE day = ?1', utcDay(nowMs - 2 * DAY_MS));
    every = cadence(data.used, Object.fromEntries(before.map((r) => [r.counter, r.used])), every);
    data.every_days = every;
    // The alert email, when the sender is set. It never throws; its values go in the same update as the status mark.
    const alert = await nightAlerts(deps, data, s);
    if (alert) {
      data.alert = alert.result;
      if (alert.faults.length) data.faults = alert.faults;
      await db.run(
        'UPDATE collector_state SET last_status_on = ?1, every_days = ?2, alert_fault_on = ?3, alert_summary_on = ?4, alert_memory = ?5 WHERE id = 1',
        yesterday, every, alert.faultOn, alert.summaryOn, alert.memory,
      );
    } else {
      await db.run('UPDATE collector_state SET last_status_on = ?1, every_days = ?2 WHERE id = 1', yesterday, every);
    }
    out.status = (await writeStatus(deps, data)) ? data.line : 'not written';
  }

  if (s.last_slice_on === today) {
    out.slice = 'already ran today';
    return out;
  }
  await db.run('UPDATE collector_state SET last_slice_on = ?1 WHERE id = 1', today);
  // Runs a day old close before the model slice, so the records of a run that passes can go live tonight.
  out.closed = await closeStaleRuns(deps);
  // The page jobs left waiting go again, so a parked job has two chances a day before its run closes. This comes
  // before the model slice, which uses the D1 queries that are left. Pages and model jobs use different lanes, so
  // neither delays the other, and the model share below still has half the queue cap left after 400 page jobs.
  out.resent = db.queriesLeft() >= RESEND_QUERIES ? await resendStale(deps, PAGE_STEPS) : 'no D1 queries left';

  // The copies of repeating events merge first, so this night's records join the kept ones. The merge waits for
  // another night when the other steps need its queries (a night that closes runs).
  const budget = CATCH_UP.night[every === 2 && s.last_discovery_on === yesterday ? 'quiet' : 'discovery'];
  out.merged = db.queriesLeft() >= MERGE_QUERIES + PREPARE_QUERIES + SLICE_QUERIES + CARD_QUERIES
    ? await step('merge', () => mergeRepeats(deps, budget.merge)) : 'no D1 queries left';
  await prepareQueue(deps, budget, out);

  // Model jobs: as many as the neuron cap and the queue cap allow. The slice also picks the jobs left waiting.
  const slice = await modelSlice(deps, modelRoom(usage));
  out.models = slice.sent;
  out.modelShare = slice.share;

  // The cards whose date passed since they were drawn are cleared first, so they are drawn again tonight.
  out.redraw = db.queriesLeft() >= CARD_QUERIES ? await step('redraw', () => clearEnded(deps)) : 'no D1 queries left';

  // Card jobs: within the browser time left after the reserve for site reads, and the KV writes left. A card with no
  // drawn picture gets one job. A job that ended before the row last changed does not count: a fact on the
  // card changed since and cleared it (redraw.js). The ended jobs are read once, not once a card. A row with no photo
  // is taken too, because the job looks for one of the venue or a stock one.
  const byBrowser = Math.floor((usage.left('browser_ms') - BROWSER_READ_RESERVE_MS) / BROWSER_MS_PER_CARD);
  const cards = Math.max(0, Math.min(byBrowser, Math.floor(usage.left('kv_writes')) - 2, 60));
  const want = cards
    ? await db.all(
      `WITH ended AS MATERIALIZED (SELECT CAST(target AS INTEGER) AS id, max(finished_at) AS at FROM collector_jobs
         WHERE step = 'screenshot' AND state IN ('done', 'skipped', 'failed') GROUP BY target)
       SELECT CAST(c.activity_id AS TEXT) AS target FROM collector_cards c LEFT JOIN ended e ON e.id = c.activity_id
       WHERE c.kv_key IS NULL AND (e.at IS NULL OR e.at < c.updated_at)
       ORDER BY c.updated_at LIMIT ?1`,
      cards,
    )
    : [];
  await addJobs(db, { sourceId: 'cards', nowMs }, want.map((r) => ({ step: 'screenshot', target: r.target })));
  // The jobs to send: those just added (they wait) and those a cap or a second wait stopped, or whose message
  // expired, which addJobs skips as their job is still open.
  const waiting = want.length
    ? await db.all(
      `SELECT id, step, target FROM collector_jobs WHERE step = 'screenshot' AND run_id IS NULL AND target IN (SELECT value FROM json_each(?1))
       AND (state = 'waiting' OR (state = 'sent' AND sent_at < ?2))`,
      JSON.stringify(want.map((r) => r.target)), utcText(nowMs - EXPIRED_MS),
    )
    : [];
  out.cards = await sendJobs(deps, waiting, 3600);
  return out;
}

// The cron of the 00:30 timer; any other cron runs the 10:00 timer.
export const NIGHT_CRON = '30 0 * * *';

// Runs one timer and writes what it used. When D1 refuses a write for the account's daily limit (limits.js), the run
// stops at that write: every step sends its queue messages only after its D1 write, so nothing more goes out. The
// run then writes one status entry that says why it stopped, and returns { stopped }. Any other fault still throws,
// after the usage is written.
export async function runTimer(deps, cron) {
  const { db, usage, nowMs } = deps;
  const timer = cron === NIGHT_CRON ? 'night' : 'morning';
  let out;
  try {
    out = timer === 'night' ? await night(deps) : await morning(deps);
  } catch (err) {
    if (!isWriteLimitError(err)) {
      await flushUsage(usage, db);
      throw err;
    }
    const line = `${utcDay(nowMs)}: the ${timer === 'night' ? '00:30' : '10:00'} UTC collector run stopped early: ${WRITE_LIMIT_WHY}`;
    const written = await writeStatus(deps, { day: utcDay(nowMs), timer, stopped: 'd1_write_limit', line });
    console.warn(`collector: ${line}`);
    return { today: utcDay(nowMs), stopped: 'd1_write_limit', status: written ? line : 'not written' };
  }
  await flushUsage(usage, db);
  return out;
}
