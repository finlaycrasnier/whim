// The session card build: the words (scripts/cards/card-text.mjs), the plan and the load file
// (scripts/build-cards.mjs), the drawing (scripts/cards/render.mjs) and the deploy check (scripts/deploy.mjs).
// The records and the photo manifest are hand-made in test/fixtures/cards/. The photo files are cut at run time
// from a 2400 by 1800 source image that the test draws itself (shapes, a gradient and fine stripes), so no test
// image is committed and the test needs no photo from the repo.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildCards, buildSceneCards, cardsSql, planCards, readPhotoManifests, SCENES_SUBDIR } from '../scripts/build-cards.mjs';
import { SCENE_MAX_BYTES, renderScenePhoto } from '../scripts/cards/scene-photo.mjs';
import { readRecordFiles } from '../scripts/build-load-sql.mjs';
import { cardCost, cardSlots, cardTime, cardTitle, firstSentence, fileKey, hoursWhen, sessionWhen } from '../scripts/cards/card-text.mjs';
import { creditName } from '../scripts/cards/credit.mjs';
import { cropWindow } from '../scripts/cards/crop.mjs';
import { tidyTitle } from '../scripts/cards/title.mjs';
import { layoutCard, renderCard, scenePicture, MAX_BYTES } from '../scripts/cards/render.mjs';
import { eventScene } from '../scripts/cards/scenes.mjs';
import { checkCards } from '../scripts/deploy.mjs';
import { readSessionCard } from '../src/records.js';
import { FakeD1, sqliteAvailable } from './support/fake-d1.js';

const sharp = createRequire(import.meta.url)('sharp');
const FIXTURES = fileURLToPath(new URL('./fixtures/cards/', import.meta.url));
const DEPLOY = fileURLToPath(new URL('../scripts/deploy.mjs', import.meta.url));
const NOW = '2026-12-13T20:00:00Z';

let tmp;
let photoDir;

