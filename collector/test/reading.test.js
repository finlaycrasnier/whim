// What a page states and what the collector must make of it: marks in titles, a feed with the wrong zone, a source
// with no descriptions, library audiences, runs of days, and values that must never go live. Every page is made up.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PARSERS } from '../src/parse/index.js';
import { SOURCE_BY_ID } from '../src/sources.js';
import { extract, fingerprint, hasRequired, PRICE_MAX } from '../src/extract.js';
import { keepOrSkip } from '../src/kind.js';
import { checkTexts, writeTexts, textProblems } from '../src/model.js';
import { WRITTEN } from './support.js';

const NOW = Date.parse('2026-12-21T18:00:00Z');
const DAY = 86400000;
const read = (parser, source, body, { url = 'https://example.org/', step = 'list', nowMs = NOW } = {}) =>
  PARSERS[parser](body, { url, nowMs, source: typeof source === 'string' ? SOURCE_BY_ID.get(source) : source, context: null, step }).items;
const ld = (...nodes) => `<script type="application/ld+json">${JSON.stringify(nodes.length === 1 ? nodes[0] : nodes)}</script>`;
const PLACE = { '@type': 'Place', name: 'Example Hall', address: '1 Example St, San Francisco, CA 94103' };
const event = (more) => ({ '@type': 'Event', name: 'Example Event', startDate: '2027-01-10T19:00:00-08:00', location: PLACE, ...more });
const feedEvent = (more) => ({ id: 1, title: 'Example Event', url: 'https://example.com/1', all_day: false, start_date: '2027-01-10 10:00:00', utc_start_date: '2027-01-10 18:00:00', end_date: '2027-01-10 12:00:00', utc_end_date: '2027-01-10 20:00:00', venue: [], ...more });
const feed = (source, ...events) => read('tribe', source, JSON.stringify({ events: events.map(feedEvent) }));
const days = (item) => item.sessions.map((s) => s.day);

// ---- Marks in titles ----

test('a mark in a title sets the status of the sessions and leaves the title', () => {
  const cases = [
    ['Canceled: Activity: Example Board Game', 'Activity: Example Board Game', 'cancelled'],
    ['CANCELLED - Example Night', 'Example Night', 'cancelled'],
    ['Example Night (Cancelled)', 'Example Night', 'cancelled'],
    ['Example Night [CANCELED due to rain]', 'Example Night', 'cancelled'],
    ['Example Night - CANCELLED!', 'Example Night', 'cancelled'],
    ['*CANCELLED* Example Night', 'Example Night', 'cancelled'],
    ['Example Night ***SOLD OUT***', 'Example Night', 'sold_out'],
    ['SOLD OUT: Example Night', 'Example Night', 'sold_out'],
    ['Example Night | Sold-Out', 'Example Night', 'sold_out'],
    ['Postponed – Example Night', 'Example Night', 'postponed'],
    ['EVENT POSTPONED: Example Night', 'Example Night', 'postponed'],
    ['SOLD OUT - Example Night (cancelled)', 'Example Night', 'cancelled'],
    ['Sold Out! - Jazz Night', 'Jazz Night', 'sold_out'],
    ['Postponed!: Example Gig', 'Example Gig', 'postponed'],
    ['Sold out!! Jazz Night', 'Jazz Night', 'sold_out'],
  ];
  for (const [title, clean, status] of cases) {
    const [item] = feed('presidio', { title });
    assert.deepEqual([item.title, item.sessions[0].status], [clean, status], title);
  }
});

test('a normal title that holds the word stays live and whole', () => {
  for (const title of ['The Cancelled Debate', 'Cancel Culture: a comedy', 'Cancelled Plans: Example Comedy', 'Nearly Sold Out Stories', 'Postponed Dreams, a play', 'Songs of the Sold Out Tour', 'The Example Show (almost sold out)']) {
    const [item] = feed('presidio', { title });
    assert.deepEqual([item.title, item.sessions[0].status], [title, 'live'], title);
  }
});

