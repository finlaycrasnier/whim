import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import worker, { escapeHtml, validateFeedback, cut, todayInLosAngeles, mcpDeps } from '../src/index.js';
import * as entryModule from '../src/index.js';
import { OAUTH_HOST } from '../src/host.js';
import { handleMcp } from '../src/mcp.js';
import { CATALOGUE } from '../src/catalogue.js';
import { withoutMs } from './support/log.js';

// The test value the old admin key had. The connector no longer reads WHIM_KEY, so setting it must change nothing.
const OLD_KEY = '0123456789abcdef0123456789abcdef';
const ORIGIN = 'https://finlaycrasnier.com';
const WHIM_ORIGIN = `https://${OAUTH_HOST}`;
const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const LOG_KEY_RE = /^log:\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z:[0-9a-f]{8}$/;

// A fake KV store that counts every read, so a test can show a request never touched it.
class FakeKV {
  constructor() {
    this.map = new Map();
    this.puts = [];
    this.reads = 0;
  }
  async put(key, value, opts) {
    this.map.set(key, value);
    this.puts.push({ key, value, opts });
  }
  async get(key) {
    this.reads++;
    return this.map.has(key) ? this.map.get(key) : null;
  }
  async list({ prefix = '', limit = 1000 } = {}) {
    this.reads++;
    const names = [...this.map.keys()].filter((k) => k.startsWith(prefix)).sort();
    return { keys: names.slice(0, limit).map((name) => ({ name })) };
  }
  entries() {
    return [...this.map.entries()]
      .filter(([k]) => k.startsWith('log:'))
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([, v]) => JSON.parse(v));
  }
}

function makeEnv(overrides = {}) {
  return { LOG: new FakeKV(), ...overrides };
}

// The same env with the old key set, as it may still be in Cloudflare until the secret is deleted.
const withOldKey = (overrides = {}) => makeEnv({ WHIM_KEY: OLD_KEY, ...overrides });

function call(env, path, init = {}, origin = ORIGIN) {
  return worker.fetch(new Request(origin + path, init), env, { waitUntil() {} });
}

// Write real log entries the way the whim host does: through the MCP handler. The
// OAuth layer is skipped, so no token is needed.
async function mcpTool(env, name, args, headers = {}) {
  const request = new Request(`${WHIM_ORIGIN}/mcp`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
  });
  const deps = mcpDeps(env, request, { route: '/mcp', origin: WHIM_ORIGIN, base: '', logData: { userId: 'u_test' } });
  return (await handleMcp(request, deps)).json();
}

function assertSecurityHeaders(res) {
  assert.equal(res.headers.get('x-robots-tag'), 'noindex, nofollow');
  assert.equal(res.headers.get('cache-control'), 'no-store');
  assert.equal(res.headers.get('referrer-policy'), 'no-referrer');
  assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
}

async function snapshot(res) {
  return { status: res.status, type: res.headers.get('content-type'), body: await res.text() };
}

const NOT_FOUND = { status: 404, type: 'text/plain; charset=utf-8', body: 'Not found' };

// Strips // and /* */ comments outside strings, so wrangler.jsonc parses as JSON.
function parseJsonc(text) {
  let out = '';
  let inString = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inString) {
      out += c;
      if (c === '\\') out += text[++i];
      else if (c === '"') inString = false;
    } else if (c === '"') {
      inString = true;
      out += c;
    } else if (c === '/' && text[i + 1] === '/') {
      while (i < text.length && text[i] !== '\n') i++;
      out += '\n';
    } else if (c === '/' && text[i + 1] === '*') {
      i = text.indexOf('*/', i + 2) + 1;
    } else out += c;
  }
  return JSON.parse(out);
}

