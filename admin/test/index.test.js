import { test, describe, before } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPair, exportJWK, createLocalJWKSet, SignJWT, base64url } from 'jose';
import worker from '../src/index.js';
import { handle, remoteKeySet, parseEmails, CSP, NOT_CONFIGURED_TEXT } from '../src/auth.js';

const TEAM = 'https://whim-test.cloudflareaccess.com';
const AUD = 'aud-tag-0123456789abcdef';
const URL_ = 'https://admin.whim.finlaycrasnier.com/';
const ASSET_BODY = '<!doctype html><title>Whim admin</title>';

const REQUIRED_HEADERS = {
  'x-robots-tag': 'noindex, nofollow',
  'x-frame-options': 'DENY',
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'cache-control': 'no-store',
  'content-security-policy': CSP,
};

let keys; // { privateKey, publicKey, getKey }
let otherKeys;

before(async () => {
  const pair = await generateKeyPair('RS256', { extractable: true });
  const jwk = await exportJWK(pair.publicKey);
  jwk.kid = 'k1';
  jwk.alg = 'RS256';
  keys = { ...pair, getKey: createLocalJWKSet({ keys: [jwk] }) };
  otherKeys = await generateKeyPair('RS256');
});

// A fake ASSETS binding that records calls and returns a response with immutable-looking headers.
function fakeAssets() {
  const calls = [];
  return {
    calls,
    async fetch(request) {
      calls.push(request);
      return new Response(request.method === 'HEAD' ? null : ASSET_BODY, {
        status: 200,
        headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'public, max-age=3600' },
      });
    },
  };
}

function makeEnv(over = {}) {
  return { TEAM_DOMAIN: TEAM, POLICY_AUD: AUD, ADMIN_EMAILS: 'admin@example.com, Second@Example.org', ASSETS: fakeAssets(), ...over };
}

// Captures log lines so tests can check what was logged.
function makeLog() {
  const lines = [];
  return { lines, warn: (...a) => lines.push(['warn', a.join(' ')]), error: (...a) => lines.push(['error', a.join(' ')]) };
}

async function sign(claims = {}, opts = {}) {
  const {
    key = keys.privateKey,
    alg = 'RS256',
    kid = 'k1',
    iss = TEAM,
    aud = AUD,
    exp = '5m',
  } = opts;
  let jwt = new SignJWT({ email: 'admin@example.com', ...claims })
    .setProtectedHeader({ alg, kid })
    .setIssuedAt()
    .setIssuer(iss)
    .setAudience(aud);
  if (exp !== null) jwt = jwt.setExpirationTime(exp);
  return jwt.sign(key);
}

function req(token, init = {}) {
  const headers = new Headers(init.headers);
  if (token) headers.set('cf-access-jwt-assertion', token);
  return new Request(URL_, { method: init.method || 'GET', headers });
}

async function run(request, env, log = makeLog()) {
  const res = await handle(request, env, { getKey: keys.getKey, log });
  return { res, log, body: await res.text() };
}

function assertRefusal(res, status) {
  assert.equal(res.status, status);
  assert.match(res.headers.get('content-type'), /^text\/plain/);
  assert.equal(res.headers.get('cache-control'), 'no-store');
  assert.equal(res.headers.get('x-robots-tag'), 'noindex, nofollow');
}