test('a title that is only a mark still cancels its item', () => {
  const [item] = feed('presidio', { title: 'CANCELLED' });
  assert.deepEqual([item.title, item.sessions[0].status], ['CANCELLED', 'cancelled']);
});

test('19hz: a mark does not change the key, and the record still passes the quote check', () => {
  const row = (title) => `<table><tr><td>Sat: Jan 9 (9pm-2am)</td><td><a href='https://example.com/e'>${title}</a> @ Example Club (San Francisco)</td><td>house</td><td>$10 | 21+</td><td>Example Crew</td><td><div class='shrink'>2027/01/09</div></td></tr></table>`;
  const [before] = read('hz19', '19hz', row('Example Deep Night'));
  const page = row('CANCELLED: Example Deep Night');
  const [after] = read('hz19', '19hz', page);
  assert.equal(after.key, before.key);
  assert.equal(after.title, 'Example Deep Night');
  assert.equal(after.sessions[0].status, 'cancelled');
  assert.ok(!/cancelled/i.test(after.description));
  const got = (item, body) => extract(item, { source: SOURCE_BY_ID.get('19hz'), pageUrl: 'https://19hz.info/', body, nowMs: NOW }).record;
  assert.notEqual(fingerprint(got(after, page)), fingerprint(got(before, row('Example Deep Night'))), 'the change is staged');
});

test('foopee: a mark on the first band does not change the key', () => {
  const page = (band) => `Listing By Date\n<A NAME="1"><B>Sat Jan 9</B></A>\n<LI><B><A HREF="#">Example Saloon, S.F.</A></B> <A HREF="#">${band}</A>, <A HREF="#">Second Band</A> 21+ $15 8pm\n`;
  const [before] = read('foopee', 'foopee', page('Paper Cranes'));
  const [after] = read('foopee', 'foopee', page('CANCELLED: Paper Cranes'));
  assert.equal(after.key, before.key);
  assert.equal(after.act, 'Paper Cranes');
  assert.deepEqual([after.title, after.sessions[0].status], ['Paper Cranes, Second Band', 'cancelled']);
});

test('foopee: a cancelled support act is left out; a mark after the last band cancels the show; an exclamation in a name is no mark', () => {
  const page = (bands, tail = '') => `Listing By Date\n<A NAME="1"><B>Sat Jan 9</B></A>\n<LI><B><A HREF="#">Example Saloon, S.F.</A></B> ${bands.map((b) => `<A HREF="#">${b}</A>`).join(', ')} 21+ $15 8pm${tail}\n`;
  const show = (bands, tail) => {
    const [item] = read('foopee', 'foopee', page(bands, tail));
    return [item.title, item.sessions[0].status];
  };
  assert.deepEqual(show(['Paper Cranes', 'Second Band (cancelled)']), ['Paper Cranes', 'live']);
  assert.deepEqual(show(['Paper Cranes', 'Second Band'], ' (cancelled)'), ['Paper Cranes, Second Band', 'cancelled']);
  assert.deepEqual(show(['Cancelled! The Musical']), ['Cancelled! The Musical', 'live']);
});

test('Roxie: a sold out mark belongs to one screening of the film, not to the film', () => {
  const film = (day, title) => `<span class="calendar-day">${day}</span><span class="film"><a href="https://roxie.com/film/example"><p class="film-title">${title}</p></a><a href="#"><span class="film-showtime">8:00 pm</span>`;
  const items = read('roxie', 'roxie', `<div id="full-month-2027-01">${film(9, 'Example Film')}${film(10, 'SOLD OUT - Example Film')}`, { url: 'https://roxie.com/calendar/' });
  assert.equal(items.length, 1);
  assert.deepEqual(items[0].sessions.map((s) => s.status), ['live', 'sold_out']);
});