describe('the old admin address is gone', () => {
  // The old log page, with what used to be the right key, plus every path the old key route ever had.
  const paths = [
    `/whim/${OLD_KEY}/log`,
    `/whim/${OLD_KEY}/log/`,
    `/whim/${OLD_KEY}/log?format=json`,
    `/whim/${OLD_KEY}`,
    `/whim/${OLD_KEY}/`,
    `/whim/${OLD_KEY}/image.png`,
    `/whim/${OLD_KEY}/reply/yes`,
    `/whim/${OLD_KEY}/feedback`,
    `/whim/${OLD_KEY}/mcp`,
    `/whim/${'f'.repeat(32)}/log`,
    '/whim/',
    '/whim/log',
    '/whim',
    '/',
    '/log',
  ];

  for (const [label, makeOne] of [
    ['with WHIM_KEY set', withOldKey],
    ['without WHIM_KEY', makeEnv],
  ]) {
    test(`every path under finlaycrasnier.com/whim/ gives the plain 404, ${label}, and reads nothing`, async () => {
      const env = makeOne();
      for (const p of paths) {
        for (const method of ['GET', 'POST', 'PUT', 'DELETE']) {
          const init = { method };
          if (method === 'POST' || method === 'PUT') {
            init.headers = { 'content-type': 'application/json' };
            init.body = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' });
          }
          const res = await call(env, p, init);
          assertSecurityHeaders(res);
          assert.equal(res.headers.get('allow'), null, `${method} ${p}: no hint in headers`);
          assert.deepEqual(await snapshot(res), NOT_FOUND, `${method} ${p}`);
        }
        const head = await call(env, p, { method: 'HEAD' });
        assert.equal(head.status, 404, `HEAD ${p}`);
        assert.equal(await head.text(), '');
      }
      assert.equal(env.LOG.map.size, 0, 'nothing written');
      assert.equal(env.LOG.reads, 0, 'nothing read');
    });
  }

  test('the old log address with the old key is 404 when the LOG binding is missing or broken', async () => {
    const broken = new FakeKV();
    broken.list = async () => {
      throw new Error('must not be called');
    };
    for (const env of [{ WHIM_KEY: OLD_KEY }, {}, withOldKey({ LOG: broken })]) {
      for (const q of ['', '?format=json']) {
        assert.deepEqual(await snapshot(await call(env, `/whim/${OLD_KEY}/log${q}`)), NOT_FOUND);
      }
    }
  });

  test('any host other than the whim host gives the plain 404', async () => {
    const env = withOldKey();
    for (const origin of ['https://example.com', 'https://admin.whim.finlaycrasnier.com', 'https://www.finlaycrasnier.com']) {
      for (const p of ['/', '/log', `/whim/${OLD_KEY}/log`, '/mcp']) {
        assert.deepEqual(await snapshot(await call(env, p, {}, origin)), NOT_FOUND, origin + p);
      }
    }
    assert.equal(env.LOG.reads, 0);
  });

  test('an env with WHIM_KEY set and one without give the same responses on the whim host', async () => {
    const requests = [
      ['GET', '/'],
      ['GET', '/privacy'],
      ['GET', '/image.png'],
      ['GET', `/whim/${OLD_KEY}/log`],
      ['GET', '/log'],
      ['POST', '/mcp'],
    ];
    for (const [method, p] of requests) {
      const a = await call(withOldKey(), p, { method }, WHIM_ORIGIN);
      const b = await call(makeEnv(), p, { method }, WHIM_ORIGIN);
      assert.equal(a.status, b.status, `${method} ${p}`);
      assert.equal(a.headers.get('content-type'), b.headers.get('content-type'), `${method} ${p}`);
      assert.deepEqual(new Uint8Array(await a.arrayBuffer()), new Uint8Array(await b.arrayBuffer()), `${method} ${p}`);
    }
  });

  test('wrangler.jsonc routes only the whim host and keeps the LOG binding, with the collector\'s CARDS', async () => {
    const config = parseJsonc(await readFile(new URL('../wrangler.jsonc', import.meta.url), 'utf8'));
    assert.deepEqual(config.routes, [{ pattern: 'whim.finlaycrasnier.com', custom_domain: true }]);
    assert.equal(config.workers_dev, false);
    assert.equal(config.preview_urls, false);
    assert.deepEqual(config.kv_namespaces.map((n) => n.binding).sort(), ['CARDS', 'LOG', 'OAUTH_KV']);
  });
});

