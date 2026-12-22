// The San Francisco venue sources added on 18 December 2026: the five venues on one ticketing plugin (tmlist and
// tmevent), the Castro and Bill Graham Civic (ape), the Roxie (roxie), Great American Music Hall (seetickets) and
// Biscuits and Blues (links, then jsonld). Each parser reads a small made-up page that keeps the structure of the
// venue's real page; the venues, shows and links are invented. Each test checks the title, time, place and link,
// and that the quote check of extract.js keeps those facts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PARSERS } from '../src/parse/index.js';
import { SOURCES, SOURCE_BY_ID } from '../src/sources.js';
import { extract } from '../src/extract.js';
import { areaByKey, inArea } from '../src/areas.js';
import { kindByRule } from '../src/kind.js';
import { pauseFor, siteOf } from '../src/fetch-rules.js';

const NOW = Date.parse('2026-12-18T22:00:00Z');
const page = (name) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const run = (parser, sourceId, name, url, step = 'list', source = SOURCE_BY_ID.get(sourceId)) =>
  PARSERS[parser](page(name), { url, nowMs: NOW, source, context: null, step });
// The record the quote check keeps for an item: title and time must survive it.
const kept = (sourceId, name, url, item) => {
  const got = extract(item, { source: SOURCE_BY_ID.get(sourceId), pageUrl: url, body: page(name), nowMs: NOW });
  assert.ok(got.record, `${item.title}: ${got.dropped}`);
  assert.ok(got.record.evidence.facts.title && got.record.evidence.facts.time, `${item.title} keeps its title and time quotes`);
  return got.record;
};

const NEW_IDS = ['independent', 'augusthall', 'brickandmortar', 'neckofthewoods', 'bimbos', 'castro', 'billgrahamcivic', 'roxie', 'gamh', 'biscuitsandblues'];

