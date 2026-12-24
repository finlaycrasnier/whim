// Step 4 of collecting, by plain code: turn a parsed item into the record that waits in staging, with the page and
// the quote behind each fact (design, "Extract or generate"). The quote check is validate.py's: a fact whose quote is
// not on the page is dropped, so a parser cannot invent a fact. Values from a JSON feed are copied from their field,
// and their quote is the value itself.
import { REQUIRED_DEFAULT, SOURCE_BY_ID } from './sources.js';
import { sourceLine, withSourcePrice } from './source-line.js';
import { localDate, localParts, squash } from './util.js';
import { areaOf } from './areas.js';
import { contacts } from './model.js';

export const SOURCE_TEXT_MAX = 3000;
const FACTS = ['title', 'time', 'price', 'place', 'age', 'genre'];

// True when the quote is on the page: in the item's own text (its row, read from the page), else in the raw page.
// The own text comes first: a scan of a large page for every fact of every item cost 4 ms of a job's 10.
function quoteOn(quote, body, own) {
  if (typeof quote !== 'string' || quote.trim() === '') return false;
  const q = quote.trim();
  if (own.includes(q)) return true;
  if (body.includes(q)) return true;
  return q.includes('&') && body.includes(q.replace(/&/g, '&amp;'));
}

// A price in minor units (cents, pence) above this is a misread: 10,000 dollars or pounds.
export const PRICE_MAX = 1000000;
const saneCents = (cents) => cents === null || cents === undefined || (Number.isInteger(cents) && cents >= 0 && cents <= PRICE_MAX);

// An http or https address, or null. The connector shows links to people, so nothing else passes.
const webAddress = (url) => (typeof url === 'string' && /^https?:\/\/[^\s/]/i.test(url.trim()) ? url.trim() : null);

// True for a day the calendar has, as 2026-12-13. Date.parse alone reads 30 February as 2 March.
const realDay = (day) => typeof day === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(day) && Number.isFinite(Date.parse(`${day}T00:00:00Z`)) && new Date(`${day}T00:00:00Z`).toISOString().startsWith(day);
const realMoment = (text) => typeof text === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(text) && Number.isFinite(Date.parse(text)) && realDay(text.slice(0, 10));

// The sessions with a real date. A bad end is dropped and its session stays.
const saneSessions = (sessions) => sessions
  .filter((s) => (s.start ? realMoment(s.start) : realDay(s.day)))
  .map((s) => (s.end && !(realMoment(s.end) && s.end >= (s.start ?? '')) ? { ...s, end: null } : s));

// The reason of an item whose dates read as a run filled in day by day (register: falseDailyRuns).
export const FALSE_DAILY_RUN = 'one date a day with no end, on days or at hours the place is shut';
const FALSE_RUN_MIN = 5;
const NIGHT_HOURS = 6;

// True when the sessions of a source flagged falseDailyRuns are not real dates: at least 5 of them, at most one a day,
// none with an end, and either 5 or more days in a row that take in a Saturday and a Sunday, or every start between
// midnight and 6am. All in the source city's time.
export function falseDailyRun(source, sessions) {
  if (source?.falseDailyRuns !== true || sessions.length < FALSE_RUN_MIN || sessions.some((s) => s.end)) return false;
  const zone = areaOf(source).timeZone;
  const days = sessions.map((s) => (s.start ? localDate(Date.parse(s.start), zone) : s.day));
  if (new Set(days).size !== days.length) return false;
  if (sessions.every((s) => s.start && localParts(Date.parse(s.start), zone).hour < NIGHT_HOURS)) return true;
  const numbers = days.map((d) => Date.parse(`${d}T00:00:00Z`) / 86400000).sort((a, b) => a - b);
  let length = 0;
  const weekend = new Set();
  return numbers.some((n, i) => {
    if (i === 0 || n !== numbers[i - 1] + 1) {
      length = 0;
      weekend.clear();
    }
    length += 1;
    // Day 0, 1 January 1970, was a Thursday, so 2 is a Saturday and 3 a Sunday.
    const weekday = n % 7;
    if (weekday === 2 || weekday === 3) weekend.add(weekday);
    return length >= FALSE_RUN_MIN && weekend.size === 2;
  });
}

