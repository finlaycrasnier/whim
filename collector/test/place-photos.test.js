// The photo of a card: the event's own, else one of the venue, else a stock photo that fits, else the drawn scene.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sqliteAvailable } from '../../worker/test/support/fake-d1.js';
import { SCENE_KEYS } from '../../worker/scripts/cards/event-scene.mjs';
import DATA from '../src/place-photos.json' with { type: 'json' };
import { photoBook, placeKey } from '../src/place-photos.js';
import { areaByKey } from '../src/areas.js';
import { OWN_PHOTO_RUNS, PHOTO_MAX_BYTES, cardHtml } from '../src/cards.js';
import { refuseBeforeFetch } from '../src/fetch-routine.js';
import { addJobs } from '../src/jobs.js';
import { Db } from '../src/db.js';
import { night } from '../src/timer.js';
import { runJob } from '../src/consumer.js';
import { applyUpdates, modelJob } from '../src/golive.js';
import { drain, makeEnv, timerDeps } from './support.js';

const skip = !sqliteAvailable;
const NOW = '2026-12-14T00:30:00Z';
const DAY = 86400000;
const START = '2026-12-20T03:00:00Z';
const OWN = 'https://img.example.org/own.jpg';
const VENUE = 'https://upload.wikimedia.org/thumb/venue.jpg';
const STOCK = ['a', 'b', 'c'].map((n) => `https://upload.wikimedia.org/thumb/stock-${n}.jpg`);
const LIST = {
  places: { 'san_francisco|slims': [VENUE, 'Photo: A <b> & Co, CC BY-SA 2.0'] },
  stock: { gig: STOCK.map((url) => [url, 'Stock photo: B, CC0']) },
};
const JPEG = { body: new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4]) };
const SHOT = new Uint8Array([0xff, 0xd8, 0xff, 0xdb, 9, 9]);

// ---- The list and its lookups ----

test('a place is found by its name in any spelling, whole first, then up to the first comma, dash or bracket', () => {
  assert.equal(placeKey('london', '  Café D’Été & Bar '), 'london|cafe dete bar');
  assert.equal(placeKey('san_francisco', "Slim's"), placeKey('san_francisco', 'SLIMS'));
  const { fallbackPhoto } = photoBook({ places: { 'london|hall upstairs': ['u1', 'c'], 'london|hall': ['u2', 'c'] }, stock: {} });
  const at = (place, city = 'london') => fallbackPhoto({ city, place, scene: 'gig', seed: 'x' });
  assert.equal(at('Hall (Upstairs)'), 'u1');
  for (const name of ['Hall', 'Hall, 1 High St', 'Hall - Room 2', 'Hall – Room 2', 'Hall (Bar)']) assert.equal(at(name), 'u2', name);
  assert.equal(at('Hall', 'watford'), null, 'a venue of another city');
  for (const name of [null, '', '(', 'Hallway']) assert.equal(at(name), null, String(name));
});

test('the venue comes before stock, and stock is spread over events but the same each time for one', () => {
  const { fallbackPhoto } = photoBook(LIST);
  const pick = (seed, place = 'Elsewhere') => fallbackPhoto({ city: 'san_francisco', place, scene: 'gig', seed });
  assert.equal(pick('sfc1', "Slim's"), VENUE);
  const seeds = Array.from({ length: 30 }, (_, i) => `sfc${i}`);
  assert.deepEqual(seeds.map((s) => pick(s)), seeds.map((s) => pick(s)));
  assert.deepEqual([...new Set(seeds.map((s) => pick(s)))].sort(), STOCK);
  assert.equal(fallbackPhoto({ city: 'san_francisco', place: 'Elsewhere', scene: 'film', seed: 'x' }), null);
});

test('a city\'s own stock list comes first, and another city takes the general one', () => {
  const { fallbackPhoto, creditOf } = photoBook({ places: {}, stock: { tour: [['general', 'Stock photo: G, CC0']], 'san_francisco|tour': [['bridge', 'Stock photo: S, CC0']], 'watford|tour': [] } });
  const at = (city) => fallbackPhoto({ city, place: 'Old Town', scene: 'tour', seed: 'x' });
  assert.deepEqual(['san_francisco', 'london', 'watford'].map(at), ['bridge', 'general', 'general']);
  assert.equal(creditOf('bridge'), 'Stock photo: S, CC0');
});

