// Builds the answer's entry from a database activity, in the shape the catalogue entries have, so the tools
// show a database pick the same way as a catalogue entry: title, description, place, when, duration, cost,
// booking, kit, setting and link. Part of Delivery: matching hands over the row and the chosen time.

import { CURRENCY_SIGNS, cityByKey, cityTimeZone } from './cities.js';

// The activity columns the entry reads. records.js selects these for a stored recommendation.
export const ENTRY_COLUMNS = Object.freeze([
  'public_id', 'city', 'title', 'description', 'link', 'place_name', 'address', 'setting', 'time_text',
  'duration_min_minutes', 'duration_max_minutes', 'currency', 'price_amount', 'price_text', 'booking_required',
  'booking_text', 'min_age', 'id_required', 'kit_or_skill', 'hours_kind', 'step_free',
]);

// Activity text comes from collected web pages and goes into the tool answer as labelled lines. Every run of
// whitespace, line breaks included, becomes one space, so no field can start a line of its own (such as a forged
// "Check-in:" line).
export const text = (v) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim() : '');

const ABBREVIATIONS = new Set(['mr', 'mrs', 'ms', 'dr', 'st', 'jr', 'sr', 'vs', 'no', 'ave', 'blvd', 'mt', 'ft', 'inc', 'co', 'approx', 'e.g', 'i.e', 'a.m', 'p.m']);

// The first sentence of a text. An abbreviation such as "Mr." or an initial does not end a sentence. The session cards
// use it too (scripts/cards/card-text.mjs).
export function sentenceOf(value) {
  const s = text(value);
  const re = /([.!?])\s+(?=["“'‘(]?[A-Z0-9])/g;
  let m;
  while ((m = re.exec(s)) !== null) {
    const before = s.slice(0, m.index);
    const word = (/([A-Za-z.]+)$/.exec(before)?.[1] ?? '').toLowerCase();
    if (m[1] === '.' && (ABBREVIATIONS.has(word) || /^[a-z]$/.test(word))) continue;
    return s.slice(0, m.index + 1);
  }
  return s;
}

// The longest sentence the Activity line of an answer holds. A longer one is cut on a word.
export const SENTENCE_MAX_CHARS = 180;
const cutOnWord = (s, max) => (s.length <= max ? s : `${s.slice(0, max - 3).replace(/\s+\S*$/, '').replace(/[\s,;:–—-]+$/, '')}...`);

// A name as plain words, to tell when two texts name the same thing: "The Horn" and "Horn", "Café X" and "Cafe X".
const words = (s) => ` ${s.normalize('NFKD').replace(/\p{M}/gu, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim().replace(/^the /i, '')} `;
const plain = (s) => words(s).toLowerCase();

// What the activity is, for the first lines of an answer whose picture shows no words: the first sentence of its
// description, and its place name. hook: '' with no description; a first sentence that only repeats the title gives
// way to the next one. where: '' when the place has no name, the title is that name, or the hook already gives it.
export function whatAndWhere(entry) {
  const title = text(entry.title);
  const about = text(entry.description);
  let sentence = sentenceOf(about);
  if (plain(sentence) === plain(title)) sentence = sentenceOf(about.slice(sentence.length));
  const hook = cutOnWord(sentence, SENTENCE_MAX_CHARS);
  const place = text(entry.place?.name);
  // With its capitals: "a walled garden" does not name the place "Garden".
  const known = place === '' || plain(place) === plain(title) || words(hook).includes(words(place));
  return { hook, where: known ? '' : place };
}

// The link as one line, or '' unless it parses as a URL with the scheme http: or https:. An activity with no such
// link counts as having no link (matching removes it under needed_facts).
export function webLink(v) {
  const link = text(v);
  if (link === '') return '';
  try {
    const { protocol } = new URL(link);
    return protocol === 'http:' || protocol === 'https:' ? link : '';
  } catch {
    return '';
  }
}

// The activity's time zone, by its city (cities.js).
export const timeZoneOf = (city) => cityTimeZone(city);

// True when the city writes dates day first (12 Dec 2026). The others keep the ISO date (2026-12-12).
const dayFirstIn = (city) => cityByKey(city)?.dayFirst === true;

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

// A date as the When text shows it: "Sat 2026-12-12", or "Sat 12 Dec 2026" when the city writes the day first.
function dayText(weekday, year, month, day, dayFirst) {
  return dayFirst ? `${weekday} ${Number(day)} ${MONTHS[Number(month) - 1]} ${year}` : `${weekday} ${year}-${month}-${day}`;
}

const formatters = new Map();
function partsAt(ms, timeZone, dayFirst = false) {
  let f = formatters.get(timeZone);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hourCycle: 'h23',
      weekday: 'short',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    });
    formatters.set(timeZone, f);
  }
  const out = {};
  for (const p of f.formatToParts(new Date(ms))) if (p.type !== 'literal') out[p.type] = p.value;
  return {
    day: dayText(out.weekday, out.year, out.month, out.day, dayFirst),
    date: `${out.year}-${out.month}-${out.day}`,
    clock: `${out.hour}:${out.minute}`,
  };
}

const WEEKDAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
function dayOnly(date, dayFirst) {
  const [y, m, d] = date.split('-');
  return dayText(WEEKDAY_NAMES[new Date(Date.UTC(Number(y), Number(m) - 1, Number(d))).getUTCDay()], y, m, d, dayFirst);
}

