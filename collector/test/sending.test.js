// What sending costs. Each queue message costs 3 of the day's 6,000 queue operations, so a job should cost close to
// one send. Jobs of one site take its next free slots, kept in D1 across batches and runs; a job that finds its site
// busy goes back once to the site's next free slot, then waits in D1; a slot past the queue's longest delay is never
// sent. The pages here are small invented pages.
import { mock, test } from 'node:test';
import assert from 'node:assert/strict';
import { sqliteAvailable } from '../../worker/test/support/fake-d1.js';
import { addJobs, sendJobs, siteGap, MAX_DELAY_S } from '../src/jobs.js';
import { discover } from '../src/runs.js';
import { morning, night, resendStale } from '../src/timer.js';
import { runJob } from '../src/consumer.js';
import { Db } from '../src/db.js';
import { drain, fixture, makeEnv, timerDeps } from './support.js';

const skip = !sqliteAvailable;
const NOW = '2026-12-19T10:00:00Z';
// Funcheap reads list pages, then an item page for each link (the links parser). Its site's gap is 3 seconds.
const LIST = (n) => `https://sf.funcheap.com/day-${n}/`;
const ITEM = (n, k) => `https://sf.funcheap.com/show-${n}-${k}-night-out/`;
const FUNCHEAP_GAP = 3000;
const EVENTBRITE_UK = (n) => `https://www.eventbrite.co.uk/e/show-${n}`;

const listPage = (n, count) => `<html><body>${Array.from({ length: count }, (_, k) => `<a href="${ITEM(n, k)}">Show ${k}</a>`).join('')}</body></html>`;

// Every message sent, with its due moment, kept after drain() takes it off the queue.
function countSends(env) {
  const all = [];
  const { send, sendBatch } = env.queue;
  const keep = (body, delaySeconds = 0) => all.push({ body, delaySeconds, dueMs: env.nowMs + delaySeconds * 1000 });
  env.queue.send = async (body, opts = {}) => {
    keep(body, opts.delaySeconds);
    return send(body, opts);
  };
  env.queue.sendBatch = async (messages) => {
    for (const m of messages) keep(m.body, m.delaySeconds);
    return sendBatch(messages);
  };
  return all;
}

const targetOf = (env, id) => env.d1.rows('SELECT target FROM collector_jobs WHERE id = ?', id)[0].target;
const stateOf = (env, id) => env.d1.rows('SELECT state FROM collector_jobs WHERE id = ?', id)[0].state;
const queueOps = (env) => env.d1.rows("SELECT coalesce(sum(used), 0) AS n FROM collector_usage WHERE counter = 'queue_ops'")[0].n;

// The site's robots.txt is saved, so a job reads its page at once.
function saveRobots(env, origin) {
  env.d1.db.prepare("INSERT INTO collector_robots (origin, status, body, fetched_at) VALUES (?, 'none', '', ?)").run(origin, env.nowMs);
}

function siteBusyUntil(env, site, ms, column = 'next_at') {
  env.d1.db.prepare(`INSERT INTO collector_sites (site, ${column}) VALUES (?1, ?2) ON CONFLICT (site) DO UPDATE SET ${column} = ?2`).run(site, ms);
}

// Asserts that the due moments are at least gap apart.
function assertSpaced(dues, gap, what) {
  const sorted = [...dues].sort((a, b) => a - b);
  for (let i = 1; i < sorted.length; i += 1) assert.ok(sorted[i] - sorted[i - 1] >= gap, `${what}: ${sorted[i - 1]} and ${sorted[i]} are under ${gap} ms apart`);
}

test('20 list pages of one site with 10 item pages each cost about one send a job, spaced by the site pause', { skip }, async () => {
  const pages = {};
  for (let n = 0; n < 20; n += 1) pages[LIST(n)] = { body: listPage(n, 10) };
  for (let n = 0; n < 20; n += 1) for (let k = 0; k < 10; k += 1) pages[ITEM(n, k)] = { body: '<html><body>An invented page with no event.</body></html>' };
  const env = makeEnv({ now: NOW, pages });
  const sends = countSends(env);
  const deps = await timerDeps(env);
  const lists = await addJobs(deps.db, { sourceId: 'funcheap', nowMs: env.nowMs }, Array.from({ length: 20 }, (_, n) => ({ step: 'list', target: LIST(n) })));
  assert.equal(await sendJobs(deps, lists), 20);
  await deps.usage.flush(deps.db);
  const results = await drain(env, { max: 2000 });

  const jobs = env.d1.rows('SELECT step, state FROM collector_jobs');
  assert.equal(jobs.filter((j) => j.step === 'item').length, 200);
  assert.ok(jobs.every((j) => j.state === 'done'), JSON.stringify(jobs.filter((j) => j.state !== 'done')));
  // 220 jobs. The first job of the day reads robots.txt, which takes the site's pause, so it goes back once.
  assert.ok(sends.length <= 220 + 2, `${sends.length} sends for 220 jobs`);
  assert.ok(results.filter((r) => r.outcome === 'later').length <= 2);
  assert.equal(queueOps(env), sends.length * 3);
  // Every message to the site comes due at least the site's gap after the one before.
  assert.equal(siteGap('funcheap.com'), FUNCHEAP_GAP);
  assertSpaced(sends.map((m) => m.dueMs), FUNCHEAP_GAP, 'funcheap');
  // No page was asked twice.
  const asked = env.fetchFn.requests.filter((u) => !u.endsWith('/robots.txt'));
  assert.equal(asked.length, 220);
  assert.equal(new Set(asked).size, 220);
});

