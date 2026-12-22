// The wait inside the consumer (fetch-routine.js waitForSite). Queue messages come due a little early or late and
// four consumers run at once, so jobs whose slots were a gap apart can arrive together. The jobs here run in
// simulate(), which delivers messages to four consumers on a simulated clock, so a job can wait for its site as in the
// Worker. Each request takes 800 ms of that clock. The pages are small invented pages.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sqliteAvailable } from '../../worker/test/support/fake-d1.js';
import { addJobs } from '../src/jobs.js';
import { pauseFor } from '../src/fetch-rules.js';
import { WAIT_MAX_MS } from '../src/fetch-routine.js';
import { QUERY_LIMIT } from '../src/db.js';
import { makeEnv, simClock, simulate, timerDeps } from './support.js';

const skip = !sqliteAvailable;
const NOW = '2026-12-20T10:00:00Z';
const ITEM = (k) => `https://sf.funcheap.com/show-${k}-night-out/`;
const UK_ITEM = (k) => `https://www.eventbrite.co.uk/e/show-${k}`;
const REQUEST_MS = 800;
const PAGE = { body: '<html><body>An invented page with no event.</body></html>' };

const stateOf = (env, id) => env.d1.rows('SELECT state FROM collector_jobs WHERE id = ?', id)[0].state;

function saveRobots(env, origin) {
  env.d1.db.prepare("INSERT INTO collector_robots (origin, status, body, fetched_at) VALUES (?, 'none', '', ?)").run(origin, env.nowMs);
}

// An env whose requests take REQUEST_MS of the simulated clock, and a list of every request with its start and end.
function setup(pages) {
  const env = makeEnv({ now: NOW, pages });
  const sim = simClock(env.nowMs);
  const fetches = [];
  const serve = env.fetchFn;
  env.fetchFn = async (url, opts) => {
    const entry = { url, site: new URL(url).hostname, startMs: sim.now() };
    fetches.push(entry);
    await sim.sleep(REQUEST_MS);
    entry.endMs = sim.now();
    return serve(url, opts);
  };
  return { env, sim, fetches };
}

// Puts jobs on the queue as messages that all come due now, as late deliveries do.
async function deliverTogether(env, sourceId, targets) {
  const deps = await timerDeps(env);
  const jobs = await addJobs(deps.db, { sourceId, nowMs: env.nowMs }, targets.map((target) => ({ step: 'item', target })));
  env.d1.db.prepare(`UPDATE collector_jobs SET state = 'sent', sent_at = ? WHERE id IN (${jobs.map(() => '?').join(',')})`)
    .run(new Date(env.nowMs).toISOString().slice(0, 19) + 'Z', ...jobs.map((j) => j.id));
  for (const j of jobs) env.queue.sent.push({ body: { id: j.id }, delaySeconds: 0, dueMs: env.nowMs });
  return jobs;
}

// Asserts that each request to the site starts at least the site's pause after the one before it ended.
function assertPaused(fetches, host, pauseMs) {
  const mine = fetches.filter((f) => f.site === host).sort((a, b) => a.startMs - b.startMs);
  for (let i = 1; i < mine.length; i += 1) {
    assert.ok(mine[i].startMs - mine[i - 1].endMs >= pauseMs,
      `${host}: a request at ${mine[i].startMs} comes ${mine[i].startMs - mine[i - 1].endMs} ms after the one before ended`);
  }
}

test('four jobs of one site delivered at the same moment all finish without parking, spaced by the site\'s pause', { skip }, async () => {
  const pages = Object.fromEntries([0, 1, 2, 3].map((k) => [ITEM(k), PAGE]));
  const { env, sim, fetches } = setup(pages);
  saveRobots(env, 'https://sf.funcheap.com');
  const jobs = await deliverTogether(env, 'funcheap', [0, 1, 2, 3].map(ITEM));
  const start = sim.nowMs;

  const { results, maxQueries } = await simulate(env, sim);

  assert.deepEqual(jobs.map((j) => stateOf(env, j.id)), ['done', 'done', 'done', 'done']);
  assert.equal(results.filter((r) => r.outcome === 'waiting').length, 0, JSON.stringify(results));
  assert.equal(fetches.length, 4);
  assert.equal(new Set(fetches.map((f) => f.url)).size, 4);
  assertPaused(fetches, 'sf.funcheap.com', pauseFor('funcheap.com', null));
  // The first reads at once and one more waits for the site inside the consumer, so two pages are read within the
  // first few seconds. Only one job a site waits at a time: the other two go back to the queue once.
  const early = fetches.filter((f) => f.startMs - start < 5000);
  assert.equal(early.length, 2);
  assert.equal(results.filter((r) => r.outcome === 'later').length, 2);
  // No run held its consumer longer than the longest wait and one request, and each stayed inside D1's query limit.
  for (const r of results) assert.ok(r.endMs - r.startMs <= WAIT_MAX_MS + REQUEST_MS, `a run took ${r.endMs - r.startMs} ms`);
  assert.ok(maxQueries <= QUERY_LIMIT, `${maxQueries} D1 queries in one run`);
});

