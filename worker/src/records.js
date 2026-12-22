// What the connector writes to the database (D1, binding DB): each request for a recommendation, each pick,
// each reply, each report of how an outing went, and each request for details. The design is "Storage" and
// "States of a recommendation" in planning/03-architecture.md, and the tables are in migrations/. Since the interview
// it also writes what the person and Muse tell Whim about the person ("Person data" and "Onboarding").
//
// Each function takes the D1 binding and plain values, and throws on any database error. mcp.js catches the
// error, logs it once and answers as it would without the database.
//
// Rules the code keeps:
// - Writes that belong together go in one batch, which succeeds or fails as a whole.
// - Every write that touches a recommendation names the person, so a person can never write to another
//   person's recommendation, whatever id they send.
// - A state change names the states it expects, so two calls at the same moment cannot both win.
// - Every value is bound. A list goes in as one JSON text that the statement reads with json_each, so each
//   statement binds a fixed number of values whatever the list's length.
// - A write that learning reads raises the person's input_counter in the same batch (design, "How it stays
//   correct" under "Learning from replies").

import { keptByPublicId, keptId, keptSessionId } from './merged.js';
import { NEVER_SUGGEST_PREFIX } from './matching/check.js';

// Whim's own person id (oauth.js) and the database's recommendation id. Both match the checks in the schema.
export const PERSON_ID_RE = /^u_[0-9a-f]{32}$/;
export const DB_RECOMMENDATION_ID_RE = /^r_[0-9a-f]{32}$/;

// The tool's values mapped to the schema's lists. A call with no reason counts as one the person asked for, and
// so does a first pick (design, "The first pick": Whim treats it as a recommendation the person asked for).
export const REQUEST_REASON = Object.freeze({ ask: 'asked', daily: 'daily', first: 'asked' });
export const REPLY_ANSWER = Object.freeze({ yes: 'yes', other: 'something_else', 'not-now': 'not_now' });

// An exact moment in the schema's format: UTC, whole seconds, ending in Z.
export const utcSeconds = (date) => date.toISOString().replace(/\.\d{3}Z$/, 'Z');

// The result_reason of a daily check that gets nothing because the day already had its unasked pick.
export const DAY_HELD = "the day's unasked pick was served, expired or held back by a check-in";

// The day's pick that a new request gets again instead of a new pick, as SQL that selects its id. Only a waiting
// pick is given again, and the batch has already expired a waiting pick whose send-by time has passed.
// - A daily check gets the day's unasked pick while it waits (design, step 8 of "The daily check"). The unique
//   index recommendations_one_unasked_a_day refuses a second one in any case.
// - A request the person made gets that pick only when it is the same activity.
//   "When the person asks while a recommendation waits" in the design: Whim then marks it served and stores
//   the time, price and travel of the new pick on it, so later answers show what the card showed. It stores the
//   activity too: a pick of a copy merged since moves to the kept activity, which owns the new session.
//   A request with no pick (activity NULL) never matches.
function reuseSql(reason, person, day, activityId) {
  const sameActivity = reason === 'daily' ? '' : ` AND ${keptId('activity_id')} = ${activityId}`;
  return `SELECT id FROM recommendations WHERE person_id = ${person} AND local_day = ${day} AND reason = 'daily' AND state = 'waiting'${sameActivity}`;
}

// How long a request the person made gets the same pick again when it comes back with the same inputs. Why:
// Muse sometimes calls twice for one question, and a second pick would be shut out for 30 days by the recent-pick
// rule although the person saw only one of the two.
export const SAME_ASK_SECONDS = 60;

// The result_reason of a repeat that gives back the pick of the same request made moments before.
export const SAME_ASK = 'the same request came again within 60 seconds';

// The pick that a request the person made gets again, as SQL that selects its id: the newest request of the person
// with reason 'asked', the same inputs JSON and a received_at no earlier than the cutoff, which ended in a pick
// still served. A request that served the day's waiting pick counts too: that pick has served_at set to the
// request's received_at. A repeat of this kind is never the source of another, so the 60 seconds count from the
// pick itself. Every value is bound: ?1 person, ?3 received_at, ?4 inputs, cutoff.
function sameAskSql(cutoff) {
  return `SELECT r.id FROM requests q
     JOIN recommendations r ON r.person_id = q.person_id
       AND (r.request_id = q.id OR (q.result = 'repeat' AND q.result_reason IS NULL
         AND r.reason = 'daily' AND r.local_day = q.local_day AND r.served_at = q.received_at))
     WHERE q.person_id = ?1 AND q.reason = 'asked' AND q.result IN ('pick', 'repeat') AND q.inputs = ?4
       AND q.received_at >= ${cutoff} AND q.received_at <= ?3 AND r.state = 'served'
     ORDER BY q.id DESC LIMIT 1`;
}

// True when a daily check gets nothing more that day (design, step 8 of "The daily check" and "One unasked
// message a day"): the day's unasked pick was served, or its send-by time passed with no report (expired), or it
// was dropped while a check-in came first. A plain drop frees the day for a fresh pick.
const dayHeldSql = (person, day) =>
  `EXISTS (SELECT 1 FROM recommendations WHERE person_id = ${person} AND local_day = ${day} AND reason = 'daily'
     AND (state IN ('served', 'expired') OR (state = 'dropped' AND check_in_first_for IS NOT NULL)))`;

// Waiting to expired: the send-by time has passed with no report (design, "States of a recommendation"). Whim
// keeps no timer, so each call that reads the states runs this first. It names the state it expects.
const expireSql = (db, personId, at) =>
  db
    .prepare(
      `UPDATE recommendations SET state = 'expired', expired_at = send_by_at
       WHERE person_id = ?1 AND state = 'waiting' AND send_by_at IS NOT NULL AND send_by_at <= ?2`,
    )
    .bind(personId, at);

