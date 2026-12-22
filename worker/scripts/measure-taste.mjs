// Measures the taste offset and the band of taste matches for one embedding version, lists the nearest activities
// of each interview tile, and compares the nearest activities with another load file ("Taste offset" and "Taste
// weight" under "Score: current" in planning/03-architecture.md).
//
// Run from the worker folder after scripts/embed-activities.mjs:
//   node scripts/measure-taste.mjs [--vectors <load file>] [--neighbours <markdown file>] [--compare <load file>]
//
// Test people. Each is a person who named some picture 1 tiles in the interview, and their vector is built as
// src/learning/taste.js builds it: the starting profile of those tiles, scaled to length 1. The offset uses every
// combination of 2 and 3 of the 8 picture 1 tiles (28 + 56 = 84 people), because a real person names a few tiles,
// and the average of a few vectors matches the catalogue higher than one vector does. The offset is the mean taste
// match of those people across the catalogue (every activity with a vector, their own tiles left out). One offset
// holds for everyone (design rule).
//
// It then prints, for people with 1, 2, 3 and 4 picture 1 likes (every combination), the share of the catalogue
// whose score clears the bar with appeal neutral and a price factor of 1, which is a match above the offset, and the
// same share among each person's 50 best matches. It prints the band of matches and the squashed values for several
// taste weights. --compare prints how many of each tile's 5 nearest activities are the same in the other file.
import { readFileSync, writeFileSync, mkdirSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { INTERVIEW_PICTURES } from '../src/interview-tiles.js';
import { buildPersonVector, weighActivities } from '../src/learning/taste.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const DATA_DIR = resolve(HERE, '../../planning/data');

// Reads every vector from a load file written by embed-activities.mjs. Returns { version, vectors: Map(id -> Float32Array) }.
export function readLoadFile(path) {
  const sql = readFileSync(path, 'utf8');
  const version = /^-- Embedding version: (\S+)\./m.exec(sql)?.[1] ?? null;
  const vectors = new Map();
  const re = /X'([0-9A-F]+)', '[0-9a-f]*', '(?:[^']|'')*'\nFROM activities WHERE public_id = '([^']+)';/g;
  for (const m of sql.matchAll(re)) {
    const bytes = Buffer.from(m[1], 'hex');
    vectors.set(m[2], new Float32Array(bytes.buffer, bytes.byteOffset, bytes.length / 4));
  }
  return { version, vectors };
}

function readRecords() {
  const out = new Map();
  for (const f of readdirSync(DATA_DIR).filter((x) => x.endsWith('-records.json')).sort()) {
    for (const r of JSON.parse(readFileSync(join(DATA_DIR, f), 'utf8')).records) if (!out.has(r.id)) out.set(r.id, r);
  }
  return out;
}

const dot = (a, b) => {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i] * b[i];
  return s;
};
const squash = (x) => 1 / (1 + Math.exp(-x));
const quantile = (sorted, q) => sorted[Math.min(sorted.length - 1, Math.max(0, Math.round(q * (sorted.length - 1))))];
const mean = (xs) => xs.reduce((s, x) => s + x, 0) / xs.length;

function combinations(list, k) {
  const out = [];
  const walk = (start, cur) => {
    if (cur.length === k) return out.push([...cur]);
    for (let i = start; i < list.length; i++) {
      cur.push(list[i]);
      walk(i + 1, cur);
      cur.pop();
    }
  };
  walk(0, []);
  return out;
}

// The vector of a test person who named these tiles, as learning/taste.js builds it.
function personOf(tileIds, vectors) {
  const byIndex = new Map(tileIds.map((id, i) => [i, vectors.get(id)]));
  const weights = weighActivities(tileIds.map((_, i) => ({ activityId: i, kind: 'profile_like', at: '2026-12-12' })));
  return buildPersonVector(weights, byIndex);
}

// The person's matches with every activity except their own tiles, best first.
function matchesOf(person, tileIds, vectors) {
  const own = new Set(tileIds);
  const out = [];
  for (const [id, v] of vectors) if (!own.has(id)) out.push({ id, m: dot(person, v) });
  return out.sort((a, b) => b.m - a.m);
}

// The 5 nearest activities of each tile.
function nearest(vectors, tiles) {
  return new Map(tiles.map((t) => [t.id, matchesOf(vectors.get(t.id), [t.id], vectors).slice(0, 5)]));
}

