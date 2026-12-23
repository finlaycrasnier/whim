// The collector serves San Francisco, the Watford area and London with one design: each source names its city, and
// the city list gives its zone, currency, area and place search. These tests use made-up pages only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { sqliteAvailable } from '../../worker/test/support/fake-d1.js';
import { CITIES, cityNear } from '../../worker/src/cities.js';
import { distanceKm } from '../../worker/src/geo.js';
import { AREAS, areaAt, areaByKey, inArea, placeQuery, viewbox } from '../src/areas.js';
import { PARSERS } from '../src/parse/index.js';
import { SOURCES, SOURCE_BY_ID, SOURCES_BY_CITY, rankOf } from '../src/sources.js';
import { siteOf, pauseFor } from '../src/fetch-rules.js';
import { localParts, localToUtcMs, offsetMinutes, parseMoment, priceCents } from '../src/util.js';
import { night, takeTurns } from '../src/timer.js';
import { holdBack } from '../src/cleanup.js';
import { dayStatus } from '../src/status.js';
import { stageItems } from '../src/pages.js';
import { applyUpdates } from '../src/golive.js';
import { addJobs } from '../src/jobs.js';
import { runJob } from '../src/consumer.js';
import { emptyItem, tidyItems, titleWithoutPlace } from '../src/parse/common.js';
import { BASELINES } from '../src/facts.js';
import { CAPS } from '../src/usage.js';
import { Db } from '../src/db.js';
import { fakeAi, makeEnv, timerDeps } from './support.js';

const skip = !sqliteAvailable;
const NOW = Date.parse('2026-12-15T18:00:00Z');
const page = (name) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const run = (sourceId, name, url, step = 'list', source = SOURCE_BY_ID.get(sourceId)) =>
  PARSERS[step === 'item' ? source.itemParser ?? 'jsonld' : source.parser](page(name), { url, nowMs: NOW, source, context: null, step });

// ---- Time, money and sites ----

test('London time by arithmetic agrees with Intl over two years, and summer time starts and ends on the UK dates', () => {
  const fmt = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/London', hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric' });
  for (let ms = Date.UTC(2026, 0, 1); ms < Date.UTC(2028, 0, 1); ms += 3600000 * 7 + 60000 * 13) {
    const p = Object.fromEntries(fmt.formatToParts(new Date(ms)).filter((x) => x.type !== 'literal').map((x) => [x.type, Number(x.value)]));
    assert.deepEqual(localParts(ms, 'Europe/London'), { year: p.year, month: p.month, day: p.day, hour: p.hour, minute: p.minute }, new Date(ms).toISOString());
  }
  // 2027: summer time from Sunday 28 March 01:00 UTC to Sunday 31 October 01:00 UTC.
  assert.equal(offsetMinutes(Date.UTC(2027, 2, 28, 0, 59), 'Europe/London'), 0);
  assert.equal(offsetMinutes(Date.UTC(2027, 2, 28, 1, 0), 'Europe/London'), 60);
  assert.equal(offsetMinutes(Date.UTC(2027, 9, 31, 0, 59), 'Europe/London'), 60);
  assert.equal(offsetMinutes(Date.UTC(2027, 9, 31, 1, 0), 'Europe/London'), 0);
  assert.ok(Number.isNaN(localToUtcMs(2027, 3, 28, 1, 30, 'Europe/London')), 'the spring-forward hour does not exist');
  assert.equal(new Date(localToUtcMs(2027, 10, 31, 1, 30, 'Europe/London')).toISOString(), '2027-10-31T00:30:00.000Z', 'the repeated hour reads as summer time');
  assert.equal(new Date(localToUtcMs(2027, 7, 1, 19, 0, 'Europe/London')).toISOString(), '2027-07-01T18:00:00.000Z');
  assert.equal(new Date(localToUtcMs(2027, 1, 10, 15, 0, 'Europe/London')).toISOString(), '2027-01-10T15:00:00.000Z');
  // San Francisco stays the default.
  assert.equal(new Date(localToUtcMs(2026, 12, 13, 20, 0)).toISOString(), '2026-12-14T04:00:00.000Z');
  assert.throws(() => offsetMinutes(0, 'Mars/Olympus'), /no time rule/);
});

test('a moment with a space, a +0000 offset or no offset reads right; Z is UTC unless the source says it is local', () => {
  const L = 'Europe/London';
  assert.equal(new Date(parseMoment('2027-01-10 15:00:00', L)).toISOString(), '2027-01-10T15:00:00.000Z');
  assert.equal(new Date(parseMoment('2027-06-10 15:00:00', L)).toISOString(), '2027-06-10T14:00:00.000Z');
  assert.equal(new Date(parseMoment('2027-01-12T20:00:00+0000', L)).toISOString(), '2027-01-12T20:00:00.000Z');
  assert.equal(new Date(parseMoment('2027-06-12T20:00:00+0100', L)).toISOString(), '2027-06-12T19:00:00.000Z');
  assert.equal(new Date(parseMoment('2027-06-12T20:00:00Z', L)).toISOString(), '2027-06-12T20:00:00.000Z');
  assert.equal(new Date(parseMoment('2027-06-12T20:00:00Z', L, { localZ: true })).toISOString(), '2027-06-12T19:00:00.000Z');
  assert.equal(new Date(parseMoment('2027-06-12T20:00:00-07:00', L, { localZ: true })).toISOString(), '2027-06-13T03:00:00.000Z', 'a real offset is kept');
});

test('money reads pounds and dollars, and a currency limits what is read', () => {
  assert.equal(priceCents('£12.50 adv / £15 door'), 1250);
  assert.equal(priceCents('8 GBP'), 800);
  assert.equal(priceCents('£1,250'), 125000);
  assert.equal(priceCents('$20 (about £16)', 'GBP'), 1600);
  assert.equal(priceCents('£16', 'USD'), null);
  assert.equal(priceCents('$12.50 adv / $15 door'), 1250);
  assert.equal(priceCents('Free entry', 'GBP'), 0);
});

