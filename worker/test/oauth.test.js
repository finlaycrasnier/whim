// Tests for whim.finlaycrasnier.com: Google sign-in through @cloudflare/workers-oauth-provider,
// the protected MCP endpoint and the public pages. Google is mocked by replacing fetch.
import { test, describe, mock, beforeEach, afterEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { createHash } from 'node:crypto';

// The provider imports `cloudflare:workers`, which exists only in the Workers runtime.
// index.js loads the provider lazily, so registering a stub here, before the first
// request to the OAuth host, is early enough.
registerHooks({
  resolve(specifier, context, next) {
    if (specifier === 'cloudflare:workers')
      return { url: 'data:text/javascript,export class WorkerEntrypoint {}', shortCircuit: true };
    return next(specifier, context);
  },
});

const { default: worker, escapeHtml, brandPageHtml } = await import('../src/index.js');
const { CARD_PNGS } = await import('../src/card-assets.js');
const { FakeD1 } = await import('./support/fake-d1.js');
const { addActivity } = await import('./support/activities.js');
const { OAUTH_ORIGIN, MCP_RESOURCE, CALLBACK_URL, GOOGLE_TOKEN_URL, GOOGLE_SCOPES, USER_KEY_PREFIX, SUB_KEY_PREFIX, USER_ID_RE, checkIdToken, consentPageHtml,
  REFRESH_TOKEN_IDLE_TTL_SECONDS, REFRESH_TOKEN_TTL_SECONDS, CLIENT_REGISTRATION_TTL_SECONDS, agentName, agentFromClientId, agentForCall } =
  await import('../src/oauth.js');

// The test value the old admin key had. The connector no longer reads WHIM_KEY.
const OLD_KEY = '0123456789abcdef0123456789abcdef';
const CLIENT_ID = 'test-client.apps.googleusercontent.com';
const CLIENT_SECRET = 'test-google-secret-value';
const COOKIE_KEY = 'k'.repeat(40);
const SUB = '109876543210987654321';
const EMAIL = 'person@example.com';
const CLIENT_REDIRECT = 'https://client.example/callback';
const SITE_CSP =
  "default-src 'none'; img-src 'self'; font-src 'self'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'";
const CONSENT_CSP =
  "default-src 'none'; img-src 'self'; font-src 'self'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'";

// KV with expiry (on the mocked clock), list cursors and key metadata.
class FakeKV {
  constructor() {
    this.map = new Map();
  }
  live(key) {
    const e = this.map.get(key);
    if (!e) return null;
    if (e.expiresAt !== undefined && e.expiresAt <= Date.now()) {
      this.map.delete(key);
      return null;
    }
    return e;
  }
  async put(key, value, opts = {}) {
    let expiresAt;
    if (opts.expirationTtl) expiresAt = Date.now() + opts.expirationTtl * 1000;
    if (opts.expiration) expiresAt = opts.expiration * 1000;
    this.map.set(key, { value: String(value), expiresAt, metadata: opts.metadata });
  }
  async get(key, opts) {
    const e = this.live(key);
    if (!e) return null;
    const type = typeof opts === 'string' ? opts : opts && opts.type;
    return type === 'json' ? JSON.parse(e.value) : e.value;
  }
  async delete(key) {
    this.map.delete(key);
  }
  async list({ prefix = '', limit = 1000, cursor } = {}) {
    const names = [...this.map.keys()].filter((k) => k.startsWith(prefix) && this.live(k)).sort();
    const start = cursor ? Number(cursor) : 0;
    const page = names.slice(start, start + limit);
    const done = start + limit >= names.length;
    return {
      keys: page.map((name) => ({ name, metadata: this.map.get(name).metadata })),
      list_complete: done,
      ...(done ? {} : { cursor: String(start + limit) }),
    };
  }
  values() {
    return [...this.map.values()].map((e) => e.value);
  }
}

const plainEnv = (o = {}) => ({
  LOG: new FakeKV(),
  OAUTH_KV: new FakeKV(),
  GOOGLE_CLIENT_ID: CLIENT_ID,
  GOOGLE_CLIENT_SECRET: CLIENT_SECRET,
  COOKIE_ENCRYPTION_KEY: COOKIE_KEY,
  ...o,
});

// Every env in this file records any read of WHIM_KEY. The after() hook below fails the file if one happened.
// The OAuth flow, the MCP calls and the fail-closed paths all run with these envs.
const whimKeyReads = [];
const makeEnv = (o = {}) =>
  new Proxy(plainEnv(o), {
    get(target, prop, receiver) {
      if (prop === 'WHIM_KEY') whimKeyReads.push(new Error('WHIM_KEY read').stack);
      return Reflect.get(target, prop, receiver);
    },
  });
after(() => {
  assert.deepEqual(whimKeyReads, [], 'no code path may read WHIM_KEY');
});

// A browser: keeps cookies across requests.
class Browser {
  constructor(env) {
    this.env = env;
    this.cookies = new Map();
  }
  async fetch(url, init = {}) {
    const headers = new Headers(init.headers);
    if (this.cookies.size > 0) headers.set('cookie', [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; '));
    const res = await worker.fetch(new Request(url, { ...init, headers }), this.env, { waitUntil() {} });
    for (const c of res.headers.getSetCookie()) {
      const [pair, ...attrs] = c.split(';');
      const i = pair.indexOf('=');
      const name = pair.slice(0, i).trim();
      if (attrs.some((a) => a.trim().toLowerCase() === 'max-age=0')) this.cookies.delete(name);
      else this.cookies.set(name, pair.slice(i + 1).trim());
    }
    return res;
  }
}

const b64url = (bytes) => Buffer.from(bytes).toString('base64url');
const jsonB64 = (obj) => b64url(Buffer.from(JSON.stringify(obj)));
async function s256(v) {
  return b64url(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(v))));
}

function idToken(claims) {
  return `${jsonB64({ alg: 'RS256', kid: 'test' })}.${jsonB64(claims)}.${b64url(Buffer.from('sig'))}`;
}

function goodClaims(nonce, o = {}) {
  const now = Math.floor(Date.now() / 1000);
  return {
    iss: 'https://accounts.google.com',
    aud: CLIENT_ID,
    azp: CLIENT_ID,
    sub: SUB,
    email: EMAIL,
    email_verified: true,
    name: 'Test Person',
    iat: now,
    exp: now + 3600,
    nonce,
    ...o,
  };
}

// Replace fetch with a fake Google token endpoint. `claims(nonce)` builds the ID token.
function mockGoogle(claims = (nonce) => goodClaims(nonce), state = {}) {
  state.calls = [];
  mock.method(globalThis, 'fetch', async (url, init) => {
    assert.equal(String(url), GOOGLE_TOKEN_URL, 'only the Google token endpoint is fetched');
    const body = new URLSearchParams(String(init.body));
    state.calls.push(body);
    const nonce = state.nonce;
    if (body.get('code') !== 'google-code') return new Response('{"error":"invalid_grant"}', { status: 400 });
    if ((await s256(body.get('code_verifier'))) !== state.challenge)
      return new Response('{"error":"invalid_grant"}', { status: 400 });
    return Response.json({ access_token: 'google-access-token', id_token: idToken(claims(nonce)), token_type: 'Bearer' });
  });
  return state;
}

async function register(env, o = {}) {
  const res = await worker.fetch(
    new Request(`${OAUTH_ORIGIN}/register`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        client_name: 'Muse <b>bold</b>',
        redirect_uris: [CLIENT_REDIRECT],
        token_endpoint_auth_method: 'none',
        grant_types: ['authorization_code', 'refresh_token'],
        response_types: ['code'],
        ...o,
      }),
    }),
    env,
    { waitUntil() {} },
  );
  return res;
}

async function authorizeUrl(clientId, o = {}) {
  const verifier = o.verifier ?? 'v'.repeat(50);
  const p = new URLSearchParams({
    response_type: 'code',
    client_id: clientId,
    redirect_uri: o.redirectUri ?? CLIENT_REDIRECT,
    state: 'client-state-123',
    code_challenge: await s256(verifier),
    code_challenge_method: 'S256',
    scope: o.scope ?? 'whim',
    resource: MCP_RESOURCE,
  });
  return { url: `${OAUTH_ORIGIN}/authorize?${p}`, verifier };
}

const handleFrom = (html) => /name="handle" value="([^"]+)"/.exec(html)[1];

