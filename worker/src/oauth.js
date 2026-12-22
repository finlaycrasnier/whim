// OAuth 2.1 for whim.finlaycrasnier.com, so anyone can connect Whim to an MCP client
// (such as Muse) by signing in with Google. Built on @cloudflare/workers-oauth-provider.
//
// The provider owns the metadata documents, /token, /register (dynamic client
// registration) and the bearer-token check on /mcp. This file owns /authorize, where
// the user approves the client, and /callback, where Google sends the user back.
//
// Flow, in the order the MCP security best practices require (consent before any
// redirect to Google, so a client that registered itself cannot use Whim's Google
// app without the user seeing its name):
//   GET  /authorize  validate the client request, show the approval page (or skip it
//                    when this browser already approved this client and redirect URI)
//   POST /authorize  Allow: save the request with a single-use state, redirect to Google
//                    Cancel: redirect back to the client with error=access_denied
//   GET  /callback   check state, exchange Google's code server-side, check the ID
//                    token, save the user, issue the code to the client
//
// The approval page's CSRF token is the provider's consent handle: 256 random bits,
// single use, ten minutes, bound to this browser by a __Host- cookie. The Google state
// works the same way. Neither is signed with our key because both live server-side in
// OAUTH_KV and are worthless without the browser's cookie. COOKIE_ENCRYPTION_KEY signs
// the remembered-approval cookie.
//
// Nothing here logs a token, code, secret or email address.

import {
  OAuthProvider,
  AuthorizationError,
  CimdFetchError,
  authorizationErrorRedirect,
  insufficientScope,
} from '@cloudflare/workers-oauth-provider';

export const OAUTH_ORIGIN = 'https://whim.finlaycrasnier.com';
export const MCP_RESOURCE = `${OAUTH_ORIGIN}/mcp`;
export const CALLBACK_URL = `${OAUTH_ORIGIN}/callback`;
export const WHIM_SCOPE = 'whim';
// Listed in the authorization server metadata so that clients such as Claude and ChatGPT ask for a refresh token.
// Every grant gets a refresh token anyway. offline_access is granted only when the client asks for it, it opens
// nothing at /mcp (that still needs whim), and the protected resource metadata never lists it.
export const OFFLINE_ACCESS_SCOPE = 'offline_access';
export const GOOGLE_AUTHORIZE_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
export const GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token';
export const GOOGLE_SCOPES = 'openid email profile';
export const USER_KEY_PREFIX = 'whim-user:';
export const SUB_KEY_PREFIX = 'whim-sub:';

const GOOGLE_ISSUERS = Object.freeze(['https://accounts.google.com', 'accounts.google.com']);
const GOOGLE_TIMEOUT_MS = 10_000;
const MAX_GOOGLE_RESPONSE_CHARS = 64 * 1024;
const MAX_IAT_SKEW_MS = 5 * 60 * 1000;
const MAX_FORM_BYTES = 2048;
const REMEMBER_SECONDS = 30 * 24 * 60 * 60;
const DAY_SECONDS = 24 * 60 * 60;
// How long a person stays connected. The library default is a refresh token that ends 30 days
// after the code exchange, however often it is used. This idle lifetime moves the end of the
// grant to 90 days after each refresh, so a person who uses Whim is never signed out.
export const REFRESH_TOKEN_IDLE_TTL_SECONDS = 90 * DAY_SECONDS;
// Sets the end of a new grant before its first refresh. It matches the idle lifetime, so a new
// grant lasts 90 days with no use and every later refresh restarts the 90 days.
export const REFRESH_TOKEN_TTL_SECONDS = 90 * DAY_SECONDS;
// How long a dynamically registered client (for example Muse) stays registered. The library
// renews a registration on a token request once half of this time has passed. A person could
// last use Whim just before that point and come back after up to the idle lifetime, so the
// registration must outlast half of itself plus the idle lifetime. That needs twice the idle
// lifetime. At 90 days a returning person could find the client gone and see invalid_client.
export const CLIENT_REGISTRATION_TTL_SECONDS = 2 * REFRESH_TOKEN_IDLE_TTL_SECONDS;
const MAX_EMAIL_CHARS = 320;
const MAX_NAME_CHARS = 200;
// Google's sub is ASCII digits. It is checked so it is safe as part of a KV key.
const GOOGLE_SUB_RE = /^[A-Za-z0-9_-]{1,255}$/;
// Whim's own user id: `u_` + 128 random bits in hex. It is the userId the provider
// puts in tokens (`userId:grantId:secret`), KV keys and log entries, so the Google sub
// never leaves OAUTH_KV.
export const USER_ID_RE = /^u_[0-9a-f]{32}$/;

