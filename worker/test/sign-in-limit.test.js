// The limits on the two open sign-in addresses that write KV, /register and /authorize (src/limits.js): a burst limit
// (the SIGN_IN_LIMIT binding) and a daily count in the Cache API, both per caller address. Neither writes KV.
import { test, describe, afterEach, beforeEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import worker from '../src/index.js';
import { DAILY_LIMITS, callerKey } from '../src/limits.js';

// As in oauth.test.js: the provider imports cloudflare:workers, and index.js loads the provider lazily.
registerHooks({
  resolve(specifier, context, next) {
    if (specifier === 'cloudflare:workers') return { url: 'data:text/javascript,export class WorkerEntrypoint {}', shortCircuit: true };
    return next(specifier, context);
  },
});

const DAILY_REGISTRATIONS = DAILY_LIMITS['/register'];
const ORIGIN = 'https://whim.finlaycrasnier.com';

class CountingKV {
  constructor() {
    this.map = new Map();
    this.puts = 0;
  }
  async put(key, value) {
    this.puts += 1;
    this.map.set(key, String(value));
  }
  async get(key, opts) {
    const value = this.map.get(key) ?? null;
    return value !== null && (opts === 'json' || opts?.type === 'json') ? JSON.parse(value) : value;
  }
  async delete(key) {
    this.map.delete(key);
  }
  async list() {
    return { keys: [], list_complete: true };
  }
}

// The Cache API as the Worker uses it: one Response per URL.
class FakeCache {
  constructor() {
    this.map = new Map();
  }
  async match(key) {
    const hit = this.map.get(String(key));
    return hit ? new Response(hit) : undefined;
  }
  async put(key, res) {
    this.map.set(String(key), await res.text());
  }
}

const makeEnv = (extra = {}) => ({
  LOG: new CountingKV(),
  OAUTH_KV: new CountingKV(),
  GOOGLE_CLIENT_ID: 'test-client-id',
  GOOGLE_CLIENT_SECRET: 'test-client-secret',
  COOKIE_ENCRYPTION_KEY: 'test-cookie-key-test-cookie-key-test',
  ...extra,
});

const register = (env, address) =>
  worker.fetch(
    new Request(`${ORIGIN}/register`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(address ? { 'cf-connecting-ip': address } : {}) },
      body: JSON.stringify({ client_name: 'Muse', redirect_uris: ['https://client.example/cb'], token_endpoint_auth_method: 'none' }),
    }),
    env,
    { waitUntil() {} },
  );
const authorize = (env, address) => worker.fetch(new Request(`${ORIGIN}/authorize?client_id=x`, { headers: { 'cf-connecting-ip': address } }), env, { waitUntil() {} });