function main() {
  const args = { vectors: resolve(HERE, '../.load/activity-vectors.sql'), neighbours: null, compare: null };
  const argv = process.argv.slice(2);
  for (let i = 0; i < argv.length; i += 2) args[argv[i].replace(/^--/, '')] = resolve(argv[i + 1]);
  const { version, vectors } = readLoadFile(args.vectors);
  const records = readRecords();
  const tiles = INTERVIEW_PICTURES.flatMap((p) => p.tiles.map((t) => ({ ...t, picture: p.picture })));
  const picture1 = INTERVIEW_PICTURES[0].tiles.map((t) => t.id).filter((id) => vectors.has(id));
  console.log(`Version ${version}: ${vectors.size} vectors, ${vectors.values().next().value.length} numbers each.`);

  // The offset, from people with 2 and 3 picture 1 likes.
  const people = [...combinations(picture1, 2), ...combinations(picture1, 3)];
  let total = 0;
  let count = 0;
  const bands = [];
  for (const likes of people) {
    const matches = matchesOf(personOf(likes, vectors), likes, vectors);
    for (const x of matches) total += x.m;
    count += matches.length;
    const sorted = matches.map((x) => x.m).reverse();
    bands.push({ min: sorted[0], p05: quantile(sorted, 0.05), p50: quantile(sorted, 0.5), p95: quantile(sorted, 0.95), max: sorted.at(-1) });
  }
  const offset = total / count;
  console.log(`Offset (mean match of ${people.length} people with 2 or 3 picture 1 likes, ${count} matches): ${offset.toFixed(4)}`);
  const band = Object.fromEntries(['min', 'p05', 'p50', 'p95', 'max'].map((k) => [k, mean(bands.map((b) => b[k]))]));
  console.log(`Band, mean over those people: worst ${band.min.toFixed(3)}, 5% ${band.p05.toFixed(3)}, median ${band.p50.toFixed(3)}, 95% ${band.p95.toFixed(3)}, best ${band.max.toFixed(3)}`);
  console.log('Squashed taste term (appeal 0) for that worst, 5%, median, 95% and best match:');
  for (const w of [4, 6, 8, 10, 12, 15, 20]) {
    console.log(`  weight ${String(w).padStart(2)}: ${['min', 'p05', 'p50', 'p95', 'max'].map((k) => squash(w * (band[k] - offset)).toFixed(3)).join('  ')}`);
  }

  // How often the bar is cleared, by number of likes.
  console.log('Share that clears the bar (match above the offset), appeal neutral, price factor 1:');
  // With one sentiment mark against (appeal -0.25, or the reach term), a match clears only when
  // weight x (match - offset) > 0.25, so that share depends on the weight.
  const WEIGHTS = [6, 8, 10];
  console.log(`  likes  people  mean match  whole catalogue  50 best matches  50 best, one mark against (weight ${WEIGHTS.join(', ')})  best match squashed (weight ${WEIGHTS.join(', ')})`);
  for (const k of [1, 2, 3, 4]) {
    const sets = combinations(picture1, k);
    const all = [];
    const top = [];
    const means = [];
    const against = WEIGHTS.map(() => []);
    const best = WEIGHTS.map(() => []);
    for (const likes of sets) {
      const matches = matchesOf(personOf(likes, vectors), likes, vectors);
      const top50 = matches.slice(0, 50);
      means.push(mean(matches.map((x) => x.m)));
      all.push(matches.filter((x) => x.m > offset).length / matches.length);
      top.push(top50.filter((x) => x.m > offset).length / 50);
      WEIGHTS.forEach((w, i) => {
        against[i].push(top50.filter((x) => w * (x.m - offset) > 0.25).length / 50);
        best[i].push(squash(w * (matches[0].m - offset)));
      });
    }
    const pct = (xs) => `${(100 * mean(xs)).toFixed(1)}%`.padStart(6);
    console.log(`  ${k}      ${String(sets.length).padStart(6)}  ${mean(means).toFixed(3)}       ${pct(all)}           ${pct(top)}           ${against.map(pct).join(' ')}                           ${best.map((b) => mean(b).toFixed(3)).join('  ')}`);
  }

  // Nearest activities, and the overlap with another file.
  const near = nearest(vectors, tiles.filter((t) => vectors.has(t.id)));
  if (args.compare) {
    const other = readLoadFile(args.compare);
    const theirs = nearest(other.vectors, tiles.filter((t) => other.vectors.has(t.id)));
    console.log(`Overlap of the 5 nearest with ${other.version}:`);
    const overlaps = [];
    for (const t of tiles) {
      const a = near.get(t.id);
      const b = theirs.get(t.id);
      if (!a || !b) continue;
      const bIds = new Set(b.map((x) => x.id));
      const same = a.filter((x) => bIds.has(x.id)).length;
      overlaps.push(same);
      const lost = b.filter((x) => !a.some((y) => y.id === x.id)).map((x) => records.get(x.id)?.title ?? x.id);
      const gained = a.filter((x) => !bIds.has(x.id)).map((x) => records.get(x.id)?.title ?? x.id);
      console.log(`  ${t.id.padEnd(7)} ${t.label.padEnd(20)} ${same} of 5${lost.length ? `  lost: ${lost.join('; ')}  gained: ${gained.join('; ')}` : ''}`);
    }
    console.log(`  mean ${mean(overlaps).toFixed(2)} of 5, lowest ${Math.min(...overlaps)}`);
  }

  if (args.neighbours) {
    const lines = [
      '# Nearest activities of the interview tiles',
      '',
      `Embedding version \`${version}\`, ${vectors.size} activity vectors. Made by \`worker/scripts/measure-taste.mjs\`.`,
      'For each of the 16 interview tiles, the 5 activities with the highest taste match (dot product of the two vectors).',
      'Compare them with the full 1,024-number vectors in `dimensions.md`.',
      '',
    ];
    for (const t of tiles) {
      const list = near.get(t.id);
      if (!list) continue;
      lines.push(`## Picture ${t.picture}: ${t.label} (${t.id}, "${records.get(t.id)?.title ?? '?'}")`, '');
      lines.push('| Rank | Activity | Id | Kind | Match |', '|---|---|---|---|---|');
      list.forEach((x, i) => {
        const r = records.get(x.id);
        lines.push(`| ${i + 1} | ${(r?.title ?? '?').replaceAll('|', '/')} | ${x.id} | ${r?.kind ?? ''} | ${x.m.toFixed(3)} |`);
      });
      lines.push('');
    }
    mkdirSync(dirname(args.neighbours), { recursive: true });
    writeFileSync(args.neighbours, lines.join('\n'));
    console.log(`Wrote ${args.neighbours}`);
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
