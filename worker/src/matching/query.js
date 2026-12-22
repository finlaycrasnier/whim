// The database side of matching: the filters that read only the record run inside the query.
// Why inside: a query takes at most 100 bound values, so a list of activity ids passed back to the database
// fails once a few hundred activities pass ("Build notes for matching"). Every statement here binds a fixed
// number of values. The free times go in as one JSON text, which the query reads with json_each.
//
// The query labels each activity with the first filter that removes it, in this order:
//   needed_facts  no title, place name, link or map location, or no time at all (no session, no opening hours)
//   availability  its status is sold out, cancelled, postponed or ended
//   cost          its price is above the budget for this outing
//   company       it needs company and the person is alone
//   stated_no     the person told Whim never to suggest it: the activity itself, its kind, its genre, its venue,
//                 or alcohol for an activity centred on alcohol
//   would_not_do  the person named it in an interview picture as something they would not do
//   interview_rest an interview picture showed it in the last 7 days (see INTERVIEW_REST_DAYS)
//   tile_venue    a first pick only: it is one of the sixteen tile activities, or shares a venue_id with one
//                 (PROVISIONAL, see provisional.js). With ?12 NULL it removes nothing.
//   recent_pick   the person got it in the last 30 days (see RECENT_PICK_DAYS)
//   availability  it is a dated activity with no live session that is not over and falls in a free time
// An activity with opening hours (or always open) passes the last step here, and the Worker tests its hours.

import { keptByPublicId, keptId } from '../merged.js';
import { confirmedOutcomeSql } from '../records.js';

// The parameters, by number:
//   ?1 now (UTC text)              ?2 budget in cents, or NULL   ?3 company ('alone', 'with_others' or NULL)
//   ?4 person id, or NULL          ?5 free times as JSON: [{"s": UTC text, "e": UTC text}]
//   ?6 the recent-pick cutoff      ?7 the request's local day    ?8 reason ('asked' or 'daily')
//   ?9 city                        ?10 the end of the last free time (UTC text)
//   ?11 the interview-rest cutoff (UTC text)
//   ?12 the sixteen tile public ids as JSON for a first pick, or NULL for every other reason
// The person filters read only the rows of person ?4. With no person (?4 NULL) they remove nothing.
//
// Rows read: D1 counts every row a statement visits, also in an index or a CTE, against the free plan's 5 million a
// day. So each person check is an index seek that visits a row only when the person has one for this activity
// (indexes from migration 0008), and the free-time check seeks free_days by day. On the full catalogue a pick reads
// about 23,000 to 36,000 rows. test/matching/pick-query.test.js checks the plan and that the picks match the old query.

const ACTIVITY_COLUMNS = [
  'id', 'public_id', 'city', 'title', 'description', 'link', 'place_name', 'address', 'latitude', 'longitude',
  'kind', 'setting', 'after_dark', 'status', 'time_text', 'fixed_start', 'ends_on', 'hours_kind',
  'duration_min_minutes', 'duration_max_minutes', 'currency', 'price_amount', 'price_text', 'booking_required',
  'booking_lead_hours', 'booking_text', 'min_age', 'id_required', 'company', 'kit_or_skill', 'sentiment_mark',
  'normal_reach_minutes', 'normal_price_amount',
  // Read by the person filters and the must-know check (facts.js).
  'step_free', 'alcohol_centred',
  // Read by the same_place filter (index.js).
  'venue_id',
];

// A session that can still be attended: not marked past, with a status that is live, rescheduled or unknown.
const SESSION_OK = "s.is_past = 0 AND (s.status IS NULL OR s.status IN ('live', 'rescheduled'))";
// Not over at the time of the request. A drop-in session (fixed_start = 0) with an end counts until its end.
// A session with only a day is kept from the day before, and the Worker tests its local day.
// It must also start before the last free time ends (?10), which lets the index skip later sessions.
const SESSION_NOT_OVER =
  "(s.starts_at >= ?1 OR (a.fixed_start = 0 AND s.ends_at > ?1) OR (s.starts_at IS NULL AND s.start_on >= date(?1, '-1 day')))" +
  " AND (s.starts_at < ?10 OR (s.starts_at IS NULL AND s.start_on <= date(?10, '+1 day')))";