describe('WHIM_KEY', () => {
  // An env that records every read of WHIM_KEY and gives the old value when read.
  function watchedEnv() {
    const reads = [];
    const env = new Proxy(withOldKey(), {
      get(target, prop, receiver) {
        if (prop === 'WHIM_KEY') reads.push(prop);
        return Reflect.get(target, prop, receiver);
      },
    });
    return { env, reads };
  }

  test('no request path and no tool call reads it', async () => {
    const { env, reads } = watchedEnv();
    for (const [origin, p, method] of [
      [ORIGIN, `/whim/${OLD_KEY}/log`, 'GET'],
      [ORIGIN, `/whim/${OLD_KEY}/log`, 'HEAD'],
      [WHIM_ORIGIN, '/', 'GET'],
      [WHIM_ORIGIN, '/image.png', 'GET'],
      [WHIM_ORIGIN, '/mcp', 'POST'],
      [WHIM_ORIGIN, `/whim/${OLD_KEY}/log`, 'GET'],
    ])
      await call(env, p, { method }, origin);
    await mcpTool(env, 'get_activity_recommendation', { reason: 'ask' }, { 'user-agent': 'Muse' });
    await mcpTool(env, 'get_activity_details', { recommendation_id: 'sf24-2026-11-29' });
    await mcpTool(env, 'record_reply', { recommendation_id: 'sf01-2026-12-01', choice: 'yes' });
    await mcpTool(env, 'record_feedback', { recommendation_id: 'sf01-2026-12-01', done: true, comment: 'fine' });
    assert.equal(env.LOG.entries().length, 4);
    assert.deepEqual(reads, []);
  });
});

describe('storage', () => {
  // Everything a user does through the tools, in one run.
  async function session(env, ua) {
    await mcpTool(env, 'get_activity_recommendation', { reason: 'daily' }, { 'user-agent': ua, cookie: 'session=abc', 'cf-connecting-ip': '203.0.113.9' });
    for (const choice of ['yes', 'other', 'not-now']) await mcpTool(env, 'record_reply', { recommendation_id: 'sf01-2026-12-01', choice });
    await mcpTool(env, 'record_feedback', { recommendation_id: 'sf01-2026-12-01', done: true, rating: 3, comment: 'it was great' });
  }

  test('tool calls write log entries in the log key format, that expire after 90 days, with no IP address or cookie', async () => {
    const env = makeEnv();
    await session(env, `Agent ${'u'.repeat(400)}`);

    const logPuts = env.LOG.puts.filter((p) => p.key.startsWith('log:'));
    assert.equal(logPuts.length, 5);
    // The KV holds log entries only: no check-in state.
    assert.equal(env.LOG.puts.every((p) => p.key.startsWith('log:')), true);
    for (const p of logPuts) {
      assert.match(p.key, LOG_KEY_RE);
      assert.deepEqual(p.opts, { expirationTtl: 90 * 24 * 60 * 60 }, 'log entries expire after 90 days');
      assert.ok(!p.value.includes('203.0.113.9'));
      assert.ok(!p.value.includes('session=abc'));
      assert.deepEqual(Object.keys(JSON.parse(p.value)), ['ts', 'kind', 'method', 'route', 'data', 'userAgent']);
    }
    const entries = env.LOG.entries();
    assert.deepEqual(entries.map((e) => e.kind).sort(), ['feedback', 'reply', 'reply', 'reply', 'view']);
    for (const e of entries) {
      assert.equal(e.route, '/mcp');
      assert.equal(e.method, 'POST');
      assert.equal(e.data.userId, 'u_test');
    }
    const first = entries.find((e) => e.userAgent.startsWith('Agent'));
    assert.equal(Array.from(first.userAgent).length, 300);
    // The person's words never reach the log: the entry names the text fields only.
    const feedback = entries.find((e) => e.kind === 'feedback').data;
    assert.equal(feedback.comment, undefined);
    assert.deepEqual(feedback.texts, ['comment']);
    assert.ok(logPuts.every((p) => !p.value.includes('it was great')));
  });

  test('an env with WHIM_KEY set stores the same entries as one without', async () => {
    const strip = (env) =>
      env.LOG.puts.map((p) => {
        const key = p.key.startsWith('log:') ? 'log:<time>:<hex>' : p.key;
        // ms, the duration of each call, differs from run to run.
        const value = p.key.startsWith('log:') ? withoutMs({ ...JSON.parse(p.value), ts: '<time>' }) : JSON.parse(p.value);
        return { key, value, opts: p.opts };
      });
    const a = withOldKey();
    const b = makeEnv();
    // Text that contains the old key is stored as sent: nothing reads the key, so nothing replaces it.
    const ua = `Agent ${OLD_KEY}`;
    await session(a, ua);
    await session(b, ua);
    assert.deepEqual(strip(a), strip(b));
    assert.ok(a.LOG.entries().some((e) => e.userAgent === ua));
  });
});

