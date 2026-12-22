// The facts about the person that the filters read, and the must-know check on the best pick (design,
// "Questions after connect" under "Onboarding", and "Facts about the person" under "Filters").
//
// Filters. A missing fact passes. Once Whim holds the fact, the filter tests it:
//   eligibility  age: the birth year against the activity's minimum age.
//                gender: a session or opening hours for one group pass only for a person of that group.
//                A group that is not a gender (members only, an age group) fails as before.
//   ability      access needs: a person who states any access need never gets a venue marked not step-free.
//                An unknown step-free mark passes, and the pick then says step-free access is not confirmed. Why:
//                almost every record leaves the mark unknown, so failing it left such a person almost nothing.
//   company      the request says the person is alone (query.js), or the person answered "no one to bring"
//                to this activity's question in the last RECENT_PICK_DAYS days.
//   stated_no    a no to the drinks question writes a stated no for alcohol, which query.js reads.
//
// The must-know check. After ranking, Whim takes the best pick that relies on at most one must-know fact it does
// not hold. That pick names the fact when Whim may still ask it. The questions:
//   age           a minimum age above ASSUMED_ADULT_AGE, and no birth year
//   gender        the chosen time is for one gender, and no gender
//   access_needs  the venue is marked not step-free, and no access needs
//   drinks        the activity is centred on alcohol, and Whim does not know whether the person drinks
//   company       the activity needs a partner or a group, and the request does not say who is coming
// Price, distance and transport never cause a question. Kit or skill never causes one either (Finlay,
// 12 December 2026): the pick shows what it needs, in its Bring line, and a no to a pick is never read as "cannot".
// Each lasting question (age, gender, access_needs, drinks) is asked once: Whim asks it again only when the pick
// that carried it was never served (dropped or expired) and the person gave no answer. company belongs to one
// pick, so a new pick can ask it again.
import { keptId } from '../merged.js';
import { RECENT_PICK_DAYS } from './provisional.js';
import { DAY_MS, utcText } from './time.js';

export const LASTING_QUESTIONS = Object.freeze(['age', 'gender', 'access_needs', 'drinks']);
export const PER_PICK_QUESTIONS = Object.freeze(['company']);
// The order a question is named in when a pick relies on more than one fact.
export const QUESTIONS = Object.freeze([...LASTING_QUESTIONS, ...PER_PICK_QUESTIONS]);

// PROVISIONAL. Whim assumes an adult (design, "Facts about the person"), so a minimum age at or below this does
// not need the age. With a birth year held, the filter tests every minimum age.
export const ASSUMED_ADULT_AGE = 18;

// Design: at most one question per pick. A pick that relies on more missing facts loses to the next best.
export const MAX_MISSING_FACTS = 1;

const NO_FACTS = Object.freeze({
  birthYear: null,
  gender: null,
  accessNeeds: null,
  drinks: null,
  askedLasting: new Set(),
  ruledOut: new Map(),
});

const parse = (text) => {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
};

