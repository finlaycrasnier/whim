// What a reload costs in D1 rows written: the cards and vector load files write nothing for unchanged rows, and
// scripts/estimate-writes.mjs counts what a load file would write. test/database.test.js covers the activities load.
import { test, describe, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cardsSql } from '../scripts/build-cards.mjs';
import { activateSql, vectorSql } from '../scripts/embed-activities.mjs';
import { estimateWrites } from '../scripts/estimate-writes.mjs';
import { FakeD1, MIGRATIONS, sqliteAvailable } from './support/fake-d1.js';
import { addActivity } from './support/activities.js';

const skip = sqliteAvailable ? false : 'node:sqlite is not available in this Node version';

const rowsChanged = (d1, sql) => {
  const before = d1.db.prepare('SELECT total_changes() AS n').get().n;
  d1.db.exec(sql);
  return d1.db.prepare('SELECT total_changes() AS n').get().n - before;
};

const facts = { hook: 'h', where: 'w', when: 'Sat', cost: '$1', time: '1 hour' };
const card = (publicId, key, hash, bytes = 1000) => ({ sessionKey: key, fileName: `${publicId}-${key}-${hash}.jpg`, hash, bytes, facts });

describe('the cards load file', { skip }, () => {
  test('a second run writes no rows, and a changed card is written again', () => {
    const d1 = new FakeD1();
    addActivity(d1, { public_id: 'sf9001' });
    const plan = [{ publicId: 'sf9001', cards: [card('sf9001', 'sat', '0123abcd'), card('sf9001', 'sun', '89abcdef')] }];
    assert.equal(rowsChanged(d1, cardsSql(plan).sql), 2);
    assert.equal(rowsChanged(d1, cardsSql(plan).sql), 0);
    plan[0].cards[1] = card('sf9001', 'sun', 'fedcba98', 2000);
    assert.equal(rowsChanged(d1, cardsSql(plan).sql), 1);
    assert.deepEqual(d1.rows('SELECT session_key, hash, bytes FROM cards ORDER BY session_key'), [
      { session_key: 'sat', hash: '0123abcd', bytes: 1000 },
      { session_key: 'sun', hash: 'fedcba98', bytes: 2000 },
    ]);
  });
});

describe('the vector load file', { skip }, () => {
  const VERSION = 'test-model/texts-v1';
  const vector = (x) => Float32Array.from([x, 0, 0, 1 - x]);
  const row = (id, text = 'A walk.', fingerprint = 'f1') => ({ id, text, fingerprint, readBy: 'checked' });

  test('a second run writes no rows, a changed text or vector is written again, and the version is set once', () => {
    const d1 = new FakeD1();
    addActivity(d1, { public_id: 'sf9101' });
    addActivity(d1, { public_id: 'sf9102' });
    const file = (rows) => [...rows.map(([r, v]) => vectorSql(VERSION, r, v)), activateSql(VERSION, rows.map(([r]) => r.id))].join('\n');
    const first = [[row('sf9101'), vector(0.5)], [row('sf9102'), vector(0.25)]];
    // Two vectors and the settings row.
    assert.equal(rowsChanged(d1, file(first)), 3);
    assert.equal(rowsChanged(d1, file(first)), 0);
    // A new title changes the activity text while the source fingerprint stays the same: the vector is written again.
    d1.db.exec("UPDATE activity_vectors SET created_at = '2026-01-01T00:00:00Z'");
    const second = [[row('sf9101', 'A new walk.'), vector(0.5)], [row('sf9102'), vector(0.75)]];
    assert.equal(rowsChanged(d1, file(second)), 2);
    const stored = d1.rows('SELECT a.public_id, v.activity_text, hex(v.vector) AS hex, v.created_at FROM activity_vectors v JOIN activities a ON a.id = v.activity_id ORDER BY a.public_id');
    assert.deepEqual(stored.map((r) => r.activity_text), ['A new walk.', 'A walk.']);
    assert.equal(stored[1].hex, Buffer.from(vector(0.75).buffer).toString('hex').toUpperCase());
    // A changed vector gets a new created_at, as the INSERT OR REPLACE of before gave it.
    assert.ok(stored.every((r) => r.created_at !== '2026-01-01T00:00:00Z'));
    assert.equal(d1.rows('SELECT active_embedding_version AS v FROM settings')[0].v, VERSION);
  });
});

