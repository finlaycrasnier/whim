// The session card a pick sends (src/session-card.js and the card path in src/mcp.js): the keys, the base64, the
// row checks, and the answer with a card row, without one, and when the row or the file cannot be read.
import { test, describe, mock } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mcpDeps } from '../src/index.js';
import { handleMcp } from '../src/mcp.js';
import { CATALOGUE } from '../src/catalogue.js';
import { CARD_PNGS } from '../src/card-assets.js';
import { bytesToBase64, cardFromRow, cardKeys } from '../src/session-card.js';
import { BASE_PNGS, FAKE_DESIGNED_SF24, WITH_DESIGNED } from './support/card-pngs.js';
import { FakeD1, sqliteAvailable } from './support/fake-d1.js';
import { addActivity, addSession, withSfZone } from './support/activities.js';
import { withoutMs } from './support/log.js';

const ORIGIN = 'https://whim.finlaycrasnier.com';
const USER_ID = 'u_fedcba9876543210fedcba9876543210';
const NOON_DEC_1 = '2026-12-01T20:00:00Z'; // noon on Tuesday 1 December in San Francisco
const skip = !sqliteAvailable;

describe('card keys, base64 and rows', () => {
  test('a session takes its own key, and a visit in opening hours its local weekday, then any', () => {
    assert.deepEqual(cardKeys({ session: { startsAt: '2026-12-13T03:30:00Z', startOn: null }, slotStartsAt: '2026-12-13T03:30:00Z' }, 'America/Los_Angeles'), ['2026-12-13T03:30:00Z']);
    assert.deepEqual(cardKeys({ session: { startsAt: null, startOn: '2026-12-12' }, slotStartsAt: '2026-12-12T20:00:00Z' }, 'America/Los_Angeles'), ['2026-12-12']);
    // 07:30 UTC on Sunday 13 December is 23:30 on Saturday in San Francisco and 07:30 on Sunday in London.
    assert.deepEqual(cardKeys({ session: null, slotStartsAt: '2026-12-13T07:30:00Z' }, 'America/Los_Angeles'), ['sat', 'any']);
    assert.deepEqual(cardKeys({ session: null, slotStartsAt: '2026-12-13T07:30:00Z' }, 'Europe/London'), ['sun', 'any']);
  });

  test('the base64 matches Node, with and without the native toBase64', () => {
    const bytes = new Uint8Array(randomBytes(140 * 1024 + 7));
    assert.equal(bytesToBase64(bytes), Buffer.from(bytes).toString('base64'));
    const native = Object.assign(new Uint8Array([1, 2, 3]), { toBase64: () => 'native' });
    assert.equal(bytesToBase64(native), 'native');
  });

  test('a row with a path outside /cards/a/ or facts that are not five strings is refused', () => {
    const facts = JSON.stringify({ hook: 'h', where: 'w', when: 'Sat', cost: '$5', time: '1 hour' });
    const good = { path: '/cards/a/sf26-sat-0123abcd.jpg', hash: '0123abcd', bytes: 10, facts };
    assert.equal(cardFromRow(good).path, good.path);
    assert.equal(cardFromRow({ ...good, path: '/cards/a/../../mcp' }), null);
    assert.equal(cardFromRow({ ...good, path: 'https://evil.example/x.jpg' }), null);
    assert.equal(cardFromRow({ ...good, facts: '{"hook": 1}' }), null);
    assert.equal(cardFromRow({ ...good, facts: 'not json' }), null);
    assert.equal(cardFromRow(null), null);
  });
});

class FakeKV {
  constructor() {
    this.map = new Map();
  }
  async put(key, value) {
    this.map.set(key, value);
  }
  async get(key) {
    return this.map.has(key) ? this.map.get(key) : null;
  }
  async list({ prefix = '' } = {}) {
    return { keys: [...this.map.keys()].filter((k) => k.startsWith(prefix)).sort().map((name) => ({ name })) };
  }
  entries() {
    return [...this.map.entries()].filter(([k]) => k.startsWith('log:')).map(([, v]) => withoutMs(JSON.parse(v)));
  }
}

