// Cards for collected activities (collector plan, section 4).
//
// At once: a record goes live with the scene card its kind and title select (sceneOf, the same rules as the static
// cards), served by the connector from /cards/s/<scene>.jpg.
// Then: a screenshot job reads the activity's photo through the fetch routine, puts it in a card page beside the
// title, one line and the place, and has Browser Rendering draw a 1080 by 1080 JPEG. The JPEG goes to the CARDS
// key-value store, and the card row points at it. A card shows no date or price, so it never goes stale; the message
// carries those. Jobs stop at the day's browser cap (keeping the reserve for site reads) and the KV write cap.
import { ruleScene } from '../../worker/scripts/cards/event-scene.mjs';
import { readPage, WAIT_MAX_MS } from './fetch-routine.js';
import { siteOf } from './fetch-rules.js';
import { inBrowser } from './browser.js';
import { siteStore } from './site-store.js';
import { finishJob, failTry, sendLater } from './jobs.js';
import { utcText } from './util.js';

async function bytesHash(bytes) {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  return [...digest].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export const SIZE = 1080;
export const TOP = 470;
export const LABEL = "whim · today's pick";
// A card over this is not stored (KV takes 25 MiB a value; a pick sends the bytes, so small is better).
export const CARD_MAX_BYTES = 300 * 1024;
// A photo over this is not used: the card page carries it inline.
export const PHOTO_MAX_BYTES = 1536 * 1024;

const PHOTO_TYPES = [
  [[0xff, 0xd8, 0xff], 'image/jpeg'],
  [[0x89, 0x50, 0x4e, 0x47], 'image/png'],
  [[0x47, 0x49, 0x46], 'image/gif'],
  [[0x52, 0x49, 0x46, 0x46], 'image/webp'],
];

export function photoType(bytes) {
  for (const [mark, type] of PHOTO_TYPES) if (mark.every((b, i) => bytes[i] === b)) return type;
  return null;
}

// The scene key for a record (kind in words, as the static cards take it).
export const sceneOf = (r) => ruleScene(r);

const escapeHtml = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

export function base64(bytes) {
  let out = '';
  for (let i = 0; i < bytes.length; i += 0x8000) out += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(out);
}

// The first sentence of a description, cut to 110 characters at a word.
export function oneLine(description) {
  const text = String(description ?? '').replace(/\s+/g, ' ').trim();
  const first = (/^.*?[.!?](?=\s|$)/.exec(text)?.[0] ?? text).trim();
  if (first.length <= 110) return first;
  return `${first.slice(0, 107).replace(/\s+\S*$/, '')}...`;
}

// The card page: the layout of worker/scripts/cards/render.mjs (picture on top, label pill, title, line, place),
// with the photo and the two font weights inline, so the browser fetches nothing.
// facts: { title, line, place }. photo: { type, base64 }. fonts: { w500, w800 } as base64.
export function cardHtml(facts, photo, fonts) {
  return `<!doctype html><html><head><meta charset="utf-8"><style>
@font-face{font-family:R;font-weight:500;src:url(data:font/woff2;base64,${fonts.w500}) format('woff2')}
@font-face{font-family:R;font-weight:800;src:url(data:font/woff2;base64,${fonts.w800}) format('woff2')}
*{margin:0;box-sizing:border-box}
body{width:${SIZE}px;height:${SIZE}px;font-family:R,sans-serif;color:#16304d;background:#fff;overflow:hidden}
.top{position:relative;height:${TOP}px;background:#3b6e8f url(data:${photo.type};base64,${photo.base64}) center 22%/cover no-repeat}
.top:after{content:'';position:absolute;inset:0;background:linear-gradient(180deg,rgba(0,0,0,.28),rgba(0,0,0,0) 45%)}
.pill{position:absolute;z-index:1;left:48px;top:48px;display:flex;align-items:center;background:#fff;color:#1479e6;font-weight:800;font-size:42px;line-height:1;border-radius:99px;padding:12px 34px 12px 14px}
.kite{width:58px;height:58px;margin-right:16px;border-radius:12px;background:#2A8CFF}
.body{padding:44px 60px 0}
h1{font-weight:800;font-size:76px;line-height:1.05;max-height:160px;overflow:hidden;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical}
.line{margin-top:18px;font-weight:500;font-size:44px;line-height:1.3;color:#4a6178;max-height:115px;overflow:hidden;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical}
.where{margin-top:34px;font-weight:500;font-size:42px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.where b{display:block;font-weight:800;font-size:32px;letter-spacing:2px;color:#4a6178;margin-bottom:4px}
</style></head><body><div class="top"><div class="pill"><div class="kite"></div>${escapeHtml(LABEL)}</div></div>
<div class="body"><h1>${escapeHtml(facts.title)}</h1>${facts.line ? `<div class="line">${escapeHtml(facts.line)}</div>` : ''}
${facts.place ? `<div class="where"><b>WHERE</b>${escapeHtml(facts.place)}</div>` : ''}</div></body></html>`;
}

// A screenshot job: target is the activity id. Returns { outcome }.
export async function screenshotJob(deps, job) {
  const { db, nowMs, usage } = deps;
  const activityId = Number(job.target);
  const row = await db.first(
    `SELECT a.public_id, a.title, a.description, a.place_name, c.photo, c.kv_key FROM collector_cards c JOIN activities a ON a.id = c.activity_id
     WHERE c.activity_id = ?1`,
    activityId,
  );
  if (!row || !row.photo || row.kv_key) {
    await finishJob(db, job, 'skipped', !row ? 'no card row' : row.kv_key ? 'card already drawn' : 'no photo', nowMs);
    return { outcome: 'skipped' };
  }
  if (!usage.has('kv_writes', 1)) {
    await db.run(`UPDATE collector_jobs SET state = 'waiting' WHERE id = ?1`, job.id);
    return { outcome: 'cap', why: 'KV write cap' };
  }
  // The job waits inside the consumer for a site that is busy for a few seconds, as a page job does. A photo often
  // sits behind a redirect to an image host, and both hosts' robots.txt files may still have to be read.
  const got = await readPage(row.photo, {
    store: siteStore(db), fetchFn: deps.fetchFn, nowMs, accept: 'image/avif,image/webp,image/jpeg,image/png,*/*;q=0.5', binary: true,
    ...(deps.sleep ? { wait: { maxMs: WAIT_MAX_MS, sleep: deps.sleep }, clock: deps.clock ?? Date.now } : {}),
  });
  if (got.kind === 'later') return { outcome: await sendLater(deps, job, got.waitMs, { site: siteOf(new URL(row.photo).hostname) }) };
  if (got.kind !== 'ok') {
    await finishJob(db, job, 'skipped', `photo not read: ${got.why ?? got.kind}`, nowMs);
    return { outcome: 'skipped' };
  }
  const type = photoType(got.body);
  if (!type || got.body.length > PHOTO_MAX_BYTES) {
    await finishJob(db, job, 'skipped', type ? 'photo too large' : 'photo is not an image the card can show', nowMs);
    return { outcome: 'skipped' };
  }
  const html = cardHtml({ title: row.title, line: oneLine(row.description), place: row.place_name }, { type, base64: base64(got.body) }, deps.fonts());
  const shot = await inBrowser(deps, 'card', async (page) => {
    await page.setViewport({ width: SIZE, height: SIZE, deviceScaleFactor: 1 });
    await page.setContent(html, { waitUntil: 'load' });
    return page.screenshot({ type: 'jpeg', quality: 80, clip: { x: 0, y: 0, width: SIZE, height: SIZE } });
  });
  if (shot.kind === 'cap') {
    await db.run(`UPDATE collector_jobs SET state = 'waiting' WHERE id = ?1`, job.id);
    return { outcome: 'cap', why: shot.why };
  }
  if (shot.kind === 'later') return { outcome: await sendLater(deps, job, shot.waitMs) };
  const jpeg = shot.result instanceof Uint8Array ? shot.result : new Uint8Array(shot.result);
  if (jpeg.length < 3 || jpeg[0] !== 0xff || jpeg[1] !== 0xd8 || jpeg.length > CARD_MAX_BYTES) {
    const how = await failTry(deps, job, `the browser gave no card JPEG under ${CARD_MAX_BYTES} bytes`);
    return { outcome: how };
  }
  const key = `card/${row.public_id}-${(await bytesHash(jpeg)).slice(0, 8)}`;
  await deps.cards.put(key, jpeg);
  usage.add('kv_writes', 1);
  await db.run(`UPDATE collector_cards SET kv_key = ?2, bytes = ?3, updated_at = ?4 WHERE activity_id = ?1`, activityId, key, jpeg.length, utcText(nowMs));
  await finishJob(db, job, 'done', `card ${key}, ${jpeg.length} bytes`, nowMs);
  return { outcome: 'done', key, bytes: jpeg.length };
}
