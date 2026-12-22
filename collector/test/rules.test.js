// The plain-code rules: merge, kind and keep-or-skip, the text rules, the run check, San Francisco time, and the
// quote check of extraction.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sqliteAvailable } from '../../worker/test/support/fake-d1.js';
import { closeTitles, findMerge, medianMark, sameVenue } from '../src/facts.js';
import { keepOrSkip, kindByRule } from '../src/kind.js';
import { banned, textProblems } from '../src/model.js';
import { judge } from '../src/runs.js';
import { localToUtcMs, localParts, offsetMinutes, priceCents } from '../src/util.js';
import { extract } from '../src/extract.js';
import { emptyItem, isNotice, sessionAt, tidyItems } from '../src/parse/common.js';
import { SOURCE_BY_ID } from '../src/sources.js';
import { Db } from '../src/db.js';
import { FakeD1 } from './support.js';

test('merge: same venue and close titles merge; a different title at the same time stays apart', () => {
  assert.ok(sameVenue({ name: "Rosie's 512 Club" }, { name: "Rosie's 512" }));
  assert.ok(sameVenue({ name: 'The Lantern Room' }, { name: 'Lantern Room' }));
  assert.ok(sameVenue({ name: 'A', lat: 37.7701, lon: -122.4101 }, { name: 'B', lat: 37.7705, lon: -122.4105 }));
  assert.equal(sameVenue({ name: 'Lantern Room' }, { name: 'Copper Hall' }), false);
  assert.ok(closeTitles('The Paper Lanterns, Quiet Harbor', 'The Paper Lanterns with Quiet Harbor'));
  assert.ok(closeTitles('Example Goth Night', 'Example Goth Night'));
  assert.equal(closeTitles('Example Goth Night', 'Example Mashup Party'), false);
  // A one-word title inside another is not enough on its own.
  assert.equal(closeTitles('Jazz', 'Jazz Brunch with the Quartet'), false);
});

test('merge: finds the stored activity with the same venue and a start within 15 minutes', { skip: !sqliteAvailable }, async () => {
  const d1 = new FakeD1();
  d1.db.exec(`INSERT INTO activities (id, public_id, city, title, place_name, currency, link, latitude, longitude)
              VALUES (7, 'sf9999', 'san_francisco', 'The Paper Lanterns, Quiet Harbor', 'Rosie''s 512 Club', 'USD', 'x', 37.8, -122.41)`);
  d1.db.exec(`INSERT INTO sessions (activity_id, starts_at) VALUES (7, '2026-12-14T04:00:00Z')`);
  const db = new Db(d1);
  const record = (title, start) => ({ title, place: { name: "Rosie's 512 Club" }, sessions: [{ start, day: null }] });
  assert.equal((await findMerge(db, record('The Paper Lanterns with Quiet Harbor', '2026-12-14T04:10:00Z')))?.id, 7);
  assert.equal(await findMerge(db, record('The Paper Lanterns with Quiet Harbor', '2026-12-14T04:30:00Z')), null, 'over 15 minutes apart');
  assert.equal(await findMerge(db, record('Holiday Drag Brunch', '2026-12-14T04:00:00Z')), null, 'unsure pairs stay apart');
});

test('kind and keep-or-skip by rule', () => {
  assert.equal(kindByRule({ kind: 'film' }), 'film');
  assert.equal(kindByRule({ category: 'Hands-on Horticulture', title: 'Garden walk in the park' }), 'outdoors');
  assert.equal(kindByRule({ category: null, title: 'Trivia night' }), 'social_and_games');
  assert.equal(kindByRule({ category: null, title: 'Untitled gathering' }), null);
  assert.equal(keepOrSkip({ title: 'Board of Supervisors meeting' }).decision, 'skip');
  assert.equal(keepOrSkip({ title: 'Toddler storytime', category: 'Babies' }).decision, 'skip');
  assert.equal(keepOrSkip({ title: 'Members mixer', approval: true }).decision, 'skip');
  assert.equal(keepOrSkip({ title: 'Some band', kind: 'live_shows' }).decision, 'keep');
  assert.equal(keepOrSkip({ title: 'Untitled gathering' }).decision, 'unsure');
});