// Records one call of get_activity_recommendation in one batch: the person (created on first use), the expiry of
// a waiting pick whose send-by time has passed, the request with the filter counts, and the pick, the reuse of the
// day's pick, or nothing.
// request: { personId, reason ('asked' or 'daily'), receivedAt, inputs (JSON text), localDay, timeZone,
//            filterCounts (JSON text), resultReason (why nothing was picked, or null),
//            draw ('chill', 'go_big', or null when no ranking ran), scoreValuesVersion (or null), pick,
//            homeCity (a city key to write to people.city while it is empty, or null),
//            agent (the agent's cleaned name, oauth.js agentName, or null) }
// pick: { activityId, sessionId, slotStartsAt, slotEndsAt, priceAmount, currency, travelMinutes, facts (JSON text),
//         score, bar, isBig (1, 0 or null), scoreParts (JSON text or null, with the model check's answer),
//         nextTen (JSON text or null: the next ten activities by score as [[activity id, score, check answer?]]),
//         sendByAt and bookingClosesAt (UTC text or null), checkInFirstFor (the id of the pick whose check-in comes
//         first, or null) } or null when matching found nothing.
// A repeat stores no draw and no version: the day's pick was made before, and nothing new was ranked.
// A request the person made with the same inputs as one that got a pick at most SAME_ASK_SECONDS before gets that
// pick again (a repeat with result_reason SAME_ASK) and stores no new recommendation. The check runs in the batch,
// so of two calls at the same moment only the first can pick.
// Returns { result: 'pick' | 'repeat', id } for the recommendation the answer shows, or { result: 'nothing', reason }.
export async function savePick(db, request) {
  const { personId, reason, receivedAt, inputs, localDay, timeZone, filterCounts, resultReason, pick } = request;
  const draw = request.draw ?? null;
  const version = request.scoreValuesVersion ?? null;
  const activityId = pick ? pick.activityId : null;
  const cutoff = utcSeconds(new Date(Date.parse(receivedAt) - SAME_ASK_SECONDS * 1000));
  const sameAsk = reason === 'asked' ? `EXISTS (${sameAskSql('?13')})` : '0';
  const reuse = reuseSql(reason, '?1', '?5', '?7');
  const repeat = `(${sameAsk} OR EXISTS (${reuse}))`;
  const held = reason === 'daily' ? dayHeldSql('?1', '?5') : '0';
  const statements = [
    db
      .prepare(
        `INSERT INTO people (id, city) VALUES (?1, ?2)
         ON CONFLICT (id) DO UPDATE SET city = excluded.city WHERE people.city IS NULL AND excluded.city IS NOT NULL`,
      )
      .bind(personId, request.homeCity ?? null),
    expireSql(db, personId, receivedAt),
    // The pick of the same request made moments before, read before this request is written.
    db.prepare(reason === 'asked' ? sameAskSql('?2') : 'SELECT NULL AS id WHERE 0').bind(
      ...(reason === 'asked' ? [personId, cutoff, receivedAt, inputs] : []),
    ),
    db
      .prepare(
        `INSERT INTO requests (person_id, reason, received_at, inputs, local_day, time_zone, filter_counts, result, result_reason,
           draw, score_values_version, agent)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?8,
           CASE WHEN ${repeat} THEN 'repeat' WHEN ${held} THEN 'nothing' WHEN ?7 IS NULL THEN 'nothing' ELSE 'pick' END,
           CASE WHEN ${sameAsk} THEN ?14 WHEN EXISTS (${reuse}) THEN NULL WHEN ${held} THEN ?12 WHEN ?7 IS NULL THEN ?9 END,
           CASE WHEN NOT ${repeat} THEN ?10 END,
           CASE WHEN NOT ${repeat} THEN ?11 END,
           ?15)
         RETURNING id, result, result_reason`,
      )
      .bind(personId, reason, receivedAt, inputs, localDay, timeZone, activityId, filterCounts, resultReason, draw, version, DAY_HELD, cutoff, SAME_ASK, request.agent ?? null),
  ];
  if (pick) {
    // The request just written is this person's newest: the batch runs as one transaction.
    statements.push(
      db
        .prepare(
          `INSERT INTO recommendations (request_id, person_id, reason, local_day, activity_id, session_id, slot_starts_at, slot_ends_at,
             price_amount, currency, travel_minutes, state, created_at, served_at, facts_shown, score, bar, is_big, score_parts,
             send_by_at, booking_closes_at, check_in_first_for, next_ten)
           SELECT r.id, r.person_id, r.reason, r.local_day, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, r.received_at, ?10, ?11, ?12, ?13, ?14, ?15,
             ?16, ?17, ?18, ?19
           FROM requests r
           WHERE r.id = (SELECT max(id) FROM requests WHERE person_id = ?1) AND r.result = 'pick'
           RETURNING id`,
        )
        // A daily pick waits for Muse to serve it. A pick the person asked for is served as Whim answers.
        .bind(
          personId,
          pick.activityId,
          pick.sessionId,
          pick.slotStartsAt,
          pick.slotEndsAt,
          pick.priceAmount,
          pick.priceAmount === null ? null : pick.currency,
          pick.travelMinutes,
          reason === 'daily' ? 'waiting' : 'served',
          reason === 'daily' ? null : receivedAt,
          pick.facts,
          pick.score ?? null,
          pick.bar ?? null,
          pick.isBig ?? null,
          pick.scoreParts ?? null,
          pick.sendByAt ?? null,
          pick.bookingClosesAt ?? null,
          pick.checkInFirstFor ?? null,
          pick.nextTen ?? null,
        ),
    );
    if (reason === 'asked') {
      statements.push(
        db
          .prepare(
            `UPDATE recommendations SET state = 'served', served_at = ?4, activity_id = ?3, session_id = ?5, slot_starts_at = ?6, slot_ends_at = ?7,
               price_amount = ?8, currency = ?9, travel_minutes = ?10, facts_shown = ?11
             WHERE id = (${reuseSql('asked', '?1', '?2', '?3')}) AND state = 'waiting'
               AND (SELECT result_reason FROM requests WHERE id = (SELECT max(id) FROM requests WHERE person_id = ?1)) IS NOT ?12`,
          )
          .bind(
            personId,
            localDay,
            activityId,
            receivedAt,
            pick.sessionId,
            pick.slotStartsAt,
            pick.slotEndsAt,
            pick.priceAmount,
            pick.priceAmount === null ? null : pick.currency,
            pick.travelMinutes,
            pick.facts,
            SAME_ASK,
          ),
      );
    }
  }
  statements.push(
    db
      .prepare(
        `SELECT id FROM recommendations
         WHERE person_id = ?1 AND local_day = ?2 AND reason = 'daily' AND state IN ('waiting', 'served', 'expired')`,
      )
      .bind(personId, localDay),
  );
  const out = await db.batch(statements);
  const { result, result_reason: why } = out[3].results[0];
  if (result === 'pick') {
    const row = out[4].results[0];
    if (!row) throw new Error('the pick row is missing');
    return { result: 'pick', id: row.id };
  }
  if (result === 'repeat' && why === SAME_ASK) {
    const row = out[2].results[0];
    if (!row) throw new Error('the repeated pick row is missing');
    return { result: 'repeat', id: row.id };
  }
  if (result === 'repeat') {
    const row = out[out.length - 1].results[0];
    if (!row) throw new Error('the reused pick row is missing');
    return { result: 'repeat', id: row.id };
  }
  return { result: 'nothing', reason: why };
}

