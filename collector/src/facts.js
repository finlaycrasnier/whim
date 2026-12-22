// Plain-code facts of a new record (collector plan, section 2): merge with a stored activity, location, sentiment and
// the normal reach and price. No model reads anything here.
import { readPage } from './fetch-routine.js';
import { siteOf } from './fetch-rules.js';
import { siteStore } from './site-store.js';
import { MAX_DELAY_S, ServiceFault } from './jobs.js';
import { SOURCE_BY_ID } from './sources.js';
import { areaByKey, nearbyAreas, placeQuery as areaQuery, pointInArea, postcodeQuery, sameName, secondQuery, viewbox } from './areas.js';
import { localDate, titleWords, utcText } from './util.js';

// The area of the source a record came from: its dates, currency and place search. Records staged before other
// cities carry no sourceCity; they are San Francisco's.
export function homeArea(record) {
  return areaByKey(record?.sourceCity ?? SOURCE_BY_ID.get(record?.source)?.city ?? 'san_francisco') ?? areaByKey('san_francisco');
}

// ---- Merge ----

// The window within which two starts count as the same session.
export const MERGE_WINDOW_MS = 15 * 60 * 1000;

const placeWords = (name) => titleWords(name).filter((w) => !['san', 'francisco', 'club', 'theatre', 'theater', 'bar', 'lounge', 'hall', 'room'].includes(w)).join(' ');

function metres(a, b) {
  const rad = Math.PI / 180;
  const x = (b.lon - a.lon) * rad * Math.cos(((a.lat + b.lat) / 2) * rad);
  const y = (b.lat - a.lat) * rad;
  return Math.sqrt(x * x + y * y) * 6371000;
}

// True when two places are the same venue: the same name once common words are dropped, or map points within 150 m.
export function sameVenue(a, b) {
  const pa = placeWords(a.name ?? '');
  const pb = placeWords(b.name ?? '');
  if (pa && pb && (pa === pb || (pa.length >= 4 && pb.includes(pa)) || (pb.length >= 4 && pa.includes(pb)))) return true;
  if ([a.lat, a.lon, b.lat, b.lon].every(Number.isFinite)) return metres(a, b) <= 150;
  return false;
}

// True when two titles name the same thing: every word of the shorter title is in the longer one, or they share at
// least 60% of their words. A pair that is not close stays apart (design: unsure pairs stay apart).
export function closeTitles(a, b) {
  const wa = new Set(titleWords(a));
  const wb = new Set(titleWords(b));
  if (wa.size === 0 || wb.size === 0) return false;
  const [small, big] = wa.size <= wb.size ? [wa, wb] : [wb, wa];
  const shared = [...small].filter((w) => big.has(w)).length;
  if (shared === small.size && small.size >= 2) return true;
  return shared / new Set([...wa, ...wb]).size >= 0.6;
}

// The same title, word for word once common words are dropped: the test for nights of one recurring event.
const sameTitle = (a, b) => titleWords(a).join(' ') === titleWords(b).join(' ') && titleWords(a).length > 0;

// The most candidates findMerge compares, and the most title words that order them.
const MERGE_CANDIDATES = 200;
const TITLE_WORDS_ASKED = 8;