describe('settings', () => {
  for (const name of ['TEAM_DOMAIN', 'POLICY_AUD', 'ADMIN_EMAILS']) {
    for (const [label, value] of [['missing', undefined], ['empty', ''], ['blank', '   ']]) {
      test(`${name} ${label} gives 503 and serves nothing`, async () => {
        const env = makeEnv({ [name]: value });
        const { res, body } = await run(req(await sign()), env);
        assertRefusal(res, 503);
        assert.equal(body, NOT_CONFIGURED_TEXT);
        assert.equal(env.ASSETS.calls.length, 0);
      });
    }
  }

  for (const bad of [
    'whim-test.cloudflareaccess.com',
    'http://whim-test.cloudflareaccess.com',
    'https://whim-test.cloudflareaccess.com/',
    'https://evil.example.com',
    'https://whim-test.cloudflareaccess.com.evil.com',
    'https://Whim-Test.cloudflareaccess.com',
    'https://a.b.cloudflareaccess.com',
  ]) {
    test(`malformed TEAM_DOMAIN ${JSON.stringify(bad)} gives 503`, async () => {
      const env = makeEnv({ TEAM_DOMAIN: bad });
      const { res, body } = await run(req(await sign({}, { iss: bad })), env);
      assertRefusal(res, 503);
      assert.equal(body, NOT_CONFIGURED_TEXT);
      assert.equal(env.ASSETS.calls.length, 0);
    });
  }

  test('an allow list with a malformed entry gives 503', async () => {
    const env = makeEnv({ ADMIN_EMAILS: 'admin@example.com, not-an-email' });
    const { res } = await run(req(await sign()), env);
    assertRefusal(res, 503);
    assert.equal(env.ASSETS.calls.length, 0);
  });

  test('an allow list of only commas gives 503', async () => {
    const env = makeEnv({ ADMIN_EMAILS: ' , ,' });
    const { res } = await run(req(await sign()), env);
    assertRefusal(res, 503);
  });

  test('parseEmails lower-cases and trims', () => {
    assert.deepEqual([...parseEmails(' A@B.com ,c@d.org,')], ['a@b.com', 'c@d.org']);
  });

  test('settings are checked before the token', async () => {
    const env = makeEnv({ POLICY_AUD: '' });
    const { res } = await run(req(null), env);
    assertRefusal(res, 503);
  });
});

describe('method', () => {
  for (const method of ['POST', 'PUT', 'DELETE', 'PATCH', 'OPTIONS']) {
    test(`${method} gives 405`, async () => {
      const env = makeEnv();
      const { res } = await run(req(await sign(), { method }), env);
      assertRefusal(res, 405);
      assert.equal(res.headers.get('allow'), 'GET, HEAD');
      assert.equal(env.ASSETS.calls.length, 0);
    });
  }
});

describe('token', () => {
  async function expect403(token, extra) {
    const env = makeEnv(extra);
    const log = makeLog();
    const { res, body } = await run(req(token), env, log);
    assertRefusal(res, 403);
    assert.equal(body, 'Forbidden.');
    assert.equal(env.ASSETS.calls.length, 0, 'ASSETS must not be called on a refusal');
    // Logs never carry the token or any part of it.
    if (token) {
      for (const [, line] of log.lines) {
        for (const part of token.split('.')) if (part) assert.ok(!line.includes(part), 'log contains part of the token');
      }
    }
    return { res, log };
  }

  test('no token gives 403', async () => {
    await expect403(null);
  });

  test('token in a cookie only gives 403', async () => {
    const env = makeEnv();
    const request = new Request(URL_, { headers: { cookie: `CF_Authorization=${await sign()}` } });
    const { res } = await run(request, env);
    assertRefusal(res, 403);
    assert.equal(env.ASSETS.calls.length, 0);
  });

  test('token signed by a different key gives 403', async () => {
    await expect403(await sign({}, { key: otherKeys.privateKey }));
  });

  test('token with an unknown key id gives 403', async () => {
    await expect403(await sign({}, { key: otherKeys.privateKey, kid: 'k2' }));
  });

  test('wrong audience gives 403', async () => {
    await expect403(await sign({}, { aud: 'some-other-app' }));
  });

  test('wrong issuer gives 403', async () => {
    await expect403(await sign({}, { iss: 'https://other-team.cloudflareaccess.com' }));
  });

  test('expired token gives 403', async () => {
    await expect403(await sign({}, { exp: Math.floor(Date.now() / 1000) - 60 }));
  });

  test('token with no expiry gives 403', async () => {
    await expect403(await sign({}, { exp: null }));
  });

  test('token not yet valid gives 403', async () => {
    await expect403(await sign({ nbf: Math.floor(Date.now() / 1000) + 3600 }));
  });

  test('HS256 token gives 403', async () => {
    const secret = new TextEncoder().encode('0123456789abcdef0123456789abcdef');
    await expect403(await sign({}, { key: secret, alg: 'HS256' }));
  });

  test('HS256 token keyed with the public key bytes gives 403', async () => {
    const jwk = await exportJWK(keys.publicKey);
    await expect403(await sign({}, { key: new TextEncoder().encode(JSON.stringify(jwk)), alg: 'HS256' }));
  });

  test('RS384 token signed by the right key gives 403 (only RS256 allowed)', async () => {
    const pair = await generateKeyPair('RS384', { extractable: true });
    const jwk = { ...(await exportJWK(pair.publicKey)), kid: 'k1' };
    const env = makeEnv();
    const token = await sign({}, { key: pair.privateKey, alg: 'RS384' });
    const res = await handle(req(token), env, { getKey: createLocalJWKSet({ keys: [jwk] }), log: makeLog() });
    assertRefusal(res, 403);
    assert.equal(env.ASSETS.calls.length, 0);
  });

  test('unsigned (alg none) token gives 403', async () => {
    const enc = (o) => base64url.encode(JSON.stringify(o));
    const now = Math.floor(Date.now() / 1000);
    const token = `${enc({ alg: 'none', kid: 'k1' })}.${enc({ iss: TEAM, aud: AUD, exp: now + 300, iat: now, email: 'admin@example.com' })}.`;
    await expect403(token);
  });

  test('malformed token gives 403', async () => {
    await expect403('not-a-jwt');
  });

  test('a valid token with its signature altered gives 403', async () => {
    const token = await sign();
    const [h, p, s] = token.split('.');
    await expect403(`${h}.${p}.${s.slice(0, -4)}AAAA`);
  });

  test('an oversized token gives 403', async () => {
    await expect403('a'.repeat(9000));
  });
});

