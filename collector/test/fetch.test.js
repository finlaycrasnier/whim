// The fetch routine's rules, against a stand-in fetch: robots.txt, the site pause, waits, blocks, forbidden paths.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { memoryStore, readPage } from '../src/fetch-routine.js';
import { parseRobots } from '../src/robots.js';
import { USER_AGENT } from '../src/fetch-rules.js';
import { siteStore } from '../src/site-store.js';
import { Db } from '../src/db.js';
import { sqliteAvailable } from '../../worker/test/support/fake-d1.js';
import { FakeD1, fakeFetch } from './support.js';

const NOW = Date.parse('2026-12-13T18:00:00Z');

test('robots.txt: the longest rule wins, Allow wins a tie, and the agent group applies', () => {
  const r = parseRobots('User-agent: *\nDisallow: /private\nAllow: /private/open\nUser-agent: activity-collector\nDisallow: /x\n', 'activity-collector');
  assert.equal(r.allowed('/x/page'), false);
  assert.equal(r.allowed('/private/a'), true, 'the named group replaces the * group');
  const s = parseRobots('User-agent: *\nDisallow: /a\nAllow: /a\nCrawl-delay: 5\n');
  assert.equal(s.allowed('/a'), true);
  assert.equal(s.crawlDelay, 5);
});

test('a page robots.txt forbids is not read, and robots.txt is read once', async () => {
  const fetchFn = fakeFetch({ 'https://ex.org/robots.txt': { body: 'User-agent: *\nDisallow: /secret\n' } });
  const store = memoryStore();
  assert.equal((await readPage('https://ex.org/secret/1', { store, fetchFn, nowMs: NOW })).kind, 'robots');
  assert.equal((await readPage('https://ex.org/secret/2', { store, fetchFn, nowMs: NOW + 5000 })).kind, 'robots');
  assert.deepEqual(fetchFn.requests, ['https://ex.org/robots.txt']);
});

test('one request at a time per site, with the pause between', async () => {
  const fetchFn = fakeFetch({ 'https://ex.org/a': { body: 'a' }, 'https://ex.org/b': { body: 'b' } });
  const store = memoryStore();
  const first = await readPage('https://ex.org/a', { store, fetchFn, nowMs: NOW });
  assert.equal(first.kind, 'later', 'the robots.txt request took the slot');
  assert.equal((await readPage('https://ex.org/a', { store, fetchFn, nowMs: NOW + 1300 })).kind, 'ok');
  const busy = await readPage('https://ex.org/b', { store, fetchFn, nowMs: NOW + 1400 });
  assert.equal(busy.kind, 'later');
  assert.ok(busy.waitMs > 0 && busy.waitMs <= 1200);
});

test('429 waits at least a minute; 403 and a bot check block the site for every job', async () => {
  const store = memoryStore();
  const slow = fakeFetch({ 'https://slow.org/p': { status: 429, headers: { 'retry-after': '5' } } });
  await readPage('https://slow.org/p', { store, fetchFn: slow, nowMs: NOW });
  const r = await readPage('https://slow.org/p', { store, fetchFn: slow, nowMs: NOW + 2000 });
  assert.equal(r.kind, 'later');
  assert.ok(r.waitMs >= 60000);
  const refuse = fakeFetch({ 'https://no.org/p': { status: 403, body: 'Forbidden' } });
  await readPage('https://no.org/p', { store, fetchFn: refuse, nowMs: NOW });
  assert.equal((await readPage('https://no.org/p', { store, fetchFn: refuse, nowMs: NOW + 2000 })).kind, 'blocked');
  assert.equal((await readPage('https://no.org/other', { store, fetchFn: refuse, nowMs: NOW + 9000 })).kind, 'blocked');
});

test('a robots.txt that answers 401 or 403 means no rules, so the page is still read', async () => {
  for (const status of [401, 403]) {
    const fetchFn = fakeFetch({
      'https://store.org/robots.txt': { status, body: '<Error><Code>AccessDenied</Code></Error>' },
      'https://store.org/schedule': { body: 'the schedule' },
    });
    const store = memoryStore();
    assert.equal((await readPage('https://store.org/schedule', { store, fetchFn, nowMs: NOW })).kind, 'later');
    const got = await readPage('https://store.org/schedule', { store, fetchFn, nowMs: NOW + 2000 });
    assert.equal(got.kind, 'ok', `robots.txt ${status}`);
    assert.deepEqual(fetchFn.requests, ['https://store.org/robots.txt', 'https://store.org/schedule']);
  }
});

test('a robots.txt that carries a bot check blocks the site', async () => {
  const fetchFn = fakeFetch({ 'https://wall.org/robots.txt': { status: 403, body: '<title>Just a moment...</title>' } });
  const store = memoryStore();
  await readPage('https://wall.org/p', { store, fetchFn, nowMs: NOW });
  assert.equal((await readPage('https://wall.org/p', { store, fetchFn, nowMs: NOW + 2000 })).kind, 'blocked');
});

