// The questions after connect (design, "Questions after connect" under "Onboarding"): the line Whim hands to
// Muse with a pick, the record that the question went out, and what an answer does to the pick.
// matching/facts.js decides which fact a pick needs. question-wording.js holds every line.
//
// How "asked" is recorded: one questions_asked row per question, written when Whim hands the pick to Muse, with
// the recommendation it rode on. The answer is written on the same row (outcome and answered_at). Why this table:
// see migrations/0004_pick_questions.sql.
//
// What an answer does to the pick:
// - It rules the pick out: the row gets outcome 'ruled_out'. A pick still waiting (a daily pick Muse has not
//   reported) becomes withdrawn, the existing change for "Whim ends it", so the day is free for a fresh pick.
//   A served pick stays served, because served is final. Either way the filters, or the recent-pick rule, keep
//   the activity out of the next pick, so the next call gives the next best.
// - It leaves the pick standing, or the person skipped: outcome 'stands' or 'skipped', and the answer carries
//   the one stored line.
import { QUESTION_WORDING } from './question-wording.js';
import { LASTING_QUESTIONS, answerRulesOut, readPersonFacts } from './matching/facts.js';

const fill = (template, values) => template.replace(/\{(\w+)\}/g, (m, key) => (Object.prototype.hasOwnProperty.call(values, key) ? String(values[key]) : m));

// The line Muse asks, from the wording and what the pick relied on.
export function questionLine(fact, needs) {
  return fill(QUESTION_WORDING[fact], {
    min_age: needs.min_age,
    group: needs.group,
    access_issue: QUESTION_WORDING.access_issue,
    company_shape: QUESTION_WORDING.company_shape,
  });
}

// The stored line for an answer that leaves the pick standing, or a skipped question.
export const storedLine = (fact) => (LASTING_QUESTIONS.includes(fact) ? QUESTION_WORDING.stored : QUESTION_WORDING.stored_for_pick);

// Records that a question went out with a pick. Only the person's own recommendation can carry it.
// Returns true when the row was written.
export async function recordQuestion(db, { personId, recommendationId, fact, needs, at }) {
  const row = await db
    .prepare(
      `INSERT INTO questions_asked (person_id, fact, recommendation_id, needs, asked_at)
       SELECT person_id, ?3, id, ?4, ?5 FROM recommendations WHERE id = ?1 AND person_id = ?2
       ON CONFLICT (recommendation_id) DO NOTHING
       RETURNING id`,
    )
    .bind(recommendationId, personId, fact, JSON.stringify(needs), at)
    .first();
  return row !== null;
}

// The newest question with no answer yet whose fact is in facts, or null.
// Returns { id, fact, needs (object), recommendationId, state }.
async function openQuestion(db, personId, facts) {
  const row = await db
    .prepare(
      `SELECT q.id, q.fact, q.needs, q.recommendation_id, r.state FROM questions_asked q
       JOIN recommendations r ON r.id = q.recommendation_id
       WHERE q.person_id = ?1 AND q.outcome IS NULL AND q.fact IN (SELECT value FROM json_each(?2))
       ORDER BY q.id DESC LIMIT 1`,
    )
    .bind(personId, JSON.stringify(facts))
    .first();
  if (!row) return null;
  let needs = {};
  try {
    needs = JSON.parse(row.needs);
  } catch {
    needs = {};
  }
  return { id: row.id, fact: row.fact, needs, recommendationId: row.recommendation_id, state: row.state };
}

// Settles the open question an answer belongs to, after the answer's facts are stored.
// answered: the questions this call answers. The question_answer comes first, then the lasting facts the call
// stored. answer: { fact, value, skipped } from question_answer, or null when only facts arrived.
// Returns { fact, outcome ('ruled_out', 'stands' or 'skipped'), recommendationId } or null when no question
// was open for those facts.
export async function settleQuestion(db, { personId, answered, answer, at, nowMs }) {
  if (answered.length === 0) return null;
  const q = await openQuestion(db, personId, answered);
  if (q === null) return null;
  let outcome;
  if (answer && answer.fact === q.fact && answer.skipped) outcome = 'skipped';
  else {
    const facts = LASTING_QUESTIONS.includes(q.fact) ? await readPersonFacts(db, personId, nowMs) : null;
    const value = answer && answer.fact === q.fact ? answer.value : undefined;
    outcome = answerRulesOut(q.fact, q.needs, facts, value) ? 'ruled_out' : 'stands';
  }
  const statements = [
    db.prepare('UPDATE questions_asked SET outcome = ?3, answered_at = ?4 WHERE id = ?1 AND person_id = ?2 AND outcome IS NULL').bind(q.id, personId, outcome, at),
  ];
  if (outcome === 'ruled_out')
    statements.push(
      db
        .prepare("UPDATE recommendations SET state = 'withdrawn', withdrawn_at = ?3 WHERE id = ?1 AND person_id = ?2 AND state = 'waiting'")
        .bind(q.recommendationId, personId, at),
    );
  await db.batch(statements);
  return { fact: q.fact, outcome, recommendationId: q.recommendationId };
}
