// The rendered card of a picked session. scripts/build-cards.mjs draws one card per session (and one per weekday of
// opening hours), the Worker serves the files as static assets under /cards/a/, and the cards table names each
// card's file by activity and session key. Part of Delivery: after a pick, mcp.js reads the card's row, fetches the
// file through the ASSETS binding and sends it inline. With no row or no file, the pick keeps the placeholder card.
//
// Session keys (the same in the build, scripts/cards/card-text.mjs):
//   a session with a start time   its starts_at, UTC text such as 2026-12-12T03:30:00Z
//   a session with a day only     its start_on, such as 2026-12-12
//   opening hours                 the weekday of the visit: mon, tue, wed, thu, fri, sat or sun
//   no sessions and no hours      any

export const WEEKDAY_KEYS = Object.freeze(['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun']);
export const ANY_KEY = 'any';

// A card path the Worker accepts from the database: /cards/a/<public id>-<session key>-<8 hex>.jpg.
export const CARD_PATH_RE = /^\/cards\/a\/[a-z0-9_-]+-[a-z0-9]+-[0-9a-f]{8}\.jpg$/;

const weekdayFormats = new Map();
function localWeekday(ms, timeZone) {
  let f = weekdayFormats.get(timeZone);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', { timeZone, weekday: 'short' });
    weekdayFormats.set(timeZone, f);
  }
  return f.format(new Date(ms)).slice(0, 3).toLowerCase();
}

// The keys to look for, best first, for a pick's chosen time.
// time: { session: { startsAt, startOn } | null, slotStartsAt }, as matching returns it and records.js stores it.
// A session's card is the only one that fits it. A visit in opening hours takes the card of the visit's weekday in
// the activity's time zone, else the activity's any card.
export function cardKeys(time, timeZone) {
  if (time.session) {
    const key = time.session.startsAt ?? time.session.startOn;
    return typeof key === 'string' && key !== '' ? [key] : [];
  }
  const ms = Date.parse(time.slotStartsAt);
  if (!Number.isFinite(ms)) return [ANY_KEY];
  return [localWeekday(ms, timeZone), ANY_KEY];
}

// Base64 of the card bytes. The Workers runtime has Uint8Array.prototype.toBase64, which is native and the fastest.
// Node 24 (the tests) lacks it, so a chunked btoa stands in there.
const CHUNK = 0x8000;
export function bytesToBase64(bytes) {
  if (typeof bytes.toBase64 === 'function') return bytes.toBase64();
  let binary = '';
  for (let i = 0; i < bytes.length; i += CHUNK) binary += String.fromCharCode.apply(null, bytes.subarray(i, i + CHUNK));
  return btoa(binary);
}

const FACT_KEYS = Object.freeze(['hook', 'where', 'when', 'cost', 'time']);

// The card a row describes, or null when the row is unusable: a path outside /cards/a/, or facts that are not five
// strings. Returns { path, hash, bytes, facts }.
export function cardFromRow(row) {
  if (!row || typeof row.path !== 'string' || !CARD_PATH_RE.test(row.path)) return null;
  let facts;
  try {
    facts = JSON.parse(row.facts);
  } catch {
    return null;
  }
  if (!facts || typeof facts !== 'object' || !FACT_KEYS.every((k) => typeof facts[k] === 'string')) return null;
  return { path: row.path, hash: row.hash, bytes: row.bytes, facts: Object.fromEntries(FACT_KEYS.map((k) => [k, facts[k]])) };
}

// True when bytes start with the JPEG mark.
export function isJpeg(bytes) {
  return bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
}

// A scene card's key (collector/, /cards/s/<scene>.jpg) and a collected card's key in the CARDS key-value store
// (card/<public id>-<8 hex>). The pick checks both before it builds a URL from them.
export const SCENE_KEY_RE = /^[a-z0-9_]{1,40}$/;
export const COLLECTED_KEY_RE = /^card\/[a-z0-9]{1,40}-[0-9a-f]{8}$/;
