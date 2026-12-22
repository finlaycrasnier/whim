// The fetch routine: every read of an outside page goes through readPage (design, "The fetch routine"). It obeys
// robots.txt, names itself with one user agent, keeps one request at a time per site with the site's pause, waits on
// 429 and 503, marks a site blocked on a refusal or a bot check for every job at once, and never tries another way in.
// The browser reads (browser.js) use it too: it claims the site and checks robots.txt before the browser opens.
//
// It follows redirects by hand, so each address passes the same rules before it is asked for. An address on another
// site is read as that site's page: under its own block, robots.txt and pause, and a refusal there counts against that
// site alone.
//
// The routine never sleeps for long. When a site is busy for a few seconds, a page job may wait for it inside the
// consumer (waitForSite), one job a site at a time. When a site is busy for longer or asks for a wait, it returns
// { kind: 'later', waitMs }, and the queue consumer hands the job back to the queue with that delay.
//
// store (D1 in the Worker, memory in tests and in the probe script):
//   claimSite(site, nowMs, leaseMs, pauseMs) -> { ok: true } | { ok: false, readyAt, blocked: why | null, resting }
//   releaseSite(site, nextAt)                 the site's next request may go at nextAt
//   slowSite(site, nowMs) -> slowCount         one more 429 or 503 in a row
//   restSite(site, until)                     leave the site alone until then
//   blockSite(site, why, nowMs)                blocked for every job, for good
//   refuseSite(site) -> count                  one more item page refused in a row; after the count that blocks the
//                                             site (REFUSALS_IN_A_ROW) it starts again at 1
//   okSite(site, { page })                    a good answer clears the count of slow answers, and a page that reads
//                                             (page, the default) the count of refusals too
//   queriesLeft()                             optional: the D1 queries this invocation can still make
//   readRobots(origin) -> { status, body, fetchedAt } | null
//   saveRobots(origin, status, body, fetchedAt)
//   notePause(site, pauseMs)                  the pause robots.txt sets, so jobs are sent that far apart (jobs.js)
//   noteSlow(site, busyMs)                    a request that took longer than jobs.js allows: jobs to the site are
//                                             sent at least busyMs (its time plus the pause) apart from now on
//   takeTurn(site, nowMs, leaseMs) -> bool    the right to wait for the site inside the consumer, one job at a time
//   dropTurn(site)                            gives that right back
import {
  IN_FLIGHT_MS, MAX_BYTES, MAX_HOPS, REFUSALS_IN_A_ROW, ROBOTS_MAX_AGE_MS, SEED_BLOCKED, TIMEOUT_MS, USER_AGENT,
  forbiddenPath, isRefusal, botMark, pauseFor, retryAfterMs, robotsReply, siteOf, slowPlan,
} from './fetch-rules.js';
import { parseRobots } from './robots.js';
import { REQUEST_ALLOW_MS } from './jobs.js';

// Reads a body up to MAX_BYTES. Returns the text (or the bytes, when binary), or null when it is larger.
async function readText(res, binary = false) {
  if (!res.body) return '';
  const reader = res.body.getReader();
  const chunks = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAX_BYTES) {
      await reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(value);
  }
  const all = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) {
    all.set(c, off);
    off += c.byteLength;
  }
  return binary ? all : new TextDecoder('utf-8', { fatal: false }).decode(all);
}

const REDIRECTS = new Set([301, 302, 303, 307, 308]);

// One request, with no redirect followed. A redirect comes back as { status, to }, where to is the full address it
// names, or null. until: the moment (Date.now) the request must end by, so a chain of redirects takes no longer than
// one page.
async function request(fetchFn, url, accept, { binary = false, until = Date.now() + TIMEOUT_MS } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), Math.max(0, until - Date.now()));
  try {
    const res = await fetchFn(url, {
      method: 'GET',
      redirect: 'manual',
      signal: controller.signal,
      headers: { 'User-Agent': USER_AGENT, Accept: accept, 'Accept-Language': 'en-US,en;q=0.8' },
    });
    if (REDIRECTS.has(res.status)) {
      await res.body?.cancel().catch(() => {});
      return { status: res.status, body: '', to: target(res.headers.get('location'), url) };
    }
    const body = await readText(res, binary);
    return { status: res.status, body, retryAfter: res.headers.get('retry-after'), finalUrl: url, type: res.headers.get('content-type') ?? '' };
  } catch (err) {
    return { status: 0, body: '', error: err && err.name === 'AbortError' ? 'timeout' : String(err && err.message ? err.message : err).slice(0, 200) };
  } finally {
    clearTimeout(timer);
  }
}

