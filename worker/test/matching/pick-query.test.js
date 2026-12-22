// The pick query after migration 0008 (src/matching/query.js) gives the same picks as the query before it
// (test/support/old-pick-query.js), on the full record set, for people with and without interview answers, past
// picks, replies and stated no's. It also checks that SQLite plans the person checks as index seeks, which is what
// keeps the rows a pick reads low (D1 counts every row a statement visits).
import { describe, test, before } from 'node:test';
import assert from 'node:assert/strict';
import { FakeD1, sqliteAvailable } from '../support/fake-d1.js';
import { addInterviewAnswer, addRecommendation } from '../support/activities.js';
import { OLD_CANDIDATES_SQL } from '../support/old-pick-query.js';
import { CANDIDATES_SQL, readCandidates } from '../../src/matching/query.js';
import { pickActivity } from '../../src/matching/index.js';
import { readRequestInputs } from '../../src/matching/inputs.js';

const skip = sqliteAvailable ? false : 'node:sqlite is not available in this Node version';

const NOW = new Date('2026-12-11T18:00:00Z');
const TODAY = '2026-12-11';
const id = (c) => `u_${c.repeat(32)}`;
const NO_INTERVIEW = id('a');
const INTERVIEW = id('b');
const FULL = id('c');
const NOBODY = null;

// The same database, with the old query in place of the new one. Every other statement is unchanged. The new query
// also carries each activity's opening hours and closed dates, which other statements read before, so they are added
// to the old query's rows (test/matching/hours-options.test.js covers them).
const OLD_WITH_HOURS = `SELECT o.*,
    (SELECT CASE WHEN count(*) > 0 THEN json_group_array(json_array(weekday, opens, closes, time_zone, for_group) ORDER BY id) END
     FROM opening_hours WHERE activity_id = o.id) AS hours_json,
    CASE WHEN o.id IS NOT NULL THEN (SELECT json_group_array(closed_on) FROM closed_dates
      WHERE activity_id = o.id AND closed_on >= '2026-12-10') END AS closed_json
  FROM (${OLD_CANDIDATES_SQL}) o`;
const withOldQuery = (d1) => {
  const old = Object.create(d1);
  old.prepare = (sql) => d1.prepare(sql === CANDIDATES_SQL ? OLD_WITH_HOURS : sql);
  return old;
};

function days(from, n, startHour, endHour) {
  const out = [];
  for (let d = 0; d < n; d++) {
    const day = new Date(Date.parse(`${from}T00:00:00Z`) + d * 86400000).toISOString().slice(0, 10);
    out.push({ start: `${day}T${startHour}:00:00-08:00`, end: `${day}T${endHour}:00:00-08:00` });
  }
  return out;
}

// Requests of every shape the query sees: tonight, a daily check across three weeks, a first pick, free times that
// cross UTC midnight or last several days, a budget, and going alone.
const REQUESTS = [
  ['asked tonight', 'asked', { when: [{ start: '2026-12-11T17:00:00-08:00', end: '2026-12-11T23:00:00-08:00' }] }],
  ['daily, three weeks', 'daily', { when: days('2026-12-11', 21, '10', '22') }],
  ['first pick', 'first', {}],
  ['long weekend and a late night', 'asked', {
    when: [
      { start: '2026-12-12T09:00:00-08:00', end: '2026-12-14T23:00:00-08:00' },
      { start: '2026-12-18T20:00:00-08:00', end: '2026-12-19T02:00:00-08:00' },
    ],
  }],
  ['budget, alone', 'asked', { when: days('2026-12-12', 3, '12', '20'), budget: 20, company: 'alone' }],
];

