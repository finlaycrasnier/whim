// Draws a card for every session a pick can show, and writes the cards table's load file.
//
// For each activity in planning/data/*-records.json (read as scripts/build-load-sql.mjs reads them): one card per
// session still to come, one per weekday with opening hours, or one keyed "any" when it has neither. The picture is
// the record's own photo from the photo cache when planning/data/*-photos.json lists one, and otherwise the record's
// scene (scripts/cards/scenes.mjs). The words are in scripts/cards/card-text.mjs and the drawing in
// scripts/cards/render.mjs. The design is "Where the card is made and stored" in planning/card-photos-plan.md.
//
// Output (both gitignored):
// - <out>/cards/a/<public id>-<session key>-<hash>.jpg, 1080 by 1080, under 150 KB, plus <out>/_headers. The folder
//   is the Worker's static assets directory (wrangler.jsonc), so /cards/a/... is served with no Worker time.
// - .load/cards.sql, one keyed row per card for the cards table (migrations/0005_cards.sql).
// The hash covers everything the card shows and the renderer's own code, so a card is drawn again only when
// something on it changes, and a changed card gets a new URL. Files no card needs any more are deleted.
//
// Run from the worker folder:
//   node scripts/build-cards.mjs [--now <UTC moment>] [--data <folder>] [--photo-dir <folder>] [--out <folder>]
//                                [--sql <file>] [--jobs <n>] [--only <id,id,...>]
// Deploy with npm run deploy, which checks the files against the load file (scripts/deploy.mjs). Then load the
// rows: npx wrangler d1 execute whim --remote --file .load/cards.sql
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { availableParallelism } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';
import { DEFAULT_DATA_DIR, readRecordFiles, sqlString, updateWhenChanged } from './build-load-sql.mjs';
import { activityFacts, cardSlots, fileKey } from './cards/card-text.mjs';
import { creditName } from './cards/credit.mjs';
import { SCENE, sceneFor } from './cards/scenes.mjs';
import { CARD_PATH_RE } from '../src/session-card.js';

const HERE = dirname(fileURLToPath(import.meta.url));
export const DEFAULT_OUT = resolve(HERE, '../.cards');
export const DEFAULT_SQL = resolve(HERE, '../.load/cards.sql');
export const DEFAULT_PHOTO_DIR = resolve(HERE, '../../collecting/cache/photos');
export const CARDS_SUBDIR = join('cards', 'a');
// The 30 scene cards (no event text), at /cards/s/<scene>.jpg. The collector's new activities show one until their
// own card is drawn (planning/collector-plan.md, section 4).
export const SCENES_SUBDIR = join('cards', 's');
// Stock photos (all CC0) that take the place of a scene's drawing: <scene>.jpg, with its credit in credits.json.
export const DEFAULT_STOCK_DIR = join(HERE, 'cards', 'stock');
const SCENES_FILE = fileURLToPath(new URL('../../planning/design/scenes/scenes.js', import.meta.url));
const MAX_STATEMENT_BYTES = 100_000;
// Workers static assets on the free plan: 20,000 files per version, 25 MiB per file.
export const MAX_FILES = 20_000;

// The renderer's code and font version. A change to either draws every card again.
const RENDERER = (() => {
  const h = createHash('sha256');
  for (const f of ['cards/render.mjs', 'cards/crop.mjs', 'cards/fonts.mjs']) h.update(readFileSync(join(HERE, f)));
  const require = createRequire(import.meta.url);
  h.update(JSON.parse(readFileSync(require.resolve('@fontsource/m-plus-rounded-1c/package.json'), 'utf8')).version);
  return h.digest('hex');
})();

const sha = (value) => createHash('sha256').update(value).digest('hex');

// ---- Photos ----

// The photo manifests: every planning/data/*-photos.json, merged. Each maps a record id to
// { file, width, height, kind: "photo" | "flyer", source }. No manifest means no photos.
export function readPhotoManifests(dataDir) {
  const out = {};
  if (!existsSync(dataDir)) return out;
  for (const f of readdirSync(dataDir).filter((n) => n.endsWith('-photos.json')).sort()) {
    const parsed = JSON.parse(readFileSync(join(dataDir, f), 'utf8'));
    for (const [id, entry] of Object.entries(parsed)) out[id] = entry;
  }
  return out;
}