function target(location, base) {
  if (!location) return null;
  try {
    const u = new URL(location, base);
    u.hash = '';
    return u.href;
  } catch {
    return null;
  }
}

// A robots.txt file, through its redirects. A robots.txt may sit behind a redirect to any host (RFC 9309 section
// 2.3.1.2), and its rules count for the first host. An address Whim never reads ends the chain as unreachable.
async function requestRobots(fetchFn, origin, until = Date.now() + TIMEOUT_MS) {
  let url = `${origin}/robots.txt`;
  for (let hops = 0; ; hops += 1) {
    const reply = await request(fetchFn, url, 'text/plain,*/*;q=0.5', { until });
    if (!REDIRECTS.has(reply.status)) return reply;
    // More redirects than that count as no robots.txt (the same section).
    if (hops >= MAX_HOPS) return { status: 404, body: '' };
    if (!reply.to || refuseBeforeFetch(reply.to)) return { status: 0, body: '', error: 'robots.txt redirects to an address that is never read' };
    url = reply.to;
  }
}

// Checks whether a URL may be read at all, before any request. Returns null when it may, or an outcome.
export function refuseBeforeFetch(url) {
  let parts;
  try {
    parts = new URL(url);
  } catch {
    return { kind: 'fail', why: 'not a web address' };
  }
  if (parts.protocol !== 'http:' && parts.protocol !== 'https:') return { kind: 'fail', why: 'not a web address' };
  if (parts.username || parts.password) return { kind: 'fail', why: 'address carries a sign-in' };
  if (forbiddenPath(parts.pathname)) return { kind: 'robots', why: 'a ticket purchase page, never read' };
  const site = siteOf(parts.hostname);
  if (Object.prototype.hasOwnProperty.call(SEED_BLOCKED, site)) return { kind: 'blocked', why: SEED_BLOCKED[site] };
  return null;
}

// Slots booked closer than the site's real request time make the next job find the site busy (jobs.js bookSlots), so
// a slow request widens the gap of the jobs booked after it.
async function slowRequest(store, site, took, pauseMs) {
  if (took > REQUEST_ALLOW_MS) await store.noteSlow(site, took + pauseMs);
}

// The wait inside the consumer (waitForSite). A queue message comes due a little early or late, and four consumers
// run at once, so two jobs of one site can arrive inside one gap although their slots were a gap apart. The second
// then waits for the site instead of going round the queue. The Worker uses no CPU time while it waits (Cloudflare:
// CPU time counts only the time the Worker runs code), and a queue consumer may run for 15 minutes.
// The most one job waits.
export const WAIT_MAX_MS = 20000;
// The most claims one wait makes: each costs one D1 query, two when it fails (D1: 50 queries an invocation).
export const WAIT_TRIES = 6;
// While another job's request is out, the site shows its lease (IN_FLIGHT_MS), so the wait looks again this often.
export const WAIT_POLL_MS = 2000;
// A redirect to another site is read only with this many D1 queries left (50 an invocation): that site's robots.txt,
// claims and waits take up to about 20, and the job's own writes the rest. With fewer, the job comes back later, when
// the robots.txt files it saved save it queries.
export const AWAY_QUERIES = 30;
// The most claims a wait makes for that other site.
const AWAY_TRIES = 2;

