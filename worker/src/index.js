// Whim Worker. It serves one host, OAUTH_HOST (whim.finlaycrasnier.com): public pages,
// per-user Google sign-in and the MCP server at /mcp (see oauth.js and mcp.js).
// A request for any other host gets a plain 404.
//
// Every tool call, pick and reply is written to the LOG store. The admin Worker (admin/)
// shows that log behind Cloudflare Access. This Worker has no log page. The log is best-effort: it goes out after
// the response, and a failed KV write never fails a call (see requestLog).
//
// For a signed-in person, get_activity_recommendation picks from the activities in the database (DB, see
// matching/), and the MCP tools record each request, pick, reply, outcome and request for details there
// (see records.js). A database fault never fails a tool call: Whim then answers that it could not pick.

import { CATALOGUE } from './catalogue.js';
import { CARD_PNGS } from './card-assets.js';
import { LOG_TTL_SECONDS, OAUTH_HOST } from './host.js';
import { signInLimit } from './limits.js';
import { handleMcp } from './mcp.js';
import { pickActivity } from './matching/index.js';
import { SITE_PAGES } from './site.js';
import { BRAND_CSP, brandAsset, brandPage } from './brand.js';

const LOG_PREFIX = 'log:';
const MAX_COMMENT_CHARS = 500;
const MAX_FEEDBACK_TEXT_CHARS = 300;
const MAX_UA_CHARS = 300;

const CARD_TITLE = 'Activity Recommendation';
const CARD_TIME_ZONE = 'America/Los_Angeles';

// 600x400 flat-colour PNG (1-bit palette, colour #3B6E8F), built with Python zlib/struct.
const PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAlgAAAGQAQMAAABI+4zbAAAAA1BMVEU7bo8JPe8zAAAANElEQVR42u3BAQ0AAADCoPdPbQ8HFAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAjwZ2wAABTwrGEAAAAABJRU5ErkJggg==';

const CSP =
  "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'";

const BASE_HEADERS = Object.freeze({
  'X-Robots-Tag': 'noindex, nofollow',
  'Cache-Control': 'no-store',
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff',
});

// HMAC keys shorter than this are treated as missing (the provider needs 32 characters).
const MIN_COOKIE_KEY_CHARS = 32;

// ---------- pure helpers (exported for tests) ----------

export function escapeHtml(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

// Cut to at most `max` Unicode code points, so a surrogate pair is never split.
export function cut(value, max) {
  const chars = Array.from(String(value));
  return chars.length > max ? chars.slice(0, max).join('') : String(value);
}

// Calendar date (YYYY-MM-DD) in San Francisco at the given instant. It is the date in the old recommendation id
// format (sf01-2026-11-28, see RECOMMENDATION_ID_PATTERN in mcp.js), which stored ids keep. Picks use the city of
// each request (cities.js).
export function todayInLosAngeles(now) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: CARD_TIME_ZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(now);
  const get = (type) => parts.find((p) => p.type === type).value;
  return `${get('year')}-${get('month')}-${get('day')}`;
}

// Validate feedback fields. done is yes, no or unknown (the agent does not know whether the person went).
// Returns { ok: true, data } or { ok: false, error }.
export function validateFeedback(input) {
  const { done, again, rating, comment } = input || {};
  if (done !== 'yes' && done !== 'no' && done !== 'unknown') return { ok: false, error: 'Invalid done: use yes, no or unknown.' };
  const data = { done };

  if (again !== undefined && again !== null) {
    if (again !== 'yes' && again !== 'no') return { ok: false, error: 'Invalid again: use yes or no.' };
    data.again = again;
  }

  if (rating !== undefined && rating !== null && rating !== '') {
    let n = NaN;
    if (typeof rating === 'number' && Number.isInteger(rating)) n = rating;
    else if (typeof rating === 'string' && /^[1-5]$/.test(rating)) n = Number(rating);
    if (!(n >= 1 && n <= 5)) return { ok: false, error: 'Invalid rating: use a whole number from 1 to 5.' };
    data.rating = n;
  }

  if (comment !== undefined && comment !== null) {
    if (typeof comment !== 'string') return { ok: false, error: 'Invalid comment: use text.' };
    const c = cut(comment.trim(), MAX_COMMENT_CHARS);
    if (c) data.comment = c;
  }

  for (const key of ['liked', 'disliked', 'reason']) {
    const v = input?.[key];
    if (v === undefined || v === null) continue;
    if (typeof v !== 'string') return { ok: false, error: `Invalid ${key}: use text.` };
    const t = cut(v.trim(), MAX_FEEDBACK_TEXT_CHARS);
    if (t) data[key] = t;
  }
  return { ok: true, data };
}

