// The source register, in rank order within each city. Each entry says which city it reads for, how to read the
// source, how often, and what its records need. A new source is one entry here; its city's zone, currency and area
// come from the city list (areas.js and worker/src/cities.js). The state of each source (its status, last good run)
// lives in D1 (collector_sources).
//
//   id          stable key, used in item keys and public ids
//   city        the key of its city in CITIES (san_francisco, watford, london): the area its listing check, place
//               search, dates and prices follow. A record still goes live in the area its map point falls in.
//   name        what the admin sees
//   start(now, area)  the first pages of a run: [{ url, step }], step 'list' unless stated. area is the source's
//               city (areas.js), for the local dates some feeds ask for.
//   parser      the parser of list pages: hz19, foopee, tribe, mlb, alamo, ical, jsonld, links, sfpl, tmlist, ape, roxie,
//               seetickets
//   itemParser  the parser of item pages (default jsonld; tmevent for the ticketing-plugin venues)
//   json        the pages are JSON (asks for JSON, and quotes are field values)
//   every       days between runs: 1 daily, 7 weekly, 30 monthly
//   kind        the kind every record of the source has, or null for the kind rules
//   rank        how far its facts are trusted when two sources list one event (default 2, see SOURCE_RANK)
//   browser     the list page loads by script, so the browser reads it (Browser Rendering)
//   required    the facts each record must hold for the run check (default title, time, place)
//   minShare    the share of records with every required fact below which a run fails (default 0.6)
//   recurring   the source gives each date of a repeating event its own item: a record with the title and place of a
//               stored activity (the source's own, or a hand-made one) joins it as more sessions, whatever its date
//               (repeats.js). Never on a source of rank 0, where anyone can post a near-copy. Not on a source whose
//               item already lists every date (alamo, roxie, and venue pages that hold one page a show): a date that
//               such an item drops is cancelled (golive.js applyUpdates)
//   placeRules  tribe only: for a feed whose events carry no venue, rules that read the place from the title or the
//               description (see placeFromRules in parse/feeds.js). An event no rule places is left out.
//   falseDailyRuns  the site writes one timed event, with no end, for each calendar day of a run, on days and at hours
//               the place is shut. An item of that shape is left out (extract.js falseDailyRun)
//   about       a true sentence that says what the source's events are, or a function of the item for a source that
//               lists several kinds (null for a kind it cannot name). It is the description of an event whose page
//               gives none, word for word, so no model guesses from the title (source-line.js)
//   texts       with about: the key of the hand-written rewrite and profile of such an event (source-line.js
//               LINE_TEXTS), or a function of the item
//   aboutAlways with about: the source's own text never describes the event (a film's tagline, say), so the sentence
//               is the description whatever the page says (source-line.js lineTexts). The page's text is still kept on
//               the record.
//   aboutBefore an older about, which records staged with it still hold
//   price       { cents, text, why }: what every event of the source costs, used when the page gives no price
// The parser flags of jsonld (listingJsonLd, listingItems, ignoreEndDate, localZ, defaultPlace), links
// (itemPattern, skipPattern, stripQuery, urlDate), ical (localZ) and tmlist (maxPages) are described in those
// parsers. ape, roxie and seetickets read one page that lists every event, and take the venue from defaultPlace.
import { localDate } from './util.js';

