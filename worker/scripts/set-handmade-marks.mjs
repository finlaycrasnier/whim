// Gives the hand-made activity records a sentiment mark, so they score on the same footing as collected records.
// The design is "The sentiment mark" in planning/03-architecture.md. The hand-made records are the *-records.json files
// in planning/data that have no "collected" in their name: 30 for San Francisco and 14 for Watford. The other 16
// hand-made Watford records were taken over by the Watford collection and already hold a mark.
//
// The rule, in this order. The first step that applies gives the mark.
//   1. The record's own evidence, listed in planning/data/handmade-sentiment-signals.json: a line on the record's own
//      page that the activity sells out gives 4. A sell-out is a stated fact about demand.
//   2. The collector's lookup in the stored collected records of the same city (collector/src/facts.js, sentimentFor):
//      the act's marks, else the organiser's, else the venue's by lower-case place name. The collector takes the latest
//      mark. This script takes the median of the marks (the lower middle one), so the same input always gives the same mark.
//   3. 3, the neutral mark.
// No rating is invented and no page is fetched. The script reads only the files in planning/data.
//
// The public repo has no collected records and no evidence files. The 44 records already hold their marks, so the script
// runs without those files. A new record with no mark needs the evidence file of its city for the date, and gets the
// neutral mark when no collected records are there.
//
// Date. Each mark carries the date the record's pages were read (the evidence "checked" date, 2026-11-29 or 2026-12-01),
// not the day the script runs. The collector reads the latest mark of an act or an organiser by date. A later date here would make
// a hand-made mark override the judgment on the collected records of the same act or organiser.
//
// The script fills only records that hold no mark, so a second run changes nothing. It writes the marks into the record
// files and writes the SQL that sets the same marks in the live database.
//
// Run from the worker folder:
//   node scripts/set-handmade-marks.mjs [--data <folder>] [--sql <file>]
// The SQL file defaults to planning/data/handmade-sentiment-marks.sql. Apply it as the file's own header says.
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
export const DATA_DIR = resolve(HERE, '../../planning/data');
export const SQL_FILE = join(DATA_DIR, 'handmade-sentiment-marks.sql');
export const SIGNALS_FILE = 'handmade-sentiment-signals.json';

export const SELLS_OUT_MARK = 4;
export const NEUTRAL_MARK = 3;

// The hand-made record files: every *-records.json whose name has no "-collected-".
export function handmadeFiles(dir = DATA_DIR) {
  return readdirSync(dir).filter((f) => f.endsWith('-records.json') && !f.includes('-collected-')).sort();
}

const readJson = (path) => JSON.parse(readFileSync(path, 'utf8'));

// The lower median of a list of marks, as the collector's medianMark takes it. null for no marks.
export function medianOf(marks) {
  if (marks.length === 0) return null;
  const sorted = [...marks].sort((a, b) => a - b);
  return sorted[Math.ceil(sorted.length / 2) - 1];
}

const keyName = (id) => id.replace(/^(act|org):/, '');
const placeKey = (name) => (typeof name === 'string' ? name.toLowerCase().trim() : '');

// The stored marks of a city's collected records, grouped by act id, organiser id and lower-case place name.
export function indexCollected(collectedRecords) {
  const byAct = new Map();
  const byOrg = new Map();
  const byPlace = new Map();
  const add = (map, key, mark) => {
    if (!key) return;
    if (!map.has(key)) map.set(key, []);
    map.get(key).push(mark);
  };
  for (const r of collectedRecords) {
    const mark = r.sentiment?.mark;
    if (!Number.isInteger(mark)) continue;
    add(byAct, r.act_id, mark);
    add(byOrg, r.organiser_id, mark);
    add(byPlace, placeKey(r.place_name), mark);
  }
  return { byAct, byOrg, byPlace };
}

// The mark for one hand-made record: { mark, reason, date, pages }.
export function markFor(record, { signal, index, date }) {
  if (signal?.kind === 'sells_out') {
    return { mark: SELLS_OUT_MARK, reason: "The record's own page says it sells out, a sign of demand. No rating was read.", date, pages: [signal.url] };
  }
  if (signal) throw new Error(`${record.id}: unknown signal kind ${signal.kind}`);
  const lookups = [
    ['the act', record.act_id, index.byAct, 'its'],
    ['the organiser', record.organiser_id, index.byOrg, 'its'],
    ['the venue', placeKey(record.place_name), index.byPlace, 'its'],
  ];
  for (const [who, key, map] of lookups) {
    const marks = key ? map.get(key) : null;
    if (marks?.length) {
      const named = who === 'the venue' ? record.place_name : keyName(key);
      return {
        mark: medianOf(marks),
        reason: `No rating or review count on file. Same as ${who} (${named}) in the collected records: the median of ${marks.length} stored mark${marks.length === 1 ? '' : 's'}.`,
        date,
        pages: [],
      };
    }
  }
  return { mark: NEUTRAL_MARK, reason: 'No rating or review count on file, and no collected record of the act, organiser or venue. The neutral mark.', date, pages: [] };
}