// The stored pick that a request the person made would get again, read without writing anything: the pick of the
// same request made at most SAME_ASK_SECONDS before, or the day's waiting daily pick when it is the same activity
// (activityId, or null when matching found nothing) and its send-by time has not passed. The pick path uses it when
// D1 refuses writes (d1-limits.js) and savePick cannot run. Returns the recommendation id, or null.
export async function findRepeatPick(db, { personId, receivedAt, inputs, localDay, activityId }) {
  const cutoff = utcSeconds(new Date(Date.parse(receivedAt) - SAME_ASK_SECONDS * 1000));
  const row = await db
    .prepare(
      `SELECT coalesce((${sameAskSql('?2')}),
         (${reuseSql('asked', '?1', '?5', '?6')} AND (send_by_at IS NULL OR send_by_at > ?3) ORDER BY id LIMIT 1)) AS id`,
    )
    .bind(personId, cutoff, receivedAt, inputs, localDay, activityId)
    .first();
  return row ? row.id : null;
}

// One of this person's recommendations with what the answer needs to show it again: the activity columns the
// entry reads (ENTRY_COLUMNS in activity-entry.js), the activity id (for its session card), the chosen session
// and slot, and for a daily pick its send-by time, booking close and the time zone of its day. check_in_first_for
// names the pick whose check-in came first, and check_in_closed is 1 once that pick has an outcome or its yes no longer
// stands. The status columns (activity_status, activity_held_on, session_status, session_is_past) let the caller test
// that the activity can still be attended. A pick of a copy that was merged since reads as the kept activity (merged.js).
// Returns null when the id does not exist or belongs to another person. The two cases look the same to the caller.
export async function findRecommendation(db, personId, id, columns) {
  return db
    .prepare(
      `SELECT ${columns.map((c) => `a.${c}`).join(', ')}, a.id AS activity_id, r.session_id, r.slot_starts_at, r.slot_ends_at,
         s.starts_at AS session_starts_at, s.ends_at AS session_ends_at, s.start_on AS session_start_on,
         a.status AS activity_status, a.held_on AS activity_held_on, s.status AS session_status, s.is_past AS session_is_past,
         r.send_by_at, r.booking_closes_at, r.check_in_first_for, q.time_zone AS day_time_zone,
         EXISTS (SELECT 1 FROM outcomes o WHERE o.recommendation_id = r.check_in_first_for)
           OR NOT ${standingYesSql('r.check_in_first_for')} AS check_in_closed
       FROM recommendations r
       JOIN activities a ON a.id = ${keptId('r.activity_id')}
       JOIN requests q ON q.id = r.request_id
       LEFT JOIN sessions s ON s.id = ${keptSessionId('r.session_id', 'a.id')}
       WHERE r.id = ?1 AND r.person_id = ?2`,
    )
    .bind(id, personId)
    .first();
}

// The card row for an activity and the first of the session keys that has one (src/session-card.js lists the keys
// best first). keys goes in as one JSON text. Returns { path, hash, bytes, facts } or null. The table is the same for
// everyone, so the read names no person.
export async function readSessionCard(db, activityId, keys) {
  return db
    .prepare(
      `SELECT c.path, c.hash, c.bytes, c.facts
       FROM json_each(?2) k
       JOIN cards c ON c.activity_id = ?1 AND c.session_key = k.value
       ORDER BY k.key
       LIMIT 1`,
    )
    .bind(activityId, JSON.stringify(keys))
    .first();
}

// The collector's card of an activity (collector/, table collector_cards in 0006): the scene its kind and title
// select, and the key of its own card in the CARDS key-value store once the collector drew one. Returns
// { scene, kv_key } or null. Like readSessionCard, it names no person.
export async function readCollectedCard(db, activityId) {
  return db.prepare('SELECT scene, kv_key FROM collector_cards WHERE activity_id = ?1').bind(activityId).first();
}

// Raises the person's input counter in the batch of a write that learning reads (a reply, an outcome, a request
// for details), when the recommendation is the person's. The next pick then builds the person vector again
// (design, "How it stays correct" under "Learning from replies"). A repeat of the same reply raises it too, which
// costs one extra build and changes nothing.
const raiseCounter = (db, personId, id) =>
  db
    .prepare('UPDATE people SET input_counter = input_counter + 1 WHERE id = ?1 AND EXISTS (SELECT 1 FROM recommendations WHERE id = ?2 AND person_id = ?1)')
    .bind(personId, id);

// How long after an outing ends Whim still asks how it went. An older one reads as out of nowhere.
export const CHECK_IN_DAYS = 7;

// True while the person's yes to a pick stands: their newest reply to it is a yes. A later "not now" or "something
// else" takes it back. rec is SQL that gives the recommendation id.
const standingYesSql = (rec) =>
  `(SELECT y.answer FROM replies y WHERE y.recommendation_id = ${rec} ORDER BY y.replied_at DESC, y.id DESC LIMIT 1) IS 'yes'`;

// The check-in that comes before today's unasked pick, or null (design, "One unasked message a day"): the
// person's pick with a standing yes and no outcome, whose slot ended at or before now and at most CHECK_IN_DAYS days
// ago, and that no daily pick has yet been held back for. An outing that was cancelled or postponed is not asked
// about. The latest to end comes first. Why "held back for once": Muse asks once, so one check-in holds back at
// most one pick. Returns the id of that pick, or null.
export async function findDueCheckIn(db, personId, now) {
  const row = await db
    .prepare(
      `SELECT r.id FROM recommendations r
       JOIN activities a ON a.id = ${keptId('r.activity_id')}
       LEFT JOIN sessions s ON s.id = ${keptSessionId('r.session_id', 'a.id')}
       WHERE r.person_id = ?1 AND r.slot_ends_at IS NOT NULL AND r.slot_ends_at <= ?2 AND r.slot_ends_at >= ?3
         AND ${standingYesSql('r.id')}
         AND NOT EXISTS (SELECT 1 FROM outcomes o WHERE o.recommendation_id = r.id)
         AND NOT EXISTS (SELECT 1 FROM recommendations h WHERE h.check_in_first_for = r.id)
         AND ifnull(a.status, '') NOT IN ('cancelled', 'postponed') AND ifnull(s.status, '') NOT IN ('cancelled', 'postponed')
       ORDER BY r.slot_ends_at DESC, r.id
       LIMIT 1`,
    )
    .bind(personId, now, utcSeconds(new Date(Date.parse(now) - CHECK_IN_DAYS * 86_400_000)))
    .first();
  return row ? row.id : null;
}

