// The rules that read the person's interview answers and "never suggest" items (PROVISIONAL placeholders until
// the taste score exists): the 7-day rest after a picture showed an activity, a named "would not do", the
// stated-no filter, the like step, and the first pick. A person with no rows gets the same pick as before.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { pickActivity, readRequestInputs, BELOW_DAILY_BAR } from '../../src/matching/index.js';
import { INTERVIEW_PICTURES } from '../../src/interview-tiles.js';
import { FakeD1, sqliteAvailable } from '../support/fake-d1.js';
import { addActivity, addRecommendation, addSession, CENTRE } from '../support/activities.js';

const skip = sqliteAvailable ? false : 'node:sqlite is not available in this Node version';

// Friday 11 December 2026, 10:00 in San Francisco.
const NOW = new Date('2026-12-11T18:00:00Z');
const at = (local) => `${local}-08:00`;
const free = (start, end) => ({ start: at(start), end: at(end) });
const SAT_EVENING = free('2026-12-12T19:00:00', '2026-12-12T23:00:00');
const HERE = { where: CENTRE, transport: 'walk' };
const PERSON = `u_${'a'.repeat(32)}`;
const OTHER = `u_${'b'.repeat(32)}`;
const DAY_MS = 86_400_000;
const utcText = (ms) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z');

async function pick(d1, args = {}, { personId = PERSON, reason = 'asked', now = NOW } = {}) {
  const read = readRequestInputs(args, now, { firstPick: reason === 'first', city: 'san_francisco' });
  assert.equal(read.ok, true, read.error);
  return pickActivity(d1, { personId, reason, inputs: read.value, now });
}
const picked = (out) => (out.pick ? out.pick.activity.public_id : null);
const removedBy = (out) => Object.fromEntries(Object.entries(out.counts.removed).filter(([, n]) => n > 0));

function person(d1, id = PERSON) {
  d1.db.prepare('INSERT INTO people (id) VALUES (?) ON CONFLICT (id) DO NOTHING').run(id);
}