test('UK sites are told apart: www.eventbrite.co.uk is its own site with Eventbrite\'s pause, never co.uk', () => {
  assert.equal(siteOf('www.eventbrite.co.uk'), 'eventbrite.co.uk');
  assert.equal(siteOf('www.thehorn.co.uk'), 'thehorn.co.uk');
  assert.equal(siteOf('www.thames21.org.uk'), 'thames21.org.uk');
  assert.equal(siteOf('events.bl.uk'), 'bl.uk');
  assert.equal(siteOf('www.eventbrite.com'), 'eventbrite.com');
  assert.equal(siteOf('foopee.com'), 'foopee.com');
  assert.equal(pauseFor('eventbrite.co.uk', null), 4000);
});

// ---- Areas ----

test('the collector\'s areas match the city list, and cities of different currencies never share ground', () => {
  assert.deepEqual(Object.keys(AREAS).sort(), Object.keys(CITIES).sort());
  const list = Object.values(CITIES);
  for (const a of list) for (const b of list) {
    if (a.currency !== b.currency) assert.ok(distanceKm(a.centre, b.centre) > a.coverKm + b.coverKm, `${a.key} and ${b.key}`);
  }
  for (const s of SOURCES) assert.ok(areaByKey(s.city), `${s.id} names a known city`);
  assert.deepEqual(Object.keys(SOURCES_BY_CITY).sort(), ['london', 'san_francisco', 'watford']);
});

test('a map point goes to the nearest area whose cover reaches it, and to none far away', () => {
  assert.equal(areaAt({ lat: 51.58, lon: -0.335 }).key, 'watford', 'Harrow');
  assert.equal(areaAt({ lat: 51.75042, lon: -0.32892 }).key, 'watford', 'St Albans');
  assert.equal(areaAt({ lat: 51.539, lon: -0.1426 }).key, 'london', 'Camden');
  assert.equal(areaAt({ lat: 51.558, lon: -0.283 }).key, 'london', 'Wembley is nearer London\'s centre');
  assert.equal(areaAt({ lat: 53.48, lon: -2.24 }), null, 'Manchester');
  assert.equal(areaAt({ lat: 37.7749, lon: -122.4194 }).key, 'san_francisco');
  assert.equal(areaAt({ lat: null, lon: null }), null);
  assert.equal(cityNear({ latitude: 51.58, longitude: -0.335 }).key, 'watford');
});

test('the listing check uses the source\'s area; San Francisco keeps its city box', () => {
  const [sf, watford, london] = ['san_francisco', 'watford', 'london'].map(areaByKey);
  assert.equal(inArea({ lat: 37.80, lon: -122.27 }, sf), false, 'Oakland is outside the city box');
  assert.equal(inArea({ address: '100 Example St, San Francisco, CA 94103' }, sf), true);
  assert.equal(inArea({ address: '1 Example Road, London, GB' }, sf), false);
  assert.equal(inArea({ address: 'Camden High Street, NW1 0AA' }, london), true);
  assert.equal(inArea({ address: 'High St, Kingston upon Thames, KT1 0AA' }, london), true, 'an outer London postcode');
  assert.equal(inArea({ address: '3 Example Lane, Manchester, M1 1AA' }, london), false);
  assert.equal(inArea({ address: 'Victoria Street, St Albans, AL1 0AA' }, watford), true);
  assert.equal(inArea({ address: 'Example Road, Rickmansworth' }, watford), true);
  assert.equal(inArea({ lat: 51.58, lon: -0.335 }, london), true, 'Harrow is inside London\'s cover too');
  assert.equal(inArea({ address: null }, watford), true, 'no address and no point: the location step decides');
});

test('the place search is bounded to the area and adds a town only when the text names none', () => {
  const [sf, watford, london] = ['san_francisco', 'watford', 'london'].map(areaByKey);
  assert.equal(viewbox(sf), '-122.53,37.835,-122.35,37.703', 'San Francisco keeps its box');
  const [w, n, e, s] = viewbox(watford).split(',').map(Number);
  assert.ok(w < -0.39 && e > -0.39 && n > 51.65 && s < 51.65);
  assert.ok(n - s > 0.5 && n - s < 0.6, 'about 30 km each way');
  assert.equal(placeQuery({ name: 'Example Hall', address: '100 Example St' }, sf), 'Example Hall, 100 Example St, San Francisco, CA');
  assert.equal(placeQuery({ name: 'Example Hall', address: 'San Francisco' }, sf), 'Example Hall, San Francisco, CA');
  assert.equal(placeQuery({ name: 'The Horn', address: 'Victoria Street, St Albans, AL1 0AA' }, watford), 'The Horn, Victoria Street, St Albans, AL1 0AA', 'never "Watford" on a St Albans address');
  assert.equal(placeQuery({ name: 'Example Barn', address: 'Example Lane' }, watford), 'Example Barn, Example Lane, Watford');
  assert.equal(placeQuery({ name: 'Rose Example', address: 'High St, KT1 0AA' }, london), 'Rose Example, High St, KT1 0AA');
  assert.equal(placeQuery({ name: 'Example Pub', address: 'Harrow' }, london), 'Example Pub, Harrow', 'a Watford-area town is named, so London is not added');
  assert.equal(placeQuery({ name: 'Example Pub', address: null }, london), 'Example Pub, London');
});

// ---- Parsers on the UK sources' made-up pages ----