// The When text, in the catalogue's format and in the activity's own time zone.
// A session: "Sat 2026-12-12, 19:00-21:00", or "Sat 2026-12-12, 19:00" when no end is known, or
// "Sat 2026-12-12, time not listed" for a session with a day and no time.
// Opening hours: "Sun 2026-12-13, between 10:30 and 12:30", the part of the free time when the person can be
// there, after travel.
// dayFirst: the city writes the day first, so the date reads "Sat 12 Dec 2026" (Watford).
export function whenText(time, timeZone, dayFirst = false) {
  if (time.session) {
    const { startsAt, endsAt, startOn } = time.session;
    if (startsAt === null) return `${dayOnly(startOn, dayFirst)}, time not listed`;
    const start = partsAt(Date.parse(startsAt), timeZone, dayFirst);
    if (endsAt === null) return `${start.day}, ${start.clock}`;
    return `${start.day}, ${start.clock}-${partsAt(Date.parse(endsAt), timeZone).clock}`;
  }
  const from = partsAt(Date.parse(time.slotStartsAt), timeZone, dayFirst);
  const to = partsAt(Date.parse(time.slotEndsAt), timeZone);
  return `${from.day}, between ${from.clock} and ${to.clock}`;
}

function money(cents, currency) {
  const amount = cents % 100 === 0 ? String(cents / 100) : (cents / 100).toFixed(2);
  const sign = CURRENCY_SIGNS[currency];
  return sign ? `${sign}${amount}` : `${amount} ${currency}`;
}

const squash = (s) => s.toLowerCase().replace(/\s+/g, '').replace(/\.$/, '');

// What open public land with no stated price costs: nothing to walk in. A stated price (a car park charge) shows as
// stated.
export const OPEN_LAND_COST = 'free to walk (open public land)';

// Cost on the card. "Free" only when the price is 0. An unknown price reads "Price not listed", or OPEN_LAND_COST for
// open land (hours_kind always_open). Otherwise the amount, or the price text when it says more than the amount.
export function costText(row) {
  if (!Number.isInteger(row.price_amount)) return row.hours_kind === 'always_open' ? OPEN_LAND_COST : 'Price not listed';
  const plain = row.price_amount === 0 ? 'Free' : money(row.price_amount, row.currency);
  const words = text(row.price_text);
  if (words === '') return plain;
  const same = new Set([squash(plain), squash(money(row.price_amount, row.currency))]);
  // "Free", "0" and the amount with the currency's sign ("$0", "£0.00") all say free.
  const sign = squash(CURRENCY_SIGNS[row.currency] ?? '');
  if (row.price_amount === 0) for (const v of ['free', '0', `${sign}0`, `${sign}0.00`]) same.add(v);
  else same.add(squash((row.price_amount / 100).toFixed(2))).add(squash(`${CURRENCY_SIGNS[row.currency] ?? ''}${(row.price_amount / 100).toFixed(2)}`));
  // A price text of "Free" beside an amount above 0 contradicts it, and the amount wins.
  if (same.has(squash(words)) || (row.price_amount > 0 && squash(words) === 'free')) return plain;
  return words;
}

function minutesText(m) {
  if (m < 60) return `${m} minutes`;
  if (m % 60 === 0) return m === 60 ? '1 hour' : `${m / 60} hours`;
  return `${m} minutes`;
}

// "2 hours", "90 minutes", "2 to 3 hours", or '' when unknown. The card never shows a normal length.
export function durationText(row) {
  const min = row.duration_min_minutes;
  const max = row.duration_max_minutes;
  if (!Number.isInteger(min) || min <= 0) return '';
  if (!Number.isInteger(max) || max <= min) return minutesText(min);
  if (min >= 60 && min % 60 === 0 && max % 60 === 0) return `${min / 60} to ${max / 60} hours`;
  return `${min} to ${max} minutes`;
}

function bookingText(row) {
  const words = text(row.booking_text);
  if (words !== '') return words;
  if (row.booking_required === 1) return 'Book ahead';
  if (row.booking_required === 0) return 'No booking needed';
  return '';
}

// "21 and over", "18 and over, ID required", or '' for all ages or unknown. Design: an age limit of 18 or
// 21 passes the filters and the card shows it.
export function ageText(row) {
  if (!Number.isInteger(row.min_age) || row.min_age <= 0) return '';
  return row.id_required === 1 ? `${row.min_age} and over, ID required` : `${row.min_age} and over`;
}

const SETTINGS = Object.freeze({ indoors: 'indoors', outdoors: 'outdoors', both: 'indoors and outdoors' });

// The entry for a database activity.
// row: the activity columns in ENTRY_COLUMNS.
// time: { session: { startsAt, endsAt, startOn } | null, slotStartsAt, slotEndsAt } for the chosen time,
//       or null for a pick stored with no time (then When is the activity's own time text).
// card: the catalogue's designed card for the same id, when one exists.
export function entryFromActivity(row, time, card) {
  const timeZone = timeZoneOf(row.city);
  const dayFirst = dayFirstIn(row.city);
  const entry = {
    id: row.public_id,
    title: text(row.title),
    whenDetail: time ? whenText(time, timeZone, dayFirst) : text(row.time_text),
    cost: costText(row),
    description: text(row.description),
    duration: durationText(row),
    booking: bookingText(row),
    age: ageText(row),
    kit: text(row.kit_or_skill),
    setting: SETTINGS[row.setting] ?? '',
    sourceUrl: webLink(row.link),
    place: { name: text(row.place_name), neighbourhood: text(row.address) },
  };
  // A dated pick has no second visit, so the check-in asks about more like it (see checkInAsks in mcp.js).
  if (time && time.session) entry.date = time.session.startOn ?? partsAt(Date.parse(time.session.startsAt), timeZone).date;
  if (card) entry.card = card;
  return entry;
}