// Records Muse's report on a pick, 'served' or 'dropped' (design, "The report" and "States of a recommendation"),
// as one write that names the state it expects: report IS NULL, so the first report wins and a later one changes
// nothing, and each state change below names the state it starts from.
// - served: waiting or expired becomes served. A late "served" still counts, and never reopens the day.
// - dropped: waiting becomes dropped while its send-by time is ahead. After the send-by time it becomes expired, so
//   the report is kept and the day stays held.
// - Served, dropped and withdrawn are final: the report is kept and the state stays.
// Returns { report, state } as stored after the write (the first report, which may differ from this one), or null
// when the id does not exist or belongs to another person.
export async function saveReport(db, { personId, id, report, at }) {
  const live = `state = 'waiting' AND (send_by_at IS NULL OR send_by_at > ?4)`;
  const out = await db.batch([
    db
      .prepare(
        `UPDATE recommendations SET
           report = ?3,
           reported_at = ?4,
           state = CASE
             WHEN ?3 = 'served' AND state IN ('waiting', 'expired') THEN 'served'
             WHEN ?3 = 'dropped' AND ${live} THEN 'dropped'
             WHEN ?3 = 'dropped' AND state = 'waiting' THEN 'expired'
             ELSE state END,
           served_at = CASE WHEN ?3 = 'served' AND state IN ('waiting', 'expired') THEN ?4 ELSE served_at END,
           dropped_at = CASE WHEN ?3 = 'dropped' AND ${live} THEN ?4 ELSE dropped_at END,
           expired_at = CASE WHEN ?3 = 'dropped' AND state = 'waiting' AND send_by_at <= ?4 THEN send_by_at ELSE expired_at END
         WHERE id = ?1 AND person_id = ?2 AND report IS NULL`,
      )
      .bind(id, personId, report, at),
    db.prepare('SELECT report, state FROM recommendations WHERE id = ?1 AND person_id = ?2').bind(id, personId),
  ]);
  return out[1].results[0] ?? null;
}

// Records a reply. A repeat of the same answer is stored once. An answer the person comes back to (yes, not now, then
// yes again) replaces its older row, so the newest row is always what they last said. A reply shows that Muse served the pick, so a
// waiting or expired pick becomes served. Served, dropped and withdrawn stay as they are.
// reply: { personId, id, answer (the schema's value), at }
export async function saveReply(db, { personId, id, answer, at }) {
  await db.batch([
    db
      .prepare(
        `DELETE FROM replies WHERE recommendation_id = ?1 AND person_id = ?2 AND answer = ?3 AND EXISTS (
           SELECT 1 FROM replies n WHERE n.recommendation_id = ?1 AND (n.replied_at, n.id) > (replies.replied_at, replies.id))`,
      )
      .bind(id, personId, answer),
    db
      .prepare(
        `INSERT INTO replies (recommendation_id, person_id, answer, replied_at)
         SELECT id, person_id, ?3, ?4 FROM recommendations WHERE id = ?1 AND person_id = ?2
         ON CONFLICT (recommendation_id, answer) DO NOTHING`,
      )
      .bind(id, personId, answer, at),
    db
      .prepare(
        `UPDATE recommendations SET state = 'served', served_at = ?3
         WHERE id = ?1 AND person_id = ?2 AND state IN ('waiting', 'expired')`,
      )
      .bind(id, personId, at),
    raiseCounter(db, personId, id),
  ]);
}

// How long after the person reports an outcome a call with no id still belongs to that pick (a rating sent second).
const SAME_FEEDBACK_MINUTES = 30;
// How long after an outing ends feedback with no id is taken to be about it.
const OPEN_OUTING_DAYS = 21;

// The pick that feedback sent with no recommendation id is about, in this order:
// 1. the pick whose outcome the person reported in the last SAME_FEEDBACK_MINUTES minutes, the latest report first;
// 2. a served pick with a standing yes whose slot ended in the last OPEN_OUTING_DAYS days and that has no outcome the
//    person stated, the latest to end first;
// 3. their most recent served pick.
// It names the person, so it can never return another person's pick. Returns its id, or null when there is none.
export async function findFeedbackPick(db, personId, now) {
  const ago = (ms) => utcSeconds(new Date(Date.parse(now) - ms));
  const justReported = `(SELECT max(o.reported_at) FROM outcomes o WHERE o.recommendation_id = r.id AND o.source = 'person' AND o.reported_at >= ?3)`;
  const row = await db
    .prepare(
      `SELECT r.id, ${justReported} AS just_reported,
         CASE WHEN r.slot_ends_at <= ?2 AND r.slot_ends_at >= ?4 AND ${standingYesSql('r.id')}
           AND NOT EXISTS (SELECT 1 FROM outcomes o WHERE o.recommendation_id = r.id AND ${confirmedOutcomeSql('o')})
         THEN r.slot_ends_at END AS open_since
       FROM recommendations r WHERE r.person_id = ?1 AND (r.state = 'served' OR ${justReported} IS NOT NULL)
       ORDER BY just_reported DESC NULLS LAST, open_since DESC NULLS LAST, r.served_at DESC, r.created_at DESC, r.id LIMIT 1`,
    )
    .bind(personId, now, ago(SAME_FEEDBACK_MINUTES * 60_000), ago(OPEN_OUTING_DAYS * 86_400_000))
    .first();
  return row ? row.id : null;
}

// Records how an outing went. Every report is a new row, and the newest counts.
// outcome: { personId, id, outcome ('went', 'did_not_go' or 'unknown'; or went, a boolean, as before), source
//            ('person' when the person said so, 'muse' when the agent inferred it; 'person' when left out),
//            again (boolean or undefined), reason, rating, liked, disliked, comment, at }
// Learning reads only an outcome the person stated as went or did not go (confirmedOutcomeSql).
export async function saveOutcome(db, o) {
  const text = (v) => (typeof v === 'string' && v !== '' ? v : null);
  const outcome = o.outcome ?? (o.went ? 'went' : 'did_not_go');
  const insert = db
    .prepare(
      `INSERT INTO outcomes (recommendation_id, person_id, outcome, source, would_go_again, reason, rating, liked, disliked, comment, reported_at)
       SELECT id, person_id, ?3, ?11, ?4, ?5, ?6, ?7, ?8, ?9, ?10 FROM recommendations WHERE id = ?1 AND person_id = ?2`,
    )
    .bind(
      o.id,
      o.personId,
      outcome,
      o.again === undefined ? null : o.again ? 1 : 0,
      text(o.reason),
      Number.isInteger(o.rating) ? o.rating : null,
      text(o.liked),
      text(o.disliked),
      text(o.comment),
      o.at,
      o.source ?? 'person',
    );
  await db.batch([insert, raiseCounter(db, o.personId, o.id)]);
}

// The SQL condition that an outcomes row (by its alias) is evidence of whether the person went: they said so
// themselves, and the answer is went or did not go. An unknown outcome, or one the agent only inferred, is kept and
// never counts as a visit (design, "Check-in after a yes": Whim uses what Muse reports and never depends on it).
export const confirmedOutcomeSql = (alias) => `${alias}.source = 'person' AND ${alias}.outcome IN ('went', 'did_not_go')`;