test('on a slow site, where each request takes 2.5 seconds, every job still finishes the same day', { skip }, async () => {
  const pages = {};
  for (let n = 0; n < 20; n += 1) pages[LIST(n)] = { body: listPage(n, 10) };
  for (let n = 0; n < 20; n += 1) for (let k = 0; k < 10; k += 1) pages[ITEM(n, k)] = { body: '<html><body>An invented page with no event.</body></html>' };
  const env = makeEnv({ now: NOW, pages });
  // Each answer takes 2.5 seconds, longer than the site's gap leaves for it after the pause.
  mock.timers.enable({ apis: ['Date'], now: env.nowMs });
  const fetchFn = env.fetchFn;
  env.fetchFn = async (url, opts) => {
    mock.timers.tick(2500);
    return fetchFn(url, opts);
  };
  try {
    const sends = countSends(env);
    const deps = await timerDeps(env);
    const lists = await addJobs(deps.db, { sourceId: 'funcheap', nowMs: env.nowMs }, Array.from({ length: 20 }, (_, n) => ({ step: 'list', target: LIST(n) })));
    assert.equal(await sendJobs(deps, lists), 20);
    await deps.usage.flush(deps.db);
    await drain(env, { max: 2000 });

    const jobs = env.d1.rows('SELECT step, state FROM collector_jobs');
    assert.equal(jobs.filter((j) => j.step === 'item').length, 200);
    assert.deepEqual(jobs.filter((j) => j.state !== 'done'), []);
    assert.ok(env.queue.sent.length === 0);
    // The slow first requests send some jobs back once; the rest are spaced for the real request time.
    assert.ok(sends.length <= 220 * 1.25, `${sends.length} sends for 220 jobs`);
  } finally {
    mock.timers.reset();
  }
});

test('a job that finds its site busy goes back once to the next free slot, then waits in D1', { skip }, async () => {
  const env = makeEnv({ now: NOW });
  const sends = countSends(env);
  saveRobots(env, 'https://sf.funcheap.com');
  const deps = await timerDeps(env);
  const [a, b] = await addJobs(deps.db, { sourceId: 'funcheap', nowMs: env.nowMs }, [{ step: 'item', target: ITEM(1, 1) }, { step: 'item', target: ITEM(1, 2) }]);
  assert.equal(await sendJobs(deps, [a, b]), 2);
  await deps.usage.flush(deps.db);
  env.queue.take();
  // Another reader holds the site for 10 minutes.
  siteBusyUntil(env, 'funcheap.com', env.nowMs + 600000);
  const first = await runJob({ ...env, db: new Db(env.d1) }, a.id);
  const second = await runJob({ ...env, db: new Db(env.d1) }, b.id);
  assert.deepEqual([first.outcome, second.outcome], ['later', 'later']);
  const back = env.queue.take();
  assert.equal(back.length, 2);
  // Each goes back with the whole wait, to its own slot: the second one a gap after the first.
  assert.deepEqual(back.map((m) => m.body), [{ id: a.id, again: 1 }, { id: b.id, again: 1 }]);
  assert.deepEqual(back.map((m) => m.delaySeconds), [600, 603]);
  assert.equal(env.fetchFn.requests.length, 0);

  // When the first comes back, the site is busy again: the job waits in D1 and costs no queue operation.
  env.nowMs = back[0].dueMs;
  siteBusyUntil(env, 'funcheap.com', env.nowMs + 600000);
  const opsBefore = queueOps(env);
  const third = await runJob({ ...env, db: new Db(env.d1) }, a.id, { again: true });
  assert.equal(third.outcome, 'waiting');
  assert.equal(stateOf(env, a.id), 'waiting');
  assert.equal(env.queue.sent.length, 0);
  assert.equal(queueOps(env), opsBefore);
  assert.equal(sends.length, 4);
});

