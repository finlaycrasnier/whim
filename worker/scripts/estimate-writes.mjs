// Estimates how many D1 rows a load file would write, before it runs on the live database.
//
// D1's free plan allows 100,000 rows written a day for the whole account, shared by the connector, the collector and
// every load. Over it, every write fails until 00:00 UTC (it happened on 15 December 2026, after two full reloads).
// D1 counts each row an INSERT, UPDATE or DELETE touches, also when the values do not change, and one more row for
// each index entry a write touches.
//
// The script copies the local database (wrangler's .wrangler/state, or --db), runs the files on the copy in Node's
// built-in SQLite with foreign keys on, as D1 has them, and counts per table:
// - the rows inserted, updated and deleted (a REPLACE counts as a delete and an insert)
// - the index entries those writes touch, from the copy's own schema: an insert or a delete touches every index
//   that holds the row (a partial index only when its WHERE holds), and an update touches an index only when the
//   statement sets one of its columns
// The estimate is the sum. It is an upper bound: the local D1 of 15 December 2026 counted a delete as one row, with
// no index entries. The local database itself is not changed.
//
// Run from the worker folder:
//   node scripts/estimate-writes.mjs --file .load/activities.sql [--file .load/activity-vectors.sql ...] [--db <file>]
// Each file runs on the copy after the ones before it, as the load steps run them, and gets its own count.
import { copyFileSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const LOCAL_D1_DIR = resolve(HERE, '../.wrangler/state/v3/d1/miniflare-D1DatabaseObject');
export const DAILY_ROWS_WRITTEN = 100_000;

// The local D1 database file: the one .sqlite file in wrangler's state folder that is not its metadata.
export function localDatabase(dir = LOCAL_D1_DIR) {
  const files = existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith('.sqlite') && f !== 'metadata.sqlite') : [];
  if (files.length !== 1) {
    throw new Error(`${dir} holds ${files.length} databases. Apply the migrations locally first (npx wrangler d1 migrations apply whim --local), or name one with --db.`);
  }
  return join(dir, files[0]);
}

const quoteId = (name) => `"${name.replaceAll('"', '""')}"`;
const quoteText = (text) => `'${text.replaceAll("'", "''")}'`;

// A partial index's WHERE with each column named as a column of the given row (NEW or OLD). Words inside quotes
// are left alone.
function onRow(where, columns, row) {
  return where.split(/('(?:[^']|'')*')/).map((part, i) => (i % 2 === 1 ? part : part.replace(/\b[A-Za-z_][A-Za-z0-9_]*\b/g, (w) => (columns.has(w) ? `${row}.${w}` : w)))).join('');
}