test('a London Eventbrite-style listing: event pages to read, and its events read with pounds and London times', () => {
  const url = 'https://www.eventbrite.co.uk/d/united-kingdom--london/events/?page=1';
  const list = run('eventbrite-london', 'eventbrite-london-list.html', url);
  assert.equal(list.items.length, 0);
  // Manchester and online events are left out; Harrow is inside London's cover.
  assert.deepEqual(list.pages.map((p) => p.url.split('/e/')[1]), [
    'example-quiz-night-tickets-2000000000001', 'example-rooftop-social-tickets-2000000000002', 'example-harrow-workshop-tickets-2000000000005',
    'example-summer-supper-tickets-2000000000006', 'example-dollar-show-tickets-2000000000007',
  ]);
  // The same listing read as items (as Conway Hall's and OVO Arena's are).
  const asItems = run('eventbrite-london', 'eventbrite-london-list.html', url, 'list', { ...SOURCE_BY_ID.get('eventbrite-london'), listingItems: true });
  const by = (t) => asItems.items.find((it) => it.title === t);
  assert.equal(asItems.items.length, 5);
  assert.deepEqual(by('Example Quiz Night').price, { cents: 850, text: '£8.50 to £12' });
  assert.equal(by('Example Quiz Night').sessions[0].start, '2027-01-14T19:30:00Z');
  // British summer time: 18:00 at +01:00 is 17:00 UTC; a time with no offset is read as London time.
  assert.equal(by('Example Rooftop Social').sessions[0].start, '2027-06-12T17:00:00Z');
  assert.deepEqual(by('Example Rooftop Social').price, { cents: 1500, text: '£15' });
  assert.equal(by('Example Summer Supper').sessions[0].start, '2027-07-01T18:00:00Z');
  assert.deepEqual(by('Example Harrow Workshop').price, { cents: 0, text: 'Free' });
  assert.equal(by('Example Dollar Show').price, null, 'an offer in dollars is not read in London');
  // An event page gives the time in summer time, the end, and the price range in pence.
  const ev = run('eventbrite-london', 'eventbrite-london-event.html', 'https://www.eventbrite.co.uk/e/example-spring-ceilidh-tickets-2000000000010', 'item');
  assert.equal(ev.items.length, 1);
  assert.deepEqual(ev.items[0].sessions[0], { start: '2027-05-08T18:30:00Z', day: null, end: '2027-05-08T22:00:00Z', status: 'live' });
  assert.deepEqual(ev.items[0].price, { cents: 1000, text: '£10 to £25.50' });
});

test('Thames21: an Events Calendar feed in pounds; an event outside London is left out', () => {
  const { items } = run('thames21', 'tribe-thames21.json', 'https://www.thames21.org.uk/wp-json/tribe/events/v1/events?per_page=50');
  assert.deepEqual(items.map((i) => i.title), ['Example River Clean Up', 'Example Summer River Walk']);
  assert.deepEqual(items[0].price, { cents: 0, text: 'Free' });
  assert.deepEqual(items[1].price, { cents: 500, text: '£5' });
  assert.equal(items[1].sessions[0].start, '2027-06-19T13:00:00Z');
  assert.equal(items[1].place.name, 'Example Lock', 'Enfield is not a London place name, but its point is in the cover');
});

test('Vortex: a TZID of UTC+0 is London local time', () => {
  const { items } = run('vortex', 'vortex.ics', 'https://www.vortexjazz.co.uk/events/?ical=1');
  assert.equal(items.length, 2);
  assert.equal(items[0].sessions[0].start, '2027-01-15T20:00:00Z');
  assert.equal(items[1].sessions[0].start, '2027-06-10T19:00:00Z', 'summer time');
  assert.equal(items[1].place.name, 'Example Jazz Room');
  assert.equal(items[0].price, null);
});

test('Conway Hall: the listing\'s events are the items, a start with a space and no offset is local time, and a season ticket is left out', () => {
  const { items, pages } = run('conwayhall', 'conwayhall-list.html', 'https://www.conwayhall.org.uk/whats-on/');
  assert.equal(pages.length, 0);
  assert.deepEqual(items.map((i) => i.title), ['Example Sunday Concert', 'Example Ideas Talk']);
  assert.deepEqual(items[0].sessions[0], { start: '2027-01-10T15:00:00Z', day: null, end: '2027-01-10T17:00:00Z', status: 'live' });
  assert.equal(items[1].sessions[0].start, '2027-04-01T18:00:00Z');
  assert.equal(items[0].key, 'https://www.conwayhall.org.uk/event/example-sunday-concert/');
});

test('Arcola: event pages from the listing, and an Event\'s subEvent list gives one item with a session per performance', () => {
  const list = run('arcola', 'arcola-list.html', 'https://www.arcolatheatre.com/whats-on/');
  assert.deepEqual(list.pages.map((p) => p.url), ['https://www.arcolatheatre.com/event/example-two-hander/', 'https://www.arcolatheatre.com/event/example-new-opera/']);
  const url = 'https://www.arcolatheatre.com/event/example-two-hander/';
  const { items } = run('arcola', 'arcola-event.html', url, 'item');
  assert.equal(items.length, 1);
  assert.equal(items[0].key, url);
  assert.deepEqual(items[0].sessions.map((s) => [s.start, s.status]), [
    ['2027-02-03T19:30:00Z', 'live'], ['2027-02-04T19:30:00Z', 'live'], ['2027-02-05T14:30:00Z', 'sold_out'],
  ]);
  assert.deepEqual(items[0].price, { cents: 1200, text: '£12 to £25' });
  assert.equal(items[0].sessions[0].end, '2027-02-03T21:30:00Z');
  // Any source reads subEvent the same way.
  assert.equal(run('britishlibrary', 'arcola-event.html', url, 'item').items[0].sessions.length, 3);
});

test('British Library: event links come from the listing of upcoming events, and an event page gives the event', () => {
  const start = SOURCE_BY_ID.get('britishlibrary').start(NOW, areaByKey('london')).map((p) => p.url);
  assert.deepEqual(start, ['https://events.bl.uk/', 'https://events.bl.uk/?page=2', 'https://events.bl.uk/?page=3']);
  const list = run('britishlibrary', 'bl-list.html', 'https://events.bl.uk/');
  // Only event pages, each once: no listing page, exhibition or programme page.
  assert.deepEqual(list.pages.map((p) => p.url), ['https://events.bl.uk/events/example-map-talk', 'https://events.bl.uk/events/example-manuscript-evening']);
  const { items } = run('britishlibrary', 'bl-event.html', 'https://events.bl.uk/events/example-map-talk', 'item');
  assert.equal(items[0].sessions[0].start, '2027-02-11T18:30:00Z');
  assert.deepEqual(items[0].price, { cents: 1200, text: '£12' });
});