// The facts Whim holds about the person, in one batch.
// The person's own words win over what Muse sent. A stated no for alcohol counts as "does not drink".
// Returns { birthYear, gender, accessNeeds (text), drinks (true, false or null), askedLasting (a Set of the lasting
// questions Whim may not ask again), ruledOut (a Map of activity id to the per-pick question whose answer ruled it
// out: company) }. Each value is null when Whim does not hold it. With no person, nothing is held.
export async function readPersonFacts(db, personId, nowMs) {
  if (personId === null) return NO_FACTS;
  const [facts, alcohol, asked, ruled] = await db.batch([
    db
      .prepare(
        `SELECT name, value FROM person_facts WHERE person_id = ?1 AND name IN ('birth_year', 'gender', 'access_needs', 'drinks')
         ORDER BY source = 'person'`,
      )
      .bind(personId),
    db.prepare("SELECT 1 AS yes FROM stated_no WHERE person_id = ?1 AND target_type = 'alcohol' LIMIT 1").bind(personId),
    db
      .prepare(
        `SELECT DISTINCT q.fact FROM questions_asked q JOIN recommendations r ON r.id = q.recommendation_id
         WHERE q.person_id = ?1 AND q.fact IN ('age', 'gender', 'access_needs', 'drinks')
           AND (q.outcome IS NOT NULL OR r.state IN ('waiting', 'served', 'withdrawn'))`,
      )
      .bind(personId),
    db
      .prepare(
        `SELECT ${keptId('r.activity_id')} AS activity_id, q.fact FROM questions_asked q JOIN recommendations r ON r.id = q.recommendation_id
         WHERE q.person_id = ?1 AND q.outcome = 'ruled_out' AND q.fact = 'company' AND q.answered_at >= ?2`,
      )
      .bind(personId, utcText(nowMs - RECENT_PICK_DAYS * DAY_MS)),
  ]);
  // Rows come Muse first, then the person, so the person's value is written last and wins.
  const held = {};
  for (const row of facts.results) held[row.name] = parse(row.value);
  const birthYear = Number.isInteger(held.birth_year) ? held.birth_year : null;
  const gender = typeof held.gender === 'string' && held.gender.trim() !== '' ? held.gender : null;
  const accessNeeds = typeof held.access_needs === 'string' && held.access_needs.trim() !== '' ? held.access_needs : null;
  let drinks = typeof held.drinks === 'boolean' ? held.drinks : null;
  if (alcohol.results.length > 0) drinks = false;
  return {
    birthYear,
    gender,
    accessNeeds,
    drinks,
    askedLasting: new Set(asked.results.map((r) => r.fact)),
    ruledOut: new Map(ruled.results.map((r) => [r.activity_id, r.fact])),
  };
}

// ---- Reading the words ----

// The group a session or opening hours are open to: 'open' (everyone), 'women', 'men', or 'other' (a group that
// is not a gender, such as members only). PROVISIONAL: a word match on the record's text.
export function groupOf(text) {
  const t = typeof text === 'string' ? text.trim().toLowerCase() : '';
  if (t === '' || /^all\b/.test(t) || /\beveryone\b/.test(t)) return 'open';
  if (/\b(women|woman|female|females|ladies|lady|girls?)\b/.test(t)) return 'women';
  if (/\b(men|man|male|males|gents|gentlemen|boys?)\b/.test(t)) return 'men';
  return 'other';
}

// The gender group of the person's words: 'women', 'men' or 'other'. PROVISIONAL: a word match. A person whose
// words name neither (non-binary, for example) does not pass a session for one gender, because the venue sets
// the rule and Whim cannot know it.
export function personGroup(text) {
  const t = typeof text === 'string' ? text.trim().toLowerCase() : '';
  if (/^f$/.test(t) || /\b(women|woman|female|lady|girl)\b/.test(t)) return 'women';
  if (/^m$/.test(t) || /\b(men|man|male|guy|boy)\b/.test(t)) return 'men';
  return 'other';
}

// True when the person's access needs say they have none.
export function noAccessNeeds(text) {
  return typeof text === 'string' && /^\s*(none|no|nope|nothing|n\/?a|no needs?|no access needs|not applicable)[\s.!]*$/i.test(text);
}

// ---- Filters ----

const optionYear = (o) => new Date(o.kind === 'fixed' ? o.start : o.from).getUTCFullYear();

// PROVISIONAL: the age a birth year gives is the age the person reaches in the year of the visit. Why: the person
// answers the question with their age, Whim stores the year minus that age, and this rule gives back the age they
// said for the rest of that year.
export function oldEnough(minAge, birthYear, year) {
  if (!Number.isInteger(minAge) || minAge <= 0 || birthYear === null) return true;
  return year - birthYear >= minAge;
}