// The pick a follow-up ("cheaper" or "closer") refers to: the person's recommendation with this id, or with no id
// their latest served pick. It names the person, so it never returns another person's pick.
// Returns { activityId, city, priceAmount (minor units, or null), latitude, longitude } or null.
export async function readEarlierPick(db, personId, id) {
  const select = `SELECT a.id AS activity_id, r.price_amount, a.city, a.latitude, a.longitude
     FROM recommendations r JOIN activities a ON a.id = ${keptId('r.activity_id')}`;
  const row =
    id === null
      ? await db
          .prepare(`${select} WHERE r.person_id = ?1 AND r.state = 'served' ORDER BY r.served_at DESC, r.created_at DESC, r.id LIMIT 1`)
          .bind(personId)
          .first()
      : await db.prepare(`${select} WHERE r.id = ?2 AND r.person_id = ?1`).bind(personId, id).first();
  if (!row) return null;
  return { activityId: row.activity_id, city: row.city, priceAmount: row.price_amount, latitude: row.latitude, longitude: row.longitude };
}

// Records a request for details as a history row.
export async function saveDetailsRequest(db, { personId, id, at }) {
  await db.batch([
    db
      .prepare(
        `INSERT INTO history (person_id, at, kind, details)
         SELECT person_id, ?3, 'details_request', json_object('recommendation_id', id) FROM recommendations WHERE id = ?1 AND person_id = ?2`,
      )
      .bind(id, personId, at),
    raiseCounter(db, personId, id),
  ]);
}

// ---------- person data and the interview ----------

const ensurePerson = (db, personId) => db.prepare('INSERT INTO people (id) VALUES (?1) ON CONFLICT (id) DO NOTHING').bind(personId);

// Writes the rows of the tiles a picture shows, for the tiles whose activity the database holds. A row that is
// there already gets the new shown_at, so the interview rest counts from the latest hand-out or answer. tiles is JSON text: [{"picture", "position", "id" (the public id)}].
const ensureTileRows = (db, personId, at, tiles) =>
  db
    .prepare(
      `INSERT INTO interview_choices (person_id, picture, position, activity_id, shown_at)
       SELECT ?1, json_extract(j.value, '$.picture'), json_extract(j.value, '$.position'), a.id, ?2
       FROM json_each(?3) j JOIN activities a ON a.public_id = json_extract(j.value, '$.id')
       WHERE true
       ON CONFLICT (person_id, picture, activity_id) DO UPDATE SET shown_at = max(shown_at, excluded.shown_at)
       ON CONFLICT DO NOTHING`,
    )
    .bind(personId, at, tiles);

// How many of the tiles the database holds an activity for.
const countFoundTiles = (db, tiles) =>
  db
    .prepare(`SELECT count(*) AS n FROM json_each(?1) j JOIN activities a ON a.public_id = json_extract(j.value, '$.id')`)
    .bind(tiles);

// The words of the no for alcohol that a drinks: false with no quote writes.
const DRINKS_NO_QUOTE = 'Does not drink';

// True for a no for alcohol (stated_no n) that came from the person's own drinks: false and from no other words.
const FROM_DRINKS = `(n.target_type = 'alcohol' AND EXISTS (SELECT 1 FROM person_facts f
    WHERE f.person_id = n.person_id AND f.name = 'drinks' AND f.source = 'person' AND f.value = 'false' AND n.quote IN (f.quote, '${DRINKS_NO_QUOTE}')))`;

// The target of a stated_no row in plain words: an activity's title, else its id with spaces.
const targetName = (n) => `CASE ${n}.target_type WHEN 'alcohol' THEN 'alcohol'
    WHEN 'activity' THEN coalesce((SELECT k.title FROM activities k WHERE k.public_id = ${n}.target_id), ${n}.target_id)
    ELSE replace(${n}.target_id, '_', ' ') END`;

// Whether one value of suggest_again (j.value) takes back a no, as SQL conditions on the three places a no is kept:
// - a stated_no row, by its target (its id or its plain name), or by the person's words when they cover that one row
//   and the value is no row's target. Words that cover several rows ("no films and no gyms") take back none.
// - a tile the person said they would not do.
// - the words of a no that named nothing exact (NEVER_SUGGEST_PREFIX).
const namesNo = (n) => `(lower(j.value) IN (lower(${n}.target_id), lower(${targetName(n)}))
  OR (${n}.target_type = 'alcohol' AND lower(j.value) = lower('${DRINKS_NO_QUOTE}'))
  OR (${n}.target_type = 'activity' AND ${keptByPublicId(`${n}.target_id`)} = ${keptByPublicId('j.value')}))`;
const LIFTS_STATED_NO = `(${namesNo('n')} OR (lower(j.value) = lower(n.quote) AND NOT EXISTS (
    SELECT 1 FROM stated_no m WHERE m.person_id = n.person_id AND m.id <> n.id AND (lower(m.quote) = lower(n.quote) OR ${namesNo('m')}))))`;
const LIFTS_TILE = `${keptId('c.activity_id')} = ${keptByPublicId('j.value')}`;
const LIFTS_SENTENCE = `lower(p.sentence) = lower('${NEVER_SUGGEST_PREFIX} ' || j.value)`;

// Gives each of the person's other nos that shares its words with a no about to go (ids: SQL that selects them) the
// plain name of its own target instead. The model check reads the words, and they still state the no that goes.
const renameSharedSql = (ids) => `UPDATE stated_no AS n SET quote = CASE WHEN ${FROM_DRINKS} THEN '${DRINKS_NO_QUOTE}' ELSE ${targetName('n')} END
  WHERE n.person_id = ?1 AND n.id NOT IN (${ids}) AND lower(n.quote) IN (SELECT lower(g.quote) FROM stated_no g WHERE g.id IN (${ids}))`;

// The statements that take back the nos the person named in suggest_again, for one batch. values: JSON text of a list.
// The first gives back the values that take back a no the person has, read before the rest removes them. Alcohol taken
// back also clears a stored drinks: false, which would otherwise say the opposite.
const liftNos = (db, personId, values) => {
  const ids = `SELECT n.id FROM stated_no n, json_each(?2) j WHERE n.person_id = ?1 AND ${LIFTS_STATED_NO}`;
  return [
    `SELECT j.value AS value FROM json_each(?2) j
     WHERE EXISTS (SELECT 1 FROM stated_no n WHERE n.person_id = ?1 AND ${LIFTS_STATED_NO})
       OR EXISTS (SELECT 1 FROM interview_choices c WHERE c.person_id = ?1 AND c.answer = 'would_not_do' AND ${LIFTS_TILE})
       OR EXISTS (SELECT 1 FROM profile_sentences p WHERE p.person_id = ?1 AND p.source = 'person' AND ${LIFTS_SENTENCE})`,
    renameSharedSql(ids),
    `DELETE FROM person_facts WHERE person_id = ?1 AND name = 'drinks' AND value = 'false'
       AND EXISTS (SELECT 1 FROM stated_no a WHERE a.target_type = 'alcohol' AND a.id IN (${ids}))`,
    `DELETE FROM stated_no WHERE id IN (${ids})`,
    `UPDATE interview_choices AS c SET answer = NULL
     WHERE c.person_id = ?1 AND c.answer = 'would_not_do' AND EXISTS (SELECT 1 FROM json_each(?2) j WHERE ${LIFTS_TILE})`,
    `DELETE FROM profile_sentences AS p WHERE p.person_id = ?1 AND p.source = 'person' AND EXISTS (SELECT 1 FROM json_each(?2) j WHERE ${LIFTS_SENTENCE})`,
  ].map((sql) => db.prepare(sql).bind(personId, values));
};

