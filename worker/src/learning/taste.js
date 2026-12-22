// Learning: the person vector ("Taste" under "Learning from replies" in planning/03-architecture.md).
//
// The person vector is the weighted average of the vectors of the activities the person likes, scaled to length 1.
// Whim builds it again from all of the person's rows, never by adjusting the old one ("The rule"). It is stored in
// taste_numbers with the input counter, the embedding version and the score values version it was built with. A
// request that finds any of the three changed builds first (ensurePersonVector).
//
// The weights, per activity (the design's table; the values are in provisional.js):
//   an activity named as "would do" in an interview picture   1, inside the starting profile
//   went, and would go again                                   1
//   said yes, outcome not yet known                            0.3
//   went, with no answer to "would you go again"               0.3
//   said yes, then did not go                                  0.1 (0 when the reason rejects the activity; Whim
//                                                              stores the reason as free text and cannot tell, so 0.1)
//   asked for details, with no yes                             0.1
//   a sign that Muse reported (replies.interest_kind)          0.1
//   anything else ("not now", "something else", silence)       0
// - One activity gives one weight: the strongest positive evidence stands.
// - "Went, and would not go again" removes every earlier like of that activity, inside the starting profile or
//   outside it. So does the person's own dislike of it: a "would not do" interview answer or a stated no for that
//   activity. A like that comes after the removal counts again.
// - The starting profile (the interview likes) is scaled to length 1 and counts as STARTING_PROFILE_LIKES likes. An
//   activity in the starting profile counts there only, so it is never counted twice.
// - Likes from Muse and from profiles enter the starting profile with a weight per source. The database stores them
//   only as sentences, with no activity, so none can enter yet. Likes the person states in their own words are the
//   same: no stored row ties them to an activity.
// - Only activity vectors of the active embedding version are read. An activity with no vector of that version adds
//   nothing.
// - A person with no evidence, or whose evidence has no vectors, has no person vector (null).
import { keptId } from '../merged.js';
import {
  STARTING_PROFILE_LIKES,
  TASTE_SCORE_VALUES_VERSION,
  WEIGHT_DETAILS,
  WEIGHT_MUSE_SIGN,
  WEIGHT_WENT_AGAIN,
  WEIGHT_WENT_NO_ANSWER,
  WEIGHT_YES_DID_NOT_GO,
  WEIGHT_YES_UNKNOWN,
} from '../matching/provisional.js';
import { readActivityVectors, scaleToUnit, vectorFromHex, vectorToHex } from './vectors.js';
import { isWriteLimitError } from '../d1-limits.js';
import { confirmedOutcomeSql } from '../records.js';

// ---- Pure part: from the evidence to the weights, and from the weights to the vector ----

// The strongest positive evidence of one recommendation, or a removal.
// rec: { yesAt, signAt, detailsAt, outcome ('went', 'did_not_go', 'unknown' or null), wouldGoAgain (1, 0 or null),
//        reportedAt } (times as UTC text, or null)
// Returns { weight, at } for a positive, { remove: true, at } for "went, and would not go again", or null.
export function recommendationEvidence(rec) {
  if (rec.outcome === 'went') {
    if (rec.wouldGoAgain === 1) return { weight: WEIGHT_WENT_AGAIN, at: rec.reportedAt };
    if (rec.wouldGoAgain === 0) return { remove: true, at: rec.reportedAt };
    return { weight: WEIGHT_WENT_NO_ANSWER, at: rec.reportedAt };
  }
  const options = [];
  if (rec.yesAt !== null) {
    if (rec.outcome === 'did_not_go') options.push({ weight: WEIGHT_YES_DID_NOT_GO, at: rec.reportedAt ?? rec.yesAt });
    else options.push({ weight: WEIGHT_YES_UNKNOWN, at: rec.yesAt });
  }
  if (rec.detailsAt !== null) options.push({ weight: WEIGHT_DETAILS, at: rec.detailsAt });
  if (rec.signAt !== null) options.push({ weight: WEIGHT_MUSE_SIGN, at: rec.signAt });
  if (options.length === 0) return null;
  return options.reduce((best, o) => (o.weight > best.weight ? o : best));
}