describe('allow list', () => {
  test('valid token whose email is not on the list gives 403 and does not log the email or list', async () => {
    const { log } = await (async () => {
      const env = makeEnv();
      const log = makeLog();
      const { res } = await run(req(await sign({ email: 'intruder@example.com' })), env, log);
      assertRefusal(res, 403);
      assert.equal(env.ASSETS.calls.length, 0);
      return { log };
    })();
    for (const [level, line] of log.lines) {
      assert.equal(level, 'warn');
      assert.ok(!line.includes('intruder@example.com'));
      assert.ok(!line.includes('admin@example.com'));
    }
  });

  test('valid token with no email claim gives 403', async () => {
    const env = makeEnv();
    const { res } = await run(req(await sign({ email: undefined })), env);
    assertRefusal(res, 403);
    assert.equal(env.ASSETS.calls.length, 0);
  });

  test('valid token with a non-string email gives 403', async () => {
    const env = makeEnv();
    const { res } = await run(req(await sign({ email: ['admin@example.com'] })), env);
    assertRefusal(res, 403);
  });

  test('an email that only contains an allowed address gives 403', async () => {
    const env = makeEnv();
    const { res } = await run(req(await sign({ email: 'xadmin@example.com' })), env);
    assertRefusal(res, 403);
  });
});

describe('success', () => {
  test('allowed email in different letter case gives 200 with the asset and every header', async () => {
    const env = makeEnv();
    const log = makeLog();
    const { res, body } = await run(req(await sign({ email: '  SECOND@example.ORG ' })), env, log);
    assert.equal(res.status, 200);
    assert.equal(body, ASSET_BODY);
    assert.equal(env.ASSETS.calls.length, 1);
    assert.equal(res.headers.get('content-type'), 'text/html; charset=utf-8');
    for (const [name, value] of Object.entries(REQUIRED_HEADERS)) assert.equal(res.headers.get(name), value, name);
    assert.equal(log.lines.length, 0);
  });

  test('HEAD is allowed', async () => {
    const env = makeEnv();
    const { res, body } = await run(req(await sign(), { method: 'HEAD' }), env);
    assert.equal(res.status, 200);
    assert.equal(body, '');
    assert.equal(env.ASSETS.calls.length, 1);
    assert.equal(res.headers.get('cache-control'), 'no-store');
  });

  test('headers are set on asset error responses too', async () => {
    const env = makeEnv({ ASSETS: { fetch: async () => new Response('Not found', { status: 404 }) } });
    const { res } = await run(req(await sign()), env);
    assert.equal(res.status, 404);
    for (const [name, value] of Object.entries(REQUIRED_HEADERS)) assert.equal(res.headers.get(name), value, name);
  });
});