test('register: each new venue is a San Francisco source with a parser, a start page and a venue inside the city', () => {
  const area = areaByKey('san_francisco');
  for (const id of NEW_IDS) {
    const s = SOURCE_BY_ID.get(id);
    assert.ok(s, id);
    assert.equal(s.city, 'san_francisco');
    assert.ok(PARSERS[s.parser], `${id} parser`);
    if (s.itemParser) assert.ok(PARSERS[s.itemParser], `${id} item parser`);
    const [first] = s.start(NOW, area);
    assert.match(first.url, /^https:\/\//);
    if (s.defaultPlace) assert.ok(inArea(s.defaultPlace, area), `${id} venue address is in San Francisco`);
    assert.ok(s.every >= 7, `${id} runs weekly or less often`);
  }
  assert.equal(new Set(SOURCES.map((s) => s.id)).size, SOURCES.length, 'ids are unique');
});

test('fetch rules: the ticketing-plugin venues keep the 10 second pause their robots.txt asks for', () => {
  for (const id of ['independent', 'augusthall', 'brickandmortar', 'neckofthewoods', 'bimbos']) {
    const host = new URL(SOURCE_BY_ID.get(id).start(NOW, areaByKey('san_francisco'))[0].url).host;
    assert.equal(pauseFor(siteOf(host), null), 10000, id);
  }
});

test('ticketing plugin: a list page gives the venue\'s own event pages and the next list page', () => {
  const url = 'https://www.augusthallsf.com/';
  const { items, pages } = run('tmlist', 'augusthall', 'tmevent-list.html', url);
  assert.equal(items.length, 0);
  assert.deepEqual(pages.map((p) => `${p.step} ${p.url}`), [
    'item https://www.augusthallsf.com/tm-event/example-band/',
    'item https://www.augusthallsf.com/tm-event/example-comedy-night-2/',
    'item https://www.augusthallsf.com/tm-event/example-late-set/',
    'list https://www.augusthallsf.com/page/2/',
  ]);
  // The list stops at the source's last page.
  const last = run('tmlist', 'augusthall', 'tmevent-list.html', 'https://www.augusthallsf.com/page/2/', 'list', { ...SOURCE_BY_ID.get('augusthall'), maxPages: 2 });
  assert.ok(last.pages.every((p) => p.step === 'item'));
});

test('ticketing plugin: an event page with a Google Calendar link gives title, time, place, price and age', () => {
  const url = 'https://www.augusthallsf.com/tm-event/example-band/';
  const { items } = run('tmevent', 'augusthall', 'tmevent-gcal.html', url, 'item');
  assert.equal(items.length, 1);
  const [it] = items;
  assert.equal(it.title, 'Example Band & Friends');
  assert.equal(it.link, url);
  // 8:00 pm on 11 February 2027 in San Francisco (winter time, UTC-8).
  assert.deepEqual(it.sessions, [{ start: '2027-02-12T04:00:00Z', day: null, end: null, status: 'live' }]);
  assert.equal(it.place.name, 'August Hall');
  assert.equal(it.place.address, '420 Mason St, San Francisco, California');
  assert.deepEqual(it.price, { cents: 2850, text: '$28.50' });
  assert.equal(it.minAge, 18);
  assert.equal(it.description, 'Doors at 7. Bring a photo ID.');
  assert.equal(it.photo, 'https://example.com/band.jpg');
  const record = kept('augusthall', 'tmevent-gcal.html', url, it);
  assert.ok(record.evidence.facts.price && record.evidence.facts.place);
});

test('ticketing plugin: an event page with no name element gives nothing, and a bad location falls back to the venue', () => {
  const url = 'https://www.augusthallsf.com/tm-event/example-band/';
  const parse = (body) => PARSERS.tmevent(body, { url, nowMs: NOW, source: SOURCE_BY_ID.get('augusthall'), context: null, step: 'item' }).items;
  const noName = page('tmevent-gcal.html').replace(/<div class="tw-name[^>]*>[^<]*<\/div>/, '');
  assert.deepEqual(parse(noName), []);
  const badLocation = page('tmevent-gcal.html').replace('location=420+Mason+St', 'location=100%+Mason+St');
  const [it] = parse(badLocation);
  assert.equal(it.title, 'Example Band & Friends');
  assert.equal(it.place.address, SOURCE_BY_ID.get('augusthall').defaultPlace.address);
  assert.equal(it.quotes.place, null);
});

test('ticketing plugin: the event block is read, not the widget of other events before it, and sold out shows', () => {
  const url = 'https://www.neckofthewoodssf.com/tm-event/example-night-1/';
  const { items } = run('tmevent', 'neckofthewoods', 'tmevent-widget.html', url, 'item');
  assert.equal(items.length, 1);
  const [it] = items;
  assert.equal(it.title, 'Example Night (Night 1)');
  assert.equal(it.sessions[0].start, '2026-12-19T03:00:00Z');
  assert.equal(it.sessions[0].status, 'sold_out');
  assert.deepEqual(it.price, { cents: 1900, text: '$19.00' });
  assert.equal(it.place.name, 'Neck of the Woods');
  assert.equal(it.place.address, '406 Clement St, San Francisco, CA');
  kept('neckofthewoods', 'tmevent-widget.html', url, it);
});

test('ticketing plugin: a page with no Google Calendar link gives its time from the day and clock spans', () => {
  const url = 'https://bimbos365club.com/tm-event/example-duo/';
  const { items } = run('tmevent', 'bimbos', 'tmevent-spans.html', url, 'item');
  assert.equal(items.length, 1);
  const [it] = items;
  assert.equal(it.title, 'Example Duo, Sample Singer');
  // "Mon | Feb 1" names no year: 1 February is a Monday in 2027, so 8 pm local is 04:00 UTC on the 2nd.
  assert.equal(it.sessions[0].start, '2027-02-02T04:00:00Z');
  assert.equal(it.minAge, 0);
  assert.equal(it.place.name, "Bimbo's 365 Club");
  assert.equal(it.place.address, '1025 Columbus Ave, San Francisco, CA 94133');
  kept('bimbos', 'tmevent-spans.html', url, it);
});

test('ticketing plugin: a show moved to another room is left out, and a page with no event block gives nothing', () => {
  assert.deepEqual(run('tmevent', 'independent', 'tmevent-moved.html', 'https://www.theindependentsf.com/tm-event/example-act/', 'item').items, []);
  assert.deepEqual(run('tmevent', 'independent', 'tmevent-list.html', 'https://www.theindependentsf.com/tm-event/x/', 'item').items, []);
});

test('Castro and Bill Graham Civic: every card of the home page is a show, once, with its status', () => {
  const url = 'https://thecastro.com/';
  const { items, pages } = run('ape', 'castro', 'ape-castro.html', url);
  assert.equal(pages.length, 0);
  // The featured block and the footer link are not cards; the repeated card counts once; the card with no date is left out.
  assert.deepEqual(items.map((i) => i.title), ['Example Band', 'Example Film – Director’s Cut', 'Example Matinee']);
  const [band, film, matinee] = items;
  assert.equal(band.link, 'https://thecastro.com/events/example-band-261218');
  assert.equal(band.sessions[0].start, '2026-12-19T04:00:00Z');
  assert.equal(band.description, 'Sample Opener');
  assert.equal(band.place.name, 'The Castro Theatre');
  assert.equal(band.place.address, '429 Castro St, San Francisco, CA 94114');
  assert.equal(film.sessions[0].start, '2026-12-22T03:30:00Z');
  assert.equal(film.sessions[0].status, 'sold_out');
  assert.equal(matinee.sessions[0].start, '2027-01-09T20:30:00Z');
  assert.equal(kindByRule(extract(film, { source: SOURCE_BY_ID.get('castro'), pageUrl: url, body: page('ape-castro.html'), nowMs: NOW }).record), 'film');
  assert.equal(kindByRule({ title: band.title, category: band.category }), 'live_shows');
  for (const it of items) kept('castro', 'ape-castro.html', url, it);
  // Bill Graham Civic uses the same cards and its own venue.
  const civic = run('ape', 'billgrahamcivic', 'ape-castro.html', 'https://billgrahamcivic.com/');
  assert.equal(civic.items.length, 3);
  assert.equal(civic.items[0].place.name, 'Bill Graham Civic Auditorium');
});

test('Roxie: the calendar page gives one item for each film with every coming screening, and drops past days and closures', () => {
  const url = 'https://roxie.com/calendar/';
  const { items, pages } = run('roxie', 'roxie', 'roxie-calendar.html', url);
  assert.equal(pages.length, 0);
  assert.deepEqual(items.map((i) => i.title), ['Example Director’s Restoration (4K)', 'Example Late Feature', 'Example Short Film Tour']);
  const [restoration, late, tour] = items;
  assert.equal(restoration.link, 'https://roxie.com/film/example-restoration/');
  assert.deepEqual(restoration.sessions.map((s) => s.start), ['2026-12-20T02:00:00Z', '2026-12-20T21:15:00Z', '2027-01-03T23:40:00Z']);
  assert.equal(late.sessions[0].start, '2026-12-20T06:30:00Z');
  // A later month links the film by its post id; the collector links it and never reads it.
  assert.equal(tour.link, 'https://roxie.com/?post_type=wp_theatre_prod&p=555');
  assert.deepEqual(tour.sessions.map((s) => s.start), ['2027-01-03T03:00:00Z', '2027-01-04T01:00:00Z']);
  assert.equal(restoration.place.name, 'Roxie Theater');
  assert.equal(restoration.place.address, '3117 16th St, San Francisco, CA 94103');
  assert.equal(new Set(items.map((i) => i.key)).size, 3);
  for (const it of items) kept('roxie', 'roxie-calendar.html', url, it);
});

test('Great American Music Hall: the calendar page gives shows with the year read from the weekday', () => {
  const url = 'https://gamh.com/calendar/';
  const { items } = run('seetickets', 'gamh', 'seetickets-gamh.html', url);
  // The three-show pass and the block with no time are left out.
  assert.deepEqual(items.map((i) => i.title), ['Example Holiday Show', 'Example New Year Party']);
  const [show, party] = items;
  assert.equal(show.link, 'https://wl.seetickets.us/event/example-holiday-show/700001?afflky=ExampleHall');
  // Sat Dec 26 is in 2026; Fri Jan 1 is in 2027.
  assert.equal(show.sessions[0].start, '2026-12-27T04:00:00Z');
  assert.equal(party.sessions[0].start, '2027-01-02T06:00:00Z');
  assert.equal(party.sessions[0].status, 'sold_out');
  assert.deepEqual(show.price, { cents: 3400, text: '$34.00-$37.00' });
  assert.equal(show.minAge, 21);
  assert.equal(party.minAge, 0);
  assert.equal(show.category, 'Rock');
  assert.equal(show.description, 'Acoustic matinee with Sample Opener');
  assert.equal(show.place.name, 'Great American Music Hall');
  assert.equal(show.place.address, "859 O'Farrell St, San Francisco, CA 94109");
  for (const it of items) kept('gamh', 'seetickets-gamh.html', url, it);
});

test('Biscuits and Blues: the list gives the show pages that have not passed, and a show page gives the show', () => {
  const { items, pages } = run('links', 'biscuitsandblues', 'biscuits-list.html', 'https://www.biscuitsandblues.com/find-a-show');
  assert.equal(items.length, 0);
  // The past show, the calendar-export link and the category link are left out; today's show stays.
  assert.deepEqual(pages.map((p) => p.url.split('/').pop()), ['20261218exampletonight', '20261226exampletrio', '20270226examplequartet']);
  const url = 'https://www.biscuitsandblues.com/find-a-show/20261226exampletrio';
  const { items: shows } = run('jsonld', 'biscuitsandblues', 'biscuits-show.html', url, 'item');
  assert.equal(shows.length, 1);
  assert.equal(shows[0].title, 'An Example Tribute Night by The Example Players', 'the club name after the dash is dropped');
  assert.equal(shows[0].sessions[0].start, '2026-12-27T02:30:00Z');
  assert.equal(shows[0].place.name, 'Example Blues Club');
  assert.equal(shows[0].link, url);
  kept('biscuitsandblues', 'biscuits-show.html', url, shows[0]);
});

test('the new parsers stay well inside 10 ms of CPU on their test pages', () => {
  const cases = [
    ['tmlist', 'augusthall', 'tmevent-list.html'], ['tmevent', 'augusthall', 'tmevent-gcal.html', 'item'], ['ape', 'castro', 'ape-castro.html'],
    ['roxie', 'roxie', 'roxie-calendar.html'], ['seetickets', 'gamh', 'seetickets-gamh.html'],
  ];
  for (const [p, s, f, step = 'list'] of cases) {
    const body = page(f);
    const ctx = { url: 'https://example.org/', nowMs: NOW, source: SOURCE_BY_ID.get(s), context: null, step };
    PARSERS[p](body, ctx);
    const t0 = process.cpuUsage();
    for (let i = 0; i < 5; i++) PARSERS[p](body, ctx);
    const used = process.cpuUsage(t0);
    const ms = (used.user + used.system) / 1000 / 5;
    assert.ok(ms < 5, `${p} took ${ms.toFixed(2)} ms`);
  }
});