test('an age range that ends under 18 is a children-only programme', () => {
  const children = [
    'FREE BASKETBALL SESSION: FRIDAY:(7-9yrs old) : 6.00-7.00pm @WGGS',
    'FREE BASKETBALL SESSION: SUNDAY: INTERMEDIATE(13-16yrs) : 11.45am-12.45pm',
    'FREE BASKETBALL SESSION :SATURDAY: BEGINNERS (10-15yrs)11.00-12.00pm @RMS',
    'Drama club, ages 5-11', 'Art club for children aged 7 to 9', 'Coding camp 8–12 years', 'Swim school 7-9 year olds',
    'Chess for 9-13 y/o', 'Ages: 5 - 12 dance', 'Forest school (6-10 years of age)', 'Age 3-5 Ballet',
    'Kids aged 8-11 football', 'Children aged 7-11 years: coding club', 'Aged 4-11 Holiday Camp', 'Holiday camp aged 4-11 years old',
    'Swim lessons aged 5-11yrs', 'Football, aged 8-11 years', 'Teenagers aged 13-17 drama', 'Youth club (aged 11-16)',
    'Ham radio club aged 10-16 years', 'Rum Kidz Club aged 8-11 years', 'Port and Starboard sailing aged 8-12 years',
    'Steak night; kids aged 8-11 years welcome',
  ];
  const adults = [
    'SF SPEED DATING | Singles Ages 25-39', 'Singles Boules Night Social | Ages 25 to 38',
    'FREE BASKETBALL SESSION: SUNDAY: ADVANCED(16+ ) : 12.45am-1.45pm', 'Ages 16-99 chess night', 'Youth and adult choir 14-18 years',
    'All ages 6-9pm', 'All Ages 12-4 open day', 'Open mic 6.00-7.00pm', 'Quiz night 7-9pm', 'Pottery course 1/6-1/27', '3-5 mile run',
    'Celebrating 5-10 years of jazz', 'Cheese tasting: Comté aged 12-16 months', 'Steak dinner, dry aged 5-7 weeks',
    'Whisky masterclass: malts aged 10-15 years', 'Age 12-4pm open day', 'Beer tasting: barrel aged 2-4 years',
    'Tequila tasting: añejos aged 1-3 years',
  ];
  for (const title of children) assert.deepEqual(keepOrSkip({ title }), { decision: 'skip', why: 'a children-only programme' }, title);
  assert.deepEqual(adults.filter((title) => keepOrSkip({ title }).decision === 'skip'), []);
});

test('a recovery meeting is a support group, and recovery as a subject is not', () => {
  for (const title of ['Meditation in Recovery, CC weekly meeting, Online/Onsite', 'Meditation in Recovery Half-Day: Deep Diving the 11th Step, CC 1/10',
    'Working the 3rd Step']) assert.deepEqual(keepOrSkip({ title }), { decision: 'skip', why: 'a support group' }, title);
  for (const title of ['Kintsugi and Art Recovery Workshop', 'Recovery Yoga', 'Texas 2 Step dance class']) assert.notEqual(keepOrSkip({ title }).decision, 'skip', title);
});

test('the text rules match rewrite.py check', () => {
  assert.deepEqual(banned('A calm walk with no music on Friday at 7pm for $10.'), [
    'has a negation (no)', 'has a day name (friday)', 'has a clock time (7pm)', 'has a price ($1)',
  ]);
  assert.deepEqual(banned('Feel free to join. Hands-free fun for all ages.'), ['has an age rule (all ages)']);
  assert.deepEqual(banned('You may join in March.'), ['has a month name (march)']);
  assert.deepEqual(banned('March in the parade.'), []);
  assert.deepEqual(banned('Get tickets — RSVP now'), ['has a booking word (rsvp, tickets)', 'has a dash (—)']);
  const ok = {
    description: 'A band plays. People listen.',
    rewrite: Array(50).fill('word').join(' '),
    profile: Array(40).fill('word').join(' '),
  };
  assert.deepEqual(textProblems(ok), []);
  assert.deepEqual(textProblems({ ...ok, profile: 'Too short.' }), ['profile has 2 words, needs 30 to 60']);
});

test('the run check fails an empty run, a run with few filled items and a sharp drop', () => {
  const src = SOURCE_BY_ID.get('foopee');
  assert.equal(judge(src, { item_count: 0, filled_count: 0 }, null).passed, false);
  assert.equal(judge(src, { item_count: 100, filled_count: 40 }, null).passed, false);
  assert.equal(judge(src, { item_count: 100, filled_count: 90 }, 400).passed, false);
  assert.equal(judge(src, { item_count: 300, filled_count: 290 }, 400).passed, true);
  // Eventbrite needs a price on 40% of its items.
  assert.equal(judge(SOURCE_BY_ID.get('eventbrite'), { item_count: 100, filled_count: 45 }, null).passed, true);
});