describe('default export', () => {
  test('fetch with no settings gives 503 without calling ASSETS', async () => {
    const assets = fakeAssets();
    const warn = console.warn;
    console.warn = () => {};
    try {
      const res = await worker.fetch(new Request(URL_), { ASSETS: assets }, {});
      assertRefusal(res, 503);
      assert.equal(await res.text(), NOT_CONFIGURED_TEXT);
      assert.equal(assets.calls.length, 0);
    } finally {
      console.warn = warn;
    }
  });

  test('fetch with no env at all gives 503', async () => {
    const warn = console.warn;
    console.warn = () => {};
    try {
      const res = await worker.fetch(new Request(URL_), null, {});
      assertRefusal(res, 503);
    } finally {
      console.warn = warn;
    }
  });

  test('fetch gives 500 and a plain refusal when the handler throws', async () => {
    const error = console.error;
    console.error = () => {};
    try {
      const env = makeEnv();
      // A request whose headers throw stands in for any unexpected error inside the handler.
      const broken = { method: 'GET', headers: { get() { throw new Error('boom'); } } };
      const res = await worker.fetch(broken, env, {});
      assertRefusal(res, 500);
      assert.equal(await res.text(), 'Server error.');
    } finally {
      console.error = error;
    }
  });

  test('the remote key set is cached per team domain', () => {
    const a = remoteKeySet(TEAM);
    const b = remoteKeySet(TEAM);
    const c = remoteKeySet('https://other.cloudflareaccess.com');
    assert.equal(typeof a, 'function');
    assert.equal(a, b);
    assert.notEqual(a, c);
  });
});

describe('Worker entry module', () => {
  test('exports only the default handler, so workerd can load it', async () => {
    const entry = await import('../src/index.js');
    assert.deepEqual(Object.keys(entry), ['default']);
    assert.equal(typeof entry.default.fetch, 'function');
  });
});

// ---------- the activity log at /log ----------

const ADMIN_ORIGIN = 'https://admin.whim.finlaycrasnier.com';
const LOG_BASE = Date.UTC(2026, 10, 1);

// A fake KV store with list (with cursors) and get. It counts every call, put and delete included,
// so a test can show that the admin Worker never writes or deletes.
function fakeLogKV(initial = []) {
  const map = new Map(initial);
  const calls = { list: 0, get: 0, put: 0, delete: 0 };
  return {
    map,
    calls,
    async list({ prefix = '', limit = 1000, cursor } = {}) {
      calls.list++;
      const names = [...map.keys()].filter((k) => k.startsWith(prefix)).sort();
      const start = cursor ? Number(cursor) : 0;
      const page = names.slice(start, start + limit);
      const end = start + page.length;
      return end < names.length
        ? { keys: page.map((name) => ({ name })), list_complete: false, cursor: String(end) }
        : { keys: page.map((name) => ({ name })), list_complete: true };
    },
    async get(key) {
      calls.get++;
      return map.has(key) ? map.get(key) : null;
    },
    async put() {
      calls.put++;
    },
    async delete() {
      calls.delete++;
    },
  };
}

// One stored entry in the connector's format: key log:<ISO time>:<8 hex>, JSON value.
function logEntry(i, over = {}) {
  const ts = new Date(LOG_BASE + i * 1000).toISOString();
  const entry = { ts, kind: 'view', method: 'POST', route: '/mcp', data: { i, source: 'mcp' }, userAgent: 'Muse/1', ...over };
  return [`log:${ts}:${String(i % 100).padStart(8, '0')}`, JSON.stringify(entry)];
}

function logEntries(n) {
  return Array.from({ length: n }, (_, i) => logEntry(i));
}

function logReq(path, token, init = {}) {
  const headers = new Headers(init.headers);
  if (token) headers.set('cf-access-jwt-assertion', token);
  return new Request(ADMIN_ORIGIN + path, { method: init.method || 'GET', headers });
}

