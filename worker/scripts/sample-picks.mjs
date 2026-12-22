// Prints the pick for 10 fixed sample requests against every activity record, so a person can read what
// matching does. It builds an in-memory database from the migration and the load SQL, as the tests do, and
// touches no real database.
//
// Run from the worker folder:
//   node scripts/sample-picks.mjs [--city <key>]
//   node scripts/sample-picks.mjs --replay [--city <key>] [--out <markdown file>]
// --city names the city of every request, a key of CITIES in src/cities.js. It defaults to san_francisco. Times in
// the samples are wall-clock times in that city.
//
// --replay runs a 14-day replay against the LOCAL D1 database (wrangler's platform proxy, .wrangler/ state), which
// must hold the activities and the vectors (see "Database" in the README). A sample person names the coast walk
// (sf22) and the Japanese baths (sf0991) in picture 1 on the first day. Each day at 18:00 UTC (10:00 in San
// Francisco) a daily check runs over that day's free time and the six days after it (weekday evenings 18:00 to 22:00, weekend days
// 10:00 to 22:00), and its pick is stored as the connector stores it, so the 30-day rule and the go-big chance work.
// The replay runs twice: once with no active embedding version (the ranking from before) and once with the active
// version. The person and every row of theirs are deleted after each run, and the settings row is put back, so the
// local database ends as it started. It never touches the remote database.
//
// The time is fixed at Friday 11 December 2026, 18:00 UTC (10:00 in San Francisco). Each sample prints the
// request, how many activities each filter removed, how many passed, the pick or "nothing fits", and the time
// the pick took.
import { performance } from 'node:perf_hooks';
import { FakeD1, sqliteAvailable } from '../test/support/fake-d1.js';
import { pickActivity, readRequestInputs } from '../src/matching/index.js';
import { localIso, zonedMoment } from '../src/matching/time.js';
import { CITIES, cityByKey } from '../src/cities.js';
import { whenText, costText } from '../src/activity-entry.js';
import { savePick } from '../src/records.js';
import { writeFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const NOW = new Date('2026-12-11T18:00:00Z');

const argv = process.argv.slice(2);
const option = (name) => (argv.includes(name) ? argv[argv.indexOf(name) + 1] : undefined);
const CITY = cityByKey(option('--city') ?? 'san_francisco');
if (CITY === null) {
  console.error(`Unknown --city: use one of ${Object.keys(CITIES).join(', ')}.`);
  process.exit(1);
}
const TZ = CITY.timeZone;
// A wall-clock time in the city ("2026-12-12T19:00:00") as ISO 8601 with the city's offset that day.
const at = (local) => localIso(zonedMoment(local.slice(0, 10), Number(local.slice(11, 13)) * 60 + Number(local.slice(14, 16)), TZ), TZ);
const free = (start, end) => ({ start: at(start), end: at(end) });
// About 3 km south of the city centre, for the walking sample.
const SOUTH = { latitude: Math.round((CITY.centre.latitude - 0.027) * 1e4) / 1e4, longitude: CITY.centre.longitude };

// A daily check across the next 3 weeks: each weekday evening 18:00 to 22:00 and each weekend day 10:00 to 22:00.
function nextThreeWeeks() {
  const out = [];
  for (let d = 0; d < 21; d++) {
    const day = new Date(Date.UTC(2026, 11, 11 + d)).toISOString().slice(0, 10);
    const weekday = new Date(`${day}T12:00:00Z`).getUTCDay();
    const weekend = weekday === 0 || weekday === 6;
    out.push(free(`${day}T${weekend ? '10' : '18'}:00:00`, `${day}T22:00:00`));
  }
  return out;
}

const SAMPLES = [
  { name: 'No inputs', args: {} },
  { name: 'Saturday 12 December, 19:00 to 23:00', args: { when: [free('2026-12-12T19:00:00', '2026-12-12T23:00:00')] } },
  { name: `The same with a budget of 20 ${CITY.currency}`, args: { when: [free('2026-12-12T19:00:00', '2026-12-12T23:00:00')], budget: 20 } },
  {
    name: 'Sunday 13 December, 10:00 to 13:00, on foot from about 3 km south of the centre',
    args: { when: [free('2026-12-13T10:00:00', '2026-12-13T13:00:00')], where: SOUTH, transport: 'walk' },
  },
  { name: 'A one-hour slot tonight, 19:00 to 20:00', args: { when: [free('2026-12-11T19:00:00', '2026-12-11T20:00:00')] } },
  { name: 'Alone on a weekday evening, Tuesday 15 December, 18:00 to 22:00', args: { when: [free('2026-12-15T18:00:00', '2026-12-15T22:00:00')], company: 'alone' } },
  { name: 'A daily check across the next 3 weeks', args: { reason: 'daily', when: nextThreeWeeks() }, reason: 'daily' },
  { name: 'Saturday 13 February 2027, 12:00 to 18:00', args: { when: [free('2027-02-13T12:00:00', '2027-02-13T18:00:00')] } },
  { name: 'A slot that has already ended, yesterday 19:00 to 21:00', args: { when: [free('2026-12-10T19:00:00', '2026-12-10T21:00:00')] } },
  { name: '03:00 to 05:00 on Saturday 12 December', args: { when: [free('2026-12-12T03:00:00', '2026-12-12T05:00:00')] } },
];

function describePick(pick) {
  const a = pick.activity;
  return [
    `  Pick: ${a.title} (${a.public_id}), mark ${a.sentiment_mark ?? 'none'}, ranked as ${pick.rankMark}`,
    `  Score: ${pick.score.toFixed(2)} (price factor ${pick.priceFactor.toFixed(2)}, ${pick.draw} draw, go-big chance ${pick.goBigChance.toFixed(2)}${pick.isBig ? ', big' : ''})`,
    `  When: ${whenText(pick, TZ, CITY.dayFirst)}`,
    `  Cost: ${costText(a)}`,
    `  Place: ${a.place_name}`,
    `  Travel: ${pick.travelMinutes} minutes one way. Normal reach: ${a.normal_reach_minutes ?? 'not listed'}${Number.isInteger(a.normal_reach_minutes) ? ' minutes' : ''}`,
  ];
}

async function main() {
  if (!sqliteAvailable) {
    console.log('node:sqlite is not available in this Node version: use Node 22.5 or later.');
    return;
  }
  const db = new FakeD1({ activities: true, loadNow: NOW.toISOString() });
  // A person with no history, so the 30-day rule removes nothing and the tie-break is fixed.
  const personId = `u_${'0'.repeat(32)}`;
  console.log(`City: ${CITY.name}`);
  console.log('');
  const times = [];
  for (const [i, sample] of SAMPLES.entries()) {
    console.log(`${i + 1}. ${sample.name}`);
    console.log(`  Request: ${JSON.stringify(sample.args).slice(0, 300)}${JSON.stringify(sample.args).length > 300 ? '...' : ''}`);
    const read = readRequestInputs(sample.args, NOW, { city: CITY.key });
    if (!read.ok) {
      console.log(`  Refused: ${read.error}`);
      console.log('');
      continue;
    }
    const started = performance.now();
    const out = await pickActivity(db, { personId, reason: sample.reason ?? 'asked', inputs: read.value, now: NOW });
    const ms = performance.now() - started;
    times.push(ms);
    const removed = Object.entries(out.counts.removed)
      .filter(([, n]) => n > 0)
      .map(([k, n]) => `${k} ${n}`)
      .join(', ');
    console.log(`  Considered ${out.counts.considered}. Removed: ${removed || 'none'}. Passed: ${out.counts.passed}.`);
    if (out.pick) for (const line of describePick(out.pick)) console.log(line);
    else console.log(`  Nothing fits (${out.resultReason}).`);
    console.log(`  Time: ${ms.toFixed(1)} ms`);
    console.log('');
  }
  // A second pass, with the statement caches warm, gives the time a running Worker sees more closely.
  const warm = [];
  for (const sample of SAMPLES) {
    const read = readRequestInputs(sample.args, NOW, { city: CITY.key });
    if (!read.ok) continue;
    const started = performance.now();
    await pickActivity(db, { personId, reason: sample.reason ?? 'asked', inputs: read.value, now: NOW });
    warm.push(performance.now() - started);
  }
  const median = (xs) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];
  console.log(`Pick time on node:sqlite, first pass: median ${median(times).toFixed(1)} ms, most ${Math.max(...times).toFixed(1)} ms.`);
  console.log(`Pick time on node:sqlite, second pass: median ${median(warm).toFixed(1)} ms, most ${Math.max(...warm).toFixed(1)} ms.`);
}