// ---------- responses ----------

export function headersFor(contentType, extra) {
  const h = new Headers(BASE_HEADERS);
  h.set('Content-Type', contentType);
  if (contentType.startsWith('text/html')) h.set('Content-Security-Policy', CSP);
  if (extra) for (const [k, v] of Object.entries(extra)) h.set(k, v);
  return h;
}

// Headers for an HTML page in the Whim shell on OAUTH_HOST: the usual security headers,
// with a CSP that also allows this host's fonts, and no framing.
export function brandHeaders() {
  return headersFor('text/html; charset=utf-8', { 'Content-Security-Policy': BRAND_CSP, 'X-Frame-Options': 'DENY' });
}

export function brandPageHtml(title, body, hero = false) {
  return brandPage({ title, body, hero, escapeHtml });
}

function text(body, status = 200, extra) {
  return new Response(body, { status, headers: headersFor('text/plain; charset=utf-8', extra) });
}

const notFound = () => text('Not found', 404);
const methodNotAllowed = (methods) => text('Method not allowed', 405, { Allow: methods.join(', ') });

// ---------- storage ----------

function randomHex(bytes) {
  const a = crypto.getRandomValues(new Uint8Array(bytes));
  return Array.from(a, (x) => x.toString(16).padStart(2, '0')).join('');
}

// The log of one MCP request. Each log entry expires 90 days after it is written (LOG_TTL_SECONDS).
// The log is best-effort. The free plan allows 1,000 KV writes a day, and a call must work when they run out:
// - write(kind, data) only keeps the entry, with the time it was made. It never touches KV and never throws, so
//   it can never come before or hold up a database write.
// - flush() writes the kept entries once the answer is ready. With a ctx it hands them to ctx.waitUntil, so
//   they go out after the response. Without one (tests) it returns a promise to await. A failed write is
//   dropped with a console line and never reaches the call.
function requestLog(env, request, route, ctx) {
  const pending = [];
  const put = async (entry) => {
    try {
      await env.LOG.put(`${LOG_PREFIX}${entry.ts}:${randomHex(4)}`, JSON.stringify(entry), {
        expirationTtl: LOG_TTL_SECONDS,
      });
    } catch (err) {
      console.error('whim: log write failed', err && err.name);
    }
  };
  return {
    write: async (kind, data) => {
      const ua = cut(request.headers.get('user-agent') ?? '', MAX_UA_CHARS);
      pending.push({ ts: new Date().toISOString(), kind, method: request.method, route, data, userAgent: ua });
    },
    flush: () => {
      const entries = pending.splice(0);
      if (entries.length === 0 || !env.LOG) return Promise.resolve();
      const done = Promise.all(entries.map(put)).then(() => {});
      if (ctx && typeof ctx.waitUntil === 'function') {
        try {
          ctx.waitUntil(done);
          return Promise.resolve();
        } catch {
          // No waitUntil after all: the caller awaits the writes instead.
        }
      }
      return done;
    },
  };
}

// Read the body up to `max` bytes. Returns null when it is larger.
async function readBodyLimited(request, max) {
  if (!request.body) return new Uint8Array(0);
  const reader = request.body.getReader();
  const chunks = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > max) {
      await reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) {
    out.set(c, off);
    off += c.byteLength;
  }
  return out;
}