// Delivery lateness in ms, message by message: uneven, as queue delivery is.
const UNEVEN = [0, 2600, 100, 2900, 300, 1500, 2700, 0, 2200, 400, 2800];

test('ten jobs of one site delivered unevenly late all finish; without the wait the same deliveries park jobs', { skip }, async () => {
  const run = async (wait) => {
    const pages = Object.fromEntries([...Array(10).keys()].map((k) => [ITEM(k), PAGE]));
    const { env, sim, fetches } = setup(pages);
    saveRobots(env, 'https://sf.funcheap.com');
    const jobs = await deliverTogether(env, 'funcheap', [...Array(10).keys()].map(ITEM));
    let n = 0;
    await simulate(env, sim, { late: () => UNEVEN[n++ % UNEVEN.length], wait });
    return { states: jobs.map((j) => stateOf(env, j.id)), fetches };
  };
  const withWait = await run(true);
  assert.deepEqual(withWait.states, Array(10).fill('done'));
  assert.equal(withWait.fetches.length, 10);
  assertPaused(withWait.fetches, 'sf.funcheap.com', pauseFor('funcheap.com', null));
  // The collector of 19 December: jobs sent back to booked slots still met, found the site busy twice and parked.
  const without = await run(false);
  assert.ok(without.states.filter((s) => s === 'waiting').length >= 2, JSON.stringify(without.states));
});

test('two sites do not delay each other: a job waiting for one site never holds the other site\'s jobs', { skip }, async () => {
  const pages = Object.fromEntries([...[0, 1, 2, 3].map((k) => [ITEM(k), PAGE]), ...[0, 1].map((k) => [UK_ITEM(k), PAGE])]);
  const { env, sim, fetches } = setup(pages);
  saveRobots(env, 'https://sf.funcheap.com');
  saveRobots(env, 'https://www.eventbrite.co.uk');
  const start = sim.nowMs;
  const funcheap = await deliverTogether(env, 'funcheap', [ITEM(0), ITEM(1)]);
  const eventbrite = await deliverTogether(env, 'eventbrite-london', [UK_ITEM(0), UK_ITEM(1)]);
  const more = await deliverTogether(env, 'funcheap', [ITEM(2), ITEM(3)]);

  await simulate(env, sim);

  for (const j of [...funcheap, ...eventbrite, ...more]) assert.equal(stateOf(env, j.id), 'done');
  // Each site's first page is read at once, whatever the other site's jobs do.
  const first = (host) => Math.min(...fetches.filter((f) => f.site === host).map((f) => f.startMs));
  assert.equal(first('sf.funcheap.com'), start);
  assert.equal(first('www.eventbrite.co.uk'), start);
  assertPaused(fetches, 'sf.funcheap.com', pauseFor('funcheap.com', null));
  assertPaused(fetches, 'www.eventbrite.co.uk', pauseFor('eventbrite.co.uk', null));
  // Eventbrite's second page waited inside the consumer for the 4 second pause, while Funcheap went on.
  const uk = fetches.filter((f) => f.site === 'www.eventbrite.co.uk').map((f) => f.startMs - start).sort((a, b) => a - b);
  assert.ok(uk[1] >= REQUEST_MS + pauseFor('eventbrite.co.uk', null) && uk[1] < WAIT_MAX_MS, `the second Eventbrite page at ${uk[1]} ms`);
  const sf = fetches.filter((f) => f.site === 'sf.funcheap.com').map((f) => f.startMs - start).sort((a, b) => a - b);
  assert.ok(sf[1] < uk[1], 'Funcheap read its second page before Eventbrite could');
});