function assertNoWrites(kv) {
  assert.equal(kv.calls.put, 0, 'put must never be called');
  assert.equal(kv.calls.delete, 0, 'delete must never be called');
}

function assertUntouched(kv) {
  assert.deepEqual(kv.calls, { list: 0, get: 0, put: 0, delete: 0 });
}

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

describe('log page: sign-in checks come first', () => {
  for (const path of ['/log', '/log/', '/log?format=json']) {
    test(`${path} with no token gives 403 and reads nothing`, async () => {
      const env = makeEnv({ LOG: fakeLogKV(logEntries(3)) });
      const { res, body } = await run(logReq(path, null), env);
      assertRefusal(res, 403);
      assert.equal(body, 'Forbidden.');
      assertUntouched(env.LOG);
    });
  }

  test('/log with a token for an email off the list gives 403 and reads nothing', async () => {
    const env = makeEnv({ LOG: fakeLogKV(logEntries(3)) });
    const { res, body } = await run(logReq('/log', await sign({ email: 'intruder@example.com' })), env);
    assertRefusal(res, 403);
    assert.equal(body, 'Forbidden.');
    assertUntouched(env.LOG);
  });

  test('/log with a token signed by another key gives 403 and reads nothing', async () => {
    const env = makeEnv({ LOG: fakeLogKV(logEntries(3)) });
    const { res } = await run(logReq('/log?format=json', await sign({}, { key: otherKeys.privateKey })), env);
    assertRefusal(res, 403);
    assertUntouched(env.LOG);
  });

  for (const name of ['TEAM_DOMAIN', 'POLICY_AUD', 'ADMIN_EMAILS']) {
    test(`/log with ${name} missing gives 503 and reads nothing`, async () => {
      const env = makeEnv({ [name]: undefined, LOG: fakeLogKV(logEntries(3)) });
      const { res, body } = await run(logReq('/log', await sign()), env);
      assertRefusal(res, 503);
      assert.equal(body, NOT_CONFIGURED_TEXT);
      assertUntouched(env.LOG);
    });
  }

  test('POST on /log gives 405 and reads nothing', async () => {
    const env = makeEnv({ LOG: fakeLogKV(logEntries(3)) });
    const { res } = await run(logReq('/log', await sign(), { method: 'POST' }), env);
    assertRefusal(res, 405);
    assertUntouched(env.LOG);
  });

  test('a missing LOG binding still gives 403 to a request with no token', async () => {
    const env = makeEnv();
    const { res } = await run(logReq('/log', null), env);
    assertRefusal(res, 403);
  });
});