// Waits for a busy site and claims it, when the wait is short. Only one job a site waits at a time (store.takeTurn),
// so jobs that arrive together for one slow site never hold every consumer. A site that rests, asks for a wait, or
// has a pause longer than WAIT_MAX_MS is not waited for. The claim stays the one keyed write, so two jobs never read
// a site at once, and the site's pause is kept as without the wait. wait: { maxMs, sleep(ms) }, and optionally until
// and tries, a budget that readPage shares between the claim for robots.txt and the claim for the page, so one page
// read waits at most maxMs and makes at most WAIT_TRIES claims in all. clock: the time now. Returns { claim, at }: the
// last claim and the time it was made.
export async function waitForSite(store, site, nowMs, pauseMs, first, wait, clock) {
  const end = wait.until ?? nowMs + wait.maxMs;
  const budget = wait.tries ?? { left: WAIT_TRIES };
  const looks = (claim, at) => !claim.ok && !claim.blocked && !claim.resting && claim.readyAt - at <= IN_FLIGHT_MS && at < end && budget.left > 0;
  if (pauseMs > wait.maxMs || !looks(first, nowMs)) return { claim: first, at: nowMs };
  if (!(await store.takeTurn(site, nowMs, wait.maxMs + IN_FLIGHT_MS))) return { claim: first, at: nowMs };
  let claim = first;
  let at = nowMs;
  try {
    while (looks(claim, at)) {
      budget.left -= 1;
      // A free time inside the wait is slept to; a lease or a later time is looked at again after a poll.
      const known = claim.readyAt - at;
      await wait.sleep(known <= end - at ? Math.max(0, known) + 20 : Math.min(WAIT_POLL_MS, end - at));
      at = Math.max(at, clock());
      claim = await store.claimSite(site, at, IN_FLIGHT_MS, pauseMs);
    }
  } finally {
    await store.dropTurn(site);
  }
  return { claim, at };
}

// One claimed request to a site: claim, run, release with the pause. Returns the request's result, the time it took
// and the time it started, or a 'later' whose waitMs counts from nowMs. options: noteSlow, false when the caller notes
// a slow request itself (robotsFor); wait, to wait for a busy site (waitForSite); clock, the time now; recheck, run
// after a wait wins the claim: when it returns a value, the job that held the site already did the work (robots.txt),
// so the site is freed again at once and the value comes back as { result, cached: true }. A result may carry pauseMs,
// a longer pause it found on the way (a redirect to a host of the site with its own robots.txt).
async function claimed(store, site, nowMs, pauseMs, run, { noteSlow = true, wait = null, clock = Date.now, recheck = null } = {}) {
  let claim = await store.claimSite(site, nowMs, IN_FLIGHT_MS, pauseMs);
  let at = nowMs;
  // The wait counts from the time now, which is later than nowMs when the same read already waited for robots.txt.
  const waited = !claim.ok && wait;
  if (waited) ({ claim, at } = await waitForSite(store, site, Math.max(nowMs, clock()), pauseMs, claim, wait, clock));
  if (!claim.ok) {
    if (claim.blocked) return { later: false, blocked: claim.blocked };
    return { later: true, waitMs: Math.max(1000, claim.readyAt - nowMs) };
  }
  if (waited && recheck) {
    const done = await recheck(at);
    if (done) {
      await store.releaseSite(site, at);
      return { result: done, took: 0, at, cached: true };
    }
  }
  // The pause counts from the end of the request: the claim's time plus the time the request took.
  const started = clock();
  let result;
  let took;
  try {
    result = await run();
  } finally {
    took = Math.max(0, clock() - started);
    await store.releaseSite(site, at + took + Math.max(pauseMs, result?.pauseMs ?? 0));
    if (noteSlow) await slowRequest(store, site, took, pauseMs);
  }
  return { result, took, at };
}