test('JSON-LD: one cancelled night of a show on its page cancels that night only', () => {
  const url = 'https://example.org/show/';
  const items = read('jsonld', 'cafedunord', ld(event({ name: 'Example Show', url }), event({ name: 'Cancelled: Example Show', url, startDate: '2027-01-11T19:00:00-08:00' })), { url, step: 'item' });
  assert.equal(items.length, 1);
  assert.deepEqual(items[0].sessions.map((s) => s.status), ['live', 'cancelled']);
});

// ---- A feed that labels local times as UTC ----

test('a feed whose UTC time equals its local time is read as local time in San Francisco', () => {
  const wrong = { timezone: 'UTC+0', start_date: '2027-02-21 09:30:00', utc_start_date: '2027-02-21 09:30:00', end_date: '2027-02-21 13:30:00', utc_end_date: '2027-02-21 13:30:00' };
  assert.deepEqual(feed('fortmason', wrong)[0].sessions, [{ start: '2027-02-21T17:30:00Z', day: null, end: '2027-02-21T21:30:00Z', status: 'live' }]);
  // In summer the offset is 7 hours.
  const summer = { ...wrong, start_date: '2027-07-04 09:30:00', utc_start_date: '2027-07-04 09:30:00', end_date: '2027-07-04 13:30:00', utc_end_date: '2027-07-04 13:30:00' };
  assert.equal(feed('fortmason', summer)[0].sessions[0].start, '2027-07-04T16:30:00Z');
});

test('feeds with right times do not change: San Francisco, and London in winter and summer', () => {
  assert.equal(feed('presidio', {})[0].sessions[0].start, '2027-01-10T18:00:00Z');
  const venue = { venue: 'Example Wharf', address: '1 Example Wharf', city: 'London', geo_lat: '51.4985', geo_lng: '-0.0520' };
  const winter = { venue, start_date: '2027-01-16 10:00:00', utc_start_date: '2027-01-16 10:00:00', end_date: '2027-01-16 13:00:00', utc_end_date: '2027-01-16 13:00:00' };
  assert.deepEqual(feed('thames21', winter)[0].sessions[0], { start: '2027-01-16T10:00:00Z', day: null, end: '2027-01-16T13:00:00Z', status: 'live' });
  const summer = { venue, start_date: '2027-06-19 14:00:00', utc_start_date: '2027-06-19 13:00:00', end_date: '2027-06-19 17:00:00', utc_end_date: '2027-06-19 16:00:00' };
  assert.deepEqual(feed('thames21', summer)[0].sessions[0], { start: '2027-06-19T13:00:00Z', day: null, end: '2027-06-19T16:00:00Z', status: 'live' });
});

// ---- A source's own sentence ----

test('City Guides: an event with no description takes the source\'s sentence, and one with its own keeps it', () => {
  const [bare, own] = feed('cityguides', { description: '' }, { id: 2, description: '<p>A walk past invented murals.</p>' });
  assert.equal(bare.description, 'A free guided walking tour in San Francisco, led by local volunteers from San Francisco City Guides.');
  assert.equal(own.description, 'A walk past invented murals.');
  assert.equal(feed('presidio', { description: '' })[0].description, null, 'a source with no sentence adds nothing');
  const { record } = extract(bare, { source: SOURCE_BY_ID.get('cityguides'), pageUrl: 'https://example.org/', body: '', nowMs: NOW });
  assert.match(record.sourceText, /guided walking tour/, 'the model reads it');
});

// ---- Library audiences ----

const libraryPage = (audiences) => `<article class="event" about="/events/2027/01/09/example-game-day">
  <h2 class="event__title"><a href="#">Example Board Game Day</a></h2><time datetime="2027-01-09T14:00:00-08:00/2027-01-09T16:00:00-08:00">x</time>
  <div class="field field--name-field-event-audience field__items">${audiences.map((a) => `<div class="field__item"><a href="#">${a}</a></div>`).join('')}</div></article>`;
