// Matching: remove what the person cannot do, then rank what is left (see "Matching" in
// planning/03-architecture.md). The connector calls pickActivity and nothing else in this folder, except
// readRequestInputs to check the request first.
//
// Order of the filters. The query runs the ones that read only the record (see query.js). The Worker then
// tests each remaining activity's sessions and opening hours against the free times, in this order:
//   availability  a session in a free time, or opening hours that overlap one, on a day it is not closed (a
//                 closed date, or a public holiday in the city's closedWhenUnstated list, cities.js)
//   eligibility   the person is too young, or a session or opening hours are for one group the person is not in
//                 (see facts.js: a missing fact passes)
//   ability       the person states access needs and the venue is marked not step-free (facts.js)
//   lead_time     it needs booking further ahead than the time left before it
//   conditions    outdoors and daylight only, with no session time: the visit must fall in daylight, also inside
//                 stated opening hours
//   fits_slot     travel there, the shortest duration and travel back fit in the free time
//   weather       outdoors only: the bad weather the agent listed overlaps a session with a set start, or leaves no
//                 clear part of a window long enough for the visit (weather.js)
//   send_by       a daily check only: the send-by time is already past (see sendByOptions)
// An activity is counted under the first filter that leaves it with no time that works.
//
// Ranking: the highest score first, then a fixed order that changes with the person and the day. A "chill" or
// "go big" draw decides whether the price factor (the cost half of the design's effort scaling) applies.
// - With an active embedding version that has measured taste values (TASTE_VALUES in provisional.js), the score is
//   the design's taste slice ("Score: current"):
//     squash( taste weight × (taste match − taste offset) + appeal + reach term + like term ) × price factor
//   The taste match is the person vector (learning/taste.js, built first when it is out of date) times the
//   activity vector. A person with no vector has a taste term of 0. An activity with no vector of the active version
//   is held back (filter no_vector). A daily check needs a score above TASTE_BAR (0.5).
// - With no active version, the score is the rank mark (the sentiment mark after the reach and like steps) times the
//   price factor, and a daily check needs DAILY_BAR_MARK (PROVISIONAL). This is the ranking from before the vectors,
//   unchanged, so the code can deploy before the vectors are loaded.
//
// After the ranking, the must-know check (facts.js) takes the best pick that relies on at most one fact about the
// person that Whim does not hold, and names that fact as the question. Then the model check (check.js) reads that pick
// against what the person said they dislike, and can only lower its score (see decide below).
//
// Rest rules for a daily check (design, "Rest rules for unasked picks"), on top of the 30-day rule in the query:
//   yes_wait       the person said yes to it and has not stated an outcome, until YES_WAIT_DAYS after its slot
//   declined_rest  the person declined it DECLINES_FOR_REST times, until DECLINE_REST_DAYS after the latest decline
// A request the person makes, and a first pick, skip both.
import {
  ANY_TIME_DAYS_AHEAD,
  APPEAL_PER_MARK,
  BIG_FACTOR_BELOW,
  CHECK_TOTAL_MS,
  DAILY_BAR_MARK,
  DECLINE_REST_DAYS,
  DECLINES_FOR_REST,
  FAR_MARK_STEP,
  GO_BIG_FULL_DAYS,
  INTERVIEW_REST_DAYS,
  LIKE_MARK_STEP,
  MAX_CHECKS,
  NEUTRAL_MARK,
  NORMAL_MINUTES,
  NORMAL_MINUTES_NO_KIND,
  RECENT_PICK_DAYS,
  REST_LOOKBACK_DAYS,
  SAME_KIND_MARK_STEP,
  SAME_PLACE_REST_DAYS,
  SCORE_VALUES_VERSION,
  SEND_NOTICE_MINUTES,
  TASTE_BAR,
  TASTE_SCORE_VALUES_VERSION,
  TASTE_VALUES,
  UNASKED_REPEAT_DAYS,
  YES_WAIT_DAYS,
} from './provisional.js';
import { addNeurons, dislikeLines, makeChecker } from './check.js';
import { cityByKey, cityTimeZone } from '../cities.js';
import { spendFor } from '../learning/spend.js';
import { ensurePersonVector } from '../learning/taste.js';
import { dot, readActivityVectors } from '../learning/vectors.js';
import { webLink } from '../activity-entry.js';
import { INTERVIEW_PICTURES } from '../interview-tiles.js';
import { ableOptions, choosePick, eligibleOptions, hasAccessNeeds, readPersonFacts, ruledOutBy } from './facts.js';
import { hoursOptions, planFreeTimes } from './hours.js';
import { readCandidates } from './query.js';
import { sunTimes } from './sun.js';
import { addDays, DAY_MS, HOUR_MS, localDate, utcMs, utcText, wholeSecond, zonedMoment } from './time.js';
import { travelMinutes } from './travel.js';
import { limitFor } from './limits.js';
import { clearOfBadWeather } from './weather.js';

export { parseRequestInputs, readRequestInputs, requestInputsFor, INPUT_ERRORS } from './inputs.js';

const MINUTE_MS = 60_000;

// The public ids of the sixteen tile activities, as the JSON the tile_venue filter reads on a first pick.
const TILE_IDS_JSON = JSON.stringify(INTERVIEW_PICTURES.flatMap((p) => p.tiles.map((t) => t.id)));

