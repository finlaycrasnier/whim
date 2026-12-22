// The numbers and rules of matching in one place.
//
// PROVISIONAL marks a value the design has not set. Each is a first guess, chosen so that the code can run,
// and an admin should set it again from the log. The README lists them under "How the pick works".
// The other values come from the design ("Matching" and "Proactive recommendations" in
// planning/03-architecture.md). The values that differ by city (time zone, centre, currency, usual spend) are in
// src/cities.js.
import { CITIES } from '../cities.js';

// ---- Travel time ----

// PROVISIONAL. Straight-line distance times this factor gives the distance by street.
export const DETOUR_FACTOR = 1.3;

// PROVISIONAL. Speed in km/h for each transport mode, and a fixed wait added to each trip in minutes. Public
// transport differs by city, so its speed is each city's publicTransport in src/cities.js (null here).
export const TRANSPORT = Object.freeze({
  walk: Object.freeze({ kmPerHour: 4.8, waitMinutes: 0 }),
  bike: Object.freeze({ kmPerHour: 15, waitMinutes: 0 }),
  public_transport: null,
  car: Object.freeze({ kmPerHour: 25, waitMinutes: 0 }),
});

// Design: without a mode, Whim assumes public transport.
export const DEFAULT_TRANSPORT = 'public_transport';

// ---- Length of a visit ----

// PROVISIONAL. The normal length of a visit in minutes for each kind of activity. Matching uses it when an
// activity has no shortest duration, and for the end of a session that has no end time.
export const NORMAL_MINUTES = Object.freeze({
  exercise_and_sport: 90,
  outdoors: 120,
  arts_and_culture: 90,
  live_shows: 150,
  food_and_drink: 90,
  social_and_games: 120,
  learning_and_making: 120,
  wellbeing: 90,
  volunteering: 180,
  film: 120,
});
// PROVISIONAL. The normal length for an activity with no kind.
export const NORMAL_MINUTES_NO_KIND = 120;

// ---- Ranking (a placeholder until the score is built) ----

// PROVISIONAL. Whim does not recommend an activity that the person got in this many days.
export const RECENT_PICK_DAYS = 30;

// ---- Rest rules for unasked picks (design, "Rest rules for unasked picks", Finlay, 9 December 2026) ----
// They apply only to a daily check. A request the person makes can still return an activity at rest.

// Design: an activity is not sent unasked again within this many days. A daily check uses the longer of this and
// RECENT_PICK_DAYS, so today the 30-day rule covers it.
export const UNASKED_REPEAT_DAYS = 14;

// Design: after DECLINES_FOR_REST declines of one activity, it rests for DECLINE_REST_DAYS days from the latest one
// (filter declined_rest). A decline is a served pick with a "not now" or "something else" reply and no yes, or a
// served pick with no reply from a day before today.
export const DECLINES_FOR_REST = 2;
export const DECLINE_REST_DAYS = 60;

// Design: after a yes, the activity waits for its outcome (filter yes_wait). With no outcome it returns this many
// days after the end of the slot Whim placed it in (the start when the end is unknown, else the time of the pick).
export const YES_WAIT_DAYS = 14;

// PROVISIONAL. The rest rules read the person's served picks of this many days back, so the rows a pick reads stay
// bounded. A decline older than this does not count.
export const REST_LOOKBACK_DAYS = 365;

// ---- The model check (design, "Check") ----
// After the ranking, a small model reads what the person said they dislike or never want beside the public facts of
// the best activity, and answers fits, unsure or conflicts. It can only lower a score: fits keeps it, unsure
// multiplies it by UNSURE_FACTOR, and conflicts rules the activity out. It never sees the person's id or name.

// The model, one the collector already uses (collector/src/model.js), with thinking off. Why this one: it costs
// the fewest neurons per input token of the collector's chat models, and the prompt is mostly input.
export const CHECK_MODEL = '@cf/zai-org/glm-4.7-flash';
// Neurons per million tokens, in and out, as collector/src/model.js reads them from the catalogue (14 December 2026).
export const CHECK_MODEL_NEURONS = Object.freeze({ in: 5500, out: 36364 });
// The answer is one short JSON object, so a small cap on output tokens keeps the cost and the time known.
export const CHECK_MAX_OUT_TOKENS = 32;