// What scripts/photo-focus.swift found in each photo file (faces, text, the part that draws the eye), so that a crop
// keeps clear of it. Without the file a crop keeps the middle of the photo.
export function readPhotoFocus(dataDir) {
  const path = join(dataDir, 'photo-focus.json');
  return existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : {};
}

const CREDIT_MAX = 60;

// The picture for one record: its photo when the manifest lists a readable file, else its scene.
// Returns { type: 'photo', path, kind, credit, identity } or { type: 'scene', key, identity }.
export async function pictureFor(record, manifest, photoDir, check, focusOf = {}) {
  const entry = manifest[record.id];
  const key = sceneFor(record);
  const scene = { type: 'scene', key, identity: `scene:${sha(SCENE[key])}` };
  if (!entry || typeof entry.file !== 'string' || !/^[A-Za-z0-9._-]+$/.test(entry.file)) return scene;
  const path = join(photoDir, entry.file);
  if (!existsSync(path)) return { ...scene, missing: true };
  const bytes = readFileSync(path);
  if (!(await check(bytes))) return { ...scene, unreadable: true };
  const kind = entry.kind === 'flyer' ? 'flyer' : 'photo';
  const source = creditName(entry.source, record.link).slice(0, CREDIT_MAX);
  const focus = focusOf[entry.file] ?? null;
  return { type: 'photo', path, kind, focus, scene: key, credit: source ? `Photo: ${source}` : '', identity: `photo:${kind}:${sha(bytes)}:${sha(JSON.stringify(focus))}` };
}

// True when sharp can read the image's size.
async function sharpCanRead(bytes) {
  const sharp = createRequire(import.meta.url)('sharp');
  try {
    const m = await sharp(bytes).metadata();
    return Number.isInteger(m.width) && Number.isInteger(m.height) && m.width > 0 && m.height > 0;
  } catch {
    return false;
  }
}

// ---- The plan ----

// Every card the records need. Returns a list of activities, each
// { publicId, picture, cards: [{ sessionKey, fileName, hash, facts }] }. facts holds the full words, before fitting.
export async function planCards({ converted, manifest = {}, focus = {}, photoDir = DEFAULT_PHOTO_DIR, only = null, check = sharpCanRead }) {
  const plan = [];
  for (const { activity, sessions, hours, record } of converted) {
    if (only && !only.has(activity.public_id)) continue;
    const slots = cardSlots({ activity, sessions, hours });
    if (slots.length === 0) continue;
    if (!/^[a-z0-9_-]+$/.test(activity.public_id)) throw new Error(`${activity.public_id}: the id cannot go in a file name`);
    const picture = await pictureFor(record, manifest, photoDir, check, focus);
    const shared = activityFacts(activity);
    const cards = slots.map(({ key, when }) => {
      const facts = { title: shared.title, hook: shared.hook, where: shared.where, when, cost: shared.cost, time: shared.time, age: shared.age };
      const hash = sha(JSON.stringify([RENDERER, picture.identity, picture.credit ?? '', facts])).slice(0, 8);
      const fileName = `${activity.public_id}-${fileKey(key)}-${hash}.jpg`;
      if (!CARD_PATH_RE.test(`/cards/a/${fileName}`)) throw new Error(`${fileName}: not a card path the Worker accepts`);
      return { sessionKey: key, fileName, hash, facts };
    });
    plan.push({ publicId: activity.public_id, picture, cards });
  }
  return plan;
}

// ---- The load file ----

const activityRef = (publicId) => `(SELECT id FROM activities WHERE public_id = ${sqlString(publicId)})`;