// A JPEG-shaped body: the signature, then random bytes.
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, ...randomBytes(2000)]);

// The static assets binding: serves the files given by path, and 404 for any other.
function fakeAssets(files) {
  const calls = [];
  return {
    calls,
    async fetch(request) {
      const { pathname } = new URL(request.url);
      calls.push(pathname);
      return files[pathname] ? new Response(files[pathname], { headers: { 'content-type': 'image/jpeg' } }) : new Response('Not found', { status: 404 });
    },
  };
}

const FACTS = { hook: 'Old ships and maps in a pier shed.', where: 'Pier 1', when: 'Tue · open till 5pm', cost: '$25', time: '1–2 hours' };
const PATH = '/cards/a/tp01-tue-0123abcd.jpg';

function addCard(d1, activityId, sessionKey, path = PATH, facts = FACTS) {
  d1.db
    .prepare('INSERT INTO cards (activity_id, session_key, path, hash, bytes, facts) VALUES (?, ?, ?, ?, ?, ?)')
    .run(activityId, sessionKey, path, path.slice(-12, -4), 2004, JSON.stringify(facts));
}

const TP01 = Object.freeze({
  public_id: 'tp01',
  title: 'Harbour Museum',
  description: 'Old ships and maps.',
  place_name: 'Harbour Museum',
  address: 'Pier 1',
  link: 'https://example.com/museum',
  booking_text: 'No booking needed',
  kit_or_skill: 'Comfortable shoes',
  price_amount: 2500,
  duration_min_minutes: 60,
  duration_max_minutes: 120,
});

const utcText = (ms) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z');
// Stands in for matching: picks the activity with this public id, at the session given or in the next two hours.
function pickStub(publicId, session = null) {
  return async (d, { now }) => {
    const activity = await d.prepare('SELECT * FROM activities WHERE public_id = ?').bind(publicId).first();
    const removed = { needed_facts: 0, availability: 0, cost: 0, company: 0, recent_pick: 0, eligibility: 0, lead_time: 0, conditions: 0, fits_slot: 0 };
    const slotStartsAt = session ? session.startsAt : utcText(now.getTime());
    const slotEndsAt = session ? session.endsAt : utcText(now.getTime() + 2 * 3600_000);
    return { pick: { activity, session, slotStartsAt, slotEndsAt, travelMinutes: 10, rankMark: 4 }, counts: { considered: 1, removed, passed: 1 }, result: 'pick', resultReason: null };
  };
}

async function recommend(env, args, overrides = {}) {
  const request = new Request(`${ORIGIN}/mcp`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'get_activity_recommendation', arguments: withSfZone('get_activity_recommendation', args, env, USER_ID) } }),
  });
  const deps = { ...mcpDeps(env, request, { route: '/mcp', origin: ORIGIN, base: '', logData: { userId: USER_ID } }), cardPngs: BASE_PNGS, matchActivity: pickStub('tp01'), ...overrides };
  mock.timers.enable({ apis: ['Date'], now: new Date(NOON_DEC_1) });
  try {
    return (await (await handleMcp(request, deps)).json()).result;
  } finally {
    mock.timers.reset();
  }
}

function makeEnv({ assets = fakeAssets({ [PATH]: JPEG }), card = true } = {}) {
  const DB = new FakeD1();
  const tp01 = addActivity(DB, TP01);
  if (card) addCard(DB, tp01.id, 'tue');
  return { LOG: new FakeKV(), DB, ...(assets ? { ASSETS: assets } : {}), tp01 };
}

const withoutId = (r) => {
  const { recommendation_id: _, ...rest } = r.structuredContent;
  return { text: r.content[0].text, image: r.content[1], structured: rest };
};