function allow(browser, handle, decision = 'allow', headers = {}) {
  return browser.fetch(`${OAUTH_ORIGIN}/authorize`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', 'sec-fetch-site': 'same-origin', ...headers },
    body: new URLSearchParams({ handle, decision }).toString(),
  });
}

// Run the flow up to the redirect to Google. Returns the Google URL and the PKCE verifier.
// o.client: fields of the client's registration (register).
async function toGoogle(env, browser, google, o = {}) {
  const reg = await register(env, o.client ?? {});
  assert.equal(reg.status, 201);
  const { client_id: clientId } = await reg.json();
  const { url, verifier } = await authorizeUrl(clientId, o);
  const page = await browser.fetch(url);
  assert.equal(page.status, 200);
  const res = await allow(browser, handleFrom(await page.text()));
  assert.equal(res.status, 302);
  const g = new URL(res.headers.get('location'));
  if (google) {
    google.nonce = g.searchParams.get('nonce');
    google.challenge = g.searchParams.get('code_challenge');
  }
  return { clientId, verifier, google: g };
}

// o.scope: the scope the client asks for (default whim, as Muse asks).
async function fullFlow(env, browser, google, o = {}) {
  const start = await toGoogle(env, browser, google, o);
  const state = start.google.searchParams.get('state');
  const cb = await browser.fetch(`${CALLBACK_URL}?state=${encodeURIComponent(state)}&code=google-code`);
  assert.equal(cb.status, 302);
  const back = new URL(cb.headers.get('location'));
  assert.equal(`${back.origin}${back.pathname}`, CLIENT_REDIRECT);
  assert.equal(back.searchParams.get('state'), 'client-state-123');
  assert.equal(back.searchParams.get('iss'), OAUTH_ORIGIN);
  const code = back.searchParams.get('code');
  assert.ok(code);
  const tok = await worker.fetch(
    new Request(`${OAUTH_ORIGIN}/token`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        code,
        redirect_uri: CLIENT_REDIRECT,
        client_id: start.clientId,
        code_verifier: start.verifier,
        resource: MCP_RESOURCE,
      }).toString(),
    }),
    env,
    { waitUntil() {} },
  );
  assert.equal(tok.status, 200);
  return { ...start, token: await tok.json() };
}

function mcp(env, body, token) {
  const headers = { 'content-type': 'application/json' };
  if (token) headers.authorization = `Bearer ${token}`;
  return worker.fetch(
    new Request(`${OAUTH_ORIGIN}/mcp`, { method: 'POST', headers, body: JSON.stringify(body) }),
    env,
    { waitUntil() {} },
  );
}

let logs;
beforeEach(() => {
  logs = [];
  for (const m of ['log', 'warn', 'error', 'info']) mock.method(console, m, (...a) => logs.push(a.map(String).join(' ')));
});
afterEach(() => {
  mock.restoreAll();
  mock.timers.reset();
});

// Every page in the Whim shell: kite logo, wordmark, icon links, theme colour, the
// self-hosted font and the footer links.
function assertBrandShell(body) {
  assert.ok(body.includes('<svg class="kite-mark"'), 'kite logo');
  assert.ok(body.includes('<span>whim</span>'), 'wordmark');
  assert.ok(body.includes('<link rel="icon" href="/favicon.ico" sizes="64x64" type="image/png">'));
  assert.ok(body.includes('<link rel="icon" href="/favicon.svg" type="image/svg+xml">'));
  assert.ok(body.includes('<link rel="apple-touch-icon" href="/apple-touch-icon.png">'));
  assert.ok(body.includes('<meta name="theme-color" content="#2a8cff">'));
  assert.match(body, /<link rel="preload" href="\/fonts\/m-plus-rounded-1c-500-latin-[0-9a-f]{8}\.woff2" as="font" type="font\/woff2" crossorigin>/);
  assert.match(body, /<link rel="preload" href="\/fonts\/m-plus-rounded-1c-800-latin-[0-9a-f]{8}\.woff2" as="font" type="font\/woff2" crossorigin>/);
  assert.ok(body.includes('font-family: "M PLUS Rounded 1c"'));
  assert.ok(body.includes('prefers-reduced-motion: reduce'));
  assert.ok(body.includes('<a href="/privacy">Privacy</a>'));
  assert.ok(body.includes('<a href="/terms">Terms</a>'));
  assert.ok(body.includes('<a href="https://finlaycrasnier.com/whim">Visit the islands</a>'));
}