// Starts inside a free time, or (drop-in with an end) overlaps one. A day-only session is kept when its day is
// within a day of a free time, and the Worker tests it exactly.
// The timed case looks in free_days by the session's UTC day, so SQLite seeks an automatic index there instead of
// reading every free time for every session (D1 counts each free time read as a row read). The other two cases
// are rare and read the free times as before.
const SESSION_IN_FREE_TIME = `(EXISTS (SELECT 1 FROM free_days f WHERE f.d = substr(s.starts_at, 1, 10) AND s.starts_at >= f.s AND s.starts_at < f.e)
  OR (a.fixed_start = 0 AND EXISTS (SELECT 1 FROM free f WHERE s.ends_at > f.s AND s.starts_at < f.e))
  OR (s.starts_at IS NULL AND EXISTS (SELECT 1 FROM free f WHERE s.start_on BETWEEN date(f.s, '-1 day') AND date(f.e, '+1 day'))))`;

// One stated no of the person for one target: a seek on the unique index (person_id, target_type, target_id) that
// reads a row only when the no exists. target_id is never NULL, so = matches what IS matched before.
const STATED_NO = (type, column) =>
  `EXISTS (SELECT 1 FROM stated_no n WHERE n.person_id = ?4 AND n.target_type = '${type}' AND n.target_id = ${column})`;

const HAS_HOURS = "(a.hours_kind IS 'always_open' OR EXISTS (SELECT 1 FROM opening_hours h WHERE h.activity_id = a.id))";

// The person's own rows that name an activity are read once each, by index seeks on the person, and mapped to the kept
// activity (merged.js): named_no (stated nos for an activity), interview and recent (the picks the recent_pick filter
// counts). The bound on local_day only narrows the seek: a local day is within a day of its UTC date.
// tiles and tile_venues: the tile activities and their venues. A NULL venue_id is left out, so tiles with no venue
// never match each other.
// free_days lists each free time once for every UTC day from its start to its end, so a time that starts at x
// inside it is found under the day of x.
const SCORED = `WITH free (s, e) AS MATERIALIZED (SELECT json_extract(value, '$.s'), json_extract(value, '$.e') FROM json_each(?5)),
free_days (d, s, e) AS MATERIALIZED (
  SELECT substr(s, 1, 10), s, e FROM free
  UNION ALL
  SELECT date(d, '+1 day'), s, e FROM free_days WHERE date(d, '+1 day') < e),
tiles (id) AS MATERIALIZED (SELECT ${keptByPublicId('j.value')} FROM json_each(?12) j),
tile_venues (v) AS MATERIALIZED (SELECT DISTINCT a.venue_id FROM tiles t JOIN activities a ON a.id = t.id WHERE a.venue_id IS NOT NULL),
named_no (id) AS MATERIALIZED (
  SELECT ${keptByPublicId('n.target_id')} FROM stated_no n WHERE n.person_id = ?4 AND n.target_type = 'activity'),
interview (id, answer, shown_at) AS MATERIALIZED (
  SELECT ${keptId('c.activity_id')}, c.answer, c.shown_at FROM interview_choices c WHERE c.person_id = ?4),
recent (id) AS MATERIALIZED (
  SELECT ${keptId('r.activity_id')} FROM recommendations r
  WHERE r.person_id = ?4 AND r.local_day >= date(?6, '-2 days')
    AND ((r.state IN ('waiting', 'served', 'expired') AND r.created_at >= ?6) OR (r.state = 'dropped' AND r.local_day = ?7))
    AND NOT (?8 = 'asked' AND r.reason = 'daily' AND r.local_day = ?7 AND r.state = 'waiting')),
scored AS MATERIALIZED (
  SELECT a.id,
    CASE
      WHEN ifnull(trim(a.title), '') = '' OR ifnull(trim(a.place_name), '') = '' OR ifnull(trim(a.link), '') = ''
        OR a.latitude IS NULL
        OR (NOT ${HAS_HOURS} AND NOT EXISTS (SELECT 1 FROM sessions s WHERE s.activity_id = a.id)) THEN 'needed_facts'
      WHEN a.status IS NOT NULL AND a.status NOT IN ('live', 'rescheduled') THEN 'availability'
      -- The collector holds back an activity whose source stopped reading well while other sources still do
      -- (migration 0006, planning/collector-plan.md, section 6).
      WHEN a.held_on IS NOT NULL THEN 'availability'
      WHEN ?2 IS NOT NULL AND a.price_amount > ?2 THEN 'cost'
      WHEN ?3 IS 'alone' AND a.company IS 'needs_company' THEN 'company'
      WHEN ?4 IS NOT NULL AND (a.id IN (SELECT id FROM named_no) OR ${STATED_NO('kind', 'a.kind')}
        OR ${STATED_NO('genre', 'a.genre')} OR ${STATED_NO('venue', 'a.venue_id')}
        OR (a.alcohol_centred IS 1 AND EXISTS (
          SELECT 1 FROM stated_no n WHERE n.person_id = ?4 AND n.target_type = 'alcohol'))) THEN 'stated_no'
      WHEN a.id IN (SELECT id FROM interview WHERE answer = 'would_not_do') THEN 'would_not_do'
      WHEN a.id IN (SELECT id FROM interview WHERE shown_at >= ?11) THEN 'interview_rest'
      WHEN a.id IN (SELECT id FROM tiles) OR a.venue_id IN (SELECT v FROM tile_venues) THEN 'tile_venue'
      WHEN a.id IN (SELECT id FROM recent) THEN 'recent_pick'
      WHEN NOT ${HAS_HOURS} AND NOT EXISTS (
        SELECT 1 FROM sessions s WHERE s.activity_id = a.id AND ${SESSION_OK} AND ${SESSION_NOT_OVER} AND ${SESSION_IN_FREE_TIME}) THEN 'availability'
    END AS removed_by
  FROM activities a
  WHERE a.city = ?9 AND a.merged_into_id IS NULL
)`;