// Design: the check reads at most five activities per pick.
export const MAX_CHECKS = 5;
// The longest the pick waits for the check, in milliseconds, across every model call of one pick. When the time
// runs out, the activity in hand goes out unchecked (the check fails open).
export const CHECK_TOTAL_MS = 2000;
// The connector's daily share of the account's 10,000 free neurons (the collector keeps 8,000), counted per UTC day
// in the table connector_usage. Once a call would pass it, the check stops for the day and picks go out unchecked.
export const CHECK_DAILY_NEURONS = 1500;

// PROVISIONAL. The factor for an "unsure" answer, halfway between fits (1) and conflicts (0). The design leaves the
// value open. A daily check sends only an activity that answers fits.
export const UNSURE_FACTOR = 0.5;

// PROVISIONAL. The most dislike lines, and characters across them, one check reads. They bound the prompt and so the
// neurons per call. Lines from the person come first.
export const MAX_DISLIKE_LINES = 12;
export const MAX_DISLIKE_CHARS = 1500;
// PROVISIONAL. The most characters of the activity's description the check reads.
export const CHECK_DESCRIPTION_CHARS = 600;

// PROVISIONAL variety rule (filter same_place). Whim does not recommend an activity at the same place as a pick served
// to the person in this many days: the same venue_id, or, when either venue_id is empty, the same place name in lower
// case with runs of spaces as one. Why: one venue can hold many records (a museum's talks, a cinema's films), and the
// 30-day rule only stops the same record.
export const SAME_PLACE_REST_DAYS = 7;

// PROVISIONAL variety step. An activity of the same kind as the person's last served pick ranks this many marks lower
// (the same step as FAR_MARK_STEP, and inside the taste score the same appeal term). An empty kind changes nothing.
export const SAME_KIND_MARK_STEP = 1;

// PROVISIONAL. A daily (unasked) check returns nothing unless the best activity has at least this score (the
// rank mark times the price factor). The design's bar is a score of 0.5, and only a mark of 4 or 5 can clear it
// for a person Whim knows nothing about (see "Threshold"). This rule stands in for the bar until the score exists.
export const DAILY_BAR_MARK = 4;

// Design: an agent that is unsure gives 3, the neutral mark. A record with no mark ranks as a 3.
export const NEUTRAL_MARK = 3;

// PROVISIONAL effort step. When the one-way trip is longer than the record's normal_reach_minutes (how far
// people usually travel for it), the activity ranks as this many marks lower. An empty normal reach changes
// nothing. It stands in for the reach half of the design's effort scaling until the score exists. The score, and
// so the daily bar, reads the mark after this step.
export const FAR_MARK_STEP = 1;

// ---- Price and the draw (the cost half of the design's effort scaling) ----
// The score is the rank mark times the price factor:
//   price factor = 0.5 ^ (cents beyond the usual spend / cost step), and 1 at or below the usual spend.
// The reach half of effort scaling stays as FAR_MARK_STEP above.

// PROVISIONAL. The name of this set of score rules. Each request that ran the ranking stores it, so the log can
// tell picks made under one set of values from picks made under the next.
// The names are shared with TASTE_SCORE_VALUES_VERSION, so a new set takes a name neither has used.
// p2: the same-kind step (SAME_KIND_MARK_STEP). p5: the usual spend follows the person's yeses (learning/spend.js).
// p7: measured starting spends for Watford and London.
export const SCORE_VALUES_VERSION = 'p7';

// PROVISIONAL. The starting usual spend per city, in the minor unit of its currency (cents, pence), from each city's
// usualSpend in src/cities.js. San Francisco: the median paid price in the catalogue, measured on 11 December 2026
// ($28.52). Watford and London: the same median, measured on 22 December 2026 (£18.00 and £17.00). A city with no value gets a price factor of 1.
// The names say cents for every currency, and so do the score_parts fields they fill.
export const USUAL_SPEND_CENTS = Object.freeze(Object.fromEntries(Object.values(CITIES).map((c) => [c.key, c.usualSpend])));

// Design ("Habits"): the starting value counts as this many yeses in the median that gives a person's usual spend
// (learning/spend.js), so up to four yeses cannot move it.
export const USUAL_SPEND_START_YESES = 5;

// PROVISIONAL. The lowest cost step, in minor units. Why: the design starts each step equal to the usual value, and a
// usual spend near 0 would make every paid activity close to worthless.
export const MIN_COST_STEP_CENTS = 1000;