describe('the pick query after migration 0008', { skip }, () => {
  let d1;
  before(async () => {
    d1 = new FakeD1({ activities: true });
    // The activities that pass for a person with no rows, so each person's rows below remove something.
    const inputs = readRequestInputs(REQUESTS[1][2], NOW, { city: 'san_francisco' }).value;
    const passing = [...new Set((await baseline(d1, inputs)).map((r) => r.id))];
    assert.ok(passing.length > 200, String(passing.length));
    const pick = (i) => passing[(i * 7) % passing.length];
    const row = (activityId) => d1.rows('SELECT public_id, kind, genre, venue_id FROM activities WHERE id = ?', activityId)[0];

    d1.db.prepare('INSERT INTO people (id, joined_at) VALUES (?, ?)').run(NO_INTERVIEW, '2026-12-01T00:00:00Z');
    for (const person of [INTERVIEW, FULL]) {
      // Picture 1 three weeks ago and picture 2 three days ago, which rests its activities.
      for (let i = 0; i < 32; i++) {
        const answer = i % 3 === 0 ? 'would_do' : i % 3 === 1 ? 'would_not_do' : null;
        const picture = i < 16 ? 1 : 2;
        const at = picture === 1 ? '2026-11-20T12:00:00Z' : '2026-12-08T12:00:00Z';
        addInterviewAnswer(d1, { personId: person, activityId: pick(i), answer, picture, position: (i % 16) + 1, at });
      }
    }
    // FULL also has past picks in every state, replies, and a stated no of every kind.
    const recs = [
      ['waiting', 'daily', '2026-12-11T16:00:00Z', TODAY],
      ['served', 'asked', '2026-12-06T16:00:00Z', '2026-12-06'],
      ['expired', 'daily', '2026-12-01T16:00:00Z', '2026-12-01'],
      ['dropped', 'daily', '2026-12-11T15:00:00Z', TODAY],
      ['dropped', 'daily', '2026-12-08T15:00:00Z', '2026-12-08'],
      ['withdrawn', 'asked', '2026-12-09T15:00:00Z', '2026-12-09'],
      ['served', 'asked', '2026-10-20T15:00:00Z', '2026-10-20'],
    ];
    recs.forEach(([state, reason, createdAt, localDay], i) => {
      const r = addRecommendation(d1, { personId: FULL, activityId: pick(40 + i), state, reason, createdAt, localDay });
      if (state === 'served' || state === 'expired') {
        d1.db
          .prepare('INSERT INTO replies (recommendation_id, person_id, answer, replied_at) VALUES (?, ?, ?, ?)')
          .run(r, FULL, i % 2 === 0 ? 'yes' : 'not_now', createdAt);
      }
    });
    const withGenre = passing.map(row).find((a) => a.genre !== null);
    const withVenue = passing.map(row).find((a) => a.venue_id !== null);
    const nos = [
      ['activity', row(pick(60)).public_id],
      ['kind', row(pick(61)).kind],
      ['genre', withGenre.genre],
      ['venue', withVenue.venue_id],
      ['alcohol', 'alcohol_centred'],
    ];
    for (const [type, target] of nos) {
      d1.db
        .prepare("INSERT INTO stated_no (person_id, target_type, target_id, quote, stated_at) VALUES (?, ?, ?, 'test', '2026-12-05T12:00:00Z')")
        .run(FULL, type, target);
    }
  });

  // The candidate rows of the old query for a person with no rows.
  async function baseline(db, inputs) {
    const out = await readCandidates(withOldQuery(db), paramsFor(null, 'daily', inputs));
    return out.candidates;
  }

  for (const [name, reason, args] of REQUESTS) {
    for (const [label, person] of [['no person', NOBODY], ['no interview', NO_INTERVIEW], ['interview done', INTERVIEW], ['interview, picks, replies and stated no\'s', FULL]]) {
      test(`${name}, ${label}: the same pick, ranking and filter counts as before`, async () => {
        const inputs = readRequestInputs(args, NOW, { firstPick: reason === 'first', city: 'san_francisco' }).value;
        const args2 = { personId: person, reason, inputs, now: NOW };
        const before = await pickActivity(withOldQuery(d1), args2);
        const after = await pickActivity(d1, args2);
        assert.deepEqual(after, before);
        // The rows themselves match too, whatever order SQLite returns them in.
        const p = paramsFor(person, reason, inputs);
        const sortRows = (rows) => rows.map((r) => JSON.stringify(r)).sort();
        const [o, n] = [await readCandidates(withOldQuery(d1), p), await readCandidates(d1, p)];
        assert.deepEqual(sortRows(n.counts), sortRows(o.counts));
        assert.deepEqual(sortRows(n.candidates), sortRows(o.candidates));
      });
    }
  }

  test('the person rows remove activities, so the comparison above covers each person filter', async () => {
    const seen = {};
    for (const [, reason, args] of REQUESTS) {
      const inputs = readRequestInputs(args, NOW, { firstPick: reason === 'first', city: 'san_francisco' }).value;
      const out = await pickActivity(d1, { personId: FULL, reason, inputs, now: NOW });
      for (const [k, v] of Object.entries(out.counts.removed)) seen[k] = (seen[k] ?? 0) + v;
    }
    for (const filter of ['stated_no', 'would_not_do', 'interview_rest', 'recent_pick', 'tile_venue', 'cost', 'company', 'availability'])
      assert.ok(seen[filter] > 0, `${filter} removed nothing`);
  });

  test('SQLite plans the person checks and the free-time check as index seeks', () => {
    const plan = d1
      .rows(`EXPLAIN QUERY PLAN ${CANDIDATES_SQL}`.replace(/\?(\d+)/g, 'NULL'))
      .map((r) => r.detail)
      .join('\n');
    // The person's interview rows, recent picks and stated nos for an activity are read once, by the person, and kept.
    for (const [name, seek] of [
      ['interview', /interview_choices_person_activity \(person_id=\?\)/],
      ['recent', /recommendations_person \(person_id=\? AND local_day>\?\)/],
      ['named_no', /stated_no_1 \(person_id=\? AND target_type=\?\)/],
    ]) {
      assert.equal(plan.split(`MATERIALIZE ${name}\n`).length, 2, name);
      assert.match(plan.split(`MATERIALIZE ${name}\n`)[1].split('\n')[0], seek, name);
    }
    assert.equal(plan.match(/stated_no_1 \(person_id=\? AND target_type=\? AND target_id=\?\)/g).length, 3);
    // No scan of a whole table but the activities themselves.
    assert.equal(plan.match(/SCAN (activities|recommendations|interview_choices|stated_no|sessions|k|n|r|c|s)\b/g)?.filter((l) => l !== 'SCAN k').length ?? 0, 0);
    assert.match(plan, /SEARCH f USING AUTOMATIC COVERING INDEX \(d=\?\)/);
    // The old plans: the person's interview rows for every activity, and every person's picks of each activity.
    assert.doesNotMatch(plan, /interview_choices_2 \(person_id=\?\)/);
    assert.doesNotMatch(plan, /recommendations_activity/);
  });
});

// The values readCandidates gets from pickActivity, for the direct row comparison.
function paramsFor(personId, reason, inputs) {
  const utc = (ms) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z');
  const nowMs = NOW.getTime();
  return {
    now: utc(nowMs),
    budgetCents: inputs.budgetCents,
    company: inputs.company,
    personId,
    freeTimes: JSON.stringify(inputs.freeTimes.map((f) => ({ s: utc(f.startMs), e: utc(f.endMs) }))),
    recentCutoff: utc(nowMs - 30 * 86400000),
    localDay: inputs.localDay,
    reason: reason === 'daily' ? 'daily' : 'asked',
    city: 'san_francisco',
    lastEnd: utc(Math.max(...inputs.freeTimes.map((f) => f.endMs))),
    interviewRestCutoff: utc(nowMs - 7 * 86400000),
    tileIds: null,
    samePlaceCutoff: utc(nowMs - 7 * 86400000),
  };
}
