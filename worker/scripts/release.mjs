// The release routine, run by hand: npm run release (from the worker folder).
//
// In order:
//   1. Refuse when the git tree has uncommitted changes under worker/ or collector/ or in collecting/state/blocked.json, or when a test fails.
//   2. When migrations are pending, export the live database to a dated file in worker/.releases/exports/ (gitignored),
//      then apply the migrations.
//   3. Deploy the connector through scripts/deploy.mjs (it checks the card files first). Deploy the collector only
//      when --collector is given or when its files changed since the last release tag, and only after step 4 passes.
//   4. Make one test call to the live connector that needs no sign-in: the home page returns 200, the OAuth server
//      metadata is valid JSON, and an unsigned POST to /mcp returns 401 with a WWW-Authenticate header.
//   5. When the test call fails, roll the connector back to the version it had before, and say that migrations stay
//      applied and where the export file is.
//   6. Print a short result, record the version ids in worker/.releases/releases.jsonl and tag the commit.
//
// Options:
//   --dry-run     Print every command. Run only the commands that change nothing (git reads, the tests, the card
//                 checks, the pending migrations and the current version from wrangler). Export, migrate, deploy, test call, rollback and tag are
//                 printed and not run.
//   --collector   Deploy the collector too, whether or not its files changed.
//
// Exit code: 0 done, 1 refused (nothing changed), 2 failed after something changed (the message says what).
//
// The routine never prints wrangler's own output, only the lines it needs, so no token or account detail reaches the
// screen. A failure prints the last few lines of the output with anything that looks like a secret removed.
import { spawnSync } from 'node:child_process';
import { appendFileSync, chmodSync, existsSync, mkdirSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
export const WORKER_DIR = resolve(HERE, '..');
export const REPO_ROOT = resolve(HERE, '../..');
export const RELEASES_DIR = join(WORKER_DIR, '.releases');
export const BASE_URL = 'https://whim.finlaycrasnier.com';
export const DATABASE = 'whim';
export const TAG_PREFIX = 'release-';

// The paths whose change means the collector needs a new deploy: its own folder, and the connector files it imports.
export const COLLECTOR_PATHS = Object.freeze(['collector', 'worker/src/cities.js', 'worker/src/geo.js', 'worker/src/d1-limits.js', 'worker/scripts/cards', 'collecting/state/blocked.json']);
// The paths that must have no uncommitted change.
export const CLEAN_PATHS = Object.freeze(['worker', 'collector', 'collecting/state/blocked.json']);

const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const stripAnsi = (text) => String(text ?? '').replace(/\u001b\[[0-9;?]*[A-Za-z]/g, '');

// The last lines of some output, with anything that looks like a secret left out. Used when a command fails.
const SENSITIVE = /token|secret|api[_ -]?key|authorization|bearer|password|cookie|credential|[\w.+-]+@[\w-]+\.[\w.]+/i;
export function scrub(text, max = 8) {
  return stripAnsi(text)
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l !== '' && !SENSITIVE.test(l))
    .map((l) => l.replace(/\b[A-Za-z0-9_-]{40,}\b/g, '[hidden]'))
    .slice(-max);
}

// The names of the migrations that "wrangler d1 migrations list" says are pending, or null when it gives no clear
// answer. "No migrations to apply!" means none.
export function parsePendingMigrations(output) {
  const text = stripAnsi(output);
  if (/No migrations to apply/i.test(text)) return [];
  if (!/Migrations to be applied/i.test(text)) return null;
  return [...new Set([...text.matchAll(/\b(\d{4}_[A-Za-z0-9_-]+\.sql)\b/g)].map((m) => m[1]))];
}

// The version id that "wrangler deploy" or "wrangler rollback" prints, or null.
export function parseVersionId(output) {
  const m = new RegExp(`Current Version ID:\\s*(${UUID})`, 'i').exec(stripAnsi(output));
  return m ? m[1].toLowerCase() : null;
}

// The version that serves all traffic now, from "wrangler deployments list --json" (deployments in time order), or null.
export function parseCurrentVersion(output) {
  let list;
  try {
    const text = stripAnsi(output);
    list = JSON.parse(text.slice(text.indexOf('['), text.lastIndexOf(']') + 1));
  } catch {
    return null;
  }
  if (!Array.isArray(list)) return null;
  const ordered = [...list].sort((a, b) => String(a.created_on).localeCompare(String(b.created_on)));
  const latest = ordered.at(-1);
  const full = latest && Array.isArray(latest.versions) ? latest.versions.find((v) => v.percentage === 100) : null;
  return full && typeof full.version_id === 'string' ? full.version_id : null;
}

// 20261218T143005Z, for file and tag names. No colons, so the name is valid everywhere.
export const compactStamp = (date) => date.toISOString().replace(/\.\d{3}Z$/, 'Z').replace(/[-:]/g, '');

// The test call to the live connector (step 4). Needs no sign-in. Returns { ok, checks: [{ name, ok, detail }] }.
// Each round makes all three requests. A failed round is tried again after a pause, up to `attempts` rounds, so a
// dropped connection does not cause a rollback.
export async function testCall({ baseUrl = BASE_URL, fetchFn = fetch, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), attempts = 3, delayMs = 3000 } = {}) {
  const once = async (name, fn) => {
    try {
      return { name, ...(await fn()) };
    } catch (err) {
      return { name, ok: false, detail: `no answer (${err && err.name ? err.name : 'error'})` };
    }
  };
  const get = (path) => fetchFn(`${baseUrl}${path}`, { redirect: 'manual', signal: AbortSignal.timeout(15000) });
  let checks = [];
  for (let round = 1; round <= attempts; round++) {
    checks = [
      await once('home page returns 200', async () => {
        const res = await get('/');
        return { ok: res.status === 200, detail: `status ${res.status}` };
      }),
      await once('OAuth server metadata is valid JSON', async () => {
        const res = await get('/.well-known/oauth-authorization-server');
        if (res.status !== 200) return { ok: false, detail: `status ${res.status}` };
        let meta;
        try {
          meta = await res.json();
        } catch {
          return { ok: false, detail: 'the body is not JSON' };
        }
        const ok = meta !== null && typeof meta === 'object' && typeof meta.issuer === 'string';
        return { ok, detail: ok ? 'status 200' : 'the JSON has no issuer' };
      }),
      await once('unsigned POST to /mcp returns 401 with WWW-Authenticate', async () => {
        const res = await fetchFn(`${baseUrl}/mcp`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
          redirect: 'manual',
          signal: AbortSignal.timeout(15000),
        });
        const header = res.headers.get('www-authenticate');
        return { ok: res.status === 401 && Boolean(header), detail: `status ${res.status}, ${header ? 'WWW-Authenticate set' : 'no WWW-Authenticate'}` };
      }),
    ];
    if (checks.every((c) => c.ok)) return { ok: true, checks };
    if (round < attempts) await sleep(delayMs);
  }
  return { ok: false, checks };
}