// The robots.txt rules for a URL's origin, fetched under the site claim when the saved copy is older than a day.
// Returns { rules } or an outcome to return. binary: a photo's read, which never blocks a site. held: { until }, when the
// caller holds the site's claim already (a redirect inside the site), so the file is read under that claim.
async function robotsFor(parts, site, store, fetchFn, nowMs, { wait = null, clock = Date.now, binary = false, held = null } = {}) {
  const origin = `${parts.protocol}//${parts.host}`;
  const saved = await store.readRobots(origin);
  if (saved && nowMs - saved.fetchedAt <= ROBOTS_MAX_AGE_MS) return { rules: rulesOf(saved) };
  const oldDelay = saved && saved.status === 'rules' ? parseRobots(saved.body).crawlDelay : null;
  const oldPause = pauseFor(site, oldDelay);
  // A job that waited while another read robots.txt uses the copy it saved.
  const recheck = async (at) => {
    const fresh = await store.readRobots(origin);
    return fresh && at - fresh.fetchedAt <= ROBOTS_MAX_AGE_MS ? fresh : null;
  };
  const got = held
    ? { result: await requestRobots(fetchFn, origin, held.until), took: 0 }
    : await claimed(store, site, nowMs, oldPause, () => requestRobots(fetchFn, origin), { noteSlow: false, wait, clock, recheck });
  if (got.blocked) return { outcome: { kind: 'blocked', why: got.blocked } };
  if (got.later) return { outcome: { kind: 'later', waitMs: got.waitMs } };
  if (got.cached) return { rules: rulesOf(got.result) };
  const reply = got.result;
  const body = reply.body ?? '';
  const kind = reply.status === 0 ? 'unreachable' : robotsReply(reply.status, body);
  if (kind === 'blocked') {
    const why = `robots.txt answered ${reply.status} with a bot check`;
    if (binary) return { outcome: { kind: 'fail', status: reply.status, why } };
    await store.blockSite(site, why, nowMs);
    return { outcome: { kind: 'blocked', why } };
  }
  if (kind === 'rate') {
    const plan = slowPlan(retryAfterMs(reply.retryAfter, nowMs), await store.slowSite(site, nowMs), nowMs);
    if (plan.rest) await store.restSite(site, plan.rest);
    return { outcome: { kind: 'later', waitMs: plan.rest ? plan.rest - nowMs : plan.wait } };
  }
  if (kind === 'rules' || kind === 'none') {
    const rules = rulesOf({ status: kind, body });
    await store.saveRobots(origin, kind, kind === 'rules' ? body.slice(0, 512 * 1024) : '', nowMs);
    // notePause sets the gap afresh, so the robots.txt request's own time is noted after it.
    await store.notePause(site, pauseFor(site, rules.crawlDelay));
    await slowRequest(store, site, got.took, oldPause);
    return { rules };
  }
  // Unreachable: a saved copy, even an old one, is used instead. With none, the site is forbidden for now.
  if (saved) return { rules: rulesOf(saved) };
  return { outcome: { kind: 'later', waitMs: 3600 * 1000, why: `robots.txt could not be read (${reply.error ?? `HTTP ${reply.status}`})` } };
}

// Public data services read under their usage policy, by site.
export const POLICY_SITES = Object.freeze({ 'openstreetmap.org': 'nominatim' });

// Checks robots.txt for a URL. Returns { pause, rules } when the path may be read, or { outcome } to return. The
// browser reads use it before a browser opens. options: wait and clock, as in claimed; binary and held, as in robotsFor.
export async function checkRobots(parts, site, store, fetchFn, nowMs, options = {}) {
  const robots = await robotsFor(parts, site, store, fetchFn, nowMs, options);
  if (robots.outcome) return { outcome: robots.outcome };
  if (!robots.rules.allowed(parts.pathname + parts.search)) return { outcome: { kind: 'robots', why: 'robots.txt forbids this path' } };
  return { pause: pauseFor(site, robots.rules.crawlDelay), rules: robots.rules };
}

// Asks for a page under its site's claim and follows the redirects that stay on the site, each after its robots.txt
// check. They go out in the same claim with no pause between, as one page's answer. page: { url, rules (null for a
// policy read), hops (redirects followed so far) }. Returns the last reply, with hops and pauseMs. A reply may be a
// redirect to another site ({ away: address }) or hold an outcome for readPage to return ({ outcome }).
async function followed(page, site, { store, fetchFn, accept, binary, nowMs }) {
  const until = Date.now() + TIMEOUT_MS;
  let { url, rules, hops } = page;
  let pauseMs = 0;
  for (;;) {
    const reply = { ...(await request(fetchFn, url, accept, { binary, until })), pauseMs, hops };
    if (!REDIRECTS.has(reply.status)) return reply;
    const fail = (why) => ({ ...reply, outcome: { kind: 'fail', status: reply.status, why } });
    if (!reply.to) return fail(`HTTP ${reply.status} with no address to go to`);
    if (hops >= MAX_HOPS) return fail(`more than ${MAX_HOPS} redirects`);
    const refused = refuseBeforeFetch(reply.to);
    if (refused) return { ...reply, outcome: refused };
    hops += 1;
    const next = new URL(reply.to);
    if (siteOf(next.hostname) !== site) return { ...reply, away: reply.to, hops };
    if (rules && next.origin === new URL(url).origin) {
      if (!rules.allowed(next.pathname + next.search)) return { ...reply, outcome: { kind: 'robots', why: 'robots.txt forbids the path of a redirect' } };
    } else if (rules) {
      const allowed = await checkRobots(next, site, store, fetchFn, nowMs, { binary, held: { until } });
      if (allowed.outcome) return { ...reply, outcome: allowed.outcome };
      rules = allowed.rules;
      pauseMs = Math.max(pauseMs, allowed.pause);
    }
    url = reply.to;
  }
}