// PROVISIONAL. The cost step: the amount beyond the usual spend that halves the score. It equals the person's usual
// spend (the design's first value), and is never below MIN_COST_STEP_CENTS.
export const costStepCents = (usualCents) => Math.max(usualCents, MIN_COST_STEP_CENTS);

// PROVISIONAL. An activity is big when its chill price factor is below this. With a usual spend and a step of
// $28, that is a price above $56.
export const BIG_FACTOR_BELOW = 0.5;

// PROVISIONAL. The chance of a go-big draw rises from 0 to 1 over this many days since the person's last big
// recommendation went out (or since they joined). Why 14: two weeks gives about one big pick a fortnight when good
// big activities exist, which matches "big ones are rare" in the design.
export const GO_BIG_FULL_DAYS = 14;

// PROVISIONAL rule: a first pick (the pick right after the interview) is always a chill draw. Why: a first pick far
// above the usual spend is a poor first impression.

// PROVISIONAL rule: a request with a budget gives every activity a price factor of 1. Why: the person named their
// limit, so Whim does not second-guess it inside that limit. The cost filter still removes what costs more.

// ---- The taste score (design, "Score: current" and "Threshold") ----
// When settings.active_embedding_version names a version with measured values below, the score is
//   score = squash( taste weight × (taste match − taste offset) + appeal + reach term + like term ) × price factor
// with squash(x) = 1 / (1 + e^-x), taste match = person vector · activity vector, and the taste term 0 for a person
// with no vector. When no version is active, or the active one has no measured values, the ranking is the rank mark
// times the price factor, as before (SCORE_VALUES_VERSION).

// The name of the taste score's set of values. Each request that ran it stores this, and taste_numbers stores the
// version its person vector was built with, so a change of a weight below makes every person vector build again.
// p4: the same-kind term (SAME_KIND_MARK_STEP). p6: the usual spend follows the person's yeses (learning/spend.js).
// p8: measured starting spends for Watford and London.
export const TASTE_SCORE_VALUES_VERSION = 'p8';

// Design: starting appeal = (sentiment mark − 3) × 0.25. A record with no mark counts as NEUTRAL_MARK.
export const APPEAL_PER_MARK = 0.25;

// Design ("Threshold"): an unasked pick goes out only when its score is above 0.5.
export const TASTE_BAR = 0.5;

// The taste offset and taste weight, measured for one embedding version each (design: the offset is measured once
// for each embedding version). A version with no entry here runs the old ranking, so loading a new version never
// scores with values measured on another. One offset holds for everyone (design rule).
// Method (12 December 2026, scripts/measure-taste.mjs, vectors of 512 numbers): the test people stand for typical
// people, who name a few tiles. They are every combination of 2 and 3 of the 8 picture 1 tiles (28 + 56 = 84 people),
// each with the vector learning/taste.js builds from those starting-profile likes. A one-like person is not typical:
// the average of a few vectors keeps what all activity texts share, so it matches the catalogue higher.
//   offset: the mean of their 294,784 matches with the catalogue (their own tiles left out), 0.5377.
//   band: per person, on average, worst 0.268, 5% 0.423, median 0.538, 95% 0.652, best 0.778.
//   weight (PROVISIONAL): 8. After the squash, with appeal 0, the worst match gives 0.10, the 5% match 0.29, the
//   median 0.50, the 95% match 0.71 and the best 0.87. Weight 6 gives 0.17 to 0.81, a narrower spread than weight 6
//   gave on the one-like offset (0.21 to 0.91), because the best match now sits 0.24 above the offset, not 0.39.
//   Weight 10 gives 0.06 to 0.92 and pushes the top matches towards 1, where the price factor stops telling them
//   apart. At weight 8 one sentiment mark (0.25) equals a match difference of 0.03, about a seventh of a person's 5%
//   to 95% band (0.23), so taste decides and appeal breaks near-ties.
//   Clear rates, appeal neutral and price factor 1 (a match above the offset clears the bar), every combination of
//   picture 1 tiles: share of the catalogue / share of the person's 50 best matches.
//     1 like (8 people): 13.9% / 94.5%. 2 likes (28): 37.4% / 100%. 3 likes (56): 55.8% / 100%. 4 likes (70):
//     67.8% / 100%. With one mark against (appeal -0.25 or the reach term) at weight 8, the 50 best still clear
//     84% of the time for 1 like and 100% for 2 to 4.
//   So the bar almost never stops a broad daily check. It bites when the filters leave few activities, when the
//   price pulls a score down, and for marks of 1 or 2.
export const TASTE_VALUES = Object.freeze({
  'qwen3-embedding-0.6b-d512/texts-v1': Object.freeze({ offset: 0.5377, weight: 8 }),
});