// The approval page CSP. It has no form-action: browsers check form-action against
// every redirect after the form posts, and Allow redirects to Google and then on to the
// client's own redirect URI, which can be any registered host. The page runs no script
// and every client-supplied value is escaped, so nothing can inject a form. Fonts and
// icons come from this host only.
const CONSENT_CSP =
  "default-src 'none'; img-src 'self'; font-src 'self'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'";

// A sign-in failure whose reason is safe to log (a fixed string, never data).
class SignInError extends Error {
  constructor(reason, code = 'server_error') {
    super(reason);
    this.name = 'SignInError';
    this.reason = reason;
    this.code = code;
  }
}

function base64url(bytes) {
  let binary = '';
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64url(value) {
  const b64 = value.replace(/-/g, '+').replace(/_/g, '/');
  const binary = atob(b64 + '='.repeat((4 - (b64.length % 4)) % 4));
  return Uint8Array.from(binary, (c) => c.charCodeAt(0));
}

// The scopes Whim grants for a request: always whim, plus offline_access when the client asked for it. Any other
// scope the client asked for is dropped. A client that asks for whim alone (Muse) gets exactly what it got before.
export const grantedScopes = (requested) =>
  Array.isArray(requested) && requested.includes(OFFLINE_ACCESS_SCOPE) ? [WHIM_SCOPE, OFFLINE_ACCESS_SCOPE] : [WHIM_SCOPE];

const randomToken = (bytes) => base64url(crypto.getRandomValues(new Uint8Array(bytes)));

export async function s256(verifier) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
  return base64url(new Uint8Array(digest));
}

// Check the ID token claims Whim relies on. The token comes straight from Google's
// token endpoint over TLS in exchange for our client secret, so OpenID Connect Core
// 3.1.3.7 lets TLS stand in for the signature check. Returns { sub, email, name }.
export function checkIdToken(idToken, { clientId, nonce, now }) {
  if (typeof idToken !== 'string') throw new SignInError('id_token_missing');
  const parts = idToken.split('.');
  if (parts.length !== 3) throw new SignInError('id_token_malformed');
  let claims;
  try {
    claims = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(fromBase64url(parts[1])));
  } catch {
    throw new SignInError('id_token_malformed');
  }
  if (claims === null || typeof claims !== 'object') throw new SignInError('id_token_malformed');
  if (!GOOGLE_ISSUERS.includes(claims.iss)) throw new SignInError('id_token_iss');
  const audOk = Array.isArray(claims.aud) ? claims.aud.includes(clientId) : claims.aud === clientId;
  if (!audOk) throw new SignInError('id_token_aud');
  if ((Array.isArray(claims.aud) || claims.azp !== undefined) && claims.azp !== clientId)
    throw new SignInError('id_token_azp');
  if (typeof claims.exp !== 'number' || claims.exp * 1000 <= now) throw new SignInError('id_token_exp');
  if (typeof claims.iat !== 'number' || claims.iat * 1000 > now + MAX_IAT_SKEW_MS) throw new SignInError('id_token_iat');
  if (typeof claims.nonce !== 'string' || claims.nonce !== nonce) throw new SignInError('id_token_nonce');
  if (typeof claims.sub !== 'string' || !GOOGLE_SUB_RE.test(claims.sub)) throw new SignInError('id_token_sub');
  if (claims.email_verified !== true && claims.email_verified !== 'true')
    throw new SignInError('email_unverified', 'access_denied');
  if (typeof claims.email !== 'string' || claims.email === '' || claims.email.length > MAX_EMAIL_CHARS)
    throw new SignInError('id_token_email');
  const name = typeof claims.name === 'string' ? Array.from(claims.name).slice(0, MAX_NAME_CHARS).join('') : '';
  return { sub: claims.sub, email: claims.email, name };
}

