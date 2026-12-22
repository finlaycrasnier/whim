// Each launch parser on a small made-up page with the structure of its source's real page (the events, venues,
// hosts and links are invented). The tests check what a parser reads from the page, not how.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PARSERS } from '../src/parse/index.js';
import { SOURCE_BY_ID } from '../src/sources.js';

const NOW = Date.parse('2026-12-13T18:00:00Z');
const page = (name) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const run = (parser, sourceId, name, url, step = 'list') =>
  PARSERS[parser](page(name), { url, nowMs: NOW, source: SOURCE_BY_ID.get(sourceId), context: null, step });

test('19hz: keeps dated San Francisco rows with time, place, price, age and genre, and skips weekly rows', () => {
  const { items, pages, total } = run('hz19', '19hz', '19hz.html', 'https://19hz.info/eventlisting_BayArea.php');
  assert.equal(pages.length, 0);
  // 8 dated San Francisco rows; the one with no clock time is left out.
  assert.equal(total, 8);
  assert.equal(items.length, 7);
  for (const it of items) {
    assert.equal(it.place.address, 'San Francisco');
    assert.match(it.sessions[0].start, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:00Z$/);
  }
  assert.ok(!items.some((it) => /Weekly|Tuesday Basement|East Bay|Secret Show/.test(it.title)), 'weekly, Oakland and untimed rows are left out');
  const deep = items.find((it) => it.title === 'Sunday Deep');
  // 10 pm to 2 am: the end is on the next day.
  assert.deepEqual(deep.sessions[0], { start: '2026-12-14T06:00:00Z', day: null, end: '2026-12-14T10:00:00Z', status: 'live' });
  assert.deepEqual(deep.price, { cents: 2000, text: '$20' });
  assert.equal(deep.minAge, 21);
  // A run over several days keeps its start and drops the end on another day.
  const weekender = items.find((it) => it.title === 'Example Winter Weekender');
  assert.equal(weekender.sessions[0].start, '2026-12-11T23:00:00Z');
  assert.equal(weekender.sessions[0].end, null);
  assert.equal(weekender.link, 'https://example.com/e/winter-weekender?utm_source=example&ref=listing');
  assert.equal(items.find((it) => it.title === 'Bass Practice').minAge, 0, 'all ages');
  assert.equal(items.find((it) => it.title === 'Garage Night').minAge, 18, 'a row left unclosed is still read');
  assert.deepEqual(items.find((it) => it.title === 'Coffee & Records').price.cents, 0);
  // A title with no link, and a price with no age.
  const ambient = items.find((it) => it.title === 'Ambient Evening');
  assert.equal(ambient.link, null);
  assert.equal(ambient.minAge, null);
  assert.equal(ambient.genre, 'ambient');
  for (const it of items) if (it.sessions[0].end) assert.ok(it.sessions[0].end > it.sessions[0].start);
});

test('foopee: the index gives the week pages, and a week page gives San Francisco shows with doors/show times', () => {
  const index = run('foopee', 'foopee', 'foopee-index.html', 'http://www.foopee.com/punk/the-list/');
  assert.equal(index.items.length, 0);
  assert.deepEqual(index.pages.map((p) => p.url.split('/').pop()), ['by-date.0.html', 'by-date.1.html', 'by-date.2.html', 'by-date.4.html']);
  const week = run('foopee', 'foopee', 'foopee-week.html', 'http://www.foopee.com/punk/the-list/by-date.0.html');
  // 6 San Francisco shows with a time; Oakland, Berkeley and the show with no time are left out.
  assert.equal(week.items.length, 6);
  const first = week.items.find((it) => it.act === 'The Paper Lanterns');
  assert.equal(first.title, 'The Paper Lanterns, Quiet Harbor');
  assert.equal(first.place.name, 'Example Hall');
  // 8 pm on Sunday 13 December in San Francisco.
  assert.equal(first.sessions[0].start, '2026-12-14T04:00:00Z');
  assert.deepEqual(first.price, { cents: 4121, text: '$41.21' });
  assert.equal(first.minAge, 21);
  assert.ok(week.items.every((it) => !/Oakland|Berkeley|Example Room$/.test(it.place.name) || it.act === 'Copper Wires'));
  assert.ok(!week.items.some((it) => it.act === 'No Time Yet'));
  // "9pm til 2am" ends on the next day, and "free" is a price of 0.
  const late = week.items.find((it) => it.act === 'Morning Signal');
  assert.deepEqual([late.sessions[0].start, late.sessions[0].end], ['2026-12-18T05:00:00Z', '2026-12-18T10:00:00Z']);
  assert.deepEqual(late.price, { cents: 0, text: 'free' });
  // "$71 ($104 seated)": the first amount counts.
  assert.equal(week.items.find((it) => it.act === 'Velvet Static').price.cents, 7100);
});