// The statements that remove the no for alcohol that an earlier drinks: false wrote, for one batch, before the new fact
// replaces the old one. A no for alcohol in any other words stays. The last one gives back a row when it removed one.
// takenBack: false when a new drinks: false writes it again, so nos with the same words keep them.
const dropDrinksNo = (db, personId, takenBack) => {
  const ids = `SELECT n.id FROM stated_no n WHERE n.person_id = ?1 AND ${FROM_DRINKS}`;
  return [...(takenBack ? [renameSharedSql(ids)] : []), `DELETE FROM stated_no WHERE id IN (${ids}) RETURNING id`].map((sql) => db.prepare(sql).bind(personId));
};

// Records what one record_person_data call carries, in one batch: it all lands or none of it does.
// data: { personId, at,
//   facts: [{ name, value (JSON text), source, quote (or null) }]   one person_facts row per name and source; a
//          newer value from the same source replaces the older one
//   sentences: [{ text, source }]                                   profile_sentences; an exact repeat is skipped
//   statedNo: [{ type, id, quote }]                                 stated_no; a repeat updates the quote
//   lift: [text]   what the person takes back an earlier no for (liftNos). It runs before every other write.
//   drinks: { value, quote } or null   the person's own answer on drinking, when the call has no other no for alcohol.
//          Either answer removes the no that an earlier drinks: false wrote (dropDrinksNo). false then writes a new
//          one, and leaves a no for alcohol the person said in other words as it is.
//   answer: { picture, tiles: [{ picture, position, id }], named: [{ id, answer }] } or null
//          tiles: the rows to make sure exist (the answered picture and any other picture's named tile).
//          Every row of the answered picture gets answered_at. Each named activity gets its answer. An activity
//          that is not named keeps the answer it has (silence is not an answer). }
//   homeCity: { city, source, point } when the call saves a home_area or a home point: people.city becomes city (the
//          key of the city whose cover holds the point, else the city the home area names, or NULL), and the home
//          point becomes point ({ latitude, longitude }, or null, which clears it: a new home area with no point
//          makes the old point wrong). A home_area from the agent ('muse') leaves both alone while the person's own
//          home_area is stored. A point with no home_area comes with source 'person'. undefined when the call saves
//          neither.
// Returns { missingTiles, lifted, drinksLifted }: how many tiles of the answer have no activity in the database (0 without an
// answer), the values of lift that took back a no the person had, and whether drinks: true took one back.
export async function savePersonData(db, { personId, at, facts = [], sentences = [], statedNo = [], lift = [], drinks = null, answer = null, homeCity }) {
  const statements = [ensurePerson(db, personId)];
  if (lift.length > 0) statements.push(...liftNos(db, personId, JSON.stringify(lift)));
  if (drinks !== null) statements.push(...dropDrinksNo(db, personId, drinks.value));
  const drinksIndex = statements.length - 1;
  if (facts.length > 0) {
    statements.push(
      db
        .prepare(
          `INSERT INTO person_facts (person_id, name, value, source, stated_at, quote)
           SELECT ?1, json_extract(j.value, '$.name'), json_extract(j.value, '$.value'), json_extract(j.value, '$.source'), ?2,
             json_extract(j.value, '$.quote')
           FROM json_each(?3) j
           WHERE true
           ON CONFLICT (person_id, name, source) DO UPDATE SET value = excluded.value, stated_at = excluded.stated_at, quote = excluded.quote`,
        )
        .bind(personId, at, JSON.stringify(facts)),
    );
  }
  if (homeCity !== undefined) {
    const point = homeCity.point ?? null;
    statements.push(
      db
        .prepare(
          `UPDATE people SET city = ?2, home_latitude = ?4, home_longitude = ?5 WHERE id = ?1 AND (?3 = 'person' OR NOT EXISTS (
             SELECT 1 FROM person_facts WHERE person_id = ?1 AND name = 'home_area' AND source = 'person'))`,
        )
        .bind(personId, homeCity.city, homeCity.source, point === null ? null : point.latitude, point === null ? null : point.longitude),
    );
  }
  if (sentences.length > 0) {
    statements.push(
      db
        .prepare(
          `INSERT INTO profile_sentences (person_id, sentence, source, created_at)
           SELECT ?1, json_extract(j.value, '$.text'), json_extract(j.value, '$.source'), ?2
           FROM json_each(?3) j
           WHERE NOT EXISTS (
             SELECT 1 FROM profile_sentences p
             WHERE p.person_id = ?1 AND p.sentence = json_extract(j.value, '$.text') AND p.source = json_extract(j.value, '$.source'))`,
        )
        .bind(personId, at, JSON.stringify(sentences)),
    );
  }
  if (statedNo.length > 0) {
    statements.push(
      db
        .prepare(
          `INSERT INTO stated_no (person_id, target_type, target_id, quote, stated_at)
           SELECT ?1, json_extract(j.value, '$.type'), json_extract(j.value, '$.id'), json_extract(j.value, '$.quote'), ?2
           FROM json_each(?3) j
           WHERE true
           ON CONFLICT (person_id, target_type, target_id) DO UPDATE SET quote = excluded.quote, stated_at = excluded.stated_at`,
        )
        .bind(personId, at, JSON.stringify(statedNo)),
    );
  }
  if (drinks !== null && !drinks.value) {
    statements.push(
      db
        .prepare(
          `INSERT INTO stated_no (person_id, target_type, target_id, quote, stated_at) VALUES (?1, 'alcohol', 'alcohol_centred', ?2, ?3)
           ON CONFLICT (person_id, target_type, target_id) DO NOTHING`,
        )
        .bind(personId, drinks.quote ?? DRINKS_NO_QUOTE, at),
    );
  }
  let foundIndex = -1;
  if (answer) {
    const tiles = JSON.stringify(answer.tiles);
    const named = JSON.stringify(answer.named);
    statements.push(
      ensureTileRows(db, personId, at, tiles),
      db.prepare('UPDATE interview_choices SET answered_at = ?2 WHERE person_id = ?1 AND picture = ?3').bind(personId, at, answer.picture),
      db
        .prepare(
          `UPDATE interview_choices
           SET answer = (
             SELECT json_extract(j.value, '$.answer') FROM json_each(?2) j JOIN activities a ON a.public_id = json_extract(j.value, '$.id')
             WHERE a.id = interview_choices.activity_id)
           WHERE person_id = ?1 AND activity_id IN (
             SELECT a.id FROM json_each(?2) j JOIN activities a ON a.public_id = json_extract(j.value, '$.id'))`,
        )
        .bind(personId, named),
    );
    if (answer.picture === 1) statements.push(db.prepare('UPDATE people SET picture_answered = 1 WHERE id = ?1').bind(personId));
    foundIndex = statements.length;
    statements.push(countFoundTiles(db, tiles));
  }
  statements.push(db.prepare('UPDATE people SET input_counter = input_counter + 1 WHERE id = ?1').bind(personId));
  const out = await db.batch(statements);
  const missingTiles = foundIndex < 0 ? 0 : answer.tiles.length - out[foundIndex].results[0].n;
  return {
    missingTiles,
    lifted: lift.length > 0 ? out[1].results.map((r) => r.value) : [],
    drinksLifted: drinks !== null && drinks.value && out[drinksIndex].results.length > 0,
  };
}