// Exchange Google's authorization code (with our PKCE verifier) for an ID token.
// The access token in the reply is ignored and never stored.
async function exchangeGoogleCode(env, code, verifier, nonce) {
  let res;
  try {
    res = await fetch(GOOGLE_TOKEN_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        code,
        client_id: env.GOOGLE_CLIENT_ID,
        client_secret: env.GOOGLE_CLIENT_SECRET,
        redirect_uri: CALLBACK_URL,
        code_verifier: verifier,
      }),
      signal: AbortSignal.timeout(GOOGLE_TIMEOUT_MS),
    });
  } catch {
    throw new SignInError('token_fetch_failed');
  }
  if (!res.ok) throw new SignInError(`token_http_${res.status}`);
  const body = await res.text();
  if (body.length > MAX_GOOGLE_RESPONSE_CHARS) throw new SignInError('token_too_large');
  let data;
  try {
    data = JSON.parse(body);
  } catch {
    throw new SignInError('token_not_json');
  }
  return checkIdToken(data && data.id_token, { clientId: env.GOOGLE_CLIENT_ID, nonce, now: Date.now() });
}

function newUserId() {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return `u_${Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')}`;
}

// Map the Google sub to Whim's internal user id, creating one on first sign-in, and save
// a minimal user record (id, email, name, created) under that id. Writes only on change.
// Returns the internal id.
async function saveUser(env, { sub, email, name }) {
  const subKey = `${SUB_KEY_PREFIX}${sub}`;
  let userId = await env.OAUTH_KV.get(subKey);
  if (typeof userId !== 'string' || !USER_ID_RE.test(userId)) {
    userId = newUserId();
    await env.OAUTH_KV.put(subKey, userId);
  }
  const key = `${USER_KEY_PREFIX}${userId}`;
  let existing = null;
  try {
    existing = await env.OAUTH_KV.get(key, { type: 'json' });
  } catch {
    existing = null; // a corrupt record is replaced
  }
  if (existing && existing.email === email && existing.name === name) return userId;
  const created = existing && typeof existing.created === 'string' ? existing.created : new Date().toISOString();
  await env.OAUTH_KV.put(key, JSON.stringify({ id: userId, email, name, created }));
  return userId;
}

// The approval page body. h: { escapeHtml, brandPage(title, body) }. Every value in
// `details` comes from the client's registration or request, so each one is escaped.
export function consentPageHtml(h, details, handle) {
  const e = h.escapeHtml;
  const name = e(details.clientName);
  const host = e(details.redirectHost);
  const origin = details.clientDomain
    ? `${e(details.clientDomain)} published this app. If you say yes, Whim hands access to <strong>${host}</strong>.`
    : `This app gave Whim its own name, and Whim has no way to check it. If you say yes, Whim hands access to <strong>${host}</strong>.`;
  const loopback = details.redirectIsLoopback
    ? '<p class="warn"><strong>This sends access to an app on your computer.</strong> Continue only if you just started connecting Whim from it.</p>\n'
    : '';
  return h.brandPage(
    'Connect whim',
    `<h1>Let ${name} use whim?</h1>
<p class="lead"><strong>${name}</strong> will ask Whim for things to do, then tell Whim what you thought of them.</p>
<p class="note">${origin}</p>
${loopback}<p>Next you sign in with Google, so Whim knows it’s you. Google passes on your name and email address.</p>
<form method="post" action="/authorize">
<input type="hidden" name="handle" value="${e(handle)}">
<div class="actions">
<button class="btn btn-primary" type="submit" name="decision" value="allow">Allow</button>
<button class="btn btn-secondary" type="submit" name="decision" value="cancel">Cancel</button>
</div>
</form>`,
  );
}