const CANDIDATE_COLUMNS = [
  ...ACTIVITY_COLUMNS.map((c) => `a.${c}`),
  's.id AS session_id', 's.starts_at', 's.start_on', 's.ends_at', 's.for_group AS session_for_group',
];

// The opening hours and closed dates of a passing activity, as JSON text on its rows: hours_json is
// [[weekday, opens, closes, time_zone, for_group]] in the order they were stored, or NULL when it has none, and
// closed_json is the closed dates from the day before now on. Both are index seeks, so a pick reads only the hours of
// the request's city that it needs. Two statements that read the hours of every city did this before: about 3,800
// rows a pick, growing with each city, most of them thrown away.
const HOURS_COLUMNS = [
  `(SELECT CASE WHEN count(*) > 0 THEN json_group_array(json_array(h.weekday, h.opens, h.closes, h.time_zone, h.for_group) ORDER BY h.id) END
    FROM opening_hours h WHERE h.activity_id = a.id) AS hours_json`,
  `(SELECT json_group_array(c.closed_on) FROM closed_dates c
    WHERE c.activity_id = a.id AND c.closed_on >= date(?1, '-1 day')) AS closed_json`,
];

// The name a column has in the result: "s.id AS session_id" is session_id, "a.title" is title.
const columnName = (c) => (c.includes(' AS ') ? c.split(' AS ')[1] : c.split('.')[1]);

// One statement gives two kinds of row, so the labels are worked out once:
// - a count row per label (count_n is set; a NULL label counts what passed), and
// - a candidate row per session of a passing activity that can fall in a free time. An activity with opening
//   hours and no such session gets one row with the session columns NULL.
export const CANDIDATES_SQL = `${SCORED}
SELECT removed_by AS count_label, count(*) AS count_n, ${CANDIDATE_COLUMNS.map((c) => `NULL AS ${columnName(c)}`).join(', ')},
  NULL AS hours_json, NULL AS closed_json
FROM scored GROUP BY removed_by
UNION ALL
SELECT NULL, NULL, ${[...CANDIDATE_COLUMNS, ...HOURS_COLUMNS].join(', ')}
FROM scored k
JOIN activities a ON a.id = k.id
LEFT JOIN sessions s ON s.activity_id = a.id AND ${SESSION_OK} AND ${SESSION_NOT_OVER} AND ${SESSION_IN_FREE_TIME}
WHERE k.removed_by IS NULL`;

