// Small helpers the collector's steps share: text clean-up, local time in each city's zone, hashes and money.

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ndash: '–', mdash: '—', hellip: '…', rsquo: '’', lsquo: '‘', rdquo: '”', ldquo: '“', eacute: 'é', egrave: 'è', ntilde: 'ñ', pound: '£' };

// Decodes the HTML entities a page uses in text: named ones above, and every numeric one.
export function decodeEntities(s) {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => {
    if (e[0] === '#') {
      const code = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code < 0x110000 ? String.fromCodePoint(code) : m;
    }
    return ENTITIES[e.toLowerCase()] ?? m;
  });
}

// The text of an HTML fragment: tags dropped, entities decoded, white space squashed.
export function textOf(html) {
  if (typeof html !== 'string') return '';
  return squash(decodeEntities(html.replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, ' ').replace(/<br\s*\/?>/gi, ' ').replace(/<\/(p|div|li|h\d)>/gi, ' ').replace(/<[^>]*>/g, ' ')));
}

export const squash = (s) => (typeof s === 'string' ? s.replace(/\s+/g, ' ').trim() : '');

export const nonEmpty = (s) => (typeof s === 'string' && s.trim() !== '' ? s.trim() : null);

// ---- Time ----

// Each zone the collector serves follows a fixed summer-time rule. Plain arithmetic replaces Intl here, because one
// Intl call costs about 35 microseconds and a list page converts hundreds of times inside a 10 ms CPU budget. A test
// checks each zone against Intl over two years.
//   America/Los_Angeles  the US rule (since 2007): summer time from the second Sunday of March at 2 am local
//                        (10:00 UTC) to the first Sunday of November at 2 am local (09:00 UTC)
//   Europe/London        the UK rule: summer time from the last Sunday of March at 01:00 UTC to the last Sunday of
//                        October at 01:00 UTC
// std is the zone's offset from UTC in winter, in minutes. Summer time is one hour more.
export const SF_ZONE = 'America/Los_Angeles';

function nthSunday(year, month, n) {
  const firstDay = new Date(Date.UTC(year, month, 1)).getUTCDay();
  return 1 + ((7 - firstDay) % 7) + 7 * (n - 1);
}
function lastSunday(year, month) {
  const last = new Date(Date.UTC(year, month + 1, 0));
  return last.getUTCDate() - last.getUTCDay();
}

const ZONES = Object.freeze({
  'America/Los_Angeles': { std: -480, summer: (y) => [Date.UTC(y, 2, nthSunday(y, 2, 2), 10), Date.UTC(y, 10, nthSunday(y, 10, 1), 9)] },
  'Europe/London': { std: 0, summer: (y) => [Date.UTC(y, 2, lastSunday(y, 2), 1), Date.UTC(y, 9, lastSunday(y, 9), 1)] },
  UTC: { std: 0, summer: null },
});
export const ZONE_NAMES = Object.freeze(Object.keys(ZONES));

function zoneRule(zone) {
  const rule = ZONES[zone];
  if (!rule) throw new Error(`no time rule for the zone ${zone}`);
  return rule;
}

// The summer span of each zone and year, worked out once per isolate.
const spans = new Map();
function summerSpan(zone, rule, year) {
  const key = `${zone}|${year}`;
  let span = spans.get(key);
  if (!span) {
    span = rule.summer(year);
    spans.set(key, span);
  }
  return span;
}

// The offset of a zone from UTC at a moment, in minutes (San Francisco -480 or -420, London 0 or 60).
export function offsetMinutes(ms, zone = SF_ZONE) {
  const rule = zoneRule(zone);
  if (!rule.summer) return rule.std;
  const [from, to] = summerSpan(zone, rule, new Date(ms).getUTCFullYear());
  return ms >= from && ms < to ? rule.std + 60 : rule.std;
}

// The UTC moment of a wall-clock time in a zone. Returns ms, or NaN for a clock time that does not exist (the
// spring-forward hour). The repeated autumn hour is read as its first (summer time) occurrence.
export function localToUtcMs(year, month, day, hour, minute, zone = SF_ZONE) {
  if (![year, month, day, hour, minute].every(Number.isInteger) || month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59) return NaN;
  const wall = Date.UTC(year, month - 1, day, hour, minute);
  if (new Date(wall).getUTCDate() !== day) return NaN;
  const { std } = zoneRule(zone);
  // The wall time read as summer time, then as winter time. A reading holds when the zone has that offset then.
  const asSummer = wall - (std + 60) * 60000;
  if (offsetMinutes(asSummer, zone) === std + 60) return asSummer;
  const asWinter = wall - std * 60000;
  if (offsetMinutes(asWinter, zone) === std) return asWinter;
  return NaN;
}

export function localParts(ms, zone = SF_ZONE) {
  const d = new Date(ms + offsetMinutes(ms, zone) * 60000);
  return { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate(), hour: d.getUTCHours(), minute: d.getUTCMinutes() };
}

// The local date of a moment in a zone (San Francisco unless given), as 2026-12-13.
export function localDate(ms, zone = SF_ZONE) {
  const p = localParts(ms, zone);
  return `${p.year}-${String(p.month).padStart(2, '0')}-${String(p.day).padStart(2, '0')}`;
}

// UTC text in the database's form, 2026-12-13T18:30:00Z.
export function utcText(ms) {
  return new Date(Math.floor(ms / 1000) * 1000).toISOString().replace(/\.\d{3}Z$/, 'Z');
}