describe('icons and fonts', () => {
  const get = (p, init) => worker.fetch(new Request(OAUTH_ORIGIN + p, init), makeEnv(), {});
  const fontPaths = async () => [...(await (await get('/')).text()).matchAll(/href="(\/fonts\/[^"]+\.woff2)"/g)].map((m) => m[1]);

  for (const [path, type, magic] of [
    ['/favicon.ico', 'image/png', [0x89, 0x50, 0x4e, 0x47]],
    ['/apple-touch-icon.png', 'image/png', [0x89, 0x50, 0x4e, 0x47]],
  ]) {
    test(`${path} is a PNG`, async () => {
      const res = await get(path);
      assert.equal(res.status, 200);
      assert.equal(res.headers.get('content-type'), type);
      assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
      assert.match(res.headers.get('cache-control'), /^public, max-age=\d+/);
      const bytes = new Uint8Array(await res.arrayBuffer());
      assert.deepEqual([...bytes.slice(0, 4)], magic);
    });
  }

  test('the PNG icons are 64x64 and 180x180', async () => {
    const size = async (p) => {
      const b = new DataView(await (await get(p)).arrayBuffer());
      return [b.getUint32(16), b.getUint32(20)];
    };
    assert.deepEqual(await size('/favicon.ico'), [64, 64]);
    assert.deepEqual(await size('/apple-touch-icon.png'), [180, 180]);
  });

  for (const path of ['/favicon.svg', '/icon.svg']) {
    test(`${path} is the kite SVG with an inert CSP`, async () => {
      const res = await get(path);
      assert.equal(res.status, 200);
      assert.equal(res.headers.get('content-type'), 'image/svg+xml');
      assert.ok(res.headers.get('content-security-policy').startsWith("default-src 'none'"));
      const svg = await res.text();
      assert.ok(svg.startsWith('<svg') && svg.includes("fill='#2A8CFF'") && svg.includes("fill='#FF6B5E'"));
      assert.ok(!/script/i.test(svg));
    });
  }

  test('both fonts are woff2, cached for a year, and the page links them', async () => {
    const paths = await fontPaths();
    assert.equal(paths.length, 2);
    for (const p of paths) {
      const res = await get(p);
      assert.equal(res.status, 200, p);
      assert.equal(res.headers.get('content-type'), 'font/woff2');
      assert.equal(res.headers.get('cache-control'), 'public, max-age=31536000, immutable');
      const bytes = new Uint8Array(await res.arrayBuffer());
      assert.equal(new TextDecoder().decode(bytes.slice(0, 4)), 'wOF2');
      // The path carries the first 8 hex digits of the file's SHA-256.
      const digest = Buffer.from(await crypto.subtle.digest('SHA-256', bytes)).toString('hex');
      assert.ok(p.endsWith(`-${digest.slice(0, 8)}.woff2`), p);
    }
  });

  test('icons and fonts work without the OAuth secrets, refuse POST and log nothing', async () => {
    const env = makeEnv({ GOOGLE_CLIENT_ID: undefined });
    const paths = ['/favicon.ico', '/favicon.svg', '/icon.svg', '/apple-touch-icon.png', ...(await fontPaths())];
    for (const p of paths) {
      assert.equal((await worker.fetch(new Request(OAUTH_ORIGIN + p), env, {})).status, 200, p);
      const head = await worker.fetch(new Request(OAUTH_ORIGIN + p, { method: 'HEAD' }), env, {});
      assert.equal(head.status, 200, p);
      assert.equal(await head.text(), '');
      assert.equal((await worker.fetch(new Request(OAUTH_ORIGIN + p, { method: 'POST' }), env, {})).status, 405, p);
    }
    assert.equal((await worker.fetch(new Request(`${OAUTH_ORIGIN}/fonts/other.woff2`), makeEnv(), {})).status, 404);
    assert.equal(env.LOG.map.size, 0);
    assert.equal(env.OAUTH_KV.map.size, 0);
  });

  // Every key the build script wrote, including the interview pictures and the first-pick card once they exist.
  for (const key of Object.keys(CARD_PNGS))
  test(`/cards/${key}-<hash>.<ext> is public, immutable and cached for a year, with the security headers`, async () => {
    const env = makeEnv({ GOOGLE_CLIENT_ID: undefined }); // works before the OAuth secrets are set, like /image.png
    const { hash, base64, type, ext } = CARD_PNGS[key];
    assert.match(hash, /^[0-9a-f]{8}$/);
    assert.deepEqual([type, ext], ext === 'jpg' ? ['image/jpeg', 'jpg'] : ['image/png', 'png']);
    const url = `${OAUTH_ORIGIN}/cards/${key}-${hash}.${ext}`;
    const res = await worker.fetch(new Request(url), env, {});
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('content-type'), type);
    assert.equal(res.headers.get('x-robots-tag'), 'noindex, nofollow');
    assert.equal(res.headers.get('cache-control'), 'public, max-age=31536000, immutable');
    assert.equal(res.headers.get('referrer-policy'), 'no-referrer');
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(res.headers.get('www-authenticate'), null);
    const bytes = Buffer.from(await res.arrayBuffer());
    assert.deepEqual(bytes, Buffer.from(base64, 'base64'));
    assert.equal(createHash('sha256').update(bytes).digest('hex').slice(0, 8), hash);
    assert.deepEqual([...bytes.subarray(0, ext === 'jpg' ? 3 : 8)], ext === 'jpg' ? [0xff, 0xd8, 0xff] : [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    // The same hash with the other extension is a 404.
    const wrongExt = `${OAUTH_ORIGIN}/cards/${key}-${hash}.${ext === 'jpg' ? 'png' : 'jpg'}`;
    assert.equal((await worker.fetch(new Request(wrongExt), makeEnv(), {})).status, 404);
    const head = await worker.fetch(new Request(url, { method: 'HEAD' }), env, {});
    assert.equal(head.status, 200);
    assert.equal(head.headers.get('cache-control'), 'public, max-age=31536000, immutable');
    assert.equal(await head.text(), '');
    const post = await worker.fetch(new Request(url, { method: 'POST' }), env, {});
    assert.equal(post.status, 405);
    assert.equal(env.LOG.map.size, 0);
    assert.equal(env.OAUTH_KV.map.size, 0);
  });

  // The hash the sf24 designed card had while it shipped. Its card was built from a venue's photo and is gone,
  // so its old address is a 404 now.
  const OLD_SF24_HASH = 'a096b0fe';

  test('no designed card ships, and the old sf24 card address is a 404', async () => {
    assert.equal(Object.hasOwn(CARD_PNGS, 'sf24'), false);
    const res = await worker.fetch(new Request(`${OAUTH_ORIGIN}/cards/sf24-${OLD_SF24_HASH}.jpg`), makeEnv(), {});
    assert.equal(res.status, 404);
  });

  test('any other /cards path is the normal 404, and the old host does not serve cards', async () => {
    for (const p of ['/cards/sf24.png', '/cards/placeholder.png', '/cards/sf01.png', '/cards/nope.png', '/cards/', '/cards', '/cards/sf24.jpg', '/cards/sf24.png/x', '/cards/placeholder.jpg', '/cards/placeholder.png/x', '/cards/__proto__.png', '/cards/constructor.png',
      '/cards/sf24-00000000.png', '/cards/sf24-3837eb8.png', '/cards/sf24-3837eb8bb.png', '/cards/sf24-3837EB8B.png', '/cards/sf24-3837eb8b.png/x', '/cards/placeholder-00000000.png', '/cards/sf01-3837eb8b.png', '/cards/__proto__-3837eb8b.png', `/cards/sf24-${CARD_PNGS.placeholder.hash}.png`, `/cards/placeholder-${OLD_SF24_HASH}.png`,
      `/cards/sf24-${OLD_SF24_HASH}.png`, `/cards/placeholder-${CARD_PNGS.placeholder.hash}.jpg`, `/cards/sf24-${OLD_SF24_HASH}.jpeg`]) {
      const res = await worker.fetch(new Request(OAUTH_ORIGIN + p), makeEnv(), {});
      assert.equal(res.status, 404, p);
      assert.match(res.headers.get('content-type'), /^text\/html/, p);
      assert.ok((await res.text()).includes('<h1>Page not found</h1>'), p);
    }
    for (const p of ['/cards/sf24.png', '/cards/placeholder.png', `/cards/sf24-${OLD_SF24_HASH}.jpg`, `/cards/placeholder-${CARD_PNGS.placeholder.hash}.${CARD_PNGS.placeholder.ext}`, `/whim/${OLD_KEY}/cards/sf24.png`])
      assert.equal((await worker.fetch(new Request(`https://finlaycrasnier.com${p}`), makeEnv(), {})).status, 404, p);
  });

  test('the old host does not serve the icons or fonts', async () => {
    for (const p of ['/favicon.ico', '/icon.svg', '/apple-touch-icon.png', ...(await fontPaths())])
      assert.equal((await worker.fetch(new Request(`https://finlaycrasnier.com${p}`), makeEnv(), {})).status, 404, p);
  });
});

describe('public pages', () => {
  for (const [path, title, h1] of [
    ['/', 'Whim', 'One good thing to do, whenever you have a moment.'],
    ['/privacy', 'Whim privacy policy', 'Whim privacy policy'],
    ['/terms', 'Whim terms of service', 'Whim terms of service'],
  ]) {
    test(`${path} returns 200 with the CSP and no token`, async () => {
      const env = makeEnv();
      const res = await worker.fetch(new Request(OAUTH_ORIGIN + path), env, {});
      assert.equal(res.status, 200);
      assert.equal(res.headers.get('content-security-policy'), SITE_CSP);
      assert.equal(res.headers.get('x-frame-options'), 'DENY');
      assert.match(res.headers.get('content-type'), /^text\/html/);
      const body = await res.text();
      assert.ok(body.includes(`<title>${title}</title>`));
      assert.ok(body.includes(`<h1>${h1}</h1>`));
      assertBrandShell(body);
      assert.equal(env.LOG.map.size, 0);
    });
  }

  test('home page shows the Muse steps and the connector URL in a pill, with no script', async () => {
    const body = await (await worker.fetch(new Request(`${OAUTH_ORIGIN}/`), makeEnv(), {})).text();
    assert.ok(body.includes('Whim recommends one activity at a time, through your AI agent.'));
    assert.ok(body.includes('<h2 id="connect">Connect it to Muse</h2>'));
    // <wbr> lets the URL break after https:// on a narrow phone. Copying it gives the plain URL.
    assert.ok(body.includes('Create a custom connector for this MCP server: <code class="url">https://<wbr>whim.finlaycrasnier.com/mcp</code> and then start my Whim setup</span>'));
    assert.ok(body.includes('Tap <strong>Connect</strong>'));
    assert.ok(body.includes('<strong>Allow</strong>'));
    assert.ok(body.includes('Sign in with Google.'));
    assert.ok(body.includes('Muse then runs a short setup and sends your first pick.'));
    assert.ok(!/<script/i.test(body));
  });

  test('pages load nothing from another host', async () => {
    for (const p of ['/', '/privacy', '/terms']) {
      const body = await (await worker.fetch(new Request(OAUTH_ORIGIN + p), makeEnv(), {})).text();
      // Every src and href that loads something (not a plain link) is same-origin.
      for (const m of body.matchAll(/<link [^>]*href="([^"]+)"/g)) assert.ok(m[1].startsWith('/'), `${p}: ${m[1]}`);
      for (const m of body.matchAll(/url\(([^)]+)\)/g)) assert.ok(m[1].startsWith('/fonts/'), `${p}: ${m[1]}`);
      assert.ok(!/\ssrc=/.test(body), p);
      assert.ok(!body.includes('googleapis') && !body.includes('gstatic'), p);
    }
  });

  test('pages say what Google needs to see', async () => {
    const text = async (p) => (await worker.fetch(new Request(OAUTH_ORIGIN + p), makeEnv(), {})).text();
    assert.ok((await text('/')).replaceAll('<wbr>', '').includes('https://whim.finlaycrasnier.com/mcp'));
    const privacy = await text('/privacy');
    assert.ok(privacy.includes('Last updated: 12 December 2026'));
    assert.ok(privacy.includes('birth year'));
    assert.ok(privacy.includes('whether you drink'));
    assert.ok(privacy.includes('The one question Whim may ask after a pick'));
    assert.ok(privacy.includes('Your AI agent, such as Muse, sends Whim facts about you.'));
    assert.ok(privacy.includes('Your activity history and your account record stay until you ask us to delete them.'));
    assert.ok(!privacy.includes('deleted after 30 days'));
    assert.ok(privacy.includes('57finlay@gmail.com'));
    assert.ok((await text('/terms')).includes('Whim does not book or buy anything for you.'));
  });

  test('pages and the image work even when the OAuth secrets are missing', async () => {
    const env = makeEnv({ GOOGLE_CLIENT_SECRET: undefined });
    for (const p of ['/', '/privacy', '/terms', '/image.png'])
      assert.equal((await worker.fetch(new Request(OAUTH_ORIGIN + p), env, {})).status, 200, p);
    const post = await worker.fetch(new Request(`${OAUTH_ORIGIN}/`, { method: 'POST' }), env, {});
    assert.equal(post.status, 405);
  });
});