// ---- The 14-day replay against the local database ----

const REPLAY_PERSON = `u_${'e'.repeat(32)}`;
const REPLAY_START = '2026-12-12';
const REPLAY_DAYS = 14;
const LIKED_TILES = ['sf22', 'sf0991'];

const dayAfter = (day, n) => new Date(Date.parse(`${day}T12:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

function freeWeek(day) {
  const out = [];
  for (let d = 0; d < 7; d++) {
    const date = dayAfter(day, d);
    const weekday = new Date(`${date}T12:00:00Z`).getUTCDay();
    const weekend = weekday === 0 || weekday === 6;
    out.push(free(`${date}T${weekend ? '10' : '18'}:00:00`, `${date}T22:00:00`));
  }
  return out;
}

async function replayOnce(db, label) {
  await db.prepare('DELETE FROM people WHERE id = ?1').bind(REPLAY_PERSON).run();
  const startAt = `${REPLAY_START}T17:00:00Z`;
  await db.prepare('INSERT INTO people (id, joined_at) VALUES (?1, ?2)').bind(REPLAY_PERSON, startAt).run();
  for (const [i, id] of LIKED_TILES.entries()) {
    await db
      .prepare(
        `INSERT INTO interview_choices (person_id, picture, position, activity_id, answer, shown_at, answered_at)
         SELECT ?1, 1, ?2, id, 'would_do', ?3, ?3 FROM activities WHERE public_id = ?4`,
      )
      .bind(REPLAY_PERSON, i + 1, startAt, id)
      .run();
  }
  const days = [];
  for (let d = 0; d < REPLAY_DAYS; d++) {
    const day = dayAfter(REPLAY_START, d);
    const now = new Date(`${day}T18:00:00Z`);
    const read = readRequestInputs({ when: freeWeek(day) }, now, { city: CITY.key });
    const out = await pickActivity(db, { personId: REPLAY_PERSON, reason: 'daily', inputs: read.value, now });
    const best = out.top[0] ?? null;
    if (out.pick) {
      const p = out.pick;
      await savePick(db, {
        personId: REPLAY_PERSON,
        reason: 'daily',
        receivedAt: now.toISOString().replace(/\.\d{3}Z$/, 'Z'),
        inputs: '{}',
        localDay: read.value.localDay,
        timeZone: read.value.timeZone,
        filterCounts: '{}',
        resultReason: null,
        draw: out.ranking.draw,
        scoreValuesVersion: out.ranking.version,
        pick: {
          activityId: p.activity.id,
          sessionId: p.session ? p.session.id : null,
          slotStartsAt: p.slotStartsAt,
          slotEndsAt: p.slotEndsAt,
          priceAmount: Number.isInteger(p.activity.price_amount) ? p.activity.price_amount : null,
          currency: p.activity.currency,
          travelMinutes: p.travelMinutes,
          facts: '{}',
          score: p.score,
          bar: p.bar,
          isBig: p.isBig ? 1 : 0,
          scoreParts: JSON.stringify(p.scoreParts),
        },
      });
    }
    days.push({
      day,
      sent: out.pick !== null,
      title: best ? best.activity.title : null,
      id: best ? best.activity.public_id : null,
      mark: best ? best.activity.sentiment_mark : null,
      score: best ? best.score : null,
      match: best ? best.scoreParts.taste_match ?? null : null,
      draw: out.ranking ? out.ranking.draw : null,
      passed: out.counts.passed,
    });
  }
  await db.prepare('DELETE FROM people WHERE id = ?1').bind(REPLAY_PERSON).run();
  console.log(`${label}: done`);
  return days;
}

async function replay(outPath) {
  const { getPlatformProxy } = await import('wrangler');
  const HERE = dirname(fileURLToPath(import.meta.url));
  const { env, dispose } = await getPlatformProxy({ configPath: resolve(HERE, '../wrangler.jsonc') });
  const db = env.DB;
  const version = (await db.prepare('SELECT active_embedding_version AS v FROM settings WHERE id = 1').first())?.v ?? null;
  if (version === null) throw new Error('the local database has no active embedding version: load .load/activity-vectors.sql first');
  let oldDays;
  let newDays;
  try {
    await db.prepare('UPDATE settings SET active_embedding_version = NULL WHERE id = 1').run();
    oldDays = await replayOnce(db, 'Ranking from before');
  } finally {
    await db.prepare('UPDATE settings SET active_embedding_version = ?1 WHERE id = 1').bind(version).run();
  }
  newDays = await replayOnce(db, 'Taste score');
  await dispose();

  const cell = (x) => {
    if (!x.title) return 'nothing passed';
    const parts = [`${x.title.replaceAll('|', '/')} (${x.id})`, `mark ${x.mark ?? 'none'}`, `score ${x.score.toFixed(2)}`];
    if (x.match !== null) parts.push(`match ${x.match.toFixed(3)}`);
    return `${x.sent ? '' : 'held back: '}${parts.join(', ')}`;
  };
  const lines = [
    '# 14-day replay: ranking from before against the taste score',
    '',
    `Made by \`node worker/scripts/sample-picks.mjs --replay\` against the local D1 database, embedding version \`${version}\`.`,
    `A sample person names the coast walk (sf22) and the Japanese baths (sf0991) in picture 1 on ${REPLAY_START}.`,
    `City: ${CITY.name}. Each day at 18:00 UTC a daily check runs over that day and the six after it (weekday evenings 18:00 to`,
    '22:00, weekend days 10:00 to 22:00). Each pick is stored, so the 30-day rule removes it from later days. The two',
    'interview tiles rest for 7 days. "held back" means the best activity did not clear the daily bar and nothing went out.',
    '',
    '| Day | Ranking from before (rank mark × price factor, bar 4) | Taste score (bar 0.5) |',
    '|---|---|---|',
  ];
  for (let i = 0; i < REPLAY_DAYS; i++) lines.push(`| ${oldDays[i].day} | ${cell(oldDays[i])} | ${cell(newDays[i])} |`);
  const sent = (list) => list.filter((x) => x.sent).length;
  lines.push('', `Picks sent: ${sent(oldDays)} of ${REPLAY_DAYS} before, ${sent(newDays)} of ${REPLAY_DAYS} with the taste score.`);
  const kinds = new Set(newDays.map((x) => x.id));
  lines.push(`Different activities in the taste score column: ${kinds.size}.`, '');
  writeFileSync(outPath, lines.join('\n'));
  console.log(lines.join('\n'));
}

if (argv.includes('--replay')) {
  const HERE = dirname(fileURLToPath(import.meta.url));
  const out = option('--out') ? resolve(option('--out')) : resolve(HERE, '../../planning/evaluations/taste-2026-12-12/replay.md');
  await replay(out);
} else {
  await main();
}
