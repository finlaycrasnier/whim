// scripts/build-card-assets.mjs: the optional images (the two interview pictures and the first-pick card) join
// the map only when their files exist. The test builds the map from a temporary folder and writes nothing else.
import { test, describe, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import { buildCardMap } from '../scripts/build-card-assets.mjs';

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
const JPG = Buffer.from([0xff, 0xd8, 0xff, 9, 9]);
// The key part of the /cards/<key>-<hash>.<ext> route in src/index.js.
const ROUTE_KEY = /^[a-z0-9]+$/;

describe('build-card-assets', () => {
  const dirs = [];
  after(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));
  function folder(files) {
    const dir = mkdtempSync(join(tmpdir(), 'whim-cards-'));
    dirs.push(dir);
    for (const [name, bytes] of Object.entries(files)) writeFileSync(join(dir, name), bytes);
    return dir + sep;
  }

  test('a folder with no example card gives a map with the placeholder and no designed card', () => {
    const map = buildCardMap(folder({ 'placeholder-card.png': PNG }));
    assert.deepEqual(Object.keys(map), ['placeholder']);
  });

  test('without the optional files the map has the cards and the placeholder only', () => {
    const map = buildCardMap(folder({ 'example-card-sf24.jpg': JPG, 'placeholder-card.png': PNG }));
    assert.deepEqual(Object.keys(map), ['sf24', 'placeholder']);
  });

  test('each optional file that exists is added under its key, with its hash', () => {
    const one = buildCardMap(folder({ 'example-card-sf24.jpg': JPG, 'placeholder-card.png': PNG, 'interview-picture-1.png': PNG }));
    assert.deepEqual(Object.keys(one), ['sf24', 'placeholder', 'interview1']);
    const all = buildCardMap(
      folder({
        'example-card-sf24.jpg': JPG,
        'placeholder-card.png': PNG,
        'interview-picture-1.png': PNG,
        'interview-picture-2.png': PNG,
        'placeholder-card-first.png': PNG,
      }),
    );
    assert.deepEqual(Object.keys(all), ['sf24', 'placeholder', 'interview1', 'interview2', 'placeholderfirst']);
    assert.deepEqual(all.interview2, {
      hash: createHash('sha256').update(PNG).digest('hex').slice(0, 8),
      base64: PNG.toString('base64'),
      type: 'image/png',
      ext: 'png',
    });
    for (const key of Object.keys(all)) assert.match(key, ROUTE_KEY, key);
  });

  test('an optional file that is not a PNG fails the build', () => {
    assert.throws(
      () => buildCardMap(folder({ 'example-card-sf24.jpg': JPG, 'placeholder-card.png': PNG, 'interview-picture-2.png': JPG })),
      /interview-picture-2\.png is not a PNG/,
    );
  });
});