// One claimed use of a site by something other than a plain request (a browser read). Returns { result } or an
// outcome ({ kind: 'later' | 'blocked' }).
export async function withSite(store, site, nowMs, pauseMs, run) {
  const got = await claimed(store, site, nowMs, pauseMs, run);
  if (got.blocked) return { kind: 'blocked', why: got.blocked };
  if (got.later) return { kind: 'later', waitMs: got.waitMs };
  return { result: got.result };
}

function rulesOf(saved) {
  return saved.status === 'rules' ? parseRobots(saved.body) : parseRobots('');
}

// Reads one page under every rule. Returns one of:
//   { kind: 'ok', status: 200, body, finalUrl, type }
//   { kind: 'later', waitMs, why? }   the site is busy, asked for a wait or rests; try again after waitMs
//   { kind: 'robots', why }           robots.txt or Whim's own rules forbid the path
//   { kind: 'blocked', why }          the page refuses readers. The site is blocked too, and no job reads it again,
//                                     unless the page is an item page and its refusal is not yet the third in a row
//   { kind: 'fail', status, why }     anything else (404, 500, a timeout, a page too large)
// accept: the Accept header, for example 'application/json' for a feed.
// policy: the name of a public data service read under its published usage policy instead of robots.txt (design,
// "Collecting"). Only OpenStreetMap's place search is read this way; its pause is the policy's one request a second.
// step: the job's step. An item page's refusal (step 'item') blocks the site only when it is the third in a row; any
// other page's blocks it at once.
// binary: the body comes back as bytes (a card's photo); a refusal is then read from the status alone. It gives 'fail'
// and never blocks or counts against the site: one photo says nothing about the pages of a storage host.
// wait: { maxMs, sleep(ms) }, to wait for a site that is busy for a few seconds (waitForSite); clock: the time now.
export async function readPage(url, { store, fetchFn = fetch, nowMs = Date.now(), accept = 'text/html,application/xhtml+xml,*/*;q=0.8', policy = null, step = 'list', binary = false, wait: waitOptions = null, clock = Date.now }) {
  const wait = waitOptions ? { ...waitOptions, until: nowMs + waitOptions.maxMs, tries: { left: WAIT_TRIES } } : null;
  const refused = refuseBeforeFetch(url);
  if (refused) return refused;
  // Each turn reads the page at one site. A redirect to another site starts a turn there, once the first site is free.
  let page = { url, rules: null, hops: 0 };
  let at = nowMs;
  for (;;) {
    const parts = new URL(page.url);
    const site = siteOf(parts.hostname);
    // The waits of a later turn count from nowMs, as the caller reads them.
    const late = at - nowMs;
    let pause;
    if (policy && POLICY_SITES[site] === policy) {
      pause = pauseFor(site, null);
    } else {
      const allowed = await checkRobots(parts, site, store, fetchFn, at, { wait, clock, binary });
      if (allowed.outcome) return allowed.outcome.kind === 'later' ? { ...allowed.outcome, waitMs: allowed.outcome.waitMs + late } : allowed.outcome;
      pause = allowed.pause;
      page.rules = allowed.rules;
    }
    const start = at;
    const got = await claimed(store, site, start, pause, () => followed(page, site, { store, fetchFn, accept, binary, nowMs: start }), { wait, clock });
    if (got.blocked) return { kind: 'blocked', why: got.blocked };
    if (got.later) return { kind: 'later', waitMs: got.waitMs + late };
    const reply = got.result;
    // A job that waited for the site counts its waits and rests from the time of its claim.
    at = got.at;
    if (reply.outcome) return reply.outcome.kind === 'later' ? { ...reply.outcome, waitMs: reply.outcome.waitMs + (start - nowMs) } : reply.outcome;
    if (reply.away) {
      await store.okSite(site, { page: false });
      if (store.queriesLeft && store.queriesLeft() < AWAY_QUERIES) return { kind: 'later', waitMs: at + got.took + pause - nowMs, why: 'a redirect to another site needs a run of its own' };
      if (wait) wait.tries.left = Math.min(wait.tries.left, AWAY_TRIES);
      page = { url: reply.away, rules: null, hops: reply.hops };
      at += got.took;
      continue;
    }
    if (reply.status === 0) return { kind: 'fail', status: 0, why: reply.error };
    if (reply.body === null) return { kind: 'fail', status: reply.status, why: 'page over 3 MB' };
    if (isRefusal(reply.status, binary ? '' : reply.body)) {
      const mark = binary ? null : botMark(reply.status, reply.body);
      const why = `HTTP ${reply.status}${mark ? `, bot check (${mark})` : ''}`;
      if (binary) return { kind: 'fail', status: reply.status, why };
      if (step === 'item') {
        const count = await store.refuseSite(site);
        if (count < REFUSALS_IN_A_ROW) return { kind: 'blocked', why: `${why}, refusal ${count} in a row (${REFUSALS_IN_A_ROW} block the site)` };
      }
      await store.blockSite(site, why, at);
      return { kind: 'blocked', why };
    }
    if (reply.status === 429 || reply.status === 503) {
      const plan = slowPlan(retryAfterMs(reply.retryAfter, at), await store.slowSite(site, at), at);
      if (plan.rest) {
        await store.restSite(site, plan.rest);
        return { kind: 'later', waitMs: plan.rest - nowMs, why: `HTTP ${reply.status}, the site rests` };
      }
      return { kind: 'later', waitMs: plan.wait + (at - nowMs), why: `HTTP ${reply.status}` };
    }
    if (reply.status === 200) {
      // A photo that reads says nothing about the site's pages, so it leaves their refusals counted.
      await store.okSite(site, { page: !binary });
      return { kind: 'ok', status: 200, body: reply.body, finalUrl: reply.finalUrl, type: reply.type };
    }
    return { kind: 'fail', status: reply.status, why: `HTTP ${reply.status}` };
  }
}