// Works out one weight per activity.
// events: [{ activityId, kind: 'profile_like' | 'own' | 'remove', weight (for 'own'), at (UTC text) }]
// Returns { profile: [activityId], own: Map(activityId -> weight) }. Weights of 0 are left out.
export function weighActivities(events) {
  const byActivity = new Map();
  for (const e of events) {
    if (!byActivity.has(e.activityId)) byActivity.set(e.activityId, []);
    byActivity.get(e.activityId).push(e);
  }
  const profile = [];
  const own = new Map();
  for (const [activityId, list] of byActivity) {
    // The latest removal. Only evidence strictly later than it still counts.
    let removedAt = null;
    for (const e of list) if (e.kind === 'remove' && (removedAt === null || e.at > removedAt)) removedAt = e.at;
    const alive = list.filter((e) => e.kind !== 'remove' && (removedAt === null || e.at > removedAt));
    if (alive.some((e) => e.kind === 'profile_like')) {
      profile.push(activityId);
      continue;
    }
    let best = 0;
    for (const e of alive) if (e.kind === 'own' && e.weight > best) best = e.weight;
    if (best > 0) own.set(activityId, best);
  }
  profile.sort((a, b) => a - b);
  return { profile, own };
}

// Builds the person vector from the weights and the activity vectors.
// vectors: Map(activityId -> Float32Array of length 1). Returns a Float32Array of length 1, or null.
export function buildPersonVector({ profile, own }, vectors) {
  let size = 0;
  for (const v of vectors.values()) {
    size = v.length;
    break;
  }
  if (size === 0) return null;
  const sum = new Float64Array(size);
  const profileSum = new Float64Array(size);
  let inProfile = 0;
  for (const id of profile) {
    const v = vectors.get(id);
    if (!v) continue;
    inProfile++;
    for (let i = 0; i < size; i++) profileSum[i] += v[i];
  }
  if (inProfile > 0) {
    const start = scaleToUnit(profileSum);
    if (start) for (let i = 0; i < size; i++) sum[i] += STARTING_PROFILE_LIKES * start[i];
  }
  for (const [id, weight] of own) {
    const v = vectors.get(id);
    if (!v) continue;
    for (let i = 0; i < size; i++) sum[i] += weight * v[i];
  }
  return scaleToUnit(sum);
}

// ---- Database part ----

const INTERVIEW_SQL = `SELECT ${keptId('activity_id')} AS activity_id, answer, coalesce(answered_at, shown_at) AS at
  FROM interview_choices WHERE person_id = ?1 AND answer IS NOT NULL`;

// The evidence of each of the person's recommendations that has any: a yes, a sign from Muse, a request for
// details, or an outcome. The newest outcome counts ("Storage": a new outcome is a new row), and only one the person
// stated as went or did not go (confirmedOutcomeSql in records.js). An unknown or inferred outcome never counts as
// a visit.
const RECOMMENDATIONS_SQL = `SELECT ${keptId('r.activity_id')} AS activity_id,
    (SELECT max(y.replied_at) FROM replies y WHERE y.recommendation_id = r.id AND y.answer = 'yes') AS yes_at,
    (SELECT min(y.replied_at) FROM replies y WHERE y.recommendation_id = r.id AND y.interest_kind IS NOT NULL) AS sign_at,
    (SELECT min(h.at) FROM history h
     WHERE h.person_id = r.person_id AND h.kind = 'details_request' AND json_extract(h.details, '$.recommendation_id') = r.id) AS details_at,
    o.outcome, o.would_go_again, o.reported_at
  FROM recommendations r
  LEFT JOIN outcomes o ON o.id = (
    SELECT o2.id FROM outcomes o2 WHERE o2.recommendation_id = r.id AND ${confirmedOutcomeSql('o2')} ORDER BY o2.reported_at DESC, o2.id DESC LIMIT 1)
  WHERE r.person_id = ?1`;

const STATED_NO_SQL = `SELECT coalesce(a.merged_into_id, a.id) AS activity_id, n.stated_at AS at
  FROM stated_no n JOIN activities a ON a.public_id = n.target_id
  WHERE n.person_id = ?1 AND n.target_type = 'activity'`;

