// Browser Rendering, through the Worker's browser binding (no token, no secret). Two uses: reading a list page that
// loads by script (step browser), and drawing a card (cards.js). Each use counts its browser time, from launch to
// close, against the day's 8 minutes. The free plan allows 10 minutes a day and one new browser every 20 seconds.
//
// deps.launch() opens a browser: @cloudflare/puppeteer's launch(env.BROWSER) in the Worker, a stand-in in tests.
import { USER_AGENT, TIMEOUT_MS, siteOf, MAX_BYTES, isRefusal, botMark } from './fetch-rules.js';
import { checkRobots, refuseBeforeFetch, withSite } from './fetch-routine.js';
import { BROWSER_READ_RESERVE_MS } from './usage.js';

// A browser use is not started with less than this left in the day's browser time.
export const BROWSER_MIN_LEFT_MS = 60 * 1000;
// When the binding refuses a new browser (the limit of one every 20 seconds, or three at once), try again later.
const BUSY_WAIT_MS = 30 * 1000;

// Runs fn(page) in a fresh browser and counts the browser time. Returns { result } or { kind: 'later' | 'cap' }.
export async function inBrowser(deps, purpose, fn) {
  const { usage } = deps;
  // Reads of sites come before card upgrades: cards leave the read reserve untouched.
  const need = purpose === 'card' ? BROWSER_MIN_LEFT_MS + BROWSER_READ_RESERVE_MS : BROWSER_MIN_LEFT_MS;
  if (usage.left('browser_ms') < need) return { kind: 'cap', why: 'browser time cap reached for today' };
  let browser;
  const started = Date.now();
  try {
    browser = await deps.launch();
  } catch (err) {
    return { kind: 'later', waitMs: BUSY_WAIT_MS, why: `browser not available (${String(err?.message ?? err).slice(0, 120)})` };
  }
  try {
    const page = await browser.newPage();
    return { result: await fn(page) };
  } finally {
    await browser.close().catch(() => {});
    // Browser Rendering bills whole seconds of browser time; count at least one second.
    usage.add('browser_ms', Math.max(1000, Date.now() - started));
  }
}

// Reads a page that loads by script, under the same rules as readPage: robots.txt, the site's pause, the blocks.
// Returns readPage's outcomes, or { kind: 'cap' } when the day's browser time is used up.
export async function browserRead(deps, url, store) {
  const refused = refuseBeforeFetch(url);
  if (refused) return refused;
  const parts = new URL(url);
  const site = siteOf(parts.hostname);
  const allowed = await checkRobots(parts, site, store, deps.fetchFn ?? fetch, deps.nowMs);
  if (allowed.outcome) return allowed.outcome;
  const got = await withSite(store, site, deps.nowMs, allowed.pause, () =>
    inBrowser(deps, 'read', async (page) => {
      await page.setUserAgent(USER_AGENT);
      const res = await page.goto(url, { waitUntil: 'networkidle0', timeout: TIMEOUT_MS });
      const status = res ? res.status() : 0;
      const body = status === 200 ? await page.content() : '';
      return { status, body };
    }),
  );
  if (got.kind) return got;
  const inner = got.result;
  if (inner.kind) return inner;
  const { status, body } = inner.result;
  if (isRefusal(status, body)) {
    const mark = botMark(status, body);
    const why = `HTTP ${status} in the browser${mark ? `, bot check (${mark})` : ''}`;
    await store.blockSite(site, why, deps.nowMs);
    return { kind: 'blocked', why };
  }
  if (status !== 200) return { kind: 'fail', status, why: `HTTP ${status} in the browser` };
  if (body.length > MAX_BYTES) return { kind: 'fail', status, why: 'page over 3 MB' };
  return { kind: 'ok', status, body, finalUrl: url, type: 'text/html' };
}