describe('approval, error and 404 pages', () => {
  const h = { escapeHtml, brandPage: brandPageHtml };

  test('the approval page escapes the publisher domain and the redirect host, and warns for loopback', () => {
    const html = consentPageHtml(
      h,
      {
        clientName: '"><img src=x>',
        clientDomain: 'pub<x>.example',
        redirectHost: '127.0.0.1"<',
        redirectIsLoopback: true,
      },
      'handle"<>',
    );
    assert.ok(html.includes('<h1>Let &quot;&gt;&lt;img src=x&gt; use whim?</h1>'));
    assert.ok(html.includes('pub&lt;x&gt;.example published this app. If you say yes, Whim hands access to <strong>127.0.0.1&quot;&lt;</strong>.'));
    assert.ok(html.includes('<p class="warn"><strong>This sends access to an app on your computer.</strong>'));
    assert.ok(html.includes('name="handle" value="handle&quot;&lt;&gt;"'));
    assert.ok(!html.includes('<img'));
    assert.ok(!html.includes('has no way to check it'));
  });

  test('without a publisher domain or loopback, the page says the app registered itself', () => {
    const html = consentPageHtml(h, { clientName: 'Muse', redirectHost: 'agent.meta.ai', redirectIsLoopback: false }, 'abc');
    assert.ok(html.includes('<h1>Let Muse use whim?</h1>'));
    assert.ok(html.includes('Whim hands access to <strong>agent.meta.ai</strong>.'));
    assert.ok(!html.includes('class="warn"'));
  });

  test('a bad authorize link shows the sign-in problem page in the shell', async () => {
    const res = await new Browser(makeEnv()).fetch((await authorizeUrl('no-such-client')).url);
    assert.equal(res.status, 400);
    assert.equal(res.headers.get('content-security-policy'), SITE_CSP);
    assert.equal(res.headers.get('x-frame-options'), 'DENY');
    const body = await res.text();
    assert.ok(body.includes('<h1>Sign-in problem</h1>'));
    assertBrandShell(body);
  });

  test('an unknown page on the OAuth host is a 404 page in the shell', async () => {
    for (const p of ['/nope', '/log', '/fonts/']) {
      const res = await worker.fetch(new Request(OAUTH_ORIGIN + p), makeEnv(), {});
      assert.equal(res.status, 404, p);
      assert.match(res.headers.get('content-type'), /^text\/html/);
      assert.equal(res.headers.get('content-security-policy'), SITE_CSP);
      const body = await res.text();
      assert.ok(body.includes('<h1>Page not found</h1>'));
      assertBrandShell(body);
    }
  });
});

describe('metadata and discovery', () => {
  test('http on the OAuth host redirects to https with 308 before anything else', async () => {
    const env = makeEnv();
    for (const p of ['/', '/privacy', '/.well-known/oauth-authorization-server', '/.well-known/oauth-protected-resource/mcp', '/authorize?client_id=x&state=y', '/mcp', '/register', '/token', '/callback?state=z']) {
      for (const method of ['GET', 'POST']) {
        const res = await worker.fetch(new Request(`http://whim.finlaycrasnier.com${p}`, { method }), env, {});
        assert.equal(res.status, 308, `${method} ${p}`);
        assert.equal(res.headers.get('location'), `${OAUTH_ORIGIN}${p}`);
        assert.equal(res.headers.getSetCookie().length, 0);
        assert.equal(await res.text(), '');
      }
    }
    assert.equal(env.OAUTH_KV.map.size, 0);
    // Also before the secrets check.
    const bare = await worker.fetch(new Request('http://whim.finlaycrasnier.com/authorize'), makeEnv({ GOOGLE_CLIENT_ID: undefined }), {});
    assert.equal(bare.status, 308);
  });

  test('authorization server metadata', async () => {
    const res = await worker.fetch(new Request(`${OAUTH_ORIGIN}/.well-known/oauth-authorization-server`), makeEnv(), {});
    assert.equal(res.status, 200);
    const m = await res.json();
    assert.equal(m.issuer, OAUTH_ORIGIN);
    assert.equal(m.authorization_endpoint, `${OAUTH_ORIGIN}/authorize`);
    assert.equal(m.token_endpoint, `${OAUTH_ORIGIN}/token`);
    assert.equal(m.registration_endpoint, `${OAUTH_ORIGIN}/register`);
    assert.deepEqual(m.code_challenge_methods_supported, ['S256']);
    // offline_access is listed so that clients such as Claude and ChatGPT ask for a refresh token.
    assert.deepEqual(m.scopes_supported, ['whim', 'offline_access']);
  });

  test('protected resource metadata', async () => {
    const res = await worker.fetch(new Request(`${OAUTH_ORIGIN}/.well-known/oauth-protected-resource/mcp`), makeEnv(), {});
    assert.equal(res.status, 200);
    const m = await res.json();
    assert.equal(m.resource, MCP_RESOURCE);
    assert.deepEqual(m.authorization_servers, [OAUTH_ORIGIN]);
    // The resource needs whim only: offline_access is the authorization server's, never the resource's.
    assert.deepEqual(m.scopes_supported, ['whim']);
  });

  test('the protected resource metadata is served at the /mcp path only, never at the root path', async () => {
    // RFC 9728 section 3.3: the resource in the document must match the URL it was fetched from. The root path
    // names the origin as the resource, and Whim's resource is /mcp, so the library refuses the root path.
    const res = await worker.fetch(new Request(`${OAUTH_ORIGIN}/.well-known/oauth-protected-resource`), makeEnv(), {});
    assert.equal(res.status, 404);
  });

  test('bare /mcp gives 401 with WWW-Authenticate naming the resource metadata', async () => {
    const env = makeEnv();
    const res = await mcp(env, { jsonrpc: '2.0', id: 1, method: 'tools/list' });
    assert.equal(res.status, 401);
    const h = res.headers.get('www-authenticate');
    assert.match(h, /^Bearer /);
    assert.ok(h.includes(`resource_metadata="${OAUTH_ORIGIN}/.well-known/oauth-protected-resource/mcp"`));
    assert.ok(h.includes('scope="whim"'));
    assert.equal(env.LOG.map.size, 0);
  });

  test('an invalid bearer token is rejected', async () => {
    const env = makeEnv();
    for (const t of ['not-a-token', `${SUB}:grant:secret`]) {
      const res = await mcp(env, { jsonrpc: '2.0', id: 1, method: 'tools/list' }, t);
      assert.equal(res.status, 401);
      assert.match(res.headers.get('www-authenticate'), /error="invalid_token"/);
    }
    assert.equal(env.LOG.map.size, 0);
  });

  test('the old host serves nothing, and the whim host does not serve the old key paths', async () => {
    for (const env of [makeEnv(), makeEnv({ WHIM_KEY: OLD_KEY })]) {
      for (const p of ['/whim/authorize', '/whim/token', '/whim/register', '/whim/mcp', '/.well-known/oauth-authorization-server', '/authorize'])
        assert.equal((await worker.fetch(new Request(`https://finlaycrasnier.com${p}`), env, {})).status, 404, p);
      for (const p of [`/whim/${OLD_KEY}`, `/whim/${OLD_KEY}/log`, `/whim/${OLD_KEY}/mcp`, '/log', '/callback-x'])
        assert.equal((await worker.fetch(new Request(OAUTH_ORIGIN + p), env, {})).status, 404, p);
      // The old admin log address is gone, with or without the old key in env.
      for (const p of [`/whim/${OLD_KEY}/log?format=json`, `/whim/${OLD_KEY}/log`, `/whim/${OLD_KEY}?format=json`])
        assert.equal((await worker.fetch(new Request(`https://finlaycrasnier.com${p}`), env, {})).status, 404, p);
    }
  });
});

