// The set statements that tidy the queue of ready records and the stored activities before a model slice (timer.js).
// Each step is one statement, or one batch, whatever the number of records, because D1 allows 50 queries an
// invocation (db.js). Each step has a budget of rows written, so a first night with a long queue stays inside the
// day's cap (CATCH_UP in timer.js).
//   joinRepeats   a ready record of a recurring source joins the stored activity with its title and place
//   retireUnusable  a ready record with no usable coming session is skipped
//   mergeRepeats  stored copies of one recurring event become one activity
//   MODEL_QUEUE_SQL  the records a model slice may pick
import { SOURCES, rankOf } from './sources.js';
import { AREA_LIST, areaOf } from './areas.js';
import { SHOWN, clearChanged, dropCleared } from './redraw.js';
import { localDate, utcText } from './util.js';

// The reason of a record that waited with no session left to attend. A changed record comes back (pages.js).
export const NO_USABLE_SESSION = 'no usable coming session';
// A queue message older than this has expired (24 hours), so its job counts as not sent.
export const JOB_LIFE_MS = 23 * 3600000;

// What each set statement needs to know of a source, as one JSON value: { source id: { city, day, area, rec, curated } }.
// day: today's date in the source's city. area: the city's name, which some sources give as an address. rec: 1 for a
// recurring source. curated: 1 for a source of rank 1 or more, where not everyone can post.
export function sourceFacts(nowMs) {
  const days = new Map(AREA_LIST.map((a) => [a.key, localDate(nowMs, a.timeZone)]));
  return JSON.stringify(Object.fromEntries(SOURCES.map((s) => [s.id, {
    city: s.city, day: days.get(s.city), area: areaOf(s).name, rec: s.recurring === true ? 1 : 0, curated: rankOf(s.id) >= 1 ? 1 : 0,
  }])));
}
// One fact of a row's source. ?1 is always sourceFacts, in every statement here and in golive.js applyUpdates. It is
// read by path and not through json_each, whose rows D1 would count for each record.
export const sourceFact = (row, field) => `json_extract(?1, '$."' || ${row}.source_id || '".${field}')`;

const START = "json_extract(j.value, '$.start')";
const DAY = "json_extract(j.value, '$.day')";
// The start of a record whose only usable session is under way: after every real date.
const UNDER_WAY = '9999-12-31T00:00:00Z';
// A session that is not over (?2 is now). A day session counts until its day ends where the source is.
const NOT_OVER = (row) => `CASE WHEN ${START} IS NULL THEN ${DAY} >= coalesce(${sourceFact(row, 'day')}, substr(?2, 1, 10))
  ELSE coalesce(json_extract(j.value, '$.end'), ${START}) > ?2 END`;
// The soonest start of a record's usable sessions (not over, and neither cancelled, sold out nor postponed), or NULL.
const NEXT_USABLE = (row) => `(SELECT min(CASE WHEN ${START} IS NULL THEN ${DAY} || 'T23:59:59Z' WHEN ${START} >= ?2 THEN ${START} ELSE '${UNDER_WAY}' END)
  FROM json_each(${row}.record, '$.sessions') j
  WHERE coalesce(json_extract(j.value, '$.status'), 'live') IN ('live', 'rescheduled') AND ${NOT_OVER(row)})`;

const TITLE = (row) => `nullif(lower(json_extract(${row}.record, '$.title')), '')`;
const PLACE = (row) => `nullif(lower(json_extract(${row}.record, '$.place.name')), '')`;
// The open model job of a staged row. The partial index collector_jobs_open serves it.
const OPEN_JOB = `j.step = 'model' AND j.target = CAST(st.id AS TEXT) AND j.run_id IS NULL AND j.state IN ('waiting', 'sent')`;

// The stored activities at the places of some keys (a CTE or query with the columns p, a place name in small
// letters, and city), each with the source of its owning item. Each place is read once, through the index
// activities_place_city, so the cost follows the places in the queue and not the records. usable: a hand-made
// activity that is over or called off takes no new dates.
const STORED = (keys) => `stored AS MATERIALIZED (
    SELECT a.id, lower(a.title) AS t, k.p, k.city,
      (SELECT o.source_id FROM collector_items o WHERE o.activity_id = a.id AND o.owner = 1) AS owner,
      (a.status IS NULL OR a.status IN ('live', 'rescheduled')) AS usable
    FROM (SELECT DISTINCT p, city FROM ${keys}) k CROSS JOIN activities a ON lower(a.place_name) = k.p AND a.city = k.city
    WHERE a.merged_into_id IS NULL)`;
