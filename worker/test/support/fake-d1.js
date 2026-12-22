// An in-memory stand-in for a D1 binding, built on node:sqlite. It runs every real migration with foreign keys
// on, as D1 has them, and offers the part of the D1 API the connector uses: prepare, bind, first, all, run
// and batch. A batch runs as one transaction and rolls back as a whole when one statement fails.
// Like D1, bind refuses undefined. It also refuses booleans and objects, so the code passes only null,
// numbers and strings, whose conversion is the same in D1 and here.
import { copyFileSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildLoadSql } from '../../scripts/build-load-sql.mjs';
import { madeUpFiles } from './made-up-records.js';

let DatabaseSync = null;
try {
  ({ DatabaseSync } = await import('node:sqlite'));
} catch {
  DatabaseSync = null;
}
export const sqliteAvailable = DatabaseSync !== null;

// Every migration, in the order wrangler applies them (by file name).
const MIGRATIONS_DIR = fileURLToPath(new URL('../../migrations/', import.meta.url));
export const MIGRATIONS = readdirSync(MIGRATIONS_DIR)
  .filter((f) => /^\d{4}_.*\.sql$/.test(f))
  .sort()
  .map((f) => readFileSync(join(MIGRATIONS_DIR, f), 'utf8'));
const DATA_DIR = fileURLToPath(new URL('../../../planning/data', import.meta.url));
// The load SQL for each load time, built once.
const loadSql = new Map();
const LOAD_NOW = '2026-12-10T12:00:00Z';

// The load SQL of the 44 hand-made records and the made-up ones (made-up-records.js). It names its files, so a
// checkout that also holds the private collected records gives the same database as a fresh clone.
function buildTestLoad(now) {
  const dir = mkdtempSync(join(tmpdir(), 'whim-fake-d1-'));
  try {
    for (const f of ['sf-records.json', 'watford-records.json']) copyFileSync(join(DATA_DIR, f), join(dir, f));
    for (const [name, doc] of Object.entries(madeUpFiles())) writeFileSync(join(dir, name), JSON.stringify(doc));
    // The loader warns about each missing evidence and source-text file. Here they are left out on purpose.
    const warn = console.warn;
    console.warn = () => {};
    try {
      return buildLoadSql({ dataDir: dir, now }).sql;
    } finally {
      console.warn = warn;
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const plain = (row) => (row ? { ...row } : row);

// The error D1 throws for every write once the account is over the free plan's daily rows written, until 00:00 UTC.
export const D1_WRITE_LIMIT_ERROR = "D1_ERROR: Your account has exceeded D1's free tier daily row write limit";
// A statement that writes. No write in the code starts with a WITH clause.
const WRITE_RE = /^\s*(?:INSERT|UPDATE|DELETE|REPLACE)\b/i;

class FakeStatement {
  constructor(d1, sql, values = []) {
    this.d1 = d1;
    this.sql = sql;
    this.values = values;
  }

  bind(...values) {
    for (const v of values) {
      if (!(v === null || typeof v === 'number' || typeof v === 'string'))
        throw new TypeError(`D1_TYPE_ERROR: Type '${typeof v}' not supported`);
    }
    return new FakeStatement(this.d1, this.sql, values);
  }

  // Runs the statement and returns D1's result shape.
  execute() {
    this.d1.calls.push(this.sql);
    this.d1.beforeEach(this.sql);
    const results = this.d1.db.prepare(this.sql).all(...this.values).map(plain);
    const meta = this.d1.db.prepare('SELECT changes() AS changes, last_insert_rowid() AS last_row_id').get();
    return { results, success: true, meta: { changes: meta.changes, last_row_id: meta.last_row_id } };
  }

  async first(column) {
    const row = this.execute().results[0] ?? null;
    if (row === null || column === undefined) return row;
    if (!(column in row)) throw new Error(`D1_COLUMN_NOTFOUND: ${column}`);
    return row[column];
  }

  async all() {
    return this.execute();
  }

  async run() {
    return this.execute();
  }
}

export class FakeD1 {
  // activities: load the hand-made records and about 3,500 made-up ones. Without it the database
  // has the tables and no activities. loadNow is the load time that decides which sessions are past.
  constructor({ activities = false, loadNow = LOAD_NOW } = {}) {
    this.db = new DatabaseSync(':memory:');
    this.db.exec('PRAGMA foreign_keys = ON');
    for (const sql of MIGRATIONS) this.db.exec(sql);
    if (activities) {
      if (!loadSql.has(loadNow)) loadSql.set(loadNow, buildTestLoad(loadNow));
      this.db.exec(loadSql.get(loadNow));
    }
    this.calls = [];
    this.beforeEach = () => {};
  }

  prepare(sql) {
    return new FakeStatement(this, sql);
  }

  async batch(statements) {
    this.db.exec('BEGIN');
    try {
      const out = statements.map((s) => s.execute());
      this.db.exec('COMMIT');
      return out;
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
  }

  // Test helpers, not part of D1.

  // From now on every statement that writes throws the error D1 gives once the account has used its 100,000 rows
  // written for the day (free plan). Reads still work, as they do on D1.
  refuseWrites(message = D1_WRITE_LIMIT_ERROR) {
    this.beforeEach = (sql) => {
      if (WRITE_RE.test(sql)) throw new Error(message);
    };
  }

  rows(sql, ...values) {
    return this.db.prepare(sql).all(...values).map(plain);
  }

  count(table, where = '1', ...values) {
    return this.db.prepare(`SELECT count(*) AS n FROM ${table} WHERE ${where}`).get(...values).n;
  }
}