// ---------- handlers ----------

// Everything handleMcp needs (exported so tests can drive the handler without OAuth). `route` labels the log entries, `origin` + `base` build the
// image URL, and `logData` is merged into every entry: the userId and the agent (the OAuth client's cleaned name, see
// agentName in oauth.js, or null), so each log entry says which agent made the call. `ctx` is the request's execution context: with it the log
// entries go out after the response (see requestLog).
export function mcpDeps(env, request, { route, origin, base, logData, ctx }) {
  const log = requestLog(env, request, route, ctx);
  return {
    json: (value, status) => new Response(JSON.stringify(value), { status, headers: headersFor('application/json') }),
    accepted: () => new Response(null, { status: 202, headers: headersFor('application/json') }),
    writeLog: (kind, data) => log.write(kind, logData ? { ...data, ...logData } : data),
    flushLog: log.flush,
    readBodyLimited,
    now: () => new Date(),
    findEntry: (entryId) => CATALOGUE.find((e) => e.id === entryId) ?? null,
    matchActivity: pickActivity,
    validateFeedback,
    cut,
    origin,
    base,
    cardTitle: CARD_TITLE,
    cardPngs: CARD_PNGS,
    db: env.DB ?? null,
    // The Worker's static assets (wrangler.jsonc): the session cards that scripts/build-cards.mjs draws.
    assets: env.ASSETS ?? null,
    // The collector's own cards (collector/), one JPEG per collected activity, read by a pick that has no session card.
    cards: env.CARDS ?? null,
    // Workers AI, for the model check on each pick (matching/check.js). Without it the check is skipped.
    ai: env.AI ?? null,
    userId: (logData && logData.userId) ?? null,
    // The agent's name, stored with each request (requests.agent).
    agent: (logData && typeof logData.agent === 'string' && logData.agent) || null,
  };
}

// ---------- OAuth host ----------

// True when every secret and binding the OAuth host needs is present.
export function oauthConfigured(env) {
  const set = (v) => typeof v === 'string' && v !== '';
  return (
    set(env.GOOGLE_CLIENT_ID) &&
    set(env.GOOGLE_CLIENT_SECRET) &&
    typeof env.COOKIE_ENCRYPTION_KEY === 'string' &&
    env.COOKIE_ENCRYPTION_KEY.length >= MIN_COOKIE_KEY_CHARS &&
    Boolean(env.OAUTH_KV) &&
    Boolean(env.LOG)
  );
}

let oauthProvider;
const cardBytes = new Map();