test('The Horn: listing links lose their query, ?format= is never asked, and a +0000 offset reads', () => {
  const list = run('thehorn', 'thehorn-list.html', 'https://www.thehorn.co.uk/full-listings');
  assert.deepEqual(list.pages.map((p) => p.url), [
    'https://www.thehorn.co.uk/full-listings/example-jam-night-jan-12',
    'https://www.thehorn.co.uk/full-listings/example-jam-night-jan-19',
    'https://www.thehorn.co.uk/full-listings/example-touring-band',
  ]);
  assert.ok(list.pages.every((p) => !p.url.includes('?')));
  const { items } = run('thehorn', 'thehorn-event.html', 'https://www.thehorn.co.uk/full-listings/example-jam-night-jan-12', 'item');
  assert.equal(items[0].sessions[0].start, '2027-01-12T20:00:00Z');
  // The title loses its trailing " - The Horn"; the quote keeps the page's words.
  assert.equal(items[0].title, 'Example Jam Night');
  assert.equal(items[0].quotes.title, 'Example Jam Night - The Horn');
  assert.equal(items[0].place.address, 'Example Street, St Albans, AL1 0AA, United Kingdom');
});

test('Radlett: the endDate (the page\'s build time) is not read', () => {
  const { items } = run('radlett', 'radlett-event.html', 'https://www.radlettcentre.co.uk/What-s-On/Comedy/Example-Comedy-Club', 'item');
  assert.deepEqual(items[0].sessions[0], { start: '2027-01-22T20:00:00Z', day: null, end: null, status: 'live' });
  assert.equal(new RegExp(SOURCE_BY_ID.get('radlett').itemPattern).test('https://www.radlettcentre.co.uk/What-s-On/Comedy/Example-Comedy-Club'), true);
});

test('Harrow Arts Centre: lenient JSON-LD reads; Events of one name are one item; a town as the location gives the venue', () => {
  const url = 'https://harrowarts.com/events/example-panto';
  const { items } = run('harrowarts', 'harrowarts-event.html', url, 'item');
  assert.equal(items.length, 2);
  const panto = items[0];
  assert.equal(panto.key, url);
  assert.equal(panto.title, 'Example Panto');
  assert.deepEqual(panto.sessions.map((s) => s.start), ['2026-12-19T14:00:00Z', '2026-12-19T18:30:00Z', '2026-12-20T14:00:00Z']);
  assert.deepEqual(panto.price, { cents: 1600, text: '£16' });
  // The location says "Harrow" only, so the register's venue gives the name, address and point.
  assert.deepEqual(panto.place, SOURCE_BY_ID.get('harrowarts').defaultPlace);
  // Another name on the page is its own item, keyed by the page and its name.
  const it = items[1];
  assert.equal(it.key, `${url}#Example Watercolour Morning`);
  assert.equal(it.place.name, 'Example Studio');
  assert.equal(it.place.address, '171 Uxbridge Road, Hatch End, HA5 4EA');
  assert.equal(it.place.lat, 51.60842);
  assert.match(it.description, /loose watercolour\. Materials/);
  assert.deepEqual(it.price, { cents: 2200, text: '£22' });
  // A block that is broken beyond trailing commas is still skipped.
  assert.equal(run('harrowarts', 'eventbrite-list.html', 'https://harrowarts.com/events/x', 'item').items.length, 0);
});

test('OVO Arena: a London source; the listing\'s events are the items; a CANCELLED title and a cancelled status cancel the session', () => {
  // Its addresses name Wembley and no postcode, which London's address check knows.
  assert.equal(SOURCE_BY_ID.get('ovoarena').city, 'london');
  const { items } = run('ovoarena', 'ovoarena-list.html', 'https://www.ovoarena.co.uk/events');
  assert.equal(items.length, 3);
  assert.deepEqual(items.map((i) => [i.title, i.sessions[0].status]), [
    ['Example Pop Tour', 'live'], ['Example Rock Night', 'cancelled'], ['Example Darts Final', 'cancelled'],
  ]);
  assert.equal(items[2].sessions[0].start, '2027-04-03T17:00:00Z');
});

test('a title that only starts with the word Cancelled is not a cancellation', () => {
  const event = (name) => ({ '@context': 'https://schema.org', '@type': 'Event', name, url: `https://www.ovoarena.co.uk/events/${name.length}`, startDate: '2027-03-27T19:00:00+00:00', location: { '@type': 'Place', name: 'Example Arena', address: 'Wembley Park, Wembley' } });
  const html = `<script type="application/ld+json">[${['Cancelled Plans: Example Comedy', '[Cancelled] Example Gig', 'Cancelled: Example Talk'].map((n) => JSON.stringify(event(n))).join(',')}]</script>`;
  const source = SOURCE_BY_ID.get('ovoarena');
  const { items } = PARSERS[source.parser](html, { url: 'https://www.ovoarena.co.uk/events', nowMs: NOW, source, context: null, step: 'list' });
  assert.deepEqual(items.map((i) => [i.title, i.sessions[0].status]), [
    ['Cancelled Plans: Example Comedy', 'live'], ['Example Gig', 'cancelled'], ['Example Talk', 'cancelled'],
  ]);
});

test('every source: tickets, vouchers, memberships and donations are left out, and a trailing place name leaves the title', () => {
  const item = (title, placeName) => ({ ...emptyItem(), key: title, title, place: { name: placeName, address: null, lat: null, lon: null } });
  const items = [
    item('Example Gift Voucher', null), item('Annual Membership 2027', null), item('Donate to the Example Fund', null), item('Example Season Tickets', null),
    item('Example Yoga by donation', null), item('Example Quiz | Example Arms', 'Example Arms'), item('Example Arms', 'Example Arms'), item('Example Night - Elsewhere', 'Example Arms'),
    item('Spring Season Ticket 2027', null), item('Gift Vouchers - The Horn', 'The Horn'), item('Christmas Gift Card Making Workshop', null), item('Membership Mixer & Quiz Night', null),
  ];
  const tidied = tidyItems(items, SOURCE_BY_ID.get('eventbrite'));
  assert.deepEqual(tidied.map((i) => i.title), [
    'Example Yoga by donation', 'Example Quiz', 'Example Arms', 'Example Night - Elsewhere', 'Christmas Gift Card Making Workshop', 'Membership Mixer & Quiz Night',
  ]);
  assert.equal(titleWithoutPlace('Example Jam - The Horn', ['The Horn']), 'Example Jam');
});