// ---------- the agent's name ----------

// The longest agent name Whim stores (requests.agent, migration 0011).
const AGENT_MAX_CHARS = 40;
const URL_IN_TEXT_RE = /[a-z][a-z0-9+.-]*:\/\/[^\s]*/gi;
// A word this long with a digit in it looks like an id or a token, not a name.
const TOKEN_WORD_RE = /^(?=.*\d)\S{20,}$/;

const hostOf = (url) => {
  try {
    return new URL(url).hostname;
  } catch {
    return '';
  }
};

// The name of the agent that made a grant, as Whim stores and logs it: a URL becomes its host (never its path or
// query), then only ASCII letters, digits, spaces, dots and hyphens stay, a word that looks like a token goes, and the
// rest is lower-cased and cut to AGENT_MAX_CHARS. A value with an @ may be an email address, so it gives null, as
// does anything that leaves nothing. Returns the name or null.
export function agentName(value) {
  if (typeof value !== 'string' || value.includes('@')) return null;
  const words = value
    .replace(URL_IN_TEXT_RE, (url) => ` ${hostOf(url)} `)
    .replace(/[^A-Za-z0-9 .-]/g, '')
    .split(' ')
    .filter((w) => w !== '' && !TOKEN_WORD_RE.test(w));
  const name = words.join(' ').toLowerCase().slice(0, AGENT_MAX_CHARS).trim();
  return name === '' ? null : name;
}

// The agent of a Client ID Metadata Document client from its client id alone: the host of the https URL. A
// registered client's id is random and names nothing: null.
export function agentFromClientId(clientId) {
  if (typeof clientId !== 'string' || !clientId.startsWith('https://')) return null;
  return agentName(hostOf(clientId));
}

// The agent of an MCP call, from the grant's props and what the provider verified about the token (ctx.auth). A grant
// from before the agent prop has none: the client id then names the agent when it is a metadata document URL. A
// registered client's id names nothing, and looking up its name would read KV on every call: null.
export function agentForCall(props, auth) {
  if (props && typeof props.agent === 'string') return agentName(props.agent);
  return agentFromClientId(auth && auth.clientId);
}

// The agent's name for a new grant, read once at sign-in: the client's registered name (client_name, or the name in
// its metadata document), else the host of its metadata document URL. A failed lookup never stops the sign-in.
async function clientAgent(oauth, clientId) {
  try {
    const client = await oauth.lookupClient(clientId);
    return agentName(client && client.clientName) ?? agentFromClientId(clientId);
  } catch {
    return agentFromClientId(clientId);
  }
}