// The stored activity a new record repeats: the same venue, a start within 15 minutes and a close title. It looks in
// the source's area and the areas whose cover meets it, because a record from a London source near Harrow is stored
// under Watford. For a recurring source (one page per night), a stored record of the same source with the same title
// and venue is the same activity whatever its dates. Returns the activity row or null.
//
// Hundreds of events start at 19:30 on a Friday across London and Watford, so the query puts the titles that share
// the most words with the record first and only then cuts the list at MERGE_CANDIDATES. The words are bound values and
// not a json_each, whose rows D1 would count for each candidate.
export async function findMerge(db, record) {
  const home = homeArea(record).key;
  const cities = JSON.stringify(nearbyAreas(homeArea(record)).map((a) => a.key));
  const timed = record.sessions.filter((s) => s.start).map((s) => Date.parse(s.start)).sort((x, y) => x - y);
  const days = record.sessions.filter((s) => s.day).map((s) => s.day);
  const place = record.place;
  const pointed = [place.lat, place.lon].every(Number.isFinite);
  const venueMatch = (c) => (c.city === home
    ? sameVenue(place, { name: c.place_name, lat: c.latitude, lon: c.longitude })
    : pointed && [c.latitude, c.longitude].every(Number.isFinite) && metres(place, { lat: c.latitude, lon: c.longitude }) <= 150);
  // The longest words say the most. Each query binds them after its own values, from the number first.
  const words = [...new Set(titleWords(record.title))].sort((a, b) => b.length - a.length).slice(0, TITLE_WORDS_ASKED);
  const shared = (first) => words.map((_, i) => `(instr(lower(a.title), ?${i + first}) > 0)`).join(' + ');
  const cut = (first) => `GROUP BY a.id ORDER BY ${words.length ? `${shared(first)} DESC, ` : ''}a.id LIMIT ${MERGE_CANDIDATES}`;
  if (SOURCE_BY_ID.get(record.source)?.recurring === true && place.name) {
    // The source writes its venue one way, so the place name finds its records (index activities_place_city).
    const own = await db.all(
      `SELECT a.id, a.title, a.city, a.place_name, a.latitude, a.longitude FROM activities a
       WHERE lower(a.place_name) = lower(?1) AND a.city IN (SELECT value FROM json_each(?3)) AND a.merged_into_id IS NULL
         AND EXISTS (SELECT 1 FROM collector_items ci WHERE ci.activity_id = a.id AND ci.owner = 1 AND ci.source_id = ?2) ${cut(4)}`,
      place.name, record.source, cities, ...words,
    );
    const night = own.find((c) => sameTitle(record.title, c.title) && venueMatch(c));
    if (night) return night;
  }
  if (timed.length === 0 && days.length === 0) return null;
  const candidates = timed.length
    ? await db.all(
      `SELECT a.id, a.title, a.city, a.place_name, a.latitude, a.longitude FROM sessions s JOIN activities a ON a.id = s.activity_id
       WHERE s.starts_at BETWEEN ?1 AND ?2 AND a.city IN (SELECT value FROM json_each(?3)) AND a.merged_into_id IS NULL ${cut(4)}`,
      utcText(timed[0] - MERGE_WINDOW_MS), utcText(timed[0] + MERGE_WINDOW_MS), cities, ...words,
    )
    : await db.all(
      `SELECT a.id, a.title, a.city, a.place_name, a.latitude, a.longitude FROM sessions s JOIN activities a ON a.id = s.activity_id
       WHERE s.start_on = ?1 AND a.city IN (SELECT value FROM json_each(?2)) AND a.merged_into_id IS NULL ${cut(3)}`,
      days[0], cities, ...words,
    );
  for (const c of candidates) {
    if (!venueMatch(c)) continue;
    if (closeTitles(record.title, c.title)) return c;
  }
  return null;
}

// ---- Location ----

const NOMINATIM = 'https://nominatim.openstreetmap.org/search';

// The venue's place in the register of stored records of one city: the most common map point of activities with the
// same place name. Returns { venueId, address, lat, lon } or null.
export async function venueFromRegister(db, name, city = 'san_francisco') {
  if (!name) return null;
  const row = await db.first(
    `SELECT venue_id, address, latitude, longitude, count(*) AS n FROM activities
     WHERE city = ?1 AND lower(place_name) = lower(?2) AND latitude IS NOT NULL AND merged_into_id IS NULL
     GROUP BY venue_id, address, latitude, longitude ORDER BY n DESC LIMIT 1`,
    city, name,
  );
  return row ? { venueId: row.venue_id, address: row.address, lat: row.latitude, lon: row.longitude } : null;
}

// The place search's query for a place in an area (San Francisco unless given). See areas.js.
export const placeQuery = (place, area = areaByKey('san_francisco')) => areaQuery(place, area);

// The kinds of hit (jsonv2 addresstype) that are a whole district or a road, never one building.
const VAGUE_TYPES = ['city', 'town', 'suburb', 'postcode', 'road'];

// True when a hit of a second query is not one building or a place in it: a place below rank 28 (cities, suburbs and
// postcodes rank lower, roads 26 and 27), a road or a boundary.
const vague = (hit) => !(hit.place_rank >= 28) || hit.category === 'highway' || hit.category === 'boundary' || VAGUE_TYPES.includes(hit.addresstype) || VAGUE_TYPES.includes(hit.type);