test('a site that rests is not waited for: the job goes back to the queue at once', { skip }, async () => {
  const { env, sim, fetches } = setup({ [ITEM(0)]: PAGE });
  saveRobots(env, 'https://sf.funcheap.com');
  env.d1.db.prepare("INSERT INTO collector_sites (site, rest_until) VALUES ('funcheap.com', ?)").run(env.nowMs + 1800000);
  const [job] = await deliverTogether(env, 'funcheap', [ITEM(0)]);
  const { results } = await simulate(env, sim, { max: 1 });
  assert.equal(results[0].outcome, 'later');
  assert.equal(results[0].endMs, results[0].startMs);
  assert.equal(fetches.length, 0);
  assert.equal(stateOf(env, job.id), 'sent');
});

test('a site in the last seconds of a rest is not waited for: no request goes out before the rest ends', { skip }, async () => {
  const { env, sim, fetches } = setup({ [ITEM(0)]: PAGE });
  saveRobots(env, 'https://sf.funcheap.com');
  const restEnd = env.nowMs + 7000;
  env.d1.db.prepare("INSERT INTO collector_sites (site, rest_until) VALUES ('funcheap.com', ?)").run(restEnd);
  const [job] = await deliverTogether(env, 'funcheap', [ITEM(0)]);
  const { results } = await simulate(env, sim, { max: 1 });
  assert.equal(results[0].outcome, 'later');
  assert.equal(results[0].endMs, results[0].startMs);
  assert.ok(fetches.every((f) => f.startMs >= restEnd), 'a request went out during the rest');
  assert.equal(fetches.length, 0);
  assert.equal(stateOf(env, job.id), 'sent');
});

test('a job that reads robots.txt and then waits for the page shares one wait: 20 seconds and six claims in all', { skip }, async () => {
  // No saved robots.txt: the first job reads it, and the page claim then finds the site's pause.
  const pages = Object.fromEntries([0, 1].map((k) => [ITEM(k), PAGE]));
  const { env, sim, fetches } = setup(pages);
  const jobs = await deliverTogether(env, 'funcheap', [ITEM(0), ITEM(1)]);
  const { results, maxQueries } = await simulate(env, sim);
  assert.deepEqual(jobs.map((j) => stateOf(env, j.id)), ['done', 'done']);
  assert.equal(fetches.filter((f) => f.url.endsWith('/robots.txt')).length, 1);
  assertPaused(fetches, 'sf.funcheap.com', pauseFor('funcheap.com', null));
  for (const r of results) assert.ok(r.endMs - r.startMs <= WAIT_MAX_MS + 2 * REQUEST_MS, `a run took ${r.endMs - r.startMs} ms`);
  assert.ok(maxQueries <= QUERY_LIMIT, `${maxQueries} D1 queries in one run`);
});

test('pages that redirect to other sites finish inside D1\'s query limit, and every site keeps its pause', { skip }, async () => {
  const { env, sim, fetches } = setup({});
  const serve = env.fetchFn;
  // Each page goes through two other sites, none of whose robots.txt files is saved yet.
  const hop = (url) => {
    const k = /show-(\d)/.exec(url)?.[1];
    if (!k) return null;
    if (url.includes('funcheap')) return `https://one.example.org/show-${k}`;
    if (url.includes('one.example')) return `https://two.example.net/show-${k}`;
    return null;
  };
  env.fetchFn = async (url, opts) => {
    const res = await serve(url, opts);
    if (url.startsWith('https://two.example.net/show')) return new Response(PAGE.body);
    return hop(url) ? new Response(null, { status: 302, headers: { location: hop(url) } }) : res;
  };
  const jobs = await deliverTogether(env, 'funcheap', [0, 1, 2, 3].map(ITEM));
  const { results, maxQueries } = await simulate(env, sim);
  const states = jobs.map((j) => stateOf(env, j.id));
  assert.ok(states.filter((s) => s === 'done').length >= 2 && states.every((s) => s === 'done' || s === 'waiting'), JSON.stringify(results));
  assert.ok(maxQueries <= QUERY_LIMIT, `${maxQueries} D1 queries in one run`);
  assertPaused(fetches, 'one.example.org', pauseFor('example.org', null));
  assertPaused(fetches, 'two.example.net', pauseFor('example.net', null));
});
