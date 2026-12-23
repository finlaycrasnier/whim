// The card jobs: a scene for every record at once, then a drawn card within the browser and KV write caps.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sqliteAvailable } from '../../worker/test/support/fake-d1.js';
import { SCENE_KEYS } from '../../worker/scripts/cards/event-scene.mjs';
import { cardHtml, oneLine, photoType, sceneOf, screenshotJob } from '../src/cards.js';
import { addJobs } from '../src/jobs.js';
import { night } from '../src/timer.js';
import { CAPS } from '../src/usage.js';
import { makeEnv, timerDeps } from './support.js';

const skip = !sqliteAvailable;
const PHOTO = 'https://img.example.org/p.jpg';
const PHOTO_BYTES = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4]);
const SHOT = new Uint8Array([0xff, 0xd8, 0xff, 0xdb, 9, 9, 9, 9, 9]);

function fakeBrowser(log) {
  return async () => ({
    async newPage() {
      return {
        async setViewport(v) { log.push(['viewport', v.width, v.height]); },
        async setContent(html) { log.push(['content', html.length]); },
        async evaluate(what) { log.push(['wait', what]); },
        async screenshot(o) { log.push(['shot', o.type]); return SHOT; },
      };
    },
    async close() {},
  });
}

async function cardEnv({ photo = PHOTO } = {}) {
  const env = makeEnv({ pages: { [PHOTO]: { body: PHOTO_BYTES, headers: { 'content-type': 'image/jpeg' } } } });
  env.d1.db.prepare(`INSERT INTO activities (id, public_id, city, title, description, place_name, currency, photo)
    VALUES (5, 'sfc0a1b2c3d4e', 'san_francisco', 'Example Goth Night', 'A dance night. It runs weekly.', 'Example Lounge', 'USD', ?)`).run(photo);
  env.d1.db.prepare(`INSERT INTO collector_cards (activity_id, scene, photo, updated_at) VALUES (5, 'dj', ?, '2026-12-13T00:00:00Z')`).run(photo);
  const browserLog = [];
  env.launch = fakeBrowser(browserLog);
  const deps = await timerDeps(env);
  const [job] = await addJobs(deps.db, { sourceId: 'cards', nowMs: env.nowMs }, [{ step: 'screenshot', target: '5' }]);
  env.d1.db.exec(`UPDATE collector_jobs SET state = 'sent'`);
  return { env, deps, job, browserLog };
}

test('every scene a record can take has a drawn scene card', () => {
  const kinds = ['live_shows', 'film', 'food_and_drink', 'outdoors', 'wellbeing', 'learning', 'social_and_games', 'sport', 'arts_and_culture', null];
  for (const kind of kinds) for (const title of ['Example Goth Night', 'Comedy night', 'Jazz trio', 'Yoga in the park', 'Trivia']) {
    assert.ok(SCENE_KEYS.includes(sceneOf({ kind, title, genre: null })), `${kind} ${title}`);
  }
});