const parseFact = (text) => {
  try {
    return text === null || text === undefined ? null : JSON.parse(text);
  } catch {
    return null;
  }
};

// What Whim holds about where the person lives and how they travel: people.city (null when unset or when the person
// has no row yet), the home point (null when none is stored), the home_area fact as text and the transport fact (the
// person's own value before the agent's, or null each).
// Returns { city, homePoint: { latitude, longitude } or null, homeArea, transport }.
// window: { sinceDay, sinceAt } to also read whether a daily check is running (dailyCheckSql), or null. The pause
// columns come with every read. A daily call passes null, so it reads no requests rows.
// Returns { city, homePoint: { latitude, longitude } or null, homeArea, transport, person } where person is
// dailyCheckOf's answer.
export async function readHomeCity(db, personId, window = null) {
  const row = await db
    .prepare(
      `SELECT (SELECT city FROM people WHERE id = ?1) AS city,
         (SELECT home_latitude FROM people WHERE id = ?1) AS home_latitude,
         (SELECT home_longitude FROM people WHERE id = ?1) AS home_longitude,
         (SELECT value FROM person_facts WHERE person_id = ?1 AND name = 'home_area'
          ORDER BY source = 'person' DESC, stated_at DESC LIMIT 1) AS home_area,
         (SELECT value FROM person_facts WHERE person_id = ?1 AND name = 'transport'
          ORDER BY source = 'person' DESC, stated_at DESC LIMIT 1) AS transport,
         ${dailyCheckSql(window !== null)}`,
    )
    .bind(personId, ...(window === null ? [] : [window.sinceDay, window.sinceAt]))
    .first();
  const homeArea = parseFact(row ? row.home_area : null);
  const transport = parseFact(row ? row.transport : null);
  const hasPoint = row && typeof row.home_latitude === 'number' && typeof row.home_longitude === 'number';
  return {
    city: row ? row.city : null,
    homePoint: hasPoint ? { latitude: row.home_latitude, longitude: row.home_longitude } : null,
    homeArea: typeof homeArea === 'string' ? homeArea : null,
    transport: typeof transport === 'string' ? transport : null,
    person: dailyCheckOf(row),
  };
}

// The columns that say whether the person paused daily picks, and with running, whether their agent's daily check
// runs: people.last_daily_check_at (written by countCall on every daily call) at or after ?3. When it is not, because
// the person has no row or the counting write was refused, a request with reason 'daily' received at or after ?3
// counts too. ?2 is a local day no later than the local day of ?3, so that lookup reads the requests_person index from
// that day on, and only this person's last few days of rows.
const dailyCheckSql = (running) =>
  `(SELECT paused FROM people WHERE id = ?1) AS paused,
   (SELECT pause_ends_on FROM people WHERE id = ?1) AS pause_ends_on,
   (SELECT daily_check_shown_at FROM people WHERE id = ?1) AS daily_check_shown_at,
   ${
     running
       ? `CASE WHEN (SELECT last_daily_check_at FROM people WHERE id = ?1) >= ?3 THEN 1
           ELSE EXISTS (SELECT 1 FROM requests WHERE person_id = ?1 AND local_day >= ?2 AND reason = 'daily' AND received_at >= ?3) END`
       : 'NULL'
   } AS daily_running`;

// { paused, pauseEndsOn, shownAt, running } from a row with dailyCheckSql's columns. running is null when it was
// not read. A person with no row is not paused and has no daily check.
function dailyCheckOf(row) {
  return {
    paused: row ? row.paused === 1 : false,
    pauseEndsOn: row && typeof row.pause_ends_on === 'string' ? row.pause_ends_on : null,
    shownAt: row && typeof row.daily_check_shown_at === 'string' ? row.daily_check_shown_at : null,
    running: row && row.daily_running !== null && row.daily_running !== undefined ? row.daily_running === 1 : null,
  };
}

// The pause state and whether a daily check runs, alone (record_person_data's "Interview: done" result).
// window: { sinceDay, sinceAt } as for readHomeCity. Returns dailyCheckOf's answer.
export async function readDailyCheck(db, personId, window) {
  const row = await db.prepare(`SELECT ${dailyCheckSql(true)}`).bind(personId, window.sinceDay, window.sinceAt).first();
  return dailyCheckOf(row);
}

// Stores the time a result carried the line "Daily check: not set up". One row written.
export async function markDailyCheckShown(db, personId, at) {
  await db.prepare('UPDATE people SET daily_check_shown_at = ?2 WHERE id = ?1').bind(personId, at).run();
}

// The waiting daily picks of a person become withdrawn (design, "States of a recommendation": a pause arrives).
const withdrawWaitingSql = (db, personId, at) =>
  db
    .prepare(`UPDATE recommendations SET state = 'withdrawn', withdrawn_at = ?2 WHERE person_id = ?1 AND reason = 'daily' AND state = 'waiting'`)
    .bind(personId, at);

// Pause or resume the daily picks (design, "Pause and resume"), in one batch: the person (created on first use),
// the expiry of a waiting pick whose send-by time has passed, and for a pause the withdrawal of a waiting daily
// pick, then one history row and the state on the person's row. endsOn is the local date the pause ends, or null.
// A repeat that changes nothing (the same pause with the same end, or a resume while not paused) writes no history
// row, so record_reply is safe to repeat. The history row is written first, while the old state is still readable.
export async function savePause(db, { personId, pause, endsOn, at }) {
  const statements = [ensurePerson(db, personId)];
  if (pause) statements.push(expireSql(db, personId, at), withdrawWaitingSql(db, personId, at));
  statements.push(
    db
      .prepare(
        `INSERT INTO history (person_id, at, kind, details)
         SELECT ?1, ?2, ?3, CASE WHEN ?4 IS NULL THEN NULL ELSE json_object('until', ?4) END
         FROM people WHERE id = ?1 AND NOT (paused = ?5 AND pause_ends_on IS ?4)`,
      )
      .bind(personId, at, pause ? 'pause' : 'resume', pause ? endsOn : null, pause ? 1 : 0),
    db.prepare('UPDATE people SET paused = ?2, pause_ends_on = ?3 WHERE id = ?1').bind(personId, pause ? 1 : 0, pause ? endsOn : null),
  );
  await db.batch(statements);
}