// Reads an ISO moment. Returns ms, or NaN. The T may be a space, and an offset may be written +00:00 or +0000.
// A moment with no offset is read as local time in the zone (San Francisco unless given). A real offset is always
// kept. localZ: the source writes Z on times that are really local time, so a Z is read as local time too.
export function parseMoment(text, zone = SF_ZONE, { localZ = false } = {}) {
  if (typeof text !== 'string') return NaN;
  const m = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?\s?(Z|[+-]\d{2}:?\d{2})?$/.exec(text.trim());
  if (!m) return NaN;
  if (m[7] && !(m[7] === 'Z' && localZ)) {
    const offset = m[7] === 'Z' ? 'Z' : m[7].length === 5 ? `${m[7].slice(0, 3)}:${m[7].slice(3)}` : m[7];
    return Date.parse(`${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6] ?? '00'}${offset}`);
  }
  return localToUtcMs(Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4]), Number(m[5]), zone);
}

export const isDay = (s) => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`));

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
export function monthNumber(word) {
  const i = MONTHS.indexOf(String(word).slice(0, 3).toLowerCase());
  return i < 0 ? null : i + 1;
}

// The year of a month and day with no year, read on a listing seen at nowMs: the year that puts the date nearest to
// now, from 2 months back. A listing shows coming dates, so December's page lists January of the next year.
export function yearFor(month, day, nowMs, zone = SF_ZONE) {
  const now = localParts(nowMs, zone);
  for (const year of [now.year, now.year + 1]) {
    const ms = Date.UTC(year, month - 1, day);
    if (ms >= Date.UTC(now.year, now.month - 1, now.day) - 62 * 86400000) return year;
  }
  return now.year + 1;
}

// A clock time such as 8pm, 8:30pm, 10:30 PM or 20:00. Returns minutes after midnight, or null.
export function clockMinutes(text) {
  const m = /^(\d{1,2})(?::(\d{2}))?\s*([ap])\.?\s*m?\.?$/i.exec(String(text).trim());
  if (m) {
    let h = Number(m[1]) % 12;
    if (m[3].toLowerCase() === 'p') h += 12;
    const min = m[2] ? Number(m[2]) : 0;
    return h < 24 && min < 60 ? h * 60 + min : null;
  }
  const t = /^(\d{1,2}):(\d{2})$/.exec(String(text).trim());
  if (t && Number(t[1]) < 24 && Number(t[2]) < 60) return Number(t[1]) * 60 + Number(t[2]);
  return null;
}

// ---- Money ----

// How each currency writes an amount: a sign before it, or a code or word after it.
const AMOUNT = '(\\d{1,4}(?:,\\d{3})*(?:\\.\\d{1,2})?)';
const MONEY = Object.freeze({
  USD: { sign: new RegExp(`\\$\\s?${AMOUNT}`), word: /(\d{1,4}(?:\.\d{1,2})?)\s?(?:usd|dollars)/ },
  GBP: { sign: new RegExp(`£\\s?${AMOUNT}`), word: /(\d{1,4}(?:\.\d{1,2})?)\s?(?:gbp|pounds)/ },
});

// The first amount in a price text, in minor units (cents or pence): "$15", "$12.50", "15 USD", "£8", "8 GBP". Free
// words give 0. Returns null when the text has no amount. currency (USD or GBP) reads only that currency's amounts;
// with none, both are read. A sign counts before a word.
export function priceCents(text, currency = null) {
  if (typeof text !== 'string') return null;
  const t = text.toLowerCase();
  const kinds = currency ? (MONEY[currency] ? [MONEY[currency]] : []) : Object.values(MONEY);
  for (const form of ['sign', 'word']) {
    let best = null;
    for (const k of kinds) {
      const m = k[form].exec(t);
      if (m && (best === null || m.index < best.index)) best = m;
    }
    if (best) return Math.round(Number(best[1].replace(/,/g, '')) * 100);
  }
  if (/^\s*free\b/.test(t) || /\bfree\s*(entry|admission|event|show)?\s*$/.test(t)) return 0;
  return null;
}

// An amount in a currency's sign: $37.44, £12, or 12 EUR for a currency with no sign here.
export function moneyText(amount, currency) {
  const n = Number.isInteger(amount) ? String(amount) : amount.toFixed(2);
  if (currency === 'USD') return `$${n}`;
  if (currency === 'GBP') return `£${n}`;
  return `${n} ${currency}`;
}

// ---- Hashes ----

const enc = new TextEncoder();
export async function sha256Hex(text) {
  const digest = await crypto.subtle.digest('SHA-256', enc.encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

// The public id a collected record takes: its area's prefix (areas.js, idPrefix: sfc, wfc, ldnc) plus 10 hex digits
// of the hash of its source and item key. The same item always gets the same id, so a job that runs twice cannot
// make a second activity.
export async function publicIdFor(sourceId, itemKey, prefix = 'sfc') {
  return `${prefix}${(await sha256Hex(`${sourceId}\n${itemKey}`)).slice(0, 10)}`;
}

// A title reduced for comparison: lower case, letters and digits, with "the", "a" and "an" dropped.
export function titleWords(title) {
  return squash(String(title ?? '').toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, ' '))
    .split(' ')
    .filter((w) => w && !['the', 'a', 'an', 'and', 'with', 'w', 'at', 'presents', 'live', 'sf', 'in'].includes(w));
}