// The filters in the order the counts show them.
export const FILTERS = Object.freeze([
  'needed_facts',
  'availability',
  'cost',
  'reach',
  'company',
  'stated_no',
  'would_not_do',
  'interview_rest',
  'tile_venue',
  'recent_pick',
  'yes_wait',
  'declined_rest',
  'same_place',
  'eligibility',
  'ability',
  'lead_time',
  'conditions',
  'fits_slot',
  'weather',
  'send_by',
]);

// Counted only when an active embedding version runs the taste score: the activity has no vector of that version.
export const NO_VECTOR_FILTER = 'no_vector';

export const NOTHING_PASSED = 'no activity passed the filters';
export const BELOW_DAILY_BAR = 'the best activity is below the daily bar';
// The model check ruled out every activity it read for a request the person made.
export const ALL_CHECKED_CONFLICT = 'every checked activity conflicts with what the person said';
// A daily check: no activity the model check read answered fits and cleared the daily bar.
export const NONE_CHECKED_FITS = 'no checked activity fits and clears the daily bar';

// The normal length of a visit, used when the activity has no shortest duration (PROVISIONAL values).
export function visitMinutes(activity) {
  if (Number.isInteger(activity.duration_min_minutes) && activity.duration_min_minutes > 0) return activity.duration_min_minutes;
  return Object.prototype.hasOwnProperty.call(NORMAL_MINUTES, activity.kind) ? NORMAL_MINUTES[activity.kind] : NORMAL_MINUTES_NO_KIND;
}

// FNV-1a, 32 bits. The tie-break must be the same on every run, so a test can pin it.
function hash(text) {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h;
}

const markOf = (activity) => (Number.isInteger(activity.sentiment_mark) ? activity.sentiment_mark : NEUTRAL_MARK);

// PROVISIONAL: the parts of the rank mark. One mark lower when the one-way trip takes longer than the record's
// normal reach. An empty normal reach changes nothing. One mark higher when the activity's kind is in likedKinds
// (the kinds of the activities the person said they would do in the interview). One mark lower when its kind is
// lastKind, the kind of the person's last served pick (SAME_KIND_MARK_STEP).
// Returns { mark (the sentiment mark, or 3 when none), farStep, likeStep, sameKindStep, rankMark }.
function markParts(activity, travel, likedKinds, lastKind = null) {
  const reach = activity.normal_reach_minutes;
  const farStep = Number.isInteger(reach) && travel > reach ? FAR_MARK_STEP : 0;
  const likeStep = activity.kind !== null && likedKinds.has(activity.kind) ? LIKE_MARK_STEP : 0;
  const sameKindStep = activity.kind !== null && activity.kind === lastKind ? SAME_KIND_MARK_STEP : 0;
  const mark = markOf(activity);
  return { mark, farStep, likeStep, sameKindStep, rankMark: mark - farStep + likeStep - sameKindStep };
}

// PROVISIONAL: the mark the score starts from, after the reach, like and same-kind steps.
export function rankMark(activity, travel, likedKinds = new Set(), lastKind = null) {
  return markParts(activity, travel, likedKinds, lastKind).rankMark;
}

// The place of an activity for the same_place filter: lower case, runs of spaces as one, '' when none.
const placeKey = (name) => (typeof name === 'string' ? name.toLowerCase().replace(/\s+/g, ' ').trim() : '');

// True when the activity is at the place of one of the person's recent served picks (SAME_PLACE_REST_DAYS): the same
// venue_id, or the same place name when either venue_id is empty.
function samePlace(activity, recentPlaces) {
  const name = placeKey(activity.place_name);
  return recentPlaces.some((r) =>
    activity.venue_id !== null && r.venue_id !== null ? activity.venue_id === r.venue_id : name !== '' && name === placeKey(r.place_name),
  );
}

// ---- Rest rules for a daily check ----

// The activities at rest for a daily check, from the query's REST_SQL rows (the person's served picks of the last
// REST_LOOKBACK_DAYS days). Returns Map(activity id -> 'yes_wait' or 'declined_rest').
// - yes_wait: a yes with no outcome the person stated (went or did not go) yet, while its slot ended less than YES_WAIT_DAYS ago (or is still to come).
// - declined_rest: at least DECLINES_FOR_REST declines, the latest less than DECLINE_REST_DAYS ago. A decline is a pick
//   with a reply and no yes, or a pick with no reply from a day before today (design: silence counts from the next
//   day's first check). A yes is never a decline.
// The times are UTC text of one format, so they compare as text.
export function restedActivities(rows, nowMs, today) {
  const yesCutoff = utcText(nowMs - YES_WAIT_DAYS * DAY_MS);
  const declineCutoff = utcText(nowMs - DECLINE_REST_DAYS * DAY_MS);
  const seen = new Map();
  for (const r of rows) {
    let e = seen.get(r.activity_id);
    if (!e) {
      e = { waiting: false, declines: 0, lastDecline: '' };
      seen.set(r.activity_id, e);
    }
    if (r.said_yes === 1) {
      if (r.has_outcome !== 1 && r.slot_at >= yesCutoff) e.waiting = true;
    } else if (r.replied === 1 || r.local_day < today) {
      e.declines += 1;
      if (r.served_at > e.lastDecline) e.lastDecline = r.served_at;
    }
  }
  const out = new Map();
  for (const [id, e] of seen) {
    if (e.waiting) out.set(id, 'yes_wait');
    else if (e.declines >= DECLINES_FOR_REST && e.lastDecline >= declineCutoff) out.set(id, 'declined_rest');
  }
  return out;
}

