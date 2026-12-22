// The opening-hours step of a pick as it was before 21 December 2026, kept to prove that the faster one in
// src/matching/index.js gives the same options (test/matching/hours-options.test.js). It loops free time x date x
// row. The body is copied unchanged.
import { cityByKey } from '../../src/cities.js';
import { addDays, clockMinutes, localDate, weekdayOf, zonedMoment } from '../../src/matching/time.js';

// What the step read before: the opening hours and closed dates of every city.
export const OLD_HOURS_SQL = 'SELECT activity_id, weekday, opens, closes, time_zone, for_group FROM opening_hours';
export const OLD_CLOSED_SQL = 'SELECT activity_id, closed_on FROM closed_dates WHERE closed_on >= ?1';

export function oldHoursOptions(activity, rows, closed, freeTimes, nowMs, horizonMs) {
  const out = [];
  const holidays = activity.hours_kind === 'always_open' ? [] : cityByKey(activity.city)?.closedWhenUnstated ?? [];
  for (const free of freeTimes) {
    if (horizonMs !== null && Math.max(free.startMs, nowMs) >= horizonMs) continue;
    const freeEnd = horizonMs === null ? free.endMs : Math.min(free.endMs, horizonMs);
    const timeZone = rows[0].time_zone;
    // Start a day early, so that hours running past midnight from the day before count.
    const last = localDate(freeEnd, timeZone);
    for (let date = addDays(localDate(free.startMs, timeZone), -1); date <= last; date = addDays(date, 1)) {
      if (activity.ends_on !== null && date > activity.ends_on) break;
      if (closed.has(date) || holidays.includes(date.slice(5))) continue;
      const weekday = weekdayOf(date);
      for (const row of rows) {
        if (row.weekday !== weekday) continue;
        let spanStart;
        let spanEnd;
        if (row.opens === null) {
          spanStart = zonedMoment(date, 0, row.time_zone);
          spanEnd = zonedMoment(addDays(date, 1), 0, row.time_zone);
        } else {
          const opens = clockMinutes(row.opens);
          const closes = clockMinutes(row.closes);
          spanStart = zonedMoment(date, opens, row.time_zone);
          spanEnd = closes <= opens ? zonedMoment(addDays(date, 1), closes, row.time_zone) : zonedMoment(date, closes, row.time_zone);
        }
        const from = Math.max(spanStart, free.startMs, nowMs);
        const to = Math.min(spanEnd, freeEnd);
        if (from < to) out.push({ kind: 'window', free, from, to, venueTimed: false, forGroup: row.for_group, sessionId: null });
      }
    }
  }
  return out;
}
