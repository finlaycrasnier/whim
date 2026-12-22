// The words on a session card: title, one line, where, when, cost and time. Each comes from the activity row that
// scripts/build-load-sql.mjs writes (convertRecord), so the card shows what the database holds. The renderer fits
// them (fonts.mjs): this module only chooses the words.
//
// Session keys. One card per key, and the Worker finds a pick's card by the same key (src/session-card.js):
//   a session with a start time   its starts_at, UTC text such as 2026-12-12T03:30:00Z
//   a session with a day only     its start_on, such as 2026-12-12
//   opening hours                 the weekday: mon, tue, wed, thu, fri, sat or sun
//   no sessions and no hours      any
import { text } from '../../src/activity-entry.js';
import { CURRENCY_SIGNS, cityByKey } from '../../src/cities.js';
import { WEEKDAY_KEYS } from '../../src/session-card.js';
import { cleanText } from './fonts.mjs';

// The time zone and date order of an activity's city (src/cities.js). The load script refuses any other city.
function cityOf(activity) {
  const city = cityByKey(activity.city);
  if (city === null) throw new Error(`${activity.public_id}: unknown city ${JSON.stringify(activity.city)}`);
  return city;
}
const WEEKDAY_NAMES = Object.freeze({ mon: 'Mon', tue: 'Tue', wed: 'Wed', thu: 'Thu', fri: 'Fri', sat: 'Sat', sun: 'Sun' });
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

// A session status that matching can still pick (SESSION_OK in src/matching/query.js), and the same for activities.
const PICKABLE = new Set([null, 'live', 'rescheduled']);
export const isPickable = (status) => PICKABLE.has(status ?? null);

// The key as it appears in a file name: lower case letters and digits only.
export function fileKey(sessionKey) {
  return sessionKey.toLowerCase().replace(/[^a-z0-9]/g, '').replace(/00z$/, 'z');
}

// ---- When ----

const partsFormat = new Map();
function localParts(ms, timeZone) {
  let f = partsFormat.get(timeZone);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', { timeZone, hourCycle: 'h23', weekday: 'short', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric' });
    partsFormat.set(timeZone, f);
  }
  const p = {};
  for (const part of f.formatToParts(new Date(ms))) if (part.type !== 'literal') p[part.type] = part.value;
  return { weekday: p.weekday, month: Number(p.month), day: Number(p.day), minutes: Number(p.hour) * 60 + Number(p.minute) };
}

function dateText(weekday, month, day, dayFirst) {
  return dayFirst ? `${weekday} ${day} ${MONTHS[month - 1]}` : `${weekday} ${MONTHS[month - 1]} ${day}`;
}

// 9am, 9:30am, 12pm, 12am.
function clock(minutes, withMeridiem = true) {
  const m = ((minutes % 1440) + 1440) % 1440;
  const h = Math.floor(m / 60);
  const min = m % 60;
  const hour12 = h % 12 === 0 ? 12 : h % 12;
  const meridiem = h < 12 ? 'am' : 'pm';
  return `${hour12}${min ? `:${String(min).padStart(2, '0')}` : ''}${withMeridiem ? meridiem : ''}`;
}

// 7–9pm, 11am–2pm, 10:30am–12:30pm.
function clockRange(from, to) {
  const same = Math.floor((((from % 1440) + 1440) % 1440) / 720) === Math.floor((((to % 1440) + 1440) % 1440) / 720);
  return same ? `${clock(from, false)}–${clock(to)}` : `${clock(from)}–${clock(to)}`;
}

const clockMinutes = (hhmm) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));

// The When for a session. A set start shows the start alone, because the Time field shows how long it lasts. A
// drop-in session (no fixed start, with an end) shows its window.
export function sessionWhen(session, activity) {
  const { timeZone, dayFirst } = cityOf(activity);
  if (session.starts_at === null) {
    const [y, m, d] = session.start_on.split('-').map(Number);
    const weekday = new Date(Date.UTC(y, m - 1, d)).toUTCString().slice(0, 3);
    return dateText(weekday, m, d, dayFirst);
  }
  const start = localParts(Date.parse(session.starts_at), timeZone);
  const date = dateText(start.weekday, start.month, start.day, dayFirst);
  if (activity.fixed_start === 0 && session.ends_at !== null) {
    const end = localParts(Date.parse(session.ends_at), timeZone);
    return `${date} · ${clockRange(start.minutes, end.minutes)}`;
  }
  return `${date} · ${clock(start.minutes)}`;
}

// The When for one weekday of opening hours, such as "Sat · open till 6pm". A short single span (a weekly jazz
// night) shows its times. A day with no times listed says "any time".
export function hoursWhen(weekday, spans) {
  const name = WEEKDAY_NAMES[weekday];
  const timed = spans.filter((s) => s.opens !== null);
  if (timed.length === 0) return `${name} · any time`;
  const ends = timed.map((s) => {
    const opens = clockMinutes(s.opens);
    let closes = clockMinutes(s.closes);
    if (closes <= opens) closes += 1440;
    return { opens, closes };
  });
  if (ends.some((s) => s.closes - s.opens >= 1440)) return `${name} · open 24 hours`;
  if (ends.length === 1 && ends[0].closes - ends[0].opens <= 4 * 60) return `${name} · ${clockRange(ends[0].opens, ends[0].closes)}`;
  const last = Math.max(...ends.map((s) => s.closes));
  return `${name} · open till ${clock(last)}`;
}