// ---- Price and the draw ----

// The price factor: 0.5 ^ (cents beyond the usual spend / cost step), and 1 at or below the usual spend.
// An unknown price, or no usual spend or step, gives 1. All amounts are in cents.
export function priceFactor(priceCents, usualCents, stepCents) {
  if (!Number.isFinite(priceCents) || !Number.isFinite(usualCents) || !Number.isFinite(stepCents) || stepCents <= 0) return 1;
  const beyond = priceCents - usualCents;
  return beyond <= 0 ? 1 : 0.5 ** (beyond / stepCents);
}

// The price the factor reads: the lowest ticket price, else 0 for open public land (hours_kind always_open), else the
// normal price for that kind of activity, else none.
// Returns { cents (or null), source ('price', 'open_land', 'normal' or 'none') }.
export function priceUsed(activity) {
  if (Number.isInteger(activity.price_amount)) return { cents: activity.price_amount, source: 'price' };
  if (activity.hours_kind === 'always_open') return { cents: 0, source: 'open_land' };
  if (Number.isInteger(activity.normal_price_amount)) return { cents: activity.normal_price_amount, source: 'normal' };
  return { cents: null, source: 'none' };
}

// The chance of a go-big draw: the days since the person's last big recommendation went out, or since they
// joined when none has, over GO_BIG_FULL_DAYS, at most 1. A person with no row yet joins now, so 0.
// Days are whole local days, from the local date of that moment to the request's local day. Why whole days: the
// chance holds for the day until a big pick goes out. Then the last big pick is today, the chance drops to 0, and
// later requests that day draw chill.
// goBig: { joinedAt, lastBigAt } as UTC text, or null. localDay: the request's local date. timeZone: the request's.
export function goBigChance(goBig, localDay, timeZone) {
  const from = goBig ? goBig.lastBigAt ?? goBig.joinedAt : null;
  if (typeof from !== 'string') return 0;
  const fromMs = Date.parse(from);
  if (!Number.isFinite(fromMs)) return 0;
  const days = Math.round((Date.parse(`${localDay}T00:00:00Z`) - Date.parse(`${localDate(fromMs, timeZone)}T00:00:00Z`)) / DAY_MS);
  return Math.min(1, Math.max(0, days) / GO_BIG_FULL_DAYS);
}

// The number the draw compares with the chance, in [0, 1). It comes from the same hash as the tie-break, of the
// person, the local day and 'draw', so the same person on the same day always gets the same number.
export function drawNumber(personId, localDay) {
  return hash(`${personId ?? ''}|${localDay}|draw`) / 2 ** 32;
}

// Draws 'chill' or 'go_big' for one pick. No person: chill, with a chance of 0. A first pick: always chill
// (PROVISIONAL), though the chance is still worked out for the log.
// Returns { draw, goBigChance }.
function makeDraw(personId, reason, localDay, timeZone, goBig) {
  if (personId === null) return { draw: 'chill', goBigChance: 0 };
  const chance = goBigChance(goBig, localDay, timeZone);
  if (reason === 'first') return { draw: 'chill', goBigChance: chance };
  return { draw: drawNumber(personId, localDay) < chance ? 'go_big' : 'chill', goBigChance: chance };
}

// The price part of a score: the chill factor and the factor the score applies. A go-big draw, or a budget in the
// request, applies a factor of 1. isBig always reads the chill factor.
// spend: the person's usual spend and cost step for this pick (spendFor in learning/spend.js).
function priceParts(activity, draw, budgetStated, spend) {
  const price = priceUsed(activity);
  const chill = priceFactor(price.cents, spend.usualCents, spend.stepCents);
  const applied = draw.draw === 'go_big' || budgetStated ? 1 : chill;
  return {
    chill,
    applied,
    log: {
      price_cents: price.cents,
      price_source: price.source,
      usual_spend_cents: spend.usualCents,
      cost_step_cents: spend.stepCents,
      usual_spend_source: spend.source,
      spend_yeses: spend.yeses,
      price_factor: chill,
      factor_applied: applied,
      draw: draw.draw,
      go_big_chance: draw.goBigChance,
      budget_stated: budgetStated,
    },
  };
}

// The old score of one activity that passed the filters (no active embedding version), with every part the log
// keeps: the rank mark times the price factor.
function markScoreOf(activity, travel, likedKinds, draw, budgetStated, spend, lastKind) {
  const parts = markParts(activity, travel, likedKinds, lastKind);
  const price = priceParts(activity, draw, budgetStated, spend);
  return {
    rankMark: parts.rankMark,
    score: parts.rankMark * price.applied,
    priceFactor: price.chill,
    factorApplied: price.applied,
    isBig: price.chill < BIG_FACTOR_BELOW,
    parts: {
      mark: parts.mark,
      far_step: parts.farStep,
      like_step: parts.likeStep,
      same_kind_step: parts.sameKindStep,
      rank_mark: parts.rankMark,
      ...price.log,
    },
  };
}

