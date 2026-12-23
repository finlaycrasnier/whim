// What every parser returns, and helpers they share.
//
// A parser is parse(body, ctx) and returns { items, pages }:
//   items  the activities the page states, each an item (below)
//   pages  further pages to read: { url, step: 'list' | 'item', context } (context is a small object the next job
//          carries, such as the list's own facts for the item)
// ctx: { url (the page read), nowMs, source (the register entry), context (from the job that found this page) }
//
// An item, as the page states it. Every value a page does not state is null. quotes holds the exact text each fact
// was read from (a slice of the page, or the JSON value), and extract.js keeps a fact only when its quote is on the page.
//   key          the source's own id, else the page address
//   link         the item's own page
//   title, description (the page's words about this item only), photo
//   place        { name, address, lat, lon }
//   sessions     [{ start: UTC text | null, day: 'YYYY-MM-DD' | null, end: UTC text | null, status }]
//   price        { cents, text } or null
//   minAge       0 for all ages, or the lowest age
//   genre        the source's own genre field (a fact, never inferred)
//   category     the source's own category words, for the kind rules
//   organiser, act
//   audience     who the programme is for, as the source's own list of words, or null (kind.js keepOrSkip)
//   run          { from, to } when the sessions are the days of one run of days (daySessions below), else null
//   online       true when the page says it happens online
//   approval     true when the host must approve each guest
//   quotes       { title, time, price, place, age, genre }
import { decodeEntities, isDay, squash, textOf, utcText } from '../util.js';
import { sourceLine } from '../source-line.js';

export function emptyItem() {
  return {
    key: null, link: null, title: null, description: null, photo: null,
    place: { name: null, address: null, lat: null, lon: null },
    sessions: [], price: null, minAge: null, genre: null, category: null, organiser: null, act: null,
    audience: null, run: null, online: false, approval: false, quotes: {},
  };
}

export function absolute(href, base) {
  try {
    const u = new URL(decodeEntities(href), base);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    u.hash = '';
    return u.href;
  } catch {
    return null;
  }
}

// Every href on a page, absolute and without duplicates, in page order.
export function hrefs(body, base) {
  const out = [];
  const seen = new Set();
  const re = /<a\b[^>]*?\shref\s*=\s*("([^"]*)"|'([^']*)')/gi;
  let m;
  while ((m = re.exec(body)) !== null) {
    const url = absolute(m[2] ?? m[3], base);
    if (url && !seen.has(url)) {
      seen.add(url);
      out.push(url);
    }
  }
  return out;
}

export const sessionAt = (ms, endMs = null, status = 'live') => ({
  start: utcText(ms),
  day: null,
  end: Number.isFinite(endMs) && endMs > ms ? utcText(endMs) : null,
  status,
});

export const daySession = (day, status = 'live') => ({ start: null, day, end: null, status });

// The most days one run gives sessions for.
export const RUN_DAYS = 60;
const DAY_MS = 86400000;
const dayMs = (day) => Date.parse(`${day}T00:00:00Z`);
const dayText = (ms) => new Date(ms).toISOString().slice(0, 10);

// The sessions of something open from one day to another (an exhibition): one for each day from today to its last
// day, at most RUN_DAYS. first: the session of the first day, kept while that day has not passed (it may know its
// clock time). from, to and today are local days. Returns { sessions, run }, where run is null when there is one day
// only, or every day has passed.
export function daySessions(first, from, to, today) {
  if (!isDay(from) || !isDay(to) || !isDay(today) || to <= from || to < today) return { sessions: [first], run: null };
  const sessions = from >= today ? [first] : [];
  const end = dayMs(to);
  for (let at = from >= today ? dayMs(from) + DAY_MS : dayMs(today); at <= end && sessions.length < RUN_DAYS; at += DAY_MS) {
    sessions.push(daySession(dayText(at), first.status));
  }
  return { sessions, run: { from, to } };
}

// An item's sessions in time order, one per start.
export function sortSessions(item) {
  const seen = new Set();
  item.sessions = item.sessions
    .filter((s) => {
      const at = s.start ?? s.day;
      if (seen.has(at)) return false;
      seen.add(at);
      return true;
    })
    .sort((a, b) => String(a.start ?? a.day).localeCompare(String(b.start ?? b.day)));
}

