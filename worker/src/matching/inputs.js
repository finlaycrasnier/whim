// Reads and checks the typed inputs of a request ("What Muse sends with a request" in the design).
// Every input is optional. A bad value gets a clear message, which the connector returns as a tool error.
// Two steps, because the defaults depend on the request's city and the connector needs the checked inputs to find
// that city (mcp.js): parseRequestInputs checks what Muse sent, then requestInputsFor fills in the city's defaults.
import { cityByKey, coversPoint } from '../cities.js';
import {
  COMPANY_VALUES,
  DEFAULT_SLOT_END_MINUTES,
  DEFAULT_TRANSPORT,
  FIRST_PICK_DAYS_AHEAD,
  MAX_BAD_WEATHER_TIMES,
  MAX_FREE_TIME_DAYS,
  MAX_FREE_TIME_END_DAYS,
  MAX_FREE_TIMES,
  TRANSPORT_VALUES,
} from './provisional.js';
import { addDays, DAY_MS, isTimeZone, localDate, wholeSecond, zonedMoment } from './time.js';

const TIME_ZONE_MAX_CHARS = 64;
const MAX_BUDGET = 100_000;
const EXAMPLE_TIME = '2026-12-12T19:00:00+01:00';

const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const absent = (v) => v === undefined || v === null;
const isNumber = (v) => typeof v === 'number' && Number.isFinite(v);

export const INPUT_ERRORS = Object.freeze({
  when: `Invalid when: send a list of 1 to ${MAX_FREE_TIMES} free times, each {"start", "end"} in ISO 8601 with an offset, for example {"start": "${EXAMPLE_TIME}", "end": "2026-12-12T23:00:00+01:00"}, or leave it out.`,
  badWeather: `Invalid bad_weather: send a list of 0 to ${MAX_BAD_WEATHER_TIMES} times, each {"start", "end"} in ISO 8601 with an offset, for example {"start": "${EXAMPLE_TIME}", "end": "2026-12-12T23:00:00+01:00"}, or leave it out.`,
  timeZone: "Invalid time_zone: send the user's IANA time zone name, for example Europe/Madrid.",
  where: 'Invalid where: send {"latitude": 40.4168, "longitude": -3.7038}, or leave it out.',
  budget: `Invalid budget: send a number in the user's local currency from 0 to ${MAX_BUDGET}, or leave it out.`,
  company: `Invalid company: use ${COMPANY_VALUES.map((v) => `'${v}'`).join(' or ')}, or leave it out.`,
  transport: `Invalid transport: use ${TRANSPORT_VALUES.slice(0, -1).map((v) => `'${v}'`).join(', ')} or '${TRANSPORT_VALUES.at(-1)}', or leave it out.`,
});

const MOMENT_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d{1,9})?)?(Z|([+-])(\d{2}):(\d{2}))$/;

// ISO 8601 with an offset to milliseconds, or null. A time with no offset is refused: it names no moment.
export function parseMoment(text) {
  if (typeof text !== 'string' || text.length > 40) return null;
  const m = MOMENT_RE.exec(text);
  if (!m) return null;
  const [, y, mo, d, h, mi, s = '0', zone, sign, oh, om] = m;
  const [Y, M, D, H, MI, S] = [y, mo, d, h, mi, s].map(Number);
  if (M < 1 || M > 12 || H > 23 || MI > 59 || S > 59) return null;
  const date = new Date(Date.UTC(Y, M - 1, D));
  if (date.getUTCMonth() !== M - 1 || date.getUTCDate() !== D) return null;
  let offset = 0;
  if (zone !== 'Z') {
    if (Number(oh) > 14 || Number(om) > 59) return null;
    offset = (sign === '-' ? -1 : 1) * (Number(oh) * 60 + Number(om));
  }
  return Date.UTC(Y, M - 1, D, H, MI, S) - offset * 60_000;
}