export const squash = (x) => 1 / (1 + Math.exp(-x));

// The taste score of one activity, with every part the log keeps.
// taste: { version, offset, weight, personVector (Float32Array or null), personSource ('stored', 'built' or 'none') }
// activityVector: the activity's Float32Array.
// PROVISIONAL terms inside the squash: the reach term (one mark of appeal lower for a trip past the record's normal
// reach), the same-kind term (one mark lower for the kind of the person's last served pick) and, for a person with no
// vector only, the like term (one mark higher for a kind they said they would do).
export function tasteScoreOf(activity, travel, likedKinds, draw, budgetStated, spend, taste, activityVector, lastKind = null) {
  const hasVector = taste.personVector !== null;
  const parts = markParts(activity, travel, hasVector ? new Set() : likedKinds, lastKind);
  const price = priceParts(activity, draw, budgetStated, spend);
  const appeal = (parts.mark - NEUTRAL_MARK) * APPEAL_PER_MARK;
  const reachTerm = parts.farStep === 0 ? 0 : -parts.farStep * APPEAL_PER_MARK;
  const likeTerm = parts.likeStep * APPEAL_PER_MARK;
  const sameKindTerm = -parts.sameKindStep * APPEAL_PER_MARK;
  const tasteMatch = hasVector ? dot(taste.personVector, activityVector) : null;
  const tasteTerm = hasVector ? taste.weight * (tasteMatch - taste.offset) : 0;
  const sum = tasteTerm + appeal + reachTerm + likeTerm + sameKindTerm;
  const squashed = squash(sum);
  return {
    rankMark: parts.rankMark,
    score: squashed * price.applied,
    priceFactor: price.chill,
    factorApplied: price.applied,
    isBig: price.chill < BIG_FACTOR_BELOW,
    parts: {
      mark: parts.mark,
      far_step: parts.farStep,
      like_step: parts.likeStep,
      same_kind_step: parts.sameKindStep,
      rank_mark: parts.rankMark,
      embedding_version: taste.version,
      person_vector: taste.personSource,
      taste_match: tasteMatch,
      taste_offset: taste.offset,
      taste_weight: taste.weight,
      taste_term: tasteTerm,
      appeal,
      reach_term: reachTerm,
      like_term: likeTerm,
      same_kind_term: sameKindTerm,
      squash_input: sum,
      squashed,
      ...price.log,
    },
  };
}

// ---- Times an activity can be visited ----

// An option is one way to fit the activity into one free time.
// kind 'fixed': a session with a set start. start and end are its times (end is computed when unknown).
// kind 'window': any time from from to to (opening hours, a drop-in session, a session with only a day).
// venueTimed is true when a session sets the clock time, which overrides the daylight mark. Opening hours do not:
// a park listed as open 00:00 to 23:59 is still dark at 21:00 in December.

function sessionOptions(row, freeTimes, timeZone, nowMs, today, visitMs) {
  const out = [];
  const base = { sessionId: row.session_id, forGroup: row.session_for_group ?? '' };
  if (row.starts_at !== null) {
    const start = utcMs(row.starts_at);
    const knownEnd = row.ends_at === null ? null : utcMs(row.ends_at);
    const dropIn = row.fixed_start === 0 && knownEnd !== null;
    for (const free of freeTimes) {
      if (dropIn) {
        const from = Math.max(start, free.startMs, nowMs);
        const to = Math.min(knownEnd, free.endMs);
        if (from < to) out.push({ ...base, kind: 'window', free, from, to, venueTimed: true, sessionStart: start, sessionEnd: knownEnd });
      } else if (start >= free.startMs && start < free.endMs && start >= nowMs) {
        out.push({ ...base, kind: 'fixed', free, start, end: knownEnd ?? start + visitMs, venueTimed: true, sessionStart: start, sessionEnd: knownEnd });
      }
    }
    return out;
  }
  // A session with a day and no time: any time that day.
  if (row.start_on < today) return out;
  const dayStart = zonedMoment(row.start_on, 0, timeZone);
  const dayEnd = zonedMoment(addDays(row.start_on, 1), 0, timeZone);
  for (const free of freeTimes) {
    const from = Math.max(dayStart, free.startMs, nowMs);
    const to = Math.min(dayEnd, free.endMs);
    if (from < to) out.push({ ...base, kind: 'window', free, from, to, venueTimed: false, sessionStart: null, sessionEnd: null, dayOnly: row.start_on });
  }
  return out;
}

function alwaysOpenOptions(freeTimes, nowMs, horizonMs) {
  const out = [];
  for (const free of freeTimes) {
    const from = Math.max(free.startMs, nowMs);
    const to = horizonMs === null ? free.endMs : Math.min(free.endMs, horizonMs);
    if (from < to) out.push({ kind: 'window', free, from, to, venueTimed: false, forGroup: '', sessionId: null });
  }
  return out;
}

// ---- Filters on the options. Each returns the options that pass, narrowed where needed. ----