test('the UK register: Eventbrite London reads 20 pages and the Watford towns 3 each; both rank 0', () => {
  const london = SOURCE_BY_ID.get('eventbrite-london');
  const watford = SOURCE_BY_ID.get('eventbrite-watford');
  const area = areaByKey('london');
  const lp = london.start(NOW, area).map((p) => p.url);
  assert.equal(lp.length, 20);
  assert.equal(lp[0], 'https://www.eventbrite.co.uk/d/united-kingdom--london/events/?page=1');
  assert.equal(lp[19], 'https://www.eventbrite.co.uk/d/united-kingdom--london/events/?page=20');
  const wp = watford.start(NOW, areaByKey('watford')).map((p) => p.url);
  assert.equal(wp.length, 18);
  for (const town of ['watford', 'st-albans', 'harrow', 'hemel-hempstead', 'borehamwood', 'rickmansworth']) {
    assert.ok(wp.includes(`https://www.eventbrite.co.uk/d/united-kingdom--${town}/events/?page=3`), town);
  }
  assert.deepEqual([rankOf('eventbrite-london'), rankOf('eventbrite-watford'), rankOf('eventbrite'), rankOf('thames21')], [0, 0, 0, 2]);
  // A San Francisco feed still asks for San Francisco dates.
  assert.match(SOURCE_BY_ID.get('presidio').start(Date.parse('2026-12-15T07:00:00Z'), areaByKey('san_francisco'))[0].url, /start_date=2026-12-14&/);
});

// ---- Going live, the model share, hold-back and the status line ----

const VERSION = 'qwen3-embedding-0.6b-d512/texts-v1';
function setVersion(env) {
  if (env.d1.count('settings') === 0) env.d1.db.prepare('INSERT INTO settings (id, active_embedding_version) VALUES (1, ?)').run(VERSION);
  else env.d1.db.prepare('UPDATE settings SET active_embedding_version = ?').run(VERSION);
}

// An AI stand-in that also keeps the write prompts.
function promptAi() {
  const base = fakeAi();
  const prompts = [];
  return { calls: base.calls, prompts, run: async (model, input) => { if (input.messages?.[0].content.startsWith('You write')) prompts.push(input.messages[0].content); return base.run(model, input); } };
}

function staged(env, sourceId, key, { title, place, start = '2027-01-20T19:30:00Z', price = null }) {
  const source = SOURCE_BY_ID.get(sourceId);
  const record = {
    source: sourceId, sourceCity: source.city, key, link: key, title, description: `${title}. An invented evening.`, photo: null, place,
    sessions: [{ start, day: null, end: null, status: 'live' }], price, minAge: null, genre: null, category: null, organiser: null, act: null,
    approval: false, kind: 'live_shows', sourceText: `${title}. An invented evening.`, evidence: { checked: '2026-12-15', facts: {} }, fetchedOn: '2026-12-15',
  };
  env.d1.db.prepare(`INSERT INTO collector_staging (source_id, item_key, record, state, created_at, updated_at) VALUES (?, ?, ?, 'ready', '2026-12-15T00:00:00Z', '2026-12-15T00:00:00Z')`)
    .run(sourceId, key, JSON.stringify(record));
  return env.d1.rows('SELECT id FROM collector_staging WHERE source_id = ? AND item_key = ?', sourceId, key)[0].id;
}

async function model(env, stagingId) {
  const db = new Db(env.d1);
  const [job] = await addJobs(db, { sourceId: 'x', nowMs: env.nowMs }, [{ step: 'model', target: String(stagingId) }]);
  env.d1.db.exec(`UPDATE collector_jobs SET state = 'sent' WHERE id = ${job.id}`);
  return runJob({ ...env, db }, job.id);
}