// The first 02:00 in the zone that is later than now.
function nextSlotEnd(nowMs, timeZone) {
  const today = localDate(nowMs, timeZone);
  const end = zonedMoment(today, DEFAULT_SLOT_END_MINUTES, timeZone);
  return end > nowMs ? end : zonedMoment(addDays(today, 1), DEFAULT_SLOT_END_MINUTES, timeZone);
}

// Reads a list of { start, end } times: the when and bad_weather inputs, under the same date rules.
// input: the input's name. noun: what an error calls one item. listError: the error for a list of the wrong shape.
// Returns { times: [{ startMs, endMs }] } in the order sent, without those that have ended, or { error }.
function readTimes(value, nowMs, { input, noun, min, max, listError }) {
  if (!Array.isArray(value) || value.length < min || value.length > max) return { error: listError };
  const times = [];
  for (const [i, item] of value.entries()) {
    const n = i + 1;
    if (!isPlainObject(item)) return { error: listError };
    const start = parseMoment(item.start);
    const end = parseMoment(item.end);
    if (start === null || end === null)
      return { error: `Invalid ${input}: ${noun} ${n} needs a start and an end in ISO 8601 with an offset, for example ${EXAMPLE_TIME}.` };
    if (end <= start) return { error: `Invalid ${input}: ${noun} ${n} ends before it starts.` };
    // An agent often sends the whole week, so one that has ended is left out.
    if (end <= nowMs) continue;
    if (end - start > MAX_FREE_TIME_DAYS * DAY_MS) return { error: `Invalid ${input}: ${noun} ${n} lasts more than ${MAX_FREE_TIME_DAYS} days.` };
    if (end - nowMs > MAX_FREE_TIME_END_DAYS * DAY_MS)
      return { error: `Invalid ${input}: ${noun} ${n} ends more than ${MAX_FREE_TIME_END_DAYS} days from now.` };
    // One that has started counts from now.
    times.push({ startMs: wholeSecond(Math.max(start, nowMs)), endMs: wholeSecond(end) });
  }
  return { times };
}

function readWhen(value, nowMs) {
  const read = readTimes(value, nowMs, { input: 'when', noun: 'free time', min: 1, max: MAX_FREE_TIMES, listError: INPUT_ERRORS.when });
  if (read.error) return read;
  if (read.times.length === 0) return { error: 'Invalid when: every free time has already ended.' };
  read.times.sort((a, b) => a.startMs - b.startMs || a.endMs - b.endMs);
  return read;
}

// An empty list is a real answer: the agent looked and the forecast is dry. A list whose times have all ended is
// empty too. Times that overlap or touch become one, so the list is in order with gaps between.
function readBadWeather(value, nowMs) {
  const read = readTimes(value, nowMs, { input: 'bad_weather', noun: 'time', min: 0, max: MAX_BAD_WEATHER_TIMES, listError: INPUT_ERRORS.badWeather });
  if (read.error) return read;
  const merged = [];
  for (const t of read.times.sort((a, b) => a.startMs - b.startMs)) {
    const last = merged.at(-1);
    if (last && t.startMs <= last.endMs) last.endMs = Math.max(last.endMs, t.endMs);
    else merged.push({ ...t });
  }
  return { times: merged };
}

