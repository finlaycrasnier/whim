// The cities Whim recommends in, and every fact that differs by city. This is the only place that names a city:
// matching, the connector, the card build and the load script read their per-city values from here. A new city
// needs one new entry in CITIES and its records in planning/data (file names that start with its filePrefix).
//
// Each city:
//   key            the value of activities.city and people.city
//   name           the city's name in plain text
//   filePrefix     the start of its record files in planning/data: "sf" reads sf-records.json and sf-*-records.json
//   timeZone       the IANA zone of its activities, and of a request that sends no time_zone
//   centre         the start point of a request that names no place and has no home point inside the cover
//                  (PROVISIONAL, a central point)
//   coverKm        PROVISIONAL. How far from the centre the city covers. A point belongs to the nearest centre whose
//                  own coverKm reaches it, and to no city when none does.
//   currency       the ISO code of its prices. A budget from Muse is in this currency.
//   minorPerUnit   minor units (cents, pence) in one unit of the currency
//   closedWhenUnstated  local month-days ('12-25') on which a place offered through its opening hours counts as
//                  closed: public holidays when most venues shut and few records say so. Open land (hours_kind
//                  always_open) and dated sessions are not affected.
//   publicTransport PROVISIONAL. How long a trip by public transport takes (matching/travel.js): the straight-line
//                  distance times detourFactor, at kmPerHour for each band of that distance (each band runs up to
//                  upToKm from the start), plus waitMinutes.
//   usualSpend     PROVISIONAL. The usual spend in minor units (see USUAL_SPEND_CENTS in matching/provisional.js).
//   locale         the locale its dates follow
//   dayFirst       true when a date reads day, then month (12 Dec), false for month, then day (Dec 12)
//   placeNames     names that mean this city in a home_area, matched as whole words in any case. Only a fallback for
//                  an agent that sends no home_location: the map point decides where it is sent.

import { distanceKm } from './geo.js';

export const CITIES = Object.freeze({
  san_francisco: Object.freeze({
    key: 'san_francisco',
    name: 'San Francisco',
    filePrefix: 'sf',
    timeZone: 'America/Los_Angeles',
    // Union Square.
    centre: Object.freeze({ latitude: 37.788, longitude: -122.4075 }),
    coverKm: 80,
    closedWhenUnstated: Object.freeze(['12-25', '01-01']),
    // The first guess from before the second city: buses and Muni at 15 km/h by street, plus a 10-minute wait.
    publicTransport: Object.freeze({
      detourFactor: 1.3,
      waitMinutes: 10,
      bands: Object.freeze([Object.freeze({ upToKm: Infinity, kmPerHour: 15 })]),
    }),
    currency: 'USD',
    minorPerUnit: 100,
    // The median paid price in the catalogue, measured on 11 December 2026 ($28.52). The owner chose on
    // 11 December 2026 to start from the catalogue's typical price and not ask the person.
    usualSpend: 2800,
    locale: 'en-US',
    dayFirst: false,
    placeNames: Object.freeze(['San Francisco', 'SF', 'Bay Area', 'Oakland', 'Berkeley', 'Daly City']),
  }),
  watford: Object.freeze({
    key: 'watford',
    name: 'Watford',
    filePrefix: 'watford',
    timeZone: 'Europe/London',
    // Watford town centre.
    centre: Object.freeze({ latitude: 51.6565, longitude: -0.3963 }),
    // Reaches Hatch End and Harrow, and stops short of Reading and Luton. Its cover overlaps London's: a point in
    // both belongs to the nearer centre, so Wembley and central London go to London.
    coverKm: 30,
    closedWhenUnstated: Object.freeze(['12-25', '12-26', '01-01']),
    // Buses for the first 6 km, then rail (Watford Junction to Euston is 25 km in about 20 minutes). The speeds are
    // over the straight-line distance and hold the detour, so detourFactor is 1. 25 km takes 63 minutes with the wait.
    publicTransport: Object.freeze({
      detourFactor: 1,
      waitMinutes: 10,
      bands: Object.freeze([Object.freeze({ upToKm: 6, kmPerHour: 15 }), Object.freeze({ upToKm: Infinity, kmPerHour: 40 })]),
    }),
    currency: 'GBP',
    minorPerUnit: 100,
    // PROVISIONAL first guess (£15). The 10 paid Watford records in planning/data on 14 December 2026 have a median of
    // £13.50, too few to set it. Measure it on the loaded catalogue, as for San Francisco, and set it again.
    usualSpend: 1500,
    locale: 'en-GB',
    dayFirst: true,
    placeNames: Object.freeze([
      'Watford', 'Bushey', 'Oxhey', 'Garston', 'Leavesden', 'Croxley', 'Rickmansworth', 'Chorleywood', 'Abbots Langley',
      'Kings Langley', 'Radlett', 'Borehamwood', 'Elstree', 'St Albans', 'Hemel', 'Berkhamsted', 'Northwood', 'Pinner',
      'Harrow', 'Stanmore', 'Ruislip', 'Hertfordshire', 'Herts',
    ]),
  }),
  london: Object.freeze({
    key: 'london',
    name: 'London',
    filePrefix: 'london',
    timeZone: 'Europe/London',
    // Charing Cross.
    centre: Object.freeze({ latitude: 51.5074, longitude: -0.1278 }),
    // Reaches Croydon, Wembley and the edge of Greater London, and stops short of Brighton.
    coverKm: 25,
    closedWhenUnstated: Object.freeze(['12-25', '12-26', '01-01']),
    // PROVISIONAL first guess: Tube, Overground and buses at 25 km/h over the straight-line distance, plus a 10-minute
    // wait. 10 km takes 34 minutes. Measure it against journey planner times and set it again.
    publicTransport: Object.freeze({
      detourFactor: 1,
      waitMinutes: 10,
      bands: Object.freeze([Object.freeze({ upToKm: Infinity, kmPerHour: 25 })]),
    }),
    currency: 'GBP',
    minorPerUnit: 100,
    // PROVISIONAL first guess (£20), before any London record is loaded. Measure it on the loaded catalogue, as for
    // San Francisco, and set it again.
    usualSpend: 2000,
    locale: 'en-GB',
    dayFirst: true,
    placeNames: Object.freeze([
      'London', 'Camden', 'Greenwich', 'Hackney', 'Hammersmith', 'Fulham', 'Islington', 'Kensington', 'Chelsea',
      'Lambeth', 'Lewisham', 'Southwark', 'Tower Hamlets', 'Wandsworth', 'Westminster', 'Wembley',
    ]),
  }),
});

