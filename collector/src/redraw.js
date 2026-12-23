// When a drawn card is drawn again. A collected card shows a title, a place, dates, a price, a length and an age limit,
// so it is old as soon as one of them reads differently. SHOWN gives, in SQL, one text for everything a card shows of
// an activity at a moment. Two moments with the same text give the same card.
//   A write to stored activities (golive.js, repeats.js) reads the text before (readShown) and clears the cards whose
//   text changed, in the batch that makes the change (clearChanged).
//   The timers clear the cards whose text changed because a session ended (clearEnded).
// A cleared card has kv_key NULL and a new updated_at, and the 00:30 timer sends its card job (timer.js). An activity
// with no session left to attend keeps its card, because no pick can use it and the clean-up drops it (cleanup.js).
import { LENGTH_MAX_MINUTES } from '../../worker/scripts/cards/card-facts.mjs';
import { utcText } from './util.js';

// A session a pick can still use at a moment. A day session ends with its UTC day, as in the clean-up.
export const COMING = (s, moment) => `${s}.is_past = 0 AND coalesce(${s}.status, 'live') IN ('live', 'rescheduled')
  AND coalesce(${s}.ends_at, ${s}.starts_at, ${s}.start_on || 'T23:59:59Z') >= ${moment}`;

// The place a card shows: the place name, else the first part of the address.
export const PLACE_SHOWN = `coalesce(nullif(trim(a.place_name), ''), trim(substr(a.address, 1, instr(a.address || ',', ',') - 1)))`;

// The price text as cardCost reads it (worker/scripts/cards/card-facts.mjs): true when it gives a range or a starting price.
const WORDS = `(' ' || lower(coalesce(a.price_text, '')) || ' ')`;
const WORD = (w) => `${WORDS} GLOB '*[^a-z0-9_]${w}[^a-z0-9_]*'`;
const TIGHT = `replace(replace(${WORDS}, ' ', ''), char(160), '')`;
const FROM = `(${WORD('from')} OR ${WORD('to')} OR ${WORD('up')} OR instr(${WORDS}, '+') > 0 OR instr(${WORDS}, '–') > 0
  OR ${TIGHT} GLOB '*[0-9]-[0-9]*' OR ${TIGHT} GLOB '*[0-9]-$[0-9]*')`;
// From 10 units up a card shows whole units.
const COST = `CASE WHEN a.price_amount > 0 THEN CASE WHEN a.price_amount >= 1000 THEN CAST(round(a.price_amount / 100.0) AS INTEGER) * 100
  ELSE a.price_amount END || CASE WHEN ${FROM} THEN '+' ELSE '' END ELSE a.price_amount END`;
const MINUTES = `((unixepoch(s.ends_at) - unixepoch(s.starts_at) + 30) / 60)`;
const START = 'coalesce(s.starts_at, s.start_on)';
const ONE_LENGTH = `count(DISTINCT ${MINUTES}) = 1 AND count(s.ends_at) = count(*)`;
const ONE_END = `count(DISTINCT s.ends_at) = 1 AND count(s.ends_at) = count(*)`;
const WHEN = `CASE WHEN count(DISTINCT ${START}) > 1 THEN 'several'
  ELSE min(${START}) || CASE WHEN a.fixed_start = 0 AND ${ONE_END} THEN ' ' || min(s.ends_at) ELSE '' END END`;
// From two hours up a card shows half hours.
const TIME = `CASE WHEN a.duration_min_minutes > 0 THEN a.duration_min_minutes || '-' || coalesce(a.duration_max_minutes, '')
  WHEN a.fixed_start IS NOT 0 AND ${ONE_LENGTH} AND min(${MINUTES}) BETWEEN 1 AND ${LENGTH_MAX_MINUTES}
    THEN CASE WHEN min(${MINUTES}) >= 120 THEN (min(${MINUTES}) + 15) / 30 * 30 ELSE min(${MINUTES}) END END`;