function libraryRecord(audiences) {
  const body = libraryPage(audiences);
  const [item] = read('sfpl', 'sfpl', body, { url: 'https://sfpl.org/events?page=0' });
  return extract(item, { source: SOURCE_BY_ID.get('sfpl'), pageUrl: 'https://sfpl.org/events?page=0', body, nowMs: NOW }).record;
}

test('a library programme for teens or children only is skipped; one that adults can join is kept', () => {
  for (const audiences of [['Teens'], ['Children', 'Teens'], ['Tweens']]) assert.equal(keepOrSkip(libraryRecord(audiences)).decision, 'skip', audiences.join());
  for (const audiences of [[], ['Adults'], ['Teens', 'Adults'], ['Seniors'], ['Families'], ['Everyone'], ['All Ages'],
    ['Teens', 'Tweens', 'Children', 'Toddlers', 'Babies', 'Students', 'Adults']]) assert.equal(keepOrSkip(libraryRecord(audiences)).decision, 'keep', audiences.join());
});

test('a library record staged before the audience was kept is skipped by its description', () => {
  const { audience, ...old } = libraryRecord(['Teens']);
  assert.deepEqual(audience, ['Teens']);
  assert.equal(keepOrSkip(old).decision, 'skip');
  assert.equal(keepOrSkip({ ...old, source: 'presidio' }).decision, 'keep', 'only the library writes that sentence');
});

// ---- Runs of days ----

const DEC = (d) => `2026-12-${d}`;

test('an all-day event over several days gives a day session for each day from today to its last day', () => {
  const [show] = feed('fortmason', { all_day: true, start_date: '2026-12-01 00:00:00', end_date: '2026-12-24 23:59:59' });
  assert.deepEqual(days(show), [DEC(21), DEC(22), DEC(23), DEC(24)]);
  const [coming] = feed('fortmason', { all_day: true, start_date: '2026-12-29 00:00:00', end_date: '2026-12-30 23:59:59' });
  assert.deepEqual(days(coming), [DEC(29), DEC(30)]);
  const [long] = feed('fortmason', { all_day: true, start_date: '2026-12-01 00:00:00', end_date: '2027-03-31 23:59:59' });
  assert.equal(long.sessions.length, 60);
  assert.equal(long.sessions[0].day, DEC(21));
  // One day, and one day written with its end at the next midnight.
  assert.deepEqual(days(feed('fortmason', { all_day: true, start_date: '2026-12-29 00:00:00', end_date: '2026-12-29 23:59:59' })[0]), [DEC(29)]);
  assert.deepEqual(days(feed('fortmason', { all_day: true, start_date: '2026-12-29 00:00:00', end_date: '2026-12-30 00:00:00' })[0]), [DEC(29)]);
});

const page = (node, source = 'cafedunord') => read('jsonld', source, ld(event(node)), { step: 'item' })[0];

test('JSON-LD: an exhibition gives its days; a night that ends after midnight is one session', () => {
  assert.deepEqual(days(page({ startDate: '2026-12-01', endDate: '2026-12-23' })), [DEC(21), DEC(22), DEC(23)]);
  assert.deepEqual(days(page({ '@type': 'ExhibitionEvent', startDate: '2026-12-01T10:00:00-08:00', endDate: '2026-12-23T17:00:00-08:00' })), [DEC(21), DEC(22), DEC(23)]);
  // Not open yet: the first day keeps the clock time the page states.
  const coming = page({ '@type': 'ExhibitionEvent', startDate: '2026-12-28T10:00:00-08:00', endDate: '2026-12-30T17:00:00-08:00' });
  assert.deepEqual(coming.sessions.map((s) => s.start ?? s.day), ['2026-12-28T18:00:00Z', DEC(29), DEC(30)]);
  const night = page({ startDate: '2026-12-31T21:00:00-08:00', endDate: '2027-01-01T04:00:00-08:00' });
  assert.deepEqual(night.sessions, [{ start: '2027-01-01T05:00:00Z', day: null, end: '2027-01-01T12:00:00Z', status: 'live' }]);
});