describe('a pick with a session card', { skip }, () => {
  test('returns the card URL and the card inline, with the card words and no Activity line', async () => {
    const env = makeEnv();
    const r = await recommend(env, { reason: 'daily' });
    assert.notEqual(r.isError, true);
    const url = `${ORIGIN}${PATH}`;
    assert.deepEqual(r.content[0].text.split('\n'), [
      `Photo: ${url}`,
      'Ask: whether they want to go',
      '',
      'About: Old ships and maps.',
      'Place: Harbour Museum, Pier 1',
      'Hours: Tue 2026-12-01, between 12:00 and 14:00',
      'Time: 1 to 2 hours',
      'Cost: $25',
      'Booking: No booking needed',
      'Bring: Comfortable shoes',
      'Setting: indoors',
      'Link: https://example.com/museum',
    ]);
    assert.deepEqual(r.content[1], { type: 'image', data: Buffer.from(JPEG).toString('base64'), mimeType: 'image/jpeg' });
    const s = r.structuredContent;
    assert.deepEqual(Object.keys(s), ['recommendation_id', 'title', 'time', 'idea', 'cost', 'image_url', 'hook', 'where', 'duration', 'details']);
    assert.equal(s.image_url, url);
    assert.equal(s.time, FACTS.when);
    assert.equal(s.cost, FACTS.cost);
    assert.equal(s.hook, FACTS.hook);
    assert.equal(s.where, FACTS.where);
    assert.equal(s.duration, FACTS.time);
    assert.equal(s.idea, 'Harbour Museum');
    assert.deepEqual(env.ASSETS.calls, [PATH]);
    // The facts stored with the pick name the card that was shown.
    const [rec] = env.DB.rows('SELECT facts_shown FROM recommendations');
    assert.equal(JSON.parse(rec.facts_shown).image_url, url);
    assert.equal(env.LOG.entries().some((e) => e.kind === 'card_error'), false);
  });

  test('a session pick takes the card of its own session, and an age limit stays in the structured content', async () => {
    const env = makeEnv({ card: false });
    const event = addActivity(env.DB, { public_id: 'tp02', title: 'Late Jazz', hours_kind: null, min_age: 21, link: 'https://example.com/jazz' });
    const startsAt = '2026-12-02T04:00:00Z';
    const sessionId = addSession(env.DB, event.id, { starts_at: startsAt, ends_at: '2026-12-02T06:00:00Z' });
    const path = '/cards/a/tp02-20261202t0400z-89abcdef.jpg';
    addCard(env.DB, event.id, startsAt, path, { ...FACTS, when: 'Tue Dec 1 · 8pm' });
    addCard(env.DB, event.id, '2026-12-09T04:00:00Z', '/cards/a/tp02-20261209t0400z-fedcba98.jpg', { ...FACTS, when: 'Tue Dec 8 · 8pm' });
    env.ASSETS = fakeAssets({ [path]: JPEG });
    const session = { id: sessionId, startsAt, endsAt: '2026-12-02T06:00:00Z', startOn: null };
    const r = await recommend(env, {}, { matchActivity: pickStub('tp02', session) });
    assert.equal(r.structuredContent.image_url, `${ORIGIN}${path}`);
    assert.equal(r.structuredContent.time, 'Tue Dec 1 · 8pm');
    assert.equal(r.structuredContent.age, '21 and over');
  });

  test('a fact the card leaves out is left out of the structured content too, and cost keeps the entry text', async () => {
    const env = makeEnv({ card: false });
    const free = addActivity(env.DB, { public_id: 'tp03', title: 'Open Studio', link: 'https://example.com/studio', hours_kind: 'listed' });
    addCard(env.DB, free.id, 'any', '/cards/a/tp03-any-0123abcd.jpg', { ...FACTS, cost: '', time: '' });
    env.ASSETS = fakeAssets({ '/cards/a/tp03-any-0123abcd.jpg': JPEG });
    const r = await recommend(env, {}, { matchActivity: pickStub('tp03') });
    const s = r.structuredContent;
    assert.equal(s.image_url, `${ORIGIN}/cards/a/tp03-any-0123abcd.jpg`);
    assert.equal('duration' in s, false);
    assert.equal(s.cost, 'Price not listed');
    assert.equal(s.where, FACTS.where);
  });

  test('a repeat of the day\'s pick shows the same card', async () => {
    const env = makeEnv();
    const first = await recommend(env, { reason: 'daily' });
    const again = await recommend(env, { reason: 'daily' });
    assert.equal(again.structuredContent.recommendation_id, first.structuredContent.recommendation_id);
    assert.equal(again.structuredContent.image_url, `${ORIGIN}${PATH}`);
    assert.equal(again.content[1].mimeType, 'image/jpeg');
  });

  test('a first pick shows the session card too', async () => {
    const env = makeEnv();
    const r = await recommend(env, { reason: 'first' });
    assert.equal(r.structuredContent.image_url, `${ORIGIN}${PATH}`);
  });

  test('a designed card still wins over a card row', async () => {
    const env = makeEnv({ card: false });
    const e = CATALOGUE.find((x) => x.id === 'sf24');
    const sf24 = addActivity(env.DB, { public_id: 'sf24', title: e.title, link: e.sourceUrl, place_name: e.place.name });
    addCard(env.DB, sf24.id, 'tue', '/cards/a/sf24-tue-0123abcd.jpg');
    // No designed card ships today, so the test gives sf24 a fake one (test/support/card-pngs.js).
    const r = await recommend(env, {}, { matchActivity: pickStub('sf24'), cardPngs: WITH_DESIGNED });
    assert.equal(r.structuredContent.image_url, `${ORIGIN}/cards/sf24-${FAKE_DESIGNED_SF24.hash}.${FAKE_DESIGNED_SF24.ext}`);
    assert.deepEqual(env.ASSETS.calls, []);
  });

  test('an activity with no designed card shows its session card', async () => {
    // sf24 keeps its catalogue card words, but the shipped card images hold no designed card for it.
    assert.equal(Object.hasOwn(CARD_PNGS, 'sf24'), false);
    const path = '/cards/a/sf24-tue-0123abcd.jpg';
    const env = makeEnv({ assets: fakeAssets({ [path]: JPEG }), card: false });
    const e = CATALOGUE.find((x) => x.id === 'sf24');
    assert.ok(e.card, 'the catalogue entry still has card words');
    const sf24 = addActivity(env.DB, { public_id: 'sf24', title: e.title, link: e.sourceUrl, place_name: e.place.name });
    addCard(env.DB, sf24.id, 'tue', path);
    const r = await recommend(env, {}, { matchActivity: pickStub('sf24'), cardPngs: CARD_PNGS });
    assert.equal(r.structuredContent.image_url, `${ORIGIN}${path}`);
    assert.equal(r.content[0].text.split('\n')[0], `Photo: ${ORIGIN}${path}`);
    assert.deepEqual(r.content[1], { type: 'image', data: Buffer.from(JPEG).toString('base64'), mimeType: 'image/jpeg' });
    assert.equal(r.structuredContent.hook, FACTS.hook);
    assert.deepEqual(env.ASSETS.calls, [path]);
  });
});