// The result_reason of a daily check that gets nothing because the person paused daily picks.
export const PAUSED = 'paused';

// Records a daily check made while the person is paused, in one batch: the person, the expiry and withdrawal of a
// waiting daily pick, and the request with result nothing and result_reason 'paused'. No matching runs.
// request: { personId, receivedAt, inputs (JSON text), localDay, timeZone, agent (or null) }
export async function savePausedRequest(db, { personId, receivedAt, inputs, localDay, timeZone, agent }) {
  await db.batch([
    ensurePerson(db, personId),
    expireSql(db, personId, receivedAt),
    withdrawWaitingSql(db, personId, receivedAt),
    db
      .prepare(
        `INSERT INTO requests (person_id, reason, received_at, inputs, local_day, time_zone, result, result_reason, agent)
         VALUES (?1, 'daily', ?2, ?3, ?4, ?5, 'nothing', ?6, ?7)`,
      )
      .bind(personId, receivedAt, inputs, localDay, timeZone, PAUSED, agent ?? null),
  ]);
}

// Counts one tool call of the person on a UTC day and decides it, in one statement (ARCHITECTURE.md 2.11). The row is
// made on the person's first call. The count starts again on a new day. Once the count is past the cap, the WHERE
// fails, nothing is written and no row comes back. So the count stops at cap + 1: the first refused call.
// dailyAt: the time of a daily call (get_activity_recommendation with reason 'daily'), stored in
// people.last_daily_check_at by the same write whether or not the call is placed, or null for any other call.
// Returns { count, everyone }: the count with this call (at most cap + 1), and the calls of every person that day, for
// the cap on the log. Null when the call was refused before.
export async function countCall(db, { personId, day, cap, dailyAt = null }) {
  const row = await db
    .prepare(
      `INSERT INTO people (id, calls_day, calls_count, last_daily_check_at) VALUES (?1, ?2, 1, ?4)
       ON CONFLICT (id) DO UPDATE SET
         calls_count = CASE WHEN people.calls_day IS ?2 THEN people.calls_count + 1 ELSE 1 END,
         calls_day = ?2,
         last_daily_check_at = COALESCE(?4, people.last_daily_check_at)
       WHERE people.calls_day IS NOT ?2 OR people.calls_count <= ?3
       RETURNING calls_count AS count, (SELECT sum(p.calls_count) FROM people p WHERE p.calls_day = ?2) AS everyone`,
    )
    .bind(personId, day, cap, dailyAt)
    .first();
  return row ?? null;
}

// Where the person stands in the interview. A person with no row has seen nothing and answered nothing.
// Picture 1's sends are people.picture_sent_count. Picture 2's sends are its picture_handed_out history rows,
// because the column's check allows at most 2 and it counts picture 1 (design: "how many times the interview
// picture went out"). Picture 1 counts as answered when picture_answered is set, which also covers a picture
// whose activities the database lacks. Picture 2 counts as answered when one of its rows has an answered_at.
// The latest hand-out of each picture is the newest at of its picture_handed_out history rows, or null.
// lastRequestAt is the received_at of the person's newest request for a recommendation, or null.
// Returns { picture1Sent, picture2Sent, picture1Answered, picture2Answered, picture1LastAt, picture2LastAt,
// lastRequestAt }.
export async function readInterview(db, personId) {
  const row = await db
    .prepare(
      `SELECT p.picture_sent_count AS picture1_sent,
         (SELECT count(*) FROM history h
          WHERE h.person_id = p.id AND h.kind = 'picture_handed_out' AND json_extract(h.details, '$.picture') = 2) AS picture2_sent,
         p.picture_answered = 1 OR EXISTS (
           SELECT 1 FROM interview_choices c WHERE c.person_id = p.id AND c.picture = 1 AND c.answered_at IS NOT NULL) AS picture1_answered,
         EXISTS (
           SELECT 1 FROM interview_choices c WHERE c.person_id = p.id AND c.picture = 2 AND c.answered_at IS NOT NULL) AS picture2_answered,
         (SELECT max(h.at) FROM history h
          WHERE h.person_id = p.id AND h.kind = 'picture_handed_out' AND json_extract(h.details, '$.picture') = 1) AS picture1_last_at,
         (SELECT max(h.at) FROM history h
          WHERE h.person_id = p.id AND h.kind = 'picture_handed_out' AND json_extract(h.details, '$.picture') = 2) AS picture2_last_at,
         (SELECT max(q.received_at) FROM requests q WHERE q.person_id = p.id) AS last_request_at
       FROM people p WHERE p.id = ?1`,
    )
    .bind(personId)
    .first();
  if (!row)
    return {
      picture1Sent: 0,
      picture2Sent: 0,
      picture1Answered: false,
      picture2Answered: false,
      picture1LastAt: null,
      picture2LastAt: null,
      lastRequestAt: null,
    };
  return {
    picture1Sent: row.picture1_sent,
    picture2Sent: row.picture2_sent,
    picture1Answered: row.picture1_answered === 1,
    picture2Answered: row.picture2_answered === 1,
    picture1LastAt: row.picture1_last_at,
    picture2LastAt: row.picture2_last_at,
    lastRequestAt: row.last_request_at,
  };
}

// Records that a picture went out, in one batch: picture 1 raises people.picture_sent_count (never past 2),
// every picture writes a picture_handed_out history row, and the picture's tile rows are made if they are not
// there. tiles: [{ picture, position, id }]. Returns { missingTiles }: tiles with no activity in the database.
export async function handOutPicture(db, { personId, picture, tiles, at }) {
  const json = JSON.stringify(tiles);
  const statements = [ensurePerson(db, personId)];
  if (picture === 1)
    statements.push(
      db.prepare('UPDATE people SET picture_sent_count = picture_sent_count + 1 WHERE id = ?1 AND picture_sent_count < 2').bind(personId),
    );
  statements.push(
    db
      .prepare(`INSERT INTO history (person_id, at, kind, details) VALUES (?1, ?2, 'picture_handed_out', json_object('picture', CAST(?3 AS INTEGER)))`)
      .bind(personId, at, picture),
    ensureTileRows(db, personId, at, json),
    countFoundTiles(db, json),
  );
  const out = await db.batch(statements);
  return { missingTiles: tiles.length - out[out.length - 1].results[0].n };
}