// ---- Cost and time ----

function money(amount, currency) {
  const sign = CURRENCY_SIGNS[currency] ?? '';
  const units = amount / 100;
  const value = Number.isInteger(units) || units >= 10 ? String(Math.round(units)) : units.toFixed(2);
  return sign ? `${sign}${value}` : `${value} ${currency}`;
}

// The card's short cost. The detail line keeps the full text (costText). An amount reads as the amount, with
// "From" when the price text gives a range or a starting price. No amount: '', which the card leaves out.
export function cardCost(row) {
  if (!Number.isInteger(row.price_amount)) return '';
  if (row.price_amount === 0) return 'Free';
  const words = text(row.price_text).toLowerCase();
  const from = /\bfrom\b|\+|\bto\b|–|\bup\b|\d\s*-\s*\$?\d/.test(words);
  return `${from ? 'From ' : ''}${money(row.price_amount, row.currency)}`;
}

// "90 min", "1 hour", "2.5 hours", "1–2 hours", "45 min–2.5 hours", or '' when unknown, which the card leaves
// out. It never shows a normal length (design, "Missing information"). From two hours up the card counts in hours,
// rounded to the half hour, because "196 min" makes the reader do sums.
export function cardTime(row) {
  const min = row.duration_min_minutes;
  const max = Number.isInteger(row.duration_max_minutes) && row.duration_max_minutes > min ? row.duration_max_minutes : null;
  if (!Number.isInteger(min) || min <= 0) return '';
  const halfHours = (m) => String(Math.round(m / 30) / 2);
  const hours = (h) => `${h} ${h === '1' ? 'hour' : 'hours'}`;
  const one = (m) => (m >= 120 || m % 60 === 0 ? hours(m % 60 === 0 ? String(m / 60) : halfHours(m)) : `${m} min`);
  if (max === null) return one(min);
  if (max < 120 && !(min % 60 === 0 && max % 60 === 0)) return `${min}–${max} min`;
  const top = max % 60 === 0 ? String(max / 60) : halfHours(max);
  if (min < 60) return `${min} min–${hours(top)}`;
  const low = min % 60 === 0 ? String(min / 60) : halfHours(min);
  return low === top ? hours(top) : `${low}–${top} hours`;
}

// ---- Title, one line, where ----

// A trailing " | Site name" on a title is the ticket seller's branding, not the activity's name.
export function cardTitle(row) {
  const title = cleanText(row.title);
  const head = title.replace(/\s+\|\s+[^|]*$/, '');
  return head.length >= 8 ? head : title;
}

const ABBREVIATIONS = new Set(['mr', 'mrs', 'ms', 'dr', 'st', 'jr', 'sr', 'vs', 'no', 'ave', 'blvd', 'mt', 'ft', 'inc', 'co', 'approx', 'e.g', 'i.e', 'a.m', 'p.m']);

// The first sentence of the description. An abbreviation such as "Mr." or an initial does not end a sentence.
export function firstSentence(value) {
  const s = cleanText(value);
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

// The place name, else the first part of the address, else '' (left off the card).
export function cardWhere(row) {
  return cleanText(row.place_name) || cleanText(text(row.address).split(',')[0]);
}

// ---- The cards of one activity ----

// The cards one converted record needs: { key, when } for each session still to come (one per start, whatever
// group it is for), each weekday with opening hours, or one card keyed any when it has neither.
export function cardSlots({ activity, sessions, hours }) {
  if (!isPickable(activity.status)) return [];
  const out = new Map();
  for (const s of sessions) {
    if (s.is_past || !isPickable(s.status)) continue;
    const key = s.starts_at ?? s.start_on;
    if (!out.has(key)) out.set(key, { key, when: sessionWhen(s, activity) });
  }
  for (const weekday of WEEKDAY_KEYS) {
    const spans = hours.filter((h) => h.weekday === weekday && h.for_group === '');
    const any = spans.length ? spans : hours.filter((h) => h.weekday === weekday);
    if (any.length) out.set(weekday, { key: weekday, when: hoursWhen(weekday, any) });
  }
  if (sessions.length === 0 && hours.length === 0) out.set('any', { key: 'any', when: activity.hours_kind === 'always_open' ? 'Any day' : cleanText(activity.time_text) || 'Any day' });
  return [...out.values()];
}

// The age limit as a badge: "21+", or "18+ · ID" when ID is required. Empty with no limit. The design says the card
// shows an age limit ("Eligibility" in planning/03-architecture.md).
export function cardAge(row) {
  if (!Number.isInteger(row.min_age) || row.min_age <= 0) return '';
  return row.id_required === 1 ? `${row.min_age}+ · ID` : `${row.min_age}+`;
}

// The words shared by every card of one activity.
export function activityFacts(activity) {
  return {
    title: cardTitle(activity),
    hook: firstSentence(activity.description),
    where: cardWhere(activity),
    cost: cardCost(activity),
    time: cardTime(activity),
    age: cardAge(activity),
  };
}
