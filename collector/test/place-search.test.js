// The place search of a model job (facts.js locate): only an empty answer to every query means the place is not on the
// map. A fault tries again and a blocked search waits, so neither holds a record for good. The hits and places here are
// made up, apart from the venue names and addresses that the first query missed in live use.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sqliteAvailable } from '../../worker/test/support/fake-d1.js';
import { locate } from '../src/facts.js';
import { addJobs, MAX_DELAY_S } from '../src/jobs.js';
import { runJob } from '../src/consumer.js';
import { Db, QUERY_LIMIT } from '../src/db.js';
import { makeEnv, timerDeps } from './support.js';

const skip = !sqliteAvailable;
const RECORD = {
  source: 'presidio', sourceCity: 'san_francisco', key: 'k', link: 'https://example.com/1', title: 'Example Garden Walk', description: 'A walk.', photo: null,
  place: { name: 'Example Meadow', address: '1 Example St, San Francisco', lat: null, lon: null },
  sessions: [{ start: '2026-12-20T02:00:00Z', day: null, end: null, status: 'live' }], price: null, minAge: null, genre: null,
  category: null, organiser: null, act: null, approval: false, kind: 'outdoors', sourceText: 'Example Garden Walk. A walk.', evidence: {}, fetchedOn: '2026-12-13',
};

async function search(answer) {
  const env = makeEnv();
  env.fetchFn = async () => {
    if (answer instanceof Error) throw answer;
    return new Response(answer.body ?? '', { status: answer.status ?? 200, headers: answer.headers ?? {} });
  };
  return { env, deps: await timerDeps(env) };
}

test('only an empty answer means there is no such place, and it is kept', { skip }, async () => {
  const { env, deps } = await search({ body: '[]' });
  const record = at('Example Meadow', null);
  assert.deepEqual(await locate(deps, record), { missing: true });
  assert.equal(env.d1.count('collector_places'), 1);
  assert.deepEqual(await locate(deps, record), { missing: true });
});

test('a search that fails throws and keeps nothing, so the next try asks again', { skip }, async () => {
  for (const answer of [new Error('socket closed'), { status: 500 }, { body: 'busy' }, { body: '{"error":"x"}' }]) {
    const { env, deps } = await search(answer);
    await assert.rejects(locate(deps, RECORD), /place search/);
    assert.equal(env.d1.count('collector_places'), 0);
  }
});

test('a model job whose search fails or is blocked waits for the next timer at no queue cost and no try', { skip }, async () => {
  for (const [answer, outcome, state, sent] of [[{ status: 500 }, 'waiting', 'waiting', 0], [{ status: 403 }, 'waiting', 'waiting', 0]]) {
    const { env } = await search(answer);
    env.d1.db.prepare(`INSERT INTO collector_staging (source_id, item_key, record, state, created_at, updated_at) VALUES ('presidio', 'k', ?, 'ready', '2026-12-13T00:00:00Z', '2026-12-13T00:00:00Z')`).run(JSON.stringify(RECORD));
    const db = new Db(env.d1);
    const [job] = await addJobs(db, { sourceId: 'presidio', nowMs: env.nowMs }, [{ step: 'model', target: '1' }]);
    env.d1.db.exec(`UPDATE collector_jobs SET state = 'sent'`);
    assert.equal((await runJob({ ...env, db }, job.id)).outcome, outcome);
    assert.deepEqual(env.d1.rows('SELECT state, attempts FROM collector_jobs')[0], { state, attempts: 0 });
    assert.equal(env.queue.sent.length, sent);
    assert.equal(env.d1.rows('SELECT state FROM collector_staging')[0].state, 'ready', 'the record is not held');
  }
});

// ---- The second query ----

const at = (name, address, sourceCity = 'san_francisco') => ({ ...RECORD, sourceCity, place: { name, address, lat: null, lon: null } });