test('a listed photo has its own credit, and any other names its site', () => {
  const { creditOf } = photoBook(LIST);
  assert.equal(creditOf(VENUE), 'Photo: A <b> & Co, CC BY-SA 2.0');
  assert.equal(creditOf(STOCK[1]), 'Stock photo: B, CC0');
  assert.equal(creditOf('https://www.example.org/p.jpg'), 'Photo: example.org');
  assert.equal(creditOf('https://img.evbuc.com/p.jpg'), 'Photo: Eventbrite');
  assert.equal(creditOf('https://static1.squarespace.com/p.jpg', 'https://www.balboamovies.com/a'), 'Photo: balboamovies.com');
  assert.equal(creditOf('not an address'), '');
});

test('the shipped list holds readable addresses, credits, keys the lookup finds and known scenes', () => {
  for (const [key, [url, credit]] of Object.entries(DATA.places)) {
    const [city, name] = key.split('|');
    assert.ok(areaByKey(city), key);
    assert.equal(placeKey(city, name), key);
    assert.equal(refuseBeforeFetch(url), null, url);
    assert.match(credit, /^Photo: \S/, key);
  }
  for (const [scene, list] of Object.entries(DATA.stock)) {
    const [name, city = null] = scene.split('|').reverse();
    assert.ok(SCENE_KEYS.includes(name), scene);
    assert.ok(city === null || areaByKey(city), scene);
    for (const [url, credit] of list) {
      assert.equal(refuseBeforeFetch(url), null, url);
      assert.match(credit, /^Stock photo: \S/, url);
    }
  }
});

test('the card shows the credit, escaped, and none without one', () => {
  const html = (credit) => cardHtml({ title: 'T', line: '', place: '' }, { type: 'image/jpeg', base64: 'AA==', credit }, { w500: '', w800: '' });
  assert.ok(html('Photo: A <b> & Co').includes('<div class="credit">Photo: A &lt;b&gt; &amp; Co</div>'));
  assert.ok(!html('').includes('class="credit"'));
});

// ---- Going live ----

const recordOf = (photo, place = "Slim's") => ({
  source: 'dnalounge', sourceCity: 'san_francisco', key: 'k1', link: 'https://example.com/k1', title: 'Loud Band', description: 'A loud band.', photo,
  place: { name: place, address: '1 Old Rd, San Francisco', lat: 37.77, lon: -122.41 }, sessions: [{ start: START, day: null, end: null, status: 'live' }], price: null,
  minAge: null, genre: null, category: null, organiser: null, act: null, approval: false, kind: 'live_shows', sourceText: 'Loud Band. A loud band.',
  evidence: { checked: '2026-12-13', facts: {} }, fetchedOn: '2026-12-13',
});

// Stages a record and runs its model job.
async function modelRun(env, record) {
  env.d1.db.exec(`INSERT INTO settings (id, active_embedding_version) VALUES (1, 'qwen3-embedding-0.6b-d512/texts-v1') ON CONFLICT (id) DO UPDATE SET active_embedding_version = excluded.active_embedding_version`);
  env.d1.db.exec(`INSERT INTO collector_items (source_id, item_key, fingerprint, first_seen_at, last_seen_at) VALUES ('${record.source}', '${record.key}', 'f', '2026-12-13T00:00:00Z', '2026-12-13T00:00:00Z')`);
  const { id } = env.d1.db.prepare(`INSERT INTO collector_staging (source_id, item_key, record, state, created_at, updated_at)
    VALUES (?, ?, ?, 'ready', '2026-12-13T00:00:00Z', '2026-12-13T00:00:00Z') RETURNING id`).get(record.source, record.key, JSON.stringify(record));
  const deps = await timerDeps(env);
  const [job] = await addJobs(deps.db, { sourceId: record.source, nowMs: env.nowMs }, [{ step: 'model', target: String(id) }]);
  return modelJob(deps, { ...job, attempts: 0 });
}
const photosOf = (env) => env.d1.rows('SELECT a.photo AS own, c.photo AS card FROM activities a JOIN collector_cards c ON c.activity_id = a.id');