describe('the sign-in limits', () => {
  let cache;
  beforeEach(() => {
    cache = new FakeCache();
    globalThis.caches = { default: cache };
    mock.method(console, 'warn', () => {});
  });
  afterEach(() => {
    delete globalThis.caches;
    mock.restoreAll();
  });

  test('one address cannot use up the KV writes of a day, and another address still registers', async () => {
    const env = makeEnv();
    const statuses = [];
    for (let i = 0; i < DAILY_REGISTRATIONS + 50; i += 1) statuses.push((await register(env, '203.0.113.7')).status);
    assert.equal(statuses.filter((s) => s === 201).length, DAILY_REGISTRATIONS);
    assert.deepEqual([...new Set(statuses.slice(DAILY_REGISTRATIONS))], [429]);
    assert.equal(env.OAUTH_KV.puts, DAILY_REGISTRATIONS);
    assert.equal((await register(env, '198.51.100.4')).status, 201);
  });

  test('a day allows 300 registrations and 100 authorize requests, and other methods count for nothing', async () => {
    assert.deepEqual(DAILY_LIMITS, { '/register': 300, '/authorize': 100 });
    const env = makeEnv();
    const send = (path, method) =>
      worker.fetch(new Request(ORIGIN + path, { method, headers: { 'cf-connecting-ip': '203.0.113.7' } }), env, { waitUntil() {} });
    for (let i = 0; i < 301; i += 1) assert.notEqual((await send('/register', i % 2 ? 'GET' : 'OPTIONS')).status, 429);
    assert.equal((await register(env, '203.0.113.7')).status, 201);
    for (let i = 0; i < 101; i += 1) assert.notEqual((await send('/authorize', i % 2 ? 'HEAD' : 'OPTIONS')).status, 429);
    for (let i = 0; i < 100; i += 1) assert.notEqual((await send('/authorize', i % 2 ? 'GET' : 'POST')).status, 429);
    assert.equal((await send('/authorize', 'GET')).status, 429);
    assert.equal((await send('/authorize', 'POST')).status, 429);
  });

  test('the count starts again on a new UTC day', async () => {
    const env = makeEnv();
    mock.timers.enable({ apis: ['Date'], now: new Date('2026-12-10T23:59:00Z') });
    try {
      for (let i = 0; i <= DAILY_REGISTRATIONS; i += 1) await register(env, '203.0.113.7');
      assert.equal((await register(env, '203.0.113.7')).status, 429);
      mock.timers.setTime(new Date('2026-12-11T00:00:01Z').getTime());
      assert.equal((await register(env, '203.0.113.7')).status, 201);
    } finally {
      mock.timers.reset();
    }
  });

  test('the burst binding refuses /register and /authorize before any KV write, keyed by path and address', async () => {
    const keys = [];
    const env = makeEnv({ SIGN_IN_LIMIT: { limit: async ({ key }) => (keys.push(key), { success: false }) } });
    const refused = await register(env, '203.0.113.7');
    assert.equal(refused.status, 429);
    assert.equal(refused.headers.get('retry-after'), '60');
    assert.equal((await authorize(env, '203.0.113.7')).status, 429);
    assert.deepEqual(keys, ['/register 203.0.113.7', '/authorize 203.0.113.7']);
    assert.equal(env.OAUTH_KV.puts, 0);
    // Every other address answers without asking the limit.
    for (const path of ['/', '/privacy', '/.well-known/oauth-authorization-server', '/token', '/mcp'])
      assert.notEqual((await worker.fetch(new Request(ORIGIN + path, { headers: { 'cf-connecting-ip': '203.0.113.7' } }), env, { waitUntil() {} })).status, 429, path);
    assert.equal(keys.length, 2);
  });

  test('sign-in works with no binding, no cache, no address, and when either of them fails', async () => {
    const broken = { limit: async () => { throw new Error('down'); } };
    assert.equal((await register(makeEnv({ SIGN_IN_LIMIT: broken }), '203.0.113.7')).status, 201);
    assert.equal((await register(makeEnv(), undefined)).status, 201);
    globalThis.caches = { default: { match: async () => { throw new Error('down'); }, put: async () => {} } };
    assert.equal((await register(makeEnv(), '203.0.113.7')).status, 201);
    delete globalThis.caches;
    assert.equal((await register(makeEnv(), '203.0.113.7')).status, 201);
  });

  test('one IPv6 network is one caller', () => {
    const key = (address) => callerKey(new Request(ORIGIN, { headers: { 'cf-connecting-ip': address } }));
    assert.equal(key('2001:db8:1:2:aaaa::1'), key('2001:db8:1:2:bbbb:0:0:9'));
    assert.equal(key('2001:DB8:1:2::1'), key('2001:db8:0001:0002::7'));
    assert.notEqual(key('2001:db8:1:2::1'), key('2001:db8:1:3::1'));
    assert.equal(key('2001:db8::1'), key('2001:db8::2'));
    assert.equal(key('203.0.113.7'), '203.0.113.7');
    assert.equal(callerKey(new Request(ORIGIN)), null);
  });
});