// Reads the person's evidence in one batch and turns it into events for weighActivities.
export async function readEvidence(db, personId) {
  const [interview, recs, statedNo] = await db.batch([
    db.prepare(INTERVIEW_SQL).bind(personId),
    db.prepare(RECOMMENDATIONS_SQL).bind(personId),
    db.prepare(STATED_NO_SQL).bind(personId),
  ]);
  const events = [];
  for (const row of interview.results) {
    events.push({ activityId: row.activity_id, kind: row.answer === 'would_do' ? 'profile_like' : 'remove', at: row.at });
  }
  for (const row of recs.results) {
    const e = recommendationEvidence({
      yesAt: row.yes_at,
      signAt: row.sign_at,
      detailsAt: row.details_at,
      outcome: row.outcome,
      wouldGoAgain: row.would_go_again,
      reportedAt: row.reported_at,
    });
    if (e === null) continue;
    if (e.remove) events.push({ activityId: row.activity_id, kind: 'remove', at: e.at });
    else events.push({ activityId: row.activity_id, kind: 'own', weight: e.weight, at: e.at });
  }
  for (const row of statedNo.results) events.push({ activityId: row.activity_id, kind: 'remove', at: row.at });
  return events;
}

// Builds the person vector from the database. Returns a Float32Array or null.
export async function buildFromDatabase(db, personId, version) {
  const weights = weighActivities(await readEvidence(db, personId));
  const ids = [...weights.profile, ...weights.own.keys()];
  if (ids.length === 0) return null;
  return buildPersonVector(weights, await readActivityVectors(db, version, ids));
}

const STATE_SQL = `SELECT p.input_counter, t.built_at_counter, t.built_with_embedding_version, t.score_values_version,
    hex(t.person_vector) AS person_vector_hex, t.embedding_version
  FROM people p LEFT JOIN taste_numbers t ON t.person_id = p.id WHERE p.id = ?1`;

// The stored taste numbers are current when they were built at the person's counter, with the active embedding
// version and with the current score values version.
export function isCurrent(state, version) {
  return (
    state.built_at_counter !== null &&
    state.built_at_counter === state.input_counter &&
    state.built_with_embedding_version === version &&
    state.score_values_version === TASTE_SCORE_VALUES_VERSION
  );
}

// Returns the person's vector for the active embedding version, building it first when the stored one is out of
// date. The build writes taste_numbers in one batch, and only when the counter has not moved since the read, so a
// build from older rows never overwrites a newer one. The usual reach and spend columns stay empty: the reach is not
// built, and matching works the spend out at each pick (spend.js).
// Returns { vector (Float32Array or null), built (true when this call built it) }. With no person, or no people row
// yet, there is nothing to build: { vector: null, built: false }.
// When D1 refuses the write because the account used its daily rows written (d1-limits.js), the vector built here is
// used for this pick and not stored: the next pick builds it again. Any other write fault still throws.
export async function ensurePersonVector(db, personId, version, now) {
  if (personId === null) return { vector: null, built: false };
  const state = await db.prepare(STATE_SQL).bind(personId).first();
  if (!state) return { vector: null, built: false };
  if (isCurrent(state, version)) {
    const stored = state.embedding_version === version ? vectorFromHex(state.person_vector_hex) : null;
    return { vector: stored, built: false };
  }
  const vector = await buildFromDatabase(db, personId, version);
  try {
    await store(db, personId, vector, version, state.input_counter, now);
  } catch (err) {
    if (!isWriteLimitError(err)) throw err;
  }
  return { vector, built: true };
}

// Writes a build to taste_numbers, only while the counter is still the one the build read.
function store(db, personId, vector, version, counter, now) {
  return db.batch([
    db
      .prepare(
        `INSERT INTO taste_numbers (person_id, person_vector, embedding_version, built_at_counter, built_with_embedding_version,
           score_values_version, built_at)
         SELECT ?1, CASE WHEN ?2 IS NULL THEN NULL ELSE unhex(?2) END, CASE WHEN ?2 IS NULL THEN NULL ELSE ?3 END, ?4, ?3, ?5, ?6
         FROM people WHERE id = ?1 AND input_counter = ?4
         ON CONFLICT (person_id) DO UPDATE SET person_vector = excluded.person_vector, embedding_version = excluded.embedding_version,
           built_at_counter = excluded.built_at_counter, built_with_embedding_version = excluded.built_with_embedding_version,
           score_values_version = excluded.score_values_version, built_at = excluded.built_at`,
      )
      .bind(personId, vector ? vectorToHex(vector) : null, version, counter, TASTE_SCORE_VALUES_VERSION, now),
  ]);
}
