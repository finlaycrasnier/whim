// The daily clean-up (collector plan, sections 5 and 6), all set statements in D1, so the Worker's CPU does no work
// per row:
// - the card of an activity whose shown date has passed is cleared, so it is drawn again (redraw.js);
// - passed sessions are marked past (nothing is deleted; the schema forbids it);
// - the KV card and card row of an activity with no coming session, or of a copy merged into another activity, are
//   deleted, within the KV delete cap;
// - a model job left open whose record no longer waits is closed;
// - finished jobs older than 7 days, staged rows that went live or merged, and kept pages of old runs are deleted;
// - the hold-back rule sets or clears activities.held_on.
import { SOURCES } from './sources.js';
import { SEEN_DAYS } from './pages.js';
import { localDate, utcText } from './util.js';
import { AREA_LIST } from './areas.js';
import { JOB_LIFE_MS } from './repeats.js';
import { clearEnded } from './redraw.js';

const DAY_MS = 86400000;
export const JOB_KEEP_DAYS = 7;
export const FAILED_KEEP_DAYS = 30;

// A source reads well when its last passed run is within this many days: twice its cadence, at least 3.
export const readsWellDays = (source) => Math.max(3, 2 * source.every);
// An item counts as stale when it was last seen longer ago than this: twice its source's cadence plus 2 days (the
// items table is written again at most every 2 days when nothing changed), at least 4. A source with item pages also
// skips an item page read in the last SEEN_DAYS days, so its items can go that long unseen, plus a missed run and 2 days' margin.
export const staleDays = (source) => Math.max(4, 2 * source.every + 2, source.itemParser ? SEEN_DAYS + source.every + 2 : 0);

// The hold-back rule (collector plan, section 6, as Finlay set it): an activity whose owning item is stale is held
// back only while at least one other source of the same city still reads well. When no source of a city reads well
// (the collector has stopped reading it), every hold on that city's sources' records is cleared, so records stay live
// until their dates pass. Each city is judged apart, so a London outage never holds or frees San Francisco's records.
// Returns { readingWell, held, cleared }, readingWell over every city.
export async function holdBack(deps) {
  const { db, nowMs } = deps;
  const rows = await db.all('SELECT id, last_good_at FROM collector_sources');
  const byId = new Map(SOURCES.map((s) => [s.id, s]));
  const well = rows.filter((r) => {
    const s = byId.get(r.id);
    return s && r.last_good_at && Date.parse(r.last_good_at) >= nowMs - readsWellDays(s) * DAY_MS;
  });
  const readingWell = well.length;
  const wellCities = new Set(well.map((r) => byId.get(r.id).city));
  // The sources whose city still has a source that reads well: only their records can be held.
  const live = JSON.stringify(SOURCES.filter((s) => wellCities.has(s.city)).map((s) => s.id));
  const cutoffs = JSON.stringify(Object.fromEntries(SOURCES.map((s) => [s.id, utcText(nowMs - staleDays(s) * DAY_MS)])));
  const dates = JSON.stringify(Object.fromEntries(AREA_LIST.map((a) => [a.key, localDate(nowMs, a.timeZone)])));
  const fresh = `CASE WHEN ci.last_seen_at >= json_extract(?1, '$."' || ci.source_id || '"') THEN 1 ELSE 0 END`;
  // Only the item that owns an activity can hold it back. For a recurring source (each night is its own page, merged
  // into the first), items of the owner's own source keep it live too; on any other source, such as an open listing
  // site where anyone can post a near-copy, only the owning item counts. An item merged from another source (a
  // hand-made record's, or another source's) never does: a listing of one night of a weekly activity ends without
  // hiding the activity, nobody can hide a record by deleting a copy they posted, and nobody can keep a record live
  // by keeping a copy up. An activity with no owning item is never held.
  const recurring = JSON.stringify(SOURCES.filter((s) => s.recurring === true).map((s) => s.id));
  const staleOwned = `SELECT o.activity_id FROM collector_items o JOIN collector_items ci ON ci.activity_id = o.activity_id AND ci.source_id = o.source_id
           AND (ci.item_key = o.item_key OR o.source_id IN (SELECT value FROM json_each(?3)))
         WHERE o.activity_id IS NOT NULL AND o.owner = 1 AND o.source_id IN (SELECT value FROM json_each(?2))
         GROUP BY o.activity_id HAVING sum(${fresh}) = 0`;
  const [held, cleared] = await db.batchCount([
    [
      `UPDATE activities SET held_on = coalesce(json_extract(?4, '$.' || city), ?5) WHERE held_on IS NULL AND merged_into_id IS NULL AND id IN (${staleOwned})`,
      cutoffs, live, recurring, dates, localDate(nowMs),
    ],
    [
      `UPDATE activities SET held_on = NULL WHERE held_on IS NOT NULL AND id NOT IN (${staleOwned})`,
      cutoffs, live, recurring,
    ],
  ]);
  return { readingWell, held, cleared };
}