// The provider is loaded on the first request that needs it, so the public pages never depend on it.
async function handleOAuthHost(request, env, ctx) {
  // Public pages (home, privacy, terms), the placeholder image, the icons and the fonts
  // need no sign-in and no secrets, so they work even before the OAuth secrets are set.
  // Nothing here is logged.
  const { pathname } = new URL(request.url);
  // A designed card photo, /cards/<entry id>-<hash>.jpg (none ships today), the generic
  // /cards/placeholder-<hash>.png, and, once the build script finds their files, the interview pictures
  // (interview1, interview2) and the first-pick card (placeholderfirst). Every key of CARD_PNGS is served the same way.
  // The hash and the extension are part of the URL, so the fingerprinted URL never changes and caches for a year.
  // Same method rules as /image.png. Any other /cards/ path, including a wrong hash or a wrong extension,
  // gets the normal 404.
  const cardMatch = /^\/cards\/([a-z0-9]+?)-([0-9a-f]{8})\.(jpg|png)$/.exec(pathname);
  const card =
    cardMatch && Object.prototype.hasOwnProperty.call(CARD_PNGS, cardMatch[1]) ? CARD_PNGS[cardMatch[1]] : undefined;
  if (card !== undefined && cardMatch[2] === card.hash && cardMatch[3] === card.ext) {
    if (request.method !== 'GET' && request.method !== 'HEAD') return methodNotAllowed(['GET', 'HEAD']);
    let bytes = cardBytes.get(cardMatch[1]);
    if (bytes === undefined) {
      bytes = Uint8Array.from(atob(card.base64), (c) => c.charCodeAt(0));
      cardBytes.set(cardMatch[1], bytes);
    }
    return new Response(bytes, { status: 200, headers: headersFor(card.type, { 'Cache-Control': 'public, max-age=31536000, immutable' }) });
  }
  // A collected activity's own card, /cards/c/<public id>-<hash>.jpg, from the CARDS key-value store that the
  // collector writes. The hash is part of the key, so the URL never changes and caches for a year.
  const collected = /^\/cards\/c\/([a-z0-9]{1,40}-[0-9a-f]{8})\.jpg$/.exec(pathname);
  if (collected && env.CARDS) {
    if (request.method !== 'GET' && request.method !== 'HEAD') return methodNotAllowed(['GET', 'HEAD']);
    const value = await env.CARDS.get(`card/${collected[1]}`, 'arrayBuffer');
    if (value) return new Response(value, { status: 200, headers: headersFor('image/jpeg', { 'Cache-Control': 'public, max-age=31536000, immutable' }) });
  }
  const asset = brandAsset(pathname);
  if (Object.prototype.hasOwnProperty.call(SITE_PAGES, pathname) || pathname === '/image.png' || asset) {
    if (request.method !== 'GET' && request.method !== 'HEAD') return methodNotAllowed(['GET', 'HEAD']);
    if (pathname === '/image.png') {
      const bytes = Uint8Array.from(atob(PNG_BASE64), (c) => c.charCodeAt(0));
      return new Response(bytes, { status: 200, headers: headersFor('image/png') });
    }
    if (asset) {
      const extra = { 'Cache-Control': asset.cache };
      if (asset.csp) extra['Content-Security-Policy'] = asset.csp;
      return new Response(asset.body, { status: 200, headers: headersFor(asset.type, extra) });
    }
    const { title, body, hero } = SITE_PAGES[pathname];
    return new Response(brandPageHtml(title, body, hero), { status: 200, headers: brandHeaders() });
  }
  if (!oauthConfigured(env)) return text('Service unavailable', 503); // fail closed, no detail
  const wait = await signInLimit(request, env, pathname);
  if (wait !== null) return text('Too many sign-in requests. Try again later.', 429, { 'Retry-After': String(wait) });
  if (!oauthProvider) {
    const { createOAuthProvider } = await import('./oauth.js');
    oauthProvider = createOAuthProvider({
      headersFor,
      brandHeaders,
      brandPage: brandPageHtml,
      escapeHtml,
      cut,
      readBodyLimited,
      handleMcp,
      mcpDeps: (request, env, userId, ctx, agent = null) => {
        const origin = new URL(request.url).origin;
        return mcpDeps(env, request, { route: '/mcp', origin, base: '', logData: { userId, agent }, ctx });
      },
    });
  }
  return oauthProvider.fetch(request, env, ctx ?? { waitUntil() {}, passThroughOnException() {} });
}

export default {
  async fetch(request, env, ctx) {
    let res;
    try {
      const e = env ?? {};
      const url = new URL(request.url);
      if (url.hostname === OAUTH_HOST && url.protocol === 'http:') {
        // Before anything else: no metadata, page or cookie is ever served over http.
        url.protocol = 'https:';
        res = new Response(null, { status: 308, headers: headersFor('text/plain; charset=utf-8', { Location: url.href }) });
      } else {
        res = url.hostname === OAUTH_HOST ? await handleOAuthHost(request, e, ctx) : notFound();
      }
    } catch (err) {
      console.error('whim: unhandled error', err && err.name);
      res = text('Internal error', 500);
    }
    if (request.method === 'HEAD') return new Response(null, { status: res.status, headers: res.headers });
    return res;
  },
};