const POINTS = { san_francisco: { lat: '37.7867', lon: '-122.4467' }, london: { lat: '51.5582', lon: '-0.2820' } };
const hitAt = (city, more = {}) => ({ ...POINTS[city], osm_type: 'way', osm_id: 7, category: 'building', type: 'yes', addresstype: 'building', place_rank: 30, ...more });

// A place search that knows only the queries in `known` (query to hit, or to a status). asked lists every query.
async function places(known = {}) {
  const env = makeEnv();
  const asked = [];
  env.fetchFn = async (url) => {
    const q = new URL(url).searchParams.get('q');
    asked.push(q);
    const answer = known[q];
    if (typeof answer === 'number') return new Response('', { status: answer });
    return new Response(JSON.stringify(answer ? [answer] : []), { status: 200 });
  };
  const deps = await timerDeps(env);
  // Runs locate again, as a job that comes back later: past the search's pause, with a new invocation's Db.
  const again = async (record) => {
    deps.nowMs += 10000;
    deps.db = new Db(env.d1);
    return locate(deps, record);
  };
  return { env, deps, asked, again };
}

// The first call misses and must wait for the site's pause; the second runs the second query alone.
async function searchTwice(known, record) {
  const found = await places(known);
  const first = await locate(found.deps, record);
  assert.ok(first.later > 0, `the second query waits for the site: ${JSON.stringify(first)}`);
  assert.equal(first.site, 'openstreetmap.org');
  return { ...found, where: await found.again(record) };
}

test('an address with a house number is searched alone when the name and address find nothing', { skip }, async () => {
  const address = '3200 California Street, San Francisco, CA, 94118';
  const { env, asked, where, again } = await searchTwice({ [address]: hitAt('san_francisco') }, at('JCCSF', address));
  assert.deepEqual(asked, [`JCCSF, ${address}`, address], 'the first query is not asked twice');
  assert.equal(where.place.lat, 37.7867);
  assert.equal(where.place.venueId, 'osm:way/7');
  assert.equal(where.place.name, 'JCCSF');
  assert.equal((await again(at('JCCSF', address))).place.lat, 37.7867);
  assert.equal(asked.length, 2, 'both answers are cached');
  assert.equal(env.d1.count('collector_places'), 2);
});

test('an address on a numbered street is searched alone', { skip }, async () => {
  for (const address of ['3225 22nd Street, San Francisco', '1234 9th Avenue, San Francisco']) {
    const { asked, where } = await searchTwice({ [address]: hitAt('san_francisco') }, at('Example Room', address));
    assert.deepEqual(asked, [`Example Room, ${address}`, address]);
    assert.equal(where.place.lat, 37.7867);
  }
});

test('with no house number, the name alone is searched', { skip }, async () => {
  const record = at('The OVO Arena, Wembley', 'Arena Square, Engineers Way, Wembley Park, Wembley', 'london');
  const { asked, where } = await searchTwice({ 'OVO Arena, Wembley': hitAt('london', { name: 'OVO Arena Wembley', category: 'leisure', type: 'stadium', addresstype: 'leisure' }) }, record);
  assert.deepEqual(asked, ['The OVO Arena, Wembley, Arena Square, Engineers Way, Wembley Park, Wembley', 'OVO Arena, Wembley']);
  assert.equal(where.place.lat, 51.5582);
});

test('a name with no address is searched again without its leading "The"', { skip }, async () => {
  for (const address of [null, 'San Francisco']) {
    const { asked, where } = await searchTwice(
      { 'Great American Music Hall, San Francisco, CA': hitAt('san_francisco', { name: 'Great American Music Hall' }) },
      at('The Great American Music Hall', address),
    );
    assert.deepEqual(asked, ['The Great American Music Hall, San Francisco, CA', 'Great American Music Hall, San Francisco, CA']);
    assert.equal(where.place.lat, 37.7867);
  }
});