// The cards table's load file: a keyed row per card, then deletes for the rows the plan no longer has. Every write is
// keyed, so the file is safe to run twice. Run it after the activities' load file, which creates the activities.
// plan cards need bytes (the file size).
export function cardsSql(plan) {
  const statements = [];
  let rows = 0;
  let bytes = 0;
  for (const a of plan) {
    for (const c of a.cards) {
      const facts = JSON.stringify({ hook: c.facts.hook, where: c.facts.where, when: c.facts.when, cost: c.facts.cost, time: c.facts.time });
      // An unchanged card writes nothing (updateWhenChanged): D1 counts a row, and one more for the path's unique
      // index, for every row an UPDATE touches, also when the values are the same.
      const sets = ['path', 'hash', 'bytes', 'facts'].map((col) => [col, `excluded.${col}`]);
      statements.push(
        `INSERT INTO cards (activity_id, session_key, path, hash, bytes, facts)\nVALUES (${activityRef(a.publicId)}, ${sqlString(c.sessionKey)}, ${sqlString(`/cards/a/${c.fileName}`)}, ${sqlString(c.hash)}, ${c.bytes}, ${sqlString(facts)})\nON CONFLICT (activity_id, session_key) ${updateWhenChanged('cards', sets)};`,
      );
      rows += 1;
      bytes += c.bytes;
    }
    statements.push(`DELETE FROM cards WHERE activity_id = ${activityRef(a.publicId)} AND session_key NOT IN (${a.cards.map((c) => sqlString(c.sessionKey)).join(', ')});`);
  }
  const ids = plan.map((a) => sqlString(a.publicId));
  statements.push(
    ids.length
      ? `DELETE FROM cards WHERE activity_id NOT IN (SELECT id FROM activities WHERE public_id IN (${ids.join(', ')}));`
      : 'DELETE FROM cards;',
  );
  for (const s of statements) {
    const size = Buffer.byteLength(s, 'utf8');
    if (size > MAX_STATEMENT_BYTES) throw new Error(`a statement is ${size} bytes, over D1's limit of ${MAX_STATEMENT_BYTES}: ${s.slice(0, 120)}`);
  }
  const header = [
    '-- Generated by worker/scripts/build-cards.mjs. Do not edit by hand.',
    `-- Cards: ${rows}, ${bytes} bytes. scripts/deploy.mjs checks this count against the files in .cards/cards/a/.`,
    '-- Run after .load/activities.sql. Every write is keyed and changes a row only when a value differs, so running this',
    '-- file twice changes nothing and the second run writes no rows.',
  ].join('\n');
  return { sql: `${header}\n\n${statements.join('\n\n')}\n`, rows, bytes };
}

// ---- Rendering ----

// Draws the jobs on a pool of threads. Each job is { publicId, picture, cards: [{ outPath, facts }] }.
// Calls onDone(job, out) with [{ bytes, quality }] per card, and returns the errors.
export async function renderJobs(jobs, { threads, onDone = () => {} }) {
  const errors = [];
  if (jobs.length === 0) return errors;
  const queue = [...jobs];
  const workers = [];
  await Promise.all(
    Array.from({ length: Math.min(threads, jobs.length) }, () => {
      const worker = new Worker(new URL('./cards/render-worker.mjs', import.meta.url));
      workers.push(worker);
      return new Promise((done, fail) => {
        let current = null;
        const next = () => {
          current = queue.shift() ?? null;
          if (current === null) return done();
          worker.postMessage({ publicId: current.publicId, picture: current.picture, cards: current.cards.map(({ outPath, facts }) => ({ outPath, facts })) });
        };
        worker.on('message', (msg) => {
          if (msg.ok) onDone(current, msg.out);
          else errors.push(msg.error);
          next();
        });
        worker.on('error', fail);
        next();
      });
    }),
  );
  await Promise.all(workers.map((w) => w.terminate()));
  return errors;
}

const HEADERS = `# Written by scripts/build-cards.mjs. Each card file name carries its hash, so a file never changes.
/cards/a/*
  Cache-Control: public, max-age=31536000, immutable
  X-Content-Type-Options: nosniff
/cards/s/*
  Cache-Control: public, max-age=86400
  X-Content-Type-Options: nosniff
`;

const mtime = (path) => (existsSync(path) ? statSync(path).mtimeMs : 0);