test('a job whose slot would pass the queue\'s longest delay stays waiting and costs nothing', { skip }, async () => {
  const env = makeEnv({ now: NOW });
  saveRobots(env, 'https://sf.funcheap.com');
  const deps = await timerDeps(env);
  const jobs = await addJobs(deps.db, { sourceId: 'funcheap', nowMs: env.nowMs }, [1, 2, 3].map((k) => ({ step: 'item', target: ITEM(2, k) })));

  // The site rests for 13 hours: no slot fits inside 12 hours.
  siteBusyUntil(env, 'funcheap.com', env.nowMs + 13 * 3600000, 'rest_until');
  assert.equal(await sendJobs(deps, jobs), 0);
  assert.equal(env.queue.sent.length, 0);
  assert.equal(deps.usage.total('queue_ops'), 0);
  assert.deepEqual(jobs.map((j) => stateOf(env, j.id)), ['waiting', 'waiting', 'waiting']);

  // The rest ends 4 seconds before the longest delay: two slots fit, the third job stays waiting.
  siteBusyUntil(env, 'funcheap.com', env.nowMs + MAX_DELAY_S * 1000 - 4000, 'rest_until');
  assert.equal(await sendJobs(deps, jobs), 2);
  assert.deepEqual(env.queue.sent.map((m) => m.delaySeconds), [MAX_DELAY_S - 4, MAX_DELAY_S - 1]);
  assert.deepEqual(jobs.map((j) => stateOf(env, j.id)), ['sent', 'sent', 'waiting']);
  assert.equal(deps.usage.total('queue_ops'), 6);
  await deps.usage.flush(deps.db);
  env.queue.take();

  // A busy job whose next free slot is past the longest delay waits in D1 instead of going back.
  env.d1.db.prepare("UPDATE collector_sites SET rest_until = 0 WHERE site = 'funcheap.com'").run();
  env.d1.db.prepare("UPDATE collector_jobs SET state = 'sent' WHERE id = ?").run(jobs[2].id);
  siteBusyUntil(env, 'funcheap.com', env.nowMs + 13 * 3600000);
  const out = await runJob({ ...env, db: new Db(env.d1) }, jobs[2].id);
  assert.equal(out.outcome, 'waiting');
  assert.equal(stateOf(env, jobs[2].id), 'waiting');
  assert.equal(env.queue.sent.length, 0);
  assert.equal(queueOps(env), 6);
});

test('the morning resend spaces the jobs of one site after the pages discovery sent', { skip }, async () => {
  const env = makeEnv({ now: NOW });
  const sends = countSends(env);
  const deps = await timerDeps(env);
  // Item jobs a cap stopped yesterday wait in D1.
  const waiting = await addJobs(deps.db, { sourceId: 'funcheap', nowMs: env.nowMs - 86400000 },
    Array.from({ length: 30 }, (_, k) => ({ step: 'item', target: ITEM(3, k) })));
  const out = await morning(deps);
  assert.equal(out.resent, 30);
  assert.ok(waiting.every((j) => stateOf(env, j.id) === 'sent'));
  // Discovery sent Funcheap's 14 day pages; the 30 item jobs take the slots after them, none at the same moment.
  const funcheap = sends.filter((m) => new URL(targetOf(env, m.body.id)).hostname === 'sf.funcheap.com');
  assert.equal(funcheap.length, 14 + 30);
  assertSpaced(funcheap.map((m) => m.dueMs), FUNCHEAP_GAP, 'funcheap');
  const resent = new Set(waiting.map((j) => j.id));
  const firstResent = Math.min(...funcheap.filter((m) => resent.has(m.body.id)).map((m) => m.delaySeconds));
  assert.equal(firstResent, 14 * 3);

  // A second resend the same day continues after them.
  await deps.usage.flush(deps.db);
  env.d1.db.prepare("UPDATE collector_jobs SET state = 'waiting' WHERE id = ?").run(waiting[0].id);
  const later = await timerDeps(env);
  assert.equal(await resendStale(later, ['item']), 1);
  assert.equal(sends.at(-1).delaySeconds, (14 + 30) * 3);
});