for (const [name, own, place, card] of [
  ['its own photo when it has one', OWN, "Slim's", (p) => p === OWN],
  ['the venue\'s photo when it has none', null, "Slim's", (p) => p === VENUE],
  ['a stock photo when the venue has none', null, 'Elsewhere', (p) => STOCK.includes(p)],
]) {
  test(`a new event's card takes ${name}, and the activity keeps only its own`, { skip }, async () => {
    const env = makeEnv({ now: NOW, photos: LIST });
    const r = await modelRun(env, recordOf(own, place));
    assert.equal(r.outcome, 'live', JSON.stringify(r));
    const [row] = photosOf(env);
    assert.equal(row.own, own);
    assert.ok(card(row.card), String(row.card));
  });
}

// ---- Drawing ----

// A live activity of the gig scene with a card row. own: the event's photo; card: the row's photo; key: a drawn card.
function stored(env, { id = 5, own = null, card = own, key = null, place = "Slim's", at = '2026-12-13T00:00:00Z' } = {}) {
  env.d1.db.prepare(`INSERT INTO activities (id, public_id, city, title, description, place_name, latitude, longitude, currency, status, photo)
    VALUES (?, ?, 'san_francisco', 'Loud Band', 'A loud band.', ?, 37.77, -122.41, 'USD', 'live', ?)`).run(id, `sfc${id}`, place, own);
  env.d1.db.prepare(`INSERT INTO sessions (activity_id, starts_at, status) VALUES (?, ?, 'live')`).run(id, START);
  env.d1.db.prepare(`INSERT INTO collector_cards (activity_id, scene, photo, kv_key, updated_at) VALUES (?, 'gig', ?, ?, ?)`).run(id, card, key, at);
}
const cardOf = (env, id = 5) => env.d1.rows('SELECT scene, photo, kv_key FROM collector_cards WHERE activity_id = ?', id)[0];
const jobsOf = (env) => env.d1.rows(`SELECT state, note FROM collector_jobs WHERE step = 'screenshot' ORDER BY id`);

function drawEnv(pages, options = {}) {
  const env = makeEnv({ now: NOW, photos: LIST, pages, ...options });
  env.html = [];
  env.launch = async () => ({
    async newPage() {
      return { async setViewport() {}, async setContent(html) { env.html.push(html); }, async evaluate() {}, async screenshot() { return SHOT; } };
    },
    async close() {},
  });
  // A job waits for a busy site inside the consumer, as in the Worker.
  env.clock = () => env.nowMs;
  env.sleep = async (ms) => { env.nowMs += ms; };
  return env;
}

// One night: the 00:30 timer, then every job it sent.
async function oneNight(env) {
  const deps = await timerDeps(env);
  const out = await night(deps);
  await deps.usage.flush(deps.db);
  await drain(env);
  return out;
}
const asked = (env) => env.fetchFn.requests.filter((u) => !u.endsWith('/robots.txt'));