test('foopee: the time after a slash is the show time, and a/a is all ages', async () => {
  const { readTail } = await import('../src/parse/foopee.js');
  const t = readTail(' a/a $15 7pm/8pm # ');
  assert.equal(t.minAge, 0);
  assert.equal(t.cents, 1500);
  assert.equal(t.start, 20 * 60);
  assert.equal(readTail('21+ free 9pm til 2am').end, 2 * 60);
});

test('San Francisco Zen Center: a feed with no venues takes the place from the title or the address, and drops online and farm events', () => {
  const { items, pages } = run('tribe', 'sfzc', 'tribe-sfzc.json', 'https://www.sfzc.org/wp-json/tribe/events/v1/events?per_page=50');
  assert.deepEqual(items.map((i) => i.title), [
    'Example Dharma Talk & Livestream: Guest Teacher, CC 12/19', 'Example Evening Group', 'Example Weekly Meeting, CC weekly meeting, Online/Onsite',
  ]);
  for (const it of items) {
    assert.equal(it.place.name, 'San Francisco Zen Center, City Center');
    assert.equal(it.place.address, '300 Page St, San Francisco, CA 94102');
    assert.equal(it.sessions.length, 1);
    assert.match(it.link, /^https:\/\/www\.sfzc\.org\/event\//);
  }
  assert.equal(items[0].sessions[0].start, '2026-12-19T18:00:00Z');
  assert.equal(items[0].category, 'Dharma Talks');
  assert.equal(items[1].sessions[0].start, '2026-12-23T03:15:00Z');
  assert.equal(pages.length, 1, 'the next page of the feed is read');
  // Every item has the facts the run check asks for, so the run passes.
  assert.ok(items.every((i) => i.title && i.sessions[0].start && i.place.name));
});

test('Events Calendar feeds: read the venue, the UTC time and the cost, and give the next page', () => {
  const presidio = run('tribe', 'presidio', 'tribe-presidio.json', 'https://wp.presidio.gov/wp-json/tribe/events/v1/events');
  // A draft and an event outside San Francisco are left out.
  assert.equal(presidio.items.length, 4);
  assert.equal(presidio.pages.length, 1);
  const run1 = presidio.items.find((it) => /Trail Run/.test(it.title));
  assert.equal(run1.sessions[0].start, '2026-12-13T17:00:00Z');
  assert.deepEqual(run1.price, { cents: 0, text: 'Free' });
  assert.equal(run1.place.name, 'Presidio of San Francisco', 'an event with no venue takes the source default');
  const walk = presidio.items.find((it) => /Lantern/.test(it.title));
  assert.equal(walk.price.cents, 1500);
  assert.equal(walk.place.lat, 37.7989);
  assert.deepEqual(presidio.items.find((it) => /Open House/.test(it.title)).sessions[0], { start: null, day: '2026-12-19', end: null, status: 'live' });
  const picnic = presidio.items.find((it) => /Picnic/.test(it.title));
  assert.equal(picnic.title, 'Example Picnic & Games');
  assert.equal(picnic.price, null);
  assert.equal(picnic.organiser, 'Example Trust');
  const guides = run('tribe', 'cityguides', 'tribe-cityguides.json', 'https://www.sfcityguides.org/wp-json/tribe/events/v1/events');
  assert.equal(guides.items.length, 2);
  assert.ok(guides.items.every((it) => it.place.lat !== null));
  assert.equal(guides.pages.length, 0);
  const gggp = run('tribe', 'gggp', 'tribe-gggp.json', 'https://gggp.org/wp-json/tribe/events/v1/events');
  assert.equal(gggp.items.length, 2);
  const talk = gggp.items.find((it) => /Plant Talk/.test(it.title));
  assert.equal(talk.place.lat, null, 'an empty map point is no point');
  assert.equal(talk.price.cents, 1000);
});

test('MLB: keeps Giants home games at Oracle Park only, and a game with no set time keeps only its day', () => {
  const { items } = run('mlb', 'giants', 'mlb.json', 'https://statsapi.mlb.com/api/v1/schedule');
  // An away game and a home game at another park are left out.
  assert.equal(items.length, 4);
  for (const it of items) assert.equal(it.place.name, 'Oracle Park');
  const tbd = items.find((it) => it.sessions[0].day === '2027-03-22');
  assert.ok(tbd, 'a game with no set time is a day session');
  const timed = items.find((it) => it.sessions[0].start === '2027-03-25T20:05:00Z');
  assert.ok(timed);
  assert.equal(timed.title, 'Example Valley Owls at San Francisco Giants');
  assert.equal(items.find((it) => it.key === '900005').sessions[0].status, 'postponed');
});

test('Alamo: one item per film at the New Mission cinema, with its showings as sessions', () => {
  const { items } = run('alamo', 'alamo', 'alamo.json', 'https://drafthouse.com/s/mother/v2/schedule/market/sf');
  // A hidden film and a film with no title are left out.
  assert.equal(items.length, 3);
  for (const it of items) {
    assert.equal(it.place.name, 'Alamo Drafthouse New Mission');
    assert.equal(it.place.address, '100 Example St, San Francisco, CA, 94110');
    assert.ok(it.sessions.length >= 1);
  }
  // Showings at the other cinema, hidden showings and closed showings are left out.
  assert.equal(items.reduce((n, it) => n + it.sessions.length, 0), 5);
  const film = items.find((it) => it.title === 'The Example Lighthouse');
  assert.deepEqual(film.sessions.map((s) => s.status), ['live', 'live', 'sold_out']);
  assert.equal(film.link, 'https://drafthouse.com/sf/show/example-lighthouse');
});

test('iCalendar: reads festival and club events with place, address, time, folded lines and status', () => {
  const fest = run('ical', 'sketchfest', 'sketchfest.ics', 'https://sfsketchfest2027.sched.com/all.ics');
  // An event in Oakland and an event with no start are left out.
  assert.equal(fest.total, 7);
  assert.equal(fest.items.length, 5);
  const s = fest.items[0];
  assert.equal(s.place.name, 'Example Box Theater');
  assert.match(s.place.address, /San Francisco/);
  assert.match(s.sessions[0].start, /^2027-01-/);
  assert.equal(s.link, 'https://examplefest.sched.com/event/001/example-improv-hour', 'a sched.com link is read as https');
  assert.match(s.description, /Two teams, one stage/);
  const local = fest.items.find((it) => it.key === 'ex-fest-002');
  assert.equal(local.place.name, 'Example Club', '"Place: street" works as well as "Place, street"');
  assert.equal(local.sessions[0].start, '2027-01-17T03:30:00Z', 'a local time with a TZID is read as San Francisco time');
  assert.equal(fest.items.find((it) => it.key === 'ex-fest-003').title, 'Example Sketch, Songs and a Very Long Title That the Feed Folds Over Two Lines');
  assert.equal(fest.items.find((it) => it.key === 'ex-fest-004').sessions[0].day, '2027-01-18');
  assert.equal(fest.items.find((it) => it.key === 'ex-fest-005').sessions[0].status, 'cancelled');
  const club = run('ical', 'dnalounge', 'dnalounge.ics', 'https://cdn.dnalounge.com/calendar/dnalounge.ics');
  assert.equal(club.items.length, 3);
  assert.equal(club.items[0].place.name, 'Example Lounge');
  assert.ok(Number.isFinite(club.items[0].place.lat));
  assert.equal(club.items[0].link, 'https://example.com/calendar/2026/12-14.html', 'a URL uid is the link');
  assert.equal(club.items[2].link, 'https://www.dnalounge.com/calendar/', 'with no URL, the source home is the link');
});

test('JSON-LD: an Eventbrite listing gives event pages, and an event page gives the time, place and price', () => {
  const list = run('jsonld', 'eventbrite', 'eventbrite-list.html', 'https://www.eventbrite.com/d/ca--san-francisco/events/?page=1');
  assert.equal(list.items.length, 0);
  // Online, abroad, other-site, repeated and undated events are left out.
  assert.equal(list.pages.length, 3);
  assert.ok(list.pages.every((p) => p.step === 'item' && p.url.startsWith('https://www.eventbrite.com/e/')));
  assert.equal(list.pages[0].context.title, 'Example Supper Club');
  const url = 'https://www.eventbrite.com/e/example-duo-live-tickets-1000000000009';
  const ev = run('jsonld', 'eventbrite', 'eventbrite-event.html', url, 'item');
  // The page also names a related show; the event at the page's own address counts.
  assert.equal(ev.items.length, 1);
  const it = ev.items[0];
  assert.equal(it.title, 'EXAMPLE DUO LIVE');
  assert.equal(it.sessions[0].start, '2027-01-23T05:30:00Z');
  assert.equal(it.place.name, 'Example Memorial Theatre');
  assert.deepEqual(it.price, { cents: 3744, text: '$37.44 to $60' });
  assert.equal(it.minAge, 18);
  assert.equal(it.organiser, 'Example Presents');
});

test('Funcheap: a day page gives post pages and leaves out site pages; a post gives one event', () => {
  const day = run('links', 'funcheap', 'funcheap-day.html', 'https://sf.funcheap.com/2026/12/14/');
  const urls = day.pages.map((p) => p.url);
  assert.deepEqual(urls, [
    'https://sf.funcheap.com/example-winter-craft-fair-mission/',
    'https://sf.funcheap.com/free-jazz-in-the-park-example/',
    'https://sf.funcheap.com/example-holiday-art-show-and-market/',
    'https://sf.funcheap.com/example-bookshop-reading-night-sf/',
    'https://sf.funcheap.com/example-comedy-open-mic-night/',
  ]);
  const url = 'https://sf.funcheap.com/example-holiday-art-show-and-market/';
  const post = run('jsonld', 'funcheap', 'funcheap-post.html', url, 'item');
  assert.equal(post.items.length, 1);
  assert.equal(post.items[0].place.name, 'Example Minna Gallery');
  assert.equal(post.items[0].place.address, '100 Example St, San Francisco, CA 94105', 'a street that holds the city is the address');
  assert.equal(post.items[0].title, 'Example Holiday Art Show & Market', 'entities are decoded');
  assert.deepEqual(post.items[0].price, { cents: 0, text: 'Free' });
});

test('SFPL: reads library events with branch and time, and asks for the next list page', () => {
  const { items, pages } = run('sfpl', 'sfpl', 'sfpl.html', 'https://sfpl.org/events?page=0');
  // Events with no time, a date-only time, no title, or a link already read are left out.
  assert.equal(items.length, 4);
  assert.equal(pages[0].url, 'https://sfpl.org/events?page=1');
  for (const it of items) {
    assert.match(it.link, /^https:\/\/sfpl\.org\/events\//);
    assert.match(it.place.name, /Library/);
  }
  const knit = items.find((it) => it.title === 'Example Knitting Circle');
  assert.equal(knit.place.name, 'Example Branch Library');
  assert.deepEqual([knit.sessions[0].start, knit.sessions[0].end], ['2026-12-14T18:30:00Z', '2026-12-14T20:00:00Z']);
  assert.equal(knit.category, 'Crafts, Social, Adults');
  assert.equal(items.find((it) => it.title === 'Example Film Talk').place.name, 'Main Library');
  assert.equal(items.find((it) => it.title === 'Example Story Time').place.name, 'San Francisco Public Library');
  assert.equal(items.find((it) => it.title === 'Example Chess Club').place.name, 'Example Park Branch Library', 'the last event, with a nested article');
});

test('venue calendars: Cafe du Nord and 1015 Folsom list show pages, and a show page gives the show', () => {
  const cdn = run('links', 'cafedunord', 'cafedunord-list.html', 'https://cafedunord.com/shows');
  // A repeated link, a tracked link and a ticket seller's link are left out.
  assert.deepEqual(cdn.pages.map((p) => p.url.split('/').pop()), [
    '2027-01-21-example-band', '2027-01-22-the-example-quartet', '2027-01-23-example-songwriters-night', '2027-01-25-example-late-set',
  ]);
  assert.ok(cdn.pages.every((p) => /^https:\/\/cafedunord\.com\/shows\/\d{4}-\d{2}-\d{2}-/.test(p.url)));
  const show = run('jsonld', 'cafedunord', 'cafedunord-show.html', 'https://cafedunord.com/shows/2027-01-21-example-band', 'item');
  assert.equal(show.items[0].place.name, 'Example Nord Room');
  assert.equal(show.items[0].price.text, '$28.30');
  assert.equal(show.items[0].minAge, 21);
  assert.equal(show.items[0].act, 'Example Band');
  const ten = run('links', '1015folsom', '1015-list.html', 'https://1015.com/calendar');
  assert.equal(ten.pages.length, 3);
  assert.ok(!ten.pages.some((p) => p.url.endsWith('/archive/') || p.url.endsWith('/example-no-id/')));
  const ev = run('jsonld', '1015folsom', '1015-event.html', 'https://1015.com/events/example-night-1a2b3c4d-5e6/', 'item');
  assert.equal(ev.items[0].place.name, 'Example Folsom Hall');
  assert.equal(ev.items[0].sessions[0].end, '2026-12-20T12:00:00Z');
});

// The fixtures are small made-up pages, so this check only guards against a parser that is slow on any input. The CPU
// figures in the README were measured on full real pages saved on 13 December 2026, which are not kept in the repo.
test('every parser stays well inside 10 ms of CPU on its test page', () => {
  const cases = [
    ['hz19', '19hz', '19hz.html'], ['foopee', 'foopee', 'foopee-week.html'],
    ['tribe', 'gggp', 'tribe-gggp.json'], ['alamo', 'alamo', 'alamo.json'], ['ical', 'sketchfest', 'sketchfest.ics'],
    ['jsonld', 'eventbrite', 'eventbrite-list.html'], ['sfpl', 'sfpl', 'sfpl.html'], ['links', 'cafedunord', 'cafedunord-list.html'],
  ];
  for (const [p, s, f] of cases) {
    const body = page(f);
    PARSERS[p](body, { url: 'https://example.org/', nowMs: NOW, source: SOURCE_BY_ID.get(s), context: null, step: 'list' });
    // CPU time of this process, so other test files running at once do not count.
    const t0 = process.cpuUsage();
    for (let i = 0; i < 5; i++) PARSERS[p](body, { url: 'https://example.org/', nowMs: NOW, source: SOURCE_BY_ID.get(s), context: null, step: 'list' });
    const used = process.cpuUsage(t0);
    const ms = (used.user + used.system) / 1000 / 5;
    assert.ok(ms < 5, `${p} took ${ms.toFixed(2)} ms`);
  }
});