test('JSON-LD: a weekly course from its first date to its last keeps its first date; a date-only end counts as a day', () => {
  const course = page({ startDate: '2027-01-05T19:00:00-08:00', endDate: '2027-02-09T21:00:00-08:00' });
  assert.deepEqual(course.sessions, [{ start: '2027-01-06T03:00:00Z', day: null, end: null, status: 'live' }]);
  const festival = page({ '@type': ['Event', 'Festival'], startDate: '2026-12-29T10:00:00-08:00', endDate: '2026-12-30' });
  assert.deepEqual(festival.sessions.map((s) => s.start ?? s.day), ['2026-12-29T18:00:00Z', DEC(30)]);
  const sameDay = page({ startDate: '2026-12-29T10:00:00-08:00', endDate: '2026-12-29' });
  assert.deepEqual(sameDay.sessions, [{ start: '2026-12-29T18:00:00Z', day: null, end: null, status: 'live' }]);
});

test('Events Calendar: a malformed event is left out and the rest of the page is read', () => {
  const body = JSON.stringify({ events: [null, feedEvent({ id: 2, title: 7 }), feedEvent({ id: 3, categories: [null] }), feedEvent({ id: 4 })] });
  assert.deepEqual(read('tribe', 'presidio', body).map((i) => i.key), ['4']);
});

test('JSON-LD: an end date the register says to ignore gives no run, and a series on an open listing stays one session', () => {
  const radlett = (node) => read('jsonld', 'radlett', ld(event({ location: { name: 'The Radlett Centre', address: 'Radlett, WD7 8HL' }, ...node })), { step: 'item' })[0];
  assert.equal(radlett({ startDate: '2027-01-02', endDate: '2027-02-15' }).sessions.length, 1);
  assert.equal(page({ startDate: '2026-12-28T19:00:00-08:00', endDate: '2027-06-28T21:00:00-07:00' }, 'eventbrite').sessions.length, 1);
});

test('an open exhibition keeps its fingerprint from day to day, and a long one is staged again within 30 days', () => {
  const at = (nowMs, end) => {
    const source = SOURCE_BY_ID.get('fortmason');
    const [item] = read('tribe', source, JSON.stringify({ events: [feedEvent({ all_day: true, start_date: '2026-12-01 00:00:00', end_date: `${end} 23:59:59` })] }), { nowMs });
    return extract(item, { source, pageUrl: 'https://example.org/', body: '', nowMs }).record;
  };
  const prints = [0, 1, 2, 3].map((d) => fingerprint(at(NOW + d * DAY, '2027-01-31')));
  assert.equal(new Set(prints).size, 1);
  assert.notEqual(prints[0], fingerprint(at(NOW, '2027-02-01')), 'a new last day is a change');
  // A year-long run: never more than 30 reads with one fingerprint, so the stored days reach at least 30 days on.
  const long = Array.from({ length: 90 }, (_, d) => fingerprint(at(NOW + d * DAY, '2028-01-31')));
  assert.ok(new Set(long).size >= 3 && new Set(long).size <= 4, String(new Set(long).size));
});

// ---- Values that must never go live ----

function recordOf(change) {
  const [item] = feed('presidio', { cost: '$10', cost_details: { values: ['10'] } });
  return extract({ ...item, ...change }, { source: SOURCE_BY_ID.get('presidio'), pageUrl: 'https://example.org/', body: '', nowMs: NOW }).record;
}

