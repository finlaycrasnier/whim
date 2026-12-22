// Makes the activity vectors and writes one SQL file that loads them into D1 ("Embedding" in
// planning/03-architecture.md, steps 5 to 8). An admin runs it by hand until the embedding job exists.
//
// Run from the worker folder. The script imports wrangler, so install it once without saving it:
//   npm install --no-save wrangler
//   node scripts/embed-activities.mjs [--dims <n>] [--cache-only] [--sample <n>] [--out <file>] [--data <folder>]
// Then load the file into the LOCAL database to test it:
//   npx wrangler d1 execute whim --local --file .load/activity-vectors.sql
//
// What it does:
// 1. Reads planning/data/activity-texts.json (the checked rewrite and profile of each record) and the record files
//    (title, genre and source text of each record).
// 2. Leaves out a record with no stored text, a text with no read mark (written_by), and a text whose source
//    fingerprint differs from the sha256 of the record's current source text. Matching holds those records back,
//    because they get no vector.
// 3. Builds the activity text as the blind test of 12 December 2026 built it (planning/evaluations/
//    rewrite-2026-12-12/embed.mjs), so the vectors are the ones that test judged:
//      "<title>. <rewrite> <profile>"  and, when the record has a genre, " Genre: <genre>."
// 4. Embeds the texts with @cf/qwen/qwen3-embedding-0.6b on Workers AI, 25 texts a call, through wrangler's platform
//    proxy. Each call sends the texts as `text` and sets `instruction` to '' explicitly (build note under
//    "Embedding"). Before the run it checks on one text that the model applies no instruction to `text`: the `text`
//    vector must equal the `documents` vector and differ from the `queries` vector, which gets the model's default
//    search instruction. A failed call is tried again, up to 4 times, with a growing wait.
// 5. Keeps the first --dims numbers of each vector (Matryoshka truncation, which Qwen3-Embedding supports; default
//    512, see DEFAULT_DIMS), scales the result to length 1 and writes it as a BLOB of 32-bit floats, little-endian.
//    The version names the size, because vectors of two sizes cannot be compared. Why short vectors: matching reads
//    and compares the vector of every activity that passed the filters inside the 10 ms limit of the free plan
//    ("Later: shorter vectors" under "Embedding"). The test of 12 December 2026 is in
//    planning/evaluations/taste-2026-12-12/dimensions.md.
// 6. Writes one keyed upsert per vector into activity_vectors. A vector that is already stored unchanged writes
//    nothing, so running the file twice changes nothing and the second run writes no rows. The last statement sets
//    settings.active_embedding_version, and only when every vector of the version is in the table.
//
// Every vector it receives is also kept in .load/embed-cache-<version>.jsonl, keyed by the record id and a hash of
// the activity text. A second run reuses them and calls Workers AI only for new or changed texts.
//
// The cache holds the full 1,024 numbers, so a new size needs no new Workers AI call. --cache-only stops with an
// error instead of calling Workers AI when a text is not in the cache.
//
// --sample <n> embeds only the first n records (by id) and writes .load/activity-vectors-sample.sql, which does
// not set the active version. Use it to test the script before the full run.
import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { sqlString } from './build-load-sql.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
export const DEFAULT_DATA_DIR = resolve(HERE, '../../planning/data');
const LOAD_DIR = resolve(HERE, '../.load');

export const MODEL = '@cf/qwen/qwen3-embedding-0.6b';
// The size the model returns, and the size Whim stores. 512 is the smallest size tested on 12 December 2026 that keeps
// the nearest activities of the interview tiles (4.25 of 5 the same as at 1,024 on average, and every changed
// neighbour is the same sort of activity). It halves the cost of reading the vectors. 256 kept 3.94 of 5 and gave
// the mini golf tile a talk night in place of bowling and bocce.
export const VECTOR_SIZE = 1024;
export const DEFAULT_DIMS = 512;
const BATCH = 25;
const TRIES = 4;