describe('dynamic client registration', () => {
  test('registers a public client', async () => {
    const res = await register(makeEnv());
    assert.equal(res.status, 201);
    const c = await res.json();
    assert.ok(c.client_id);
    assert.deepEqual(c.redirect_uris, [CLIENT_REDIRECT]);
    assert.equal(c.token_endpoint_auth_method, 'none');
  });

  test('refuses a dangerous redirect URI', async () => {
    const res = await register(makeEnv(), { redirect_uris: ['javascript:alert(1)'] });
    assert.equal(res.status, 400);
  });
});

// Which agent made each request: the client's registered name, read once at sign-in and kept in the grant's props
// (oauth.js agentName, clientAgent), then stored on each request and in each log entry.
describe('the agent that made a request', () => {
  async function askWithAgent(clientFields) {
    const DB = new FakeD1();
    addActivity(DB, { public_id: 'tp01', title: 'Harbour Museum' });
    const env = makeEnv({ DB });
    const flow = await fullFlow(env, new Browser(env), mockGoogle(), { client: clientFields });
    const iso = (ms) => new Date(ms).toISOString();
    const when = [{ start: iso(Date.now() + 24 * 3600_000), end: iso(Date.now() + 27 * 3600_000) }];
    const args = { when, time_zone: 'America/Los_Angeles', where: { latitude: 37.788, longitude: -122.4075 } };
    const res = await mcp(env, { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'get_activity_recommendation', arguments: args } }, flow.token.access_token);
    assert.equal(res.status, 200);
    const entries = [...env.LOG.map.entries()].filter(([k]) => k.startsWith('log:')).map(([, e]) => JSON.parse(e.value));
    return { env, agents: DB.rows('SELECT agent FROM requests').map((r) => r.agent), entries };
  }

  test('the client name is cleaned, stored on the request and logged; no URL query, token or email survives', async () => {
    const { env, agents, entries } = await askWithAgent({ client_name: 'Meta AI (Muse) https://meta.ai/app?token=abc123 build 0123456789abcdef0123' });
    assert.deepEqual(agents, ['meta ai muse meta.ai build']);
    assert.ok(entries.length >= 1);
    for (const e of entries) assert.equal(e.data.agent, 'meta ai muse meta.ai build', e.kind);
    // The log keeps the cleaned name only. (The provider keeps the client's registration as sent, in its own store.)
    assert.equal(env.LOG.values().join('\n').includes('token=abc123'), false);
  });

  test('a client with no name stores null', async () => {
    const { agents, entries } = await askWithAgent({ client_name: undefined });
    assert.deepEqual(agents, [null]);
    for (const e of entries) assert.equal(e.data.agent, null, e.kind);
  });

  test('agentName keeps letters, digits, spaces, dots and hyphens, lower-cased, at most 40 characters', () => {
    assert.equal(agentName('Muse'), 'muse');
    assert.equal(agentName('Muse <b>bold</b>'), 'muse bboldb');
    assert.equal(agentName('Claude_Desktop v1.2-beta!'), 'claudedesktop v1.2-beta');
    assert.equal(agentName('a'.repeat(60)), 'a'.repeat(40));
    assert.equal(agentName('https://claude.ai/oauth/client?secret=x'), 'claude.ai');
    for (const v of ['person@example.com', 'Muse for me@example.com', '!!!', '', null, 5]) assert.equal(agentName(v), null, String(v));
  });

  test('a grant with no agent prop names the agent from a metadata document client id, else null', () => {
    assert.equal(agentForCall({ userId: 'u_x' }, { clientId: 'https://claude.ai/oauth/mcp-client-metadata' }), 'claude.ai');
    assert.equal(agentForCall({ userId: 'u_x' }, { clientId: 'aB3dE5fG7hJ9kL1m' }), null);
    assert.equal(agentForCall({ userId: 'u_x' }, undefined), null);
    assert.equal(agentForCall({ userId: 'u_x', agent: 'Muse' }, { clientId: 'https://claude.ai/x' }), 'muse');
    assert.equal(agentFromClientId('http://insecure.example/x'), null);
  });
});