test('a record goes live in the area of its map point: Harrow as Watford, Camden as London; Manchester is skipped', { skip }, async () => {
  const env = makeEnv({ now: '2026-12-16T00:30:00Z', ai: promptAi() });
  setVersion(env);
  const harrow = staged(env, 'eventbrite-london', 'https://www.eventbrite.co.uk/e/h-1', { title: 'Example Harrow Gig', place: { name: 'Example Studio', address: 'Harrow, HA1 1AA', lat: 51.58, lon: -0.335 }, price: { cents: 1200, text: '£12' } });
  const camden = staged(env, 'eventbrite-london', 'https://www.eventbrite.co.uk/e/c-1', { title: 'Example Camden Gig', place: { name: 'Example Arms', address: 'London, NW1 0AA', lat: 51.539, lon: -0.1426 } });
  const manchester = staged(env, 'eventbrite-watford', 'https://www.eventbrite.co.uk/e/m-1', { title: 'Example Northern Gig', place: { name: 'Example Mill', address: 'Manchester', lat: 53.48, lon: -2.24 } });
  const sf = staged(env, 'eventbrite', 'evt-sf', { title: 'Example Mission Gig', place: { name: 'Example Loft', address: '1 Example St, San Francisco, CA', lat: 37.76, lon: -122.42 } });

  const h = await model(env, harrow);
  assert.equal(h.outcome, 'live', JSON.stringify(h));
  assert.match(env.ai.prompts.at(-1), /one activity in the Watford area/);
  assert.equal((await model(env, camden)).outcome, 'live');
  assert.match(env.ai.prompts.at(-1), /one activity in London,/);
  const callsBefore = env.ai.calls.length;
  const m = await model(env, manchester);
  assert.deepEqual([m.outcome, m.why], ['skipped', 'outside every area']);
  assert.equal(env.ai.calls.length, callsBefore, 'no model call for a record outside every area');
  assert.equal((await model(env, sf)).outcome, 'live');
  assert.match(env.ai.prompts.at(-1), /one activity in San Francisco,/);

  // Each area has its own public id prefix; San Francisco keeps sfc, the prefix of the ids already live.
  assert.deepEqual(env.d1.rows('SELECT city, public_id FROM activities ORDER BY id').map((r) => [r.city, r.public_id.replace(/[0-9a-f]{10}$/, '')]), [
    ['watford', 'wfc'], ['london', 'ldnc'], ['san_francisco', 'sfc'],
  ]);
  const rows = env.d1.rows('SELECT title, city, currency, price_amount, normal_reach_minutes, normal_price_amount, last_checked_on FROM activities ORDER BY id');
  assert.deepEqual(rows, [
    { title: 'Example Harrow Gig', city: 'watford', currency: 'GBP', price_amount: 1200, normal_reach_minutes: 30, normal_price_amount: BASELINES.watford.live_shows.price, last_checked_on: '2026-12-16' },
    { title: 'Example Camden Gig', city: 'london', currency: 'GBP', price_amount: null, normal_reach_minutes: 30, normal_price_amount: BASELINES.london.live_shows.price, last_checked_on: '2026-12-16' },
    // At 00:30 UTC it is still the 15th in San Francisco.
    { title: 'Example Mission Gig', city: 'san_francisco', currency: 'USD', price_amount: null, normal_reach_minutes: 30, normal_price_amount: 3000, last_checked_on: '2026-12-15' },
  ]);
  assert.equal(env.d1.rows(`SELECT reason FROM collector_staging WHERE id = ?`, manchester)[0].reason, 'outside every area');

  // A London listing's copy of the Harrow gig merges into the Watford record, not a second activity.
  const copy = staged(env, 'eventbrite-watford', 'https://www.eventbrite.co.uk/e/h-2', { title: 'Example Harrow Gig', place: { name: 'Example Studio', address: 'Harrow', lat: 51.58, lon: -0.335 } });
  assert.equal((await model(env, copy)).outcome, 'merged');

  // The status line counts each city, by the city of the source.
  const status = await dayStatus(new Db(env.d1), '2026-12-16');
  assert.equal(status.outside_area, 1);
  assert.deepEqual(Object.keys(status.cities).sort(), ['london', 'san_francisco', 'watford']);
  assert.deepEqual(status.cities.london.records, { live: 2 });
  assert.deepEqual(status.cities.watford.records, { skipped: 1, merged: 1 });
  assert.equal(status.cities.watford.outside_area, 1);
  assert.match(status.line, /1 skipped \(1 outside every area\)/);
  assert.match(status.line, /; London: 0 of 0 sources, 0 items, 2 live, 0 merged, 0 skipped, 0 held/);
  assert.match(status.line, /; Watford: 0 of 0 sources, 0 items, 0 live, 1 merged, 1 skipped \(1 outside every area\), 0 held/);
});

test('two venues of one name in different areas stay apart: a London night does not merge into a Watford one', { skip }, async () => {
  const env = makeEnv({ now: '2026-12-16T00:30:00Z' });
  setVersion(env);
  const watford = staged(env, 'eventbrite-watford', 'https://www.eventbrite.co.uk/e/w-1', { title: 'Example Pub Quiz', place: { name: 'The Crown', address: 'Watford, WD17 1AA', lat: 51.656, lon: -0.396 } });
  const london = staged(env, 'eventbrite-london', 'https://www.eventbrite.co.uk/e/l-1', { title: 'Example Pub Quiz', place: { name: 'The Crown', address: 'London, NW1 0AA', lat: 51.539, lon: -0.1426 } });
  assert.equal((await model(env, watford)).outcome, 'live');
  assert.equal((await model(env, london)).outcome, 'live');
  assert.deepEqual(env.d1.rows('SELECT city FROM activities ORDER BY id').map((r) => r.city), ['watford', 'london']);
});

test('a London record with no map point still merges into its Watford twin once its place is found', { skip }, async () => {
  const env = makeEnv({ now: '2026-12-16T00:30:00Z' });
  setVersion(env);
  const stored = staged(env, 'eventbrite-watford', 'https://www.eventbrite.co.uk/e/hw-1', { title: 'Example Harrow Gig', place: { name: 'Example Studio', address: 'Harrow, HA1 1AA', lat: 51.58, lon: -0.335 } });
  assert.equal((await model(env, stored)).outcome, 'live');
  const place = { name: 'Example Studio', address: 'Harrow, HA1 1AA', lat: null, lon: null };
  env.d1.db.prepare(`INSERT INTO collector_places (query, latitude, longitude, label, searched_at) VALUES (?, 51.5801, -0.3351, NULL, '2026-12-15T00:00:00Z')`)
    .run(`london: ${placeQuery(place, areaByKey('london'))}`);
  const copy = staged(env, 'eventbrite-london', 'https://www.eventbrite.co.uk/e/hl-1', { title: 'Example Harrow Gig', place });
  assert.equal((await model(env, copy)).outcome, 'merged');
  assert.equal(env.d1.count('activities'), 1);
});

test('a San Francisco record with no map point does not merge into a differently named venue nearby once located', { skip }, async () => {
  const env = makeEnv({ now: '2026-12-16T00:30:00Z' });
  setVersion(env);
  const stored = staged(env, 'eventbrite', 'evt-sf-a', { title: 'Example Mission Gig', place: { name: 'Example Loft', address: '1 Example St, San Francisco, CA', lat: 37.76, lon: -122.42 } });
  assert.equal((await model(env, stored)).outcome, 'live');
  const place = { name: 'Example Cellar', address: '3 Example St, San Francisco, CA', lat: null, lon: null };
  env.d1.db.prepare(`INSERT INTO collector_places (query, latitude, longitude, label, searched_at) VALUES (?, 37.7601, -122.4201, NULL, '2026-12-15T00:00:00Z')`)
    .run(placeQuery(place, areaByKey('san_francisco')));
  const other = staged(env, 'eventbrite', 'evt-sf-b', { title: 'Example Mission Gig', place });
  assert.equal((await model(env, other)).outcome, 'live');
  assert.equal(env.d1.count('activities'), 2);
});