const day = (nowMs, plus, area) => localDate(nowMs + plus * 86400000, area.timeZone);
const tribe = (base, extra = '') => (nowMs, area) => [{ url: `${base}/wp-json/tribe/events/v1/events?start_date=${day(nowMs, 0, area)}&end_date=${day(nowMs, 90, area)}&per_page=50${extra}` }];
// San Francisco Zen Center fills no venue in its events. A title with "CC" is at City Center; a description naming
// the building's street address is too, unless the title says the event is online.
const ZEN_CENTER_CITY_CENTER = { name: 'San Francisco Zen Center, City Center', address: '300 Page St, San Francisco, CA 94102', lat: null, lon: null };
const ZEN_CENTER_PLACE_RULES = [
  { title: /\b(?:CC|City Center)\b/, unless: /\bonline\b(?!\/onsite)/i, place: ZEN_CENTER_CITY_CENTER },
  { text: /\b3[01]0 Page St/i, unless: /\bonline\b|\bGGF\b|Green Gulch/i, place: ZEN_CENTER_CITY_CENTER },
];
// The San Francisco venues whose sites run one WordPress ticketing plugin (parse/tmevent.js): a list page of event
// links, then an event page for each. Every venue's robots.txt asks for a 10 second pause (fetch-rules.js sets it).
// The Independent's home page lists all its events; the others list some on each page and link the next.
const ticketingVenue = ({ id, name, host, place, kind = 'live_shows', ...rest }) => ({
  id, city: 'san_francisco', name: `${name} (venue site)`, parser: 'tmlist', itemParser: 'tmevent', every: 7, recurring: true, kind, maxPages: 8,
  start: () => [{ url: `https://${host}/` }], defaultPlace: { name, address: place, lat: null, lon: null }, ...rest,
});
// The Castro shows films, music and comedy. Its cards' category words (parse/ape.js) say which one an event is. Any
// other category names no kind.
const castroKind = (item) => {
  const words = String(item.category ?? '').split(', ');
  return words.includes('film') ? 'film' : words.includes('live music') ? 'music' : words.includes('comedy') ? 'comedy' : null;
};
const CASTRO = "at the Castro Theatre, a historic theatre in San Francisco's Castro district.";
const CASTRO_ABOUT = { film: `A film screening ${CASTRO}`, music: `A concert ${CASTRO}`, comedy: `A comedy show ${CASTRO}` };
const numbered = (base, count) => Array.from({ length: count }, (_, i) => ({ url: `${base}?page=${i + 1}` }));

// Eventbrite's listing pages for one area: the area's place pages, then each event's own page (JSON-LD). Anyone can
// post on Eventbrite, so it ranks 0, and a run passes with a price on 40% of its items.
const eventbrite = ({ id, city, name, host, places, pages }) => ({
  id, city, name, parser: 'jsonld', itemParser: 'jsonld', every: 1, kind: null, rank: 0, listingJsonLd: true,
  start: () => places.flatMap((p) => numbered(`https://${host}/d/${p}/events/`, pages)),
  required: ['title', 'time', 'place', 'price'], minShare: 0.4,
});