test('never: ticket purchase paths, SeatGeek and the seed blocked list; a usage-policy service skips robots.txt', async () => {
  const fetchFn = fakeFetch({});
  const store = memoryStore();
  assert.equal((await readPage('https://ticketing.veezi.com/purchase/123', { store, fetchFn, nowMs: NOW })).kind, 'robots');
  assert.equal((await readPage('https://x.veezi.com/ticketing/selecttickets/1', { store, fetchFn, nowMs: NOW })).kind, 'robots');
  assert.equal((await readPage('https://seatgeek.com/venues', { store, fetchFn, nowMs: NOW })).kind, 'blocked');
  assert.equal(fetchFn.requests.length, 0);
  const osm = fakeFetch({ 'https://nominatim.openstreetmap.org/robots.txt': { body: 'User-agent: *\nDisallow: /\n' } });
  const got = await readPage('https://nominatim.openstreetmap.org/search?q=x', { store, fetchFn: osm, nowMs: NOW, policy: 'nominatim' });
  assert.equal(got.kind, 'ok');
  assert.ok(!osm.requests.some((u) => u.endsWith('robots.txt')));
});

test('every request names the collector', async () => {
  const seen = [];
  const fetchFn = async (url, init) => {
    seen.push(init.headers['User-Agent']);
    return new Response('User-agent: *\nAllow: /\n');
  };
  await readPage('https://ua.org/x', { store: memoryStore(), fetchFn, nowMs: NOW });
  assert.deepEqual([...new Set(seen)], [USER_AGENT]);
  assert.match(USER_AGENT, /activity-collector/);
});

// ---- Refusals ----

const NO_RULES = { status: 404, body: '' };
const refused = { status: 403, body: 'Forbidden' };
// Reads a page as a later job would: again after each wait, on a clock that moves on.
function reader(pages, { store = memoryStore() } = {}) {
  const fetchFn = fakeFetch(pages);
  let nowMs = NOW;
  const read = async (url, options = {}) => {
    for (let i = 0; i < 6; i += 1) {
      const got = await readPage(url, { store, fetchFn, nowMs, ...options });
      nowMs += Math.max(5000, got.kind === 'later' ? got.waitMs : 0);
      if (got.kind !== 'later') return got;
    }
    throw new Error(`${url} never read`);
  };
  return { read, store, fetchFn, asked: (url) => fetchFn.requests.filter((u) => u === url).length };
}

const stores = [['memory', () => memoryStore()], ...(sqliteAvailable ? [['D1', () => siteStore(new Db(new FakeD1()))]] : [])];
for (const [name, make] of stores) {
  test(`${name}: an item page's refusal blocks its site only at the third in a row`, async () => {
    const pages = { 'https://ex.org/ok': { body: 'a page' } };
    for (let i = 1; i <= 6; i += 1) pages[`https://ex.org/no${i}`] = refused;
    const r = reader(pages, { store: make() });
    for (const i of [1, 2]) assert.equal((await r.read(`https://ex.org/no${i}`, { step: 'item' })).kind, 'blocked');
    assert.equal((await r.read('https://ex.org/ok', { step: 'item' })).kind, 'ok', 'a good page starts the count again');
    for (const i of [3, 4]) await r.read(`https://ex.org/no${i}`, { step: 'item' });
    assert.equal((await r.read('https://ex.org/ok', { step: 'item' })).kind, 'ok');
    for (const i of [3, 4, 5]) await r.read(`https://ex.org/no${i}`, { step: 'item' });
    assert.equal((await r.read('https://ex.org/ok', { step: 'item' })).kind, 'blocked');
    assert.equal(r.asked('https://ex.org/ok'), 2, 'a blocked site is not asked again');
  });

  test(`${name}: a list page's refusal blocks its site at once, and a photo's never does`, async () => {
    const list = reader({ 'https://ex.org/list': refused, 'https://ex.org/ok': { body: 'a page' } }, { store: make() });
    await list.read('https://ex.org/list', { step: 'list' });
    assert.equal((await list.read('https://ex.org/ok')).kind, 'blocked');
    const photo = reader({ 'https://a.store.org/p.jpg': refused, 'https://b.store.org/ok': { body: 'a page' }, 'https://c.store.org/robots.txt': { status: 403, body: 'Just a moment...' } }, { store: make() });
    for (let i = 0; i < 4; i += 1) assert.equal((await photo.read('https://a.store.org/p.jpg', { binary: true })).kind, 'fail');
    assert.equal((await photo.read('https://c.store.org/p.jpg', { binary: true })).kind, 'fail', 'nor a bot check on its robots.txt');
    assert.equal((await photo.read('https://b.store.org/ok')).kind, 'ok');
  });
}

// ---- Redirects ----

const to = (location, status = 302) => ({ status, headers: { location } });