// The stored activity s that a queued record q repeats: the source's own, or a hand-made one (no owning item).
const REPEATS = `s.t = q.t AND s.p = q.p AND s.city = q.city AND (s.owner = q.source_id OR (s.owner IS NULL AND s.usable = 1))`;

// Ready records of recurring sources join the stored activity with the same title and place name (small and capital
// letters count the same) in the source's city: the source's own activity first, else a hand-made one. This marks the
// record only. applyUpdates (golive.js), which runs next, adds its sessions and links its item as a non-owner. A
// record whose coming date is cancelled or sold out joins too, so the date shows as such on the activity; a record
// whose dates are over does not. A record whose model job is on its way is left alone. rows: the budget of rows
// written, at 6 a record and 4 a session. Returns the number of records.
export async function joinRepeats(deps, rows) {
  const { db, nowMs } = deps;
  const [n] = await db.batchCount([[
    `UPDATE collector_staging SET activity_id = m.activity_id, reason = 'joins activity ' || m.activity_id
     FROM (
       WITH q AS MATERIALIZED (
         SELECT st.id, st.source_id, ${TITLE('st')} AS t, ${PLACE('st')} AS p, ${sourceFact('st', 'city')} AS city,
           json_array_length(st.record, '$.sessions') AS n
         FROM collector_staging st
         WHERE st.state = 'ready' AND st.activity_id IS NULL AND ${sourceFact('st', 'rec')} = 1
           AND EXISTS (SELECT 1 FROM json_each(st.record, '$.sessions') j WHERE ${NOT_OVER('st')})
           AND NOT EXISTS (SELECT 1 FROM collector_jobs j WHERE ${OPEN_JOB} AND j.state = 'sent' AND j.sent_at >= ?3)),
       ${STORED('q')},
       pairs AS (
         SELECT q.id, q.n, s.id AS activity_id, row_number() OVER (PARTITION BY q.id ORDER BY s.owner IS NULL, s.id) AS choice
         FROM q JOIN stored s ON ${REPEATS})
       SELECT id, activity_id FROM (SELECT id, activity_id, sum(6 + 4 * n) OVER (ORDER BY id) AS cost FROM pairs WHERE choice = 1)
       WHERE cost <= ?4
     ) m WHERE collector_staging.id = m.id`,
    sourceFacts(nowMs), utcText(nowMs), utcText(nowMs - JOB_LIFE_MS), rows,
  ]]);
  return n;
}

// Skips ready records with no usable coming session: every date is over, cancelled, sold out or postponed. They would
// take a model job and end as skipped. A record of a stored activity is left to applyUpdates. rows: the budget of rows
// written, at 2 a record; the slice passes over the records left for another night. Returns the number of records.
export async function retireUnusable(deps, rows) {
  const { db, nowMs } = deps;
  const [n] = await db.batchCount([[
    `UPDATE collector_staging SET state = 'skipped', reason = ?3, updated_at = ?2
     WHERE id IN (SELECT st.id FROM collector_staging st WHERE st.state = 'ready' AND st.activity_id IS NULL AND ${NEXT_USABLE('st')} IS NULL LIMIT ?4)`,
    sourceFacts(nowMs), utcText(nowMs), NO_USABLE_SESSION, Math.floor(rows / 2),
  ]]);
  return n;
}

