// The queue consumer: one job per run (max_batch_size 1). It loads the day's usage, runs the job's step, and writes
// what the run used. The collector keeps its own retries in D1 (failTry), so every message is acknowledged.
import { Db } from './db.js';
import { Usage } from './usage.js';
import { pageJob } from './pages.js';
import { modelJob } from './golive.js';
import { screenshotJob } from './cards.js';
import { failTry, MAX_ATTEMPTS } from './jobs.js';
import { closeRunIfDone } from './runs.js';
import { flushUsage, isWriteLimitError, WRITE_LIMIT_WHY } from './limits.js';

// A job may start this many times (retries and site waits included) before it counts as failed.
export const MAX_RUNS = 12;

const STEPS = { list: pageJob, item: pageJob, browser: pageJob, model: modelJob, screenshot: screenshotJob };

// Runs one job. deps: { db: Db, queue, ai, cards, log, launch, fonts, fetchFn, nowMs }. again: the message was a send
// after a wait (sendLater), so a second wait parks the job in D1. Returns what the step returned, for the tests and the
// dry run.
export async function runJob(deps, jobId, { again = false } = {}) {
  const { db } = deps;
  const usage = await Usage.load(db, deps.nowMs);
  const run = { ...deps, usage, again };
  // Each queue run is one Worker invocation of the free plan's 100,000 a day.
  usage.add('requests', 1);
  let result;
  try {
    const stopped = usage.stopped();
    // Count the run before any work, so a job the platform stops every time (over its CPU time) ends as failed.
    const job = await db.first(`UPDATE collector_jobs SET runs = runs + 1 WHERE id = ?1 AND state = 'sent' RETURNING *`, jobId);
    if (!job) result = { outcome: 'ignored', why: 'no job waiting for this message' };
    else if (job.runs > MAX_RUNS) {
      result = { outcome: await failTry(run, { ...job, attempts: MAX_ATTEMPTS }, `started ${job.runs - 1} times without finishing`) };
      await closeRunIfDone(db, job.run_id, run.nowMs);
    }
    else if (stopped) {
      // A D1 or queue cap: the job waits in D1 for the next day.
      await db.run(`UPDATE collector_jobs SET state = 'waiting' WHERE id = ?1 AND state = 'sent'`, job.id);
      result = { outcome: 'cap', why: `${stopped} cap reached` };
    } else {
      try {
        result = await STEPS[job.step](run, job);
      } catch (err) {
        if (isWriteLimitError(err)) throw err;
        console.error('collector: job failed', job.id, job.step, err?.message ?? err);
        result = { outcome: await failTry(run, job, err), error: String(err?.message ?? err).slice(0, 200) };
        if (result.outcome === 'failed') await closeRunIfDone(db, job.run_id, run.nowMs);
      }
    }
  } catch (err) {
    // D1 refuses writes for the account's daily limit (limits.js): the job stops where it is and is not counted as a
    // failure. Its row stays 'sent', so resendStale sends it again once the message would have expired. The run's
    // usage cannot be written either.
    if (!isWriteLimitError(err)) throw err;
    console.warn('collector: job', jobId, 'stopped:', WRITE_LIMIT_WHY);
    result = { outcome: 'cap', why: WRITE_LIMIT_WHY };
  } finally {
    await flushUsage(usage, db);
  }
  return result;
}

export async function handleBatch(batch, makeDeps) {
  for (const message of batch.messages) {
    const id = Number(message.body?.id);
    if (Number.isInteger(id)) {
      const deps = makeDeps();
      await runJob({ ...deps, db: new Db(deps.d1) }, id, { again: message.body?.again === 1 });
    }
    message.ack();
  }
}