describe('sign-in flow', () => {
  test('authorize, approve, Google, callback, token, then tools/call logs the userId', async () => {
    // One activity that is always open, so the recommendation below has a card.
    const DB = new FakeD1();
    addActivity(DB, { public_id: 'tp01', title: 'Harbour Museum' });
    const env = makeEnv({ DB });
    const browser = new Browser(env);
    const google = mockGoogle();

    const reg = await register(env);
    const { client_id: clientId } = await reg.json();
    const { url, verifier } = await authorizeUrl(clientId);
    const page = await browser.fetch(url);
    assert.equal(page.status, 200);
    const csp = page.headers.get('content-security-policy');
    assert.equal(csp, CONSENT_CSP);
    assert.equal(page.headers.get('x-frame-options'), 'DENY');
    assert.equal(page.headers.get('cache-control'), 'no-store');
    const html = await page.text();
    assert.ok(html.includes('<h1>Let Muse &lt;b&gt;bold&lt;/b&gt; use whim?</h1>'));
    assert.ok(
      html.includes(
        '<strong>Muse &lt;b&gt;bold&lt;/b&gt;</strong> will ask Whim for things to do, then tell Whim what you thought of them.',
      ),
    );
    assert.ok(!html.includes('<b>bold</b>'));
    assert.ok(html.includes('This app gave Whim its own name, and Whim has no way to check it. If you say yes, Whim hands access to <strong>client.example</strong>.'));
    assert.ok(html.includes('Next you sign in with Google, so Whim knows it’s you. Google passes on your name and email address.'));
    assert.match(html, /<form method="post" action="\/authorize">\n<input type="hidden" name="handle" value="[A-Za-z0-9_-]{40,}">/);
    assert.ok(html.includes('<button class="btn btn-primary" type="submit" name="decision" value="allow">Allow</button>'));
    assert.ok(html.includes('<button class="btn btn-secondary" type="submit" name="decision" value="cancel">Cancel</button>'));
    assert.ok(!/<script/i.test(html));
    assertBrandShell(html);

    const res = await allow(browser, handleFrom(html));
    assert.equal(res.status, 302);
    const g = new URL(res.headers.get('location'));
    assert.equal(`${g.origin}${g.pathname}`, 'https://accounts.google.com/o/oauth2/v2/auth');
    assert.equal(g.searchParams.get('client_id'), CLIENT_ID);
    assert.equal(g.searchParams.get('redirect_uri'), CALLBACK_URL);
    assert.equal(g.searchParams.get('scope'), GOOGLE_SCOPES);
    assert.equal(g.searchParams.get('response_type'), 'code');
    assert.equal(g.searchParams.get('code_challenge_method'), 'S256');
    assert.ok(g.searchParams.get('state').length >= 40);
    assert.ok(!g.href.includes(CLIENT_SECRET));
    google.nonce = g.searchParams.get('nonce');
    google.challenge = g.searchParams.get('code_challenge');

    const cb = await browser.fetch(`${CALLBACK_URL}?state=${encodeURIComponent(g.searchParams.get('state'))}&code=google-code`);
    assert.equal(cb.status, 302);
    assert.equal(google.calls.length, 1);
    assert.equal(google.calls[0].get('client_secret'), CLIENT_SECRET);
    assert.equal(google.calls[0].get('redirect_uri'), CALLBACK_URL);
    const back = new URL(cb.headers.get('location'));
    assert.equal(back.searchParams.get('state'), 'client-state-123');
    const code = back.searchParams.get('code');

    const tokRes = await worker.fetch(
      new Request(`${OAUTH_ORIGIN}/token`, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          grant_type: 'authorization_code',
          code,
          redirect_uri: CLIENT_REDIRECT,
          client_id: clientId,
          code_verifier: verifier,
          resource: MCP_RESOURCE,
        }).toString(),
      }),
      env,
      {},
    );
    assert.equal(tokRes.status, 200);
    const tok = await tokRes.json();
    assert.equal(tok.token_type.toLowerCase(), 'bearer');
    assert.equal(tok.scope, 'whim');
    assert.ok(tok.refresh_token);

    const call = await mcp(
      env,
      { jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name: 'record_reply', arguments: { recommendation_id: 'sf01-2026-11-28', choice: 'yes' } } },
      tok.access_token,
    );
    assert.equal(call.status, 200);
    const out = await call.json();
    assert.equal(out.result.content[0].text.split('\n')[0], 'Recorded: yes');

    // The user id is Whim's own random id, never the Google sub.
    const userId = await env.OAUTH_KV.get(`${SUB_KEY_PREFIX}${SUB}`);
    assert.match(userId, USER_ID_RE);
    assert.ok(tok.access_token.startsWith(`${userId}:`));
    assert.ok(!tok.access_token.includes(SUB) && !tok.refresh_token.includes(SUB));

    // The yes also stores the check-in state under a separate prefix. Only log entries count here.
    const entries = [...env.LOG.map.entries()].filter(([k]) => k.startsWith('log:')).map(([, e]) => JSON.parse(e.value));
    assert.equal(entries.length, 1);
    assert.equal(entries[0].kind, 'reply');
    assert.equal(entries[0].route, '/mcp');
    assert.equal(entries[0].data.userId, userId);
    assert.equal(entries[0].data.source, 'mcp');
    const logText = env.LOG.values().join('\n');
    assert.ok(!logText.includes(EMAIL) && !logText.includes(tok.access_token) && !logText.includes(SUB));

    // The user record holds id, email, name and created, and no Google token or sub.
    const user = JSON.parse(await env.OAUTH_KV.get(`${USER_KEY_PREFIX}${userId}`));
    assert.deepEqual(Object.keys(user).sort(), ['created', 'email', 'id', 'name']);
    assert.equal(user.id, userId);
    assert.equal(user.email, EMAIL);
    assert.equal(await env.OAUTH_KV.get(`${USER_KEY_PREFIX}${SUB}`), null);
    const kvText = env.OAUTH_KV.values().join('\n');
    assert.ok(!kvText.includes('google-access-token') && !kvText.includes('google-code') && !kvText.includes(CLIENT_SECRET));
    // The sub appears only in the name of its mapping key, never in a stored value or another key.
    assert.ok(!kvText.includes(SUB));
    assert.deepEqual([...env.OAUTH_KV.map.keys()].filter((k) => k.includes(SUB)), [`${SUB_KEY_PREFIX}${SUB}`]);

    // The image URL in get_activity_recommendation carries no key.
    // A free time tomorrow, so the activity fits whatever the time of day the test runs.
    const iso = (ms) => new Date(ms).toISOString();
    const when = [{ start: iso(Date.now() + 24 * 3600_000), end: iso(Date.now() + 27 * 3600_000) }];
    const rec = await mcp(env, { jsonrpc: '2.0', id: 8, method: 'tools/call', params: { name: 'get_activity_recommendation', arguments: { when, time_zone: 'America/Los_Angeles', where: { latitude: 37.788, longitude: -122.4075 } } } }, tok.access_token);
    const recOut = await rec.json();
    // The activity has no designed card, so the answer uses the placeholder card. The URL carries no key.
    assert.equal(recOut.result.structuredContent.image_url, `${OAUTH_ORIGIN}/cards/placeholder-${CARD_PNGS.placeholder.hash}.${CARD_PNGS.placeholder.ext}`);

    // GET on /mcp with a valid token is 405.
    const get = await worker.fetch(new Request(`${OAUTH_ORIGIN}/mcp`, { headers: { authorization: `Bearer ${tok.access_token}` } }), env, {});
    assert.equal(get.status, 405);

    // Nothing secret reached the console.
    const out2 = logs.join('\n');
    for (const s of [CLIENT_SECRET, COOKIE_KEY, 'google-code', 'google-access-token', tok.access_token, EMAIL, SUB]) assert.ok(!out2.includes(s), s);
  });

  test('a second authorization in the same browser skips the approval page', async () => {
    const env = makeEnv();
    const browser = new Browser(env);
    const google = mockGoogle();
    const { clientId } = await fullFlow(env, browser, google);
    const { url } = await authorizeUrl(clientId);
    const again = await browser.fetch(url);
    assert.equal(again.status, 302);
    assert.ok(again.headers.get('location').startsWith('https://accounts.google.com/'));
    // A different browser still sees the page.
    const other = await new Browser(env).fetch(url);
    assert.equal(other.status, 200);
  });

  test('a returning Google user gets the same internal id', async () => {
    const env = makeEnv();
    const first = await fullFlow(env, new Browser(env), mockGoogle());
    mock.restoreAll();
    const second = await fullFlow(env, new Browser(env), mockGoogle());
    const userId = await env.OAUTH_KV.get(`${SUB_KEY_PREFIX}${SUB}`);
    assert.match(userId, USER_ID_RE);
    assert.ok(first.token.access_token.startsWith(`${userId}:`));
    assert.ok(second.token.access_token.startsWith(`${userId}:`));
    assert.equal([...env.OAUTH_KV.map.keys()].filter((k) => k.startsWith(USER_KEY_PREFIX)).length, 1);
  });

  test('a different Google user gets a different internal id', async () => {
    const env = makeEnv();
    const a = await fullFlow(env, new Browser(env), mockGoogle());
    mock.restoreAll();
    const b = await fullFlow(env, new Browser(env), mockGoogle((nonce) => goodClaims(nonce, { sub: '2222' })));
    assert.notEqual(a.token.access_token.split(':')[0], b.token.access_token.split(':')[0]);
  });

  test('Cancel sends access_denied back to the client', async () => {
    const env = makeEnv();
    const browser = new Browser(env);
    const { client_id: clientId } = await (await register(env)).json();
    const page = await browser.fetch((await authorizeUrl(clientId)).url);
    const res = await allow(browser, handleFrom(await page.text()), 'cancel');
    assert.equal(res.status, 302);
    const back = new URL(res.headers.get('location'));
    assert.equal(back.searchParams.get('error'), 'access_denied');
    assert.equal(back.searchParams.get('state'), 'client-state-123');
    assert.equal(back.searchParams.get('code'), null);
  });

  test('a Google error sends access_denied back to the client', async () => {
    const env = makeEnv();
    const browser = new Browser(env);
    const { google } = await toGoogle(env, browser);
    const cb = await browser.fetch(`${CALLBACK_URL}?state=${encodeURIComponent(google.searchParams.get('state'))}&error=access_denied`);
    assert.equal(cb.status, 302);
    assert.equal(new URL(cb.headers.get('location')).searchParams.get('error'), 'access_denied');
  });
});