// The name of a set of vectors: the model and the version of the prompts that wrote the texts.
// The full size keeps the name of the first load, which has no size in it.
export const embeddingVersion = (promptVersion, dims = DEFAULT_DIMS) =>
  dims === VECTOR_SIZE ? `qwen3-embedding-0.6b/texts-${promptVersion}` : `qwen3-embedding-0.6b-d${dims}/texts-${promptVersion}`;

// The first dims numbers of a full vector, scaled to length 1.
export function truncate(vector, dims) {
  return unit(Array.from(vector.subarray(0, dims)));
}

const sha256 = (text) => createHash('sha256').update(text, 'utf8').digest('hex');

// The activity text, exactly as the blind test built it.
export function activityText(record, text) {
  const genre = typeof record.genre === 'string' && record.genre.trim() !== '' ? ` Genre: ${record.genre}.` : '';
  return `${record.title}. ${text.rewrite} ${text.profile}${genre}`;
}

// Reads the texts and the records, and returns the rows to embed and the records left out with the reason.
// Returns { promptVersion, rows: [{ id, text, fingerprint, readBy }], skipped: [{ id, why }] }.
export function readInputs(dataDir = DEFAULT_DATA_DIR) {
  const textsPath = join(dataDir, 'activity-texts.json');
  if (!existsSync(textsPath)) throw new Error(`${textsPath} is missing. It holds the rewrites of the collected records, which are not in the public repo.`);
  const store = JSON.parse(readFileSync(textsPath, 'utf8'));
  if (typeof store.prompt_version !== 'string' || !store.texts) throw new Error('activity-texts.json has no prompt_version or texts');
  const rows = [];
  const skipped = [];
  const files = readdirSync(dataDir).filter((f) => f.endsWith('-records.json')).sort();
  const seen = new Set();
  for (const file of files) {
    const prefix = file.slice(0, -'-records.json'.length);
    const records = JSON.parse(readFileSync(join(dataDir, file), 'utf8')).records;
    const sourcePath = join(dataDir, `${prefix}-source-text.json`);
    // The public repo has no source-text files. Without one, no text can be checked against its source.
    const hasSourceText = existsSync(sourcePath);
    if (!hasSourceText) console.warn(`${sourcePath} is missing: the records in ${file} are left out, because their texts cannot be checked against the source text.`);
    const sources = hasSourceText ? JSON.parse(readFileSync(sourcePath, 'utf8')).texts ?? {} : {};
    for (const record of records) {
      if (seen.has(record.id)) continue;
      seen.add(record.id);
      const text = store.texts[record.id];
      const source = sources[record.id]?.text;
      if (!text) skipped.push({ id: record.id, why: 'no stored text' });
      else if (typeof text.written_by !== 'string' || text.written_by === '') skipped.push({ id: record.id, why: 'no read mark' });
      else if (!hasSourceText) skipped.push({ id: record.id, why: 'no source-text file' });
      else if (typeof source !== 'string' || text.source_fingerprint !== sha256(source)) skipped.push({ id: record.id, why: 'source text changed' });
      else if (typeof record.title !== 'string' || record.title.trim() === '') skipped.push({ id: record.id, why: 'no title' });
      else rows.push({ id: record.id, text: activityText(record, text), fingerprint: text.source_fingerprint, readBy: text.written_by });
    }
  }
  rows.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return { promptVersion: store.prompt_version, rows, skipped };
}

function unit(values) {
  const length = Math.hypot(...values);
  if (!(length > 0)) throw new Error('the model returned a vector of length 0');
  return Float32Array.from(values, (x) => x / length);
}

const hexOf = (vector) => Buffer.from(vector.buffer, vector.byteOffset, vector.byteLength).toString('hex').toUpperCase();