describe('helpers', () => {
  test('escapeHtml escapes the five HTML special characters', () => {
    assert.equal(escapeHtml(`<a href="x" title='y'>&</a>`), '&lt;a href=&quot;x&quot; title=&#39;y&#39;&gt;&amp;&lt;/a&gt;');
  });
  test('cut', () => {
    assert.equal(cut('abcdef', 3), 'abc');
    assert.equal(cut('ab', 3), 'ab');
  });
  test('validateFeedback', () => {
    assert.deepEqual(validateFeedback({ done: 'yes', rating: '1' }), { ok: true, data: { done: 'yes', rating: 1 } });
    assert.equal(validateFeedback({ done: 'yes', comment: 5 }).ok, false);
    assert.deepEqual(validateFeedback({ done: 'no', again: 'yes', liked: ' fun ', disliked: '', reason: ' by bus ' }), {
      ok: true,
      data: { done: 'no', again: 'yes', liked: 'fun', reason: 'by bus' },
    });
    assert.equal(validateFeedback({ done: 'yes', again: true }).ok, false);
    for (const k of ['liked', 'disliked', 'reason']) assert.equal(validateFeedback({ done: 'yes', [k]: 5 }).ok, false);
    assert.equal(Array.from(validateFeedback({ done: 'yes', reason: 'r'.repeat(400) }).data.reason).length, 300);
    assert.equal(Array.from(validateFeedback({ done: 'yes', comment: 'c'.repeat(800) }).data.comment).length, 500);
    assert.equal(validateFeedback(null).ok, false);
    // unknown: the agent does not know whether the person went.
    assert.deepEqual(validateFeedback({ done: 'unknown' }), { ok: true, data: { done: 'unknown' } });
    assert.equal(validateFeedback({ done: 'maybe' }).ok, false);
  });
});

describe('San Francisco dates and the catalogue', () => {
  test('the date follows America/Los_Angeles, not UTC', () => {
    assert.equal(todayInLosAngeles(new Date('2026-12-02T07:59:59Z')), '2026-12-01');
    assert.equal(todayInLosAngeles(new Date('2026-12-02T08:00:00Z')), '2026-12-02');
    // Daylight saving: UTC-7 in July.
    assert.equal(todayInLosAngeles(new Date('2026-07-02T06:59:59Z')), '2026-07-01');
    assert.equal(todayInLosAngeles(new Date('2026-07-02T07:00:00Z')), '2026-07-02');
  });

  test('catalogue entries have the fields the recommendation needs', () => {
    assert.ok(CATALOGUE.length > 0);
    for (const e of CATALOGUE) {
      for (const k of ['id', 'title', 'whenType', 'whenDetail', 'cost']) assert.equal(typeof e[k], 'string', `${e.id}.${k}`);
      assert.equal(e.date !== undefined, e.whenType === 'one date', `${e.id} date`);
      if (e.date) assert.match(e.date, /^\d{4}-\d{2}-\d{2}$/);
    }
  });
});