describe('log page: content', () => {
  test('lists entries newest first as HTML with every admin page header, and never writes', async () => {
    const env = makeEnv({ LOG: fakeLogKV([logEntry(1, { kind: 'view' }), logEntry(2, { kind: 'reply' }), logEntry(3, { kind: 'feedback' })]) });
    const log = makeLog();
    const { res, body } = await run(logReq('/log', await sign()), env, log);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('content-type'), 'text/html; charset=utf-8');
    for (const [name, value] of Object.entries(REQUIRED_HEADERS)) assert.equal(res.headers.get(name), value, name);
    assert.equal(env.ASSETS.calls.length, 0, 'the log does not come from ASSETS');
    const iFeedback = body.indexOf('<td>feedback</td>');
    const iReply = body.indexOf('<td>reply</td>');
    const iView = body.indexOf('<td>view</td>');
    assert.ok(iFeedback > 0 && iReply > iFeedback && iView > iReply, 'newest first');
    assert.match(body, /3 entries, newest first \(at most 200\)/);
    assertNoWrites(env.LOG);
    assert.equal(log.lines.length, 0);
  });

  test('the page loads nothing from outside: no script, no external link, image or font', async () => {
    const env = makeEnv({ LOG: fakeLogKV(logEntries(2)) });
    const { body } = await run(logReq('/log', await sign()), env);
    assert.ok(!/<script/i.test(body));
    assert.ok(!/<link/i.test(body));
    assert.ok(!/<img/i.test(body));
    assert.ok(!/https?:\/\//i.test(body), 'no absolute URL');
  });

  test('a trailing slash works', async () => {
    const env = makeEnv({ LOG: fakeLogKV(logEntries(2)) });
    const { res, body } = await run(logReq('/log/', await sign()), env);
    assert.equal(res.status, 200);
    assert.match(body, /<h1>Whim log<\/h1>/);
    assertNoWrites(env.LOG);
  });

  test('escapes HTML special characters from every entry field', async () => {
    const hostile = '"><script>alert(1)</script><img src=x onerror=alert(2)>';
    const env = makeEnv({
      LOG: fakeLogKV([
        logEntry(1, { kind: hostile, method: hostile, route: hostile, ts: hostile, userAgent: hostile, data: { comment: hostile } }),
      ]),
    });
    const { res, body } = await run(logReq('/log', await sign()), env);
    assert.equal(res.status, 200);
    assert.ok(!body.includes('<script'), 'no raw script tag');
    assert.ok(!body.includes('<img'), 'no raw img tag');
    assert.ok(!body.includes('"><'), 'no attribute break-out');
    assert.ok(body.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
    assert.ok(body.includes('&quot;&gt;&lt;script&gt;'));
  });

  test('shows at most 200 entries, newest first', async () => {
    const env = makeEnv({ LOG: fakeLogKV(logEntries(250)) });
    const { res, body } = await run(logReq('/log?format=json', await sign()), env);
    assert.equal(res.status, 200);
    const { entries } = JSON.parse(body);
    assert.equal(entries.length, 200);
    assert.equal(entries[0].data.i, 249);
    assert.equal(entries[199].data.i, 50);
    for (let j = 1; j < entries.length; j++) assert.ok(entries[j - 1].ts > entries[j].ts);
    assert.equal(env.LOG.calls.get, 200, 'reads only the entries it shows');
    const html = await run(logReq('/log', await sign()), env);
    assert.equal((html.body.match(/<tr><td>/g) || []).length, 200);
    assertNoWrites(env.LOG);
  });

  test('reads keys across list pages and stops after 20 pages', async () => {
    // 2,500 keys span three list pages of 1000.
    const env = makeEnv({ LOG: fakeLogKV(logEntries(2500)) });
    const { body } = await run(logReq('/log?format=json', await sign()), env);
    assert.equal(env.LOG.calls.list, 3);
    assert.equal(JSON.parse(body).entries[0].data.i, 2499);

    // A store that always says there is more: the view stops after 20 list calls.
    const endless = fakeLogKV();
    endless.list = async () => {
      endless.calls.list++;
      return { keys: [], list_complete: false, cursor: 'more' };
    };
    const env2 = makeEnv({ LOG: endless });
    const { res } = await run(logReq('/log?format=json', await sign()), env2);
    assert.equal(res.status, 200);
    assert.equal(endless.calls.list, 20);
  });

  test('skips a corrupt entry, a deleted entry and a value that is not an object', async () => {
    const kv = fakeLogKV([
      logEntry(1, { kind: 'reply' }),
      ['log:9999-corrupt:00000000', '{not json'],
      ['log:9999-null:00000000', 'null'],
      ['log:9999-number:00000000', '5'],
      ['log:9999-list:00000000', '[1,2]'],
      ['log:9999-gone:00000000', 'x'],
    ]);
    const get = kv.get.bind(kv);
    kv.get = async (k) => (k.includes('gone') ? null : get(k));
    const env = makeEnv({ LOG: kv });
    for (const path of ['/log?format=json', '/log']) {
      const { res, body } = await run(logReq(path, await sign()), env);
      assert.equal(res.status, 200, path);
      if (path.includes('json')) assert.deepEqual(JSON.parse(body).entries.map((e) => e.kind), ['reply']);
      else assert.match(body, /1 entry, newest first/);
    }
  });

  test('?format=json returns the entries as JSON, newest first, with the admin page headers', async () => {
    const env = makeEnv({ LOG: fakeLogKV([logEntry(1, { kind: 'view' }), logEntry(2, { kind: 'reply' })]) });
    const { res, body } = await run(logReq('/log?format=json', await sign()), env);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('content-type'), 'application/json; charset=utf-8');
    for (const [name, value] of Object.entries(REQUIRED_HEADERS)) assert.equal(res.headers.get(name), value, name);
    const { entries } = JSON.parse(body);
    assert.deepEqual(entries.map((e) => e.kind), ['reply', 'view']);
    assert.deepEqual(Object.keys(entries[0]), ['ts', 'kind', 'method', 'route', 'data', 'userAgent']);
    assertNoWrites(env.LOG);
  });

  test('HEAD gives 200 with no body', async () => {
    const env = makeEnv({ LOG: fakeLogKV(logEntries(3)) });
    for (const path of ['/log', '/log?format=json']) {
      const { res, body } = await run(logReq(path, await sign(), { method: 'HEAD' }), env);
      assert.equal(res.status, 200, path);
      assert.equal(body, '', path);
      assert.equal(res.headers.get('cache-control'), 'no-store');
    }
    assertNoWrites(env.LOG);
  });

  test('an empty store gives an empty table', async () => {
    const env = makeEnv({ LOG: fakeLogKV() });
    const { res, body } = await run(logReq('/log', await sign()), env);
    assert.equal(res.status, 200);
    assert.match(body, /0 entries/);
  });
});