// Checks what Muse sent. Returns { ok: true, value } or { ok: false, error }.
// value: { timeZone, freeTimes ([{ startMs, endMs }]), badWeather (the same shape), where ({ latitude, longitude }),
//          budget (a number in the currency of the request's city), company, transport }. Each is null when not sent.
export function parseRequestInputs(args, now) {
  const nowMs = wholeSecond(now.getTime());
  const fail = (error) => ({ ok: false, error });

  let timeZone = null;
  if (!absent(args.time_zone)) {
    if (typeof args.time_zone !== 'string' || args.time_zone.length > TIME_ZONE_MAX_CHARS || !isTimeZone(args.time_zone))
      return fail(INPUT_ERRORS.timeZone);
    timeZone = args.time_zone;
  }

  let freeTimes = null;
  if (!absent(args.when)) {
    const read = readWhen(args.when, nowMs);
    if (read.error) return fail(read.error);
    freeTimes = read.times;
  }

  let badWeather = null;
  if (!absent(args.bad_weather)) {
    const read = readBadWeather(args.bad_weather, nowMs);
    if (read.error) return fail(read.error);
    badWeather = read.times;
  }

  let where = null;
  if (!absent(args.where)) {
    const w = args.where;
    if (
      !isPlainObject(w) ||
      !isNumber(w.latitude) ||
      !isNumber(w.longitude) ||
      w.latitude < -90 ||
      w.latitude > 90 ||
      w.longitude < -180 ||
      w.longitude > 180
    )
      return fail(INPUT_ERRORS.where);
    where = { latitude: w.latitude, longitude: w.longitude };
  }

  let budget = null;
  if (!absent(args.budget)) {
    if (!isNumber(args.budget) || args.budget < 0 || args.budget > MAX_BUDGET) return fail(INPUT_ERRORS.budget);
    budget = args.budget;
  }

  let company = null;
  if (!absent(args.company)) {
    if (!COMPANY_VALUES.includes(args.company)) return fail(INPUT_ERRORS.company);
    company = args.company;
  }

  let transport = null;
  if (!absent(args.transport)) {
    if (!TRANSPORT_VALUES.includes(args.transport)) return fail(INPUT_ERRORS.transport);
    transport = args.transport;
  }

  return { ok: true, value: { timeZone, freeTimes, badWeather, where, budget, company, transport } };
}

// The inputs matching reads, from the checked inputs and the request's city (an entry of CITIES in cities.js).
// The city fills what the agent left out: its time zone, the start point, and the currency of the budget.
// options.firstPick: the request is a first pick, so with no free times it looks FIRST_PICK_DAYS_AHEAD days
// ahead instead of until 02:00.
// options.transport: the person's stored transport fact, or null. A request that sends none uses it, else
// DEFAULT_TRANSPORT.
// options.home: the person's stored home point, or null. With no where, the trip starts there when the point lies
// inside the city's cover, and at the city centre otherwise.
// Returns { city (its key), timeZone, localDay, freeTimes: [{ startMs, endMs }], badWeather: [{ startMs, endMs }] in
//           order with no overlap (empty when none was sent), where: { latitude, longitude },
//           budgetCents (minor units of the city's currency, null without a budget), company (null when not
//           sent), transport }.
export function requestInputsFor(parsed, city, now, { firstPick = false, home = null, transport = null } = {}) {
  if (!city || cityByKey(city.key) !== city) throw new Error('requestInputsFor needs a city from cities.js');
  const nowMs = wholeSecond(now.getTime());
  const timeZone = parsed.timeZone ?? city.timeZone;
  let freeTimes = parsed.freeTimes;
  if (freeTimes === null) {
    freeTimes = firstPick
      ? [{ startMs: nowMs, endMs: nowMs + FIRST_PICK_DAYS_AHEAD * DAY_MS }]
      : [{ startMs: nowMs, endMs: nextSlotEnd(nowMs, timeZone) }];
  }
  return {
    city: city.key,
    timeZone,
    localDay: localDate(nowMs, timeZone),
    freeTimes,
    badWeather: parsed.badWeather ?? [],
    where: parsed.where ?? (home !== null && coversPoint(city, home) ? home : city.centre),
    budgetCents: parsed.budget === null ? null : Math.round(parsed.budget * city.minorPerUnit),
    company: parsed.company,
    transport: parsed.transport ?? (TRANSPORT_VALUES.includes(transport) ? transport : DEFAULT_TRANSPORT),
  };
}

// Both steps at once, for a request whose city is known: city is a key of CITIES. Returns { ok: true, value } with
// requestInputsFor's value, or { ok: false, error }.
export function readRequestInputs(args, now, { firstPick = false, city } = {}) {
  const c = cityByKey(city);
  if (c === null) throw new Error(`readRequestInputs needs a city key, got ${JSON.stringify(city)}`);
  const parsed = parseRequestInputs(args, now);
  return parsed.ok ? { ok: true, value: requestInputsFor(parsed.value, c, now, { firstPick }) } : parsed;
}