// PROVISIONAL stand-in for the reach half of effort scaling, inside the squash: a trip longer than the record's
// normal reach lowers the sum by FAR_MARK_STEP marks of appeal (−0.25). It is the old "one mark lower" step in the
// new score's terms, so a person with no vector meets the same rule as before.
// PROVISIONAL stand-in for the person vector, inside the squash: for a person with no vector, an activity of a kind
// they said they would do in the interview gets LIKE_MARK_STEP marks of appeal (+0.25). A person with a vector never
// gets it, because the vector holds those likes.

// ---- Learning: the weights in the person vector (design, "Taste" under "Learning from replies") ----
// First values from the design. They are score values: a change needs a new TASTE_SCORE_VALUES_VERSION.
export const STARTING_PROFILE_LIKES = 8;
export const WEIGHT_WENT_AGAIN = 1;
export const WEIGHT_YES_UNKNOWN = 0.3;
export const WEIGHT_WENT_NO_ANSWER = 0.3;
// The design gives 0 when the reason rejects the activity. The reason is free text and nothing reads it yet, so
// every "yes, then did not go" counts 0.1.
export const WEIGHT_YES_DID_NOT_GO = 0.1;
export const WEIGHT_DETAILS = 0.1;
export const WEIGHT_MUSE_SIGN = 0.1;

// ---- The interview answers (placeholders until the taste score is built) ----

// Design ("Rest rules for unasked picks"): an activity shown in an interview picture is not picked for this
// many days after it was shown. 7 is the design's first value. The tile_venue filter keeps the first pick off the
// sixteen after the rest has passed.
export const INTERVIEW_REST_DAYS = 7;

// PROVISIONAL. Every activity of the same kind as an activity the person said they would do ranks this many
// marks higher. It stands in for the taste score. It stacks with FAR_MARK_STEP, and the daily bar reads the
// mark after both steps.
export const LIKE_MARK_STEP = 1;

// PROVISIONAL. A first pick (the pick right after the interview) with no free times looks this many days
// ahead from now, as one free time, instead of the "now until 02:00" default.
export const FIRST_PICK_DAYS_AHEAD = 7;

// PROVISIONAL rule, the tile_venue filter (query.js). A first pick is never one of the sixteen tile activities, and
// never another activity at the venue of one of them. Why: the first pick should show something new, and a second
// listing at a tile's venue is the same place again. A tile with no venue_id blocks only itself.

// PROVISIONAL. A picture handed out again within this many minutes of its latest hand-out is the same send: the
// result carries it again, and Whim counts nothing and writes nothing. Why: Muse can call twice for one question.
export const PICTURE_SAME_SEND_MINUTES = 10;

// ---- The slot (from the design) ----

// With no free time, the slot runs from now until 02:00 the next morning.
export const DEFAULT_SLOT_END_MINUTES = 2 * 60;

// A daily check places an any-time activity only in a free time that starts in the next 7 days.
export const ANY_TIME_DAYS_AHEAD = 7;

// PROVISIONAL. The notice an unasked pick needs, in minutes, for every kind of activity: the person hears of it
// at least this long before they must set off, and before its booking closes. The design leaves the notice open
// ("Not set" under "Proactive recommendations") and uses one hour in its example.
export const SEND_NOTICE_MINUTES = 60;

// ---- Request inputs ----

export const MAX_FREE_TIMES = 60;
// PROVISIONAL. The longest one free time may last, and how far after now it may end, in days. They keep the
// per-day work of matching small.
export const MAX_FREE_TIME_DAYS = 7;
export const MAX_FREE_TIME_END_DAYS = 365;
// The most times the bad_weather input takes. Each may last as long and end as late as a free time.
export const MAX_BAD_WEATHER_TIMES = 30;
export const COMPANY_VALUES = Object.freeze(['alone', 'with_others']);
// The ten kinds of activity, as the activities table allows them.
export const ACTIVITY_KINDS = Object.freeze([
  'exercise_and_sport', 'outdoors', 'arts_and_culture', 'live_shows', 'food_and_drink',
  'social_and_games', 'learning_and_making', 'wellbeing', 'volunteering', 'film',
]);
export const TRANSPORT_VALUES = Object.freeze(Object.keys(TRANSPORT));