describe('the estimate of rows written', { skip }, () => {
  const dir = mkdtempSync(join(tmpdir(), 'whim-estimate-test-'));
  after(() => rmSync(dir, { recursive: true, force: true }));

  // A database file with every migration and one activity.
  async function databaseFile() {
    const { DatabaseSync } = await import('node:sqlite');
    const path = join(dir, `db-${Math.random().toString(16).slice(2)}.sqlite`);
    const db = new DatabaseSync(path);
    for (const sql of MIGRATIONS) db.exec(sql);
    db.exec("INSERT INTO activities (public_id, city, title, currency) VALUES ('sf9201', 'san_francisco', 'A walk', 'USD')");
    db.close();
    return path;
  }
  const file = (name, sql) => {
    const path = join(dir, name);
    writeFileSync(path, sql);
    return path;
  };
  const ref = "(SELECT id FROM activities WHERE public_id = 'sf9201')";

  test('counts rows and index entries as the local D1 counted them on 15 December 2026', async () => {
    const [same, title, publicId, closed, hours] = await estimateWrites(await databaseFile(), [
      file('same.sql', "UPDATE activities SET title = 'A walk' WHERE public_id = 'sf9201' AND title IS NOT 'A walk';"),
      // An update counts its row even when the value does not change. The local D1 counted 1.
      file('title.sql', "UPDATE activities SET title = title WHERE public_id = 'sf9201';"),
      // An update of an indexed column counts the index entry too. The local D1 counted 2.
      file('public-id.sql', "UPDATE activities SET public_id = public_id WHERE public_id = 'sf9201';"),
      // A closed date: the row and its primary key index. The local D1 counted 2.
      file('closed.sql', `INSERT INTO closed_dates (activity_id, closed_on) VALUES (${ref}, '2030-01-02') ON CONFLICT DO NOTHING;
INSERT INTO closed_dates (activity_id, closed_on) VALUES (${ref}, '2030-01-02') ON CONFLICT DO NOTHING;`),
      // A timed span: the row, the activity index and the one of the two partial key indexes its opening time
      // selects. The local D1 counted 3.
      file('hours.sql', `INSERT INTO opening_hours (activity_id, weekday, opens, closes, time_zone) VALUES (${ref}, 'mon', '09:00', '17:00', 'America/Los_Angeles');`),
    ]);
    assert.equal(same.rows, 0);
    assert.deepEqual(title.tables, { activities: { inserted: 0, updated: 1, deleted: 0, index: 0, rows: 1 } });
    assert.equal(publicId.rows, 2);
    assert.deepEqual(closed.tables, { closed_dates: { inserted: 1, updated: 0, deleted: 0, index: 1, rows: 2 } });
    assert.deepEqual(hours.tables, { opening_hours: { inserted: 1, updated: 0, deleted: 0, index: 2, rows: 3 } });
  });

  test('counts the entries of the collector read indexes of migration 0010', async () => {
    const [name, place, timed, dayOnly, activity] = await estimateWrites(await databaseFile(), [
      // The index on lower(place_name) and city changes only when one of those two columns does.
      file('name.sql', "UPDATE activities SET title = 'A longer walk' WHERE public_id = 'sf9201';"),
      file('place.sql', "UPDATE activities SET place_name = 'The park' WHERE public_id = 'sf9201';"),
      // A timed session: the row, the (id, activity_id) key, the activity index, the timed key and the starts_at index.
      file('timed.sql', `INSERT INTO sessions (activity_id, starts_at) VALUES (${ref}, '2030-01-02T18:00:00Z');`),
      // A day-only session: the row, the (id, activity_id) key, the activity index, the day-only key and the start_on
      // index. Each session writes one of the two new entries, never both.
      file('day.sql', `INSERT INTO sessions (activity_id, start_on) VALUES (${ref}, '2030-01-03');`),
      // A new activity: the row, its public_id key and the place index.
      file('activity.sql', "INSERT INTO activities (public_id, city, title, place_name, currency) VALUES ('sf9202', 'san_francisco', 'A run', 'The park', 'USD');"),
    ]);
    assert.deepEqual(name.tables, { activities: { inserted: 0, updated: 1, deleted: 0, index: 0, rows: 1 } });
    assert.deepEqual(place.tables, { activities: { inserted: 0, updated: 1, deleted: 0, index: 1, rows: 2 } });
    assert.deepEqual(timed.tables, { sessions: { inserted: 1, updated: 0, deleted: 0, index: 4, rows: 5 } });
    assert.deepEqual(dayOnly.tables, { sessions: { inserted: 1, updated: 0, deleted: 0, index: 4, rows: 5 } });
    assert.deepEqual(activity.tables, { activities: { inserted: 1, updated: 0, deleted: 0, index: 2, rows: 3 } });
    // The act and organiser indexes are partial: an activity with an id and a mark writes an entry to each.
    const [marked] = await estimateWrites(await databaseFile(), [
      file('marked.sql', "INSERT INTO activities (public_id, city, title, place_name, currency, act_id, organiser_id, sentiment_mark, sentiment_on) VALUES ('sf9203', 'san_francisco', 'A gig', 'The park', 'USD', 'act_a', 'org_a', 4, '2026-12-01');"),
    ]);
    assert.deepEqual(marked.tables, { activities: { inserted: 1, updated: 0, deleted: 0, index: 4, rows: 5 } });
  });

  test('a REPLACE counts a delete and an insert, and the database file is not changed', async () => {
    const path = await databaseFile();
    const replace = file('replace.sql', `INSERT OR REPLACE INTO closed_dates (activity_id, closed_on) VALUES (${ref}, '2030-01-03');`);
    const [firstRun, again] = await estimateWrites(path, [replace, replace]);
    assert.equal(firstRun.rows, 2);
    assert.deepEqual(again.tables, { closed_dates: { inserted: 1, updated: 0, deleted: 1, index: 2, rows: 4 } });
    const { DatabaseSync } = await import('node:sqlite');
    const db = new DatabaseSync(path);
    assert.equal(db.prepare('SELECT count(*) AS n FROM closed_dates').get().n, 0);
    db.close();
  });
});