test('the model share: each city gets an equal part, and what one cannot use goes to the others', () => {
  const D = (sf, w, l) => ({ san_francisco: sf, watford: w, london: l });
  const list = (n) => Array.from({ length: n }, () => ({ neurons: 30 }));
  const fairShare = (jobs, d) => takeTurns(Object.fromEntries(Object.entries(d).map(([k, n]) => [k, list(n)])), { jobs: 300, neurons: jobs * 30 }).share;
  assert.deepEqual(fairShare(265, D(40, 10, 900)), D(40, 10, 215));
  assert.deepEqual(fairShare(265, D(900, 900, 900)), D(89, 88, 88));
  assert.deepEqual(fairShare(6, D(2, 0, 10)), D(2, 0, 4));
  assert.deepEqual(fairShare(10, D(1, 1, 1)), D(1, 1, 1));
  assert.deepEqual(fairShare(0, D(5, 5, 5)), D(0, 0, 0));
  assert.deepEqual(fairShare(2, D(5, 5, 5)), D(1, 1, 0));
  // The job limit holds however cheap the records are.
  assert.deepEqual(takeTurns({ a: Array.from({ length: 9 }, () => ({ neurons: 1 })) }, { jobs: 4, neurons: 8000 }).share, { a: 4 });
  // 35 neurons: a full record, then the cheap ones that still fit, past a full one that does not.
  const mixed = [{ id: 1, neurons: 30 }, { id: 2, neurons: 30 }, { id: 3, neurons: 1 }, { id: 4, neurons: 1 }];
  assert.deepEqual(takeTurns({ a: mixed }, { jobs: 300, neurons: 35 }).order.map((p) => p.id), [1, 3, 4]);
});

test('the night slice shares the neuron cap between cities, and a waiting job is sent again, not doubled', { skip }, async () => {
  const env = makeEnv({ now: '2026-12-16T00:30:00Z' });
  for (let i = 0; i < 10; i += 1) staged(env, 'eventbrite-london', `https://www.eventbrite.co.uk/e/l-${i}`, { title: `London ${i}`, place: { name: 'X', address: 'London' } });
  for (let i = 0; i < 2; i += 1) staged(env, 'eventbrite', `evt-${i}`, { title: `SF ${i}`, place: { name: 'Y', address: 'San Francisco' } });
  // Neurons for 6 records are left today.
  env.d1.db.prepare(`INSERT INTO collector_usage (day, counter, used) VALUES ('2026-12-16', 'neurons', ?)`).run(CAPS.neurons - 6 * 30);
  const deps = await timerDeps(env);
  const out = await night(deps);
  await deps.usage.flush(deps.db);
  assert.deepEqual(out.modelShare, { san_francisco: 2, watford: 0, london: 4 });
  assert.equal(out.models, 6);
  const sentSources = env.queue.sent.map((m) => env.d1.rows('SELECT source_id FROM collector_jobs WHERE id = ?', m.body.id)[0].source_id);
  // The cities take turns.
  assert.deepEqual(sentSources.slice(0, 4), ['eventbrite', 'eventbrite-london', 'eventbrite', 'eventbrite-london']);

  // The cap stops every job; the next night has neurons for all. The 6 waiting jobs go again with 6 new ones.
  env.d1.db.exec(`UPDATE collector_jobs SET state = 'waiting' WHERE step = 'model'`);
  env.queue.take();
  env.nowMs = Date.parse('2026-12-17T00:30:00Z');
  const next = await timerDeps(env);
  const again = await night(next);
  assert.equal(again.models, 12);
  assert.equal(env.d1.count('collector_jobs', "step = 'model'"), 12);
});

test('hold-back compares sources of the same city', { skip }, async () => {
  const env = makeEnv({ now: '2026-12-20T10:00:00Z' });
  const db = env.d1.db;
  db.exec(`INSERT INTO activities (id, public_id, city, title, currency) VALUES
    (1, 'sfc1', 'san_francisco', 'SF stale', 'USD'), (2, 'sfc2', 'london', 'London stale', 'GBP'), (3, 'sfc3', 'watford', 'From London, in Harrow', 'GBP')`);
  // San Francisco: 19hz reads well, sfpl's item is stale. London: no source reads well.
  db.exec(`INSERT INTO collector_sources (id, status, last_good_at) VALUES ('19hz', 'collected', '2026-12-20T09:00:00Z'),
    ('sfpl', 'held', '2026-11-01T09:00:00Z'), ('thames21', 'held', '2026-11-01T09:00:00Z'), ('vortex', 'held', '2026-11-01T09:00:00Z')`);
  db.exec(`INSERT INTO collector_items (source_id, item_key, fingerprint, first_seen_at, last_seen_at, activity_id, owner) VALUES
    ('sfpl', 'a', 'f', '2026-11-01T00:00:00Z', '2026-11-30T09:00:00Z', 1, 1),
    ('thames21', 'b', 'f', '2026-11-01T00:00:00Z', '2026-11-30T09:00:00Z', 2, 1),
    ('eventbrite-london', 'c', 'f', '2026-11-01T00:00:00Z', '2026-11-30T09:00:00Z', 3, 1)`);
  db.exec(`UPDATE activities SET held_on = '2026-12-01' WHERE id = 2`);
  const r = await holdBack(await timerDeps(env));
  assert.deepEqual(r, { readingWell: 1, held: 1, cleared: 1 });
  assert.deepEqual(env.d1.rows('SELECT id, held_on FROM activities ORDER BY id'), [
    { id: 1, held_on: '2026-12-20' }, { id: 2, held_on: null }, { id: 3, held_on: null },
  ]);
  // Once a London source reads well again, London's stale records are held, the Harrow one by its source's city.
  db.exec(`UPDATE collector_sources SET last_good_at = '2026-12-20T09:00:00Z' WHERE id = 'vortex'`);
  await holdBack(await timerDeps(env));
  assert.deepEqual(env.d1.rows('SELECT id, held_on FROM activities ORDER BY id'), [
    { id: 1, held_on: '2026-12-20' }, { id: 2, held_on: '2026-12-20' }, { id: 3, held_on: '2026-12-20' },
  ]);
});

