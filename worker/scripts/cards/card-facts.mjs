// The when, cost, time and age on a card, worked out from activity and session rows. card-text.mjs uses these for the
// cards the Mac draws, and collector/src/cards.js for the cards the collector draws, so both read the same. This module
// and what it imports use no Node module, because the collector runs it in a Worker.
import { text } from '../../src/activity-entry.js';
import { CURRENCY_SIGNS, cityByKey } from '../../src/cities.js';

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
// night) shows its times. A day with no times listed, or open from 00:00 to 23:59, says "any time". A closing time of
// 23:59 or 00:00 reads "midnight".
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
  if (ends.some((s) => s.closes - s.opens >= 1439)) return `${name} · any time`;
  const atMidnight = (closes) => closes === 1439 || closes === 1440;
  if (ends.length === 1 && ends[0].closes - ends[0].opens <= 4 * 60) {
    const [{ opens, closes }] = ends;
    return `${name} · ${atMidnight(closes) ? `${clock(opens)}–midnight` : clockRange(opens, closes)}`;
  }
  const last = Math.max(...ends.map((s) => s.closes));
  return `${name} · open till ${atMidnight(last) ? 'midnight' : clock(last)}`;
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

// The age limit as a badge: "21+", or "18+ · ID" when ID is required. Empty with no limit. The design says the card
// shows an age limit ("Eligibility" in planning/03-architecture.md).
export function cardAge(row) {
  if (!Number.isInteger(row.min_age) || row.min_age <= 0) return '';
  return row.id_required === 1 ? `${row.min_age}+ · ID` : `${row.min_age}+`;
}

// ---- One card for a whole activity ----

// A length over this is a stay open all day or for weeks, so the card leaves the time out.
export const LENGTH_MAX_MINUTES = 12 * 60;
const DAY_MINUTES = 24 * 60;

// The facts of a collected activity, which has one card and not one a session: { when, cost, time, age }, each '' when
// the rows do not say it. sessions: rows with starts_at, start_on, ends_at, status and is_past. Those that are past or
// cannot be picked are left out here. Sessions at one start count as one date.
// The time is the activity's own duration, else the length of its sessions when every one has an end and all last as
// long. An activity with no fixed start shows its window in the when, so it takes no time from its sessions.
// collector/src/redraw.js holds the same rules in SQL and decides from them when a card is drawn again. Change both.
export function collectedFacts(activity, sessions) {
  const open = sessions.filter((s) => !s.is_past && isPickable(s.status));
  const starts = new Set(open.map((s) => s.starts_at ?? s.start_on));
  const lengths = new Set(open.map((s) => (s.starts_at && s.ends_at ? Math.round((Date.parse(s.ends_at) - Date.parse(s.starts_at)) / 60000) : null)));
  const length = lengths.size === 1 ? [...lengths][0] : null;
  let when = '';
  if (starts.size > 1) when = 'Several dates';
  else if (starts.size === 1) {
    // Groups at one start may end at different times, and a stay of a day or more has no window to show.
    const oneEnd = new Set(open.map((s) => s.ends_at ?? null)).size === 1 && length !== null && length < DAY_MINUTES;
    when = sessionWhen({ starts_at: open[0].starts_at ?? null, start_on: open[0].start_on ?? null, ends_at: oneEnd ? open[0].ends_at : null }, activity);
  }
  let time = cardTime(activity);
  if (!time && activity.fixed_start !== 0 && length !== null && length <= LENGTH_MAX_MINUTES) {
    time = cardTime({ duration_min_minutes: length, duration_max_minutes: null });
  }
  return { when, cost: cardCost(activity), time, age: cardAge(activity) };
}