// h: { headersFor, brandHeaders, brandPage, escapeHtml, readBodyLimited, handleMcp, mcpDeps(request, env, userId, ctx, agent) }
export function createOAuthProvider(h) {
  function errorPage(status, message) {
    const body = h.brandPage(
      'Sign-in problem',
      `<h1>Sign-in problem</h1>
<p>${h.escapeHtml(message)}</p>
<p class="meta">Close this window and connect Whim again from your app.</p>`,
    );
    return new Response(body, { status, headers: h.brandHeaders() });
  }

  const plain = (body, status, extra) => new Response(body, { status, headers: h.headersFor('text/plain; charset=utf-8', extra) });
  const notFound = () => plain('Not found', 404);
  // A page on this host that does not exist. The MCP endpoint keeps the plain 404 above.
  const notFoundPage = () =>
    new Response(
      h.brandPage(
        'Page not found',
        `<h1>Page not found</h1>
<p>There is no page at this address.</p>
<p><a href="/">Go to the Whim home page</a></p>`,
      ),
      { status: 404, headers: h.brandHeaders() },
    );
  const methodNotAllowed = (methods) => plain('Method not allowed', 405, { Allow: methods.join(', ') });

  // A 302 carrying the provider's cookie headers plus our usual security headers.
  function redirect(location, from) {
    const headers = h.headersFor('text/plain; charset=utf-8');
    if (from) for (const c of from.getSetCookie()) headers.append('Set-Cookie', c);
    headers.set('Location', location);
    return new Response(null, { status: 302, headers });
  }

  const rememberOptions = (env) => ({ secret: env.COOKIE_ENCRYPTION_KEY, maxAgeSeconds: REMEMBER_SECONDS });

  // Save the approved request with a single-use state and send the browser to Google.
  async function startGoogle(env, oauth, authRequest, headers) {
    const verifier = randomToken(32);
    const nonce = randomToken(16);
    const upstream = await oauth.beginUpstream(authRequest, { data: { verifier, nonce }, headers });
    const google = new URL(GOOGLE_AUTHORIZE_URL);
    google.search = new URLSearchParams({
      client_id: env.GOOGLE_CLIENT_ID,
      redirect_uri: CALLBACK_URL,
      response_type: 'code',
      scope: GOOGLE_SCOPES,
      state: upstream.state,
      nonce,
      code_challenge: await s256(verifier),
      code_challenge_method: 'S256',
      prompt: 'select_account',
    }).toString();
    return redirect(google.href, upstream.headers);
  }

  async function showAuthorize(request, env, oauth) {
    const parsed = await oauth.parseAuthRequest(request);
    // Whim grants whim, whatever else the client asked for, plus offline_access when asked (grantedScopes). A
    // remembered approval then matches every later request from the same client and redirect URI that asks for
    // the same, or less.
    const authRequest = { ...parsed, scope: grantedScopes(parsed.scope) };
    if (await oauth.isConsentRemembered(request, authRequest, rememberOptions(env)))
      return startGoogle(env, oauth, authRequest, new Headers());
    const details = await oauth.describeConsent(authRequest); // first: a failed lookup leaves nothing in KV
    const consent = await oauth.beginConsent(authRequest);
    const headers = h.brandHeaders();
    headers.set('Content-Security-Policy', CONSENT_CSP);
    headers.set('X-Frame-Options', 'DENY');
    for (const c of consent.headers.getSetCookie()) headers.append('Set-Cookie', c);
    return new Response(consentPageHtml(h, details, consent.handle), { status: 200, headers });
  }

  async function submitAuthorize(request, env, oauth) {
    // The handle and its cookie already stop cross-site posts. This refuses them earlier
    // in browsers that send Fetch Metadata. (Origin is not used: the page's
    // no-referrer policy makes browsers send Origin: null.)
    const site = request.headers.get('sec-fetch-site');
    if (site !== null && site !== 'same-origin') return errorPage(403, 'This request did not come from the Whim approval page.');

    const mediaType = (request.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase();
    if (mediaType !== 'application/x-www-form-urlencoded') return errorPage(415, 'Send the approval form.');
    const bytes = await h.readBodyLimited(request, MAX_FORM_BYTES);
    if (bytes === null) return errorPage(413, 'The form is too large.');
    let form;
    try {
      form = new URLSearchParams(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
    } catch {
      return errorPage(400, 'The form is not valid.');
    }
    const handle = form.get('handle') ?? '';
    const decision = form.get('decision');

    if (decision === 'cancel') {
      const denied = await oauth.denyConsent(request, handle);
      return redirect(denied.redirectTo, denied.headers);
    }
    if (decision !== 'allow') return errorPage(400, 'Choose Allow or Cancel.');
    // The approved scopes are the ones showAuthorize stored with the consent (grantedScopes), so no scope option.
    const approved = await oauth.approveConsent(request, handle, {
      remember: rememberOptions(env),
    });
    return startGoogle(env, oauth, approved.request, approved.headers);
  }

  async function callback(request, env, oauth) {
    const { request: original, data, headers } = await oauth.finishUpstream(request);
    const params = new URL(request.url).searchParams;
    const toClient = (code, description) => redirect(authorizationErrorRedirect(original, code, description), headers);

    if (params.get('error') !== null) return toClient('access_denied', 'Google sign-in was cancelled or failed');
    const code = params.get('code');
    if (!code) return toClient('server_error', 'Google sign-in failed');
    if (!data || typeof data.verifier !== 'string' || typeof data.nonce !== 'string')
      return toClient('server_error', 'Google sign-in failed');

    let user;
    try {
      user = await exchangeGoogleCode(env, code, data.verifier, data.nonce);
    } catch (err) {
      if (!(err instanceof SignInError)) throw err;
      console.error('whim: google sign-in failed', err.reason);
      return err.code === 'access_denied'
        ? toClient('access_denied', 'Your Google account email address is not verified')
        : toClient('server_error', 'Google sign-in failed');
    }

    const userId = await saveUser(env, user);
    const { redirectTo } = await oauth.completeAuthorization({
      request: original,
      userId,
      metadata: {},
      scope: grantedScopes(original.scope),
      props: { userId, email: user.email, agent: await clientAgent(oauth, original.clientId) },
    });
    return redirect(redirectTo, headers);
  }

  const defaultHandler = {
    async fetch(request, env) {
      const { pathname } = new URL(request.url);
      const oauth = env.OAUTH_PROVIDER;
      try {
        if (pathname === '/authorize') {
          if (request.method === 'GET') return await showAuthorize(request, env, oauth);
          if (request.method === 'POST') return await submitAuthorize(request, env, oauth);
          return methodNotAllowed(['GET', 'POST']);
        }
        if (pathname === '/callback') {
          if (request.method === 'GET') return await callback(request, env, oauth);
          return methodNotAllowed(['GET']);
        }
        return notFoundPage();
      } catch (err) {
        if (err instanceof AuthorizationError) {
          // redirectTo is set only once the client and its exact redirect URI are validated.
          if (err.redirectTo) return redirect(err.redirectTo);
          return errorPage(400, err.description || 'This sign-in link is not valid.');
        }
        if (err instanceof CimdFetchError) return errorPage(400, 'Whim could not check this app.');
        throw err;
      }
    },
  };

  const apiHandler = {
    async fetch(request, env, ctx) {
      if (new URL(request.url).pathname !== '/mcp') return notFound();
      if (request.method !== 'POST') return methodNotAllowed(['POST']);
      if (!ctx.auth || !ctx.auth.scope.includes(WHIM_SCOPE)) return insufficientScope(ctx.auth, [WHIM_SCOPE]);
      const userId = ctx.props && ctx.props.userId;
      if (typeof userId !== 'string' || !USER_ID_RE.test(userId)) return plain('Unauthorized', 401); // fail closed
      return h.handleMcp(request, h.mcpDeps(request, env, userId, ctx, agentForCall(ctx.props, ctx.auth)));
    },
  };

  return new OAuthProvider({
    apiRoute: '/mcp',
    apiHandler,
    defaultHandler,
    authorizeEndpoint: '/authorize',
    tokenEndpoint: '/token',
    clientRegistrationEndpoint: '/register',
    // Accept clients identified by an https metadata URL (MCP client ID metadata documents).
    clientIdMetadataDocumentEnabled: true,
    refreshTokenTTL: REFRESH_TOKEN_TTL_SECONDS,
    refreshTokenIdleTTL: REFRESH_TOKEN_IDLE_TTL_SECONDS,
    clientRegistrationTTL: CLIENT_REGISTRATION_TTL_SECONDS,
    scopesSupported: [WHIM_SCOPE, OFFLINE_ACCESS_SCOPE],
    requiredScopes: [WHIM_SCOPE],
    resourceMetadata: {
      resource: MCP_RESOURCE,
      authorization_servers: [OAUTH_ORIGIN],
      bearer_methods_supported: ['header'],
      resource_name: 'Whim',
    },
    // Log the status and the check that failed, never the description (it can echo
    // request input) or any token.
    onError: ({ status, code, internal }) => {
      console.warn('whim: oauth error', status, code, internal && internal.reason);
    },
  });
}