// What a card shows of an activity at a moment, as one JSON text, or NULL when it has no session to attend.
// activity and moment: SQL expressions.
export const SHOWN = (activity, moment) => `(SELECT json_array(a.title, ${PLACE_SHOWN}, ${COST},
    CASE WHEN a.min_age > 0 THEN a.min_age || CASE WHEN a.id_required = 1 THEN ' ID' ELSE '' END END, ${WHEN}, ${TIME})
  FROM activities a JOIN sessions s ON s.activity_id = a.id
  WHERE a.id = ${activity} AND ${COMING('s', moment)} GROUP BY a.id)`;

// What the drawn and waiting cards of some activities show before a change, for clearChanged: one JSON text of
// { activity id: { k: the KV key, s: what the card shows } }. ids: a query of activity ids. Each card counts as it was
// when its row last changed, so a session that ended since then counts as a change.
export async function readShown(db, ids, ...params) {
  const row = await db.first(
    `SELECT json_group_object(CAST(c.activity_id AS TEXT), json_object('k', c.kv_key, 's', ${SHOWN('c.activity_id', 'c.updated_at')} || '')) AS shown
     FROM collector_cards c WHERE c.activity_id IN (${ids})`, ...params,
  );
  return row?.shown ?? '{}';
}

// The last step of the batch that changes the activities: one statement that clears the cards that no longer read as
// before and returns their activity ids (for dropCleared). A card not drawn yet gets a new updated_at too, so a job
// that is drawing the old facts does not store them (cards.js).
export const clearChanged = (shown, nowMs) => [
  `UPDATE collector_cards SET kv_key = NULL, bytes = NULL, updated_at = ?2 FROM json_each(?1) b
   WHERE collector_cards.activity_id = CAST(b.key AS INTEGER) AND ${SHOWN('collector_cards.activity_id', '?2')} IS NOT NULL
     AND json_extract(b.value, '$.s') IS NOT ${SHOWN('collector_cards.activity_id', '?2')}
   RETURNING activity_id`,
  shown, utcText(nowMs),
];

// Deletes the KV cards that clearChanged cleared. rows: what it returned.
export async function dropCleared(deps, shown, rows) {
  if (rows.length === 0) return;
  const before = JSON.parse(shown);
  await dropCards(deps, rows.map((r) => ({ kv_key: before[r.activity_id]?.k })));
}

// The queries of clearEnded.
export const ENDED_QUERIES = 2;

// Deletes drawn cards that no row names any more, within the KV delete cap. rows: [{ kv_key }].
export async function dropCards({ cards, usage }, rows) {
  for (const { kv_key: key } of rows) {
    if (!key) continue;
    if (!cards || !usage.has('kv_deletes', 1)) return;
    await cards.delete(key);
    usage.add('kv_deletes', 1);
  }
}

// Clears the drawn cards that read differently since they were drawn because a session ended: a card with the date
// that passed, or "Several dates" with one date left. Run it before sessions are marked past. Returns their number.
export async function clearEnded(deps) {
  const now = utcText(deps.nowMs);
  const id = 'collector_cards.activity_id';
  const ended = `kv_key IS NOT NULL
    AND EXISTS (SELECT 1 FROM sessions s WHERE s.activity_id = ${id} AND ${COMING('s', 'collector_cards.updated_at')} AND NOT (${COMING('s', '?1')}))
    AND ${SHOWN(id, '?1')} IS NOT NULL AND ${SHOWN(id, 'collector_cards.updated_at')} IS NOT ${SHOWN(id, '?1')}`;
  const [old] = await deps.db.batch([
    [`SELECT kv_key FROM collector_cards WHERE ${ended}`, now],
    [`UPDATE collector_cards SET kv_key = NULL, bytes = NULL, updated_at = ?1 WHERE ${ended}`, now],
  ]);
  await dropCards(deps, old);
  return old.length;
}