test('a name query takes only a hit whose own name is the place\'s, and caches any other as a miss', { skip }, async () => {
  const cases = [
    // [place name, hit's name field, hit's display_name, located]
    ['The Independent', '10th Street Car Wash', '10th Street Car Wash, 10th Street, San Francisco', false],
    ['The Independent', '', '10th Street Car Wash, 10th Street, San Francisco', false],
    ['The Independent', '', 'The Independent, 628 Divisadero Street, San Francisco', true],
    ['The Independent, San Francisco', 'The Independent', '', true],
    ['The Café Rouge!', 'Cafe Rouge', '', true],
    ['The Rouge Lounge and Bar', 'Rouge Lounge', '', true],
    ['The Rouge Lounge and Bar', 'Rouge', '', false],
  ];
  for (const [name, hitName, display, located] of cases) {
    const query = `${name.replace(/^the\s+/i, '')}${/san francisco/i.test(name) ? '' : ', San Francisco, CA'}`;
    const { env, where, again, asked } = await searchTwice(
      { [query]: hitAt('san_francisco', { name: hitName, display_name: display }) }, at(name, null),
    );
    const label = `${name} / ${hitName || display}`;
    assert.equal(asked[1], query, label);
    if (located) {
      assert.equal(where.place.lat, 37.7867, label);
    } else {
      assert.deepEqual(where, { missing: true }, label);
      assert.deepEqual(await again(at(name, null)), { missing: true }, label);
      assert.equal(asked.length, 2, `${label}: the refused hit is cached`);
      assert.equal(env.d1.count('collector_places'), 2, label);
    }
  }
});

test('a district or a road is no answer for a name query either', { skip }, async () => {
  const vague = [
    { name: 'Independent', category: 'place', type: 'suburb', addresstype: 'suburb', place_rank: 20 },
    { name: 'Independent', category: 'highway', type: 'residential', addresstype: 'road', place_rank: 26 },
    { name: 'Independent', category: 'boundary', type: 'administrative', addresstype: 'city', place_rank: 16 },
  ];
  for (const more of vague) {
    const { where } = await searchTwice({ 'Independent, San Francisco, CA': hitAt('san_francisco', more) }, at('The Independent', null));
    assert.deepEqual(where, { missing: true }, JSON.stringify(more));
  }
});

test('an address query takes a hit whatever its name', { skip }, async () => {
  const address = '628 Divisadero Street, San Francisco';
  const { where } = await searchTwice({ [address]: hitAt('san_francisco', { name: 'Another Name' }) }, at('The Independent', address));
  assert.equal(where.place.lat, 37.7867);
});

test('a placeholder name, or a second query that says the same, is not searched again', { skip }, async () => {
  const names = ['TBA', 'Venue TBC', 'To Be Announced', 'Multiple venues', 'All over San Francisco', 'Various', 'Various locations'];
  const records = [
    ...names.map((name) => at(name, '1 Example St, San Francisco')),
    at('Example Meadow', null),
    at('Example Meadow', 'San Francisco'),
    at(null, '1 Example St, San Francisco'),
  ];
  for (const record of records) {
    const { env, deps, asked } = await places();
    assert.deepEqual(await locate(deps, record), { missing: true }, record.place.name);
    assert.equal(asked.length, 1, record.place.name);
    assert.equal(env.d1.count('collector_places'), 1);
  }
});

test('a second query that must wait keeps no miss for the record, and obeys the wait', { skip }, async () => {
  const address = '3200 California Street, San Francisco';
  const { env, deps, asked, again } = await places({ [address]: hitAt('san_francisco') });
  const record = at('JCCSF', address);
  const waiting = await locate(deps, record);
  assert.ok(waiting.later >= 1000 && waiting.later < 5000, `the site's pause: ${waiting.later}`);
  assert.equal(asked.length, 1, 'no request inside the pause');
  assert.deepEqual(env.d1.rows('SELECT query FROM collector_places'), [{ query: `JCCSF, ${address}` }]);
  // The site now rests, for another job's 429.
  env.d1.db.prepare('UPDATE collector_sites SET rest_until = ? WHERE site = ?').run(deps.nowMs + 600000, 'openstreetmap.org');
  assert.ok((await again(record)).later > 500000);
  assert.equal(asked.length, 1);
  deps.nowMs += 600000;
  assert.equal((await again(record)).place.lat, 37.7867);
  assert.deepEqual(asked, [`JCCSF, ${address}`, address]);
});

