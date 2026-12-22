// Deploys the Worker with wrangler, after a check on the session cards, the scene cards and the CARDS binding.
//
// The card files in .cards/cards/a/ are the Worker's static assets, and a deploy uploads that folder as it is: a
// deploy from a folder without the cards would delete every card from the live Worker. So this script refuses to
// deploy unless the folder holds exactly the cards that .load/cards.sql names: the same number of files as rows,
// and a file for every row. It also checks the free plan's limits (20,000 files per version, 25 MiB per file).
//
// Run from the worker folder (npm run deploy passes any further arguments to wrangler deploy):
//   npm run deploy
//   node scripts/deploy.mjs --check [--assets <folder>] [--sql <file>]   checks only, deploys nothing
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
export const DEFAULT_ASSETS = resolve(HERE, '../.cards');
export const DEFAULT_SQL = resolve(HERE, '../.load/cards.sql');
const MAX_FILES = 20_000;
const MAX_FILE_BYTES = 25 * 1024 * 1024;

// The card paths the load file names, one per INSERT into cards.
export function cardPathsInSql(sql) {
  const out = [];
  for (const m of sql.matchAll(/^INSERT INTO cards \(activity_id, session_key, path, hash, bytes, facts\)\nVALUES \(\(SELECT id FROM activities WHERE public_id = '(?:[^']|'')*'\), '(?:[^']|'')*', '(\/cards\/a\/[^']+)'/gm)) out.push(m[1]);
  return out;
}

// Compares the card files with the load file. Returns { ok, files, rows, problems }.
export function checkCards({ assetsDir = DEFAULT_ASSETS, sqlPath = DEFAULT_SQL } = {}) {
  const problems = [];
  const dir = join(assetsDir, 'cards', 'a');
  const files = existsSync(dir) ? readdirSync(dir).filter((n) => n.endsWith('.jpg')) : [];
  if (!existsSync(sqlPath)) problems.push(`${sqlPath} does not exist. Run node scripts/build-cards.mjs first.`);
  const paths = existsSync(sqlPath) ? cardPathsInSql(readFileSync(sqlPath, 'utf8')) : [];
  if (paths.length === 0 && files.length === 0) problems.push('There are no cards. A deploy now would delete every card on the Worker. Run node scripts/build-cards.mjs first.');
  if (files.length !== paths.length) problems.push(`The folder has ${files.length} card files and the load file has ${paths.length} rows.`);
  const present = new Set(files);
  const missing = paths.filter((p) => !present.has(p.slice('/cards/a/'.length)));
  if (missing.length) problems.push(`${missing.length} rows name a file that is not in the folder, such as ${missing[0]}.`);
  if (files.length > MAX_FILES) problems.push(`${files.length} files is over the ${MAX_FILES} a Worker version can hold.`);
  const big = files.find((n) => statSync(join(dir, n)).size > MAX_FILE_BYTES);
  if (big) problems.push(`${big} is over 25 MiB.`);
  return { ok: problems.length === 0, files: files.length, rows: paths.length, problems };
}

// The scene cards (cards/s, drawn by build-cards.mjs) that a collected activity shows until its own card is drawn.
export const SCENE_COUNT = 30;
// The placeholder the CARDS namespace id carries until Finlay creates the namespace.
export const CARDS_PLACEHOLDER = 'REPLACE_WITH_CARDS_KV_ID';
const WRANGLER = resolve(HERE, '../wrangler.jsonc');

// Checks the scene cards and the CARDS binding. Returns a list of problems.
export function checkCollectorParts({ assetsDir = DEFAULT_ASSETS, wranglerPath = WRANGLER } = {}) {
  const problems = [];
  const dir = join(assetsDir, 'cards', 's');
  const scenes = existsSync(dir) ? readdirSync(dir).filter((n) => n.endsWith('.jpg')).length : 0;
  if (scenes < SCENE_COUNT) problems.push(`The folder has ${scenes} of the ${SCENE_COUNT} scene cards. Run node scripts/build-cards.mjs first.`);
  if (existsSync(wranglerPath) && readFileSync(wranglerPath, 'utf8').includes(CARDS_PLACEHOLDER)) {
    problems.push('wrangler.jsonc still has the placeholder id of the CARDS namespace. Create it (npx wrangler kv namespace create whim-cards) and put its id in wrangler.jsonc and collector/wrangler.jsonc.');
  }
  return problems;
}

function parseArgs(argv) {
  const args = { check: false, assetsDir: DEFAULT_ASSETS, sqlPath: DEFAULT_SQL, rest: [] };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--check') args.check = true;
    else if (argv[i] === '--assets' && argv[i + 1]) args.assetsDir = resolve(argv[++i]);
    else if (argv[i] === '--sql' && argv[i + 1]) args.sqlPath = resolve(argv[++i]);
    else args.rest.push(argv[i]);
  }
  return args;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = parseArgs(process.argv.slice(2));
  const result = checkCards(args);
  if (!result.ok) {
    console.error('Deploy refused: the card files and the cards load file disagree.');
    for (const p of result.problems) console.error(`- ${p}`);
    process.exit(1);
  }
  const parts = checkCollectorParts({ assetsDir: args.assetsDir });
  if (parts.length) {
    console.error('Deploy refused: the collector\'s cards are not ready.');
    for (const p of parts) console.error(`- ${p}`);
    process.exit(1);
  }
  console.log(`Cards checked: ${result.files} files, ${result.rows} rows.`);
  if (args.check) process.exit(0);
  const run = spawnSync('npx', ['wrangler', 'deploy', ...args.rest], { stdio: 'inherit', cwd: resolve(HERE, '..') });
  process.exit(run.status ?? 1);
}