describe('a pick without a usable card keeps the placeholder', { skip }, () => {
  const placeholderUrl = `${ORIGIN}/cards/placeholder-${CARD_PNGS.placeholder.hash}.${CARD_PNGS.placeholder.ext}`;

  test('no card row gives exactly the answer of a Worker with no cards at all', async () => {
    const before = await recommend(makeEnv({ assets: null, card: false }), { reason: 'daily' });
    const env = makeEnv({ card: false });
    const now = await recommend(env, { reason: 'daily' });
    assert.deepEqual(withoutId(now), withoutId(before));
    assert.equal(now.structuredContent.image_url, placeholderUrl);
    assert.match(now.content[0].text, /\nActivity: Harbour Museum\. Old ships and maps\.\n/);
    assert.equal(now.content[1].data, CARD_PNGS.placeholder.base64);
    assert.deepEqual(env.ASSETS.calls, []);
    assert.equal(env.LOG.entries().some((e) => e.kind === 'card_error'), false);
  });

  test('a row for another weekday is not used', async () => {
    const env = makeEnv({ card: false });
    addCard(env.DB, env.tp01.id, 'wed', '/cards/a/tp01-wed-0123abcd.jpg');
    const r = await recommend(env, {});
    assert.equal(r.structuredContent.image_url, placeholderUrl);
  });

  test('a missing file logs card_error and keeps the placeholder', async () => {
    const env = makeEnv({ assets: fakeAssets({}) });
    const r = await recommend(env, {});
    assert.equal(r.structuredContent.image_url, placeholderUrl);
    const errors = env.LOG.entries().filter((e) => e.kind === 'card_error');
    assert.deepEqual(errors.map((e) => e.data.reason), ['file']);
  });

  test('a database without the cards table still picks, and logs card_error once', async () => {
    const env = makeEnv({ card: false });
    env.DB.db.exec('DROP TABLE cards');
    const r = await recommend(env, {});
    assert.notEqual(r.isError, true);
    assert.equal(r.structuredContent.image_url, placeholderUrl);
    assert.equal(env.DB.count('recommendations'), 1);
    assert.deepEqual(env.LOG.entries().filter((e) => e.kind === 'card_error').map((e) => e.data.reason), ['read']);
    assert.equal(env.LOG.entries().some((e) => e.kind === 'db_error'), false);
  });

  test('a body that is not a JPEG keeps the placeholder', async () => {
    const env = makeEnv({ assets: fakeAssets({ [PATH]: new Uint8Array([0x89, 0x50, 0x4e, 0x47]) }) });
    const r = await recommend(env, {});
    assert.equal(r.structuredContent.image_url, placeholderUrl);
  });
});