export const SOURCES = Object.freeze([
  // ---- San Francisco ----
  { id: '19hz', city: 'san_francisco', name: '19hz.info Bay Area listing', start: () => [{ url: 'https://19hz.info/eventlisting_BayArea.php' }], parser: 'hz19', every: 1, recurring: true, kind: 'live_shows', rank: 1 },
  { id: 'foopee', city: 'san_francisco', name: 'The List (foopee.com)', start: () => [{ url: 'http://www.foopee.com/punk/the-list/' }], parser: 'foopee', every: 1, recurring: true, kind: 'live_shows', rank: 1 },
  { id: 'presidio', city: 'san_francisco', name: 'Presidio events feed', json: true, parser: 'tribe', every: 7, recurring: true, kind: null, start: tribe('https://wp.presidio.gov'), defaultPlace: { name: 'Presidio of San Francisco', address: 'Presidio, San Francisco, CA', lat: null, lon: null } },
  { id: 'jccsf', city: 'san_francisco', name: 'JCCSF events feed', json: true, parser: 'tribe', every: 7, recurring: true, kind: null, start: tribe('https://www.jccsf.org'), defaultPlace: { name: 'JCCSF', address: '3200 California St, San Francisco, CA 94118', lat: null, lon: null } },
  { id: 'fortmason', city: 'san_francisco', name: 'Fort Mason Center events feed', json: true, parser: 'tribe', every: 7, recurring: true, kind: null, start: tribe('https://fortmason.org'), defaultPlace: { name: 'Fort Mason Center for Arts & Culture', address: '2 Marina Blvd, San Francisco, CA 94123', lat: null, lon: null } },
  { id: 'gggp', city: 'san_francisco', name: 'Gardens of Golden Gate Park events feed', json: true, parser: 'tribe', every: 7, recurring: true, kind: null, start: tribe('https://gggp.org') },
  { id: 'sfzc', city: 'san_francisco', name: 'San Francisco Zen Center events feed', json: true, parser: 'tribe', every: 7, recurring: true, kind: 'wellbeing', start: tribe('https://www.sfzc.org'), placeRules: ZEN_CENTER_PLACE_RULES },
  {
    id: 'cityguides', city: 'san_francisco', name: 'San Francisco City Guides tours feed', json: true, parser: 'tribe', every: 7, recurring: true, kind: 'outdoors', start: tribe('https://www.sfcityguides.org'),
    about: 'A free guided walking tour in San Francisco, led by local volunteers from San Francisco City Guides.', texts: 'walk',
    aboutBefore: 'A guided walking tour led by San Francisco City Guides volunteers.',
    price: { cents: 0, text: 'Free, donations welcome', why: 'City Guides tours are free and take donations; the feed gives no price' },
  },
  {
    id: 'giants', city: 'san_francisco', name: 'Giants home games (MLB schedule data)', json: true, parser: 'mlb', every: 7, recurring: true, kind: 'exercise_and_sport',
    start: (nowMs, area) => [{ url: `https://statsapi.mlb.com/api/v1/schedule?sportId=1&teamId=137&startDate=${day(nowMs, 0, area)}&endDate=${day(nowMs, 120, area)}&hydrate=venue` }],
  },
  {
    id: 'alamo', city: 'san_francisco', name: 'Alamo Drafthouse New Mission (schedule data)', json: true, parser: 'alamo', every: 1, kind: 'film', start: () => [{ url: 'https://drafthouse.com/s/mother/v2/schedule/market/sf' }],
    // The feed gives a film's tagline and rating, and a model reads the tagline as what happens.
    about: "A film screening at Alamo Drafthouse New Mission, a cinema in San Francisco's Mission District.", aboutAlways: true, texts: 'film',
  },
  { id: 'sketchfest', city: 'san_francisco', name: 'SF Sketchfest (sched.com calendar feed)', parser: 'ical', every: 7, recurring: true, kind: 'live_shows', start: () => [{ url: 'https://sfsketchfest2027.sched.com/all.ics' }], home: 'https://sfsketchfest.com/' },
  eventbrite({ id: 'eventbrite', city: 'san_francisco', name: 'Eventbrite San Francisco', host: 'www.eventbrite.com', places: ['ca--san-francisco'], pages: 20 }),
  {
    id: 'funcheap', city: 'san_francisco', name: 'Funcheap SF', parser: 'links', itemParser: 'jsonld', every: 1, recurring: true, kind: null, rank: 1,
    itemPattern: '^https://sf\\.funcheap\\.com/[a-z0-9]+(-[a-z0-9]+){3,}/$', skipPattern: '/(category|tag|city-guide|page|author)/',
    start: (nowMs, area) => Array.from({ length: 14 }, (_, i) => ({ url: `https://sf.funcheap.com/${day(nowMs, i, area).replace(/-/g, '/')}/` })),
  },
  { id: 'sfpl', city: 'san_francisco', name: 'San Francisco Public Library events', parser: 'sfpl', every: 7, recurring: true, kind: null, start: () => [{ url: 'https://sfpl.org/events?page=0' }], maxPages: 40 },
  { id: 'dnalounge', city: 'san_francisco', name: 'DNA Lounge (calendar feed)', parser: 'ical', every: 1, recurring: true, kind: 'live_shows', start: () => [{ url: 'https://cdn.dnalounge.com/calendar/dnalounge.ics' }], home: 'https://www.dnalounge.com/calendar/' },
  { id: 'cafedunord', city: 'san_francisco', name: 'Cafe du Nord', parser: 'links', itemParser: 'jsonld', every: 7, recurring: true, kind: 'live_shows', itemPattern: '^https://cafedunord\\.com/shows/\\d{4}-\\d{2}-\\d{2}-[a-z0-9-]+$', start: () => [{ url: 'https://cafedunord.com/shows' }] },
  { id: '1015folsom', city: 'san_francisco', name: '1015 Folsom', parser: 'links', itemParser: 'jsonld', every: 7, recurring: true, kind: 'live_shows', itemPattern: '^https://1015\\.com/events/[a-z0-9-]+-[0-9a-f]{8}-[0-9a-f]{3}/$', start: () => [{ url: 'https://1015.com/calendar' }], about: "A club night at 1015 Folsom, a nightclub in San Francisco's SoMa.", texts: 'club' },
  // Venue sites. The five on the ticketing plugin share one parser; the Castro and Bill Graham Civic (Another Planet
  // Entertainment) list every coming show on their home page; the Roxie lists its screenings on one calendar page.
  ticketingVenue({ id: 'independent', name: 'The Independent', host: 'www.theindependentsf.com', place: '628 Divisadero St, San Francisco, CA 94117' }),
  ticketingVenue({ id: 'augusthall', name: 'August Hall', host: 'www.augusthallsf.com', place: '420 Mason St, San Francisco, CA 94102', about: 'A concert at August Hall, a music venue near Union Square in San Francisco.', texts: 'music' }),
  ticketingVenue({ id: 'brickandmortar', name: 'Brick and Mortar Music Hall', host: 'www.brickandmortarmusic.com', place: '1710 Mission St, San Francisco, CA 94103', about: "A live music show at Brick and Mortar Music Hall, a small venue in San Francisco's Mission District.", texts: 'music' }),
  ticketingVenue({ id: 'neckofthewoods', name: 'Neck of the Woods', host: 'www.neckofthewoodssf.com', place: '406 Clement St, San Francisco, CA 94118', about: "A night at Neck of the Woods, a bar and live music venue in San Francisco's Richmond District.", texts: 'bar' }),
  ticketingVenue({ id: 'bimbos', name: "Bimbo's 365 Club", host: 'bimbos365club.com', place: '1025 Columbus Ave, San Francisco, CA 94133' }),
  { id: 'castro', city: 'san_francisco', name: 'The Castro Theatre (venue site)', parser: 'ape', every: 7, recurring: true, kind: null, start: () => [{ url: 'https://thecastro.com/' }], defaultPlace: { name: 'The Castro Theatre', address: '429 Castro St, San Francisco, CA 94114', lat: null, lon: null }, about: (item) => CASTRO_ABOUT[castroKind(item)] ?? null, texts: castroKind },
  { id: 'billgrahamcivic', city: 'san_francisco', name: 'Bill Graham Civic Auditorium (venue site)', parser: 'ape', every: 7, recurring: true, kind: 'live_shows', start: () => [{ url: 'https://billgrahamcivic.com/' }], defaultPlace: { name: 'Bill Graham Civic Auditorium', address: '99 Grove St, San Francisco, CA 94102', lat: null, lon: null }, about: "A show at Bill Graham Civic Auditorium, a large venue in San Francisco's Civic Center.", texts: 'show' },
  { id: 'roxie', city: 'san_francisco', name: 'Roxie Theater (calendar page)', parser: 'roxie', every: 7, kind: 'film', start: () => [{ url: 'https://roxie.com/calendar/' }], defaultPlace: { name: 'Roxie Theater', address: '3117 16th St, San Francisco, CA 94103', lat: null, lon: null }, about: "A film screening at the Roxie Theater, an independent cinema in San Francisco's Mission District.", texts: 'film' },
  { id: 'gamh', city: 'san_francisco', name: 'Great American Music Hall (calendar page)', parser: 'seetickets', every: 7, recurring: true, kind: 'live_shows', start: () => [{ url: 'https://gamh.com/calendar/' }], defaultPlace: { name: 'Great American Music Hall', address: "859 O'Farrell St, San Francisco, CA 94109", lat: null, lon: null }, about: 'A concert at the Great American Music Hall, a historic music venue in San Francisco.', texts: 'music' },
  { id: 'biscuitsandblues', city: 'san_francisco', name: 'Biscuits and Blues', parser: 'links', itemParser: 'jsonld', every: 7, recurring: true, kind: 'live_shows', itemPattern: '^https://www\\.biscuitsandblues\\.com/find-a-show/\\d{8}[a-z0-9]+$', urlDate: '/(\\d{4})(\\d{2})(\\d{2})[a-z0-9]+$', start: () => [{ url: 'https://www.biscuitsandblues.com/find-a-show' }], about: 'A live blues show at Biscuits and Blues, a music club near Union Square in San Francisco.', texts: 'blues' },

  // ---- London ----
  // Each UK source below was read once through fetch.py on 15 December 2026 (robots.txt allowed it), and its parser
  // passes a made-up page shaped like that read.
  { id: 'thames21', city: 'london', name: 'Thames21 events feed', json: true, parser: 'tribe', every: 1, recurring: true, kind: null, start: () => [{ url: 'https://www.thames21.org.uk/wp-json/tribe/events/v1/events?per_page=50' }] },
  { id: 'vortex', city: 'london', name: 'Vortex Jazz Club (calendar feed)', parser: 'ical', every: 1, recurring: true, kind: 'live_shows', start: () => [{ url: 'https://www.vortexjazz.co.uk/events/?ical=1' }], home: 'https://www.vortexjazz.co.uk/events/' },
  { id: 'conwayhall', city: 'london', name: 'Conway Hall', parser: 'jsonld', every: 1, kind: null, listingJsonLd: true, listingItems: true, start: () => [{ url: 'https://www.conwayhall.org.uk/whats-on/' }] },
  { id: 'arcola', city: 'london', name: 'Arcola Theatre', parser: 'links', itemParser: 'jsonld', every: 1, kind: 'live_shows', itemPattern: '^https://www\\.arcolatheatre\\.com/event/[a-z0-9-]+/$', start: () => [{ url: 'https://www.arcolatheatre.com/whats-on/' }] },
  // Its RSS feed left every item's link empty on 19 December 2026, so the run reads the three pages of its listing of
  // upcoming events (9 events a page), then each event page's JSON-LD Event.
  {
    id: 'britishlibrary', city: 'london', name: 'British Library events', parser: 'links', itemParser: 'jsonld', every: 1, kind: null,
    itemPattern: '^https://events\\.bl\\.uk/events/[a-z0-9-]+$', start: () => ['', '?page=2', '?page=3'].map((q) => ({ url: `https://events.bl.uk/${q}` })),
  },
  // Its event pages answer 406, so the listing's own events are the items. Wembley lies in both covers and nearer
  // London's centre, so it is a London source: its addresses name Wembley and no postcode, which only London's
  // address check knows.
  { id: 'ovoarena', city: 'london', name: 'OVO Arena Wembley', parser: 'jsonld', every: 7, kind: null, listingJsonLd: true, listingItems: true, start: () => [{ url: 'https://www.ovoarena.co.uk/events' }] },
  eventbrite({ id: 'eventbrite-london', city: 'london', name: 'Eventbrite London', host: 'www.eventbrite.co.uk', places: ['united-kingdom--london'], pages: 20 }),

  // ---- The Watford area ----
  {
    id: 'thehorn', city: 'watford', name: 'The Horn, St Albans', parser: 'links', itemParser: 'jsonld', every: 1, kind: 'live_shows', recurring: true, stripQuery: true,
    itemPattern: '^https://www\\.thehorn\\.co\\.uk/full-listings/[a-z0-9-]+$', start: () => [{ url: 'https://www.thehorn.co.uk/full-listings' }],
    defaultPlace: { name: 'The Horn', address: 'Victoria Street, St Albans, AL1 3TE', lat: 51.75042, lon: -0.32892 },
    about: 'A music night at The Horn, a pub and live music venue in St Albans.', texts: 'music',
  },
  {
    id: 'radlett', city: 'watford', name: 'The Radlett Centre', parser: 'links', itemParser: 'jsonld', every: 1, kind: null, ignoreEndDate: true,
    itemPattern: '^https://www\\.radlettcentre\\.co\\.uk/What-s-On/(Music|Comedy|Theatre|Family|Film|Dance|Talks)/[A-Za-z0-9-]+$', start: () => [{ url: 'https://www.radlettcentre.co.uk/' }],
    defaultPlace: { name: 'The Radlett Centre', address: '1 Aldenham Avenue, Radlett, WD7 8HL', lat: 51.68012, lon: -0.32035 },
  },
  {
    id: 'harrowarts', city: 'watford', name: 'Harrow Arts Centre', parser: 'links', itemParser: 'jsonld', every: 7, kind: null, falseDailyRuns: true,
    itemPattern: '^https://harrowarts\\.com/events/[a-z0-9-]+$', start: () => [{ url: 'https://harrowarts.com/whats-on' }],
    defaultPlace: { name: 'Harrow Arts Centre', address: '171 Uxbridge Road, Hatch End, HA5 4EA', lat: 51.60842, lon: -0.36369 },
  },
  {
    id: 'headstone', city: 'watford', name: 'Headstone Manor and Museum', parser: 'links', itemParser: 'jsonld', every: 7, kind: null,
    itemPattern: '^https://headstonemanor\\.org/events/[a-z0-9-]+$', start: () => [{ url: 'https://headstonemanor.org/whats-on/' }],
    defaultPlace: { name: 'Headstone Manor and Museum', address: 'Headstone Recreation Ground, Pinner View, Harrow, HA2 6PX', lat: 51.59369, lon: -0.3527 },
  },
  eventbrite({
    id: 'eventbrite-watford', city: 'watford', name: 'Eventbrite, the Watford area', host: 'www.eventbrite.co.uk', pages: 3,
    places: ['watford', 'st-albans', 'harrow', 'hemel-hempstead', 'borehamwood', 'rickmansworth'].map((t) => `united-kingdom--${t}`),
  }),
]);