describe('rejections', () => {
  test('tampered state is rejected and Google is not called', async () => {
    const env = makeEnv();
    const browser = new Browser(env);
    const google = mockGoogle();
    const start = await toGoogle(env, browser, google);
    const state = start.google.searchParams.get('state');
    const tampered = (state[0] === 'A' ? 'B' : 'A') + state.slice(1);
    for (const s of [tampered, '', 'x']) {
      const res = await browser.fetch(`${CALLBACK_URL}?state=${encodeURIComponent(s)}&code=google-code`);
      assert.equal(res.status, 400, s);
      assert.equal(res.headers.get('location'), null);
    }
    const none = await browser.fetch(`${CALLBACK_URL}?code=google-code`);
    assert.equal(none.status, 400);
    assert.equal(google.calls.length, 0);
  });

  test('state from another browser is rejected', async () => {
    const env = makeEnv();
    const google = mockGoogle();
    const start = await toGoogle(env, new Browser(env), google);
    const res = await new Browser(env).fetch(`${CALLBACK_URL}?state=${encodeURIComponent(start.google.searchParams.get('state'))}&code=google-code`);
    assert.equal(res.status, 400);
    assert.equal(google.calls.length, 0);
  });

  test('expired state is rejected', async () => {
    mock.timers.enable({ apis: ['Date'], now: new Date('2026-12-01T20:00:00Z') });
    const env = makeEnv();
    const browser = new Browser(env);
    const google = mockGoogle();
    const start = await toGoogle(env, browser, google);
    mock.timers.tick(11 * 60 * 1000);
    const res = await browser.fetch(`${CALLBACK_URL}?state=${encodeURIComponent(start.google.searchParams.get('state'))}&code=google-code`);
    assert.equal(res.status, 400);
    assert.equal(google.calls.length, 0);
  });

  test('state works once', async () => {
    const env = makeEnv();
    const browser = new Browser(env);
    const google = mockGoogle();
    const start = await toGoogle(env, browser, google);
    const url = `${CALLBACK_URL}?state=${encodeURIComponent(start.google.searchParams.get('state'))}&code=google-code`;
    const cookies = new Map(browser.cookies);
    assert.equal((await browser.fetch(url)).status, 302);
    browser.cookies = cookies; // replay with the old cookie too
    assert.equal((await browser.fetch(url)).status, 400);
  });

  test('approval without the CSRF handle or its cookie is rejected', async () => {
    const env = makeEnv();
    const browser = new Browser(env);
    mockGoogle();
    const { client_id: clientId } = await (await register(env)).json();
    const page = await browser.fetch((await authorizeUrl(clientId)).url);
    const handle = handleFrom(await page.text());

    const noHandle = await allow(browser, '');
    assert.equal(noHandle.status, 400);
    const wrong = await allow(browser, 'x'.repeat(43));
    assert.equal(wrong.status, 400);
    const otherBrowser = await allow(new Browser(env), handle);
    assert.equal(otherBrowser.status, 400);
    const crossSite = await allow(browser, handle, 'allow', { 'sec-fetch-site': 'cross-site' });
    assert.equal(crossSite.status, 403);
    for (const r of [noHandle, wrong, otherBrowser, crossSite]) assert.equal(r.headers.get('location'), null);
    // The real handle still works once.
    assert.equal((await allow(browser, handle)).status, 302);
    assert.equal((await allow(browser, handle)).status, 400);
  });

  test('a redirect_uri that was not registered is rejected without a redirect', async () => {
    const env = makeEnv();
    const { client_id: clientId } = await (await register(env)).json();
    for (const redirectUri of ['https://evil.example/callback', `${CLIENT_REDIRECT}/x`, 'https://client.example/callback?x=1']) {
      const res = await new Browser(env).fetch((await authorizeUrl(clientId, { redirectUri })).url);
      assert.equal(res.status, 400, redirectUri);
      assert.equal(res.headers.get('location'), null);
    }
    const unknown = await new Browser(env).fetch((await authorizeUrl('no-such-client')).url);
    assert.equal(unknown.status, 400);
  });

  test('a token request with the wrong PKCE verifier or redirect_uri is rejected', async () => {
    const env = makeEnv();
    const browser = new Browser(env);
    const google = mockGoogle();
    const start = await toGoogle(env, browser, google);
    const cb = await browser.fetch(`${CALLBACK_URL}?state=${encodeURIComponent(start.google.searchParams.get('state'))}&code=google-code`);
    const code = new URL(cb.headers.get('location')).searchParams.get('code');
    const token = (fields) =>
      worker.fetch(
        new Request(`${OAUTH_ORIGIN}/token`, {
          method: 'POST',
          headers: { 'content-type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({ grant_type: 'authorization_code', code, client_id: start.clientId, redirect_uri: CLIENT_REDIRECT, code_verifier: start.verifier, ...fields }).toString(),
        }),
        env,
        {},
      );
    assert.equal((await token({ code_verifier: 'w'.repeat(50) })).status, 400);
    assert.equal((await token({ redirect_uri: 'https://evil.example/callback' })).status, 400);
  });

  for (const [label, override, error] of [
    ['wrong audience', { aud: 'someone-else' }, 'server_error'],
    ['wrong issuer', { iss: 'https://evil.example' }, 'server_error'],
    ['expired ID token', { exp: Math.floor(Date.now() / 1000) - 10 }, 'server_error'],
    ['wrong nonce', { nonce: 'other' }, 'server_error'],
    ['unverified email', { email_verified: false }, 'access_denied'],
  ]) {
    test(`an ID token with ${label} issues no code`, async () => {
      const env = makeEnv();
      const browser = new Browser(env);
      const google = mockGoogle((nonce) => ({ ...goodClaims(nonce), ...override }));
      const start = await toGoogle(env, browser, google);
      const cb = await browser.fetch(`${CALLBACK_URL}?state=${encodeURIComponent(start.google.searchParams.get('state'))}&code=google-code`);
      assert.equal(cb.status, 302);
      const back = new URL(cb.headers.get('location'));
      assert.equal(back.searchParams.get('error'), error);
      assert.equal(back.searchParams.get('code'), null);
      assert.equal(await env.OAUTH_KV.get(`${SUB_KEY_PREFIX}${SUB}`), null);
    });
  }

  test('a Google token endpoint failure issues no code', async () => {
    const env = makeEnv();
    const browser = new Browser(env);
    const google = mockGoogle();
    const start = await toGoogle(env, browser, google);
    const cb = await browser.fetch(`${CALLBACK_URL}?state=${encodeURIComponent(start.google.searchParams.get('state'))}&code=bad-code`);
    assert.equal(new URL(cb.headers.get('location')).searchParams.get('error'), 'server_error');
  });

  test('checkIdToken accepts good claims and refuses malformed tokens', () => {
    const now = Date.now();
    const ok = checkIdToken(idToken(goodClaims('n')), { clientId: CLIENT_ID, nonce: 'n', now });
    assert.deepEqual(ok, { sub: SUB, email: EMAIL, name: 'Test Person' });
    for (const t of [undefined, 'a.b', 'a.!!!.c', idToken({ ...goodClaims('n'), sub: 'a:b' })])
      assert.throws(() => checkIdToken(t, { clientId: CLIENT_ID, nonce: 'n', now }));
  });
});

describe('fail closed', () => {
  for (const [label, o] of [
    ['GOOGLE_CLIENT_ID', { GOOGLE_CLIENT_ID: undefined }],
    ['GOOGLE_CLIENT_SECRET', { GOOGLE_CLIENT_SECRET: '' }],
    ['COOKIE_ENCRYPTION_KEY', { COOKIE_ENCRYPTION_KEY: undefined }],
    ['a short COOKIE_ENCRYPTION_KEY', { COOKIE_ENCRYPTION_KEY: 'short' }],
    ['OAUTH_KV', { OAUTH_KV: undefined }],
    ['LOG', { LOG: undefined }],
  ]) {
    test(`missing ${label} gives 503 on the OAuth host and the old host stays 404`, async () => {
      const env = makeEnv(o);
      for (const [p, init] of [
        ['/authorize', {}],
        ['/callback?state=x', {}],
        ['/token', { method: 'POST' }],
        ['/register', { method: 'POST' }],
        ['/mcp', { method: 'POST' }],
        ['/.well-known/oauth-authorization-server', {}],
        ['/.well-known/oauth-protected-resource/mcp', {}],
      ]) {
        const res = await worker.fetch(new Request(OAUTH_ORIGIN + p, init), env, {});
        assert.equal(res.status, 503, p);
        assert.equal(await res.text(), 'Service unavailable');
      }
      const old = await worker.fetch(new Request(`https://finlaycrasnier.com/whim/${OLD_KEY}/log?format=json`), env, {});
      assert.equal(old.status, 404);
    });
  }
});

describe('offline_access', () => {
  const refresh = (env, flow, refreshToken, scope) =>
    worker.fetch(
      new Request(`${OAUTH_ORIGIN}/token`, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          grant_type: 'refresh_token',
          refresh_token: refreshToken,
          client_id: flow.clientId,
          resource: MCP_RESOURCE,
          ...(scope ? { scope } : {}),
        }).toString(),
      }),
      env,
      { waitUntil() {} },
    );
  const tools = (env, token) => mcp(env, { jsonrpc: '2.0', id: 1, method: 'tools/list' }, token);

  test('a client that asks for whim offline_access gets both, a refresh token, and refreshes', async () => {
    const env = makeEnv();
    const flow = await fullFlow(env, new Browser(env), mockGoogle(), { scope: 'whim offline_access' });
    assert.equal(flow.token.scope, 'whim offline_access');
    assert.ok(flow.token.refresh_token);
    assert.equal((await tools(env, flow.token.access_token)).status, 200);
    const res = await refresh(env, flow, flow.token.refresh_token);
    assert.equal(res.status, 200);
    const tok = await res.json();
    assert.equal(tok.scope, 'whim offline_access');
    assert.ok(tok.refresh_token);
    assert.equal((await tools(env, tok.access_token)).status, 200);
  });

  test('a client that asks for whim alone gets whim alone, as before, and refreshes', async () => {
    const env = makeEnv();
    const flow = await fullFlow(env, new Browser(env), mockGoogle());
    assert.equal(flow.token.scope, 'whim');
    assert.ok(flow.token.refresh_token);
    const res = await refresh(env, flow, flow.token.refresh_token);
    assert.equal(res.status, 200);
    const tok = await res.json();
    assert.equal(tok.scope, 'whim');
    assert.equal((await tools(env, tok.access_token)).status, 200);
  });

  test('a scope Whim does not know is dropped, and whim is always granted', async () => {
    const env = makeEnv();
    const flow = await fullFlow(env, new Browser(env), mockGoogle(), { scope: 'offline_access calendar' });
    assert.equal(flow.token.scope, 'whim offline_access');
  });

  test('a token with offline_access but not whim cannot use /mcp', async () => {
    const env = makeEnv();
    const flow = await fullFlow(env, new Browser(env), mockGoogle(), { scope: 'whim offline_access' });
    // A refresh may narrow the scopes (RFC 6749 section 6). Narrowed to offline_access, the token opens nothing.
    const res = await refresh(env, flow, flow.token.refresh_token, 'offline_access');
    assert.equal(res.status, 200);
    const tok = await res.json();
    assert.equal(tok.scope, 'offline_access');
    const call = await tools(env, tok.access_token);
    assert.equal(call.status, 403);
    assert.match(call.headers.get('www-authenticate'), /error="insufficient_scope", scope="whim"/);
  });

  test('a remembered approval for whim alone does not cover a later request for offline_access', async () => {
    const env = makeEnv();
    const browser = new Browser(env);
    const { clientId } = await fullFlow(env, browser, mockGoogle());
    const same = await browser.fetch((await authorizeUrl(clientId)).url);
    assert.equal(same.status, 302);
    const more = await browser.fetch((await authorizeUrl(clientId, { scope: 'whim offline_access' })).url);
    assert.equal(more.status, 200, 'the approval page shows again');
  });
});