function leadTime(options, activity, nowMs) {
  const lead = activity.booking_lead_hours;
  if (lead === null || lead <= 0 || activity.booking_required === 0) return options;
  const bookBy = nowMs + lead * HOUR_MS;
  const out = [];
  for (const o of options) {
    if (o.kind === 'fixed') {
      if (o.start >= bookBy) out.push(o);
    } else if (Math.max(o.from, bookBy) < o.to) {
      out.push({ ...o, from: Math.max(o.from, bookBy) });
    }
  }
  return out;
}

// The daylight parts of a window: one span between sunrise and sunset for each day that overlaps it.
function daylightParts(o, activity, timeZone) {
  const out = [];
  const last = localDate(o.to, timeZone);
  for (let date = localDate(o.from, timeZone); date <= last; date = addDays(date, 1)) {
    const sun = sunTimes(date, activity.latitude, activity.longitude);
    if (sun === null) continue;
    const from = Math.max(o.from, sun.sunrise);
    const to = Math.min(o.to, sun.sunset);
    if (from < to) out.push({ ...o, from, to });
  }
  return out;
}

// Outdoors and marked daylight only: the visit must fall between sunrise and sunset, whether or not opening hours are
// listed. A session time overrides the mark, because the venue chose it (design, "Conditions"). A missing mark
// passes.
function conditions(options, activity, timeZone) {
  if (activity.setting !== 'outdoors' || activity.after_dark !== 'daylight_only') return options;
  return options.flatMap((o) => {
    if (o.venueTimed) return [o];
    return o.kind === 'window' ? daylightParts(o, activity, timeZone) : [];
  });
}

// Travel there, the visit and travel back must fit in the free time. A session with a set start must start
// after the person can arrive and end before they must leave. Returns each option with its visit times.
function fitsSlot(options, activity, travelMs, visitMs) {
  const out = [];
  for (const o of options) {
    const arriveBy = o.free.startMs + travelMs;
    const leaveBy = o.free.endMs - travelMs;
    if (o.kind === 'fixed') {
      if (o.start >= arriveBy && o.end <= leaveBy) out.push({ ...o, visitStart: o.start, visitEnd: o.end });
    } else {
      const arrive = Math.max(o.from, arriveBy);
      const latest = Math.min(o.to, leaveBy);
      if (arrive + visitMs <= latest) out.push({ ...o, visitStart: arrive, visitEnd: latest });
    }
  }
  return out;
}

// The send-by time of each option of a daily check (design, step 5 of "The daily check"): the earliest of the end
// of the request's local day, the booking close minus the notice, and the latest start minus the travel and the
// notice. Only options whose send-by time is not yet past stay, so Muse can serve every answer in time.
// - The latest start: a session's start, or for a window the last moment the visit can start and still fit. Why
//   the last moment: Muse may serve at any moment that day, and the person can still go.
// - The booking close: the latest start minus the record's booking lead, when it needs booking. A record with no
//   lead has no known close.
// Each option that stays gets sendByMs and bookingClosesMs (or null).
function sendByOptions(options, activity, travelMs, visitMs, nowMs, dayEndMs) {
  const noticeMs = SEND_NOTICE_MINUTES * MINUTE_MS;
  const lead = activity.booking_lead_hours;
  const needsBooking = lead !== null && lead > 0 && activity.booking_required !== 0;
  const out = [];
  for (const o of options) {
    const latestStart = o.kind === 'fixed' ? o.visitStart : o.visitEnd - visitMs;
    const bookingClosesMs = needsBooking ? latestStart - lead * HOUR_MS : null;
    const sendByMs = Math.min(dayEndMs, latestStart - travelMs - noticeMs, bookingClosesMs === null ? Infinity : bookingClosesMs - noticeMs);
    if (sendByMs >= nowMs) out.push({ ...o, sendByMs, bookingClosesMs });
  }
  return out;
}

// ---- The pick ----

// What the connector stores and shows for the chosen time.
// session: the session's own times (an end of null means none is known), or null for opening hours.
// slot: the visit window as UTC text. For a set session it is the session (with its computed end).
function chosenTime(o) {
  const session = o.sessionId === null
    ? null
    : {
        id: o.sessionId,
        startsAt: o.sessionStart === null ? null : utcText(o.sessionStart),
        endsAt: o.sessionEnd === null ? null : utcText(o.sessionEnd),
        startOn: o.dayOnly ?? null,
      };
  return { session, slotStartsAt: utcText(o.visitStart), slotEndsAt: utcText(o.visitEnd) };
}

function emptyCounts() {
  return Object.fromEntries(FILTERS.map((f) => [f, 0]));
}

// ---- The model check on the ranked list (design, "Check") ----