test('a second query that fails keeps no miss for the record, and the next try starts at it', { skip }, async () => {
  const address = '3200 California Street, San Francisco';
  const known = { [address]: 500 };
  const { env, deps, asked, again } = await places(known);
  const record = at('JCCSF', address);
  await locate(deps, record);
  await assert.rejects(again(record), /place search failed/);
  assert.equal(env.d1.count('collector_places'), 1);
  known[address] = hitAt('san_francisco');
  assert.equal((await again(record)).place.lat, 37.7867);
  assert.deepEqual(asked, [`JCCSF, ${address}`, address, address]);
});

test('a blocked search on the second query parks the job and keeps no miss for the record', { skip }, async () => {
  const address = '3200 California Street, San Francisco';
  const { env, deps, again } = await places({ [address]: 403 });
  const record = at('JCCSF', address);
  await locate(deps, record);
  assert.ok((await again(record)).later > MAX_DELAY_S * 1000);
  assert.equal(env.d1.count('collector_places'), 1);
});

test('a district or a road is no answer for a street address, and the record is held', { skip }, async () => {
  const address = '3200 California Street, San Francisco';
  const vague = [
    { category: 'boundary', type: 'administrative', addresstype: 'city', place_rank: 16 },
    { category: 'place', type: 'town', addresstype: 'town', place_rank: 18 },
    { category: 'place', type: 'suburb', addresstype: 'suburb', place_rank: 20 },
    { category: 'place', type: 'postcode', addresstype: 'postcode', place_rank: 21 },
    { category: 'highway', type: 'residential', addresstype: 'road', place_rank: 26 },
    { category: 'highway', type: 'bus_stop', addresstype: 'highway', place_rank: 30 },
  ];
  for (const more of vague) {
    const { env, where, again, asked } = await searchTwice({ [address]: hitAt('san_francisco', more) }, at('JCCSF', address));
    assert.deepEqual(where, { missing: true }, JSON.stringify(more));
    assert.deepEqual(await again(at('JCCSF', address)), { missing: true });
    assert.equal(asked.length, 2);
    assert.equal(env.d1.count('collector_places'), 2);
  }
});

test('a house number hit passes, and the first query keeps any hit in the area', { skip }, async () => {
  const address = '3200 California Street, San Francisco';
  const house = hitAt('san_francisco', { category: 'place', type: 'house', addresstype: 'place' });
  assert.equal((await searchTwice({ [address]: house }, at('JCCSF', address))).where.place.lat, 37.7867);
  const road = hitAt('san_francisco', { category: 'highway', type: 'residential', addresstype: 'road', place_rank: 26 });
  const { deps } = await places({ [`JCCSF, ${address}`]: road });
  assert.equal((await locate(deps, at('JCCSF', address))).place.lat, 37.7867);
});

test('a second hit outside the area counts as none', { skip }, async () => {
  const address = '1 Example St, San Francisco';
  const { where } = await searchTwice({ [address]: hitAt('london') }, at('Example Meadow', address));
  assert.deepEqual(where, { missing: true });
});

test('a place whose first miss is already cached gets the second query', { skip }, async () => {
  const address = '3200 California Street, San Francisco';
  const { env, deps, asked } = await places({ [address]: hitAt('san_francisco') });
  env.d1.db.prepare(`INSERT INTO collector_places (query, latitude, longitude, label, searched_at) VALUES (?, NULL, NULL, NULL, '2026-12-15T00:00:00Z')`).run(`JCCSF, ${address}`);
  assert.equal((await locate(deps, at('JCCSF', address))).place.lat, 37.7867);
  assert.deepEqual(asked, [address]);
});