// Draws each scene card from its stock photo, or from the scene's drawing when it has none. A card is drawn again when
// it is missing, or older than the drawings, its photo, the credits or the photo folder itself (a file came or went).
// Returns the number drawn.
export async function buildSceneCards(out, stockDir = DEFAULT_STOCK_DIR) {
  const dir = join(out, SCENES_SUBDIR);
  mkdirSync(dir, { recursive: true });
  const creditsFile = join(stockDir, 'credits.json');
  const drawnAfter = Math.max(mtime(SCENES_FILE), mtime(creditsFile), mtime(stockDir));
  const credits = existsSync(creditsFile) ? JSON.parse(readFileSync(creditsFile, 'utf8')) : {};
  const { renderSceneCard } = await import('./cards/render.mjs');
  const { renderScenePhoto } = await import('./cards/scene-photo.mjs');
  let drawn = 0;
  for (const key of Object.keys(SCENE)) {
    const path = join(dir, `${key}.jpg`);
    const photo = join(stockDir, `${key}.jpg`);
    if (existsSync(path) && mtime(path) >= Math.max(drawnAfter, mtime(photo))) continue;
    writeFileSync(path, existsSync(photo) ? await renderScenePhoto(photo, credits[key] ?? 'Stock photo') : await renderSceneCard(key));
    drawn += 1;
  }
  return drawn;
}

// The whole build. Returns the counts and the errors.
export async function buildCards({
  dataDir = DEFAULT_DATA_DIR,
  photoDir = DEFAULT_PHOTO_DIR,
  out = DEFAULT_OUT,
  sqlPath = DEFAULT_SQL,
  stockDir = DEFAULT_STOCK_DIR,
  now = new Date(),
  threads = Math.max(1, availableParallelism() - 1),
  only = null,
  log = () => {},
} = {}) {
  const started = Date.now();
  const nowMs = now instanceof Date ? now.getTime() : Date.parse(now);
  if (!Number.isFinite(nowMs)) throw new Error(`--now is not a moment: ${now}`);
  const { converted } = readRecordFiles({ dataDir, nowMs });
  const manifest = readPhotoManifests(dataDir);
  const plan = await planCards({ converted, manifest, focus: readPhotoFocus(dataDir), photoDir, only });
  const count = plan.reduce((n, a) => n + a.cards.length, 0);
  if (count > MAX_FILES) throw new Error(`${count} cards is over the ${MAX_FILES} files a Worker version can hold`);

  const dir = join(out, CARDS_SUBDIR);
  mkdirSync(dir, { recursive: true });
  const present = new Set(readdirSync(dir));
  const jobs = [];
  for (const a of plan) {
    const missing = a.cards.filter((c) => !present.has(c.fileName));
    for (const c of a.cards) if (present.has(c.fileName)) c.bytes = statSync(join(dir, c.fileName)).size;
    if (missing.length) jobs.push({ publicId: a.publicId, picture: a.picture, cards: missing.map((c) => ({ ...c, outPath: join(dir, c.fileName), card: c })) });
  }
  const toDraw = jobs.reduce((n, j) => n + j.cards.length, 0);
  log(`${count} cards for ${plan.length} activities: ${count - toDraw} unchanged, ${toDraw} to draw on ${threads} threads.`);
  let drawn = 0;
  const qualities = [];
  const errors = await renderJobs(jobs, {
    threads,
    onDone: (job, results) => {
      job.cards.forEach((c, i) => {
        c.card.bytes = results[i].bytes;
        qualities.push(results[i].quality);
      });
      const before = drawn;
      drawn += results.length;
      if (Math.floor(drawn / 250) > Math.floor(before / 250)) log(`  drew ${drawn} of ${toDraw}`);
    },
  });

  // Cards that failed to draw are left out of the load file, so the files and the rows still agree.
  const done = plan.map((a) => ({ ...a, cards: a.cards.filter((c) => Number.isInteger(c.bytes)) })).filter((a) => a.cards.length > 0);
  const wanted = new Set(done.flatMap((a) => a.cards.map((c) => c.fileName)));
  let removed = 0;
  if (!only) {
    for (const name of readdirSync(dir)) {
      if (!wanted.has(name)) {
        unlinkSync(join(dir, name));
        removed += 1;
      }
    }
  }
  writeFileSync(join(out, '_headers'), HEADERS);
  const scenesDrawn = await buildSceneCards(out, stockDir);
  if (scenesDrawn) log(`Drew ${scenesDrawn} scene cards.`);
  const { sql, rows, bytes } = cardsSql(done);
  // A build of some activities only (--only) is for a look at the cards. Its load file would delete every other
  // card's row, so it writes none.
  if (!only) {
    mkdirSync(dirname(sqlPath), { recursive: true });
    writeFileSync(sqlPath, sql);
  }
  const pictures = { photo: 0, flyer: 0, scene: 0, missing: 0, unreadable: 0 };
  for (const a of plan) {
    if (a.picture.type === 'photo') pictures[a.picture.kind] += 1;
    else pictures.scene += 1;
    if (a.picture.missing) pictures.missing += 1;
    if (a.picture.unreadable) pictures.unreadable += 1;
  }
  const sizes = done.flatMap((a) => a.cards.map((c) => c.bytes)).sort((x, y) => x - y);
  return {
    activities: done.length,
    cards: rows,
    bytes,
    drawn,
    removed,
    pictures,
    largest: sizes.at(-1) ?? 0,
    median: sizes[Math.floor(sizes.length / 2)] ?? 0,
    lowestQuality: qualities.length ? Math.min(...qualities) : null,
    seconds: (Date.now() - started) / 1000,
    errors,
    plan: done,
  };
}

