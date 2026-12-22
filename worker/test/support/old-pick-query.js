// The pick query as it was before migration 0008 (src/matching/query.js on 13 December 2026), kept only so
// test/matching/pick-query.test.js can show the new query gives the same picks. Do not use it anywhere else.
// The text from ACTIVITY_COLUMNS to CANDIDATES_SQL is copied unchanged.

const ACTIVITY_COLUMNS = [
  'id', 'public_id', 'city', 'title', 'description', 'link', 'place_name', 'address', 'latitude', 'longitude',
  'kind', 'setting', 'after_dark', 'status', 'time_text', 'fixed_start', 'ends_on', 'hours_kind',
  'duration_min_minutes', 'duration_max_minutes', 'currency', 'price_amount', 'price_text', 'booking_required',
  'booking_lead_hours', 'booking_text', 'min_age', 'id_required', 'company', 'kit_or_skill', 'sentiment_mark',
  'normal_reach_minutes', 'normal_price_amount',
  // Read by the person filters and the must-know check (facts.js).
  'step_free', 'alcohol_centred',
  // Added on 14 December 2026 with the same_place filter, so the two queries return the same columns.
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
const SESSION_IN_FREE_TIME = `EXISTS (SELECT 1 FROM free f WHERE (s.starts_at >= f.s AND s.starts_at < f.e)
  OR (a.fixed_start = 0 AND s.ends_at > f.s AND s.starts_at < f.e)
  OR (s.starts_at IS NULL AND s.start_on BETWEEN date(f.s, '-1 day') AND date(f.e, '+1 day')))`;

const HAS_HOURS = "(a.hours_kind IS 'always_open' OR EXISTS (SELECT 1 FROM opening_hours h WHERE h.activity_id = a.id))";

// The venues of the tile activities. A NULL venue_id is left out, so tiles with no venue never match each other.
const SCORED = `WITH free (s, e) AS MATERIALIZED (SELECT json_extract(value, '$.s'), json_extract(value, '$.e') FROM json_each(?5)),
tile_venues (v) AS MATERIALIZED (
  SELECT DISTINCT t.venue_id FROM json_each(?12) j JOIN activities t ON t.public_id = j.value WHERE t.venue_id IS NOT NULL),
scored AS MATERIALIZED (
  SELECT a.id,
    CASE
      WHEN ifnull(trim(a.title), '') = '' OR ifnull(trim(a.place_name), '') = '' OR ifnull(trim(a.link), '') = ''
        OR a.latitude IS NULL
        OR (NOT ${HAS_HOURS} AND NOT EXISTS (SELECT 1 FROM sessions s WHERE s.activity_id = a.id)) THEN 'needed_facts'
      WHEN a.status IS NOT NULL AND a.status NOT IN ('live', 'rescheduled') THEN 'availability'
      WHEN ?2 IS NOT NULL AND a.price_amount > ?2 THEN 'cost'
      WHEN ?3 IS 'alone' AND a.company IS 'needs_company' THEN 'company'
      WHEN ?4 IS NOT NULL AND EXISTS (
        SELECT 1 FROM stated_no n
        WHERE n.person_id = ?4 AND (
          (n.target_type = 'activity' AND n.target_id = a.public_id)
          OR (n.target_type = 'kind' AND n.target_id IS a.kind)
          OR (n.target_type = 'genre' AND n.target_id IS a.genre)
          OR (n.target_type = 'venue' AND n.target_id IS a.venue_id)
          OR (n.target_type = 'alcohol' AND a.alcohol_centred IS 1))) THEN 'stated_no'
      WHEN ?4 IS NOT NULL AND EXISTS (
        SELECT 1 FROM interview_choices c WHERE c.person_id = ?4 AND c.activity_id = a.id AND c.answer = 'would_not_do') THEN 'would_not_do'
      WHEN ?4 IS NOT NULL AND EXISTS (
        SELECT 1 FROM interview_choices c WHERE c.person_id = ?4 AND c.activity_id = a.id AND c.shown_at >= ?11) THEN 'interview_rest'
      WHEN ?12 IS NOT NULL AND (
        a.public_id IN (SELECT value FROM json_each(?12)) OR a.venue_id IN (SELECT v FROM tile_venues)) THEN 'tile_venue'
      WHEN ?4 IS NOT NULL AND EXISTS (
        SELECT 1 FROM recommendations r
        WHERE r.person_id = ?4 AND r.activity_id = a.id
          AND ((r.state IN ('waiting', 'served', 'expired') AND r.created_at >= ?6) OR (r.state = 'dropped' AND r.local_day = ?7))
          AND NOT (?8 = 'asked' AND r.reason = 'daily' AND r.local_day = ?7 AND r.state = 'waiting')) THEN 'recent_pick'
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

// The name a column has in the result: "s.id AS session_id" is session_id, "a.title" is title.
const columnName = (c) => (c.includes(' AS ') ? c.split(' AS ')[1] : c.split('.')[1]);

// One statement gives two kinds of row, so the labels are worked out once:
// - a count row per label (count_n is set; a NULL label counts what passed), and
// - a candidate row per session of a passing activity that can fall in a free time. An activity with opening
//   hours and no such session gets one row with the session columns NULL.
const CANDIDATES_SQL = `${SCORED}
SELECT removed_by AS count_label, count(*) AS count_n, ${CANDIDATE_COLUMNS.map((c) => `NULL AS ${columnName(c)}`).join(', ')}
FROM scored GROUP BY removed_by
UNION ALL
SELECT NULL, NULL, ${CANDIDATE_COLUMNS.join(', ')}
FROM scored k
JOIN activities a ON a.id = k.id
LEFT JOIN sessions s ON s.activity_id = a.id AND ${SESSION_OK} AND ${SESSION_NOT_OVER} AND ${SESSION_IN_FREE_TIME}
WHERE k.removed_by IS NULL`;

export const OLD_CANDIDATES_SQL = CANDIDATES_SQL;
