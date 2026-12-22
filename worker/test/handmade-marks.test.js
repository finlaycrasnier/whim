// The hand-made records (the *-records.json files with no "collected" in the name) hold a sentiment mark each.
// These tests check the marks are in range, that the rule in scripts/set-handmade-marks.mjs gives them, that the
// SQL for the live database matches them, and that matching reads them.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  DATA_DIR, SQL_FILE, buildSql, fillFile, handmadeFiles, indexCollected, markFor, medianOf, readHandmade,
} from '../scripts/set-handmade-marks.mjs';
import { pickActivity, rankMark, readRequestInputs } from '../src/matching/index.js';
import { FakeD1, sqliteAvailable } from './support/fake-d1.js';
import { addActivity } from './support/activities.js';

const skip = sqliteAvailable ? false : 'node:sqlite is not available in this Node version';

const sources = readHandmade();
const handmade = sources.flatMap((s) => s.doc.records);
// The marks were computed from the evidence files and the collected records, which the public repo leaves out.
const noCollected = sources.every((s) => Object.keys(s.evidence).length > 0 && s.collectedRecords.length > 0)
  ? false
  : 'planning/data/*-evidence.json and *-collected-records.json are not in this clone (the public repo leaves them out)';

describe('hand-made marks: the records', () => {
  test('there are hand-made files, and 44 records between them', () => {
    assert.deepEqual(handmadeFiles(), ['sf-records.json', 'watford-records.json']);
    assert.equal(handmade.length, 44);
  });

  test('every hand-made record has a whole mark from 1 to 5, a reason, a date and a page list', () => {
    for (const r of handmade) {
      const s = r.sentiment;
      assert.ok(s, `${r.id} has no sentiment`);
      assert.ok(Number.isInteger(s.mark) && s.mark >= 1 && s.mark <= 5, `${r.id}: mark ${s.mark}`);
      assert.ok(typeof s.reason === 'string' && s.reason.length > 12, `${r.id}: reason`);
      assert.match(s.date, /^\d{4}-\d{2}-\d{2}$/, `${r.id}: date`);
      assert.ok(Array.isArray(s.pages), `${r.id}: pages`);
    }
  });

  test('a mark that rests on a page of the record names that page', () => {
    const { signals } = JSON.parse(readFileSync(join(DATA_DIR, 'handmade-sentiment-signals.json'), 'utf8'));
    const ids = Object.keys(signals).sort();
    assert.ok(ids.length > 0);
    for (const r of handmade) {
      assert.deepEqual(r.sentiment.pages, signals[r.id] ? [signals[r.id].url] : [], r.id);
    }
  });

  test('the rule gives the stored marks again, so nothing has drifted', { skip: noCollected }, () => {
    for (const { doc, evidence, signals, collectedRecords } of sources) {
      const bare = { ...doc, records: doc.records.map(({ sentiment, ...rest }) => rest) };
      const changed = fillFile(bare, { evidence, signals, collectedRecords });
      assert.equal(changed.length, doc.records.length);
      assert.deepEqual(bare.records, doc.records);
    }
  });

  test('a record with a sell-out line holds the mark the rule gives it', () => {
    const { signals } = JSON.parse(readFileSync(join(DATA_DIR, 'handmade-sentiment-signals.json'), 'utf8'));
    const index = indexCollected([]);
    const listed = handmade.filter((r) => signals[r.id]);
    assert.equal(listed.length, Object.keys(signals).length);
    for (const r of listed) assert.deepEqual(r.sentiment, markFor(r, { signal: signals[r.id], index, date: r.sentiment.date }), r.id);
  });

  test('filling a second time changes nothing', () => {
    for (const { doc, evidence, signals, collectedRecords } of sources) {
      const copy = structuredClone(doc);
      assert.deepEqual(fillFile(copy, { evidence, signals, collectedRecords }), []);
      assert.deepEqual(copy, doc);
    }
  });

  test('a hand-made mark is dated before the collected marks, so the collector still reads the collected ones first', () => {
    for (const r of handmade) assert.ok(r.sentiment.date <= '2026-12-01', `${r.id}: ${r.sentiment.date}`);
  });
});

