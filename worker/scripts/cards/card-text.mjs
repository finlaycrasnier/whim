// The words on a session card: title, one line, where, when, cost and time. Each comes from the activity row that
// scripts/build-load-sql.mjs writes (convertRecord), so the card shows what the database holds. The renderer fits
// them (fonts.mjs): this module only chooses the words.
//
// Session keys. One card per key, and the Worker finds a pick's card by the same key (src/session-card.js):
//   a session with a start time   its starts_at, UTC text such as 2026-12-12T03:30:00Z
//   a session with a day only     its start_on, such as 2026-12-12
//   opening hours                 the weekday: mon, tue, wed, thu, fri, sat or sun
//   no sessions and no hours      any
import { sentenceOf, text } from '../../src/activity-entry.js';
import { WEEKDAY_KEYS } from '../../src/session-card.js';
import { cardAge, cardCost, cardTime, hoursWhen, isPickable, sessionWhen } from './card-facts.mjs';
import { cleanText } from './fonts.mjs';
import { tidyTitle } from './title.mjs';

export { cardAge, cardCost, cardTime, hoursWhen, isPickable, sessionWhen };

// The key as it appears in a file name: lower case letters and digits only.
export function fileKey(sessionKey) {
  return sessionKey.toLowerCase().replace(/[^a-z0-9]/g, '').replace(/00z$/, 'z');
}

// ---- Title, one line, where ----

// A trailing " | Site name" on a title is the ticket seller's branding, not the activity's name.
export function cardTitle(row) {
  const title = cleanText(row.title);
  const head = title.replace(/\s+\|\s+[^|]*$/, '');
  return tidyTitle(head.length >= 8 ? head : title);
}

// The first sentence of the description.
export const firstSentence = (value) => sentenceOf(cleanText(value));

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