describe('log page: failures', () => {
  test('a missing LOG binding gives a plain 500 after the checks pass', async () => {
    const env = makeEnv();
    for (const method of ['GET', 'HEAD']) {
      for (const path of ['/log', '/log?format=json']) {
        const { res, body } = await run(logReq(path, await sign(), { method }), env);
        assertRefusal(res, 500);
        assert.equal(body, method === 'HEAD' ? '' : 'Log storage is not configured.');
      }
    }
    assert.equal(env.ASSETS.calls.length, 0);
  });

  for (const broken of ['list', 'get']) {
    test(`a failing KV ${broken} gives a plain 500 with no details in the body or the log`, async () => {
      const kv = fakeLogKV(logEntries(3));
      kv[broken] = async () => {
        throw new Error('boom secret-detail');
      };
      const env = makeEnv({ LOG: kv });
      const log = makeLog();
      const { res, body } = await run(logReq('/log', await sign()), env, log);
      assertRefusal(res, 500);
      assert.equal(body, 'Server error.');
      for (const [, line] of log.lines) assert.ok(!line.includes('secret-detail'), line);
      assert.ok(log.lines.some(([level]) => level === 'error'));
      assertNoWrites(kv);
    });
  }
});

describe('log page: other paths', () => {
  for (const path of ['/', '/data.json', '/logs', '/log/extra', '/LOG', '/log.html', '/x/log']) {
    test(`${path} still serves the asset and reads nothing from the log`, async () => {
      const env = makeEnv({ LOG: fakeLogKV(logEntries(3)) });
      const { res, body } = await run(logReq(path, await sign()), env);
      assert.equal(res.status, 200);
      assert.equal(body, ASSET_BODY);
      assert.equal(env.ASSETS.calls.length, 1);
      for (const [name, value] of Object.entries(REQUIRED_HEADERS)) assert.equal(res.headers.get(name), value, name);
      assertUntouched(env.LOG);
    });
  }
});

describe('wrangler.jsonc', () => {
  test('binds LOG to the same namespace the connector writes to, and keeps the custom domain only', async () => {
    const { readFile } = await import('node:fs/promises');
    const admin = parseJsonc(await readFile(new URL('../wrangler.jsonc', import.meta.url), 'utf8'));
    const connector = parseJsonc(await readFile(new URL('../../worker/wrangler.jsonc', import.meta.url), 'utf8'));
    const adminLog = admin.kv_namespaces.filter((n) => n.binding === 'LOG');
    const connectorLog = connector.kv_namespaces.filter((n) => n.binding === 'LOG');
    assert.equal(adminLog.length, 1);
    assert.equal(connectorLog.length, 1);
    assert.equal(adminLog[0].id, connectorLog[0].id);
    assert.deepEqual(admin.kv_namespaces.map((n) => n.binding), ['LOG']);
    assert.deepEqual(admin.routes, [{ pattern: 'admin.whim.finlaycrasnier.com', custom_domain: true }]);
    assert.equal(admin.workers_dev, false);
    assert.equal(admin.assets.run_worker_first, true);
  });
});