describe('whim host', () => {
  const whim = (path, init = {}, env = makeEnv()) =>
    worker.fetch(new Request(WHIM_ORIGIN + path, init), env, { waitUntil() {} });

  test('public pages render and write no log entry', async () => {
    const env = makeEnv();
    for (const [p, h1] of [
      ['/', null],
      ['/privacy', 'Privacy'],
      ['/terms', 'Terms'],
    ]) {
      const res = await whim(p, {}, env);
      assert.equal(res.status, 200, p);
      assert.match(res.headers.get('content-type'), /^text\/html/);
      const body = await res.text();
      assert.ok(body.includes('whim'), p);
      if (h1) assert.match(body, new RegExp(`<h1[^>]*>[^<]*${h1}`, 'i'), p);
    }
    assert.equal(env.LOG.map.size, 0);
  });

  test('/image.png returns the PNG and logs nothing', async () => {
    const env = makeEnv();
    const res = await whim('/image.png', {}, env);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('content-type'), 'image/png');
    const bytes = new Uint8Array(await res.arrayBuffer());
    assert.deepEqual([...bytes.subarray(0, 8)], PNG_SIGNATURE);
    assert.equal(env.LOG.map.size, 0);
  });

  test('/mcp is handled by the OAuth layer', async () => {
    // With no OAuth secrets the host fails closed with 503, which proves the request reached
    // the OAuth path and not the plain 404. oauth.test.js covers it with secrets.
    const res = await whim('/mcp', { method: 'POST', body: '{}', headers: { 'content-type': 'application/json' } });
    assert.equal(res.status, 503);
  });
});

describe('collected cards from the CARDS store', () => {
  const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xdb, 1, 2, 3]);
  const cards = (map) => ({ async get(key, type) { assert.equal(type, 'arrayBuffer'); return map[key] ? map[key].buffer.slice(0) : null; } });

  test('a stored card is served with a year\'s cache; any other path falls through', async () => {
    const env = makeEnv({ CARDS: cards({ 'card/sfc0123456789-89abcdef': JPEG }) });
    const res = await call(env, '/cards/c/sfc0123456789-89abcdef.jpg', {}, WHIM_ORIGIN);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('content-type'), 'image/jpeg');
    assert.match(res.headers.get('cache-control'), /max-age=31536000, immutable/);
    assert.deepEqual(new Uint8Array(await res.arrayBuffer()), JPEG);
    // A miss falls through to the host's normal handling (503 here, with no OAuth secrets).
    for (const path of ['/cards/c/sfc0123456789-00000000.jpg', '/cards/c/SFC-89abcdef.jpg']) {
      const miss = await call(env, path, {}, WHIM_ORIGIN);
      assert.notEqual(miss.status, 200);
      assert.notEqual(miss.headers.get('content-type'), 'image/jpeg');
    }
    assert.equal((await call(env, '/cards/c/sfc0123456789-89abcdef.jpg', { method: 'POST' }, WHIM_ORIGIN)).status, 405);
  });
});

describe('the Worker entry module', () => {
  // workerd takes only handlers, classes and functions as named exports. A string or a number stops `wrangler dev`.
  test('exports functions and the default handler only', () => {
    for (const [name, value] of Object.entries(entryModule)) {
      if (name === 'default') assert.equal(typeof value.fetch, 'function');
      else assert.equal(typeof value, 'function', `${name} is a ${typeof value}`);
    }
  });
});
