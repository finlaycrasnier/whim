// The areas the collector reads for: one per city in the connector's city list (worker/src/cities.js), which holds
// each city's zone, centre, cover and currency. This file adds only what the collector needs on top: how prompts
// name the area, how an address shows it is in the area, and how a place search is bounded. A new city needs one
// entry in CITIES and one here; a test checks that the two lists match.
//
//   words          the area in words, for the model prompts ("one activity in the Watford area")
//   country        the ISO country code of OpenStreetMap's place search (countrycodes)
//   box            optional. A tighter box than the cover for the listing check and the place search. San Francisco
//                  keeps the city box it had before other cities, so its catalogue stays the city itself.
//   addressRe      an address in the area: it names the area or one of its towns, or holds one of its postcodes
//   namedRe        a place search query that already names a town, so no town is appended (San Francisco: the
//                  city's name only, as before other cities; the UK areas: addressRe)
//   searchTown     what the place search appends to a query that names no town and no postcode of any area in the
//                  same country
//   idPrefix       the start of the public id of a record that goes live in the area. San Francisco keeps sfc, the
//                  prefix of the ids already live
import { CITIES, cityNear, coversPoint } from '../../worker/src/cities.js';

const words = (names) => new RegExp(`\\b(?:${names.map((n) => n.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+')).join('|')})\\b`, 'i');
// A full UK postcode (outward and inward code) in one of the given postcode areas.
const postcodes = (areas) => new RegExp(`\\b(?:${areas.join('|')})\\d{1,2}[a-z]?\\s*\\d[a-z]{2}\\b`, 'i');
const either = (...res) => ({ test: (text) => res.some((re) => re.test(text)) });

// London's postcode areas, inner and outer. Several reach past the cover (Kent, Surrey, Essex); the map point decides.
const LONDON_POSTCODES = ['EC', 'WC', 'NW', 'SE', 'SW', 'BR', 'CR', 'DA', 'EN', 'HA', 'IG', 'KT', 'RM', 'SM', 'TW', 'UB', 'E', 'N', 'W'];
// The Watford area's: Watford and Borehamwood (WD), St Albans (AL), Hemel Hempstead (HP), Harrow (HA), Potters Bar (EN).
const WATFORD_POSTCODES = ['WD', 'AL', 'HP', 'HA', 'EN'];

export const AREAS = Object.freeze({
  san_francisco: Object.freeze({
    words: 'San Francisco',
    country: 'us',
    box: Object.freeze({ south: 37.703, north: 37.835, west: -122.53, east: -122.35 }),
    addressRe: either(/san francisco|\bs\.?f\.?\b|\bca 941\d\d\b/i, /\b941\d\d\b/),
    namedRe: /san francisco/i,
    searchTown: 'San Francisco, CA',
    idPrefix: 'sfc',
  }),
  watford: Object.freeze({
    words: 'the Watford area',
    country: 'gb',
    box: null,
    addressRe: either(words([CITIES.watford.name, ...CITIES.watford.placeNames, 'Hemel Hempstead', 'Potters Bar', 'Hertsmere']), postcodes(WATFORD_POSTCODES)),
    searchTown: 'Watford',
    idPrefix: 'wfc',
  }),
  london: Object.freeze({
    words: 'London',
    country: 'gb',
    box: null,
    addressRe: either(words([CITIES.london.name, ...CITIES.london.placeNames]), postcodes(LONDON_POSTCODES)),
    searchTown: 'London',
    idPrefix: 'ldnc',
  }),
});

// A city of CITIES with the collector's facts for it, or null.
const MERGED = new Map(Object.keys(CITIES).filter((k) => AREAS[k]).map((k) => [k, Object.freeze({ ...CITIES[k], namedRe: AREAS[k].addressRe, ...AREAS[k] })]));
export const areaByKey = (key) => MERGED.get(key) ?? null;
export const AREA_LIST = Object.freeze([...MERGED.values()]);

// The area of a register entry. Every entry names its city; an unknown city is an error in the register.
export function areaOf(source) {
  const area = areaByKey(source?.city);
  if (!area) throw new Error(`source ${source?.id} has no known city (${source?.city})`);
  return area;
}

// True when a text is only the name of an area or one of its towns ("Harrow", "London"): a location that says where,
// not which venue.
const TOWNS = new Set(AREA_LIST.flatMap((a) => [a.name, ...a.placeNames]).map((n) => n.toLowerCase()));
export const isTownName = (text) => typeof text === 'string' && TOWNS.has(text.trim().replace(/\s+/g, ' ').toLowerCase());

export const hasPoint = (place) => Number.isFinite(place?.lat) && Number.isFinite(place?.lon);
const pointOf = (place) => ({ latitude: place.lat, longitude: place.lon });

// True when a map point is in an area: inside its cover, and inside its box when it has one.
export function pointInArea(place, area) {
  if (!coversPoint(area, pointOf(place))) return false;
  const b = area.box;
  return !b || (place.lat >= b.south && place.lat <= b.north && place.lon >= b.west && place.lon <= b.east);
}

// The listing check: true when an item's map point, or else its address, is in the source's area. An item with
// neither passes, and the location step decides later.
export function inArea(place, area) {
  if (hasPoint(place)) return pointInArea(place, area);
  const address = `${place.address ?? ''}`;
  if (address === '') return true;
  return area.addressRe.test(address);
}