const LIST = Object.freeze(Object.values(CITIES));

// The money sign for each currency code. A code with no sign is written after the amount (12 EUR).
export const CURRENCY_SIGNS = Object.freeze({ USD: '$', GBP: '£', EUR: '€' });

// The city with this key, or null.
export const cityByKey = (key) => (typeof key === 'string' && Object.prototype.hasOwnProperty.call(CITIES, key) ? CITIES[key] : null);

// The time zone of a city's activities. An activity row always has a known city (the load script refuses any other),
// so UTC is only a guard and never a guess at a city.
export const cityTimeZone = (key) => cityByKey(key)?.timeZone ?? 'UTC';

// The city whose record files start with this prefix ("sf", "sf-collected", "watford", "london"), or null.
export function cityFromFilePrefix(prefix) {
  return LIST.find((c) => prefix === c.filePrefix || prefix.startsWith(`${c.filePrefix}-`)) ?? null;
}

// True when a point lies inside a city's own cover.
export const coversPoint = (city, point) => distanceKm(point, city.centre) <= city.coverKm;

// The city of a map point: the nearest centre whose own coverKm reaches it, or null when none does.
export function cityNear(point) {
  let best = null;
  let bestKm = Infinity;
  for (const c of LIST) {
    const km = distanceKm(point, c.centre);
    if (km <= c.coverKm && km < bestKm) {
      best = c;
      bestKm = km;
    }
  }
  return best;
}

// Lower case, apostrophes dropped (King's becomes kings), every other mark a space, runs of spaces as one.
const normalise = (text) => ` ${text.toLowerCase().replace(/['’]/g, '').replace(/[^a-z0-9]+/g, ' ').trim()} `;

const NAME_PATTERNS = new Map(
  LIST.map((c) => [c.key, c.placeNames.map((n) => normalise(n))]),
);

// The city a home_area names, or null. Each place name matches as whole words in any case. A city found only by its
// own name, after a specific place of another city whose cover overlaps its own ("Harrow, London", "Harrow London,
// UK"), is the address's wider area, so the city of the specific place wins. Otherwise text that names places in two
// cities ("Watford and Camden") names no city: Whim cannot tell which one is home.
export function cityFromPlaceName(text) {
  if (typeof text !== 'string' || text.trim() === '') return null;
  const words = normalise(text);
  const found = LIST.filter((c) => NAME_PATTERNS.get(c.key).some((n) => words.includes(n)));
  const own = (c) => normalise(c.name);
  const placesOf = (c) => NAME_PATTERNS.get(c.key).filter((n) => n !== own(c) && words.includes(n));
  const overlaps = (c, o) => distanceKm(c.centre, o.centre) < c.coverKm + o.coverKm;
  const wider = (c) =>
    placesOf(c).length === 0 &&
    found.some((o) => o !== c && overlaps(c, o) && placesOf(o).some((n) => words.indexOf(n) < words.indexOf(own(c))));
  const specific = found.length > 1 ? found.filter((c) => !wider(c)) : found;
  return specific.length === 1 ? specific[0] : null;
}

// The canonical name of an IANA zone (a link such as US/Pacific gives America/Los_Angeles), or the name as sent.
function canonicalZone(timeZone) {
  try {
    return new Intl.DateTimeFormat('en-US', { timeZone }).resolvedOptions().timeZone;
  } catch {
    return timeZone;
  }
}

// True when a request's time zone is another zone than the city's, so the person is somewhere else.
export const isOtherZone = (city, timeZone) => canonicalZone(timeZone) !== canonicalZone(city.timeZone);