// Items of one event with the same name as one item: the first one's facts, every session (one per start), and
// the lowest price.
export function joinPerformances(items, key) {
  const [head] = items;
  if (items.length === 1) return { ...head, key };
  const item = { ...head, key, run: null, sessions: items.flatMap((it) => it.sessions) };
  for (const it of items) {
    if (it.price && (!item.price || it.price.cents < item.price.cents)) {
      item.price = it.price;
      item.quotes = { ...item.quotes, price: it.quotes?.price ?? null };
    }
  }
  sortSessions(item);
  return item;
}

export { decodeEntities, squash, textOf };

// A JSON body, or null when it does not parse.
export function json(body) {
  try {
    return JSON.parse(body);
  } catch {
    return null;
  }
}

// The listing check of a source's items: true when an item's map point, or else its address, is in the source's area
// (areas.js). An item with neither passes, and the location step decides later.
export { inArea, areaOf, isTownName } from '../areas.js';

// Titles that sell something other than an activity: a season ticket, a gift voucher, a membership, a donation.
// Every source's items are checked, since venue listings carry these next to their events. The product must end the
// title (a year may follow), so "Gift Card Making Workshop" stays; a donation counts only at the start of the title,
// so "Yoga by donation" stays.
export const NOT_ACTIVITY = /\b(?:season\s+tickets?|gift\s+(?:vouchers?|cards?)|memberships?)(?:\s+\d{4})?\s*$|^\s*(?:make\s+a\s+)?(?:donations?|donate)\b/i;