// A 2400 by 1800 source image with a gradient, coloured shapes and fine stripes, so the cut files have detail for
// the blur and the JPEG quality steps to work on.
function sourceSvg() {
  const stripes = Array.from({ length: 120 }, (_, i) =>
    `<rect x="${i * 20}" y="1300" width="10" height="500" fill="hsl(${(i * 37) % 360}, 70%, 55%)"/>`).join('');
  const dots = Array.from({ length: 300 }, (_, i) =>
    `<circle cx="${(i * 173) % 2400}" cy="${(i * 97) % 1300}" r="${8 + (i % 30)}" fill="hsl(${(i * 53) % 360}, 80%, 60%)" fill-opacity="0.8"/>`).join('');
  return Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="2400" height="1800">
    <defs><linearGradient id="sky" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#1d3b5a"/><stop offset="0.5" stop-color="#c8643c"/><stop offset="1" stop-color="#f2d16b"/>
    </linearGradient></defs>
    <rect width="2400" height="1800" fill="url(#sky)"/>
    <rect x="200" y="300" width="700" height="900" fill="#2a7f62"/>
    <polygon points="1200,200 1900,1100 500,1100" fill="#8e3b8a"/>
    <ellipse cx="1900" cy="500" rx="350" ry="250" fill="#e8e0c8"/>
    ${dots}${stripes}
  </svg>`);
}

// The photo files the fixture manifest names, cut from the made source image: a landscape photo, a flyer, a
// portrait, and a small image. sf9005's file is left out on purpose: its card falls back to the scene.
before(async () => {
  tmp = mkdtempSync(join(tmpdir(), 'whim-cards-'));
  photoDir = join(tmp, 'photos');
  mkdirSync(photoDir);
  const sourcePath = join(tmp, 'source.jpg');
  await sharp(sourceSvg()).jpeg({ quality: 90 }).toFile(sourcePath);
  const src = sharp(sourcePath);
  const meta = await src.metadata();
  assert.deepEqual([meta.width, meta.height], [2400, 1800]);
  await src.clone().extract({ left: 0, top: 150, width: 2400, height: 1500 }).jpeg().toFile(join(photoDir, 'sf9001.jpg'));
  await src.clone().jpeg().toFile(join(photoDir, 'sf9002.jpg'));
  await src.clone().extract({ left: 700, top: 150, width: 1000, height: 1500 }).jpeg().toFile(join(photoDir, 'sf9003.jpg'));
  await src.clone().resize(480, 320).jpeg().toFile(join(photoDir, 'sf9006.jpg'));
});

after(() => {
  if (tmp) rmSync(tmp, { recursive: true, force: true });
});

const converted = () => readRecordFiles({ dataDir: FIXTURES, nowMs: Date.parse(NOW) }).converted;
const byId = (list, id) => list.find((c) => c.activity.public_id === id);

describe('card words', () => {
  test('a session shows its local day and start, and a drop-in session its window', () => {
    const activity = { city: 'san_francisco', fixed_start: 1 };
    assert.equal(sessionWhen({ starts_at: '2026-12-20T03:30:00Z', ends_at: null, start_on: null }, activity), 'Sat Dec 19 · 7:30pm');
    assert.equal(sessionWhen({ starts_at: null, ends_at: null, start_on: '2026-12-20' }, activity), 'Sun Dec 20');
    assert.equal(sessionWhen({ starts_at: '2026-12-19T18:00:00Z', ends_at: '2026-12-20T00:00:00Z', start_on: null }, { city: 'san_francisco', fixed_start: 0 }), 'Sat Dec 19 · 10am–4pm');
    assert.equal(sessionWhen({ starts_at: '2026-12-19T19:00:00Z', ends_at: null, start_on: null }, { city: 'watford', fixed_start: 1 }), 'Sat 19 Dec · 7pm');
  });

  test('opening hours show the closing time, a short span its times, and a day open throughout any time', () => {
    assert.equal(hoursWhen('sat', [{ opens: '10:00', closes: '18:00' }]), 'Sat · open till 6pm');
    assert.equal(hoursWhen('fri', [{ opens: '15:00', closes: '00:00' }]), 'Fri · open till midnight');
    assert.equal(hoursWhen('sat', [{ opens: '19:30', closes: '21:30' }]), 'Sat · 7:30–9:30pm');
    assert.equal(hoursWhen('tue', [{ opens: '11:00', closes: '13:00' }, { opens: '13:30', closes: '17:00' }]), 'Tue · open till 5pm');
    assert.equal(hoursWhen('mon', [{ opens: '00:00', closes: '00:00' }]), 'Mon · any time');
    assert.equal(hoursWhen('mon', [{ opens: '00:00', closes: '23:59' }]), 'Mon · any time');
    assert.equal(hoursWhen('mon', [{ opens: '00:30', closes: '23:59' }]), 'Mon · open till midnight');
    assert.equal(hoursWhen('sun', [{ opens: null, closes: null }]), 'Sun · any time');
    assert.equal(hoursWhen('thu', [{ opens: '20:00', closes: '00:00' }]), 'Thu · 8pm–midnight');
    assert.equal(hoursWhen('thu', [{ opens: '21:30', closes: '23:59' }]), 'Thu · 9:30pm–midnight');
    assert.equal(hoursWhen('fri', [{ opens: '15:00', closes: '01:00' }]), 'Fri · open till 1am');
  });

  test('cost, time, title and the one line are short forms of the record', () => {
    assert.equal(cardCost({ price_amount: 0, currency: 'USD', price_text: 'Free' }), 'Free');
    assert.equal(cardCost({ price_amount: 7000, currency: 'USD', price_text: 'From $70.00 on Eventbrite' }), 'From $70');
    assert.equal(cardCost({ price_amount: 10322, currency: 'USD', price_text: null }), '$103');
    assert.equal(cardCost({ price_amount: 750, currency: 'GBP', price_text: null }), '£7.50');
    // An unknown fact is '' and the card leaves it out.
    assert.equal(cardCost({ price_amount: null, currency: 'USD', price_text: null }), '');
    assert.equal(cardTime({ duration_min_minutes: 60, duration_max_minutes: 120 }), '1–2 hours');
    assert.equal(cardTime({ duration_min_minutes: 90, duration_max_minutes: null }), '90 min');
    assert.equal(cardTime({ duration_min_minutes: null, duration_max_minutes: null }), '');
    assert.equal(cardTime({ duration_min_minutes: 196, duration_max_minutes: null }), '3.5 hours');
    assert.equal(cardTime({ duration_min_minutes: 180, duration_max_minutes: 270 }), '3–4.5 hours');
    assert.equal(cardTime({ duration_min_minutes: 45, duration_max_minutes: 150 }), '45 min–2.5 hours');
    assert.equal(cardTitle({ title: 'Journey Through Germany - Cooking Class | Cozymeal™' }), 'Journey Through Germany - Cooking Class');
    assert.equal(cardTitle({ title: 'Ski party 🎿⛷️' }), 'Ski party');
    assert.equal(firstSentence("Valerie Trout plays at Mr. Tipple's on Sun. Doors at 4."), "Valerie Trout plays at Mr. Tipple's on Sun.");
    assert.equal(fileKey('2026-12-20T03:30:00Z'), '20261220t0330z');
    assert.equal(fileKey('2026-12-20'), '20261220');
    assert.equal(fileKey('sat'), 'sat');
  });

  test('a record gets one card per session to come and per weekday of hours', () => {
    const list = converted();
    // sf9001: the 12 December session is past at NOW.
    assert.deepEqual(cardSlots(byId(list, 'sf9001')).map((s) => s.key), ['2026-12-19T18:00:00Z', '2026-12-27T03:30:00Z']);
    assert.deepEqual(cardSlots(byId(list, 'sf9002')).map((s) => s.key), ['2026-12-20']);
    assert.deepEqual(cardSlots(byId(list, 'sf9004')), [
      { key: 'sat', when: 'Sat · open till 7pm' },
      { key: 'sun', when: 'Sun · open till 7pm' },
    ]);
  });

  test('long words shrink, then cut, so the card never overflows', () => {
    const long = layoutCard({
      title: 'An Extremely Long Evening Of Late Night Jazz Standards, Improvised Duets And A Surprise Guest From Out Of Town',
      hook: "Mr. Tipple's house trio plays two long sets of standards, with a guest on tenor sax for the second, and a third set if the room asks.",
      where: "Mr. Tipple's Recording Studio and Listening Room",
      when: 'Fri Dec 18 · 8pm',
      cost: 'From $15',
      time: '75 min',
    });
    assert.equal(long.title.lines.length, 2);
    assert.equal(long.title.size, 64);
    assert.match(long.title.lines[1], /\.\.\.$/);
    assert.equal(long.hook.length, 2);
    assert.equal(long.values.where.size, 36);
    assert.match(long.values.where.line, /\.\.\.$/);
    const short = layoutCard({ title: 'Musée Mécanique', hook: 'An antique arcade museum.', where: 'Wharf', when: 'Sat', cost: 'Free', time: '1 hour' });
    assert.deepEqual(short.title, { size: 92, lines: ['Musée Mécanique'] });
    assert.deepEqual(short.fields.map(([key]) => key), ['where', 'when', 'cost', 'time']);
  });

  test('a fact the record does not know is left out, and the rest fill the grid in order', () => {
    const facts = { title: 'Late Jazz', hook: 'Two sets.', where: 'Club', when: 'Fri Dec 18 · 8pm', cost: '', time: '' };
    const two = layoutCard(facts);
    assert.deepEqual(two.fields.map(([key]) => key), ['where', 'when']);
    assert.deepEqual(Object.keys(two.values), ['where', 'when']);
    // With the cost gone, time takes its place: where and when, then time on a row of its own.
    const three = layoutCard({ ...facts, time: '2 hours' });
    assert.deepEqual(three.fields.map(([key]) => key), ['where', 'when', 'time']);
    const noPlace = layoutCard({ ...facts, where: '', cost: 'Free', time: '2 hours' });
    assert.deepEqual(noPlace.fields.map(([key]) => key), ['when', 'cost', 'time']);
  });
});

describe('pictures and drawing', () => {
  test('a live show with no genre takes its scene from its words before the live band default', () => {
    const show = (title, place, description) => eventScene({ kind: 'Live shows', genre: null, title, place_name: place, description });
    assert.equal(show('Edinburgh Spotlight: Six Chick Flicks', 'Lost Church', 'This is a comedy show at Lost Church, part of SF Sketchfest.'), 'comedy');
    assert.equal(show('SF Neo-Futurists: Best of The Infinite Wrench 2026', 'Z Space’s Steindler Stage', 'The company performs the 30 best short plays of its year.'), 'theater');
    assert.equal(show('Drag Bingo', 'The Detour', 'Drag queens host bingo.'), 'theater');
    assert.equal(show('RNB Social Club', 'Press Club', 'Live band + DJ sets, slow jams and a drag host.'), 'gig');
    assert.equal(show('Topping Santa', 'Tunnel Top', 'A UK garage night with two DJs.'), 'dj');
    assert.equal(show('Two Gallants', 'The Independent', 'Two Gallants plays at The Independent.'), 'gig');
  });

  describe('the cut of a photo', () => {
    const shape = 1080 / 470;
    const label = [0, 0, 0.55, 0.28];
    const cut = (image) => cropWindow({ shape, label, ...image });

    test('a photo of any shape fills the picture', () => {
      for (const [width, height] of [[940, 947], [1000, 1500], [480, 320], [3000, 600]]) {
        const c = cut({ kind: 'photo', width, height });
        assert.ok(Math.abs((c.width * width) / (c.height * height) - shape) < 0.01, `${width} by ${height}`);
        assert.ok(c.left >= 0 && c.top >= 0 && c.left + c.width <= 1.0001 && c.top + c.height <= 1.0001);
      }
    });

    test('a face low in a tall photo stays in the cut, and clear of the label', () => {
      const face = [0.1, 0.7, 0.3, 0.82];
      const c = cut({ kind: 'photo', width: 1000, height: 1500, focus: { faces: [face], text: [], eye: [] } });
      assert.ok(c.top <= face[1] && c.top + c.height >= face[3]);
      assert.ok(face[1] >= c.top + label[3] * c.height);
    });

    test('a cut slices no line of words in a flyer when it can avoid it', () => {
      const words = (...rows) => ({ faces: [], eye: [], text: rows.map(([top, bottom]) => [0.1, top, 0.9, bottom]) });
      const c = cut({ kind: 'flyer', width: 1000, height: 1400, focus: words([0.6, 0.7]) });
      const inside = c.top <= 0.6 && c.top + c.height >= 0.7;
      const outside = c.top >= 0.7 || c.top + c.height <= 0.6;
      assert.ok(inside || outside, 'no line of words is sliced');
      const sliced = cut({ kind: 'flyer', width: 1000, height: 1400, focus: words([0.02, 0.98]) });
      assert.equal(sliced.width, 1, 'a flyer that is all words still fills the picture');
    });
  });

  test('a photo credit names a person or a site, never an image server', () => {
    const page = 'https://www.oldtownhall.co.uk/whats-on/panto';
    assert.equal(creditName('img.evbuc.com', page), 'Eventbrite');
    assert.equal(creditName('supercool-oldtownhall.transforms.svdcdn.com', page), 'oldtownhall.co.uk');
    assert.equal(creditName('images.nationaltheatre.org.uk', page), 'nationaltheatre.org.uk');
    assert.equal(creditName('d31fr2pwly4c4s.cloudfront.net', undefined), '');
    assert.equal(creditName('Photo: Andreas Praefcke, CC BY 3.0', page), 'Andreas Praefcke, CC BY 3.0');
    assert.equal(creditName('stock image, Marco, CC BY 2.0', page), 'stock image, Marco, CC BY 2.0');
    assert.equal(creditName('tate.org.uk', page), 'tate.org.uk');
  });

  test('a title in capitals is set in title case, without a typed-in time or venue code', () => {
    assert.equal(tidyTitle('FREE BASKETBALL SESSION :SATURDAY: INTERMEDIATE : 12.00-1.00pm @RMS'), 'Free Basketball Session: Saturday: Intermediate');
    assert.equal(tidyTitle('THE NYE HOUSE PARTY - THROW IT BACK'), 'The NYE House Party - Throw It Back');
    assert.equal(tidyTitle('NEW YEAR’S EVE CELEBRATIONS AT THE CLADDAGH RING'), 'New Year’s Eve Celebrations at the Claddagh Ring');
    // An artist's own spelling, a mixed title and a title with a time of day in words stay as they are.
    assert.equal(tidyTitle('Tuesday Studio: Life Drawing • 7.00-9.00pm, Covent Garden'), 'Tuesday Studio: Life Drawing, Covent Garden');
    assert.equal(tidyTitle('The Friday Roller Disco - 7:00 PM to 11:00 P.M.'), 'The Friday Roller Disco');
    assert.equal(tidyTitle('INSOMNIA - THE BIGGEST PARTY WITH FEMALE DJ’s'), 'Insomnia - The Biggest Party with Female DJ’s');
    for (const same of ['innerspeak:r', 'LILITH', 'NAZA', 'FUTURAMA: Bite Our Shiny Metal Show!', 'Max Olesker: Making the Cut', '10:30 Mass and Coffee']) assert.equal(tidyTitle(same), same);
  });

  test('a card is a 1080 by 1080 JPEG under 150 KB', async () => {
    const { jpeg } = await renderCard(await scenePicture('climbing'), {
      title: 'Harbour Climbing Wall',
      hook: 'A bouldering gym with 200 problems on two floors.',
      where: 'Test Hall',
      when: 'Sat · open till 7pm',
      cost: '$28',
      time: '1–3 hours',
      age: '21+',
    });
    const meta = await sharp(jpeg).metadata();
    assert.equal(meta.format, 'jpeg');
    assert.equal(meta.width, 1080);
    assert.equal(meta.height, 1080);
    assert.ok(jpeg.length <= MAX_BYTES && jpeg.length < 150 * 1024, `${jpeg.length} bytes`);
  });
});

describe('the build', () => {
  test('the plan takes each photo from the manifest, and a scene when the file is missing or there is none', async () => {
    const manifest = readPhotoManifests(FIXTURES);
    const plan = await planCards({ converted: converted(), manifest, photoDir });
    const pic = Object.fromEntries(plan.map((a) => [a.publicId, a.picture]));
    assert.equal(pic.sf9001.type, 'photo');
    assert.equal(pic.sf9001.kind, 'photo');
    assert.equal(pic.sf9001.credit, 'Photo: eventbrite.com');
    assert.equal(pic.sf9002.kind, 'flyer');
    assert.equal(pic.sf9004.type, 'scene');
    assert.equal(pic.sf9004.key, 'climbing');
    assert.equal(pic.sf9005.type, 'scene');
    assert.equal(pic.sf9005.missing, true);
    // No manifest: every record has its scene.
    const bare = await planCards({ converted: converted(), manifest: {}, photoDir });
    assert.ok(bare.every((a) => a.picture.type === 'scene'));
  });

  test('builds every card, loads its rows, draws only changed cards again, and passes the deploy check', async () => {
    const data = join(tmp, 'data');
    cpSync(FIXTURES, data, { recursive: true });
    const out = join(tmp, 'out');
    const sqlPath = join(tmp, 'cards.sql');
    const first = await buildCards({ dataDir: data, photoDir, out, sqlPath, stockDir: join(tmp, 'no-stock'), now: NOW, threads: 2 });
    assert.deepEqual(first.errors, []);
    // sf9001: 2, sf9002: 1, sf9003: 1, sf9004: 2 (sat, sun), sf9005: 1, sf9006: 1.
    assert.equal(first.cards, 8);
    assert.equal(first.drawn, 8);
    const dir = join(out, 'cards', 'a');
    const files = readdirSync(dir).sort();
    assert.equal(files.length, 8);
    assert.ok(files.some((f) => /^sf9001-20261219t1800z-[0-9a-f]{8}\.jpg$/.test(f)));
    assert.ok(files.some((f) => /^sf9004-sat-[0-9a-f]{8}\.jpg$/.test(f)));
    for (const f of files) {
      const bytes = readFileSync(join(dir, f));
      assert.ok(bytes.length < 150 * 1024, `${f} is ${bytes.length} bytes`);
      const meta = await sharp(bytes).metadata();
      assert.deepEqual([meta.format, meta.width, meta.height], ['jpeg', 1080, 1080], f);
    }
    assert.match(readFileSync(join(out, '_headers'), 'utf8'), /Cache-Control: public, max-age=31536000, immutable/);
    assert.deepEqual(checkCards({ assetsDir: out, sqlPath }).problems, []);

    // The rows load after the activities, and the Worker's read finds a session's card and a weekday's card.
    if (sqliteAvailable) {
      const { buildLoadSql } = await import('../scripts/build-load-sql.mjs');
      const d1 = new FakeD1();
      d1.db.exec(buildLoadSql({ dataDir: data, now: NOW }).sql);
      d1.db.exec(readFileSync(sqlPath, 'utf8'));
      d1.db.exec(readFileSync(sqlPath, 'utf8'));
      assert.equal(d1.count('cards'), 8);
      const id = (p) => d1.rows('SELECT id FROM activities WHERE public_id = ?', p)[0].id;
      const session = await readSessionCard(d1, id('sf9001'), ['2026-12-19T18:00:00Z']);
      assert.match(session.path, /^\/cards\/a\/sf9001-20261219t1800z-[0-9a-f]{8}\.jpg$/);
      assert.deepEqual(JSON.parse(session.facts), { hook: 'A beginner class at the wheel.', where: 'Test Hall', when: 'Sat Dec 19 · 10am', cost: 'From $70', time: '2 hours' });
      const weekday = await readSessionCard(d1, id('sf9004'), ['sun', 'any']);
      assert.match(weekday.path, /^\/cards\/a\/sf9004-sun-/);
      assert.equal(await readSessionCard(d1, id('sf9004'), ['mon', 'any']), null);
      // sf9005 lists no price and no length: the card and its stored words leave both out.
      const unknown = JSON.parse((await readSessionCard(d1, id('sf9005'), ['2026-12-22T02:00:00Z'])).facts);
      assert.equal(unknown.cost, '');
      assert.equal(unknown.time, '');
    }

    // A second build draws nothing.
    const second = await buildCards({ dataDir: data, photoDir, out, sqlPath, stockDir: join(tmp, 'no-stock'), now: NOW, threads: 2 });
    assert.equal(second.drawn, 0);
    assert.equal(second.removed, 0);
    assert.deepEqual(readdirSync(dir).sort(), files);

    // A new price changes sf9004's two cards only: they are drawn again under new names, and the old files go.
    const recordsPath = join(data, 'sf-records.json');
    const records = JSON.parse(readFileSync(recordsPath, 'utf8'));
    records.records.find((r) => r.id === 'sf9004').price.amount = 30;
    writeFileSync(recordsPath, JSON.stringify(records));
    const third = await buildCards({ dataDir: data, photoDir, out, sqlPath, stockDir: join(tmp, 'no-stock'), now: NOW, threads: 2 });
    assert.equal(third.drawn, 2);
    assert.equal(third.removed, 2);
    const now = readdirSync(dir).sort();
    assert.equal(now.length, 8);
    assert.deepEqual(now.filter((f) => !f.startsWith('sf9004-')), files.filter((f) => !f.startsWith('sf9004-')));
    assert.ok(now.filter((f) => f.startsWith('sf9004-')).every((f) => !files.includes(f)));
    assert.deepEqual(checkCards({ assetsDir: out, sqlPath }).problems, []);
  });

  test('the load file deletes the rows of cards the plan no longer has', () => {
    const plan = [{ publicId: 'sf9004', cards: [{ sessionKey: 'sat', fileName: 'sf9004-sat-0123abcd.jpg', hash: '0123abcd', bytes: 1000, facts: { hook: 'h', where: 'w', when: 'Sat', cost: '$1', time: '1 hour' } }] }];
    const { sql, rows, bytes } = cardsSql(plan);
    assert.equal(rows, 1);
    assert.equal(bytes, 1000);
    assert.match(sql, /DELETE FROM cards WHERE activity_id = \(SELECT id FROM activities WHERE public_id = 'sf9004'\) AND session_key NOT IN \('sat'\);/);
    assert.match(sql, /DELETE FROM cards WHERE activity_id NOT IN \(SELECT id FROM activities WHERE public_id IN \('sf9004'\)\);/);
  });
});

describe('the deploy check', () => {
  // A cards folder and load file with the given files and rows.
  function setup(files, rows) {
    const dir = mkdtempSync(join(tmpdir(), 'whim-deploy-'));
    const cards = join(dir, 'assets', 'cards', 'a');
    mkdirSync(cards, { recursive: true });
    for (const f of files) writeFileSync(join(cards, f), 'jpeg');
    const plan = [{ publicId: 'sf9004', cards: rows.map((f, i) => ({ sessionKey: ['sat', 'sun', 'any'][i], fileName: f, hash: f.slice(-12, -4), bytes: 4, facts: { hook: '', where: '', when: '', cost: '', time: '' } })) }];
    const sqlPath = join(dir, 'cards.sql');
    writeFileSync(sqlPath, cardsSql(plan).sql);
    return { dir, assetsDir: join(dir, 'assets'), sqlPath };
  }
  const A = 'sf9004-sat-0123abcd.jpg';
  const B = 'sf9004-sun-89abcdef.jpg';

  test('passes when every row has its file and the counts agree', () => {
    const s = setup([A, B], [A, B]);
    assert.deepEqual(checkCards(s), { ok: true, files: 2, rows: 2, problems: [] });
    rmSync(s.dir, { recursive: true, force: true });
  });

  test('refuses when the number of files differs from the rows, and the script exits with an error', () => {
    const s = setup([A], [A, B]);
    const r = checkCards(s);
    assert.equal(r.ok, false);
    assert.equal(r.files, 1);
    assert.equal(r.rows, 2);
    assert.ok(r.problems.some((p) => p.includes('1 card files and the load file has 2 rows')));
    const run = spawnSync(process.execPath, [DEPLOY, '--check', '--assets', s.assetsDir, '--sql', s.sqlPath], { encoding: 'utf8' });
    assert.equal(run.status, 1);
    assert.match(run.stderr, /Deploy refused/);
    rmSync(s.dir, { recursive: true, force: true });
  });

  test('refuses a folder with no cards, and a row whose file is missing', () => {
    const empty = setup([], []);
    assert.equal(checkCards(empty).ok, false);
    const noSql = checkCards({ assetsDir: empty.assetsDir, sqlPath: join(empty.dir, 'none.sql') });
    assert.equal(noSql.ok, false);
    assert.ok(noSql.problems.some((p) => p.includes('does not exist')));
    rmSync(empty.dir, { recursive: true, force: true });
    const swapped = setup([A, 'sf9004-sun-ffffffff.jpg'], [A, B]);
    const r = checkCards(swapped);
    assert.equal(r.ok, false);
    assert.ok(r.problems.some((p) => p.includes('name a file that is not in the folder')));
    const ok = spawnSync(process.execPath, [DEPLOY, '--check', '--assets', swapped.assetsDir, '--sql', swapped.sqlPath], { encoding: 'utf8' });
    assert.equal(ok.status, 1);
    rmSync(swapped.dir, { recursive: true, force: true });
    assert.equal(existsSync(swapped.dir), false);
  });
});

describe('scene cards', () => {
  // The mean colour of a part of a card.
  const mean = async (jpeg, left, top, width, height) =>
    (await sharp(await sharp(jpeg).extract({ left, top, width, height }).toBuffer()).stats()).channels.map((c) => Math.round(c.mean));
  const near = (a, b, by = 6) => a.every((v, i) => Math.abs(v - b[i]) <= by);

  test('a stock photo takes the drawing\'s place with its credit, and a card is drawn again only when its parts change', async () => {
    const stock = join(tmp, 'stock');
    const out = join(tmp, 'scenes-out');
    mkdirSync(stock);
    const card = (key) => join(out, SCENES_SUBDIR, `${key}.jpg`);
    assert.equal(await buildSceneCards(out, join(tmp, 'no-stock')), 30);
    const drawing = readFileSync(card('museum'));
    const other = readFileSync(card('gig'));

    const photo = join(stock, 'museum.jpg');
    await sharp({ create: { width: 1600, height: 900, channels: 3, background: '#a03020' } }).jpeg().toFile(photo);
    writeFileSync(join(stock, 'credits.json'), JSON.stringify({ museum: 'Stock photo: A Name, CC0' }));
    // Times are minutes before a moment two hours after both now and the scene drawings, whose file a fresh checkout
    // has just written. Every file made an hour before it, and every card half an hour before it, so nothing is due.
    const scenesFile = fileURLToPath(new URL('../../planning/design/scenes/scenes.js', import.meta.url));
    const base = Math.max(Date.now(), statSync(scenesFile).mtimeMs) + 120 * 60000;
    const age = (path, minutes) => utimesSync(path, new Date(base - minutes * 60000), new Date(base - minutes * 60000));
    const settle = () => {
      for (const p of [photo, join(stock, 'credits.json'), stock]) age(p, 60);
      for (const f of readdirSync(join(out, SCENES_SUBDIR))) age(join(out, SCENES_SUBDIR, f), 30);
    };
    assert.equal(await buildSceneCards(out, stock), 30, 'the photo folder is new');
    const made = readFileSync(card('museum'));
    assert.notDeepEqual(made, drawing);
    assert.deepEqual(readFileSync(card('gig')), other, 'a scene with no photo keeps its drawing');
    const meta = await sharp(made).metadata();
    assert.deepEqual([meta.width, meta.height, meta.format], [1080, 1080, 'jpeg']);
    assert.ok(near(await mean(made, 100, 500, 880, 400), [160, 48, 32]), 'the photo fills the square, also below a card\'s picture');
    assert.ok(near(await mean(made, 400, 52, 100, 6), [255, 255, 255]), 'the label is on top');
    const plain = await renderScenePhoto(photo, '');
    assert.ok(near(await mean(plain, 700, 1040, 360, 30), [160, 48, 32]));
    assert.ok(!near(await mean(made, 700, 1040, 360, 30), [160, 48, 32]), 'the credit is at the bottom right');
    assert.ok(near(await mean(made, 700, 426, 360, 44), [160, 48, 32]), 'and nowhere else');

    settle();
    assert.equal(await buildSceneCards(out, stock), 0);
    age(photo, 10);
    assert.equal(await buildSceneCards(out, stock), 1, 'a new photo');
    settle();
    age(join(stock, 'credits.json'), 10);
    assert.equal(await buildSceneCards(out, stock), 30, 'new credits');
    settle();
    rmSync(photo);
    age(stock, 10);
    await buildSceneCards(out, stock);
    assert.deepEqual(readFileSync(card('museum')), drawing, 'without its photo the scene is drawn again');
  });

  test('a photo full of detail still gives a scene card under 200 KB', async () => {
    const file = join(tmp, 'noise.jpg');
    await sharp({ create: { width: 1080, height: 1080, channels: 3, background: '#808080', noise: { type: 'gaussian', mean: 128, sigma: 40 } } }).jpeg({ quality: 95 }).toFile(file);
    const jpeg = await renderScenePhoto(file, 'Stock photo: A Name, CC0');
    assert.ok(jpeg.length <= SCENE_MAX_BYTES, `${jpeg.length} bytes`);
  });
});

describe('the deploy check for the collector\'s parts', () => {
  test('refuses with fewer than 30 scene cards or the placeholder CARDS id, and passes with both', async () => {
    const { checkCollectorParts, CARDS_PLACEHOLDER, SCENE_COUNT } = await import('../scripts/deploy.mjs');
    const { mkdtempSync, mkdirSync, writeFileSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const { join } = await import('node:path');
    const dir = mkdtempSync(join(tmpdir(), 'whim-collector-parts-'));
    const wrangler = join(dir, 'wrangler.jsonc');
    writeFileSync(wrangler, `{ "kv_namespaces": [{ "binding": "CARDS", "id": "${CARDS_PLACEHOLDER}" }] }`);
    assert.equal(checkCollectorParts({ assetsDir: dir, wranglerPath: wrangler }).length, 2);
    mkdirSync(join(dir, 'cards', 's'), { recursive: true });
    for (let i = 0; i < SCENE_COUNT; i++) writeFileSync(join(dir, 'cards', 's', `s${i}.jpg`), 'x');
    writeFileSync(wrangler, '{ "kv_namespaces": [{ "binding": "CARDS", "id": "0123456789abcdef0123456789abcdef" }] }');
    assert.deepEqual(checkCollectorParts({ assetsDir: dir, wranglerPath: wrangler }), []);
  });
});