test('two sites do not delay each other', { skip }, async () => {
  const env = makeEnv({ now: NOW });
  const deps = await timerDeps(env);
  const jobs = await addJobs(deps.db, { sourceId: 'eventbrite-london', nowMs: env.nowMs }, [0, 1, 2].flatMap((n) => [
    { step: 'item', target: ITEM(4, n) }, { step: 'item', target: EVENTBRITE_UK(n) },
  ]));
  assert.equal(await sendJobs(deps, jobs), 6);
  const delays = Object.fromEntries(env.queue.take().map((m) => [targetOf(env, m.body.id), m.delaySeconds]));
  assert.deepEqual([0, 1, 2].map((n) => delays[ITEM(4, n)]), [0, 3, 6]);
  assert.deepEqual([0, 1, 2].map((n) => delays[EVENTBRITE_UK(n)]), [0, 5, 10]);

  // A site that rests for an hour holds only its own jobs.
  siteBusyUntil(env, 'funcheap.com', env.nowMs + 3600000, 'rest_until');
  const more = await addJobs(deps.db, { sourceId: 'eventbrite-london', nowMs: env.nowMs }, [
    { step: 'item', target: ITEM(5, 0) }, { step: 'item', target: 'https://www.eventbrite.com/e/other-1' },
  ]);
  assert.equal(await sendJobs(deps, more), 2);
  const next = Object.fromEntries(env.queue.take().map((m) => [targetOf(env, m.body.id), m.delaySeconds]));
  assert.deepEqual([next[ITEM(5, 0)], next['https://www.eventbrite.com/e/other-1']], [3600, 0]);
});

test('a model job whose place search is busy goes back once to the search\'s next free slot', { skip }, async () => {
  const FOOPEE = 'http://www.foopee.com/punk/the-list/';
  const env = makeEnv({ pages: { [FOOPEE]: { body: fixture('foopee-index.html') }, [`${FOOPEE}by-date.0.html`]: { body: fixture('foopee-week.html') } } });
  env.d1.db.prepare('UPDATE settings SET active_embedding_version = ?').run('qwen3-embedding-0.6b-d512/texts-v1');
  if (env.d1.count('settings') === 0) env.d1.db.prepare('INSERT INTO settings (id, active_embedding_version) VALUES (1, ?)').run('qwen3-embedding-0.6b-d512/texts-v1');
  const start = await timerDeps(env);
  await discover(start, { only: ['foopee'] });
  await start.usage.flush(start.db);
  await drain(env);

  env.nowMs = Date.parse('2026-12-14T00:30:00Z');
  const sends = countSends(env);
  const nightDeps = await timerDeps(env);
  const out = await night(nightDeps);
  await nightDeps.usage.flush(nightDeps.db);
  assert.ok(out.models >= 5);
  // The place search is held for five minutes by another reader.
  siteBusyUntil(env, 'openstreetmap.org', env.nowMs + 300000);
  const done = await drain(env);
  const models = env.d1.rows("SELECT id FROM collector_jobs WHERE step = 'model'").length;
  assert.ok(done.filter((r) => r.outcome === 'live').length >= 4, JSON.stringify(done.map((r) => r.outcome)));
  assert.ok(sends.length <= 2 * models, `${sends.length} sends for ${models} model jobs`);
  // Those sent back come due in the search's own slots, a gap apart, after it is free.
  const back = sends.filter((m) => m.body.again === 1);
  assert.ok(back.length >= 1);
  assertSpaced(back.map((m) => m.dueMs), siteGap('openstreetmap.org'), 'place search');
  assert.ok(Math.min(...back.map((m) => m.dueMs)) >= Date.parse('2026-12-14T00:35:00Z'));
});

test('a crawl delay in robots.txt spaces the site\'s jobs by that delay plus a second', { skip }, async () => {
  const env = makeEnv({ now: NOW, pages: {
    'https://sf.funcheap.com/robots.txt': { body: 'User-agent: *\nCrawl-delay: 10\nAllow: /\n' },
    [LIST(0)]: { body: listPage(0, 5) },
    ...Object.fromEntries([0, 1, 2, 3, 4].map((k) => [ITEM(0, k), { body: '<html><body>An invented page with no event.</body></html>' }])),
  } });
  const sends = countSends(env);
  const deps = await timerDeps(env);
  const [list] = await addJobs(deps.db, { sourceId: 'funcheap', nowMs: env.nowMs }, [{ step: 'list', target: LIST(0) }]);
  await sendJobs(deps, [list]);
  await deps.usage.flush(deps.db);
  // The first run reads robots.txt and waits the 10 second pause; the second reads the list page.
  await drain(env, { max: 2 });
  const items = sends.filter((m) => targetOf(env, m.body.id) !== LIST(0));
  assert.equal(items.length, 5);
  assertSpaced(items.map((m) => m.dueMs), 11000, 'funcheap with a crawl delay');
  const results = await drain(env);
  assert.deepEqual(results.map((r) => r.outcome), ['done', 'done', 'done', 'done', 'done']);
});