// The kinds of the activities the person said they would do in an interview picture. With no person, none.
const LIKED_KINDS_SQL = `SELECT DISTINCT a.kind FROM interview_choices c JOIN activities a ON a.id = ${keptId('c.activity_id')}
  WHERE c.person_id = ?1 AND c.answer = 'would_do' AND a.kind IS NOT NULL`;
// What the chance of a go-big draw counts from: when the person joined, and when their last big recommendation
// went out. A pick goes out when Whim hands it to Muse, so every state counts except dropped and withdrawn. Why
// waiting counts: a daily pick stays waiting until the person replies, and an ignored big pick must still reset
// the chance, or every later day would draw go big. With no person, or no row yet, no row comes back.
const GO_BIG_SQL = `SELECT p.joined_at,
    (SELECT max(coalesce(r.served_at, r.created_at)) FROM recommendations r
     WHERE r.person_id = p.id AND r.is_big = 1 AND r.state IN ('waiting', 'served', 'expired')) AS last_big_at
  FROM people p WHERE p.id = ?1`;

// The places of the person's picks served from the cutoff (?2) to now (?3), for the same_place filter, and the kind of
// their last served pick, for the same-kind step. With no person, no rows.
const RECENT_PLACES_SQL = `SELECT a.venue_id, a.place_name FROM recommendations r JOIN activities a ON a.id = ${keptId('r.activity_id')}
  WHERE r.person_id = ?1 AND r.state = 'served' AND r.served_at >= ?2 AND r.served_at <= ?3`;
const LAST_SERVED_KIND_SQL = `SELECT a.kind FROM recommendations r JOIN activities a ON a.id = ${keptId('r.activity_id')}
  WHERE r.person_id = ?1 AND r.state = 'served' ORDER BY r.served_at DESC, r.id DESC LIMIT 1`;

// The active embedding version (design, "One embedding version is active, and one settings row names it").
const SETTINGS_SQL = 'SELECT active_embedding_version FROM settings WHERE id = 1';

// The person's served picks from the local day ?2 on, for the rest rules of a daily check (index.js restedBy): each
// with whether the person said yes, whether they replied at all, and whether an outcome the person stated came
// (confirmedOutcomeSql in records.js, as learning reads it: an unknown or inferred outcome does not end the wait after a
// yes, which then lasts until YES_WAIT_DAYS after the slot). Every lookup is an index
// seek (recommendations_person, the unique key of replies, outcomes_recommendation). With no person, no rows.
const REST_SQL = `SELECT ${keptId('r.activity_id')} AS activity_id, r.local_day, coalesce(r.served_at, r.created_at) AS served_at,
    coalesce(r.slot_ends_at, r.slot_starts_at, r.created_at) AS slot_at,
    EXISTS (SELECT 1 FROM replies y WHERE y.recommendation_id = r.id AND y.answer = 'yes') AS said_yes,
    EXISTS (SELECT 1 FROM replies y WHERE y.recommendation_id = r.id) AS replied,
    EXISTS (SELECT 1 FROM outcomes o WHERE o.recommendation_id = r.id AND ${confirmedOutcomeSql('o')}) AS has_outcome
  FROM recommendations r
  WHERE r.person_id = ?1 AND r.local_day >= ?2 AND r.state = 'served'`;

// What the person said they dislike or never want, for the model check (check.js dislikeLines): their own
// things_to_avoid, the words of each stated no, and their profile sentences (check.js keeps the ones that state a
// dislike, and the agent's things_to_avoid lines). With no person, no rows.
const DISLIKES_SQL = `SELECT 'avoid' AS kind, source, value AS text, stated_at AS at FROM person_facts
    WHERE person_id = ?1 AND name = 'things_to_avoid'
  UNION ALL
  SELECT 'never', 'person', quote, stated_at FROM stated_no WHERE person_id = ?1
  UNION ALL
  SELECT 'sentence', source, sentence, created_at FROM profile_sentences WHERE person_id = ?1
  ORDER BY at, kind, text`;