// The records a model slice may pick, at most ?5 a city, in the order they go: the soonest usable start first, then
// the events that start within 24 hours (before ?4: they may be over before anyone hears of them), then those under
// way. Left out: records with no usable session, records that repeat a stored activity (joinRepeats takes them when
// its budget allows), and records whose job is on its way (sent after ?3). Records of a recurring source with one title
// and place give one pick, in the same order, so a daily event with later dates does not wait behind the others; the rest join
// its activity on the next pass. While one of them has a job on its way, none is picked. in_flight: the model jobs on
// their way, whose neurons are not counted yet.
export const MODEL_QUEUE_SQL = `
  WITH q AS MATERIALIZED (
    SELECT st.id, st.source_id, st.updated_at, ${TITLE('st')} AS t, ${PLACE('st')} AS p, ${sourceFact('st', 'city')} AS city,
      ${sourceFact('st', 'rec')} AS rec, ${NEXT_USABLE('st')} AS coming, j.id AS job_id,
      coalesce(j.state = 'sent' AND j.sent_at >= ?3, 0) AS flying
    FROM collector_staging st LEFT JOIN collector_jobs j ON ${OPEN_JOB}
    WHERE st.state = 'ready' AND st.activity_id IS NULL),
  ${STORED('q WHERE rec = 1 AND p IS NOT NULL')},
  ranked AS (
    SELECT q.*, CASE WHEN coming = '${UNDER_WAY}' THEN 2 WHEN coming < ?4 THEN 1 ELSE 0 END AS late
    FROM q WHERE coming IS NOT NULL AND city IS NOT NULL
      AND NOT (rec = 1 AND EXISTS (SELECT 1 FROM stored s WHERE ${REPEATS}))),
  firsts AS (
    SELECT *, row_number() OVER (PARTITION BY source_id, CASE WHEN rec = 1 AND p IS NOT NULL THEN coalesce(t, id) ELSE id END, p ORDER BY flying DESC, late, coming, id) AS twin FROM ranked),
  picks AS (
    SELECT *, row_number() OVER (PARTITION BY city ORDER BY late, coming, updated_at, id) AS place FROM firsts WHERE twin = 1 AND flying = 0)
  SELECT CAST(id AS TEXT) AS target, source_id, city, job_id,
    (SELECT count(*) FROM collector_jobs WHERE state = 'sent' AND step = 'model' AND sent_at >= ?3) AS in_flight
  FROM picks WHERE place <= ?5 ORDER BY city, place`;

// The status of activities from their coming sessions, as one UPDATE: live while any date can be attended, else sold
// out, else postponed, else cancelled. So one called-off date never takes a repeating event down. ids: a query of
// activity ids; now: the parameter that holds the moment. Left as they are: an activity with no coming session, one
// marked ended, and one with opening hours, which can be visited without a session.
export const statusFromSessions = (ids, now) => `UPDATE activities SET status = n.status
  FROM (
    SELECT s.activity_id AS id, CASE
        WHEN sum(coalesce(s.status, 'live') IN ('live', 'rescheduled')) > 0 THEN 'live'
        WHEN sum(s.status = 'sold_out') > 0 THEN 'sold_out'
        WHEN sum(s.status = 'postponed') > 0 THEN 'postponed'
        ELSE 'cancelled' END AS status
    FROM sessions s
    WHERE s.activity_id IN (${ids}) AND s.is_past = 0 AND coalesce(s.ends_at, s.starts_at, s.start_on || 'T23:59:59Z') >= ${now}
    GROUP BY s.activity_id
  ) n
  WHERE activities.id = n.id AND activities.merged_into_id IS NULL AND activities.status IS NOT 'ended'
    AND CASE WHEN activities.status IS NULL OR activities.status = 'rescheduled' THEN 'live' ELSE activities.status END <> n.status
    AND activities.hours_kind IS NOT 'always_open' AND NOT EXISTS (SELECT 1 FROM opening_hours h WHERE h.activity_id = activities.id)`;

// The queries of mergeRepeats: the read of the pairs, then one batch of seven statements.
export const MERGE_QUERIES = 8;

