// Whim admin sign-in checks. The Worker entry (index.js) serves the built dashboard in ./dist to Whim's admins only.
//
// Cloudflare Access sits in front of the custom domain and signs people in.
// This Worker checks Access's sign-in token again on every request, so the site
// refuses everyone if Access is ever misconfigured or removed. Every check fails
// closed: when in doubt, the Worker refuses and serves nothing.
//
// Order of checks:
//   1. Method is GET or HEAD, else 405.
//   2. TEAM_DOMAIN, POLICY_AUD and ADMIN_EMAILS are set and well formed, else 503.
//   3. The cf-access-jwt-assertion header is present, else 403.
//   4. The token verifies (RS256, Access keys, issuer, audience, expiry), else 403.
//   5. The token's email is on the ADMIN_EMAILS allow list, else 403.
//   6. Serve the asset with strict security headers. The path /log (or /log/) serves the
//      activity log from the LOG store instead (see log.js). It passes the same checks first.

import { createRemoteJWKSet, jwtVerify } from 'jose';
import { isLogPath, logHtml, readLog, readOnly } from './log.js';

const TEAM_DOMAIN_RE = /^https:\/\/[a-z0-9-]+\.cloudflareaccess\.com$/;
const EMAIL_RE = /^[^\s@,]+@[^\s@,]+$/;
const TOKEN_HEADER = 'cf-access-jwt-assertion';
// Access tokens are about 1 KB. Refuse anything far larger before parsing it.
const MAX_TOKEN_CHARS = 8192;

export const NOT_CONFIGURED_TEXT = 'Admin sign-in is not configured.';

export const CSP =
  "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline' https://fonts.googleapis.com; " +
  "font-src https://fonts.gstatic.com; connect-src 'self'; img-src 'self' data:; base-uri 'none'; " +
  "form-action 'none'; frame-ancestors 'none'";

export const PAGE_HEADERS = Object.freeze({
  'X-Robots-Tag': 'noindex, nofollow',
  'X-Frame-Options': 'DENY',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Cache-Control': 'no-store',
  'Content-Security-Policy': CSP,
});

const REFUSAL_HEADERS = Object.freeze({
  'Content-Type': 'text/plain; charset=utf-8',
  'X-Robots-Tag': 'noindex, nofollow',
  'X-Frame-Options': 'DENY',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Cache-Control': 'no-store',
  'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'",
});

// ---------- helpers (exported for the entry and tests) ----------

export function refuse(status, text, extra) {
  return new Response(text, { status, headers: { ...REFUSAL_HEADERS, ...extra } });
}

const forbidden = () => refuse(403, 'Forbidden.');

// Reads the three settings. Returns null when any one is missing or malformed.
export function readSettings(env) {
  const teamDomain = env && env.TEAM_DOMAIN;
  const aud = env && env.POLICY_AUD;
  const emails = env && env.ADMIN_EMAILS;
  if (typeof teamDomain !== 'string' || !TEAM_DOMAIN_RE.test(teamDomain)) return null;
  if (typeof aud !== 'string' || aud.trim() === '' || aud !== aud.trim()) return null;
  const allow = parseEmails(emails);
  if (!allow) return null;
  return { teamDomain, aud, allow };
}

// Splits the comma-separated allow list. Returns null if it is empty or any entry is not an address,
// so a typo in the secret closes the site instead of silently dropping an admin or letting junk match.
export function parseEmails(value) {
  if (typeof value !== 'string') return null;
  const list = value.split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
  if (list.length === 0 || !list.every((e) => EMAIL_RE.test(e))) return null;
  return new Set(list);
}

// One remote key set per team domain, kept for the life of the isolate so keys are fetched once and cached by jose.
const keySets = new Map();
export function remoteKeySet(teamDomain) {
  let set = keySets.get(teamDomain);
  if (!set) {
    set = createRemoteJWKSet(new URL(`${teamDomain}/cdn-cgi/access/certs`));
    keySets.set(teamDomain, set);
  }
  return set;
}

// ---------- the handler ----------

// deps.getKey replaces the Access key set (tests pass a local key set). deps.log replaces console.
export async function handle(request, env, deps = {}) {
  const log = deps.log || console;

  if (request.method !== 'GET' && request.method !== 'HEAD') {
    log.warn('admin: refused, method not allowed');
    return refuse(405, 'Method not allowed.', { Allow: 'GET, HEAD' });
  }

  const settings = readSettings(env);
  if (!settings) {
    log.warn('admin: refused, settings missing or malformed');
    return refuse(503, NOT_CONFIGURED_TEXT);
  }

  const token = request.headers.get(TOKEN_HEADER);
  if (!token) {
    log.warn('admin: refused, no Access token');
    return forbidden();
  }
  if (token.length > MAX_TOKEN_CHARS) {
    log.warn('admin: refused, Access token too long');
    return forbidden();
  }

  let payload;
  try {
    const key = deps.getKey || remoteKeySet(settings.teamDomain);
    ({ payload } = await jwtVerify(token, key, {
      issuer: settings.teamDomain,
      audience: settings.aud,
      algorithms: ['RS256'],
      requiredClaims: ['exp'],
    }));
  } catch (err) {
    // Log the error code and claim name only. Never the token, its payload, or the message text.
    const code = (err && err.code) || 'ERR_UNKNOWN';
    const claim = err && typeof err.claim === 'string' ? ` (${err.claim})` : '';
    log.warn(`admin: refused, token failed verification: ${code}${claim}`);
    return forbidden();
  }

  const email = typeof payload.email === 'string' ? payload.email.trim().toLowerCase() : '';
  if (!email || !settings.allow.has(email)) {
    log.warn('admin: refused, token email not on the allow list');
    return forbidden();
  }

  if (isLogPath(new URL(request.url).pathname)) return serveLog(request, env, log);

  const asset = await env.ASSETS.fetch(request);
  const res = new Response(asset.body, asset);
  for (const [name, value] of Object.entries(PAGE_HEADERS)) res.headers.set(name, value);
  return res;
}

// The activity log. handle() calls this only after every check above has passed.
// It reads the LOG store through a wrapper that has list and get only.
async function serveLog(request, env, log) {
  const head = request.method === 'HEAD';
  const fail = (text) => {
    const res = refuse(500, text);
    return head ? new Response(null, res) : res;
  };
  if (!env.LOG) {
    log.error('admin: log refused, LOG binding missing');
    return fail('Log storage is not configured.');
  }
  let entries;
  try {
    entries = await readLog(readOnly(env.LOG));
  } catch (err) {
    // Log the error name only. The message could carry stored text.
    log.error('admin: log read failed', (err && err.name) || 'Error');
    return fail('Server error.');
  }
  const asJson = new URL(request.url).searchParams.get('format') === 'json';
  const body = asJson ? JSON.stringify({ entries }, null, 2) : logHtml(entries);
  const type = asJson ? 'application/json; charset=utf-8' : 'text/html; charset=utf-8';
  return new Response(head ? null : body, {
    status: 200,
    headers: { ...PAGE_HEADERS, 'Content-Type': type },
  });
}