// The real command runner. Returns { status, stdout, stderr }. Output is captured, never shown.
export function realRun({ cmd, args, cwd }) {
  const r = spawnSync(cmd, args, {
    cwd,
    encoding: 'utf8',
    maxBuffer: 256 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, NO_COLOR: '1', FORCE_COLOR: '0', CI: '1' },
  });
  return { status: r.status ?? 1, stdout: r.stdout ?? '', stderr: r.stderr ?? (r.error ? String(r.error.message) : '') };
}

export function parseArgs(argv) {
  const opts = { dryRun: false, collector: false, help: false, unknown: [] };
  for (const a of argv) {
    if (a === '--dry-run') opts.dryRun = true;
    else if (a === '--collector') opts.collector = true;
    else if (a === '--help' || a === '-h') opts.help = true;
    else opts.unknown.push(a);
  }
  return opts;
}

const USAGE = 'Usage: npm run release -- [--dry-run] [--collector]';

// Runs the routine. Every outside effect goes through an argument, so the tests can replace it:
//   run({ cmd, args, cwd }) runs a command, fetchFn makes the test call, sleep pauses, now gives the time, out prints.
// Returns { code, record } where code is the exit code (see the top of the file).
export async function release({
  dryRun = false,
  collector = false,
  run = realRun,
  fetchFn = fetch,
  sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
  now = () => new Date(),
  out = (line) => console.log(line),
  repoRoot = REPO_ROOT,
  workerDir = WORKER_DIR,
  releasesDir = RELEASES_DIR,
  baseUrl = BASE_URL,
  retryDelayMs = 3000,
} = {}) {
  const collectorDir = join(repoRoot, 'collector');
  const display = (cwd) => relative(repoRoot, cwd) || '.';
  const record = { at: now().toISOString(), dry_run: dryRun, result: 'started' };

  // Runs a command that changes nothing. In a dry run it still runs.
  // A command as printed: paths inside the repo shown relative to the folder it runs in, and an argument with a space in quotes.
  const show = (cwd, cmd, args) =>
    [cmd, ...args].map((a) => (a.startsWith(repoRoot) ? relative(cwd, a) : /[\s<>]/.test(a) ? `"${a}"` : a)).join(' ');
  const read = (cwd, cmd, args) => {
    out(`> ${show(cwd, cmd, args)}   (in ${display(cwd)})`);
    return run({ cmd, args, cwd });
  };
  // Runs a command that changes something. In a dry run it is printed and not run: the result is null.
  const change = (cwd, cmd, args) => {
    out(`> ${show(cwd, cmd, args)}   (in ${display(cwd)})${dryRun ? '   [dry run: not run]' : ''}`);
    return dryRun ? null : run({ cmd, args, cwd });
  };
  const wrangler = (...args) => ['wrangler', ...args];
  const fail = (code, result, lines) => {
    record.result = result;
    for (const line of lines) out(line);
    if (!dryRun) writeRecord();
    return { code, record };
  };
  const writeRecord = () => {
    try {
      mkdirSync(releasesDir, { recursive: true });
      appendFileSync(join(releasesDir, 'releases.jsonl'), `${JSON.stringify(record)}\n`);
    } catch {
      out(`Could not write the release record in ${display(releasesDir)}. The version ids are in the lines above.`);
    }
  };
  const failureTail = (res) => scrub(`${res.stdout}\n${res.stderr}`).map((l) => `  ${l}`);

  out(dryRun ? 'Release routine, dry run. Commands that change something are printed and not run.' : 'Release routine.');

  // 1a. A clean tree.
  const status = read(repoRoot, 'git', ['status', '--porcelain', '--', ...CLEAN_PATHS]);
  if (status.status !== 0) return fail(1, 'refused: git status failed', ['Refused: git status failed, so Whim cannot tell whether the tree is clean.', ...failureTail(status)]);
  const dirty = status.stdout.split('\n').map((l) => l.trimEnd()).filter(Boolean);
  if (dirty.length > 0) {
    return fail(1, 'refused: uncommitted changes', [
      `Refused: ${dirty.length} uncommitted change${dirty.length === 1 ? '' : 's'} under worker/ or collector/ or in collecting/state/blocked.json. Commit or discard them first, so the release matches a commit.`,
      ...dirty.slice(0, 10).map((l) => `  ${l}`),
      ...(dirty.length > 10 ? [`  and ${dirty.length - 10} more`] : []),
    ]);
  }
  const head = read(repoRoot, 'git', ['rev-parse', '--short', 'HEAD']);
  record.commit = head.status === 0 ? head.stdout.trim() : null;

  // 1b. The tests.
  const suites = [
    ['connector tests', workerDir, ['npm', ['test']]],
    ['connector tests in the Workers runtime', workerDir, ['npm', ['run', 'test:runtime']]],
    ['collector tests', collectorDir, ['npm', ['test']]],
  ];
  for (const [label, cwd, [cmd, args]] of suites) {
    const res = read(cwd, cmd, args);
    if (res.status !== 0) return fail(1, `refused: ${label} failed`, [`Refused: the ${label} fail. Nothing was changed.`, ...failureTail(res)]);
    out(`  ${label} pass.`);
  }

  // 1c. The card files, checked before anything changes, so a refusal here cannot leave a migration half done.
  const cards = read(workerDir, 'node', ['scripts/deploy.mjs', '--check']);
  if (cards.status !== 0) return fail(1, 'refused: deploy checks failed', ['Refused: the deploy checks fail. Nothing was changed.', ...failureTail(cards)]);

  // What the release will do.
  const pending = read(workerDir, 'npx', wrangler('d1', 'migrations', 'list', DATABASE, '--remote'));
  let migrations = pending.status === 0 ? parsePendingMigrations(pending.stdout) : null;
  if (migrations === null) {
    if (!dryRun) return fail(1, 'refused: pending migrations unknown', ['Refused: Whim could not read the list of pending migrations, so it cannot tell whether to export first. Nothing was changed.', ...failureTail(pending)]);
    out('  Could not read the pending migrations (not logged in to wrangler?). A real run would refuse here. Shown as none.');
    migrations = [];
  }
  out(migrations.length ? `  Pending migrations: ${migrations.join(', ')}.` : '  No pending migrations.');

  const before = read(workerDir, 'npx', wrangler('deployments', 'list', '--json'));
  const previousVersion = before.status === 0 ? parseCurrentVersion(before.stdout) : null;
  if (previousVersion === null) {
    if (!dryRun) return fail(1, 'refused: current version unknown', ['Refused: Whim could not read which version the connector serves now, so a failed test call would have no version to roll back to. Nothing was changed.', ...failureTail(before)]);
    out('  Could not read which version the connector serves now (not logged in to wrangler?). A real run would refuse here.');
  } else out(`  The connector serves version ${previousVersion} now.`);
  record.previous_connector_version = previousVersion;

  const tagList = read(repoRoot, 'git', ['tag', '--list', `${TAG_PREFIX}*`, '--sort=-creatordate']);
  const lastTag = tagList.status === 0 ? tagList.stdout.split('\n').map((l) => l.trim()).find(Boolean) ?? null : null;
  let deployCollector = collector;
  let collectorWhy = collector ? 'because --collector was given' : '';
  if (!collector) {
    if (lastTag === null) {
      out('  No release tag yet, so Whim cannot tell whether the collector changed. It will not deploy the collector. Pass --collector to deploy it.');
    } else {
      const diff = read(repoRoot, 'git', ['diff', '--name-only', `${lastTag}..HEAD`, '--', ...COLLECTOR_PATHS]);
      const changed = diff.status === 0 ? diff.stdout.split('\n').filter(Boolean) : [];
      if (diff.status !== 0) out('  Could not compare with the last release tag. The collector will not be deployed. Pass --collector to deploy it.');
      else if (changed.length > 0) {
        deployCollector = true;
        collectorWhy = `because ${changed.length} collector file${changed.length === 1 ? '' : 's'} changed since ${lastTag}`;
      } else out(`  No collector file changed since ${lastTag}.`);
    }
  }
  if (deployCollector) out(`  The collector will be deployed ${collectorWhy}.`);

  const stamp = compactStamp(now());
  const message = `release ${stamp}${record.commit ? ` ${record.commit}` : ''}`;
  let exportFile = null;

  // 2. Export, then migrate.
  if (migrations.length > 0) {
    const exportsDir = join(releasesDir, 'exports');
    exportFile = join(exportsDir, `whim-${stamp}.sql`);
    record.export_file = relative(repoRoot, exportFile);
    record.migrations = migrations;
    if (!dryRun) mkdirSync(exportsDir, { recursive: true, mode: 0o700 });
    out('  The export reads the whole database. Do not run it more than once a day (free plan).');
    const exp = change(workerDir, 'npx', wrangler('d1', 'export', DATABASE, '--remote', '--skip-confirmation', '--output', exportFile));
    if (exp !== null) {
      const size = existsSync(exportFile) ? statSync(exportFile).size : 0;
      if (exp.status !== 0 || size === 0) {
        return fail(1, 'refused: export failed', ['Refused: the export of the live database failed, so no migration ran. Nothing was changed.', ...failureTail(exp)]);
      }
      try {
        chmodSync(exportFile, 0o600);
      } catch {
        // The file stays readable by its owner in any case. Not a reason to stop.
      }
      out(`  Exported the database to ${relative(repoRoot, exportFile)} (${size} bytes).`);
    }
    const apply = change(workerDir, 'npx', wrangler('d1', 'migrations', 'apply', DATABASE, '--remote', '--force'));
    if (apply !== null) {
      if (apply.status !== 0) {
        return fail(2, 'failed: migrations', [
          'Failed: applying the migrations stopped with an error. Wrangler undoes the migration that failed, and the earlier ones stay applied. The connector was not deployed.',
          `The export from before the change is ${relative(repoRoot, exportFile)}.`,
          ...failureTail(apply),
        ]);
      }
      out(`  Applied ${migrations.length} migration${migrations.length === 1 ? '' : 's'}.`);
    }
  }

  // 3. Deploy the connector.
  const dep = change(workerDir, 'node', ['scripts/deploy.mjs', '--message', message]);
  if (dep !== null) {
    if (dep.status !== 0) {
      return fail(migrations.length ? 2 : 1, 'failed: connector deploy', [
        migrations.length
          ? `Failed: the connector deploy stopped with an error, so the old version still serves. The migrations stay applied. The export from before them is ${relative(repoRoot, exportFile)}.`
          : 'Failed: the connector deploy stopped with an error, so the old version still serves. Nothing was changed.',
        ...failureTail(dep),
      ]);
    }
    record.connector_version = parseVersionId(dep.stdout);
    out(`  Deployed the connector${record.connector_version ? `, version ${record.connector_version}` : ' (the version id was not in the output)'}.`);
  }

  // 4. The test call.
  if (dryRun) {
    out('> test call, three requests (not made in a dry run):');
    out(`    GET  ${baseUrl}/                                      expects 200`);
    out(`    GET  ${baseUrl}/.well-known/oauth-authorization-server   expects valid JSON`);
    out(`    POST ${baseUrl}/mcp                                   expects 401 with WWW-Authenticate`);
    if (previousVersion) out(`> if the test call failed: ${show(workerDir, 'npx', wrangler('rollback', previousVersion, '--message', `rollback after failed test call, ${message}`, '--yes'))}   (in worker)   [dry run: not run]`);
  } else {
    out(`> test call to ${baseUrl}`);
    const test = await testCall({ baseUrl, fetchFn, sleep, delayMs: retryDelayMs });
    for (const c of test.checks) out(`  ${c.ok ? 'ok  ' : 'FAIL'} ${c.name} (${c.detail})`);
    if (!test.ok) {
      // 5. Roll back.
      out('The test call failed, so Whim rolls the connector back.');
      const lines = [];
      const rb = change(workerDir, 'npx', wrangler('rollback', previousVersion, '--message', `rollback after failed test call, ${message}`, '--yes'));
      if (rb.status !== 0) {
        lines.push(`The rollback failed. The connector may still run the new version ${record.connector_version ?? ''}. Roll back by hand: npx wrangler rollback ${previousVersion}`, ...failureTail(rb));
        record.rolled_back = false;
      } else {
        record.rolled_back = true;
        lines.push(`Rolled the connector back to version ${previousVersion}.`);
      }
      if (migrations.length) lines.push(`The migrations (${migrations.join(', ')}) are NOT undone. They stay applied. The export from before them is ${relative(repoRoot, exportFile)}.`);
      else lines.push('No migration ran in this release.');
      if (deployCollector) lines.push('The collector was not deployed.');
      return fail(2, 'rolled back: test call failed', lines);
    }
  }

  // The collector goes out after the connector's test call passes, so a failed call leaves the collector alone.
  if (deployCollector) {
    const col = change(collectorDir, 'npx', wrangler('deploy', '--message', message));
    if (col !== null) {
      if (col.status !== 0) {
        return fail(2, 'failed: collector deploy', [
          'Failed: the collector deploy stopped with an error, so the old collector still runs. The connector is deployed and passed its test call. Run again with --collector once the cause is fixed.',
          ...failureTail(col),
        ]);
      }
      record.collector_version = parseVersionId(col.stdout);
      out(`  Deployed the collector${record.collector_version ? `, version ${record.collector_version}` : ' (the version id was not in the output)'}.`);
    }
  }

  // 6. Record, tag, print.
  if (dryRun) out(`> git tag -a ${TAG_PREFIX}${stamp} -m <the version ids>   (in .)   [dry run: not run]`);
  else {
    const tag = `${TAG_PREFIX}${stamp}`;
    const tagMessage = [`Release ${stamp}`, `connector ${record.connector_version ?? 'unknown'}`, `collector ${record.collector_version ?? 'not deployed'}`, `export ${exportFile ? relative(repoRoot, exportFile) : 'none'}`].join('\n');
    const tagged = change(repoRoot, 'git', ['tag', '-a', tag, '-m', tagMessage]);
    record.tag = tagged && tagged.status === 0 ? tag : null;
    record.result = 'ok';
    writeRecord();
  }
  out('');
  out(dryRun ? 'Dry run done. Nothing changed.' : 'Release done.');
  out(`  connector:  ${record.connector_version ?? (dryRun ? 'would deploy' : 'deployed')}${record.previous_connector_version ? ` (was ${record.previous_connector_version})` : ''}`);
  out(`  collector:  ${deployCollector ? record.collector_version ?? (dryRun ? 'would deploy' : 'deployed') : 'not deployed'}`);
  out(`  migrations: ${migrations.length ? `${migrations.join(', ')}${dryRun ? ' (would apply)' : ' applied'}` : 'none'}`);
  if (exportFile) out(`  export:     ${relative(repoRoot, exportFile)}${dryRun ? ' (would write)' : ''}`);
  if (!dryRun) out(record.tag ? `  tag:        ${record.tag} (local, not pushed)` : '  tag:        not created');
  return { code: 0, record };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help || opts.unknown.length) {
    if (opts.unknown.length) console.error(`Unknown option: ${opts.unknown.join(' ')}`);
    console.log(USAGE);
    process.exit(opts.help ? 0 : 1);
  }
  const { code } = await release({ dryRun: opts.dryRun, collector: opts.collector });
  process.exit(code);
}
