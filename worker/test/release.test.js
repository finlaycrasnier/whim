// The release routine's decisions (scripts/release.mjs), with every command and the live test call replaced by a stub.
// Nothing here touches git, wrangler, Cloudflare or the network.
import { test, describe, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { release, parsePendingMigrations, parseVersionId, parseCurrentVersion, scrub, testCall, parseArgs, compactStamp } from '../scripts/release.mjs';

const OLD = '11111111-1111-4111-8111-111111111111';
const NEW = '22222222-2222-4222-8222-222222222222';
const COLLECTOR = '33333333-3333-4333-8333-333333333333';
const NOW = new Date('2026-12-18T14:30:05.123Z');
const BASE = 'https://whim.test';

const PENDING_OUTPUT = 'Migrations to be applied:\n┌─────────────────────┐\n│ name                │\n├─────────────────────┤\n│ 0013_new_table.sql  │\n└─────────────────────┘\n';
const DEPLOYMENTS = JSON.stringify([
  { id: 'a', created_on: '2026-12-10T10:00:00Z', author_email: 'someone@example.com', versions: [{ version_id: '00000000-0000-4000-8000-000000000000', percentage: 100 }] },
  { id: 'b', created_on: '2026-12-15T10:00:00Z', author_email: 'someone@example.com', versions: [{ version_id: OLD, percentage: 100 }] },
]);

// A command stub. `answers` maps a text that the command line contains to a result or a function. The first match wins.
// A command with no answer succeeds with no output. Every command is recorded in `calls`.
function stubRunner(answers = {}, onRun = () => {}) {
  const calls = [];
  const run = ({ cmd, args, cwd }) => {
    const line = `${cmd} ${args.join(' ')}`;
    calls.push({ line, cwd });
    onRun(line, args);
    for (const [needle, answer] of Object.entries(answers)) {
      if (line.includes(needle)) return typeof answer === 'function' ? answer(line, args) : answer;
    }
    return { status: 0, stdout: '', stderr: '' };
  };
  return { run, calls, ran: (needle) => calls.some((c) => c.line.includes(needle)) };
}

const ok = (stdout = '') => ({ status: 0, stdout, stderr: '' });
const bad = (stderr = 'boom') => ({ status: 1, stdout: '', stderr });

// The answers of a healthy repo: a clean tree, a tag, nothing changed in the collector, the old version live.
const healthy = (extra = {}) => ({
  'git status': ok(''),
  'git rev-parse': ok('abc1234\n'),
  'migrations list': ok('No migrations to apply!\n'),
  'deployments list': ok(DEPLOYMENTS),
  'git tag --list': ok('release-20261201T100000Z\n'),
  'git diff --name-only': ok(''),
  'scripts/deploy.mjs --check': ok('Cards checked: 10 files, 10 rows.\n'),
  'scripts/deploy.mjs --message': ok(`Uploaded\nCurrent Version ID: ${NEW}\n`),
  'wrangler deploy --message': ok(`Current Version ID: ${COLLECTOR}\n`),
  ...extra,
});

// A fetch stub for the live connector. Each part can be changed to make the test call fail.
function liveFetch({ home = 200, metadata = { issuer: BASE }, metadataStatus = 200, mcp = 401, authenticate = 'Bearer resource_metadata="x"' } = {}) {
  const seen = [];
  const fetchFn = async (url, init = {}) => {
    seen.push(`${init.method ?? 'GET'} ${url}`);
    const path = new URL(url).pathname;
    if (path === '/') return new Response('home', { status: home });
    if (path === '/.well-known/oauth-authorization-server') return new Response(typeof metadata === 'string' ? metadata : JSON.stringify(metadata), { status: metadataStatus });
    if (path === '/mcp') return new Response('no', { status: mcp, headers: authenticate ? { 'www-authenticate': authenticate } : {} });
    return new Response('?', { status: 404 });
  };
  return { fetchFn, seen };
}

let dir;
let lines;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'whim-release-'));
  lines = [];
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const go = (runner, fetcher = liveFetch(), opts = {}) =>
  release({ run: runner.run, fetchFn: fetcher.fetchFn, sleep: async () => {}, now: () => NOW, out: (l) => lines.push(l), releasesDir: join(dir, '.releases'), baseUrl: BASE, retryDelayMs: 0, ...opts });