// ---- Command line ----

function parseArgs(argv) {
  const args = {};
  const flags = { '--now': 'now', '--data': 'dataDir', '--photo-dir': 'photoDir', '--out': 'out', '--sql': 'sqlPath', '--jobs': 'threads', '--only': 'only' };
  for (let i = 0; i < argv.length; i += 2) {
    const key = flags[argv[i]];
    const value = argv[i + 1];
    if (!key || value === undefined) {
      throw new Error('usage: node scripts/build-cards.mjs [--now <UTC moment>] [--data <folder>] [--photo-dir <folder>] [--out <folder>] [--sql <file>] [--jobs <n>] [--only <id,id>]');
    }
    if (key === 'threads') args.threads = Math.max(1, Number.parseInt(value, 10) || 1);
    else if (key === 'only') args.only = new Set(value.split(',').map((s) => s.trim()).filter(Boolean));
    else if (key === 'now') args.now = value;
    else args[key] = resolve(value);
  }
  return args;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const args = parseArgs(process.argv.slice(2));
    const r = await buildCards({ ...args, log: (line) => console.log(line) });
    const mb = (n) => `${(n / 1024 / 1024).toFixed(1)} MB`;
    console.log(`Cards: ${r.cards} for ${r.activities} activities, ${mb(r.bytes)} in all (median ${Math.round(r.median / 1024)} KB, largest ${Math.round(r.largest / 1024)} KB).`);
    console.log(`Pictures by activity: ${r.pictures.photo} photo, ${r.pictures.flyer} flyer, ${r.pictures.scene} scene (${r.pictures.missing} photo files missing, ${r.pictures.unreadable} unreadable).`);
    console.log(`Drew ${r.drawn}${r.lowestQuality === null ? '' : ` (lowest JPEG quality ${r.lowestQuality})`}, removed ${r.removed} old files, in ${r.seconds.toFixed(1)} s.`);
    console.log(args.only ? 'Wrote no load file: --only draws some activities only.' : `Wrote ${args.sqlPath ?? DEFAULT_SQL}.`);
    if (r.errors.length) {
      console.error(`${r.errors.length} activities failed to draw. They are left out of the load file:`);
      for (const e of r.errors.slice(0, 10)) console.error(`  ${e}`);
      process.exit(1);
    }
  } catch (err) {
    console.error(`Cannot build the cards. ${err.message}`);
    process.exit(1);
  }
}