test('San Francisco and London time by arithmetic agree with Intl over two years', () => {
  for (const zone of ['America/Los_Angeles', 'Europe/London']) {
    const fmt = new Intl.DateTimeFormat('en-US', { timeZone: zone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric' });
    for (let ms = Date.UTC(2026, 0, 1); ms < Date.UTC(2028, 0, 1); ms += 3600000 * 7 + 60000 * 13) {
      const p = Object.fromEntries(fmt.formatToParts(new Date(ms)).filter((x) => x.type !== 'literal').map((x) => [x.type, Number(x.value)]));
      const parts = zone === 'America/Los_Angeles' ? localParts(ms) : localParts(ms, zone);
      assert.deepEqual(parts, { year: p.year, month: p.month, day: p.day, hour: p.hour, minute: p.minute }, `${zone} ${new Date(ms).toISOString()}`);
    }
  }
  assert.equal(new Date(localToUtcMs(2026, 12, 13, 20, 0)).toISOString(), '2026-12-14T04:00:00.000Z');
  assert.equal(new Date(localToUtcMs(2027, 7, 4, 21, 30)).toISOString(), '2027-07-05T04:30:00.000Z');
  assert.ok(Number.isNaN(localToUtcMs(2027, 3, 14, 2, 30)), 'the spring-forward hour does not exist');
  assert.equal(offsetMinutes(Date.UTC(2027, 6, 1)), -420);
  assert.equal(priceCents('$12.50 adv / $15 door'), 1250);
  assert.equal(priceCents('Free'), 0);
  assert.equal(priceCents('donation'), null);
});

test('extraction keeps a fact only when its quote is on the page', () => {
  const item = emptyItem();
  item.key = 'k';
  item.title = 'Real Show';
  item.place.name = 'Venue';
  item.sessions.push(sessionAt(Date.parse('2026-12-20T04:00:00Z')));
  item.price = { cents: 1500, text: '$15' };
  item.quotes = { title: 'Real Show', time: '8pm', price: '$15' };
  const source = SOURCE_BY_ID.get('foopee');
  const page = '<li>Real Show at Venue 8pm $15</li>';
  const ok = extract(item, { source, pageUrl: 'http://x/', body: page, nowMs: 0 }).record;
  assert.equal(ok.price.cents, 1500);
  assert.deepEqual(Object.keys(ok.evidence.facts).sort(), ['price', 'time', 'title']);
  const noPrice = extract(item, { source, pageUrl: 'http://x/', body: '<li>Real Show at Venue 8pm</li>', nowMs: 0 }).record;
  assert.equal(noPrice.price, null);
  assert.equal(noPrice.evidence.empty.price, 'read_failed');
  assert.match(extract({ ...item, quotes: { title: 'Invented' }, title: 'Invented' }, { source, pageUrl: 'http://x/', body: page, nowMs: 0 }).dropped, /title/);
});

test('the venue median of sentiment marks', () => {
  assert.equal(medianMark([{ m: 4, n: 50 }, { m: 3, n: 21 }]), 4);
  assert.equal(medianMark([{ m: 2, n: 1 }, { m: 5, n: 1 }]), 2);
  assert.equal(medianMark([]), null);
});

test('texts asked in parts join into one paragraph in the brief order', async () => {
  const { joinParts } = await import('../src/model.js');
  assert.equal(joinParts({ do: 'You listen', effort: 'Low effort.', social: 'With others', setting: 'Indoors', mood: 'Lively!' }, ['do', 'effort', 'social', 'setting', 'mood']),
    'You listen. Low effort. With others. Indoors. Lively!');
  assert.equal(joinParts({ do: 'x' }, ['do', 'effort']), null);
});

test('a closing notice or a private hire is left out, and a real title with the same words stays', () => {
  const notices = ['CHRISTMAS EVE, CHRISTMAS DAY & BOXING DAY', 'Closed for a Private Event', 'CLOSED', "We're closed until 4 January",
    'No Dharma Talk (Temple Closed)', 'Private Party', 'Private Event!', 'Christmas closure', 'Holiday Hours', 'Christmas Opening Times',
    'Sunday 10:00am No Dharma Talk 12/27', 'Wednesday 7:30 pm: No Dharma Talk 12/31', 'Thursday Drop-in Practice Session, not meeting 12/24'];
  const real = ['Boxing Day Rave', 'Private Peaceful', "New Year's Eve", 'Christmas Eve Carols', 'Closed Doors', 'Private View: New Prints',
    "Christmas Day Swim", 'Closure', 'The Enclosed Garden', 'Private Lives', 'Closed Captions Film Club', "No Man's Land",
    'No Talk, All Action Improv', 'Not Meeting Expectations: A Comedy Hour', 'Dharma Talk 12/27'];
  assert.deepEqual(notices.filter((t) => !isNotice(t)), []);
  assert.deepEqual(real.filter(isNotice), []);
  const items = [notices[0], real[0]].map((title) => ({ ...emptyItem(), title }));
  assert.deepEqual(tidyItems(items, null).map((i) => i.title), ['Boxing Day Rave']);
});