test('extraction drops a negative or absurd price, an impossible date and a link that is not http', () => {
  assert.equal(recordOf({}).price.cents, 1000);
  for (const cents of [-100, PRICE_MAX + 1, NaN, 12.5]) {
    const r = recordOf({ price: { cents, text: '$?' } });
    assert.equal(r.price, null, String(cents));
    assert.equal(r.evidence.empty.price, 'read_failed');
  }
  assert.deepEqual(recordOf({ price: { cents: null, text: 'donation' } }).price, { cents: null, text: 'donation' });
  const s = (start, day = null, end = null) => ({ start, day, end, status: 'live' });
  const good = s('2027-01-10T18:00:00Z');
  const r = recordOf({ sessions: [s('2027-02-30T18:00:00Z'), s(null, '0000-00-00'), s(null, '2027-02-30'), s('soon'), good, s('2027-01-11T18:00:00Z', null, 'later')] });
  assert.deepEqual(r.sessions, [good, s('2027-01-11T18:00:00Z')]);
  assert.equal(hasRequired(recordOf({ sessions: [s(null, '0000-00-00')] })), false);
  for (const link of ['javascript:alert(1)', 'data:text/html,x', '/events/1', 'mailto:a@example.com']) assert.equal(recordOf({ link }).link, null, link);
  assert.equal(recordOf({ link: 'http://example.com/a' }).link, 'http://example.com/a');
});

test('the texts may hold no web address, email address or phone number', () => {
  assert.deepEqual(textProblems(WRITTEN), []);
  for (const [words, label] of [
    ['See https://example.com/x for more.', 'a web address'], ['See www.example.com for more.', 'a web address'], ['Book at example.co.uk today.', 'a web address'],
    ['Write to host@example.com.', 'an email address'], ['Call (415) 555-0100.', 'a phone number'], ['Call 415.555.0100.', 'a phone number'],
    ['Call +44 20 7946 0000.', 'a phone number'], ['Call 020 7946 0000.', 'a phone number'],
  ]) {
    assert.ok(textProblems({ ...WRITTEN, description: `A band plays. ${words}` }).includes(`description has ${label}`), words);
    assert.ok(textProblems({ ...WRITTEN, profile: `${WRITTEN.profile} ${words}` }).includes(`profile has ${label}`), words);
  }
  assert.deepEqual(textProblems({ ...WRITTEN, description: 'A band from St. Example plays songs of 1970 to 1985 for 2,000 people. People listen.' }), []);
});

test('an open listing\'s texts fail the try when the check gives no usable answer; a venue\'s own do not', async () => {
  const deps = (response) => ({ ai: { run: async () => ({ response }) }, usage: { add() {} } });
  const record = (source) => ({ source, title: 'Example', kind: 'live_shows', genre: null, place: { name: 'Hall' }, sourceText: 'Example.' });
  for (const answer of ['sorry', '{}', '{"ok": true}']) {
    await assert.rejects(checkTexts(deps(answer), record('eventbrite'), WRITTEN), /no usable answer/, answer);
    assert.match((await checkTexts(deps(answer), record('foopee'), WRITTEN)).error, /no usable JSON/, answer);
  }
  await assert.rejects(checkTexts(deps(JSON.stringify({ rewrite: WRITTEN.rewrite, profile: WRITTEN.profile })), record('eventbrite-london'), WRITTEN), /no usable answer/);
  assert.deepEqual((await checkTexts(deps(JSON.stringify(WRITTEN)), record('eventbrite'), WRITTEN)).texts, WRITTEN);
});

test('the write and check calls turn thinking off, so the answer is not spent on it', async () => {
  const asked = [];
  // As Gemma answers on Workers AI: with thinking on, it spends every token on it and the content is empty.
  const run = async (model, input) => {
    asked.push(model);
    const thinks = input.chat_template_kwargs?.enable_thinking !== false;
    return { choices: [{ finish_reason: thinks ? 'length' : 'stop', message: { content: thinks ? '' : JSON.stringify(WRITTEN) } }] };
  };
  const deps = { ai: { run }, usage: { add() {} } };
  const record = { source: 'eventbrite-london', title: 'Example', kind: 'live_shows', genre: null, place: { name: 'Hall' }, sourceText: 'Example.' };
  assert.equal((await checkTexts(deps, record, WRITTEN)).texts.rewrite, WRITTEN.rewrite);
  assert.equal((await writeTexts(deps, record)).texts.description, WRITTEN.description);
  assert.equal(new Set(asked).size, 2, 'two models were asked');
});