// Chooses the pick from the ranked list with the model check. Each step takes the best entry the must-know check
// allows (choosePick), and the checker reads it.
// - A request the person made: the best final score (score times the check's factor) of the checked entries goes
//   out. It stops once the best final score is at least the next entry's score, since the check never raises a score,
//   or after MAX_CHECKS. When every checked entry conflicts, nothing goes out.
// - A daily check: the first entry that answers fits and clears the bar goes out. It stops at an entry below the bar,
//   and after MAX_CHECKS, and then sends nothing.
// A check that is skipped or fails counts as fits, so with no dislikes, no model or a fault the pick is the one the
// ranking alone gives (the check fails open).
// Returns { choice ({ entry, question, skipped }) or null, final (the pick's score after the check), why (the
// resultReason when choice is null), skipped (for the log), checks (Map(activity id -> the checker's answer)) }.
async function decide(candidates, { personFacts, inputs, daily, clears, checker }) {
  const checks = new Map();
  let pool = candidates;
  let best = null;
  let lastSkipped = 0;
  for (let n = 0; pool.length > 0; n++) {
    const choice = choosePick(pool, personFacts, inputs);
    const score = choice.entry.scored.score;
    lastSkipped = choice.skipped;
    if (best !== null && best.final >= score) break;
    if (daily && !clears(score)) return { choice: null, why: n === 0 ? BELOW_DAILY_BAR : NONE_CHECKED_FITS, skipped: choice.skipped, checks };
    if (n >= MAX_CHECKS) break;
    const c = await checker.check(choice.entry.activity);
    checks.set(choice.entry.activity.id, c);
    if (daily) {
      if (c.factor === 1) return { choice, final: score, checks };
    } else if (c.answer !== 'conflicts') {
      const final = score * c.factor;
      if (best === null || final > best.final) best = { choice, final };
    }
    // The entries ranked above it lost to the must-know check, and would lose again.
    pool = pool.slice(pool.indexOf(choice.entry) + 1);
  }
  if (best === null) return { choice: null, why: daily ? NONE_CHECKED_FITS : ALL_CHECKED_CONFLICT, skipped: lastSkipped, checks };
  return { choice: best.choice, final: best.final, checks };
}

// Rounds a score for the pick record.
const round4 = (x) => Math.round(x * 1e4) / 1e4;

// The next ten activities for the pick record: the ten best by score after the pick, in the ranking's order, each
// [activity id, score] with the check's answer as a third item when the check read it or failed on it.
function nextTenOf(candidates, pickEntry, checks) {
  const out = [];
  for (const p of candidates) {
    if (p === pickEntry) continue;
    if (out.length === 10) break;
    const c = checks.get(p.activity.id);
    out.push(c && c.answer !== 'skipped' ? [p.activity.id, round4(p.scored.score), c.answer] : [p.activity.id, round4(p.scored.score)]);
  }
  return out;
}

