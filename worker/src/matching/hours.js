// Opening hours against the free times of a request.
//
// A request can carry many free times and a city has hundreds of activities with opening hours, so the work that
// depends only on the free times (their local dates, weekdays and clock times as moments) is done once per request
// and time zone, not once per activity. The free Cloudflare plan gives a request 10 ms of computing time.
// test/matching/hours-options.test.js checks the options against the plain loop this replaced.
import { cityByKey } from '../cities.js';
import { addDays, clockMinutes, localDate, weekdayOf, zonedMoment } from './time.js';

const DAY_MINUTES = 24 * 60;

// The free times of one request, ready for hoursOptions. Returns a function of a time zone that gives a list of
// { free, start, end, days }: the free time, its part after now and before the horizon, and the local dates whose
// hours can overlap it. The dates start a day early, so that hours running past midnight from the day before count.
// Free times that share a date share its entry.
export function planFreeTimes(freeTimes, nowMs, horizonMs) {
  const plans = new Map();
  return (timeZone) => {
    let plan = plans.get(timeZone);
    if (plan) return plan;
    const byDate = new Map();
    const dayOf = (date) => {
      let day = byDate.get(date);
      if (!day) {
        day = { date, monthDay: date.slice(5), weekday: weekdayOf(date), next: null, timeZone, moments: new Map() };
        byDate.set(date, day);
      }
      return day;
    };
    plan = [];
    for (const free of freeTimes) {
      const start = Math.max(free.startMs, nowMs);
      if (horizonMs !== null && start >= horizonMs) continue;
      const end = horizonMs === null ? free.endMs : Math.min(free.endMs, horizonMs);
      const last = localDate(end, timeZone);
      const days = [];
      for (let day = dayOf(addDays(localDate(free.startMs, timeZone), -1)); day.date <= last; day = dayOf(day.next)) {
        days.push(day);
        day.next ??= addDays(day.date, 1);
      }
      plan.push({ free, start, end, days });
    }
    plans.set(timeZone, plan);
    return plan;
  };
}

// The moment of a clock time on a day. Minutes past 1440 fall on the next day.
function momentOn(day, minutes, timeZone) {
  if (timeZone !== day.timeZone) return zonedMoment(day.date, minutes, timeZone);
  let ms = day.moments.get(minutes);
  if (ms === undefined) {
    ms = zonedMoment(day.date, minutes, timeZone);
    day.moments.set(minutes, ms);
  }
  return ms;
}

// The hours that overlap a free time, on days the activity is not closed and not past its end date.
// A closing time at or before the opening time means the next day. A day with no times means open that day,
// hours not listed: a missing fact passes.
// On the city's closedWhenUnstated days (public holidays, cities.js) the hours count as closed, unless the activity is
// open land (hours_kind always_open).
//   rows    [[weekday, opens, closes, time_zone, for_group]], at least one (query.js hours_json)
//   closed  the local dates it is closed
//   planFor what planFreeTimes returned
export function hoursOptions(activity, rows, closed, planFor) {
  const byWeekday = {};
  for (const [weekday, opens, closes, timeZone, forGroup] of rows) {
    // No times: from midnight to midnight.
    const from = opens === null ? 0 : clockMinutes(opens);
    let to = opens === null ? DAY_MINUTES : clockMinutes(closes);
    if (to <= from) to += DAY_MINUTES;
    (byWeekday[weekday] ??= []).push({ from, to, timeZone, forGroup });
  }
  const holidays = activity.hours_kind === 'always_open' ? [] : cityByKey(activity.city)?.closedWhenUnstated ?? [];
  const out = [];
  for (const { free, start, end, days } of planFor(rows[0][3])) {
    for (const day of days) {
      if (activity.ends_on !== null && day.date > activity.ends_on) break;
      const spans = byWeekday[day.weekday];
      if (spans === undefined || closed.includes(day.date) || holidays.includes(day.monthDay)) continue;
      for (const span of spans) {
        const from = Math.max(momentOn(day, span.from, span.timeZone), start);
        const to = Math.min(momentOn(day, span.to, span.timeZone), end);
        if (from < to) out.push({ kind: 'window', free, from, to, venueTimed: false, forGroup: span.forGroup, sessionId: null });
      }
    }
  }
  return out;
}