// An interview row for an activity, shown daysAgo days before NOW, with an answer or none.
function choice(d1, activity, { picture = 1, position = 1, answer = null, daysAgo = 0, personId = PERSON } = {}) {
  person(d1, personId);
  const shown = utcText(NOW.getTime() - daysAgo * DAY_MS);
  d1.db
    .prepare('INSERT INTO interview_choices (person_id, picture, position, activity_id, answer, shown_at, answered_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(personId, picture, position, activity.id, answer, shown, answer === null ? null : shown);
}

function statedNo(d1, type, id, personId = PERSON) {
  person(d1, personId);
  d1.db
    .prepare("INSERT INTO stated_no (person_id, target_type, target_id, quote, stated_at) VALUES (?, ?, ?, 'never', '2026-12-10T00:00:00Z')")
    .run(personId, type, id);
}

describe('interview rest: an activity a picture showed waits 7 days', { skip }, () => {
  test('shown 6 days ago is removed and counted; shown 8 days ago passes again', async () => {
    const d1 = new FakeD1();
    const shown = addActivity(d1, { sentiment_mark: 5 });
    const other = addActivity(d1, { sentiment_mark: 3 });
    choice(d1, shown, { daysAgo: 6 });
    const out = await pick(d1, { when: [SAT_EVENING], ...HERE });
    assert.equal(picked(out), other.public_id);
    assert.deepEqual(removedBy(out), { interview_rest: 1 });

    const later = await pick(d1, { when: [free('2026-12-14T19:00:00', '2026-12-14T23:00:00')], ...HERE }, { now: new Date(NOW.getTime() + 2 * DAY_MS) });
    assert.equal(picked(later), shown.public_id);
  });
});

describe('would not do', { skip }, () => {
  test('an activity the person named as one they would not do is never picked, even after the rest', async () => {
    const d1 = new FakeD1();
    const no = addActivity(d1, { sentiment_mark: 5 });
    const other = addActivity(d1, { sentiment_mark: 3 });
    choice(d1, no, { picture: 2, answer: 'would_not_do', daysAgo: 30 });
    const out = await pick(d1, { when: [SAT_EVENING], ...HERE });
    assert.equal(picked(out), other.public_id);
    assert.deepEqual(removedBy(out), { would_not_do: 1 });
  });
});

describe('stated no', { skip }, () => {
  test('a stated no removes the activity, every activity of a kind, or every activity centred on alcohol', async () => {
    for (const [type, idOf, expectRemoved] of [
      ['activity', (a) => a.public_id, 1],
      ['kind', () => 'live_shows', 2],
      ['alcohol', () => 'alcohol_centred', 2],
      ['genre', () => 'jazz', 1],
      ['venue', () => 'v1', 1],
    ]) {
      const d1 = new FakeD1();
      const target = addActivity(d1, { sentiment_mark: 5, kind: 'live_shows', alcohol_centred: 1, genre: 'jazz', venue_id: 'v1' });
      addActivity(d1, { sentiment_mark: 5, kind: 'live_shows', alcohol_centred: 1 });
      const safe = addActivity(d1, { sentiment_mark: 3, kind: 'outdoors', alcohol_centred: 0 });
      statedNo(d1, type, idOf(target));
      const out = await pick(d1, { when: [SAT_EVENING], ...HERE });
      assert.deepEqual(removedBy(out), { stated_no: expectRemoved }, type);
      if (expectRemoved === 2) assert.equal(picked(out), safe.public_id, type);
      else assert.notEqual(picked(out), target.public_id, type);
    }
  });

  test('an activity with an unknown alcohol mark passes the alcohol stated no', async () => {
    const d1 = new FakeD1();
    const unknown = addActivity(d1, { sentiment_mark: 5, alcohol_centred: null });
    statedNo(d1, 'alcohol', 'alcohol_centred');
    assert.equal(picked(await pick(d1, { when: [SAT_EVENING], ...HERE })), unknown.public_id);
  });
});

describe('the like step (provisional)', { skip }, () => {
  test('a like raises every activity of the same kind by one mark, and changes the winner', async () => {
    const d1 = new FakeD1();
    const liked = addActivity(d1, { sentiment_mark: 3, kind: 'wellbeing' });
    const sameKind = addActivity(d1, { sentiment_mark: 4, kind: 'wellbeing' });
    const otherKind = addActivity(d1, { sentiment_mark: 4, kind: 'film', public_id: 'zz_film' });
    // Before any like, the two mark-4 activities tie, and the fixed order picks one of them.
    const before = await pick(d1, { when: [SAT_EVENING], ...HERE });
    assert.ok([sameKind.public_id, otherKind.public_id].includes(picked(before)));
    // The liked activity was shown long ago, so it is back in play, and its kind now ranks one mark higher.
    choice(d1, liked, { answer: 'would_do', daysAgo: 30 });
    const out = await pick(d1, { when: [SAT_EVENING], ...HERE });
    assert.equal(picked(out), sameKind.public_id);
    assert.equal(out.pick.rankMark, 5);
  });

  test('the like step stacks with the far step', async () => {
    const d1 = new FakeD1();
    const liked = addActivity(d1, { sentiment_mark: 3, kind: 'wellbeing' });
    // About 1.6 km from the centre on foot is about 26 minutes, past a normal reach of 10.
    const far = addActivity(d1, { sentiment_mark: 4, kind: 'wellbeing', normal_reach_minutes: 10, latitude: 37.8025 });
    choice(d1, liked, { answer: 'would_do', daysAgo: 30 });
    d1.db.prepare('UPDATE activities SET sentiment_mark = 1 WHERE id = ?').run(liked.id);
    const out = await pick(d1, { when: [SAT_EVENING], ...HERE });
    assert.equal(picked(out), far.public_id);
    assert.equal(out.pick.rankMark, 4);
  });

  test('the daily bar reads the mark after the like step', async () => {
    const d1 = new FakeD1();
    const liked = addActivity(d1, { sentiment_mark: 1, kind: 'film' });
    const three = addActivity(d1, { sentiment_mark: 3, kind: 'film' });
    const daily = await pick(d1, {}, { reason: 'daily' });
    assert.equal(daily.resultReason, BELOW_DAILY_BAR);
    choice(d1, liked, { answer: 'would_do', daysAgo: 30 });
    assert.equal(picked(await pick(d1, {}, { reason: 'daily' })), three.public_id);
  });
});

describe('a person with no answers', { skip }, () => {
  test('gets the same pick and counts as before, whatever another person stated', async () => {
    const build = () => {
      const d1 = new FakeD1();
      for (const [id, kind] of [['p1', 'film'], ['p2', 'film'], ['p3', 'outdoors'], ['p4', 'live_shows']]) addActivity(d1, { public_id: id, kind, sentiment_mark: 4 });
      return d1;
    };
    const plain = build();
    const busy = build();
    const [p1] = busy.rows("SELECT id FROM activities WHERE public_id = 'p1'");
    statedNo(busy, 'kind', 'film', OTHER);
    choice(busy, p1, { answer: 'would_do', personId: OTHER });
    for (const d1 of [plain, busy]) person(d1, PERSON);
    const a = await pick(plain, { when: [SAT_EVENING], ...HERE });
    const b = await pick(busy, { when: [SAT_EVENING], ...HERE });
    assert.equal(picked(b), picked(a));
    assert.deepEqual(b.counts, a.counts);
    assert.deepEqual(removedBy(b), {});
    assert.equal(b.pick.rankMark, a.pick.rankMark);
  });
});

describe('the first pick', { skip }, () => {
  test('with no free times it looks 7 days ahead, and can return an event that starts days ahead', async () => {
    const d1 = new FakeD1();
    // An event on Tuesday 15 December at 19:00, four days ahead. The always-open activity has a lower mark.
    const event = addActivity(d1, { hours_kind: null, sentiment_mark: 5, kind: 'live_shows' });
    addSession(d1, event.id, { starts_at: '2026-12-16T03:00:00Z', ends_at: '2026-12-16T05:00:00Z' });
    addActivity(d1, { sentiment_mark: 3 });
    const asked = await pick(d1, HERE, { reason: 'asked' });
    assert.notEqual(picked(asked), event.public_id, 'an asked request with no free times looks only until 02:00');
    const first = await pick(d1, HERE, { reason: 'first' });
    assert.equal(picked(first), event.public_id);
    assert.equal(first.pick.slotStartsAt, '2026-12-16T03:00:00Z');
  });

  test('has no daily bar', async () => {
    const d1 = new FakeD1();
    const low = addActivity(d1, { sentiment_mark: 2 });
    assert.equal((await pick(d1, HERE, { reason: 'daily' })).resultReason, BELOW_DAILY_BAR);
    assert.equal(picked(await pick(d1, HERE, { reason: 'first' })), low.public_id);
  });

  test('places an any-time activity only in the next 7 days, as a daily check does', async () => {
    const d1 = new FakeD1();
    const always = addActivity(d1, { sentiment_mark: 5 });
    const later = [free('2026-12-22T10:00:00', '2026-12-22T18:00:00')];
    assert.equal(picked(await pick(d1, { when: later, ...HERE }, { reason: 'asked' })), always.public_id);
    assert.equal(picked(await pick(d1, { when: later, ...HERE }, { reason: 'first' })), null);
  });

  test('never picks one of the activities the pictures showed, and a liked kind changes which activity wins', async () => {
    const d1 = new FakeD1();
    const shown = addActivity(d1, { sentiment_mark: 5, kind: 'outdoors' });
    const filmA = addActivity(d1, { sentiment_mark: 4, kind: 'film' });
    const walk = addActivity(d1, { sentiment_mark: 4, kind: 'outdoors' });
    choice(d1, shown, { answer: 'would_do', daysAgo: 0 });
    const out = await pick(d1, HERE, { reason: 'first' });
    assert.equal(picked(out), walk.public_id);
    assert.notEqual(picked(out), filmA.public_id);
    assert.equal(out.counts.removed.interview_rest, 1);
  });

  test('the query treats a first pick as asked: the day\'s waiting daily pick of the same activity stays in play', async () => {
    const d1 = new FakeD1();
    const only = addActivity(d1, { sentiment_mark: 5 });
    addRecommendation(d1, { personId: PERSON, activityId: only.id, state: 'waiting', createdAt: '2026-12-11T17:00:00Z', localDay: '2026-12-11', reason: 'daily' });
    assert.equal(picked(await pick(d1, HERE, { reason: 'first' })), only.public_id);
    assert.equal(picked(await pick(d1, HERE, { reason: 'daily' })), null);
  });
});

describe('tile venue: a first pick is never a tile or another activity at a tile\'s venue', { skip }, () => {
  // The live case of 12 December 2026: sf2719 (roller skating sessions) and another listing at the same venue.
  const TILE = INTERVIEW_PICTURES[0].tiles[0].id;
  const OTHER_TILE = INTERVIEW_PICTURES[1].tiles[0].id;
  const VENUE = 'osm:way/248782086';

  test('removes a tile and a same-venue activity on a first pick, even with the best mark and the rest passed', async () => {
    const d1 = new FakeD1();
    const tile = addActivity(d1, { public_id: TILE, sentiment_mark: 5, venue_id: VENUE });
    addActivity(d1, { public_id: 'disco', sentiment_mark: 5, venue_id: VENUE, kind: 'social_and_games' });
    const fresh = addActivity(d1, { public_id: 'fresh', sentiment_mark: 3, venue_id: 'osm:way/1' });
    // The picture showed the tile 30 days ago, so the interview rest has passed.
    choice(d1, tile, { answer: 'would_do', daysAgo: 30 });
    const out = await pick(d1, HERE, { reason: 'first' });
    assert.equal(picked(out), fresh.public_id);
    assert.deepEqual(removedBy(out), { tile_venue: 2 });
    // The filter sits right after interview_rest in the counts.
    const order = Object.keys(out.counts.removed);
    assert.equal(order.indexOf('tile_venue'), order.indexOf('interview_rest') + 1);
  });

  test('an ask and a daily request can still return the same-venue activity, and the filter counts 0', async () => {
    const d1 = new FakeD1();
    addActivity(d1, { public_id: TILE, sentiment_mark: 2, venue_id: VENUE });
    const disco = addActivity(d1, { public_id: 'disco', sentiment_mark: 5, venue_id: VENUE });
    addActivity(d1, { public_id: 'fresh', sentiment_mark: 3 });
    for (const reason of ['asked', 'daily']) {
      const out = await pick(d1, HERE, { reason });
      assert.equal(picked(out), disco.public_id, reason);
      assert.equal(out.counts.removed.tile_venue, 0, reason);
    }
  });

  test('null venue ids do not match each other: a tile with no venue blocks only itself', async () => {
    const d1 = new FakeD1();
    addActivity(d1, { public_id: TILE, sentiment_mark: 5, venue_id: null });
    addActivity(d1, { public_id: OTHER_TILE, sentiment_mark: 5, venue_id: null });
    const noVenue = addActivity(d1, { public_id: 'novenue', sentiment_mark: 5, venue_id: null });
    addActivity(d1, { public_id: 'low', sentiment_mark: 2 });
    const out = await pick(d1, HERE, { reason: 'first' });
    assert.equal(picked(out), noVenue.public_id);
    assert.deepEqual(removedBy(out), { tile_venue: 2 });
  });

  test('a person with no interview rows, and a call with no person, still get the filter on a first pick', async () => {
    const d1 = new FakeD1();
    addActivity(d1, { public_id: TILE, sentiment_mark: 5, venue_id: VENUE });
    addActivity(d1, { public_id: 'disco', sentiment_mark: 5, venue_id: VENUE });
    const fresh = addActivity(d1, { public_id: 'fresh', sentiment_mark: 3 });
    person(d1, PERSON);
    for (const personId of [PERSON, null]) {
      const out = await pick(d1, HERE, { reason: 'first', personId });
      assert.equal(picked(out), fresh.public_id, String(personId));
      assert.deepEqual(removedBy(out), { tile_venue: 2 }, String(personId));
    }
  });
});