// Returns { record } or { dropped: why }. pageUrl is the page the item was read from.
export function extract(item, { source, pageUrl, body, nowMs }) {
  if (!item.key || !item.title) return { dropped: 'no identity or no title' };
  if (item.online) return { dropped: 'online' };
  if (falseDailyRun(source, saneSessions(item.sessions))) return { dropped: FALSE_DAILY_RUN };
  // The source city's date: the day the page was read where the source is.
  const today = localDate(nowMs, areaOf(source).timeZone);
  const own = squash(`${item.quotes?.row ?? ''} ${item.description ?? ''}`);
  const checked = (fact) => source.json === true || quoteOn(item.quotes?.[fact], body, own);
  if (!checked('title')) return { dropped: 'the title is not on the page' };
  const facts = {};
  const empty = {};
  for (const fact of FACTS) {
    const q = item.quotes?.[fact];
    if (typeof q === 'string' && q.trim() !== '' && checked(fact)) facts[fact] = { url: pageUrl, quote: q.trim().slice(0, 300) };
  }
  // A fact whose quote failed the check is dropped, and its field is empty with the cause "read failed".
  const keepTime = item.sessions.length > 0 && (facts.time || !item.quotes?.time);
  const keepPrice = item.price && saneCents(item.price.cents) && (facts.price || source.json === true);
  const keepAge = item.minAge !== null && item.minAge !== undefined && (facts.age || source.json === true);
  const keepGenre = item.genre && (facts.genre || source.json === true);
  if (!keepPrice) empty.price = item.price ? 'read_failed' : 'not_published';
  if (!keepAge) empty.min_age = 'not_published';
  const record = {
    source: source.id,
    // The source's city: its dates, currency and place search. The record goes live in the area of its map point.
    sourceCity: source.city,
    key: String(item.key).slice(0, 500),
    link: webAddress(item.link),
    title: squash(item.title).slice(0, 300),
    // A title with a web address, an email address or a phone number never goes live, and never replaces a stored one.
    ...(contacts(squash(item.title)).length ? { titleContacts: true } : {}),
    description: item.description ? squash(item.description).slice(0, SOURCE_TEXT_MAX) : null,
    photo: webAddress(item.photo),
    place: { ...item.place, name: item.place.name ? squash(item.place.name).slice(0, 200) : null },
    sessions: keepTime ? saneSessions(item.sessions).slice(0, 60) : [],
    // The run of days the sessions are part of, when they are (parse/common.js daySessions). The fingerprint uses it.
    ...(item.run ? { run: item.run } : {}),
    price: keepPrice ? item.price : null,
    minAge: keepAge ? item.minAge : null,
    genre: keepGenre ? squash(item.genre).slice(0, 200) : null,
    category: item.category ? squash(item.category).slice(0, 300) : null,
    organiser: item.organiser ? squash(item.organiser).slice(0, 200) : null,
    act: item.act ? squash(item.act).slice(0, 200) : null,
    approval: item.approval === true,
    ...(item.audience ? { audience: item.audience } : {}),
    kind: source.kind ?? null,
    sourceText: squash([item.title, item.description].filter(Boolean).join('. ')).slice(0, SOURCE_TEXT_MAX),
    evidence: { checked: today, facts, ...(Object.keys(empty).length ? { empty } : {}) },
    fetchedOn: today,
  };
  return { record: withSourcePrice(record) };
}

// The fingerprint of what the record states. An item whose fingerprint has not changed stops before any step that
// costs (design, "Discover").
// A plain 2 x 53-bit hash, not SHA-256: it only tells changed from unchanged, and crypto.subtle cost about 45
// microseconds a call, 2 ms for a part of 50 items.
//
// A run of days gives its sessions from today on, so they differ each day. The fingerprint takes the run's first and
// last day instead, or every open exhibition would be staged and written again at each read. A run with more days
// left than its sessions hold is staged again every RENEW_DAYS, so stored sessions always reach well past today.
const RENEW_DAYS = 30;
function sessionFacts(record) {
  const { run, sessions } = record;
  if (!run || sessions.length === 0) return sessions;
  const last = sessions.at(-1);
  const whole = (last.day ?? last.start?.slice(0, 10)) >= run.to;
  return [run.from, run.to, last.status, whole ? null : Math.floor(Date.parse(record.fetchedOn) / 86400000 / RENEW_DAYS)];
}

//
// The source's own sentence (sources.js: about) is Whim's text, not the page's, so it counts as no description. An item
// is then the same before and after its source gets a sentence, or a better one, and is not staged and written again.
export function fingerprint(record) {
  const said = record.description === sourceLine(SOURCE_BY_ID.get(record.source), record) ? null : record.description;
  const facts = [record.title, record.link, record.place.name, record.place.address, sessionFacts(record), record.price, record.minAge, said];
  const text = JSON.stringify(facts);
  return hash53(text, 1).toString(16).padStart(14, '0') + hash53(text, 2).toString(16).padStart(14, '0');
}

// cyrb53 (public domain): a fast 53-bit string hash.
function hash53(str, seed) {
  let h1 = 0xdeadbeef ^ seed;
  let h2 = 0x41c6ce57 ^ seed;
  for (let i = 0; i < str.length; i += 1) {
    const ch = str.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return 4294967296 * (2097151 & h2) + (h1 >>> 0);
}

// The facts a run check counts as required for one record.
export function hasRequired(record, required = REQUIRED_DEFAULT) {
  return required.every((f) => {
    if (f === 'title') return Boolean(record.title);
    if (f === 'time') return record.sessions.length > 0;
    if (f === 'place') return Boolean(record.place.name || record.place.address);
    if (f === 'price') return record.price !== null;
    return true;
  });
}

// The next start of a record, as UTC text, or null.
export function nextStart(record, nowMs) {
  let best = null;
  for (const s of record.sessions) {
    const at = s.start ?? (s.day ? `${s.day}T12:00:00Z` : null);
    if (at && Date.parse(at) >= nowMs - 3 * 3600000 && (best === null || at < best)) best = at;
  }
  return best;
}