// One SQL statement per vector. The activity id comes from its public id, so the file needs no id map.
// A vector whose text, numbers, source fingerprint and reader are all unchanged writes nothing: D1 counts every row
// an UPDATE or a REPLACE touches, also when the values are the same.
// The check covers every column, not the fingerprint alone, because the activity text also holds the title and the
// genre, which can change while the source text stays the same. A changed vector gets a new created_at, as the
// INSERT OR REPLACE of before gave every vector.
const VECTOR_COLUMNS = ['activity_text', 'vector', 'source_text_fingerprint', 'read_by'];
export function vectorSql(version, row, vector) {
  const changed = VECTOR_COLUMNS.map((c) => `activity_vectors.${c} IS NOT excluded.${c}`).join(' OR ');
  const sets = `DO UPDATE SET ${[...VECTOR_COLUMNS, 'created_at'].map((c) => `${c} = excluded.${c}`).join(', ')}\n  WHERE ${changed}`;
  return (
    'INSERT INTO activity_vectors (activity_id, embedding_version, activity_text, vector, source_text_fingerprint, read_by)\n' +
    `SELECT id, ${sqlString(version)}, ${sqlString(row.text)}, X'${hexOf(vector)}', ${sqlString(row.fingerprint)}, ${sqlString(row.readBy)}\n` +
    `FROM activities WHERE public_id = ${sqlString(row.id)}\n` +
    `ON CONFLICT (activity_id, embedding_version) ${sets};`
  );
}

// Sets the active version only when the table holds a vector of it for every row in this file that has an activity,
// and only when it is not the active version already, so a reload writes no row here either.
export function activateSql(version, ids) {
  const list = sqlString(JSON.stringify(ids));
  return (
    `UPDATE settings SET active_embedding_version = ${sqlString(version)}\n` +
    `WHERE id = 1 AND active_embedding_version IS NOT ${sqlString(version)} AND NOT EXISTS (\n` +
    `  SELECT 1 FROM json_each(${list}) j JOIN activities a ON a.public_id = j.value\n` +
    `  WHERE NOT EXISTS (SELECT 1 FROM activity_vectors v WHERE v.activity_id = a.id AND v.embedding_version = ${sqlString(version)}));`
  );
}

async function run(ai, input) {
  let wait = 2000;
  for (let attempt = 1; ; attempt++) {
    try {
      const out = await ai.run(MODEL, input);
      if (!Array.isArray(out?.data)) throw new Error('no data in the answer');
      return out;
    } catch (err) {
      if (attempt >= TRIES) throw err;
      console.log(`  call failed (${String(err.message).slice(0, 120)}), try ${attempt + 1} of ${TRIES} in ${wait / 1000} s`);
      await new Promise((r) => setTimeout(r, wait));
      wait *= 2;
    }
  }
}

// The build note: confirm that Workers AI applies no instruction to `text`.
async function checkNoInstruction(ai, text) {
  const near = (a, b) => a.reduce((s, x, i) => s + x * b[i], 0);
  const asText = unit((await run(ai, { text: [text], instruction: '' })).data[0]);
  const asDocument = unit((await run(ai, { documents: [text] })).data[0]);
  const asQuery = unit((await run(ai, { queries: [text] })).data[0]);
  const same = near(asText, asDocument);
  const query = near(asText, asQuery);
  console.log(`Instruction check: text vs documents ${same.toFixed(5)}, text vs queries ${query.toFixed(5)}`);
  if (same < 0.9999 || query > 0.999) throw new Error('Workers AI seems to apply an instruction to activity text. Stop and check the model page.');
}