describe('how long a person stays connected', () => {
  const DAY_MS = 24 * 3600_000;
  const DAY_S = 24 * 3600;
  const START = new Date('2026-12-01T20:00:00Z');

  const refresh = (env, flow, refreshToken) =>
    worker.fetch(
      new Request(`${OAUTH_ORIGIN}/token`, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          grant_type: 'refresh_token',
          refresh_token: refreshToken,
          client_id: flow.clientId,
          resource: MCP_RESOURCE,
        }).toString(),
      }),
      env,
      { waitUntil() {} },
    );
  const kvKeys = (env, prefix) => [...env.OAUTH_KV.map.keys()].filter((k) => k.startsWith(prefix));
  // The grant's own expiry (seconds, in the record) and the KV expiry that deletes it (ms).
  const grantExpiry = (env) => {
    const [key] = kvKeys(env, 'grant:');
    const entry = env.OAUTH_KV.map.get(key);
    return { record: JSON.parse(entry.value).expiresAt, kv: entry.expiresAt, key };
  };
  const startFlow = async () => {
    mock.timers.enable({ apis: ['Date'], now: START });
    const env = makeEnv();
    const flow = await fullFlow(env, new Browser(env), mockGoogle());
    mock.restoreAll();
    return { env, flow };
  };
  const nowS = () => Math.floor(Date.now() / 1000);

  test('the lifetimes are 90 days idle and 90 days for a new grant, and the client outlasts them', () => {
    assert.equal(REFRESH_TOKEN_IDLE_TTL_SECONDS, 90 * DAY_S);
    assert.equal(REFRESH_TOKEN_TTL_SECONDS, 90 * DAY_S);
    assert.equal(CLIENT_REGISTRATION_TTL_SECONDS, 180 * DAY_S);
  });

  test('a new grant lasts 90 days', async () => {
    const { env } = await startFlow();
    const g = grantExpiry(env);
    assert.equal(g.record, nowS() + 90 * DAY_S);
    assert.equal(g.kv, g.record * 1000);
  });

  test('a refresh on day 31 works and moves the end of the grant to 90 days later', async () => {
    const { env, flow } = await startFlow();
    mock.timers.tick(31 * DAY_MS);
    const res = await refresh(env, flow, flow.token.refresh_token);
    assert.equal(res.status, 200);
    const tok = await res.json();
    assert.ok(tok.refresh_token && tok.access_token);
    const g = grantExpiry(env);
    assert.equal(g.record, nowS() + 90 * DAY_S);
    assert.equal(g.kv, g.record * 1000);
    // The new access token works on the MCP endpoint.
    const init = await mcp(env, { jsonrpc: '2.0', id: 1, method: 'tools/list' }, tok.access_token);
    assert.equal(init.status, 200);
  });

  test('a person who connects every 60 days stays connected past day 90 and day 200', async () => {
    const { env, flow } = await startFlow();
    let refreshToken = flow.token.refresh_token;
    for (let i = 0; i < 4; i++) {
      mock.timers.tick(60 * DAY_MS);
      const res = await refresh(env, flow, refreshToken);
      assert.equal(res.status, 200, `refresh ${i + 1} on day ${(i + 1) * 60}`);
      refreshToken = (await res.json()).refresh_token;
    }
  });

  test('a grant from before this change (30 days, no refresh yet) is extended at its next refresh', async () => {
    const { env, flow } = await startFlow();
    // Rewrite the grant as the old settings made it: 30 days from the exchange.
    const g = grantExpiry(env);
    const entry = env.OAUTH_KV.map.get(g.key);
    const old = JSON.parse(entry.value);
    old.expiresAt = nowS() + 30 * DAY_S;
    env.OAUTH_KV.map.set(g.key, { ...entry, value: JSON.stringify(old), expiresAt: old.expiresAt * 1000 });
    mock.timers.tick(20 * DAY_MS);
    const res = await refresh(env, flow, flow.token.refresh_token);
    assert.equal(res.status, 200);
    assert.equal(grantExpiry(env).record, nowS() + 90 * DAY_S);
    // Day 70 is past the old end (day 30) and works.
    mock.timers.tick(50 * DAY_MS);
    assert.equal((await refresh(env, flow, (await res.json()).refresh_token)).status, 200);
  });

  test('a grant unused for more than 90 days is refused', async () => {
    const { env, flow } = await startFlow();
    mock.timers.tick(91 * DAY_MS);
    const res = await refresh(env, flow, flow.token.refresh_token);
    assert.equal(res.status, 400);
    assert.equal((await res.json()).error, 'invalid_grant');
  });

  test('a refresh after 80 idle days works, and one after 91 more idle days is refused', async () => {
    const { env, flow } = await startFlow();
    mock.timers.tick(80 * DAY_MS);
    const first = await refresh(env, flow, flow.token.refresh_token);
    assert.equal(first.status, 200);
    const { refresh_token } = await first.json();
    mock.timers.tick(91 * DAY_MS);
    const second = await refresh(env, flow, refresh_token);
    assert.equal(second.status, 400);
    assert.equal((await second.json()).error, 'invalid_grant');
  });

  test('the client registration outlasts a grant that is still live', async () => {
    const { env, flow } = await startFlow();
    const clientKey = `client:${flow.clientId}`;
    const reg = env.OAUTH_KV.map.get(clientKey);
    assert.equal(reg.expiresAt, Date.now() + 180 * DAY_MS);
    // The last use falls just before the half-way renewal (day 89 of 180), the worst case.
    mock.timers.tick(89 * DAY_MS);
    const first = await refresh(env, flow, flow.token.refresh_token);
    assert.equal(first.status, 200);
    assert.equal(env.OAUTH_KV.map.get(clientKey).expiresAt, reg.expiresAt, 'no renewal before half-time');
    // The person returns on the last day the grant is live (89 more days, day 178).
    mock.timers.tick(89 * DAY_MS);
    const second = await refresh(env, flow, (await first.json()).refresh_token);
    assert.equal(second.status, 200, 'the client is still registered');
  });

  test('a refresh after half the registration time renews the client for another 180 days', async () => {
    const { env, flow } = await startFlow();
    const clientKey = `client:${flow.clientId}`;
    mock.timers.tick(60 * DAY_MS);
    let token = flow.token.refresh_token;
    token = (await (await refresh(env, flow, token)).json()).refresh_token;
    mock.timers.tick(60 * DAY_MS);
    token = (await (await refresh(env, flow, token)).json()).refresh_token;
    assert.equal(env.OAUTH_KV.map.get(clientKey).expiresAt, Date.now() + 180 * DAY_MS);
    assert.ok(token);
  });
});