// The columns of a table that an expression index reads: every word of the index's key list that names a column.
// (An expression index lists no column in PRAGMA index_info, but it changes only when one of these changes.)
function expressionColumns(sql, columns) {
  const keys = sql ? /\bON\s+[^\s(]+\s*\(([\s\S]*)\)\s*(?:WHERE\b[\s\S]*)?$/i.exec(sql)?.[1] ?? '' : '';
  const words = keys.split(/('(?:[^']|'')*')/).filter((_, i) => i % 2 === 0).join(' ').match(/[A-Za-z_][A-Za-z0-9_]*/g) ?? [];
  return [...new Set(words.filter((w) => columns.has(w)))];
}

// Every index of the database's own tables: { name, table, columns, where }. columns lists the columns the index
// holds or reads (for an expression index, the columns its expressions use).
export function readIndexes(db) {
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' AND name <> 'd1_migrations'").all().map((r) => r.name);
  const out = [];
  for (const table of tables) {
    for (const idx of db.prepare(`PRAGMA index_list(${quoteId(table)})`).all()) {
      const cols = db.prepare(`PRAGMA index_info(${quoteId(idx.name)})`).all();
      const sql = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'index' AND name = ?").get(idx.name)?.sql ?? null;
      const where = idx.partial && sql ? /\bWHERE\b([\s\S]*)$/i.exec(sql)?.[1].trim() ?? null : null;
      let columns = cols.map((c) => c.name);
      if (cols.some((c) => c.cid < 0)) {
        const own = new Set(db.prepare(`PRAGMA table_info(${quoteId(table)})`).all().map((c) => c.name));
        columns = [...new Set([...columns.filter(Boolean), ...expressionColumns(sql, own)])];
      }
      out.push({ name: idx.name, table, columns, where });
    }
  }
  return { tables, indexes: out };
}

// Adds temporary triggers that count every row written and every index entry touched, in temp.write_counts.
function addCounters(db) {
  const { tables, indexes } = readIndexes(db);
  db.exec('PRAGMA recursive_triggers = ON'); // so a REPLACE's delete fires the delete counter
  db.exec('CREATE TEMP TABLE write_counts (name TEXT PRIMARY KEY, n INTEGER NOT NULL DEFAULT 0)');
  const counter = (name) => {
    db.prepare('INSERT OR IGNORE INTO temp.write_counts (name) VALUES (?)').run(name);
    return `UPDATE temp.write_counts SET n = n + 1 WHERE name = ${quoteText(name)};`;
  };
  let n = 0;
  const trigger = (event, table, when, body) => {
    n += 1;
    db.exec(`CREATE TEMP TRIGGER count_${n} AFTER ${event} ON main.${quoteId(table)}${when ? ` WHEN ${when}` : ''} BEGIN ${body} END`);
  };
  for (const table of tables) {
    for (const event of ['INSERT', 'UPDATE', 'DELETE']) trigger(event, table, null, counter(`${table}\t${event.toLowerCase()}`));
  }
  for (const idx of indexes) {
    const columns = new Set(db.prepare(`PRAGMA table_info(${quoteId(idx.table)})`).all().map((c) => c.name));
    const holds = (row) => (idx.where ? `(${onRow(idx.where, columns, row)})` : null);
    const body = counter(`${idx.table}\tindex`);
    trigger('INSERT', idx.table, holds('NEW'), body);
    trigger('DELETE', idx.table, holds('OLD'), body);
    const of = idx.columns ? `UPDATE OF ${idx.columns.map(quoteId).join(', ')}` : 'UPDATE';
    trigger(of, idx.table, idx.where ? `${holds('NEW')} OR ${holds('OLD')}` : null, body);
  }
  return indexes;
}

function readCounts(db) {
  const out = {};
  for (const { name, n } of db.prepare('SELECT name, n FROM temp.write_counts').all()) {
    const [table, kind] = name.split('\t');
    out[table] ??= { inserted: 0, updated: 0, deleted: 0, index: 0 };
    out[table][{ insert: 'inserted', update: 'updated', delete: 'deleted', index: 'index' }[kind]] += n;
  }
  db.exec('UPDATE temp.write_counts SET n = 0');
  return out;
}

// Runs each file on a copy of dbPath and returns [{ file, tables: { table: { inserted, updated, deleted, index,
// rows } }, rows }], where rows is the estimate of D1 rows written.
export async function estimateWrites(dbPath, files) {
  const { DatabaseSync } = await import('node:sqlite');
  const dir = mkdtempSync(join(tmpdir(), 'whim-estimate-'));
  try {
    const copy = join(dir, 'local.sqlite');
    for (const suffix of ['', '-wal', '-shm']) if (existsSync(dbPath + suffix)) copyFileSync(dbPath + suffix, copy + suffix);
    const db = new DatabaseSync(copy);
    db.exec('PRAGMA foreign_keys = ON');
    addCounters(db);
    const results = [];
    for (const file of files) {
      db.exec(readFileSync(file, 'utf8'));
      const tables = {};
      let rows = 0;
      for (const [table, c] of Object.entries(readCounts(db))) {
        const sum = c.inserted + c.updated + c.deleted + c.index;
        if (sum === 0) continue;
        tables[table] = { ...c, rows: sum };
        rows += sum;
      }
      results.push({ file, tables, rows });
    }
    db.close();
    return results;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export function report(results) {
  const lines = [];
  const pad = (v, n) => String(v).padStart(n);
  for (const { file, tables, rows } of results) {
    lines.push(`${basename(file)}: about ${rows.toLocaleString('en-GB')} rows written (${((rows / DAILY_ROWS_WRITTEN) * 100).toFixed(1)}% of the 100,000 a day)`);
    const entries = Object.entries(tables).sort((a, b) => b[1].rows - a[1].rows);
    if (entries.length === 0) lines.push('  no table changes');
    else lines.push(`  ${'table'.padEnd(20)}${pad('inserted', 10)}${pad('updated', 10)}${pad('deleted', 10)}${pad('index', 10)}${pad('rows', 10)}`);
    for (const [table, c] of entries) lines.push(`  ${table.padEnd(20)}${pad(c.inserted, 10)}${pad(c.updated, 10)}${pad(c.deleted, 10)}${pad(c.index, 10)}${pad(c.rows, 10)}`);
  }
  if (results.length > 1) {
    const total = results.reduce((n, r) => n + r.rows, 0);
    lines.push(`All files: about ${total.toLocaleString('en-GB')} rows written (${((total / DAILY_ROWS_WRITTEN) * 100).toFixed(1)}% of the 100,000 a day)`);
  }
  return lines.join('\n');
}

function parseArgs(argv) {
  const args = { files: [], db: null };
  for (let i = 0; i < argv.length; i += 2) {
    const [flag, value] = [argv[i], argv[i + 1]];
    if (!['--file', '--db'].includes(flag) || value === undefined) throw new Error('usage: node scripts/estimate-writes.mjs --file <load file> [--file <load file> ...] [--db <sqlite file>]');
    if (flag === '--file') args.files.push(resolve(value));
    else args.db = resolve(value);
  }
  if (args.files.length === 0) throw new Error('name at least one load file with --file');
  return args;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const args = parseArgs(process.argv.slice(2));
    const dbPath = args.db ?? localDatabase();
    console.log(`Running on a copy of ${dbPath}. The local database does not change.`);
    console.log(report(await estimateWrites(dbPath, args.files)));
  } catch (err) {
    console.error(`Cannot estimate the writes. ${err.message}`);
    process.exit(1);
  }
}
