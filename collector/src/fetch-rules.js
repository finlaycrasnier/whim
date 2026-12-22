// The reading rules of the fetch routine, as plain functions. They are the rules of collecting/scripts/fetch.py,
// which the hand run used, moved to a Worker that cannot sleep for long and keeps its state in D1.
// See "The fetch routine" in planning/03-architecture.md and section 1 of planning/collector-plan.md.
import BLOCKED_SEED from '../../collecting/state/blocked.json' with { type: 'json' };

// One fixed user agent, never changed. The product token is the one robots.txt groups name (robots.js), and the
// address says who reads.
export const USER_AGENT = 'Mozilla/5.0 (compatible; activity-collector/1.0; +https://whim.finlaycrasnier.com)';

// The pause between two requests to one site. A longer Crawl-delay in robots.txt replaces it.
export const DEFAULT_PAUSE_MS = 1200;
// The five ticketing-plugin venues in San Francisco write "Crawl-delay: 10" above their User-agent line, where
// robots.js does not read it, so their pause is set here.
export const SITE_PAUSE_MS = Object.freeze({
  'eventbrite.com': 4000, 'eventbrite.co.uk': 4000, 'evbuc.com': 4000,
  'theindependentsf.com': 10000, 'augusthallsf.com': 10000, 'brickandmortarmusic.com': 10000, 'neckofthewoodssf.com': 10000, 'bimbos365club.com': 10000,
});
// A saved robots.txt is read again after this long.
export const ROBOTS_MAX_AGE_MS = 24 * 3600 * 1000;
// After a 429 or 503: wait as long as Retry-After asks, at least a minute. Three such answers rest the site for 30
// minutes. A wait asked for over 10 minutes rests the site until then.
export const MIN_WAIT_MS = 60 * 1000;
export const MAX_WAIT_MS = 600 * 1000;
export const REST_MS = 1800 * 1000;
// While one request to a site is out, the site is claimed for this long, so no second job reads it at once.
export const IN_FLIGHT_MS = 45 * 1000;
// A page read stops after this long and after this many bytes.
export const TIMEOUT_MS = 30 * 1000;
export const MAX_BYTES = 3 * 1024 * 1024;
// The most redirects one read follows.
export const MAX_HOPS = 5;
// An item page's refusal blocks its site when it is this many in a row, with no page read in between. A list page's
// refusal blocks the site at once.
export const REFUSALS_IN_A_ROW = 3;

// Bot checks and refusals. A strong mark on any reply blocks the site. A CAPTCHA widget also sits on ordinary pages
// (a contact form, a "not found" page), so it marks a block only on a short reply.
export const BOT_MARKS = Object.freeze([
  'Just a moment...', 'cf-chl-', 'Vercel Security Checkpoint', 'verify you are human', 'Verify you are human',
  'Sucuri WebSite Firewall', 'px-captcha', 'Access to this page has been denied', 'Pardon Our Interruption', 'unusual traffic',
]);
export const WEAK_MARKS = Object.freeze(['g-recaptcha', 'h-captcha']);

// Sites Whim never reads: SeatGeek and Firecrawl by Finlay's rule (collector plan, section 1). The sites that
// refused readers in the hand run (collecting/state/blocked.json) start blocked.
export const NEVER = Object.freeze({ 'seatgeek.com': 'never read (Finlay)', 'firecrawl.dev': 'never used (Finlay)' });
export const SEED_BLOCKED = Object.freeze({ ...BLOCKED_SEED, ...NEVER });

// Paths Whim never reads on any site: Veezi's ticket purchase pages (collector plan, section 1).
export function forbiddenPath(pathname) {
  const p = pathname.toLowerCase();
  return p.includes('/purchase') || p.includes('/ticketing/selecttickets');
}

// Two-label endings under which each name is a separate site (www.eventbrite.co.uk is eventbrite.co.uk, never co.uk,
// or one UK site's block or pause would hold every other).
const SECOND_LEVEL = new Set(['co.uk', 'org.uk', 'ac.uk', 'gov.uk', 'me.uk', 'ltd.uk', 'plc.uk', 'net.uk', 'sch.uk', 'nhs.uk', 'police.uk', 'com.au', 'co.nz']);

// The site a host belongs to: its last two labels, or three under a two-label ending such as co.uk. Every job shares
// one pause per site.
export function siteOf(host) {
  const parts = host.toLowerCase().split(':')[0].split('.');
  const keep = parts.length > 2 && SECOND_LEVEL.has(parts.slice(-2).join('.')) ? 3 : 2;
  return parts.length > keep ? parts.slice(-keep).join('.') : parts.join('.');
}

export function pauseFor(site, crawlDelaySeconds) {
  return Math.max(SITE_PAUSE_MS[site] ?? DEFAULT_PAUSE_MS, crawlDelaySeconds ? Math.round(crawlDelaySeconds * 1000) : 0);
}

// What a reply for robots.txt means: blocked (a bot check), rate (429), rules (a file to read), none (no rules
// apply: any other 4xx, 401 and 403 included, RFC 9309; storage hosts answer 403 for a missing file) or unreachable (5xx, no answer, or anything else, RFC 9309 section 2.3.1.4: assume complete
// disallow).
export function robotsReply(status, body) {
  if (BOT_MARKS.some((m) => body.includes(m))) return 'blocked';
  if (status === 429) return 'rate';
  if (status >= 200 && status < 300) return body.slice(0, 500).toLowerCase().includes('<html') ? 'none' : 'rules';
  if (status >= 400 && status < 500) return 'none';
  return 'unreachable';
}

// The bot check a page reply carries, or null. Returns the mark.
export function botMark(status, body) {
  const strong = BOT_MARKS.find((m) => body.includes(m)) ?? null;
  if (strong) return strong;
  if (body.length < 6000 && status !== 404) return WEAK_MARKS.find((m) => body.includes(m)) ?? null;
  return null;
}

// True when a page reply is a refusal: 401, 403, or a bot check on a refusal or on a short page.
export function isRefusal(status, body) {
  const mark = botMark(status, body);
  return status === 401 || status === 403 || (mark !== null && status !== 200) || (mark !== null && body.length < 20000);
}

// The wait in milliseconds a Retry-After header asks for, or null. The value is seconds or an HTTP date.
export function retryAfterMs(value, nowMs) {
  if (typeof value !== 'string' || value.trim() === '') return null;
  const v = value.trim();
  if (/^\d+$/.test(v)) return Number(v) * 1000;
  const when = Date.parse(v);
  if (!Number.isFinite(when)) return null;
  return Math.max(0, when - nowMs);
}

// What to do after a 429 or 503. slowCount is how many such answers the site gave in a row, this one included.
// Returns { wait: ms } to try again later, or { rest: until } to leave the site alone until then.
export function slowPlan(askedMs, slowCount, nowMs) {
  const wait = Math.max(askedMs ?? MIN_WAIT_MS, MIN_WAIT_MS);
  if (wait > MAX_WAIT_MS) return { rest: nowMs + wait };
  if (slowCount < 3) return { wait };
  return { rest: nowMs + REST_MS };
}