describe('hand-made marks: the rule', () => {
  test('filling a file marks only the records with no mark, from made-up evidence and collected records', () => {
    const kept = { mark: 5, reason: 'Set before this run.', date: '2026-11-01', pages: [] };
    const doc = {
      records: [
        { id: 'x1', act_id: null, organiser_id: null, place_name: 'Made-up Hall' },
        { id: 'x2', act_id: null, organiser_id: null, place_name: 'Nowhere' },
        { id: 'x3', act_id: null, organiser_id: null, place_name: 'Nowhere', sentiment: kept },
      ],
    };
    const evidence = { x1: { checked: '2026-12-01' }, x2: { checked: '2026-11-29' } };
    const signals = { x2: { kind: 'sells_out', url: 'https://example.com/x2' } };
    const collectedRecords = [2, 4, 5].map((mark) => ({ act_id: null, organiser_id: null, place_name: 'MADE-UP HALL', sentiment: { mark } }));
    assert.deepEqual(fillFile(doc, { evidence, signals, collectedRecords }), ['x1', 'x2']);
    assert.deepEqual(doc.records.map((r) => [r.sentiment.mark, r.sentiment.date, r.sentiment.pages]), [
      [4, '2026-12-01', []], [4, '2026-11-29', ['https://example.com/x2']], [5, '2026-11-01', []],
    ]);
    assert.match(doc.records[0].sentiment.reason, /the median of 3 stored marks/);
    assert.deepEqual(fillFile(doc, { evidence, signals, collectedRecords }), []);
    assert.throws(() => fillFile({ records: [{ id: 'x4' }] }, { evidence, signals, collectedRecords }), /x4: the evidence file has no checked date/);
  });

  test('the median takes the lower middle mark', () => {
    assert.equal(medianOf([]), null);
    assert.equal(medianOf([5]), 5);
    assert.equal(medianOf([3, 4]), 3);
    assert.equal(medianOf([4, 4, 3, 5]), 4);
  });

  test('the first step that applies gives the mark: own evidence, then the act, the organiser, the venue, then 3', () => {
    const collected = [
      { act_id: 'act:a', organiser_id: 'org:o', place_name: 'Hall', sentiment: { mark: 5 } },
      { act_id: null, organiser_id: 'org:o', place_name: 'Hall', sentiment: { mark: 2 } },
      { act_id: null, organiser_id: 'org:other', place_name: 'Barn', sentiment: { mark: 4 } },
    ];
    const index = indexCollected(collected);
    const base = { id: 'x', act_id: null, organiser_id: null, place_name: 'Nowhere' };
    const date = '2026-12-01';
    const mark = (record, signal) => markFor({ ...base, ...record }, { signal, index, date }).mark;
    assert.equal(mark({ act_id: 'act:a', organiser_id: 'org:o' }), 5);
    assert.equal(mark({ organiser_id: 'org:o' }), 2);
    assert.equal(mark({ place_name: 'BARN' }), 4);
    assert.equal(mark({}), 3);
    assert.equal(mark({ act_id: 'act:a' }, { kind: 'sells_out', url: 'https://example.com' }), 4);
    assert.throws(() => mark({}, { kind: 'rating', rating: 4.6, reviews: 2000, url: 'https://example.com' }));
  });
});

describe('hand-made marks: the SQL for the live database', () => {
  test('the file holds one guarded update per record and matches the stored marks', () => {
    const sql = readFileSync(SQL_FILE, 'utf8');
    assert.equal(sql, buildSql(handmade));
    const updates = sql.split('\n').filter((l) => l.startsWith('UPDATE'));
    assert.equal(updates.length, 44);
    for (const u of updates) assert.match(u, / WHERE public_id = '[a-z0-9]+' AND sentiment_mark IS NULL;$/);
  });

  test('on a database that holds the records with no mark, it sets every mark, and a second run writes nothing', { skip }, () => {
    const d1 = new FakeD1({ activities: true });
    const ids = handmade.map((r) => r.id);
    const marked = (db) => db.prepare(`SELECT public_id, sentiment_mark FROM activities WHERE public_id IN (${ids.map(() => '?').join(',')})`).all(...ids);
    // The loaded records already hold the marks. Empty them, as the live database is today.
    d1.db.exec(`UPDATE activities SET sentiment_mark = NULL, sentiment_reason = NULL, sentiment_on = NULL, sentiment_pages = NULL WHERE public_id IN (${ids.map((i) => `'${i}'`).join(',')})`);
    assert.ok(marked(d1.db).every((r) => r.sentiment_mark === null));
    const updates = readFileSync(SQL_FILE, 'utf8').split('\n').filter((l) => l.startsWith('UPDATE'));
    const run = () => updates.reduce((n, u) => n + Number(d1.db.prepare(u).run().changes), 0);
    assert.equal(run(), 44);
    assert.equal(run(), 0);
    const byId = new Map(marked(d1.db).map((r) => [r.public_id, r.sentiment_mark]));
    for (const r of handmade) assert.equal(byId.get(r.id), r.sentiment.mark, r.id);
  });
});

describe('hand-made marks: matching reads them', { skip }, () => {
  test('the loaded rows hold the marks, and the rank mark is the stored mark, not the neutral 3', () => {
    const d1 = new FakeD1({ activities: true });
    let fours = 0;
    for (const r of handmade) {
      const row = d1.db.prepare('SELECT * FROM activities WHERE public_id = ?').get(r.id);
      assert.equal(row.sentiment_mark, r.sentiment.mark, r.id);
      assert.equal(rankMark(row, 0), r.sentiment.mark, r.id);
      if (r.sentiment.mark === 4) fours += 1;
    }
    assert.ok(fours > 0, 'some hand-made record holds a mark above 3');
  });

  test('a pick takes the hand-made record with the higher mark over one with the lower mark', async () => {
    const high = handmade.find((r) => r.sentiment.mark === 4 && r.id.startsWith('sf'));
    const low = handmade.find((r) => r.sentiment.mark === 3 && r.id.startsWith('sf'));
    const d1 = new FakeD1();
    addActivity(d1, { public_id: low.id, sentiment_mark: low.sentiment.mark });
    addActivity(d1, { public_id: high.id, sentiment_mark: high.sentiment.mark });
    const now = new Date('2026-12-11T18:00:00Z');
    const read = readRequestInputs({ when: [{ start: '2026-12-12T09:00:00-08:00', end: '2026-12-12T23:00:00-08:00' }], where: { latitude: 37.788, longitude: -122.4075 }, transport: 'walk' }, now, { city: 'san_francisco' });
    assert.equal(read.ok, true, read.error);
    const out = await pickActivity(d1, { personId: null, reason: 'asked', inputs: read.value, now });
    assert.equal(out.pick.activity.public_id, high.id);
  });
});