// The price of each pick the person said yes to, newest first, for their usual spend (learning/spend.js). The price is
// the one the score used at the time (the normal price when none was listed, 0 for open land), else the listed price
// stored with the pick. currency is NULL when the pick had no listed price. An index seek on the person's replies,
// then primary keys. With no person, no rows.
export const YES_PRICES_SQL = `SELECT ${keptId('r.activity_id')} AS activity_id, a.city, r.currency,
    coalesce(json_extract(r.score_parts, '$.price_cents'), r.price_amount) AS price_cents
  FROM replies y JOIN recommendations r ON r.id = y.recommendation_id JOIN activities a ON a.id = r.activity_id
  WHERE y.person_id = ?1 AND y.answer = 'yes'
  ORDER BY y.replied_at DESC, y.id DESC`;

// The neurons the connector's model check used this UTC day (migration 0014).
const NEURONS_SQL = "SELECT used FROM connector_usage WHERE day = ?1 AND counter = 'neurons'";

// Runs the ten statements in one batch (one round trip) and returns their rows.
// p: { now, budgetCents, company, personId, freeTimes (JSON text), recentCutoff, localDay, reason, city, lastEnd,
//      interviewRestCutoff, tileIds (JSON text, or null), samePlaceCutoff,
//      restFrom (the first local day the rest rules read, or null to read none: every reason but daily),
//      usageDay (the UTC date of the neuron count) }
// Returns { counts, candidates, likedKinds (a Set of kinds),
//   recentPlaces: [{ venue_id, place_name }], lastServedKind (a kind, or null),
//   goBig: { joinedAt, lastBigAt } (UTC text or null each), or null when the person has no row,
//   activeEmbeddingVersion (text, or null when no vectors are active),
//   restRows (REST_SQL's rows), dislikeRows (DISLIKES_SQL's rows), neuronsToday (a number),
//   yesPriceRows (YES_PRICES_SQL's rows) }.
export async function readCandidates(db, p) {
  const shared = [
    p.now, p.budgetCents, p.company, p.personId, p.freeTimes, p.recentCutoff, p.localDay, p.reason, p.city, p.lastEnd,
    p.interviewRestCutoff, p.tileIds ?? null,
  ];
  const restPerson = p.restFrom ? p.personId : null;
  const [main, liked, goBig, settings, places, lastKind, rest, dislikes, neurons, yesPriceRows] = await db.batch([
    db.prepare(CANDIDATES_SQL).bind(...shared),
    db.prepare(LIKED_KINDS_SQL).bind(p.personId),
    db.prepare(GO_BIG_SQL).bind(p.personId),
    db.prepare(SETTINGS_SQL),
    db.prepare(RECENT_PLACES_SQL).bind(p.personId, p.samePlaceCutoff, p.now),
    db.prepare(LAST_SERVED_KIND_SQL).bind(p.personId),
    db.prepare(REST_SQL).bind(restPerson, p.restFrom ?? null),
    db.prepare(DISLIKES_SQL).bind(p.personId),
    db.prepare(NEURONS_SQL).bind(p.usageDay ?? p.now.slice(0, 10)),
    db.prepare(YES_PRICES_SQL).bind(p.personId),
  ]);
  const counts = [];
  const candidates = [];
  for (const row of main.results) {
    if (row.count_n !== null) counts.push({ removed_by: row.count_label, n: row.count_n });
    else candidates.push(row);
  }
  const person = goBig.results[0];
  return {
    counts,
    candidates,
    likedKinds: new Set(liked.results.map((r) => r.kind)),
    goBig: person ? { joinedAt: person.joined_at, lastBigAt: person.last_big_at } : null,
    activeEmbeddingVersion: settings.results[0]?.active_embedding_version ?? null,
    recentPlaces: places.results,
    lastServedKind: lastKind.results[0]?.kind ?? null,
    restRows: rest.results,
    dislikeRows: dislikes.results,
    neuronsToday: Number(neurons.results[0]?.used ?? 0) || 0,
    yesPriceRows: yesPriceRows.results,
  };
}