// Reads one item of a source through staging, as a run would, and makes it ready. Returns its staging id.
function reader(env) {
  let runId = 0;
  return async (sourceId, key, start, { title = 'Example Jam Night', place = { name: 'The Horn', address: 'Victoria Street, St Albans, AL1 0AA', lat: 51.75042, lon: -0.32892 }, status = 'live' } = {}) => {
    runId += 1;
    env.d1.db.prepare(`INSERT INTO collector_sources (id) VALUES (?) ON CONFLICT DO NOTHING`).run(sourceId);
    env.d1.db.prepare(`INSERT INTO collector_runs (id, source_id, started_at) VALUES (?, ?, ?)`).run(runId, sourceId, `2026-12-15T00:00:${String(runId).padStart(2, '0')}Z`);
    const item = emptyItem();
    Object.assign(item, { key, link: key, title, description: 'An invented evening.' });
    item.place = place;
    item.sessions = [{ start, day: null, end: null, status }];
    item.quotes = { title, time: 'T', place: place.name };
    await stageItems(await timerDeps(env), SOURCE_BY_ID.get(sourceId), { run_id: runId }, key, `${title} T ${place.name}`, [item]);
    env.d1.db.exec(`UPDATE collector_staging SET state = 'ready' WHERE state = 'staged'`);
    return env.d1.rows('SELECT id FROM collector_staging WHERE source_id = ? AND item_key = ?', sourceId, key)[0].id;
  };
}

test('The Horn: two nights of one recurring event become one record with two sessions, kept live by the newer night', { skip }, async () => {
  const env = makeEnv({ now: '2026-12-16T00:30:00Z' });
  setVersion(env);
  const readOne = reader(env);
  const read = (key, start, opts) => readOne('thehorn', key, start, opts);
  const a = await read('https://www.thehorn.co.uk/full-listings/example-jam-night-jan-12', '2027-01-12T20:00:00Z');
  assert.equal((await model(env, a)).outcome, 'live');
  const b = await read('https://www.thehorn.co.uk/full-listings/example-jam-night-jan-19', '2027-01-19T20:00:00Z');
  assert.equal((await model(env, b)).outcome, 'merged');
  assert.equal(env.d1.count('activities'), 1);
  assert.deepEqual(env.d1.rows('SELECT starts_at FROM sessions ORDER BY starts_at').map((r) => r.starts_at), ['2027-01-12T20:00:00Z', '2027-01-19T20:00:00Z']);
  assert.equal(env.d1.rows('SELECT city FROM activities')[0].city, 'watford');

  // The second night is called off: as a night of a recurring source, its page sets its own session's status.
  await read('https://www.thehorn.co.uk/full-listings/example-jam-night-jan-19', '2027-01-19T20:00:00Z', { status: 'cancelled' });
  await applyUpdates(await timerDeps(env));
  assert.deepEqual(env.d1.rows('SELECT starts_at, status FROM sessions ORDER BY starts_at').map((r) => [r.starts_at, r.status]), [
    ['2027-01-12T20:00:00Z', 'live'], ['2027-01-19T20:00:00Z', 'cancelled'],
  ]);

  // Weeks later the first night's page is gone, the second still listed: the record stays live.
  env.nowMs = Date.parse('2027-01-14T10:00:00Z');
  env.d1.db.exec(`UPDATE collector_sources SET status = 'collected', last_good_at = '2027-01-14T09:00:00Z' WHERE id = 'thehorn'`);
  env.d1.db.exec(`INSERT INTO collector_sources (id, status, last_good_at) VALUES ('radlett', 'collected', '2027-01-14T09:00:00Z')`);
  env.d1.db.exec(`UPDATE collector_items SET last_seen_at = '2026-12-20T00:00:00Z' WHERE item_key LIKE '%jan-12'`);
  env.d1.db.exec(`UPDATE collector_items SET last_seen_at = '2027-01-14T09:00:00Z' WHERE item_key LIKE '%jan-19'`);
  await holdBack(await timerDeps(env));
  assert.equal(env.d1.rows('SELECT held_on FROM activities')[0].held_on, null);
  // When neither night is listed any more, the record is held.
  env.d1.db.exec(`UPDATE collector_items SET last_seen_at = '2026-12-20T00:00:00Z'`);
  await holdBack(await timerDeps(env));
  assert.equal(env.d1.rows('SELECT held_on FROM activities')[0].held_on, '2027-01-14');
});

test('an open listing: a merged copy from the same source can neither cancel the real session nor keep the record live', { skip }, async () => {
  const env = makeEnv({ now: '2026-12-16T00:30:00Z' });
  setVersion(env);
  const read = reader(env);
  const place = { name: 'Example Arms', address: 'London, NW1 0AA', lat: 51.539, lon: -0.1426 };
  const real = 'https://www.eventbrite.co.uk/e/example-quiz-1';
  const copy = 'https://www.eventbrite.co.uk/e/example-quiz-copy-2';
  assert.equal((await model(env, await read('eventbrite-london', real, '2027-01-20T19:30:00Z', { title: 'Example Quiz Night', place }))).outcome, 'live');
  assert.equal((await model(env, await read('eventbrite-london', copy, '2027-01-20T19:30:00Z', { title: 'Example Quiz Night', place }))).outcome, 'merged');

  // The copy's poster marks it cancelled: the real session stays live.
  await read('eventbrite-london', copy, '2027-01-20T19:30:00Z', { title: 'Example Quiz Night', place, status: 'cancelled' });
  await applyUpdates(await timerDeps(env));
  assert.deepEqual(env.d1.rows('SELECT status FROM sessions').map((r) => r.status), ['live']);
  assert.equal(env.d1.rows('SELECT status FROM activities')[0].status, 'live');

  // The real listing ends while the copy stays up: the copy does not keep the record live.
  env.nowMs = Date.parse('2027-01-14T10:00:00Z');
  env.d1.db.exec(`UPDATE collector_sources SET status = 'collected', last_good_at = '2027-01-14T09:00:00Z'`);
  env.d1.db.exec(`UPDATE collector_items SET last_seen_at = '2026-12-20T00:00:00Z' WHERE item_key = '${real}'`);
  env.d1.db.exec(`UPDATE collector_items SET last_seen_at = '2027-01-14T09:00:00Z' WHERE item_key = '${copy}'`);
  await holdBack(await timerDeps(env));
  assert.equal(env.d1.rows('SELECT held_on FROM activities')[0].held_on, '2027-01-14');
});