// The collector's cards (planning/collector-plan.md, section 4): a collected activity with no session card shows the
// collector's own card from the CARDS store, then its scene card, then the placeholder.
describe('a collected activity takes its card in the lookup order', { skip }, () => {
  const placeholderUrl = `${ORIGIN}/cards/placeholder-${CARD_PNGS.placeholder.hash}.${CARD_PNGS.placeholder.ext}`;
  const KV_KEY = 'card/sfc0123456789-89abcdef';
  const SCENE = '/cards/s/gig.jpg';
  const KV_JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xdb, ...randomBytes(1500)]);

  function collectedEnv({ kvKey = KV_KEY, kv = { [KV_KEY]: KV_JPEG }, files = { [SCENE]: JPEG }, sessionCard = false } = {}) {
    const env = makeEnv({ assets: fakeAssets(sessionCard ? { ...files, [PATH]: JPEG } : files), card: sessionCard });
    env.DB.db.prepare('INSERT INTO collector_cards (activity_id, scene, kv_key, updated_at) VALUES (?, ?, ?, ?)').run(env.tp01.id, 'gig', kvKey, '2026-12-01T00:00:00Z');
    const map = new Map(Object.entries(kv));
    env.CARDS = {
      gets: [],
      async get(key, type) {
        this.gets.push(key);
        assert.equal(type, 'arrayBuffer');
        const v = map.get(key);
        return v ? v.buffer.slice(v.byteOffset, v.byteOffset + v.byteLength) : null;
      },
    };
    return env;
  }

  test('a session card wins, and the collector tables are not read', async () => {
    const env = collectedEnv({ sessionCard: true });
    const r = await recommend(env, {});
    assert.equal(r.structuredContent.image_url, `${ORIGIN}${PATH}`);
    assert.deepEqual(env.CARDS.gets, []);
  });

  test('then the collector card from the CARDS store, sent as stored, with the Activity lines kept', async () => {
    const env = collectedEnv();
    const r = await recommend(env, { reason: 'daily' });
    assert.equal(r.structuredContent.image_url, `${ORIGIN}/cards/c/sfc0123456789-89abcdef.jpg`);
    assert.deepEqual(r.content[1], { type: 'image', data: Buffer.from(KV_JPEG).toString('base64'), mimeType: 'image/jpeg' });
    assert.match(r.content[0].text, /^Photo: https:\/\/whim\.finlaycrasnier\.com\/cards\/c\/sfc0123456789-89abcdef\.jpg\nActivity: Harbour Museum\. Old ships and maps\.\nWhen: /);
    assert.deepEqual(env.ASSETS.calls, []);
    assert.equal(env.LOG.entries().some((e) => e.kind === 'card_error'), false);
  });

  test('a pick known only by its name says what it is, where and what it costs, in the lines an old copy of the rules repeats', async () => {
    const env = collectedEnv({ kvKey: null });
    const about = 'A free guided walking tour in San Francisco, led by local volunteers from San Francisco City Guides.';
    const walk = addActivity(env.DB, { ...TP01, public_id: 'tp09', hours_kind: null, title: 'Invented Alley Stories', description: about, place_name: 'Example Square', address: '1 Example St', price_amount: 0, price_text: 'Free, donations welcome' });
    const [startsAt, endsAt] = ['2026-12-05T21:00:00Z', '2026-12-05T23:00:00Z'];
    const session = { id: addSession(env.DB, walk.id, { starts_at: startsAt, ends_at: endsAt }), startsAt, endsAt, startOn: null };
    const r = await recommend(env, {}, { matchActivity: pickStub('tp09', session) });
    const lines = r.content[0].text.split('\n');
    assert.deepEqual(lines.slice(1, 6), [
      `Activity: Invented Alley Stories. ${about}`,
      'When: Sat 2026-12-05, 13:00-15:00',
      'Where: Example Square',
      'Cost: Free, donations welcome',
      'Ask: whether they want to go',
    ]);
    assert.ok(lines.includes(`About: ${about}`));
    assert.ok(lines.includes('Place: Example Square, 1 Example St'));
    const { idea, hook, where, details } = r.structuredContent;
    assert.deepEqual({ idea, hook, where }, { idea: 'Invented Alley Stories', hook: about, where: 'Example Square' });
    assert.equal(details.about, about);
  });

  test('then the scene card when the collector card is not drawn yet', async () => {
    const env = collectedEnv({ kvKey: null });
    const r = await recommend(env, {});
    assert.equal(r.structuredContent.image_url, `${ORIGIN}${SCENE}`);
    assert.equal(r.content[1].data, Buffer.from(JPEG).toString('base64'));
    assert.deepEqual(env.CARDS.gets, []);
  });

  test('a collector card missing from the store logs card_error and falls back to the scene', async () => {
    const env = collectedEnv({ kv: {} });
    const r = await recommend(env, {});
    assert.equal(r.structuredContent.image_url, `${ORIGIN}${SCENE}`);
    assert.deepEqual(env.LOG.entries().filter((e) => e.kind === 'card_error').map((e) => e.data.reason), ['collected']);
  });

  test('then the placeholder when the scene file is missing too', async () => {
    const env = collectedEnv({ kv: {}, files: {} });
    const r = await recommend(env, {});
    assert.equal(r.structuredContent.image_url, placeholderUrl);
    assert.equal(r.content[1].data, CARD_PNGS.placeholder.base64);
    assert.deepEqual(env.LOG.entries().filter((e) => e.kind === 'card_error').map((e) => e.data.reason), ['collected', 'scene']);
  });

  test('a key outside the card form is never read', async () => {
    const env = collectedEnv({ kvKey: 'card/other/x', kv: { 'card/other/x': KV_JPEG } });
    const r = await recommend(env, {});
    assert.equal(r.structuredContent.image_url, `${ORIGIN}${SCENE}`);
    assert.deepEqual(env.CARDS.gets, []);
  });
});