const text = () => lines.join('\n');
const logged = () => readFileSync(join(dir, '.releases', 'releases.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));

describe('the parsers', () => {
  test('pending migrations: none, a list, and no clear answer', () => {
    assert.deepEqual(parsePendingMigrations('✅ No migrations to apply!'), []);
    assert.deepEqual(parsePendingMigrations(PENDING_OUTPUT), ['0013_new_table.sql']);
    assert.equal(parsePendingMigrations('Error: something else'), null);
  });

  test('the version id comes from the "Current Version ID" line', () => {
    assert.equal(parseVersionId(`Deployed whim-test\nCurrent Version ID: ${NEW}\n`), NEW);
    assert.equal(parseVersionId('no id here'), null);
  });

  test('the current version is the 100 percent version of the newest deployment', () => {
    assert.equal(parseCurrentVersion(DEPLOYMENTS), OLD);
    assert.equal(parseCurrentVersion(`a banner line\n${DEPLOYMENTS}\n`), OLD, 'text before the JSON does no harm');
    assert.equal(parseCurrentVersion('[]'), null);
    assert.equal(parseCurrentVersion('not json'), null);
  });

  test('scrub drops lines that look like secrets and hides long opaque strings', () => {
    const out = scrub(`ok line\nAPI token: abc\nuser@example.com logged in\nid ${'x'.repeat(50)}\nCookie: z\n`);
    assert.deepEqual(out, ['ok line', 'id [hidden]']);
  });

  test('arguments and the stamp', () => {
    assert.deepEqual(parseArgs(['--dry-run', '--collector']), { dryRun: true, collector: true, help: false, unknown: [] });
    assert.deepEqual(parseArgs(['--nope']).unknown, ['--nope']);
    assert.equal(compactStamp(NOW), '20261218T143005Z');
  });
});

describe('the test call', () => {
  test('passes when all three checks pass, and makes no request that needs sign-in', async () => {
    const live = liveFetch();
    const result = await testCall({ baseUrl: BASE, fetchFn: live.fetchFn, sleep: async () => {} });
    assert.equal(result.ok, true);
    assert.deepEqual(live.seen, [`GET ${BASE}/`, `GET ${BASE}/.well-known/oauth-authorization-server`, `POST ${BASE}/mcp`]);
  });

  test('fails on each wrong answer', async () => {
    for (const bad of [{ home: 500 }, { metadata: 'not json' }, { metadata: {} }, { metadataStatus: 404 }, { mcp: 200 }, { authenticate: '' }]) {
      const result = await testCall({ baseUrl: BASE, fetchFn: liveFetch(bad).fetchFn, sleep: async () => {}, attempts: 1 });
      assert.equal(result.ok, false, JSON.stringify(bad));
    }
  });

  test('tries again after a failed round and passes when a later round passes', async () => {
    let round = 0;
    const live = liveFetch();
    const fetchFn = async (url, init) => (new URL(url).pathname === '/' && ++round === 1 ? new Response('x', { status: 503 }) : live.fetchFn(url, init));
    const result = await testCall({ baseUrl: BASE, fetchFn, sleep: async () => {}, attempts: 3 });
    assert.equal(result.ok, true);
  });

  test('a network error counts as a failed check, not a crash', async () => {
    const result = await testCall({ baseUrl: BASE, fetchFn: async () => { throw new TypeError('fetch failed'); }, sleep: async () => {}, attempts: 1 });
    assert.equal(result.ok, false);
    assert.match(result.checks[0].detail, /no answer/);
  });
});

describe('a refusal changes nothing', () => {
  test('a dirty tree: no test, no export, no deploy', async () => {
    const runner = stubRunner(healthy({ 'git status': ok(' M worker/src/mcp.js\n?? worker/scripts/new.mjs\n') }));
    const { code } = await go(runner);
    assert.equal(code, 1);
    assert.match(text(), /Refused: 2 uncommitted changes/);
    assert.match(text(), /worker\/src\/mcp\.js/);
    for (const needle of ['npm', 'export', 'apply', 'deploy', 'rollback', 'git tag -a']) assert.equal(runner.ran(needle), false, needle);
  });

  test('an uncommitted block list the collector bundles also refuses', async () => {
    const runner = stubRunner(healthy({ 'git status': ok(' M collecting/state/blocked.json\n') }));
    const { code } = await go(runner);
    assert.equal(code, 1);
    assert.match(text(), /Refused: 1 uncommitted change /);
    assert.ok(runner.calls.find((c) => c.line.includes('git status')).line.includes('collecting/state/blocked.json'));
    for (const needle of ['npm', 'export', 'apply', 'deploy', 'rollback', 'git tag -a']) assert.equal(runner.ran(needle), false, needle);
  });

  test('a failing test stops the routine before anything changes', async () => {
    const runner = stubRunner(healthy({ 'npm test': bad('not ok 12 - the thing\nsecret token line') }));
    const { code } = await go(runner);
    assert.equal(code, 1);
    assert.match(text(), /Refused: the connector tests fail/);
    assert.match(text(), /not ok 12/);
    assert.doesNotMatch(text(), /secret token/);
    for (const needle of ['migrations list', 'export', 'apply', 'deploy.mjs --message', 'rollback']) assert.equal(runner.ran(needle), false, needle);
  });

  test('a failing runtime test or collector test refuses too', async () => {
    for (const needle of ['test:runtime', 'collector']) {
      const runner = stubRunner(healthy({ [needle]: bad('failed') }));
      // The collector suite runs in the collector folder, so tell it apart by its folder.
      const wrapped = { ...runner, run: (c) => (needle === 'collector' && c.cwd.endsWith('collector') && c.cmd === 'npm' ? bad('failed') : runner.run(c)) };
      const { code } = await go(wrapped);
      assert.equal(code, 1, needle);
      assert.equal(runner.ran('deploy.mjs --message'), false, needle);
    }
  });

  test('the card checks run before the export, so a refusal there leaves no half done migration', async () => {
    const runner = stubRunner(healthy({ 'migrations list': ok(PENDING_OUTPUT), 'scripts/deploy.mjs --check': bad('The folder has 0 card files') }));
    const { code } = await go(runner);
    assert.equal(code, 1);
    assert.equal(runner.ran('export'), false);
    assert.equal(runner.ran('apply'), false);
  });

  test('when the pending migrations cannot be read, a real run refuses', async () => {
    const runner = stubRunner(healthy({ 'migrations list': bad('not logged in') }));
    const { code } = await go(runner);
    assert.equal(code, 1);
    assert.match(text(), /cannot tell whether to export first/);
    assert.equal(runner.ran('deploy.mjs --message'), false);
  });

  for (const [why, answer] of [['fails', bad('not logged in')], ['lists no version', ok('[]')]]) {
    test(`when the current version list ${why}, a real run refuses before anything changes`, async () => {
      const runner = stubRunner(healthy({ 'migrations list': ok(PENDING_OUTPUT), 'deployments list': answer }));
      const { code } = await go(runner);
      assert.equal(code, 1);
      assert.match(text(), /no version to roll back to/);
      for (const needle of ['d1 export', 'migrations apply', 'deploy.mjs --message', 'wrangler deploy --message', 'git tag -a']) assert.equal(runner.ran(needle), false, needle);
    });
  }

  test('a failed export stops before the migration', async () => {
    const runner = stubRunner(healthy({ 'migrations list': ok(PENDING_OUTPUT), 'd1 export': bad('export failed') }));
    const { code } = await go(runner);
    assert.equal(code, 1);
    assert.match(text(), /export of the live database failed, so no migration ran/);
    assert.equal(runner.ran('migrations apply'), false);
    assert.equal(runner.ran('deploy.mjs --message'), false);
  });

  test('an export that leaves an empty file counts as failed', async () => {
    const runner = stubRunner(healthy({ 'migrations list': ok(PENDING_OUTPUT) }), (line, args) => {
      if (line.includes('d1 export')) writeFileSync(args[args.indexOf('--output') + 1], '');
    });
    const { code } = await go(runner);
    assert.equal(code, 1);
    assert.equal(runner.ran('migrations apply'), false);
  });
});

describe('a release with nothing pending', () => {
  test('deploys the connector, passes the test call, tags and records, and makes no export', async () => {
    const runner = stubRunner(healthy());
    const live = liveFetch();
    const { code, record } = await go(runner, live);
    assert.equal(code, 0);
    assert.equal(runner.ran('d1 export'), false);
    assert.equal(runner.ran('migrations apply'), false);
    assert.equal(runner.ran('wrangler deploy --message'), false, 'no collector deploy: nothing changed there');
    assert.equal(record.connector_version, NEW);
    assert.equal(record.previous_connector_version, OLD);
    assert.equal(record.result, 'ok');
    assert.equal(live.seen.length, 3);
    assert.ok(runner.calls.some((c) => c.line.startsWith('git tag -a release-20261218T143005Z')));
    assert.deepEqual(logged().map((r) => [r.result, r.connector_version]), [['ok', NEW]]);
    assert.match(text(), /Release done\./);
    assert.match(text(), new RegExp(`connector:  ${NEW} \\(was ${OLD}\\)`));
    assert.match(text(), /collector:  not deployed/);
  });

  test('the order is: checks, deploy, then the tag', async () => {
    const runner = stubRunner(healthy());
    await go(runner);
    const order = ['git status', 'npm test', 'test:runtime', 'deploy.mjs --check', 'migrations list', 'deploy.mjs --message', 'git tag -a'].map((n) => runner.calls.findIndex((c) => c.line.includes(n)));
    assert.deepEqual([...order].sort((a, b) => a - b), order);
    assert.ok(order.every((i) => i >= 0));
  });

  test('prints no output of wrangler that it did not pick out', async () => {
    const runner = stubRunner(healthy({ 'deploy.mjs --message': ok(`Account: someone@example.com\nAPI token ending abc\nCurrent Version ID: ${NEW}\n`) }));
    await go(runner);
    assert.doesNotMatch(text(), /someone@example\.com|API token/);
  });
});

describe('migrations', () => {
  test('pending migrations are exported first, then applied, then the connector deploys', async () => {
    const runner = stubRunner(healthy({ 'migrations list': ok(PENDING_OUTPUT) }), (line, args) => {
      if (line.includes('d1 export')) writeFileSync(args[args.indexOf('--output') + 1], '-- dump\n');
    });
    const { code, record } = await go(runner);
    assert.equal(code, 0);
    const at = (n) => runner.calls.findIndex((c) => c.line.includes(n));
    assert.ok(at('d1 export') > at('migrations list'));
    assert.ok(at('migrations apply') > at('d1 export'));
    assert.ok(at('deploy.mjs --message') > at('migrations apply'));
    const exportLine = runner.calls[at('d1 export')].line;
    assert.match(exportLine, /d1 export whim --remote .*--output .*\.releases\/exports\/whim-20261218T143005Z\.sql/);
    assert.deepEqual(record.migrations, ['0013_new_table.sql']);
    assert.equal(existsSync(join(dir, '.releases', 'exports', 'whim-20261218T143005Z.sql')), true);
    assert.match(record.export_file, /whim-20261218T143005Z\.sql$/);
    assert.match(text(), /Do not run it more than once a day/);
  });

  test('a migration that fails stops the release and names the export file', async () => {
    const runner = stubRunner(healthy({ 'migrations list': ok(PENDING_OUTPUT), 'migrations apply': bad('SQLITE_ERROR near "x"') }), (line, args) => {
      if (line.includes('d1 export')) writeFileSync(args[args.indexOf('--output') + 1], '-- dump\n');
    });
    const { code, record } = await go(runner);
    assert.equal(code, 2);
    assert.equal(runner.ran('deploy.mjs --message'), false);
    assert.match(text(), /export from before the change is .*whim-20261218T143005Z\.sql/);
    assert.equal(record.result, 'failed: migrations');
  });
});

describe('a failed test call', () => {
  const withExport = (line, args) => {
    if (line.includes('d1 export')) writeFileSync(args[args.indexOf('--output') + 1], '-- dump\n');
  };

  test('rolls the connector back to the previous version and says the migrations stay applied', async () => {
    const runner = stubRunner(healthy({ 'migrations list': ok(PENDING_OUTPUT), 'wrangler rollback': ok(`Current Version ID: ${OLD}\n`) }), withExport);
    const live = liveFetch({ mcp: 500 });
    const { code, record } = await go(runner, live);
    assert.equal(code, 2);
    const rollback = runner.calls.find((c) => c.line.includes('wrangler rollback'));
    assert.ok(rollback, 'rollback ran');
    assert.ok(rollback.line.includes(`rollback ${OLD}`), 'to the version before');
    assert.ok(rollback.line.includes('--yes'));
    assert.match(text(), new RegExp(`Rolled the connector back to version ${OLD}`));
    assert.match(text(), /migrations \(0013_new_table\.sql\) are NOT undone/);
    assert.match(text(), /whim-20261218T143005Z\.sql/);
    assert.equal(live.seen.length, 9, 'three rounds of three calls, and no call after the rollback');
    assert.equal(record.rolled_back, true);
    assert.equal(record.result, 'rolled back: test call failed');
    assert.equal(runner.calls.some((c) => c.line.startsWith('git tag -a')), false, 'no tag for a failed release');
    assert.equal(runner.ran('wrangler deploy --message'), false, 'the collector stays untouched');
  });


  test('says so when the rollback itself fails', async () => {
    const runner = stubRunner(healthy({ 'wrangler rollback': bad('could not roll back') }));
    const { code, record } = await go(runner, liveFetch({ mcp: 200 }));
    assert.equal(code, 2);
    assert.match(text(), /The rollback failed/);
    assert.match(text(), new RegExp(`npx wrangler rollback ${OLD}`));
    assert.equal(record.rolled_back, false);
  });

  test('a pass on the second round does not roll back', async () => {
    const runner = stubRunner(healthy());
    let n = 0;
    const live = liveFetch();
    const fetchFn = async (url, init) => (new URL(url).pathname === '/mcp' && ++n === 1 ? new Response('x', { status: 502 }) : live.fetchFn(url, init));
    const { code } = await go(runner, { fetchFn });
    assert.equal(code, 0);
    assert.equal(runner.ran('wrangler rollback'), false);
  });
});

describe('the collector', () => {
  test('is deployed after the connector passes when its files changed since the last tag', async () => {
    const runner = stubRunner(healthy({ 'git diff --name-only': ok('collector/src/sources.js\n') }));
    const { code, record } = await go(runner);
    assert.equal(code, 0);
    assert.match(text(), /because 1 collector file changed since release-20261201T100000Z/);
    const diff = runner.calls.find((c) => c.line.includes('git diff --name-only'));
    assert.ok(diff.line.includes('release-20261201T100000Z..HEAD'));
    assert.ok(diff.line.includes('collector'));
    assert.ok(diff.line.includes('worker/src/cities.js'), 'a connector file the collector imports counts too');
    assert.ok(diff.line.includes('worker/src/geo.js'), 'a file cities.js imports counts too');
    assert.ok(diff.line.includes('collecting/state/blocked.json'), 'the block list the collector bundles counts too');
    const at = (n) => runner.calls.findIndex((c) => c.line.includes(n));
    assert.ok(at('wrangler deploy --message') > at('deploy.mjs --message'));
    assert.equal(runner.calls[at('wrangler deploy --message')].cwd.endsWith('collector'), true);
    assert.equal(record.collector_version, COLLECTOR);
  });

  test('is deployed with --collector even when nothing changed', async () => {
    const runner = stubRunner(healthy());
    const { code } = await go(runner, liveFetch(), { collector: true });
    assert.equal(code, 0);
    assert.match(text(), /because --collector was given/);
    assert.equal(runner.ran('wrangler deploy --message'), true);
  });

  test('is not deployed when no tag exists yet, and the output says how to deploy it', async () => {
    const runner = stubRunner(healthy({ 'git tag --list': ok('') }));
    const { code } = await go(runner);
    assert.equal(code, 0);
    assert.match(text(), /No release tag yet/);
    assert.equal(runner.ran('wrangler deploy --message'), false);
  });

  test('is not deployed when the connector test call fails', async () => {
    const runner = stubRunner(healthy({ 'git diff --name-only': ok('collector/src/x.js\n') }));
    await go(runner, liveFetch({ home: 500 }));
    assert.equal(runner.ran('wrangler deploy --message'), false);
    assert.match(text(), /The collector was not deployed/);
  });

  test('a failed collector deploy says the connector is fine and exits 2', async () => {
    const runner = stubRunner(healthy({ 'git diff --name-only': ok('collector/src/x.js\n'), 'wrangler deploy --message': bad('upload failed') }));
    const { code } = await go(runner);
    assert.equal(code, 2);
    assert.match(text(), /connector is deployed and passed its test call/);
  });
});

describe('--dry-run', () => {
  const MUTATING = ['d1 export', 'migrations apply', 'deploy.mjs --message', 'wrangler rollback', 'wrangler deploy --message', 'git tag -a'];

  test('prints every command and runs none that change anything', async () => {
    const runner = stubRunner(healthy({ 'migrations list': ok(PENDING_OUTPUT), 'git diff --name-only': ok('collector/src/x.js\n') }));
    const live = liveFetch();
    const { code } = await go(runner, live, { dryRun: true });
    assert.equal(code, 0);
    for (const needle of MUTATING) assert.equal(runner.ran(needle), false, `${needle} must not run`);
    assert.equal(live.seen.length, 0, 'no request to the live connector');
    for (const needle of MUTATING.filter((n) => n !== 'wrangler rollback')) {
      assert.match(text(), new RegExp(`> .*${needle.replace(/[.]/g, '\\.')}.*\\[dry run: not run\\]`), `${needle} is printed`);
    }
    assert.match(text(), /if the test call failed: npx wrangler rollback 11111111/);
    assert.match(text(), /Dry run done\. Nothing changed\./);
    assert.match(text(), /migrations: 0013_new_table\.sql \(would apply\)/);
    assert.equal(existsSync(join(dir, '.releases')), false, 'no export folder, no record');
  });

  test('still runs the read-only commands: git, the tests, the card check, the lists', async () => {
    const runner = stubRunner(healthy());
    await go(runner, liveFetch(), { dryRun: true });
    for (const needle of ['git status', 'npm test', 'test:runtime', 'deploy.mjs --check', 'migrations list', 'deployments list', 'git tag --list']) assert.equal(runner.ran(needle), true, needle);
  });

  test('still refuses on a dirty tree', async () => {
    const runner = stubRunner(healthy({ 'git status': ok(' M worker/src/mcp.js\n') }));
    const { code } = await go(runner, liveFetch(), { dryRun: true });
    assert.equal(code, 1);
    assert.match(text(), /Refused/);
  });

  test('carries on with a note when the remote lists cannot be read', async () => {
    const runner = stubRunner(healthy({ 'migrations list': bad('not logged in') }));
    const { code } = await go(runner, liveFetch(), { dryRun: true });
    assert.equal(code, 0);
    assert.match(text(), /A real run would refuse here/);
  });

  test('notes an unreadable current version and carries on', async () => {
    const runner = stubRunner(healthy({ 'deployments list': bad('not logged in') }));
    const { code } = await go(runner, liveFetch(), { dryRun: true });
    assert.equal(code, 0);
    assert.match(text(), /Could not read which version the connector serves now.*A real run would refuse here/);
    assert.match(text(), /Dry run done\. Nothing changed\./);
  });
});

describe('the files stay out of git', () => {
  test('git ignores the exports and the release log', () => {
    const root = fileURLToPath(new URL('../..', import.meta.url));
    for (const path of ['worker/.releases/exports/whim-20261218T143005Z.sql', 'worker/.releases/releases.jsonl']) {
      const check = spawnSync('git', ['check-ignore', '-q', '--no-index', path], { cwd: root });
      assert.equal(check.status, 0, `${path} is not ignored`);
    }
  });
});