test('a model job waits for the second query, then puts the record live, inside the query limit', { skip }, async () => {
  const address = '3200 California Street, San Francisco';
  const env = makeEnv({ activities: true });
  const fake = env.fetchFn;
  env.fetchFn = async (url) => {
    const q = new URL(url).searchParams.get('q');
    return q === address ? new Response(JSON.stringify([hitAt('san_francisco')])) : q ? new Response('[]') : fake(url);
  };
  const record = at('JCCSF', address);
  env.d1.db.prepare(`INSERT INTO collector_staging (source_id, item_key, record, state, created_at, updated_at) VALUES ('presidio', 'k', ?, 'ready', '2026-12-13T00:00:00Z', '2026-12-13T00:00:00Z')`).run(JSON.stringify(record));
  env.d1.db.exec("UPDATE settings SET active_embedding_version = 'qwen3-embedding-0.6b-d512/texts-v1' WHERE id = 1");
  const db = new Db(env.d1);
  const [job] = await addJobs(db, { sourceId: 'presidio', nowMs: env.nowMs }, [{ step: 'model', target: '1' }]);
  env.d1.db.exec(`UPDATE collector_jobs SET state = 'sent'`);
  const firstDb = new Db(env.d1);
  assert.equal((await runJob({ ...env, db: firstDb }, job.id)).outcome, 'later');
  assert.equal(env.d1.rows('SELECT state FROM collector_staging')[0].state, 'ready', 'the record is not held');
  const [message] = env.queue.take();
  env.nowMs += message.delaySeconds * 1000;
  const secondDb = new Db(env.d1);
  assert.equal((await runJob({ ...env, db: secondDb }, job.id, { again: true })).outcome, 'live');
  assert.ok(firstDb.queries <= QUERY_LIMIT && secondDb.queries <= QUERY_LIMIT, `${firstDb.queries} and ${secondDb.queries} queries`);
});

// ---- The postcode query ----

const postcodeHit = (name) => ({ ...POINTS.london, category: 'place', type: 'postcode', addresstype: 'postcode', place_rank: 23, name });

test('a UK place that no other query finds takes the middle of its full postcode', { skip }, async () => {
  const address = '275 Pentonville Road, London, n19nl';
  const { env, asked, again } = await searchTwice({ 'N1 9NL': postcodeHit('N1 9NL') }, at('Scala', address, 'london'));
  const { place } = await again(at('Scala', address, 'london'));
  assert.deepEqual(asked, [`Scala, ${address}`, address, 'N1 9NL']);
  assert.deepEqual([place.lat, place.lon, place.venueId, place.name], [51.5582, -0.282, null, 'Scala']);
  // The answer is kept for this area alone, because another area's cover may leave the postcode out.
  assert.equal(env.d1.count('collector_places'), 3);
  assert.equal(env.d1.rows(`SELECT query FROM collector_places WHERE query LIKE 'postcode:%'`)[0].query, 'postcode: london: N1 9NL');
});

test('a hit that is not that same postcode is refused, and a US zip code is not searched', { skip }, async () => {
  for (const hit of [postcodeHit('N1 9NG'), hitAt('london', { name: 'N1 9NL' })]) {
    const { again } = await searchTwice({ 'N1 9NL': hit }, at('Scala', '275 Pentonville Road, London, N1 9NL', 'london'));
    assert.deepEqual(await again(at('Scala', '275 Pentonville Road, London, N1 9NL', 'london')), { missing: true });
  }
  const zip = at('JCCSF', '3200 California Street, San Francisco, CA, 94118');
  const { asked, where } = await searchTwice({}, zip);
  assert.deepEqual(where, { missing: true });
  assert.equal(asked.length, 2);
});