// Adds a mark to every record of a hand-made file that has none. Returns the record ids it changed.
// city prefix "sf" reads sf-collected-records.json for the lookup. evidence is the file's evidence object keyed by id.
export function fillFile(doc, { evidence, signals, collectedRecords }) {
  const index = indexCollected(collectedRecords);
  const changed = [];
  doc.records = doc.records.map((record) => {
    if (record.sentiment) return record;
    const date = evidence[record.id]?.checked;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date ?? '')) throw new Error(`${record.id}: the evidence file has no checked date`);
    changed.push(record.id);
    return { ...record, sentiment: markFor(record, { signal: signals[record.id], index, date }) };
  });
  return changed;
}

const q = (text) => `'${String(text).replaceAll("'", "''")}'`;

// The SQL that sets the stored marks in the live database. A row changes only while its mark is empty, so a second run
// writes no rows, and a mark the collector or a later estimate has set is never overwritten.
export function buildSql(records) {
  const lines = [
    '-- Sets the sentiment mark of the hand-made activity records. Built by worker/scripts/set-handmade-marks.mjs from the',
    '-- sentiment of each record in planning/data/*-records.json (the files with no "collected" in the name). Do not edit by hand.',
    '-- A row changes only while its sentiment_mark is empty, so a second run writes no rows.',
    '-- Apply it once from the worker folder, locally first and then on the live database:',
    '--   npx wrangler d1 execute whim --local --file ../planning/data/handmade-sentiment-marks.sql',
    '--   npx wrangler d1 execute whim --remote --file ../planning/data/handmade-sentiment-marks.sql',
    `-- Rows written: ${records.length} updates, plus the index entries each update adds (see "The write budget" in worker/README.md).`,
  ];
  for (const r of records) {
    const s = r.sentiment;
    lines.push(
      `UPDATE activities SET sentiment_mark = ${s.mark}, sentiment_reason = ${q(s.reason)}, sentiment_on = ${q(s.date)}, sentiment_pages = ${q(JSON.stringify(s.pages))} WHERE public_id = ${q(r.id)} AND sentiment_mark IS NULL;`,
    );
  }
  return `${lines.join('\n')}\n`;
}

// The hand-made records of a data folder, with the marks the rule gives them, without writing anything.
export function readHandmade(dir = DATA_DIR) {
  const signals = existsSync(join(dir, SIGNALS_FILE)) ? readJson(join(dir, SIGNALS_FILE)).signals : {};
  return handmadeFiles(dir).map((file) => {
    const prefix = file.replace(/-records\.json$/, '');
    const collectedPath = join(dir, `${prefix}-collected-records.json`);
    const evidencePath = join(dir, `${prefix}-evidence.json`);
    return {
      file,
      doc: readJson(join(dir, file)),
      evidence: existsSync(evidencePath) ? readJson(evidencePath).evidence : {},
      signals,
      collectedRecords: existsSync(collectedPath) ? readJson(collectedPath).records : [],
    };
  });
}

function main(argv) {
  const opt = (name) => (argv.includes(name) ? argv[argv.indexOf(name) + 1] : null);
  const dir = resolve(opt('--data') ?? DATA_DIR);
  const sqlFile = resolve(opt('--sql') ?? join(dir, 'handmade-sentiment-marks.sql'));
  const all = [];
  for (const { file, doc, evidence, signals, collectedRecords } of readHandmade(dir)) {
    const changed = fillFile(doc, { evidence, signals, collectedRecords });
    if (changed.length > 0) writeFileSync(join(dir, file), JSON.stringify(doc, null, 1));
    console.log(`${file}: ${changed.length} marks added, ${doc.records.length - changed.length} already had one`);
    all.push(...doc.records);
  }
  writeFileSync(sqlFile, buildSql(all));
  const counts = {};
  for (const r of all) counts[r.sentiment.mark] = (counts[r.sentiment.mark] ?? 0) + 1;
  console.log(`${all.length} records, marks ${JSON.stringify(counts)}, SQL in ${sqlFile}`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main(process.argv.slice(2));
