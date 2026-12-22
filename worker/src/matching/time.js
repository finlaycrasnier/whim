// Time helpers for matching. Every moment is a number of milliseconds since the epoch (UTC).
// A local date is text in the form 2026-12-12. A weekday is mon to sun, as the schema stores it.

const MINUTE_MS = 60_000;
export const HOUR_MS = 60 * MINUTE_MS;
export const DAY_MS = 24 * HOUR_MS;

const WEEKDAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];

// One formatter per time zone. Creating a formatter is slow, so each is made once.
const formatters = new Map();
function formatterFor(timeZone) {
  let f = formatters.get(timeZone);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    });
    formatters.set(timeZone, f);
  }
  return f;
}

// True when the runtime knows the time zone name.
export function isTimeZone(name) {
  if (typeof name !== 'string' || name === '') return false;
  try {
    formatterFor(name);
    return true;
  } catch {
    return false;
  }
}

// The local wall clock at a moment: { year, month, day, hour, minute }.
export function localParts(ms, timeZone) {
  const out = {};
  for (const p of formatterFor(timeZone).formatToParts(new Date(ms))) {
    if (p.type !== 'literal') out[p.type] = Number(p.value);
  }
  return out;
}

const pad = (n) => String(n).padStart(2, '0');

// Intl is slow next to the rest of a pick, and one pick asks the same questions many times (the same free
// times and dates for every activity). These caches keep the answers. Each empties itself when full,
// so memory stays bounded.
const CACHE_LIMIT = 20_000;
function cached(map, key, work) {
  let value = map.get(key);
  if (value === undefined) {
    if (map.size >= CACHE_LIMIT) map.clear();
    value = work();
    map.set(key, value);
  }
  return value;
}
const localDates = new Map();
const zonedMoments = new Map();

// The local date at a moment, as 2026-12-12.
export function localDate(ms, timeZone) {
  return cached(localDates, `${timeZone}|${ms}`, () => {
    const p = localParts(ms, timeZone);
    return `${p.year}-${pad(p.month)}-${pad(p.day)}`;
  });
}

// The offset of the zone from UTC at a moment, in minutes (San Francisco in winter: -480).
function offsetMinutes(ms, timeZone) {
  const p = localParts(ms, timeZone);
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute);
  return Math.round((asUtc - (ms - (ms % MINUTE_MS))) / MINUTE_MS);
}

// A moment as ISO 8601 local time with the zone's offset, to the minute: 2026-12-10T17:00:00-08:00.
export function localIso(ms, timeZone) {
  const p = localParts(ms, timeZone);
  const off = offsetMinutes(ms, timeZone);
  const sign = off < 0 ? '-' : '+';
  const abs = Math.abs(off);
  return `${p.year}-${pad(p.month)}-${pad(p.day)}T${pad(p.hour)}:${pad(p.minute)}:00${sign}${pad(Math.floor(abs / 60))}:${pad(abs % 60)}`;
}

// The moment of a local date and a number of minutes after its midnight, in a zone.
// In the hour that a clock change skips, the result moves forward by the gap.
export function zonedMoment(date, minutes, timeZone) {
  return cached(zonedMoments, `${timeZone}|${date}|${minutes}`, () => {
    const [y, m, d] = date.split('-').map(Number);
    const guess = Date.UTC(y, m - 1, d) + minutes * MINUTE_MS;
    const first = guess - offsetMinutes(guess, timeZone) * MINUTE_MS;
    return guess - offsetMinutes(first, timeZone) * MINUTE_MS;
  });
}

// The local date a number of days after another. Cached: every activity of a pick steps through the same dates.
const shiftedDates = new Map();
export function addDays(date, days) {
  return cached(shiftedDates, `${date}|${days}`, () => {
    const [y, m, d] = date.split('-').map(Number);
    return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
  });
}

export function weekdayOf(date) {
  const [y, m, d] = date.split('-').map(Number);
  return WEEKDAYS[new Date(Date.UTC(y, m - 1, d)).getUTCDay()];
}

// "19:30" to 1170. The schema stores every clock time with two digits for the hour.
export function clockMinutes(clock) {
  return Number(clock.slice(0, 2)) * 60 + Number(clock.slice(3, 5));
}

// A moment in the schema's format: UTC, whole seconds, ending in Z.
export function utcText(ms) {
  return new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z');
}

// The schema's UTC text back to milliseconds.
export function utcMs(text) {
  return Date.parse(text);
}

// Rounds a moment down to a whole second, so that a moment and its UTC text compare the same way.
export const wholeSecond = (ms) => ms - (((ms % 1000) + 1000) % 1000);
