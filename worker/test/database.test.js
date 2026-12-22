// Runs every migration and the generated load SQL against a real SQLite engine (node:sqlite)
// and checks the stored state. D1 is SQLite with foreign keys on, so each database turns them on.
// The last part runs 0001 alone, adds rows, then 0002, and checks that every row is copied across.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, mkdtempSync, copyFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { buildLoadSql } from '../scripts/build-load-sql.mjs';

let DatabaseSync;
try {
  ({ DatabaseSync } = await import('node:sqlite'));
} catch {
  DatabaseSync = null;
}
const skip = DatabaseSync ? false : 'node:sqlite is not available in this Node version';

const migration = (name) => readFileSync(fileURLToPath(new URL(`../migrations/${name}`, import.meta.url)), 'utf8');
const MIGRATION_1 = migration('0001_initial.sql');
const MIGRATION_2 = migration('0002_interview_answers.sql');
const DATA_DIR = fileURLToPath(new URL('../../planning/data', import.meta.url));
const SCRIPT = fileURLToPath(new URL('../scripts/build-load-sql.mjs', import.meta.url));
const NOW = '2026-12-10T12:00:00Z';

const PERSON_A = `u_${'a'.repeat(32)}`;
const PERSON_B = `u_${'b'.repeat(32)}`;

function freshDb() {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  db.exec(MIGRATION_1);
  db.exec(MIGRATION_2);
  return db;
}

function loadedDb(sql = buildLoadSql({ dataDir: DATA_DIR, now: NOW }).sql) {
  const db = freshDb();
  db.exec(sql);
  return db;
}

const count = (db, table, where = '1') => db.prepare(`SELECT count(*) AS n FROM ${table} WHERE ${where}`).get().n;

function tables(db) {
  return db.prepare("SELECT name FROM sqlite_schema WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all().map((r) => r.name);
}

function snapshot(db) {
  const out = {};
  for (const t of tables(db)) out[t] = db.prepare(`SELECT * FROM ${t} ORDER BY rowid`).all().map((r) => ({ ...r }));
  return out;
}

function personTables(db) {
  return tables(db).filter((t) => db.prepare(`PRAGMA table_info(${t})`).all().some((c) => c.name === 'person_id'));
}

// The two files the fixed numbers in "loading the records" were written for. Other files in the data folder are left
// out: the owner's checkout also holds private collected records, evidence and source text, and the tests must give
// the same results with and without them.
const ORIGINAL_FILES = ['sf-records.json', 'watford-records.json'];

// Copies only the hand-made record files to a new temporary folder.
function copyData(from = DATA_DIR) {
  const dir = mkdtempSync(join(tmpdir(), 'whim-data-'));
  for (const f of ORIGINAL_FILES) copyFileSync(join(from, f), join(dir, f));
  return dir;
}

function editRecords(dir, file, edit) {
  const path = join(dir, file);
  const json = JSON.parse(readFileSync(path, 'utf8'));
  edit(json.records);
  writeFileSync(path, JSON.stringify(json));
}

function readRecords(dir = DATA_DIR) {
  const out = [];
  for (const f of readdirSync(dir).filter((f) => f.endsWith('-records.json'))) {
    out.push(...JSON.parse(readFileSync(join(dir, f), 'utf8')).records);
  }
  return out;
}

// A person with one request and one waiting daily recommendation.
function addPerson(db, id, day = '2026-12-10') {
  db.prepare('INSERT INTO people (id, city) VALUES (?, ?)').run(id, 'san_francisco');
  return addPick(db, id, day);
}

function addPick(db, personId, day, reason = 'daily') {
  const req = db.prepare(
    `INSERT INTO requests (person_id, reason, received_at, inputs, local_day, time_zone, result)
     VALUES (?, ?, '2026-12-10T15:00:00Z', '{}', ?, 'America/Los_Angeles', 'pick')`,
  ).run(personId, reason, day);
  const activityId = db.prepare("SELECT id FROM activities WHERE public_id = 'sf24'").get().id;
  return db.prepare(
    `INSERT INTO recommendations (request_id, person_id, reason, local_day, activity_id, created_at)
     VALUES (?, ?, ?, ?, ?, '2026-12-10T15:00:00Z') RETURNING id`,
  ).get(req.lastInsertRowid, personId, reason, day, activityId).id;
}

describe('migration', { skip }, () => {
  test('applies cleanly to an empty database', () => {
    const db = freshDb();
    assert.deepEqual(tables(db), [
      'activities', 'activity_vectors', 'check_answers', 'closed_dates', 'history', 'interview_choices',
      'opening_hours', 'outcomes', 'people', 'person_facts', 'profile_sentences', 'recommendations',
      'replies', 'requests', 'sessions', 'settings', 'stated_no', 'taste_numbers',
    ]);
    assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
    for (const t of tables(db)) {
      const sql = db.prepare('SELECT sql FROM sqlite_schema WHERE name = ?').get(t).sql;
      assert.match(sql, /\)\s*STRICT$/, `${t} is STRICT`);
    }
    assert.equal(count(db, 'settings'), 1);
    assert.throws(() => db.exec('INSERT INTO settings (id) VALUES (2)'), /CHECK constraint failed/);
  });

  test('every person table points at people with ON DELETE CASCADE and has an index on person_id', () => {
    const db = freshDb();
    const found = personTables(db);
    assert.deepEqual(found.sort(), [
      'check_answers', 'history', 'interview_choices', 'outcomes', 'person_facts', 'profile_sentences',
      'recommendations', 'replies', 'requests', 'stated_no', 'taste_numbers',
    ]);
    for (const t of found) {
      const fks = db.prepare(`PRAGMA foreign_key_list(${t})`).all();
      assert.ok(fks.some((fk) => fk.table === 'people' && fk.from === 'person_id' && fk.on_delete === 'CASCADE'), `${t} cascades from people`);
      const indexed = db.prepare(`PRAGMA index_list(${t})`).all()
        .filter((ix) => ix.partial === 0)
        .some((ix) => db.prepare(`PRAGMA index_info(${ix.name})`).all().find((c) => c.seqno === 0)?.name === 'person_id');
      assert.ok(indexed, `${t} has a full index that starts with person_id`);
    }
  });

  test('a person id must be u_ plus 32 lowercase hex characters', () => {
    const db = freshDb();
    db.prepare('INSERT INTO people (id) VALUES (?)').run(PERSON_A);
    for (const bad of [`u_${'A'.repeat(32)}`, `u_${'a'.repeat(31)}`, `x_${'a'.repeat(32)}`, `u_${'g'.repeat(32)}`]) {
      assert.throws(() => db.prepare('INSERT INTO people (id) VALUES (?)').run(bad), /CHECK constraint failed/, bad);
    }
  });

  test('a strict table refuses a value of the wrong type', () => {
    const db = freshDb();
    assert.throws(
      () => db.prepare('INSERT INTO people (id, input_counter) VALUES (?, ?)').run(PERSON_A, 'many'),
      /cannot store TEXT value in INTEGER column/,
    );
  });

  test('an exact moment must be UTC text in one format', () => {
    const db = freshDb();
    db.prepare('INSERT INTO people (id, last_daily_check_at) VALUES (?, ?)').run(PERSON_A, '2026-12-10T07:42:00Z');
    for (const bad of ['2026-12-10 07:42:00', '2026-12-10T07:42:00-08:00', '2026-02-30T07:42:00Z', 'soon']) {
      assert.throws(
        () => db.prepare('UPDATE people SET last_daily_check_at = ? WHERE id = ?').run(bad, PERSON_A),
        /CHECK constraint failed/,
        bad,
      );
    }
  });
});

