// Measures the time of one pick with the taste score over about 1,000 candidates, apart from the time the database
// spends ("To measure at build" under "Storage" in planning/03-architecture.md).
//
// Run from the worker folder after scripts/embed-activities.mjs:
//   node scripts/measure-pick-time.mjs [--vectors <load file>] [--city <key>]
// --city names the city of the request, a key of CITIES in src/cities.js. It defaults to san_francisco.
//
// It builds an in-memory database from the migrations, the activity load SQL and the vector load file, as the tests
// do, and touches no real database. The person named the coast walk and the Japanese baths in the interview. The
// request is a daily check across the next 3 weeks, 10:00 to 22:00 each day, which lets about 1,000 activities pass
// the filters. The same request also runs with no active embedding version, the ranking from before, for comparison.
//
// The Worker's computing time is the pick's time minus the time inside the database statements, because on
// Cloudflare the queries run in D1 and not in the Worker. Two caveats:
// - Node 24 has no Uint8Array.fromHex, so the vectors are decoded with a JavaScript table here. The Workers runtime
//   has the native one, which is about 4 times faster (measured in local workerd on 12 December 2026).
// - On Cloudflare the Worker also parses D1's JSON answer. In local workerd, parsing 1,000 vectors of 512 numbers as
//   hex text, decoding them natively and taking the dot products took 1.8 to 2.2 ms (3.5 to 4.3 ms at 1,024).
//   planning/evaluations/taste-2026-12-12/dimensions.md has the method.
import { readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { performance } from 'node:perf_hooks';
import { FakeD1, sqliteAvailable } from '../test/support/fake-d1.js';
import { pickActivity, readRequestInputs } from '../src/matching/index.js';
import { localIso, zonedMoment } from '../src/matching/time.js';
import { CITIES, cityByKey } from '../src/cities.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const NOW = new Date('2026-12-12T18:00:00Z');
const PERSON = `u_${'c'.repeat(32)}`;

// 10:00 to 22:00 each day for 3 weeks, in the city's time zone.
function nextThreeWeeks(timeZone) {
  const out = [];
  for (let d = 0; d < 21; d++) {
    const day = new Date(Date.UTC(2026, 11, 12 + d)).toISOString().slice(0, 10);
    out.push({ start: localIso(zonedMoment(day, 10 * 60, timeZone), timeZone), end: localIso(zonedMoment(day, 22 * 60, timeZone), timeZone) });
  }
  return out;
}

// Wraps every statement so the time inside the database is counted apart.
function timeDatabase(d1) {
  const proto = Object.getPrototypeOf(d1.prepare('SELECT 1'));
  const execute = proto.execute;
  const clock = { ms: 0 };
  proto.execute = function timed() {
    const started = performance.now();
    try {
      return execute.call(this);
    } finally {
      clock.ms += performance.now() - started;
    }
  };
  return clock;
}

async function main() {
  if (!sqliteAvailable) return console.log('node:sqlite is not available in this Node version: use Node 22.5 or later.');
  const args = process.argv.slice(2);
  const vectorsPath = args.includes('--vectors') ? resolve(args[args.indexOf('--vectors') + 1]) : resolve(HERE, '../.load/activity-vectors.sql');
  const city = cityByKey(args.includes('--city') ? args[args.indexOf('--city') + 1] : 'san_francisco');
  if (city === null) return console.log(`Unknown --city: use one of ${Object.keys(CITIES).join(', ')}.`);
  const d1 = new FakeD1({ activities: true, loadNow: NOW.toISOString() });
  d1.db.exec(readFileSync(vectorsPath, 'utf8'));
  const tiles = d1.rows("SELECT id FROM activities WHERE public_id IN ('sf22', 'sf0991')");
  d1.db.prepare('INSERT INTO people (id, joined_at) VALUES (?, ?)').run(PERSON, '2026-12-01T00:00:00Z');
  tiles.forEach((t, i) =>
    d1.db
      .prepare("INSERT INTO interview_choices (person_id, picture, position, activity_id, answer, shown_at, answered_at) VALUES (?, 1, ?, ?, 'would_do', ?, ?)")
      .run(PERSON, i + 1, t.id, '2026-12-01T12:00:00Z', '2026-12-01T12:00:00Z'),
  );
  const read = readRequestInputs({ when: nextThreeWeeks(city.timeZone) }, NOW, { city: city.key });
  const clock = timeDatabase(d1);

  const runs = [];
  for (let i = 0; i < 12; i++) {
    // A fresh wrapper object is a cold isolate: the vector cache is per database binding.
    const db = i % 2 === 0 ? Object.create(d1) : d1;
    clock.ms = 0;
    const started = performance.now();
    const out = await pickActivity(db, { personId: PERSON, reason: 'daily', inputs: read.value, now: NOW });
    const total = performance.now() - started;
    runs.push({ cold: i % 2 === 0, total, database: clock.ms, worker: total - clock.ms, passed: out.counts.passed, pick: out.pick?.activity.title ?? null });
  }
  const show = (label, list) => {
    const w = list.map((r) => r.worker).sort((a, b) => a - b);
    const t = list.map((r) => r.total).sort((a, b) => a - b);
    console.log(`${label}: ${list[0].passed} candidates. Worker time median ${w[Math.floor(w.length / 2)].toFixed(1)} ms (most ${w.at(-1).toFixed(1)}), with the database ${t[Math.floor(t.length / 2)].toFixed(1)} ms.`);
  };
  // The first run warms Node's compiler, so it is left out.
  show('Taste score, cold vector cache', runs.filter((r, i) => r.cold && i > 0));
  show('Taste score, warm vector cache', runs.filter((r) => !r.cold));
  console.log(`Pick: ${runs[0].pick}`);

  const version = d1.rows('SELECT active_embedding_version AS v FROM settings')[0].v;
  d1.db.prepare('UPDATE settings SET active_embedding_version = NULL').run();
  const old = [];
  for (let i = 0; i < 6; i++) {
    clock.ms = 0;
    const started = performance.now();
    const out = await pickActivity(d1, { personId: PERSON, reason: 'daily', inputs: read.value, now: NOW });
    const total = performance.now() - started;
    if (i > 0) old.push({ total, database: clock.ms, worker: total - clock.ms, passed: out.counts.passed });
  }
  d1.db.prepare('UPDATE settings SET active_embedding_version = ?').run(version);
  show('Ranking from before (no active version)', old);
}

await main();