export const SOURCE_BY_ID = new Map(SOURCES.map((s) => [s.id, s]));

// How far the collector trusts a source's facts about an event, when two sources list the same one. Anyone can post
// on an open listing site, so a copy there must never decide the facts of a venue's own event. Each entry's rank:
//   2  the venue's or organiser's own site or feed (the default)
//   1  a curated listing that people at the site keep (19hz, The List, Funcheap)
//   0  an open listing site where anyone can post (Eventbrite)
export const SOURCE_RANK = Object.freeze(Object.fromEntries(SOURCES.filter((s) => Number.isInteger(s.rank)).map((s) => [s.id, s.rank])));
export const rankOf = (sourceId) => SOURCE_RANK[sourceId] ?? 2;

// The ids of the sources that read for each city.
export const SOURCES_BY_CITY = Object.freeze(SOURCES.reduce((out, s) => ({ ...out, [s.city]: [...(out[s.city] ?? []), s.id] }), {}));

export const REQUIRED_DEFAULT = Object.freeze(['title', 'time', 'place']);
export const MIN_SHARE_DEFAULT = 0.6;

// True when a source is due on day dayMs given its last run's start (UTC text or null).
export function isDue(source, lastStartedAt, nowMs) {
  if (!lastStartedAt) return true;
  const last = Date.parse(lastStartedAt);
  // A run started in the last 20 hours counts as today's, whatever the clock says.
  return nowMs - last >= source.every * 86400000 - 4 * 3600000;
}