test('a redirect inside a site is followed after a robots.txt check of its path', async () => {
  const r = reader({
    'https://ex.org/robots.txt': { body: 'User-agent: *\nDisallow: /private\n' },
    'https://ex.org/old': to('/new', 301), 'https://ex.org/new': { body: 'the page' },
    'https://ex.org/a': to('/private/a'), 'https://ex.org/private/a': { body: 'secret' },
    'https://ex.org/w': to('https://www.ex.org/w'), 'https://www.ex.org/robots.txt': { body: 'User-agent: *\nDisallow: /w\n' }, 'https://www.ex.org/w': { body: 'w' },
  });
  const got = await r.read('https://ex.org/old');
  assert.deepEqual([got.kind, got.body, got.finalUrl], ['ok', 'the page', 'https://ex.org/new']);
  assert.equal((await r.read('https://ex.org/a')).kind, 'robots');
  assert.equal(r.asked('https://ex.org/private/a'), 0);
  // Another host of the site has its own robots.txt.
  assert.equal((await r.read('https://ex.org/w')).kind, 'robots');
  assert.equal(r.asked('https://www.ex.org/w'), 0);
});

test('a redirect to another site is asked for only under that site\'s robots.txt, pause and block', async () => {
  const r = reader({
    'https://ex.org/robots.txt': NO_RULES, 'https://ex.org/a': to('https://other.org/a'), 'https://ex.org/b': to('https://other.org/b'),
    'https://other.org/robots.txt': { body: 'User-agent: *\nDisallow: /b\n' }, 'https://other.org/a': { body: 'theirs' }, 'https://other.org/b': { body: 'no' },
    'https://ex.org/never': to('https://seatgeek.com/x'), 'https://ex.org/buy': to('https://other.org/purchase/1'),
  });
  // The other site is busy: the redirect waits for it and asks for nothing there.
  await r.store.claimSite('other.org', NOW, 60000);
  await readPage('https://ex.org/a', { store: r.store, fetchFn: r.fetchFn, nowMs: NOW });
  const busy = await readPage('https://ex.org/a', { store: r.store, fetchFn: r.fetchFn, nowMs: NOW + 5000 });
  assert.equal(busy.kind, 'later');
  assert.ok(busy.waitMs > 50000 && busy.waitMs <= 55000, String(busy.waitMs));
  assert.ok(!r.fetchFn.requests.some((u) => u.startsWith('https://other.org')));
  await r.store.releaseSite('other.org', 0);
  assert.equal((await r.read('https://ex.org/a')).body, 'theirs');
  assert.equal((await r.read('https://ex.org/b')).kind, 'robots');
  assert.equal(r.asked('https://other.org/b'), 0);
  assert.equal((await r.read('https://ex.org/never')).kind, 'blocked');
  assert.equal((await r.read('https://ex.org/buy')).kind, 'robots');
  assert.ok(!r.fetchFn.requests.some((u) => /seatgeek|purchase/.test(u)));
  // A site that is blocked already is not asked, and the first site stays free.
  await r.store.blockSite('other.org', 'HTTP 403', NOW);
  const before = r.asked('https://other.org/a');
  assert.equal((await r.read('https://ex.org/a')).kind, 'blocked');
  assert.equal(r.asked('https://other.org/a'), before);
});

test('a refusal behind a redirect never blocks the site that redirected', async () => {
  const r = reader({ 'https://ex.org/a': to('https://other.org/a'), 'https://other.org/a': refused, 'https://ex.org/ok': { body: 'fine' }, 'https://other.org/ok': { body: 'x' } });
  assert.equal((await r.read('https://ex.org/a')).kind, 'blocked');
  assert.equal((await r.read('https://ex.org/ok')).kind, 'ok');
  assert.equal((await r.read('https://other.org/ok')).kind, 'blocked', 'the refusal counts against the site that gave it');
});

test('at most five redirects are followed, and one with no address fails', async () => {
  const chain = (n) => Object.fromEntries(Array.from({ length: n }, (_, i) => [`https://ex.org/${i}`, to(`/${i + 1}`)]));
  const five = reader({ ...chain(5), 'https://ex.org/5': { body: 'end' } });
  assert.equal((await five.read('https://ex.org/0')).body, 'end');
  const six = reader({ ...chain(6), 'https://ex.org/6': { body: 'end' } });
  assert.equal((await six.read('https://ex.org/0')).kind, 'fail');
  assert.equal(six.asked('https://ex.org/6'), 0);
  assert.equal((await reader({ 'https://ex.org/x': { status: 302 } }).read('https://ex.org/x')).kind, 'fail');
});

test('a robots.txt behind a redirect still gives its rules', async () => {
  const r = reader({ 'https://ex.org/robots.txt': to('https://www.ex.org/robots.txt', 301), 'https://www.ex.org/robots.txt': { body: 'User-agent: *\nDisallow: /x\n' }, 'https://ex.org/y': { body: 'y' } });
  assert.equal((await r.read('https://ex.org/x')).kind, 'robots');
  assert.equal((await r.read('https://ex.org/y')).kind, 'ok');
});