// Titles that say a venue is shut or hired out: "Closed for a Private Event", "No Dharma Talk (Temple Closed)",
// "Private Party", "Christmas closure", "Holiday Hours", and a list of holidays that names Christmas Day or Boxing Day
// and nothing else ("CHRISTMAS EVE, CHRISTMAS DAY & BOXING DAY", The Horn's closing notice). Zen centres also list an
// event that is off: "No Dharma Talk 12/27", "not meeting 12/24". A title with any other
// word stays ("Boxing Day Rave", "Private Peaceful", "Closed Doors"), and so does "New Year's Eve", which names a party.
const NOTICES = [
  /^\s*(?:we(?:['’]re|\s+are)\s+)?closed(?:\s+(?:for|on|until|till|today|tonight|all)\b.*)?[\s!.]*$/i,
  /\bclosed\s*[)\]]/i,
  /\bno\s+dharma\s+talk\b/i,
  /\bnot\s+meeting\s+(?:on\s+)?\d{1,2}\/\d{1,2}\b/i,
  /^\s*(?:closed\s+)?private\s+(?:event|party|hire|function|booking)s?[\s!.]*$/i,
  /\b(?:christmas|xmas|holiday|venue|temporary|seasonal)\s+(?:closures?|closing|(?:opening\s+)?(?:hours|times))[\s!.]*$/i,
  /^(?=.*\b(?:christmas|xmas|boxing)\s+day\b)(?:\s|[-–—,&+/]|(?:christmas|xmas|boxing|new\s+year['’]?s?|eve|day|and|bank|holidays?)\b)+$/i,
];
export const isNotice = (title) => NOTICES.some((re) => re.test(title));

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// A title without a trailing " - <place>" or " | <place>" ("Jazz Jam - The Horn" becomes "Jazz Jam"). The quote
// keeps the page's own words.
export function titleWithoutPlace(title, placeNames) {
  let out = title;
  for (const name of placeNames) {
    const n = squash(name ?? '');
    if (n === '') continue;
    const re = new RegExp(`\\s+[-–—|]\\s*${escapeRe(n).replace(/\s+/g, '\\s+')}\\s*$`, 'i');
    const cut = out.replace(re, '').trim();
    if (cut !== '') out = cut;
  }
  return out;
}

// ---- Marks in a title ----
// A title can say that the event is off or full: "Canceled: Board Game Night", "Jazz Jam (SOLD OUT)", "Talk -
// Postponed", "*CANCELLED* Quiz". The mark is a word set off by a colon, a dash, a bar, brackets or asterisks. The
// same word inside a normal title ("The Cancelled Debate", "Cancelled Plans: a comedy") is no mark.
const MARK_WORD = '(?:(?:event|show|now)\\s+)?(cancell?ed|postponed|sold[\\s-]?out)';
const MARKS = [
  // At the start: "Canceled: X", "Postponed - X", "**CANCELLED** X", "*CANCELLED X", and in capitals "SOLD OUT! X". In
  // small letters an exclamation is part of a name ("Cancelled! The Musical").
  new RegExp(`^[\\s*]*${MARK_WORD}\\s*(?:!*\\s*[-–—:|*][-–—:|!*]*|!{2,})\\s*`, 'i'),
  /^[\s*]*(?:(?:EVENT|SHOW|NOW)\s+)?(CANCELL?ED|POSTPONED|SOLD[\s-]?OUT)\s*!+\s*/,
  new RegExp(`^\\s*\\*+\\s*${MARK_WORD}\\b\\s*`, 'i'),
  // Anywhere, in brackets with an optional reason, or between asterisks: "X (cancelled due to rain)".
  new RegExp(`[[(][\\s*]*${MARK_WORD}(?:\\s*[-–—:;,.!*][^\\])]*|\\s+(?:due|until|till|to|by|because|tonight|today)\\b[^\\])]*)?\\s*[\\])]`, 'i'),
  new RegExp(`\\*+\\s*${MARK_WORD}\\s*!*\\s*\\*+`, 'i'),
  // At the end, after a dash, a bar, a colon or an asterisk: "X - CANCELLED".
  new RegExp(`(?:\\s[-–—]\\s*|[-–—|:*]\\s+|[–—|:*])${MARK_WORD}[\\s!.*]*$`, 'i'),
  // The whole title, in capitals ("CANCELLED"): in small letters it can be the name of a show.
  /^\s*(CANCELL?ED|POSTPONED|SOLD[\s-]?OUT)[\s!.]*$/,
];
// Every mark holds one of these words, so a normal title costs one test.
const MARK_HINT = /cancell?ed|postponed|sold[\s-]?out/i;
// How far each status is from live. A title's mark never makes a session look better than its own status does.
const GRAVITY = { live: 0, sold_out: 1, rescheduled: 2, postponed: 3, cancelled: 4 };
export const worseStatus = (a, b) => ((GRAVITY[b] ?? 0) > (GRAVITY[a] ?? 0) ? b : a);

// Reads the marks of a title. Returns { title, status }: the title without its marks, and the status they give, or
// null for none. A title that is only a mark keeps its words, so the item still has a title.
export function readMark(raw) {
  if (!MARK_HINT.test(raw)) return { title: raw, status: null };
  let title = raw;
  let status = null;
  for (let i = 0; i < MARKS.length;) {
    const m = MARKS[i].exec(title);
    if (!m) {
      i += 1;
      continue;
    }
    const word = m[1].toLowerCase();
    status = worseStatus(status, word.startsWith('c') ? 'cancelled' : word.startsWith('p') ? 'postponed' : 'sold_out');
    title = `${title.slice(0, m.index)} ${title.slice(m.index + m[0].length)}`;
    i = 0;
  }
  if (status === null) return { title: raw, status };
  // What stood between the mark and the title goes too ("X - (CANCELLED)").
  title = squash(title).replace(/^[-–—:|!*\s]+/, '').replace(/\s*[-–—:|]+$/, '');
  return { title: title === '' ? squash(raw) : title, status };
}

// The step every parser's items pass (parse/index.js): a mark in the title sets the status of the item's sessions,
// items that are not activities are left out, titles lose their marks and a trailing place name, and an item with no
// description takes the source's own sentence (register entry: about). The quotes keep the page's own words. A parser
// that puts the title in an item's key, or joins items by title, calls readMark itself, so a mark never changes the
// key: under a new key the item would be a second one, and the first would stay live.
export function tidyItems(items, source) {
  const out = [];
  for (const item of items) {
    if (typeof item.title === 'string') {
      const places = [item.place?.name, source?.defaultPlace?.name];
      const written = titleWithoutPlace(item.title, places);
      const { title, status } = readMark(written);
      item.title = title;
      if (status) {
        item.title = titleWithoutPlace(title, places);
        item.sessions = item.sessions.map((s) => ({ ...s, status: worseStatus(s.status, status) }));
        if (item.description) item.description = item.description.split(written).join(title);
      }
      if (NOT_ACTIVITY.test(item.title) || isNotice(item.title)) continue;
    }
    if (!item.description) item.description = sourceLine(source, item);
    out.push(item);
  }
  return out;
}