// A store in memory, for tests and the probe script. Same contract as the D1 store (store.js).
export function memoryStore() {
  const sites = new Map();
  const robots = new Map();
  const site = (s) => {
    if (!sites.has(s)) sites.set(s, { nextAt: 0, slow: 0, restUntil: 0, blocked: null });
    return sites.get(s);
  };
  return {
    sites,
    robots,
    async claimSite(s, nowMs, leaseMs) {
      const row = site(s);
      if (row.blocked) return { ok: false, blocked: row.blocked };
      const readyAt = Math.max(row.nextAt, row.restUntil);
      if (readyAt > nowMs) return { ok: false, readyAt, blocked: null, resting: row.restUntil > nowMs };
      row.nextAt = nowMs + leaseMs;
      return { ok: true };
    },
    async releaseSite(s, nextAt) {
      site(s).nextAt = nextAt;
    },
    async slowSite(s) {
      return ++site(s).slow;
    },
    async restSite(s, until) {
      site(s).restUntil = Math.max(site(s).restUntil, until);
    },
    async blockSite(s, why) {
      site(s).blocked = why;
    },
    async refuseSite(s) {
      const count = site(s).refused ?? 0;
      site(s).refused = count >= REFUSALS_IN_A_ROW ? 1 : count + 1;
      return site(s).refused;
    },
    async okSite(s, { page = true } = {}) {
      site(s).slow = 0;
      if (page) site(s).refused = 0;
    },
    async readRobots(origin) {
      return robots.get(origin) ?? null;
    },
    async saveRobots(origin, status, body, fetchedAt) {
      robots.set(origin, { status, body, fetchedAt });
    },
    async notePause(s, pauseMs) {
      site(s).pause = pauseMs;
    },
    async noteSlow(s, busyMs) {
      site(s).busy = Math.max(site(s).busy ?? 0, busyMs);
    },
    async takeTurn(s, nowMs, leaseMs) {
      if ((site(s).turnUntil ?? 0) > nowMs) return false;
      site(s).turnUntil = nowMs + leaseMs;
      return true;
    },
    async dropTurn(s) {
      site(s).turnUntil = 0;
    },
  };
}