// The eligibility filter on the times of one activity: age and the one group a time is open to.
// A time open to one gender, while Whim does not hold the person's gender, passes and is marked with its group.
export function eligibleOptions(options, activity, facts) {
  const out = [];
  for (const o of options) {
    if (!oldEnough(activity.min_age, facts.birthYear, optionYear(o))) continue;
    const group = groupOf(o.forGroup);
    if (group === 'open') out.push(o);
    else if (group === 'other') continue;
    else if (facts.gender === null) out.push({ ...o, group, groupText: o.forGroup.trim() });
    else if (personGroup(facts.gender) === group) out.push(o);
  }
  return out;
}

// True when the person states an access need.
export const hasAccessNeeds = (facts) => facts.accessNeeds !== null && !noAccessNeeds(facts.accessNeeds);

// The ability filter: with access needs held, a venue marked not step-free fails. An unknown mark passes.
export function ableOptions(options, activity, facts) {
  if (!hasAccessNeeds(facts)) return options;
  return activity.step_free === 0 ? [] : options;
}

// The filter an earlier answer to a per-pick question removes this activity under, or null.
export function ruledOutBy(activity, facts) {
  return facts.ruledOut.get(activity.id) === 'company' ? 'company' : null;
}

// ---- The must-know check ----

// The must-know facts a pick relies on that Whim does not hold: [{ fact, needs }] in the order of QUESTIONS.
// needs is what the question shows and what Whim tests the answer against later.
export function factsNeeded(activity, option, facts, inputs) {
  const out = [];
  if (Number.isInteger(activity.min_age) && activity.min_age > ASSUMED_ADULT_AGE && facts.birthYear === null)
    out.push({ fact: 'age', needs: { min_age: activity.min_age, visit_year: optionYear(option) } });
  if (option.group !== undefined) out.push({ fact: 'gender', needs: { group: option.groupText } });
  if (activity.step_free === 0 && facts.accessNeeds === null) out.push({ fact: 'access_needs', needs: { step_free: 0 } });
  if (activity.alcohol_centred === 1 && facts.drinks === null) out.push({ fact: 'drinks', needs: {} });
  if (activity.company === 'needs_company' && inputs.company === null) out.push({ fact: 'company', needs: {} });
  return out;
}

const mayAsk = (fact, facts) => PER_PICK_QUESTIONS.includes(fact) || !facts.askedLasting.has(fact);

// Chooses the pick from the ranked list (best first): the best one that relies on at most MAX_MISSING_FACTS
// missing facts. When none does, the best one (PROVISIONAL: Whim never holds a recommendation back).
// The question is the first missing fact Whim may still ask, or null.
// passed: [{ activity, option, ... }]. Returns { entry, question: { fact, needs } or null, skipped (how many
// better-ranked picks lost for relying on more facts) }.
export function choosePick(passed, facts, inputs) {
  for (const [i, entry] of passed.entries()) {
    const needed = factsNeeded(entry.activity, entry.option, facts, inputs);
    if (needed.length <= MAX_MISSING_FACTS) return { entry, question: needed.find((n) => mayAsk(n.fact, facts)) ?? null, skipped: i };
  }
  const entry = passed[0];
  const needed = factsNeeded(entry.activity, entry.option, facts, inputs);
  return { entry, question: needed.find((n) => mayAsk(n.fact, facts)) ?? null, skipped: 0 };
}

// Whether an answer rules out the pick that asked the question. facts: what Whim holds after the answer was
// stored. value: the answer to a per-pick question (true or false). Returns true when the pick is ruled out.
export function answerRulesOut(fact, needs, facts, value) {
  switch (fact) {
    case 'age':
      return !oldEnough(needs.min_age, facts.birthYear, needs.visit_year);
    case 'gender':
      return facts.gender !== null && personGroup(facts.gender) !== groupOf(needs.group);
    case 'access_needs':
      return facts.accessNeeds !== null && !noAccessNeeds(facts.accessNeeds);
    case 'drinks':
      return facts.drinks === false;
    default:
      return value === false;
  }
}