// Deletes the KV cards of activities with no coming session and of merged copies. Returns the number deleted.
export async function dropOldCards(deps) {
  const { db, nowMs, usage, cards } = deps;
  const room = Math.min(100, Math.floor(usage.left('kv_deletes')));
  if (room <= 0) return 0;
  const now = utcText(nowMs);
  const old = await db.all(
    `SELECT c.activity_id, c.kv_key FROM collector_cards c
     WHERE NOT EXISTS (SELECT 1 FROM sessions s WHERE s.activity_id = c.activity_id AND s.is_past = 0
       AND coalesce(s.ends_at, s.starts_at, s.start_on || 'T23:59:59Z') >= ?1)
       OR EXISTS (SELECT 1 FROM activities a WHERE a.id = c.activity_id AND a.merged_into_id IS NOT NULL)
     LIMIT ?2`,
    now, room,
  );
  if (old.length === 0) return 0;
  for (const r of old) {
    if (r.kv_key && cards) {
      await cards.delete(r.kv_key);
      usage.add('kv_deletes', 1);
    }
  }
  await db.run(`DELETE FROM collector_cards WHERE activity_id IN (SELECT value FROM json_each(?1))`, JSON.stringify(old.map((r) => r.activity_id)));
  return old.length;
}

// Every daily clean-up step. Returns the counts for the status line.
export async function cleanup(deps) {
  const { db, nowMs } = deps;
  const now = utcText(nowMs);
  const redraw = await clearEnded(deps);
  const [past, , jobs, failed, staged, pages] = await db.batchCount([
    [
      `UPDATE sessions SET is_past = 1 WHERE is_past = 0 AND coalesce(ends_at, starts_at, start_on || 'T23:59:59Z') < ?1`,
      now,
    ],
    // The model slice sends the open jobs of ready records again (timer.js). Any other open model job has nothing to do.
    [`UPDATE collector_jobs SET state = 'skipped', note = 'the record no longer waits', finished_at = ?1
      WHERE step = 'model' AND run_id IS NULL AND (state = 'waiting' OR (state = 'sent' AND sent_at < ?2))
        AND NOT EXISTS (SELECT 1 FROM collector_staging st WHERE st.id = CAST(collector_jobs.target AS INTEGER) AND st.state IN ('staged', 'ready'))`,
      now, utcText(nowMs - JOB_LIFE_MS)],
    [`DELETE FROM collector_jobs WHERE state IN ('done', 'skipped', 'failed') AND created_at < ?1`, utcText(nowMs - JOB_KEEP_DAYS * DAY_MS)],
    [`DELETE FROM collector_failed_jobs WHERE failed_at < ?1`, utcText(nowMs - FAILED_KEEP_DAYS * DAY_MS)],
    [`DELETE FROM collector_staging WHERE state IN ('live', 'merged') AND updated_at < ?1`, utcText(nowMs - JOB_KEEP_DAYS * DAY_MS)],
    [`DELETE FROM collector_pages WHERE fetched_at < ?1`, utcText(nowMs - 2 * DAY_MS)],
  ]);
  const cards = await dropOldCards(deps);
  const hold = await holdBack(deps);
  return { past, jobs, failed, staged, pages, redraw, cards, ...hold };
}