// Merges the copies of one recurring event that are already live: activities that items of one recurring source own,
// with the same title, place name and city. The kept one is a hand-made activity with that title, place and city when
// there is one, else a copy that was already recommended, else the oldest. A copy is never deleted: merged_into_id
// names the kept one, and matching leaves it out. Its sessions are copied, and its items and staged records point at
// the kept one as non-owners, so the one-owner index holds. A kept activity is never itself merged, and activities
// merged into a copy before now point at the kept one, so one step always leads to it. The search starts from the
// card rows, which are the collected activities with a coming session. A copy's card row goes here when no card was
// drawn, else with the next clean-up, which also deletes the drawn card (cleanup.js dropOldCards). The kept one's card is
// drawn again when the added dates change what it shows (redraw.js). rows: the budget of rows written, at 7 a copy and
// 4 a session. A second run finds nothing to do. Returns the number of copies merged.
export async function mergeRepeats(deps, rows) {
  const { db, nowMs } = deps;
  const pairs = await db.all(
    `WITH live AS MATERIALIZED (
       SELECT DISTINCT o.source_id, lower(a.title) AS t, lower(a.place_name) AS p, a.city
       FROM collector_cards c CROSS JOIN collector_items o ON o.activity_id = c.activity_id AND o.owner = 1
         CROSS JOIN activities a ON a.id = c.activity_id
       WHERE ${sourceFact('o', 'rec')} = 1 AND a.merged_into_id IS NULL AND a.title <> '' AND a.place_name <> ''),
     ${STORED('live')},
     same AS (
       SELECT s.id, s.owner, first_value(s.id) OVER (
           PARTITION BY q.source_id, q.t, q.p, q.city
           ORDER BY s.owner IS NOT NULL, NOT EXISTS (SELECT 1 FROM recommendations r WHERE r.activity_id = s.id), s.id) AS kept
       FROM live q JOIN stored s ON ${REPEATS}),
     costs AS (
       SELECT id, kept, sum(7 + 4 * (SELECT count(*) FROM sessions x WHERE x.activity_id = same.id)) OVER (ORDER BY kept, id) AS cost
       FROM same WHERE id <> kept AND owner IS NOT NULL)
     SELECT costs.id, costs.kept, c.kv_key, ${SHOWN('c.activity_id', 'c.updated_at')} || '' AS shown, c.activity_id IS NOT NULL AS carded
     FROM costs LEFT JOIN collector_cards c ON c.activity_id = costs.kept WHERE costs.cost <= ?2`,
    sourceFacts(nowMs), rows,
  );
  if (pairs.length === 0) return 0;
  const list = JSON.stringify(pairs.map(({ id, kept }) => ({ id, kept })));
  // The cards of the kept activities as they read before the merge (redraw.js readShown).
  const shown = JSON.stringify(Object.fromEntries(pairs.filter((r) => r.carded).map((r) => [r.kept, { k: r.kv_key, s: r.shown }])));
  // The kept activity of each copy, as one JSON value read by path: a json_each here would count rows for each record.
  const kept = JSON.stringify(Object.fromEntries(pairs.map((r) => [r.id, r.kept])));
  const copies = `(SELECT json_extract(value, '$.id') FROM json_each(?1))`;
  const keptOf = (id) => `json_extract(?2, '$."' || ${id} || '"')`;
  const results = await db.batch([
    [
      `INSERT INTO sessions (activity_id, starts_at, start_on, ends_at, for_group, status, is_past)
       SELECT json_extract(j.value, '$.kept'), s.starts_at, s.start_on, s.ends_at, s.for_group, s.status, s.is_past
       FROM json_each(?1) j CROSS JOIN sessions s ON s.activity_id = json_extract(j.value, '$.id') WHERE true
       ON CONFLICT DO NOTHING`,
      list,
    ],
    [`UPDATE collector_items SET activity_id = ${keptOf('activity_id')}, owner = 0 WHERE activity_id IN ${copies}`, list, kept],
    [`UPDATE collector_staging SET activity_id = ${keptOf('activity_id')}
      WHERE state IN ('staged', 'ready', 'live', 'merged') AND activity_id IN ${copies}`, list, kept],
    // The copies, and what was merged into one of them before.
    [`UPDATE activities SET merged_into_id = coalesce(${keptOf('id')}, ${keptOf('merged_into_id')})
      WHERE id IN ${copies} OR merged_into_id IN ${copies}`, list, kept],
    [`DELETE FROM collector_cards WHERE kv_key IS NULL AND activity_id IN ${copies}`, list],
    [statusFromSessions(`SELECT json_extract(value, '$.kept') FROM json_each(?1)`, '?2'), list, utcText(nowMs)],
    clearChanged(shown, nowMs),
  ]);
  await dropCleared(deps, shown, results.at(-1));
  return pairs.length;
}