describe('loading the records', { skip }, () => {
  // A folder with only the 44 hand-made records. Tests that edit data copy from it.
  let baseDir;
  let sql;
  let counts;
  let records;

  before(() => {
    baseDir = copyData();
    ({ sql, counts } = buildLoadSql({ dataDir: baseDir, now: NOW }));
    records = readRecords(baseDir);
  });
  after(() => rmSync(baseDir, { recursive: true, force: true }));

  test('44 records give 44 activities and the right sessions, opening hours and closed dates', () => {
    const db = loadedDb(sql);
    const expectedSessions = records.reduce((n, r) => n + r.time.sessions.length, 0);
    const expectedHours = records.reduce((n, r) => n + r.time.hours.reduce((m, h) => m + h.days.length, 0), 0);
    const expectedClosed = records.reduce((n, r) => n + r.time.closed_dates.length, 0);
    assert.equal(records.length, 44);
    assert.equal(count(db, 'activities'), 44);
    assert.equal(count(db, 'sessions'), expectedSessions);
    assert.equal(count(db, 'opening_hours'), expectedHours);
    assert.equal(count(db, 'closed_dates'), expectedClosed);
    assert.deepEqual(
      { activities: counts.activities, sessions: counts.sessions, opening_hours: counts.opening_hours, closed_dates: counts.closed_dates },
      { activities: 44, sessions: expectedSessions, opening_hours: expectedHours, closed_dates: expectedClosed },
    );
    assert.equal(count(db, 'activities', "city = 'san_francisco'"), 30);
    assert.equal(count(db, 'activities', "city = 'watford'"), 14);
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
  });

  test('hours of 00:00 to 23:59 on all seven days mark open land always_open; any other hours stay listed', () => {
    // The hand-made records hold no open land (the collected files hold it), so the test gives Rock Up
    // Watford those hours in a copy.
    const db = loadedDb(sql);
    assert.equal(count(db, 'activities', "hours_kind = 'always_open'"), 0);
    const allDay = (days) => (recs) => {
      recs.find((r) => r.id === 'wf11').time.hours = [{ days, open: '00:00', close: '23:59' }];
    };
    const week = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];
    const dir = copyData(baseDir);
    try {
      editRecords(dir, 'watford-records.json', allDay(week));
      const seven = loadedDb(buildLoadSql({ dataDir: dir, now: NOW }).sql);
      assert.deepEqual(seven.prepare("SELECT public_id FROM activities WHERE hours_kind = 'always_open'").all().map((r) => r.public_id), ['wf11']);
      assert.equal(count(seven, 'opening_hours', "activity_id = (SELECT id FROM activities WHERE public_id = 'wf11')"), 7);
      editRecords(dir, 'watford-records.json', allDay(week.slice(0, 6)));
      const six = loadedDb(buildLoadSql({ dataDir: dir, now: NOW }).sql);
      assert.equal(six.prepare("SELECT hours_kind FROM activities WHERE public_id = 'wf11'").get().hours_kind, 'listed');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('the whole live data folder loads, and the load keeps its promises for any contents', () => {
    const live = buildLoadSql({ dataDir: DATA_DIR, now: NOW });
    const files = readdirSync(DATA_DIR).filter((f) => f.endsWith('-records.json'));
    const liveRecords = files.flatMap((f) => JSON.parse(readFileSync(join(DATA_DIR, f), 'utf8')).records);
    assert.ok(files.length >= 2, 'the folder holds record files');

    const db = loadedDb(live.sql);
    assert.equal(count(db, 'activities'), liveRecords.length);
    assert.equal(live.counts.activities, liveRecords.length);
    assert.equal(db.prepare('SELECT count(DISTINCT public_id) AS n FROM activities').get().n, count(db, 'activities'));
    assert.equal(count(db, 'sessions', 'activity_id NOT IN (SELECT id FROM activities)'), 0);
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);

    const before = Object.fromEntries(tables(db).map((t) => [t, count(db, t)]));
    db.exec(live.sql);
    const after = Object.fromEntries(tables(db).map((t) => [t, count(db, t)]));
    assert.deepEqual(after, before);
  });

  test('converts times to UTC, prices to the smallest unit and hours to the venue time zone', () => {
    const db = loadedDb(sql);
    const sf01 = db.prepare(
      "SELECT s.starts_at, s.ends_at, s.status, s.is_past FROM sessions s JOIN activities a ON a.id = s.activity_id WHERE a.public_id = 'sf01' ORDER BY s.starts_at",
    ).all().map((r) => ({ ...r }));
    assert.deepEqual(sf01, [
      { starts_at: '2026-11-29T17:30:00Z', ends_at: '2026-11-29T22:30:00Z', status: null, is_past: 1 },
      { starts_at: '2026-12-13T17:30:00Z', ends_at: '2026-12-13T22:30:00Z', status: 'live', is_past: 0 },
    ]);
    const wf01 = db.prepare("SELECT price_amount, normal_price_amount, currency, kind, company FROM activities WHERE public_id = 'wf01'").get();
    assert.deepEqual({ ...wf01 }, { price_amount: 5850, normal_price_amount: 7000, currency: 'GBP', kind: 'arts_and_culture', company: 'better_with_company' });
    const zones = db.prepare(
      'SELECT a.city, group_concat(DISTINCT h.time_zone) AS zones FROM opening_hours h JOIN activities a ON a.id = h.activity_id GROUP BY a.city ORDER BY a.city',
    ).all().map((r) => ({ ...r }));
    assert.deepEqual(zones, [
      { city: 'san_francisco', zones: 'America/Los_Angeles' },
      { city: 'watford', zones: 'Europe/London' },
    ]);
    const women = db.prepare(
      "SELECT count(*) AS n FROM opening_hours h JOIN activities a ON a.id = h.activity_id WHERE a.public_id = 'sf28' AND h.for_group = 'women'",
    ).get().n;
    assert.equal(women, 3);
    const dayOnly = db.prepare(
      "SELECT s.starts_at, s.start_on FROM sessions s JOIN activities a ON a.id = s.activity_id WHERE a.public_id = 'wf16'",
    ).get();
    assert.deepEqual({ ...dayOnly }, { starts_at: null, start_on: '2026-12-13' });
  });

  test('keeps the evidence and the source text', () => {
    // Made-up evidence and page text, because the public repo leaves the real files out.
    const evidence = { checked: '2026-12-01', facts: { price: { url: 'https://example.com/a', quote: "It's £5; \"cash\" only" } }, notes: 'A test note.' };
    const text = { url: 'https://example.com/a', fetched: '2026-12-01', text: "A made-up page; it's two lines.\nThe second line." };
    const dir = copyData(baseDir);
    try {
      writeFileSync(join(dir, 'watford-evidence.json'), JSON.stringify({ evidence: { wf01: evidence } }));
      writeFileSync(join(dir, 'watford-source-text.json'), JSON.stringify({ texts: { wf01: text } }));
      const db = loadedDb(buildLoadSql({ dataDir: dir, now: NOW }).sql);
      const row = db.prepare("SELECT evidence, source_text, source_text_info FROM activities WHERE public_id = 'wf01'").get();
      assert.deepEqual(JSON.parse(row.evidence), evidence);
      assert.equal(row.source_text, text.text);
      assert.deepEqual(JSON.parse(row.source_text_info), { url: text.url, fetched: text.fetched });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('loading twice changes nothing', () => {
    const db = loadedDb(sql);
    const before = snapshot(db);
    db.exec(sql);
    assert.deepEqual(snapshot(db), before);
  });

  // D1 counts every row an UPDATE touches as written, also when nothing differs. total_changes() counts the same rows.
  const rowsChanged = (db, sql) => {
    const before = db.prepare('SELECT total_changes() AS n').get().n;
    db.exec(sql);
    return db.prepare('SELECT total_changes() AS n').get().n - before;
  };
  // The load as it was before 15 December 2026: every upsert updates its row, changed or not.
  const writeEveryRow = (load) => load.replace(/\n {2}WHERE [^;\n]*;/g, ';');

  test('a second load of the same records writes no rows', () => {
    const db = freshDb();
    assert.ok(rowsChanged(db, sql) > 0);
    assert.equal(rowsChanged(db, sql), 0);
    // Without the check each row is written again.
    assert.ok(rowsChanged(db, writeEveryRow(sql)) >= counts.activities + counts.sessions + counts.opening_hours);
  });

  test('a reload of changed records leaves the same rows as a reload that writes every row', () => {
    const dir = copyData(baseDir);
    try {
      editRecords(dir, 'sf-records.json', (recs) => {
        const sf24 = recs.find((r) => r.id === 'sf24');
        sf24.title = 'A new title';
        sf24.price = { ...(sf24.price ?? {}), amount: 12.5 };
        const sf15 = recs.find((r) => r.id === 'sf15').time;
        sf15.sessions = sf15.sessions.slice(1).map((s, i) => (i === 0 ? { ...s, status: 'sold_out' } : s));
        const sf28 = recs.find((r) => r.id === 'sf28').time;
        sf28.hours = sf28.hours.map((h, i) => (i === 0 ? { ...h, close: '23:30' } : h));
      });
      editRecords(dir, 'watford-records.json', (recs) => {
        for (const r of recs) r.time.closed_dates = r.time.closed_dates.slice(1);
      });
      const changed = buildLoadSql({ dataDir: dir, now: '2026-12-14T12:00:00Z' }).sql;
      const guarded = loadedDb(sql);
      const full = loadedDb(sql);
      const written = rowsChanged(guarded, changed);
      const writtenFull = rowsChanged(full, writeEveryRow(changed));
      assert.deepEqual(snapshot(guarded), snapshot(full));
      // Only the changed rows were written: the title and price row, the sessions that changed or passed, the span,
      // and the dropped closed dates.
      assert.ok(written > 0 && written < 40, String(written));
      assert.ok(writtenFull > counts.activities + counts.sessions, String(writtenFull));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('a later run marks more sessions past and never unmarks one', () => {
    const db = loadedDb(sql);
    const pastBefore = count(db, 'sessions', 'is_past = 1');
    db.exec(buildLoadSql({ dataDir: DATA_DIR, now: '2030-01-01T00:00:00Z' }).sql);
    assert.equal(count(db, 'sessions', 'is_past = 1'), count(db, 'sessions'));
    assert.ok(count(db, 'sessions', 'is_past = 1') > pastBefore);
    db.exec(sql);
    assert.equal(count(db, 'sessions', 'is_past = 1'), count(db, 'sessions'));
  });

  test('a reload removes opening hours and closed dates the record no longer lists', () => {
    const dir = copyData(baseDir);
    try {
      const db = loadedDb(sql);
      const id = db.prepare("SELECT id FROM activities WHERE public_id = 'sf28'").get().id;
      const before = db.prepare('SELECT id, weekday, opens FROM opening_hours WHERE activity_id = ? ORDER BY id').all(id).map((r) => ({ ...r }));
      editRecords(dir, 'sf-records.json', (recs) => {
        recs.find((r) => r.id === 'sf28').time.hours.pop();
      });
      for (const file of ['sf-records.json', 'watford-records.json']) {
        editRecords(dir, file, (recs) => {
          for (const r of recs) r.time.closed_dates = [];
        });
      }
      db.exec(buildLoadSql({ dataDir: dir, now: NOW }).sql);
      const after = db.prepare('SELECT id, weekday, opens FROM opening_hours WHERE activity_id = ? ORDER BY id').all(id).map((r) => ({ ...r }));
      assert.equal(after.length, before.length - 2);
      assert.deepEqual(after, before.filter((h) => h.weekday !== 'thu' && h.weekday !== 'sat'));
      assert.equal(count(db, 'closed_dates'), 0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('a reload marks a future session the record no longer lists as cancelled, and a relisted one live again', () => {
    const dir = copyData(baseDir);
    const sessionsOf = (db) => db.prepare(
      "SELECT s.starts_at, s.status, s.is_past FROM sessions s JOIN activities a ON a.id = s.activity_id WHERE a.public_id = 'sf15' ORDER BY s.starts_at",
    ).all().map((r) => ({ ...r }));
    try {
      const db = loadedDb(sql);
      assert.deepEqual(sessionsOf(db), [
        { starts_at: '2026-12-03T03:30:00Z', status: 'live', is_past: 1 },
        { starts_at: '2026-12-10T03:30:00Z', status: 'live', is_past: 1 },
        { starts_at: '2026-12-17T03:30:00Z', status: 'live', is_past: 0 },
        { starts_at: '2026-12-24T03:30:00Z', status: 'live', is_past: 0 },
      ]);
      const others = db.prepare("SELECT s.* FROM sessions s JOIN activities a ON a.id = s.activity_id WHERE a.public_id <> 'sf15' ORDER BY s.id").all().map((r) => ({ ...r }));

      editRecords(dir, 'sf-records.json', (recs) => {
        const t = recs.find((r) => r.id === 'sf15').time;
        t.sessions = t.sessions.filter((x) => !x.start.startsWith('2026-12-09') && !x.start.startsWith('2026-12-16'));
      });
      const dropped = buildLoadSql({ dataDir: dir, now: NOW }).sql;
      db.exec(dropped);
      assert.deepEqual(sessionsOf(db), [
        { starts_at: '2026-12-03T03:30:00Z', status: 'live', is_past: 1 },
        { starts_at: '2026-12-10T03:30:00Z', status: 'live', is_past: 1 },
        { starts_at: '2026-12-17T03:30:00Z', status: 'cancelled', is_past: 0 },
        { starts_at: '2026-12-24T03:30:00Z', status: 'live', is_past: 0 },
      ]);
      assert.deepEqual(db.prepare("SELECT s.* FROM sessions s JOIN activities a ON a.id = s.activity_id WHERE a.public_id <> 'sf15' ORDER BY s.id").all().map((r) => ({ ...r })), others);

      const before = snapshot(db);
      db.exec(dropped);
      assert.deepEqual(snapshot(db), before);

      db.exec(sql);
      assert.equal(sessionsOf(db)[2].status, 'live');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('a later reload marks a dropped session that has happened as past, not cancelled', () => {
    const dir = copyData(baseDir);
    const sessionsOf = (db) => db.prepare(
      "SELECT s.starts_at, s.status, s.is_past FROM sessions s JOIN activities a ON a.id = s.activity_id WHERE a.public_id = 'sf15' ORDER BY s.starts_at",
    ).all().map((r) => ({ ...r }));
    try {
      const db = loadedDb(sql);
      editRecords(dir, 'sf-records.json', (recs) => {
        const t = recs.find((r) => r.id === 'sf15').time;
        t.sessions = t.sessions.filter((x) => !x.start.startsWith('2026-12-16'));
      });
      const later = buildLoadSql({ dataDir: dir, now: '2026-12-20T12:00:00Z' }).sql;
      db.exec(later);
      assert.deepEqual(sessionsOf(db), [
        { starts_at: '2026-12-03T03:30:00Z', status: 'live', is_past: 1 },
        { starts_at: '2026-12-10T03:30:00Z', status: 'live', is_past: 1 },
        { starts_at: '2026-12-17T03:30:00Z', status: 'live', is_past: 1 },
        { starts_at: '2026-12-24T03:30:00Z', status: 'live', is_past: 0 },
      ]);
      const before = snapshot(db);
      db.exec(later);
      assert.deepEqual(snapshot(db), before);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('a title with a single quote and a semicolon loads intact', () => {
    const dir = copyData(baseDir);
    try {
      const title = "Bob's bar; DROP TABLE activities; --";
      const description = "It's '); DELETE FROM sessions; -- and more";
      editRecords(dir, 'sf-records.json', (recs) => {
        const r = recs.find((x) => x.id === 'sf24');
        r.title = title;
        r.description = description;
      });
      const db = loadedDb(buildLoadSql({ dataDir: dir, now: NOW }).sql);
      const row = db.prepare("SELECT title, description FROM activities WHERE public_id = 'sf24'").get();
      assert.deepEqual({ ...row }, { title, description });
      assert.equal(count(db, 'activities'), 44);
      assert.ok(count(db, 'sessions') > 0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('loads the newer fields when present and leaves them NULL when absent', () => {
    const dir = copyData(baseDir);
    try {
      // The hand-made records hold a mark now. Take it off all of them, so the test sees a record with none.
      for (const file of ['sf-records.json', 'watford-records.json']) {
        editRecords(dir, file, (recs) => { for (const x of recs) delete x.sentiment; });
      }
      editRecords(dir, 'watford-records.json', (recs) => {
        const r = recs.find((x) => x.id === 'wf07');
        r.last_checked = '2026-12-09';
        r.sentiment = { mark: 4, reason: 'Locals rate it well.', date: '2026-12-09', pages: ['https://example.org/a'] };
        r.after_dark = 'daylight only';
        r.address = 'Dagger Lane, Elstree';
      });
      const db = loadedDb(buildLoadSql({ dataDir: dir, now: NOW }).sql);
      const row = db.prepare(
        "SELECT last_checked_on, sentiment_mark, sentiment_reason, sentiment_on, sentiment_pages, after_dark, address FROM activities WHERE public_id = 'wf07'",
      ).get();
      assert.deepEqual({ ...row }, {
        last_checked_on: '2026-12-09', sentiment_mark: 4, sentiment_reason: 'Locals rate it well.', sentiment_on: '2026-12-09',
        sentiment_pages: '["https://example.org/a"]', after_dark: 'daylight_only', address: 'Dagger Lane, Elstree',
      });
      assert.equal(count(db, 'activities', "public_id <> 'wf07' AND (last_checked_on IS NOT NULL OR sentiment_mark IS NOT NULL OR after_dark IS NOT NULL)"), 0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('the script exits non-zero and names the record and the field it cannot convert', () => {
    const cases = [
      [(r) => { r.kind = 'Karaoke'; }, 'sf03: kind'],
      [(r) => { r.time.sessions[0].start = '2026-12-03T18:00:00-05:00'; }, 'sf03: time.sessions[0].start'],
      [(r) => { r.price.amount = 26.555; }, 'sf03: price.amount'],
      [(r) => { r.surprise = 1; }, 'sf03: surprise'],
    ];
    for (const [edit, expected] of cases) {
      const dir = copyData(baseDir);
      try {
        editRecords(dir, 'sf-records.json', (recs) => edit(recs.find((x) => x.id === 'sf03')));
        const out = join(dir, 'out.sql');
        const run = spawnSync(process.execPath, [SCRIPT, '--data', dir, '--out', out, '--now', NOW], { encoding: 'utf8' });
        assert.equal(run.status, 1, expected);
        assert.ok(run.stderr.includes(expected), `stderr names "${expected}": ${run.stderr}`);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    }
  });

  test('the script prints a count per table', () => {
    const dir = mkdtempSync(join(tmpdir(), 'whim-out-'));
    try {
      const out = join(dir, 'activities.sql');
      const run = spawnSync(process.execPath, [SCRIPT, '--data', baseDir, '--out', out, '--now', NOW], { encoding: 'utf8' });
      assert.equal(run.status, 0, run.stderr);
      assert.match(run.stdout, /activities: 44/);
      assert.match(run.stdout, /sessions: \d+/);
      assert.match(run.stdout, /opening_hours: \d+/);
      assert.match(run.stdout, /closed_dates: \d+/);
      assert.equal(readFileSync(out, 'utf8'), sql);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('a load with no evidence file and no photo field keeps the evidence and the photo the database holds', () => {
    const fixtures = fileURLToPath(new URL('./fixtures/cards/', import.meta.url));
    const dir = mkdtempSync(join(tmpdir(), 'whim-noevidence-'));
    try {
      copyFileSync(join(fixtures, 'sf-records.json'), join(dir, 'sf-records.json'));
      const evidencePath = join(dir, 'sf-evidence.json');
      const photo = 'https://example.com/photo.jpg';
      const setPhoto = (value) => editRecords(dir, 'sf-records.json', (recs) => {
        const r = recs.find((x) => x.id === 'sf9001');
        if (value === undefined) delete r.photo;
        else r.photo = value;
      });
      const held = (db) => ({ ...db.prepare("SELECT photo, evidence FROM activities WHERE public_id = 'sf9001'").get() });
      const load = () => buildLoadSql({ dataDir: dir, now: NOW }).sql;

      writeFileSync(evidencePath, JSON.stringify({ evidence: { sf9001: { checked: '2026-12-01' } } }));
      setPhoto(photo);
      const db = loadedDb(load());
      const full = { photo, evidence: '{"checked":"2026-12-01"}' };
      assert.deepEqual(held(db), full);

      rmSync(evidencePath);
      setPhoto(undefined);
      db.exec(load());
      assert.deepEqual(held(db), full);
      // A record that says it has no photo still empties the column.
      setPhoto(null);
      db.exec(load());
      assert.deepEqual(held(db), { ...full, photo: null });

      const run = spawnSync(process.execPath, [SCRIPT, '--data', dir, '--out', join(dir, 'out.sql'), '--now', NOW], { encoding: 'utf8' });
      assert.equal(run.status, 0, run.stderr);
      assert.match(run.stderr, /sf-evidence\.json is missing: its records load without evidence/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('a load with no source-text file keeps the source text the database holds', () => {
    const fixtures = fileURLToPath(new URL('./fixtures/cards/', import.meta.url));
    const dir = mkdtempSync(join(tmpdir(), 'whim-nosource-'));
    try {
      for (const f of ['sf-records.json', 'sf-evidence.json']) copyFileSync(join(fixtures, f), join(dir, f));
      const sourcePath = join(dir, 'sf-source-text.json');
      writeFileSync(sourcePath, JSON.stringify({ texts: { sf9001: { url: 'https://example.com/a', fetched: '2026-12-01', text: 'A test page text.' } } }));
      const db = loadedDb(buildLoadSql({ dataDir: dir, now: NOW }).sql);
      rmSync(sourcePath);
      const without = buildLoadSql({ dataDir: dir, now: NOW }).sql;
      assert.ok(!without.includes('source_text'), 'the load leaves the source_text columns out');
      db.exec(without);
      const row = db.prepare("SELECT source_text FROM activities WHERE public_id = 'sf9001'").get();
      assert.equal(row.source_text, 'A test page text.');

      const out = join(dir, 'out.sql');
      const run = spawnSync(process.execPath, [SCRIPT, '--data', dir, '--out', out, '--now', NOW], { encoding: 'utf8' });
      assert.equal(run.status, 0, run.stderr);
      assert.match(run.stderr, /sf-source-text\.json is missing: its records load without source text/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('rules the database keeps', { skip }, () => {
  test('a value outside a fixed list is refused', () => {
    const db = loadedDb();
    assert.throws(() => db.exec("UPDATE activities SET kind = 'karaoke' WHERE public_id = 'sf01'"), /CHECK constraint failed/);
    assert.throws(() => db.exec("UPDATE activities SET status = 'maybe' WHERE public_id = 'sf01'"), /CHECK constraint failed/);
    assert.throws(() => db.exec("UPDATE sessions SET status = 'sold out' WHERE id = 1"), /CHECK constraint failed/);
    assert.throws(() => db.exec("UPDATE opening_hours SET weekday = 'monday' WHERE id = 1"), /CHECK constraint failed/);
    assert.throws(() => db.exec("UPDATE activities SET alcohol_centred = 2 WHERE public_id = 'sf01'"), /CHECK constraint failed/);
  });

  test('a session that ends before it starts is refused', () => {
    const db = loadedDb();
    const id = db.prepare("SELECT id FROM activities WHERE public_id = 'sf24'").get().id;
    assert.throws(
      () => db.prepare('INSERT INTO sessions (activity_id, starts_at, ends_at) VALUES (?, ?, ?)').run(id, '2026-12-20T20:00:00Z', '2026-12-20T19:00:00Z'),
      /CHECK constraint failed/,
    );
    db.prepare('INSERT INTO sessions (activity_id, starts_at, ends_at) VALUES (?, ?, ?)').run(id, '2026-12-20T19:00:00Z', '2026-12-20T20:00:00Z');
    assert.throws(
      () => db.prepare('INSERT INTO sessions (activity_id, starts_at) VALUES (?, ?)').run(id, '2026-12-20T19:00:00Z'),
      /UNIQUE constraint failed/,
    );
  });

  test('activities and sessions are never deleted', () => {
    const db = loadedDb();
    assert.throws(() => db.exec("DELETE FROM activities WHERE public_id = 'sf01'"), /activities are never deleted/);
    assert.throws(() => db.exec('DELETE FROM sessions'), /sessions are never deleted/);
  });

  test('invalid JSON in a structured column is refused', () => {
    const db = loadedDb();
    assert.throws(() => db.exec("UPDATE activities SET evidence = '{\"page\": ' WHERE public_id = 'sf01'"), /CHECK constraint failed/);
    db.prepare('INSERT INTO people (id) VALUES (?)').run(PERSON_A);
    assert.throws(
      () => db.prepare(
        `INSERT INTO requests (person_id, reason, received_at, inputs, local_day, time_zone, result)
         VALUES (?, 'asked', '2026-12-10T15:00:00Z', 'not json', '2026-12-10', 'America/Los_Angeles', 'nothing')`,
      ).run(PERSON_A),
      /CHECK constraint failed/,
    );
    assert.throws(() => db.prepare("UPDATE people SET rounds_done = '{}' WHERE id = ?").run(PERSON_A), /CHECK constraint failed/);
  });

  test('a recommendation gets a random id in the r_ format', () => {
    const db = loadedDb();
    const first = addPerson(db, PERSON_A);
    const second = addPick(db, PERSON_A, '2026-12-11');
    assert.match(first, /^r_[0-9a-f]{32}$/);
    assert.notEqual(first, second);
  });

  test('one unasked recommendation per person per local day while waiting, served or expired', () => {
    const db = loadedDb();
    const first = addPerson(db, PERSON_A);
    assert.throws(() => addPick(db, PERSON_A, '2026-12-10'), /UNIQUE constraint failed/);

    // A pick the person asked for sits outside the rule, and so does another person or another day.
    addPick(db, PERSON_A, '2026-12-10', 'asked');
    addPick(db, PERSON_A, '2026-12-11');
    addPerson(db, PERSON_B);

    db.prepare("UPDATE recommendations SET state = 'served' WHERE id = ?").run(first);
    assert.throws(() => addPick(db, PERSON_A, '2026-12-10'), /UNIQUE constraint failed/);
  });

  test('an expired pick still holds the day, and a dropped or withdrawn one frees it', () => {
    const db = loadedDb();
    const first = addPerson(db, PERSON_A);
    db.prepare("UPDATE recommendations SET state = 'expired' WHERE id = ?").run(first);
    assert.throws(() => addPick(db, PERSON_A, '2026-12-10'), /UNIQUE constraint failed/);

    const other = addPick(db, PERSON_A, '2026-12-12');
    db.prepare("UPDATE recommendations SET state = 'dropped' WHERE id = ?").run(other);
    const fresh = addPick(db, PERSON_A, '2026-12-12');
    db.prepare("UPDATE recommendations SET state = 'withdrawn' WHERE id = ?").run(fresh);
    addPick(db, PERSON_A, '2026-12-12');
    assert.equal(count(db, 'recommendations', `person_id = '${PERSON_A}' AND local_day = '2026-12-12'`), 3);
  });

  test('a state changes only as "States of a recommendation" allows', () => {
    const db = loadedDb();
    const id = addPerson(db, PERSON_A);
    const set = (state) => db.prepare('UPDATE recommendations SET state = ? WHERE id = ?').run(state, id);
    set('expired');
    assert.throws(() => set('waiting'), /state change not allowed/);
    assert.throws(() => set('dropped'), /state change not allowed/);
    set('served');
    set('served');
    assert.throws(() => set('withdrawn'), /state change not allowed/);
    // A write that names the state it expects changes nothing when the state has moved on.
    const result = db.prepare("UPDATE recommendations SET state = 'dropped' WHERE id = ? AND state = 'waiting'").run(id);
    assert.equal(result.changes, 0);
  });

  test('a recommendation must match its request', () => {
    const db = loadedDb();
    addPerson(db, PERSON_A);
    db.prepare('INSERT INTO people (id) VALUES (?)').run(PERSON_B);
    const req = db.prepare(
      `INSERT INTO requests (person_id, reason, received_at, inputs, local_day, time_zone, result)
       VALUES (?, 'daily', '2026-12-11T15:00:00Z', '{}', '2026-12-11', 'America/Los_Angeles', 'pick')`,
    ).run(PERSON_A).lastInsertRowid;
    const activityId = db.prepare("SELECT id FROM activities WHERE public_id = 'sf24'").get().id;
    const insert = db.prepare(
      `INSERT INTO recommendations (request_id, person_id, reason, local_day, activity_id, session_id, created_at)
       VALUES (?, ?, ?, ?, ?, ?, '2026-12-11T15:00:00Z')`,
    );
    const otherSession = db.prepare("SELECT s.id FROM sessions s JOIN activities a ON a.id = s.activity_id WHERE a.public_id = 'sf01' LIMIT 1").get().id;
    // Another person, another reason, another day, or a session of another activity is refused.
    for (const [person, reason, day, session] of [
      [PERSON_B, 'daily', '2026-12-11', null],
      [PERSON_A, 'asked', '2026-12-11', null],
      [PERSON_A, 'daily', '2026-12-12', null],
      [PERSON_A, 'daily', '2026-12-11', otherSession],
    ]) {
      assert.throws(() => insert.run(req, person, reason, day, activityId, session), /FOREIGN KEY constraint failed/);
    }
    insert.run(req, PERSON_A, 'daily', '2026-12-11', activityId, null);
  });

  test('a repeated reply is stored once, and a reply is never changed', () => {
    const db = loadedDb();
    const rec = addPerson(db, PERSON_A);
    const reply = db.prepare(
      `INSERT INTO replies (recommendation_id, person_id, answer, words, replied_at)
       VALUES (?, ?, 'yes', 'count me in', '2026-12-10T16:00:00Z')
       ON CONFLICT (recommendation_id, answer) DO NOTHING`,
    );
    assert.equal(reply.run(rec, PERSON_A).changes, 1);
    assert.equal(reply.run(rec, PERSON_A).changes, 0);
    assert.equal(count(db, 'replies'), 1);
    assert.throws(() => db.exec("UPDATE replies SET words = 'changed'"), /replies are never changed/);
    // A different answer to the same pick is a new row.
    db.prepare(
      "INSERT INTO replies (recommendation_id, person_id, answer, replied_at) VALUES (?, ?, 'not_now', '2026-12-10T16:05:00Z')",
    ).run(rec, PERSON_A);
    assert.equal(count(db, 'replies'), 2);
  });

  test('deleting a person removes their rows in every person table and leaves activities alone', () => {
    const db = loadedDb();
    const activities = snapshot(db);
    for (const person of [PERSON_A, PERSON_B]) {
      const rec = addPerson(db, person);
      const activityId = db.prepare("SELECT id FROM activities WHERE public_id = 'sf24'").get().id;
      const at = '2026-12-10T16:00:00Z';
      db.prepare("INSERT INTO person_facts (person_id, name, value, source, stated_at) VALUES (?, 'birth_year', '1990', 'person', ?)").run(person, at);
      db.prepare("INSERT INTO stated_no (person_id, target_type, target_id, quote, stated_at) VALUES (?, 'kind', 'live_shows', 'no gigs', ?)").run(person, at);
      db.prepare("INSERT INTO interview_choices (person_id, picture, position, activity_id, answer, shown_at) VALUES (?, 1, 1, ?, 'would_do', ?)").run(person, activityId, at);
      db.prepare("INSERT INTO profile_sentences (person_id, sentence, source, created_at) VALUES (?, 'Likes quiet places.', 'person', ?)").run(person, at);
      db.prepare('INSERT INTO taste_numbers (person_id, built_at_counter, built_at) VALUES (?, 0, ?)').run(person, at);
      db.prepare("INSERT INTO replies (recommendation_id, person_id, answer, replied_at) VALUES (?, ?, 'yes', ?)").run(rec, person, at);
      db.prepare("INSERT INTO outcomes (recommendation_id, person_id, outcome, source, reported_at) VALUES (?, ?, 'went', 'person', ?)").run(rec, person, at);
      db.prepare("INSERT INTO history (person_id, at, kind) VALUES (?, ?, 'connection')").run(person, at);
      db.prepare("INSERT INTO check_answers (person_id, activity_id, fingerprint, answer, checked_at) VALUES (?, ?, 'f1', 'fits', ?)").run(person, activityId, at);
    }
    const personTablesFound = personTables(db);
    for (const t of personTablesFound) assert.ok(count(db, t, `person_id = '${PERSON_A}'`) > 0, `fixture fills ${t}`);

    db.prepare('DELETE FROM people WHERE id = ?').run(PERSON_A);

    for (const t of personTablesFound) {
      assert.equal(count(db, t, `person_id = '${PERSON_A}'`), 0, `${t} lost the deleted person's rows`);
      assert.ok(count(db, t, `person_id = '${PERSON_B}'`) > 0, `${t} kept the other person's rows`);
    }
    const after = snapshot(db);
    for (const t of ['activities', 'sessions', 'opening_hours', 'closed_dates', 'activity_vectors', 'settings']) {
      assert.deepEqual(after[t], activities[t], `${t} unchanged`);
    }
  });
});

describe('migration 0002: interview answers', { skip }, () => {
  const AT = '2026-12-10T16:00:00Z';

  // 0001 alone, with one activity and rows in both tables that 0002 rebuilds.
  function before() {
    const db = new DatabaseSync(':memory:');
    db.exec('PRAGMA foreign_keys = ON');
    db.exec(MIGRATION_1);
    db.exec(buildLoadSql({ dataDir: DATA_DIR, now: NOW }).sql);
    for (const p of [PERSON_A, PERSON_B]) db.prepare('INSERT INTO people (id) VALUES (?)').run(p);
    const ids = db.prepare("SELECT id FROM activities WHERE city = 'san_francisco' ORDER BY id LIMIT 3").all().map((r) => r.id);
    const choice = db.prepare(
      'INSERT INTO interview_choices (id, person_id, picture, position, activity_id, picked, shown_at, answered_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    );
    choice.run(7, PERSON_A, 1, 1, ids[0], 1, AT, AT);
    choice.run(8, PERSON_A, 1, 2, ids[1], 0, AT, AT);
    choice.run(9, PERSON_A, 1, 3, ids[2], null, AT, null);
    choice.run(10, PERSON_B, 2, 1, ids[0], 1, AT, AT);
    const no = db.prepare('INSERT INTO stated_no (id, person_id, target_type, target_id, quote, stated_at) VALUES (?, ?, ?, ?, ?, ?)');
    no.run(3, PERSON_A, 'kind', 'live_shows', 'no gigs', AT);
    no.run(4, PERSON_B, 'activity', 'sf24', 'not that one', AT);
    return { db, ids };
  }

  test('copies every row: picked 1 becomes would_do, 0 and NULL become NULL, and stated_no rows are unchanged', () => {
    const { db, ids } = before();
    const statedBefore = db.prepare('SELECT * FROM stated_no ORDER BY id').all().map((r) => ({ ...r }));
    db.exec(MIGRATION_2);
    assert.deepEqual(
      db.prepare('SELECT id, person_id, picture, position, activity_id, answer, shown_at, answered_at FROM interview_choices ORDER BY id').all().map((r) => ({ ...r })),
      [
        { id: 7, person_id: PERSON_A, picture: 1, position: 1, activity_id: ids[0], answer: 'would_do', shown_at: AT, answered_at: AT },
        { id: 8, person_id: PERSON_A, picture: 1, position: 2, activity_id: ids[1], answer: null, shown_at: AT, answered_at: AT },
        { id: 9, person_id: PERSON_A, picture: 1, position: 3, activity_id: ids[2], answer: null, shown_at: AT, answered_at: null },
        { id: 10, person_id: PERSON_B, picture: 2, position: 1, activity_id: ids[0], answer: 'would_do', shown_at: AT, answered_at: AT },
      ],
    );
    assert.deepEqual(db.prepare('SELECT * FROM stated_no ORDER BY id').all().map((r) => ({ ...r })), statedBefore);
    assert.equal(db.prepare("SELECT count(*) AS n FROM pragma_table_info('interview_choices') WHERE name = 'picked'").get().n, 0);
    assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
    // Nothing is left of the build tables, and both tables are STRICT under their old names.
    assert.deepEqual(tables(db).filter((t) => t.endsWith('_new')), []);
    for (const t of ['interview_choices', 'stated_no'])
      assert.match(db.prepare('SELECT sql FROM sqlite_schema WHERE name = ?').get(t).sql, /\)\s*STRICT$/, t);
  });

  test('the new checks hold: answer values, the alcohol target, and the unique keys', () => {
    const { db, ids } = before();
    db.exec(MIGRATION_2);
    const choice = db.prepare("INSERT INTO interview_choices (person_id, picture, position, activity_id, answer, shown_at) VALUES (?, 2, ?, ?, ?, ?)");
    choice.run(PERSON_A, 1, ids[0], 'would_not_do', AT);
    assert.throws(() => choice.run(PERSON_A, 2, ids[1], 'maybe', AT), /CHECK constraint failed/);
    assert.throws(() => choice.run(PERSON_A, 3, ids[0], null, AT), /UNIQUE constraint failed/);
    const no = db.prepare('INSERT INTO stated_no (person_id, target_type, target_id, quote, stated_at) VALUES (?, ?, ?, ?, ?)');
    no.run(PERSON_A, 'alcohol', 'alcohol_centred', "I don't drink", AT);
    assert.throws(() => no.run(PERSON_B, 'alcohol', 'beer', 'no beer', AT), /CHECK constraint failed/);
    assert.throws(() => no.run(PERSON_B, 'mood', 'loud', 'no', AT), /CHECK constraint failed/);
    assert.throws(() => no.run(PERSON_A, 'alcohol', 'alcohol_centred', 'again', AT), /UNIQUE constraint failed/);
  });

  test('deleting a person still removes their rows in both rebuilt tables', () => {
    const { db } = before();
    db.exec(MIGRATION_2);
    db.prepare('DELETE FROM people WHERE id = ?').run(PERSON_A);
    assert.equal(count(db, 'interview_choices', `person_id = '${PERSON_A}'`), 0);
    assert.equal(count(db, 'stated_no', `person_id = '${PERSON_A}'`), 0);
    assert.equal(count(db, 'interview_choices', `person_id = '${PERSON_B}'`), 1);
    assert.equal(count(db, 'stated_no', `person_id = '${PERSON_B}'`), 1);
  });
});