// The area a located record goes live in: the nearest centre whose cover reaches its point (cityNear), or null when
// none does. A box only narrows the listing check and the place search, so a San Francisco venue that the register
// places just outside the city box still goes live, as before other cities.
export function areaAt(place) {
  if (!hasPoint(place)) return null;
  const city = cityNear(pointOf(place));
  return city ? areaByKey(city.key) : null;
}

// The areas whose cover meets this one's, itself first. A record from a London source may be stored under Watford,
// so the merge check reads both.
export function nearbyAreas(area) {
  const km = (a, b) => {
    const rad = Math.PI / 180;
    const x = (b.centre.longitude - a.centre.longitude) * rad * Math.cos(((a.centre.latitude + b.centre.latitude) / 2) * rad);
    const y = (b.centre.latitude - a.centre.latitude) * rad;
    return Math.sqrt(x * x + y * y) * 6371;
  };
  return [area, ...AREA_LIST.filter((o) => o.key !== area.key && km(area, o) < area.coverKm + o.coverKm)];
}

// The place search's box, as west,north,east,south: the area's own box, or the square around its centre that holds
// its cover.
export function viewbox(area) {
  if (area.box) return `${area.box.west},${area.box.north},${area.box.east},${area.box.south}`;
  const { latitude, longitude } = area.centre;
  const dLat = area.coverKm / 111.32;
  const dLon = area.coverKm / (111.32 * Math.cos((latitude * Math.PI) / 180));
  const f = (n) => n.toFixed(3);
  return `${f(longitude - dLon)},${f(latitude + dLat)},${f(longitude + dLon)},${f(latitude - dLat)}`;
}

// A search text with the area's town, when the text names no town and no postcode of any area in the same country.
// So a St Albans address is searched as it is, never with "Watford" added.
const withTown = (q, area) => (AREA_LIST.some((a) => a.country === area.country && a.namedRe.test(q)) ? q : `${q}, ${area.searchTown}`);

// The place search's query: the place's name and address, and the area's town (withTown).
export function placeQuery(place, area) {
  const parts = [place.name, place.address && place.address !== area.name ? place.address : null];
  return withTown(parts.filter(Boolean).join(', '), area);
}

// A name that says no venue is known, so there is nothing more to search for.
const NO_VENUE_RE = /\b(?:tba|tbc|tbd|to be (?:announced|confirmed)|(?:multiple|various) (?:venues|locations))\b|^\s*(?:all over\b|various\s*$)/i;
// A part of an address, between commas, that starts with a house number and a street: "3200 California Street",
// "10-12a High St", "3225 22nd Street". A postcode or "1st Floor" is none.
const HOUSE_RE = /(?:^|,)\s*\d+[a-z]?(?:\s*[-–/]\s*\d+[a-z]?)?\s+(?:\p{L}|\d+(?:st|nd|rd|th)\b)/iu;

// The place search's second query, for a place the first did not find: the search finds nothing when a name it does
// not know is joined to a good address. An address with a house number is searched alone, and any other place by its
// name without a leading "The". Returns { query, name } or null. name is null for an address query; for a name query
// it is the place's name, which a hit's own name must match (sameName).
export function secondQuery(place, area) {
  const name = (place.name ?? '').trim();
  if (NO_VENUE_RE.test(name)) return null;
  if (HOUSE_RE.test(place.address ?? '')) return { query: withTown(place.address, area), name: null };
  const text = name.replace(/^the\s+/i, '');
  return text ? { query: withTown(text, area), name } : null;
}

// The place search's last query, for a UK place that the others did not find: the full postcode of its address, or of
// its name. A UK postcode covers about 15 homes, so its middle is close enough for travel times and the area check. A
// US zip code covers a district, so it is no use here. Returns "WD18 0AE" or null.
const UK_POSTCODE_RE = /\b([a-z]{1,2}\d[a-z\d]?)\s*(\d[a-z]{2})\b/gi;
export function postcodeQuery(place, area) {
  if (area.country !== 'gb') return null;
  const found = [place.address, place.name].flatMap((text) => [...String(text ?? '').matchAll(UK_POSTCODE_RE)].slice(-1));
  return found.length ? `${found[0][1]} ${found[0][2]}`.toUpperCase() : null;
}

// The words of a name: lower case, with no accents, no punctuation and no leading "the".
const nameWords = (text) => ` ${String(text ?? '').toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^\p{L}\p{N}]+/gu, ' ')} `
  .replace(/^ the /, ' ').trim().split(' ').filter(Boolean);

// True when a hit's own name is the place's name, so a name query cannot land on another building ("Independent"
// found "10th Street Car Wash"). Every word of the place's name, less the area's town, is in the hit's name; or every
// word of a hit's name of two words or more is in the place's name. So "OVO Arena, Wembley" takes "OVO Arena Wembley".
export function sameName(placeName, hitName, area) {
  const town = ` ${nameWords(area.name).join(' ')} `;
  const place = ` ${nameWords(placeName).join(' ')} `.split(town).join(' ').trim().split(' ').filter(Boolean);
  const hit = nameWords(hitName);
  return (place.length > 0 && place.every((w) => hit.includes(w))) || (hit.length >= 2 && hit.every((w) => place.includes(w)));
}