// One place search, bounded to the area (its box, or the square around its cover) and its country, and cached under
// its key. A result outside the area's cover counts as no result, and so does a vague one for a second query
// (search.second), and so does one for a name query (search.name) whose own name is not the place's (sameName). A
// postcode query (search.postcode) takes only that same postcode.
// Returns { row } (a collector_places row, its latitude null when the search found nothing) or { later, site } (see
// locate). Throws a ServiceFault when the search failed.
async function searchPlace(deps, area, search) {
  const { db, nowMs } = deps;
  const site = siteOf(new URL(NOMINATIM).hostname);
  const url = `${NOMINATIM}?format=jsonv2&limit=1&countrycodes=${area.country}&bounded=1&viewbox=${viewbox(area)}&q=${encodeURIComponent(search.query)}`;
  const got = await readPage(url, { store: siteStore(db), fetchFn: deps.fetchFn, nowMs, accept: 'application/json', policy: 'nominatim' });
  if (got.kind === 'later') return { later: got.waitMs, site };
  if (got.kind === 'blocked') return { later: (MAX_DELAY_S + 3600) * 1000, site };
  if (got.kind !== 'ok') throw new ServiceFault(`the place search failed: ${got.why ?? got.kind}`);
  let found;
  try {
    found = JSON.parse(got.body);
  } catch {
    found = null;
  }
  if (!Array.isArray(found)) throw new ServiceFault('the place search gave no list of places');
  const hit = found[0] ?? null;
  const lat = hit ? Number(hit.lat) : NaN;
  const lon = hit ? Number(hit.lon) : NaN;
  // The box is a square around a round cover, so a hit in its corner is outside the area.
  const hitName = hit ? hit.name || String(hit.display_name ?? '').split(',')[0] : '';
  const ok = Number.isFinite(lat) && Number.isFinite(lon) && pointInArea({ lat, lon }, area) && !(search.second && vague(hit))
    && !(search.name && !sameName(search.name, hitName, area))
    && !(search.postcode && !(hit.type === 'postcode' && hitName.toUpperCase() === search.query));
  const row = { latitude: ok ? lat : null, longitude: ok ? lon : null, label: ok && hit.osm_type && hit.osm_id ? `osm:${hit.osm_type}/${hit.osm_id}` : null };
  await db.run(
    `INSERT INTO collector_places (query, latitude, longitude, label, searched_at) VALUES (?1, ?2, ?3, ?4, ?5) ON CONFLICT (query) DO NOTHING`,
    search.key, row.latitude, row.longitude, row.label, utcText(nowMs),
  );
  return { row };
}

// The location of a record: its own map point, then the venue register of its source's city, then the OpenStreetMap
// search, at most three queries, each cached (placeQuery, then secondQuery and, for a UK place, postcodeQuery, each when
// the one before found nothing). Returns
// { place } (with lat and lon, and venueId when known), { missing: true } or { later: waitMs, site } (site: the place
// search's site, which asked for the wait). missing means every query answered and found nothing, because the record
// is then held for good. A second query that waits or fails leaves the first one's answer cached, so the next try
// starts at the second. A search that failed (a timeout, a 500, an answer that is no list) throws a ServiceFault, so
// the job waits for the next timer. A search site that is blocked gives later, with a wait past the queue's longest
// delay, so the job parks in D1 until a later night.
export async function locate(deps, record) {
  const { db } = deps;
  const area = homeArea(record);
  const place = { ...record.place };
  const reg = await venueFromRegister(db, place.name, area.key);
  if (Number.isFinite(place.lat) && Number.isFinite(place.lon)) return { place: { ...place, venueId: reg?.venueId ?? null } };
  if (reg) {
    return { place: { ...place, address: place.address && place.address !== area.name ? place.address : reg.address, lat: reg.lat, lon: reg.lon, venueId: reg.venueId } };
  }
  if (!place.name && !place.address) return { missing: true };
  // The cache is kept per area: one query searched in two areas' boxes can find two places. San Francisco keeps the
  // bare query, its key before other areas. A second query has its own keys, because its hits pass a stricter check.
  const keyOf = (query) => (area.key === 'san_francisco' ? query : `${area.key}: ${query}`);
  const query = placeQuery(place, area).slice(0, 300);
  const searches = [{ query, key: keyOf(query), second: false, name: null }];
  const plain = (text) => text.toLowerCase().replace(/\s+/g, '');
  const second = secondQuery(place, area);
  const other = second?.query.slice(0, 300);
  if (second && plain(other) !== plain(query)) searches.push({ query: other, key: `second: ${keyOf(other)}`, second: true, name: second.name });
  const postcode = postcodeQuery(place, area);
  if (postcode) searches.push({ query: postcode, key: `postcode: ${keyOf(postcode)}`, second: false, name: null, postcode: true });
  const cached = await db.all('SELECT query, latitude, longitude, label FROM collector_places WHERE query IN (SELECT value FROM json_each(?1))', JSON.stringify(searches.map((s) => s.key)));
  for (const search of searches) {
    let row = cached.find((c) => c.query === search.key);
    if (!row) {
      const got = await searchPlace(deps, area, search);
      if (!got.row) return got;
      row = got.row;
    }
    if (row.latitude !== null) return { place: { ...place, lat: row.latitude, lon: row.longitude, venueId: row.label?.startsWith('osm:') ? row.label : null } };
  }
  return { missing: true };
}

// ---- Sentiment ----

export const slug = (text) => String(text ?? '').toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 80);