test('the card page escapes the words and carries no outside address', () => {
  const html = cardHtml({ title: '<b>Rock & Roll</b>', line: 'One "line"', place: 'Bar' }, { type: 'image/jpeg', base64: 'AA==' }, { w500: 'AA==', w800: 'AA==' });
  assert.ok(html.includes('&lt;b&gt;Rock &amp; Roll&lt;/b&gt;'));
  assert.ok(!/https?:\/\//.test(html), 'the browser fetches nothing');
  assert.equal(oneLine('A goth night. It runs weekly.'), 'A goth night.');
  assert.ok(oneLine('word '.repeat(60)).length <= 110);
  assert.equal(photoType(PHOTO_BYTES), 'image/jpeg');
  assert.equal(photoType(new TextEncoder().encode('<html>')), null);
});

test('a card job draws the card, stores it under its hash and counts one KV write', { skip }, async () => {
  const { env, deps, job, browserLog } = await cardEnv();
  // The photo's host is read under the fetch rules: robots.txt first, then the photo once its pause has passed.
  let r = await screenshotJob(deps, job);
  assert.equal(r.outcome, 'later');
  deps.nowMs += 5000;
  env.d1.db.exec(`UPDATE collector_jobs SET state = 'sent'`);
  r = await screenshotJob(deps, job);
  assert.equal(r.outcome, 'done', JSON.stringify(r));
  assert.match(r.key, /^card\/sfc0a1b2c3d4e-[0-9a-f]{8}$/);
  assert.deepEqual(browserLog.map((x) => x[0]), ['viewport', 'content', 'wait', 'shot']);
  assert.deepEqual(browserLog[0], ['viewport', 1080, 1080]);
  assert.deepEqual([...env.cards.map.get(r.key)], [...SHOT]);
  assert.equal(deps.usage.total('kv_writes'), 1);
  assert.ok(deps.usage.total('browser_ms') >= 1000);
  assert.deepEqual(env.d1.rows('SELECT kv_key, bytes FROM collector_cards'), [{ kv_key: r.key, bytes: SHOT.length }]);
  // Done once: a second run of the same job skips.
  env.d1.db.exec(`UPDATE collector_jobs SET state = 'sent'`);
  assert.equal((await screenshotJob(deps, job)).outcome, 'skipped');
});

test('a second run of the same card job keeps the card the first run stored', { skip }, async () => {
  const { env, deps, job } = await cardEnv();
  const put = env.cards.put.bind(env.cards);
  // The other delivery of the job stores the same page under the same key while this run draws.
  env.cards.put = async (key, value) => {
    await put(key, value);
    env.d1.db.prepare(`UPDATE collector_cards SET kv_key = ?, bytes = ?, updated_at = '2026-12-13T01:00:00Z'`).run(key, value.length);
  };
  assert.equal((await screenshotJob(deps, job)).outcome, 'later');
  deps.nowMs += 5000;
  env.d1.db.exec(`UPDATE collector_jobs SET state = 'sent'`);
  const r = await screenshotJob(deps, job);
  assert.equal(r.outcome, 'done', JSON.stringify(r));
  assert.deepEqual([...env.cards.map.get(r.key)], [...SHOT]);
  assert.deepEqual(env.d1.rows('SELECT kv_key FROM collector_cards'), [{ kv_key: r.key }]);
  assert.equal(env.d1.rows('SELECT state FROM collector_jobs')[0].state, 'done');
});

test('past the KV write cap of 100 the card waits for the next day, with no browser and no fetch', { skip }, async () => {
  const { env, deps, job, browserLog } = await cardEnv();
  assert.equal(CAPS.kv_writes, 100);
  deps.usage.add('kv_writes', 100);
  const r = await screenshotJob(deps, job);
  assert.equal(r.outcome, 'cap');
  assert.equal(browserLog.length, 0);
  assert.equal(env.fetchFn.requests.length, 0);
  assert.equal(env.d1.rows('SELECT state FROM collector_jobs')[0].state, 'waiting');

  // The next night sends the waiting job again, an hour after the slice.
  await deps.usage.flush(deps.db);
  env.nowMs = Date.parse('2026-12-14T00:30:00Z');
  const out = await night(await timerDeps(env));
  assert.equal(out.cards, 1);
  assert.deepEqual(env.queue.sent.map((m) => [m.body.id, m.delaySeconds]), [[job.id, 3600]]);
  assert.equal(env.d1.rows('SELECT state FROM collector_jobs')[0].state, 'sent');
});

test('the night sends a card with no job yet once', { skip }, async () => {
  const { env } = await cardEnv();
  env.d1.db.exec('DELETE FROM collector_jobs');
  env.nowMs = Date.parse('2026-12-14T00:30:00Z');
  const out = await night(await timerDeps(env));
  assert.equal(out.cards, 1);
  const jobs = env.d1.rows(`SELECT id, state FROM collector_jobs WHERE step = 'screenshot'`);
  assert.equal(jobs.length, 1);
  assert.equal(jobs[0].state, 'sent');
  assert.deepEqual(env.queue.sent.map((m) => [m.body.id, m.delaySeconds]), [[jobs[0].id, 3600]]);
});

test('a card leaves the browser time kept for site reads', { skip }, async () => {
  const { env, deps, job, browserLog } = await cardEnv();
  deps.usage.add('browser_ms', CAPS.browser_ms - 150000);
  deps.nowMs += 5000;
  await screenshotJob(deps, job);
  env.d1.db.exec(`UPDATE collector_jobs SET state = 'sent'`);
  deps.nowMs += 5000;
  const r = await screenshotJob(deps, job);
  assert.equal(r.outcome, 'cap');
  assert.equal(browserLog.length, 0);
});

test('a photo that is not an image skips the card; the scene card stays', { skip }, async () => {
  const { env, deps, job } = await cardEnv({ photo: 'https://img.example.org/page.html' });
  env.fetchFn.requests.length = 0;
  await screenshotJob(deps, job);
  deps.nowMs += 5000;
  env.d1.db.exec(`UPDATE collector_jobs SET state = 'sent'`);
  const r = await screenshotJob(deps, job);
  assert.equal(r.outcome, 'skipped');
  assert.deepEqual(env.d1.rows('SELECT scene, kv_key FROM collector_cards'), [{ scene: 'dj', kv_key: null }]);
});

test('a photo its host refuses skips the card and never blocks the host', { skip }, async () => {
  const { env, deps, job } = await cardEnv({ photo: 'https://bucket.s3.example.com/p.jpg' });
  const serve = env.fetchFn;
  deps.fetchFn = async (url, init) => (url.endsWith('p.jpg') ? new Response('Forbidden', { status: 403 }) : serve(url, init));
  await screenshotJob(deps, job);
  deps.nowMs += 5000;
  env.d1.db.exec(`UPDATE collector_jobs SET state = 'sent'`);
  assert.equal((await screenshotJob(deps, job)).outcome, 'skipped');
  assert.deepEqual(env.d1.rows('SELECT site FROM collector_sites WHERE blocked_reason IS NOT NULL'), []);
});

test('a photo behind a redirect to an image host is drawn in one run when the job can wait for the sites', { skip }, async () => {
  const { env, deps, job } = await cardEnv({ photo: 'https://site.example.net/p.jpg' });
  const serve = env.fetchFn;
  deps.fetchFn = async (url, init) => (url === 'https://site.example.net/p.jpg' ? new Response(null, { status: 302, headers: { location: PHOTO } }) : serve(url, init));
  let now = deps.nowMs;
  deps.clock = () => now;
  deps.sleep = async (ms) => { now += ms; };
  const r = await screenshotJob(deps, job);
  assert.equal(r.outcome, 'done', JSON.stringify(r));
  assert.ok(deps.db.queries <= 50, `${deps.db.queries} D1 queries`);
});