// Picks one activity for a request, or none.
// args: { personId (or null), reason ('asked', 'daily' or 'first'), inputs (from requestInputsFor, which names the
//         request's city: only that city's activities are candidates, with limits from requestLimits in limits.js
//         when the request set any), now (Date) }
// A first pick (right after the interview) places activities as a daily check does (any-time activities only
// in the next 7 days), and is a pick the person asked for in every other way: no daily bar, and the query
// treats it as asked. Only a first pick runs the tile_venue filter.
// Returns { pick, counts, result, resultReason, ranking, top, factsSkipped }:
//   pick: { activity (the database row), session, slotStartsAt, slotEndsAt, travelMinutes,
//           rankMark (the mark after the reach and like steps), score, priceFactor (the chill value),
//           factorApplied, isBig, draw, goBigChance, bar (for a daily check TASTE_BAR with the taste score or
//           DAILY_BAR_MARK without it, else null), scoreParts (the object recommendations.score_parts stores),
//           question: { fact, needs } when the pick relies on a must-know fact Whim may ask, else null,
//           accessUnconfirmed: true when the person states access needs and the venue is not confirmed step-free,
//           sendByAt and bookingClosesAt: UTC text for a daily check (bookingClosesAt null when no close is known),
//           both null for every other reason } or null
//   counts: { considered, removed: { <filter>: n }, passed }. With the taste score, removed also has no_vector.
//   result: 'pick' or 'nothing', with resultReason saying why nothing was picked.
//   ranking: { draw, goBigChance, version } when at least one activity passed the filters, else null. With the taste
//           score it also has embeddingVersion and personVector ('stored', 'built' or 'none').
//   top: the best 11 activities in order, each { activity, score, scoreParts }, or [] when nothing was ranked.
//   factsSkipped: how many better-ranked activities lost because each relied on two or more missing facts.
//   The pick also has nextTen: the next ten activities by score as [[activity id, score, check answer?]], and its
//   scoreParts has check: the model check's answer (check.js), with score_before_check when the check lowered it.
//   score is the score after the check.
// args.ai: the Workers AI binding for the model check, or null to skip it. args.checkMs: the check's time limit.
// Throws on a database error, except for the neuron count, whose failure leaves the pick as it is.
export async function pickActivity(db, { personId = null, reason = 'asked', inputs, now, ai = null, checkMs = CHECK_TOTAL_MS }) {
  if (typeof inputs.city !== 'string' || inputs.city === '') throw new Error('pickActivity needs inputs.city');
  const placeAsDaily = reason === 'daily' || reason === 'first';
  const nowMs = wholeSecond(now.getTime());
  const nowText = utcText(nowMs);
  const rows = await readCandidates(db, {
    now: nowText,
    budgetCents: inputs.budgetCents,
    company: inputs.company,
    personId,
    freeTimes: JSON.stringify(inputs.freeTimes.map((f) => ({ s: utcText(f.startMs), e: utcText(f.endMs) }))),
    // A daily check also keeps the design's 14 days without an unasked repeat, which the 30-day rule covers today.
    recentCutoff: utcText(nowMs - (reason === 'daily' ? Math.max(RECENT_PICK_DAYS, UNASKED_REPEAT_DAYS) : RECENT_PICK_DAYS) * DAY_MS),
    localDay: inputs.localDay,
    reason: reason === 'daily' ? 'daily' : 'asked',
    city: inputs.city,
    lastEnd: utcText(Math.max(...inputs.freeTimes.map((f) => f.endMs))),
    interviewRestCutoff: utcText(nowMs - INTERVIEW_REST_DAYS * DAY_MS),
    tileIds: reason === 'first' ? TILE_IDS_JSON : null,
    samePlaceCutoff: utcText(nowMs - SAME_PLACE_REST_DAYS * DAY_MS),
    restFrom: reason === 'daily' ? addDays(inputs.localDay, -REST_LOOKBACK_DAYS) : null,
    usageDay: nowText.slice(0, 10),
  });
  // The rest rules of a daily check. Every other reason reads no rows, so nothing rests.
  const rested = restedActivities(rows.restRows, nowMs, inputs.localDay);
  // The person's facts for the eligibility and ability filters and the must-know check (facts.js).
  const personFacts = await readPersonFacts(db, personId, nowMs);

  const removed = emptyCounts();
  let considered = 0;
  for (const { removed_by: label, n } of rows.counts) {
    considered += n;
    if (label !== null) removed[label] += n;
  }

  // Group the candidate rows by activity.
  const activities = new Map();
  for (const row of rows.candidates) {
    let entry = activities.get(row.id);
    if (!entry) {
      entry = { activity: row, sessions: [] };
      activities.set(row.id, entry);
    }
    if (row.session_id !== null) entry.sessions.push(row);
  }
  // A daily check, and a first pick, place an any-time activity only in the next 7 days (design, "The daily check").
  const horizonMs = placeAsDaily ? nowMs + ANY_TIME_DAYS_AHEAD * DAY_MS : null;
  const planFor = planFreeTimes(inputs.freeTimes, nowMs, horizonMs);
  // The end of the request's local day: the latest a daily pick can be sent.
  const dayEndMs = zonedMoment(addDays(inputs.localDay, 1), 0, inputs.timeZone);
  const passed = [];
  for (const { activity, sessions } of activities.values()) {
    // The SQL checks that a link exists. Only code can parse it: a link that is not an http: or https: URL
    // counts as no link.
    if (webLink(activity.link) === '') {
      removed.needed_facts += 1;
      continue;
    }
    // A no to this activity's company question in the last 30 days (facts.js).
    const ruledOut = ruledOutBy(activity, personFacts);
    if (ruledOut !== null) {
      removed[ruledOut] += 1;
      continue;
    }
    // Rest rules for unasked picks: a yes waiting for its outcome, or two declines.
    const rest = rested.get(activity.id);
    if (rest !== undefined) {
      removed[rest] += 1;
      continue;
    }
    // Variety: not the place of a pick served in the last SAME_PLACE_REST_DAYS days.
    if (samePlace(activity, rows.recentPlaces)) {
      removed.same_place += 1;
      continue;
    }
    // The hard limits of this request: a stated distance limit, and a follow-up to an earlier pick (limits.js).
    const limited = limitFor(activity, inputs.limits, inputs.where);
    if (limited !== null) {
      removed[limited] += 1;
      continue;
    }
    const timeZone = cityTimeZone(activity.city);
    const visitMs = visitMinutes(activity) * MINUTE_MS;
    const today = localDate(nowMs, timeZone);
    let options = sessions.flatMap((s) => sessionOptions(s, inputs.freeTimes, timeZone, nowMs, today, visitMs));
    if (activity.hours_json !== null) options.push(...hoursOptions(activity, JSON.parse(activity.hours_json), JSON.parse(activity.closed_json), planFor));
    else if (activity.hours_kind === 'always_open') options.push(...alwaysOpenOptions(inputs.freeTimes, nowMs, horizonMs));

    const travel = travelMinutes(inputs.where, { latitude: activity.latitude, longitude: activity.longitude }, inputs.transport, inputs.city);
    const steps = [
      ['availability', (o) => o],
      ['eligibility', (o) => eligibleOptions(o, activity, personFacts)],
      ['ability', (o) => ableOptions(o, activity, personFacts)],
      ['lead_time', (o) => leadTime(o, activity, nowMs)],
      ['conditions', (o) => conditions(o, activity, timeZone)],
      ['fits_slot', (o) => fitsSlot(o, activity, travel * MINUTE_MS, visitMs)],
      ['weather', (o) => clearOfBadWeather(o, activity, inputs.badWeather ?? [], visitMs)],
      ...(reason === 'daily' ? [['send_by', (o) => sendByOptions(o, activity, travel * MINUTE_MS, visitMs, nowMs, dayEndMs)]] : []),
    ];
    let failedAt = null;
    for (const [name, step] of steps) {
      options = step(options);
      if (options.length === 0) {
        failedAt = name;
        break;
      }
    }
    if (failedAt !== null) {
      removed[failedAt] += 1;
      continue;
    }
    // The earliest time that works. When a time open to everyone works, only those times stay, so the pick
    // relies on no fact it can avoid.
    const open = options.filter((o) => o.group === undefined);
    if (open.length > 0) options = open;
    options.sort((a, b) => a.visitStart - b.visitStart);
    passed.push({ activity, option: options[0], travel });
  }

  const nothing = (resultReason, ranking = null) => ({ pick: null, counts, result: 'nothing', resultReason, ranking, top: [] });
  const counts = { considered, removed, passed: passed.length };
  if (passed.length === 0) return nothing(NOTHING_PASSED);

  // The taste score runs only for an active embedding version with measured values. Otherwise: the old ranking.
  const version = rows.activeEmbeddingVersion;
  const values = version !== null && Object.prototype.hasOwnProperty.call(TASTE_VALUES, version) ? TASTE_VALUES[version] : null;
  let candidates = passed;
  let taste = null;
  let vectors = null;
  if (values !== null) {
    const [person, read] = await Promise.all([
      ensurePersonVector(db, personId, version, nowText),
      readActivityVectors(db, version, passed.map((p) => p.activity.id)),
    ]);
    vectors = read;
    // Design ("Embedding", Rules): a record with no vector is held back from matching until it has one.
    candidates = passed.filter((p) => vectors.has(p.activity.id));
    removed[NO_VECTOR_FILTER] = passed.length - candidates.length;
    counts.passed = candidates.length;
    if (candidates.length === 0) return nothing(NOTHING_PASSED);
    taste = {
      version,
      offset: values.offset,
      weight: values.weight,
      personVector: person.vector,
      personSource: person.vector === null ? 'none' : person.built ? 'built' : 'stored',
    };
  }

  // The highest score first, then a hash of the person, the day and the activity.
  const draw = makeDraw(personId, reason, inputs.localDay, inputs.timeZone, rows.goBig);
  const ranking = taste
    ? { ...draw, version: TASTE_SCORE_VALUES_VERSION, embeddingVersion: version, personVector: taste.personSource }
    : { ...draw, version: SCORE_VALUES_VERSION };
  const bar = taste ? TASTE_BAR : DAILY_BAR_MARK;
  const budgetStated = inputs.budgetCents !== null;
  const spend = spendFor(inputs.city, rows.yesPriceRows);
  const seed = `${personId ?? ''}|${inputs.localDay}|`;
  for (const p of candidates) {
    p.tie = hash(seed + p.activity.public_id);
    p.scored = taste
      ? tasteScoreOf(p.activity, p.travel, rows.likedKinds, draw, budgetStated, spend, taste, vectors.get(p.activity.id), rows.lastServedKind)
      : markScoreOf(p.activity, p.travel, rows.likedKinds, draw, budgetStated, spend, rows.lastServedKind);
  }
  candidates.sort((a, b) => b.scored.score - a.scored.score || a.tie - b.tie || a.activity.id - b.activity.id);
  // The best 11 with their scores, for the log and the replay script (the pick and the next 10).
  const top = candidates.slice(0, 11).map((p) => ({ activity: p.activity, score: p.scored.score, scoreParts: p.scored.parts }));

  // The must-know check, then the model check: the best pick that relies on at most one missing fact (facts.js),
  // read against the person's dislikes (decide). A daily (unasked) check needs a taste score above 0.5 (design,
  // "Threshold"), or a score of 4 or more under the old ranking (PROVISIONAL).
  const clears = (score) => (taste ? score > TASTE_BAR : score >= DAILY_BAR_MARK);
  const checker = makeChecker({ ai, lines: dislikeLines(rows.dislikeRows), usedToday: rows.neuronsToday, totalMs: checkMs });
  const decided = await decide(candidates, { personFacts, inputs, daily: reason === 'daily', clears, checker });
  if (checker.calls() > 0) {
    // One row written for the day's neuron count. A failed write (D1's daily write limit) leaves the pick as it is.
    try {
      await addNeurons(db, nowText.slice(0, 10), checker.spent());
    } catch {
      // The count is lost for this pick. The cap still holds for the next pick that can write.
    }
  }
  if (decided.choice === null) return { ...nothing(decided.why, ranking), top, factsSkipped: decided.skipped };
  const choice = decided.choice;
  const best = choice.entry;
  const s = best.scored;
  const check = { ...decided.checks.get(best.activity.id) };
  if (check.factor !== 1) check.score_before_check = s.score;
  return {
    pick: {
      activity: best.activity,
      ...chosenTime(best.option),
      sendByAt: reason === 'daily' ? utcText(best.option.sendByMs) : null,
      bookingClosesAt: reason === 'daily' && best.option.bookingClosesMs !== null ? utcText(best.option.bookingClosesMs) : null,
      travelMinutes: best.travel,
      rankMark: s.rankMark,
      score: decided.final,
      priceFactor: s.priceFactor,
      factorApplied: s.factorApplied,
      isBig: s.isBig,
      draw: draw.draw,
      goBigChance: draw.goBigChance,
      bar: reason === 'daily' ? bar : null,
      scoreParts: { ...s.parts, check },
      nextTen: nextTenOf(candidates, best, decided.checks),
      question: choice.question,
      accessUnconfirmed: hasAccessNeeds(personFacts) && best.activity.step_free !== 1,
    },
    counts,
    result: 'pick',
    resultReason: null,
    ranking,
    top,
    factsSkipped: choice.skipped,
  };
}