// The median of a histogram of marks: [{ m, n }].
export function medianMark(rows) {
  const total = rows.reduce((s, r) => s + r.n, 0);
  if (total === 0) return null;
  const sorted = [...rows].sort((a, b) => a.m - b.m);
  let seen = 0;
  for (const r of sorted) {
    seen += r.n;
    if (seen * 2 >= total) return r.m;
  }
  return sorted.at(-1).m;
}

// The sentiment mark (collector plan, section 2): the act's latest mark, else the organiser's, else the median of the
// venue in the record's city, else 3. Returns { mark, reason }.
export async function sentimentFor(db, { actId, organiserId, placeName, city = 'san_francisco' }) {
  // An act or organiser the record lacks is not asked for: a lookup of '' would match nothing and still read rows.
  const asks = [];
  if (actId) asks.push(['act', `SELECT sentiment_mark AS m FROM activities WHERE act_id = ?1 AND sentiment_mark IS NOT NULL ORDER BY sentiment_on DESC LIMIT 1`, actId]);
  if (organiserId) asks.push(['org', `SELECT sentiment_mark AS m FROM activities WHERE organiser_id = ?1 AND sentiment_mark IS NOT NULL ORDER BY sentiment_on DESC LIMIT 1`, organiserId]);
  asks.push(['venue', `SELECT sentiment_mark AS m, count(*) AS n FROM activities WHERE city = ?1 AND lower(place_name) = lower(?2) AND sentiment_mark IS NOT NULL GROUP BY sentiment_mark`, city, placeName ?? '']);
  const results = await db.batch(asks.map(([, sql, ...params]) => [sql, ...params]));
  const found = Object.fromEntries(asks.map(([name], i) => [name, results[i]]));
  const [act, org, venue] = [found.act ?? [], found.org ?? [], found.venue];
  if (actId && act[0]) return { mark: act[0].m, reason: `the latest mark of the act (${actId.slice(4)}) in stored records` };
  if (organiserId && org[0]) return { mark: org[0].m, reason: `the latest mark of the organiser (${organiserId.slice(4)}) in stored records` };
  const median = medianMark(venue);
  if (median !== null) return { mark: median, reason: `median of ${venue.reduce((s, r) => s + r.n, 0)} records at ${placeName}` };
  return { mark: 3, reason: 'no stored record of the act, organiser or venue; the middle mark' };
}

// ---- Normal reach and price ----

// The medians per kind of each city's stored collected records, in minutes and in the city's minor units (cents,
// pence): the median of normal_reach_minutes and of normal_price_usd or normal_price_gbp times 100, rounded half up.
// The record files are not in this repo.
//   san_francisco  13 December 2026 (3,454 records)
//   watford        15 December 2026 (406 records; volunteering has 7, wellbeing 20, food and drink 26, so those
//                  three are thin)
//   london         15 December 2026 (1,782 records)
export const BASELINES = Object.freeze({
  san_francisco: Object.freeze({
    live_shows: { reach: 30, price: 3000 },
    social_and_games: { reach: 30, price: 1000 },
    arts_and_culture: { reach: 30, price: 0 },
    learning_and_making: { reach: 30, price: 0 },
    film: { reach: 30, price: 1400 },
    exercise_and_sport: { reach: 30, price: 2500 },
    food_and_drink: { reach: 30, price: 7700 },
    wellbeing: { reach: 30, price: 1000 },
    outdoors: { reach: 25, price: 0 },
    volunteering: { reach: 30, price: 0 },
  }),
  watford: Object.freeze({
    live_shows: { reach: 30, price: 2200 },
    social_and_games: { reach: 25, price: 500 },
    arts_and_culture: { reach: 25, price: 0 },
    learning_and_making: { reach: 30, price: 2800 },
    film: { reach: 33, price: 1300 },
    exercise_and_sport: { reach: 30, price: 1200 },
    food_and_drink: { reach: 20, price: 3465 },
    wellbeing: { reach: 28, price: 2069 },
    outdoors: { reach: 20, price: 0 },
    volunteering: { reach: 20, price: 0 },
  }),
  london: Object.freeze({
    live_shows: { reach: 30, price: 2000 },
    social_and_games: { reach: 30, price: 1500 },
    arts_and_culture: { reach: 30, price: 1200 },
    learning_and_making: { reach: 30, price: 2000 },
    film: { reach: 30, price: 1100 },
    exercise_and_sport: { reach: 35, price: 1000 },
    food_and_drink: { reach: 40, price: 2500 },
    wellbeing: { reach: 30, price: 1300 },
    outdoors: { reach: 40, price: 0 },
    volunteering: { reach: 35, price: 0 },
  }),
});

// The normal reach and price of a kind in a city, or a 30-minute reach and no price when unknown.
export const baselineFor = (city, kind) => BASELINES[city]?.[kind] ?? { reach: 30, price: null };

export const today = (nowMs, zone) => localDate(nowMs, zone);