function parseArgs(argv) {
  const args = { data: DEFAULT_DATA_DIR, out: null, sample: null, dims: DEFAULT_DIMS, cacheOnly: false };
  for (let i = 0; i < argv.length; i += 2) {
    const [flag, value] = [argv[i], argv[i + 1]];
    if (flag === '--cache-only') {
      args.cacheOnly = true;
      i--;
      continue;
    }
    if (!['--data', '--out', '--sample', '--dims'].includes(flag) || value === undefined)
      throw new Error('usage: node scripts/embed-activities.mjs [--dims <n>] [--cache-only] [--sample <n>] [--out <file>] [--data <folder>]');
    if (flag === '--dims') {
      args.dims = Number(value);
      if (!Number.isInteger(args.dims) || args.dims < 32 || args.dims > VECTOR_SIZE) throw new Error(`--dims needs a whole number from 32 to ${VECTOR_SIZE}`);
    } else if (flag === '--sample') {
      args.sample = Number(value);
      if (!Number.isInteger(args.sample) || args.sample < 1) throw new Error('--sample needs a whole number above 0');
    } else args[flag.slice(2)] = resolve(value);
  }
  return args;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const { promptVersion, rows: all, skipped } = readInputs(args.data);
  const version = embeddingVersion(promptVersion, args.dims);
  const rows = args.sample ? all.slice(0, args.sample) : all;
  const out = args.out ?? join(LOAD_DIR, args.sample ? 'activity-vectors-sample.sql' : 'activity-vectors.sql');
  console.log(`Version ${version}. ${all.length} records have a checked text, ${skipped.length} are left out.`);
  for (const s of skipped) console.log(`  left out ${s.id}: ${s.why}`);
  if (all.length === 0) throw new Error('no record has a checked text, so there is nothing to embed. The source-text files in planning/data are needed for the check.');

  mkdirSync(LOAD_DIR, { recursive: true });
  const cachePath = join(LOAD_DIR, `embed-cache-${embeddingVersion(promptVersion, VECTOR_SIZE).replaceAll('/', '_')}.jsonl`);
  const cache = new Map();
  if (existsSync(cachePath)) {
    for (const line of readFileSync(cachePath, 'utf8').split('\n')) {
      if (!line) continue;
      const e = JSON.parse(line);
      cache.set(`${e.id}|${e.textHash}`, Float32Array.from(e.vector));
    }
  }
  const todo = rows.filter((r) => !cache.has(`${r.id}|${sha256(r.text)}`));
  console.log(`${rows.length - todo.length} vectors come from the cache, ${todo.length} need Workers AI.`);

  if (todo.length > 0 && args.cacheOnly) throw new Error(`${todo.length} texts are not in the cache, and --cache-only forbids a Workers AI call`);
  if (todo.length > 0) {
    const { getPlatformProxy } = await import('wrangler');
    const { env, dispose } = await getPlatformProxy({ configPath: resolve(HERE, '../wrangler.jsonc') });
    try {
      await checkNoInstruction(env.AI, todo[0].text);
      let tokens = 0;
      for (let i = 0; i < todo.length; i += BATCH) {
        const chunk = todo.slice(i, i + BATCH);
        const answer = await run(env.AI, { text: chunk.map((r) => r.text), instruction: '' });
        if (answer.data.length !== chunk.length) throw new Error(`asked for ${chunk.length} vectors and got ${answer.data.length}`);
        tokens += answer.usage?.prompt_tokens ?? 0;
        answer.data.forEach((values, j) => {
          if (values.length !== VECTOR_SIZE) throw new Error(`a vector has ${values.length} numbers, not ${VECTOR_SIZE}`);
          const vector = unit(values);
          const textHash = sha256(chunk[j].text);
          cache.set(`${chunk[j].id}|${textHash}`, vector);
          appendFileSync(cachePath, `${JSON.stringify({ id: chunk[j].id, textHash, vector: Array.from(vector) })}\n`);
        });
        console.log(`  ${Math.min(i + BATCH, todo.length)} of ${todo.length} embedded (${tokens} tokens so far)`);
      }
      console.log(`Workers AI read ${tokens} tokens.`);
    } finally {
      await dispose();
    }
  }

  const statements = [
    '-- Generated by worker/scripts/embed-activities.mjs. Do not edit by hand.',
    `-- Embedding version: ${version}. Model: ${MODEL}, no instruction, the first ${args.dims} of ${VECTOR_SIZE} numbers as 32-bit floats, scaled to length 1.`,
    '-- Every write is keyed and changes a row only when a value differs, so running this file twice changes nothing',
    '-- and the second run writes no rows.',
    '',
  ];
  for (const r of rows) statements.push(vectorSql(version, r, truncate(cache.get(`${r.id}|${sha256(r.text)}`), args.dims)), '');
  if (!args.sample) statements.push(activateSql(version, rows.map((r) => r.id)), '');
  writeFileSync(out, statements.join('\n'));
  console.log(`Wrote ${out} with ${rows.length} vectors${args.sample ? ' (a sample: it does not set the active version)' : ''}.`);
  console.log(`Load it into the local database: npx wrangler d1 execute whim --local --file ${out}`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    console.error(`Cannot make the vectors. ${err.message}`);
    process.exit(1);
  });
}