test('an event\'s own photo is drawn with its site as the credit, and no other photo is read', { skip }, async () => {
  const env = drawEnv({ [OWN]: JPEG, [VENUE]: JPEG });
  stored(env, { own: OWN });
  await oneNight(env);
  assert.match(cardOf(env).kv_key, /^card\//);
  assert.deepEqual(asked(env), [OWN]);
  assert.ok(env.html[0].includes('>Photo: example.org</div>'));
});

test('a card row with no photo takes the venue\'s, with the author and licence on the card', { skip }, async () => {
  const env = drawEnv({ [VENUE]: JPEG });
  stored(env);
  await oneNight(env);
  assert.match(cardOf(env).kv_key, /^card\//);
  assert.ok(env.html[0].includes('>Photo: A &lt;b&gt; &amp; Co, CC BY-SA 2.0</div>'));
});

for (const [name, page] of [
  ['is refused', { status: 403, body: 'Forbidden' }],
  ['is missing', { status: 404, body: 'not found' }],
  ['is not an image', { body: '<html>a page</html>' }],
  ['is too large', { body: Object.assign(new Uint8Array(PHOTO_MAX_BYTES + 1), JPEG.body) }],
]) {
  test(`an own photo that ${name} gives way to the venue's in the same job, one site a run`, { skip }, async () => {
    const env = drawEnv({ [OWN]: page, [VENUE]: JPEG });
    stored(env, { own: OWN });
    const deps = await timerDeps(env);
    await night(deps);
    const [message] = env.queue.take();
    env.nowMs = message.dueMs;
    const first = await runJob({ ...env, db: new Db(env.d1) }, message.body.id);
    assert.equal(first.outcome, 'later');
    assert.deepEqual(asked(env), [OWN], 'the first run reads one photo');
    assert.equal(cardOf(env).photo, VENUE);
    assert.ok(env.queue.sent[0].delaySeconds >= 1, 'the second read goes through the queue');
    await drain(env);
    assert.deepEqual(asked(env), [OWN, VENUE]);
    assert.match(cardOf(env).kv_key, /^card\//);
    assert.deepEqual(jobsOf(env).map((j) => j.state), ['done']);
    assert.equal(env.d1.rows('SELECT photo FROM activities')[0].photo, OWN, 'the activity keeps its own address');
  });
}

test('a small thumbnail of an own photo is read as its original on the same site', { skip }, async () => {
  const env = drawEnv({ [OWN]: JPEG });
  stored(env, { own: 'https://img.example.org/own-80x80.jpg' });
  await oneNight(env);
  assert.deepEqual(asked(env), [OWN]);
  assert.match(cardOf(env).kv_key, /^card\//);
  assert.ok(env.html[0].includes('>Photo: example.org</div>'));
});

test('a large thumbnail is read as it is', { skip }, async () => {
  const large = 'https://img.example.org/own-1024x768.jpg';
  const env = drawEnv({ [large]: JPEG });
  stored(env, { own: large });
  await oneNight(env);
  assert.deepEqual(asked(env), [large]);
  assert.match(cardOf(env).kv_key, /^card\//);
});

for (const [name, page] of [
  ['cannot be read', { status: 404, body: 'not found' }],
  ['is too large', { body: Object.assign(new Uint8Array(PHOTO_MAX_BYTES + 1), JPEG.body) }],
]) {
  test(`a thumbnail whose original ${name} gives way to the venue's photo`, { skip }, async () => {
    const thumb = 'https://img.example.org/own-80x80.jpg';
    const env = drawEnv({ [OWN]: page, [thumb]: JPEG, [VENUE]: JPEG });
    stored(env, { own: thumb });
    await oneNight(env);
    assert.deepEqual(asked(env), [OWN, VENUE]);
    assert.equal(cardOf(env).photo, VENUE);
    assert.match(cardOf(env).kv_key, /^card\//);
    assert.equal(env.d1.rows('SELECT photo FROM activities')[0].photo, thumb, 'the activity keeps its own address');
  });
}

test('the fallback goes back to the queue also when the run was itself sent after a wait', { skip }, async () => {
  const env = drawEnv({ [VENUE]: JPEG });
  stored(env, { own: OWN });
  await night(await timerDeps(env));
  const [message] = env.queue.take();
  env.nowMs = message.dueMs;
  assert.equal((await runJob({ ...env, db: new Db(env.d1) }, message.body.id, { again: true })).outcome, 'later');
  await drain(env);
  assert.match(cardOf(env).kv_key, /^card\//);
});

test('a fallback that fails ends the job, and the drawn scene stays', { skip }, async () => {
  const env = drawEnv({});
  stored(env, { own: OWN });
  await oneNight(env);
  assert.deepEqual(asked(env), [OWN, VENUE]);
  assert.deepEqual(cardOf(env), { scene: 'gig', photo: VENUE, kv_key: null });
  assert.deepEqual(jobsOf(env), [{ state: 'skipped', note: 'photo not read: HTTP 404' }]);
  env.nowMs += DAY;
  assert.equal((await oneNight(env)).cards, 0, 'it is not tried every night');
});

test('an own photo whose host never answers gives way after a few runs', { skip }, async () => {
  const env = drawEnv({ 'https://img.example.org/robots.txt': { status: 500, body: '' }, [VENUE]: JPEG });
  stored(env, { own: OWN });
  await oneNight(env);
  assert.deepEqual([cardOf(env).kv_key, cardOf(env).photo], [null, OWN]);
  for (let n = 1; n < OWN_PHOTO_RUNS && !cardOf(env).kv_key; n += 1) {
    env.nowMs = Date.parse(NOW) + n * DAY;
    await oneNight(env);
  }
  assert.match(cardOf(env).kv_key, /^card\//);
  assert.deepEqual(asked(env), [VENUE]);
});

test('a new own photo written while the job reads the old one is not replaced by the fallback', { skip }, async () => {
  const env = drawEnv({});
  stored(env, { own: OWN });
  const serve = env.fetchFn;
  env.fetchFn = async (url) => {
    if (url === OWN) env.d1.db.exec(`UPDATE activities SET photo = 'https://img.example.org/new.jpg'; UPDATE collector_cards SET photo = 'https://img.example.org/new.jpg'`);
    return serve(url);
  };
  await night(await timerDeps(env));
  const [message] = env.queue.take();
  env.nowMs = message.dueMs;
  await runJob({ ...env, db: new Db(env.d1) }, message.body.id);
  assert.equal(cardOf(env).photo, 'https://img.example.org/new.jpg');
});

// ---- Own photos that come later, and cards drawn again ----

test('a merged record that brings the first own photo replaces the stock one, and a later one changes nothing', { skip }, async () => {
  const env = drawEnv({ [OWN]: JPEG });
  stored(env, { card: STOCK[0], key: 'card/sfc5-00000001' });
  await env.cards.put('card/sfc5-00000001', 'x');
  assert.equal((await modelRun(env, recordOf(OWN))).outcome, 'merged');
  assert.deepEqual([cardOf(env).photo, cardOf(env).kv_key], [OWN, null]);
  assert.equal(env.cards.map.size, 0, 'the old card is deleted');
  await oneNight(env);
  const drawn = cardOf(env).kv_key;
  assert.match(drawn, /^card\//);
  const other = { ...recordOf('https://img.example.org/other.jpg'), key: 'k2' };
  assert.equal((await modelRun(env, other)).outcome, 'merged');
  assert.deepEqual([cardOf(env).photo, cardOf(env).kv_key], [OWN, drawn]);
});

test('a card cleared after its job ended is drawn again, once, with the new title and the new venue\'s photo', { skip }, async () => {
  const env = drawEnv({ [VENUE]: JPEG, ...Object.fromEntries(STOCK.map((u) => [u, JPEG])) });
  stored(env, { place: 'Elsewhere', card: STOCK[0] });
  await oneNight(env);
  const first = cardOf(env).kv_key;
  assert.match(first, /^card\//);
  // The owner's page gives a new title and place.
  env.nowMs = Date.parse(NOW) + DAY;
  env.d1.db.exec(`INSERT INTO collector_items (source_id, item_key, fingerprint, first_seen_at, last_seen_at, activity_id, owner)
    VALUES ('dnalounge', 'k1', 'f', '2026-12-13T00:00:00Z', '2026-12-13T00:00:00Z', 5, 1)`);
  env.d1.db.prepare(`INSERT INTO collector_staging (source_id, item_key, record, state, created_at, updated_at, activity_id)
    VALUES ('dnalounge', 'k1', ?, 'ready', '2026-12-14T10:00:00Z', '2026-12-14T10:00:00Z', 5)`).run(JSON.stringify({ ...recordOf(null), title: 'Louder Band' }));
  const deps = await timerDeps(env);
  assert.equal(await applyUpdates(deps), 1);
  assert.equal(cardOf(env).kv_key, null);
  assert.equal((await oneNight(env)).cards, 1);
  assert.match(cardOf(env).kv_key, /^card\//);
  assert.ok(env.html[1].includes('<h1>Louder Band</h1>') && env.html[1].includes('CC BY-SA 2.0'));
  env.nowMs = Date.parse(NOW) + 2 * DAY;
  assert.equal((await oneNight(env)).cards, 0);
});

test('the night reads the ended card jobs once, through an index, however many cards wait', { skip }, async () => {
  const env = drawEnv({});
  stored(env);
  let plan = null;
  const prepare = env.d1.prepare.bind(env.d1);
  env.d1.prepare = (sql) => {
    if (sql.includes('WITH ended')) plan = env.d1.db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(10).map((r) => r.detail).join('\n');
    return prepare(sql);
  };
  await night(await timerDeps(env));
  assert.match(plan, /MATERIALIZE ended/);
  assert.match(plan, /SEARCH collector_jobs USING INDEX collector_jobs_state \(state=\? AND step=\?\)/);
  assert.doesNotMatch(plan, /SCAN collector_jobs|CORRELATED/);
});
