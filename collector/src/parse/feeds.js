// JSON feeds: the Events Calendar (Tribe) feeds of WordPress sites, MLB's schedule data and Alamo Drafthouse's
// schedule data. Each value is copied from its field, so a fact's quote is the field's own value.
import { localDate, offsetMinutes, parseMoment, priceCents, squash, utcText } from '../util.js';
import { areaOf, daySession, daySessions, emptyItem, inArea, json, sessionAt, textOf, decodeEntities } from './common.js';
import { hasPoint, pointInArea } from '../areas.js';

const STATUS_WORDS = { cancelled: 'cancelled', canceled: 'cancelled', postponed: 'postponed', rescheduled: 'rescheduled' };

// ---- The Events Calendar (Tribe) REST feed: /wp-json/tribe/events/v1/events ----
// A site that fills no venue in its events can still name the place in its titles (San Francisco Zen Center ends a
// title with "CC" for City Center). The source's placeRules read it: each rule is { title, text, unless, place }. A
// rule matches when its title pattern matches the title, or its text pattern matches the description, and its
// unless pattern does not match the title. The first match gives the place. No match leaves the place unknown.
function placeFromRules(rules, title, text) {
  for (const r of rules) {
    if (r.unless && r.unless.test(title)) continue;
    if ((r.title && r.title.test(title)) || (r.text && r.text.test(text))) return { ...r.place };
  }
  return null;
}

// The moment of a feed's local time and UTC time. A site whose zone is set to "UTC+0" (Fort Mason) writes its local
// times as UTC, so the two fields are equal. When they are equal at a moment the area's zone is not on UTC, the value
// is a local time. London in winter is on UTC, so equal fields are right there.
function feedMoment(local, utc, zone) {
  if (typeof local === 'string' && local === utc) {
    const ms = parseMoment(local, zone);
    if (!Number.isFinite(ms) || offsetMinutes(ms, zone) !== 0) return ms;
  }
  return parseMoment(`${String(utc).replace(' ', 'T')}Z`);
}

// The last day of an all-day event, or null. The feed ends it at the last second of that day; an end at midnight is
// the end of the day before.
function lastDay(end) {
  const ms = parseMoment(end, 'UTC');
  return Number.isFinite(ms) ? utcText(ms - 1000).slice(0, 10) : null;
}

export function tribe(body, ctx) {
  const area = areaOf(ctx.source);
  const today = localDate(ctx.nowMs, area.timeZone);
  const doc = json(body);
  if (!doc || !Array.isArray(doc.events)) return { items: [], pages: [], error: 'not an Events Calendar feed' };
  const items = [];
  for (const e of doc.events) {
    // One malformed event (null, a title that is no text, a category with no name) is left out, and the page is read.
    try {
      const item = tribeItem(e, ctx, area, today);
      if (item) items.push(item);
    } catch {
      // Left out.
    }
  }
  const pages = typeof doc.next_rest_url === 'string' ? [{ url: doc.next_rest_url, step: 'list' }] : [];
  return { items, pages };
}

// One event of a Tribe feed as an item, or null when it is left out.
function tribeItem(e, ctx, area, today) {
  if (e.status && e.status !== 'publish') return null;
  const item = emptyItem();
  item.key = String(e.id);
  item.link = e.url ?? null;
  item.title = squash(decodeEntities(e.title ?? ''));
  item.description = textOf(e.description ?? '').slice(0, 4000) || null;
  item.photo = e.image && typeof e.image === 'object' ? e.image.url ?? null : null;
  const v = e.venue && !Array.isArray(e.venue) ? e.venue : null;
  if (v) {
    item.place = {
      name: squash(decodeEntities(v.venue ?? '')) || null,
      address: squash([v.address, v.city, v.state ?? v.province, v.zip].filter(Boolean).join(', ')) || null,
      lat: Number.isFinite(Number(v.geo_lat)) && v.geo_lat !== '' && v.geo_lat != null ? Number(v.geo_lat) : null,
      lon: Number.isFinite(Number(v.geo_lng)) && v.geo_lng !== '' && v.geo_lng != null ? Number(v.geo_lng) : null,
    };
    // The venue's city field must name the area or one of its towns. In an area with no tight box, a map point in
    // the cover is enough (London has many borough and town names). San Francisco's box is the city itself, so there
    // the name must say San Francisco, as before.
    const pointOk = !area.box && hasPoint(item.place) && pointInArea(item.place, area);
    if (v.city && !area.addressRe.test(v.city) && !pointOk) return null;
  } else if (ctx.source.defaultPlace) {
    item.place = { ...ctx.source.defaultPlace };
  } else if (ctx.source.placeRules) {
    // A source with place rules lists events with no venue (online classes, events at a farm outside the city). An
    // event no rule places has no known place, so it is left out.
    const place = placeFromRules(ctx.source.placeRules, item.title, item.description ?? '');
    if (!place) return null;
    item.place = place;
  }
  if (!inArea(item.place, area)) return null;
  if (e.all_day === true) {
    const from = String(e.start_date).slice(0, 10);
    Object.assign(item, daySessions(daySession(from), from, lastDay(e.end_date), today));
  } else {
    const start = feedMoment(e.start_date, e.utc_start_date, area.timeZone);
    const end = feedMoment(e.end_date, e.utc_end_date, area.timeZone);
    if (!Number.isFinite(start)) return null;
    item.sessions.push(sessionAt(start, end));
  }
  const cost = squash(decodeEntities(e.cost ?? ''));
  const values = Array.isArray(e.cost_details?.values) ? e.cost_details.values : [];
  if (cost) {
    const first = values.length && Number.isFinite(Number(values[0])) ? Math.round(Number(values[0]) * 100) : priceCents(cost, area.currency);
    item.price = { cents: first, text: cost };
  }
  item.category = Array.isArray(e.categories) ? e.categories.map((c) => c.name).filter(Boolean).join(', ') || null : null;
  item.organiser = Array.isArray(e.organizer) && e.organizer[0] ? squash(decodeEntities(e.organizer[0].organizer ?? '')) || null : null;
  item.quotes = { title: e.title, time: e.utc_start_date ?? e.start_date, price: cost || null, place: v ? v.venue : null };
  return item;
}

// ---- MLB schedule data: Giants home games at Oracle Park ----
const ORACLE_PARK = { name: 'Oracle Park', address: '24 Willie Mays Plaza, San Francisco, CA 94107', lat: 37.77861, lon: -122.38947 };
export function mlb(body) {
  const doc = json(body);
  if (!doc || !Array.isArray(doc.dates)) return { items: [], pages: [], error: 'not MLB schedule data' };
  const items = [];
  for (const date of doc.dates) {
    for (const g of date.games ?? []) {
      if (g.teams?.home?.team?.id !== 137 || g.venue?.id !== 2395) continue;
      const start = Date.parse(g.gameDate);
      if (!Number.isFinite(start)) continue;
      const state = String(g.status?.detailedState ?? '').toLowerCase();
      const status = Object.entries(STATUS_WORDS).find(([w]) => state.includes(w))?.[1] ?? 'live';
      const item = emptyItem();
      const away = squash(g.teams.away?.team?.name);
      item.key = String(g.gamePk);
      item.link = 'https://www.mlb.com/giants/schedule';
      item.title = `${away} at San Francisco Giants`;
      item.place = { ...ORACLE_PARK };
      // A game whose time is not set yet carries a dummy clock time (3:33 am); only its day is a fact.
      if (g.status?.startTimeTBD === true && typeof g.officialDate === 'string') item.sessions.push(daySession(g.officialDate, status));
      else item.sessions.push(sessionAt(start, null, status));
      item.category = 'baseball game';
      item.act = 'San Francisco Giants';
      item.description = `${item.title}, a Major League Baseball game at Oracle Park. ${g.seriesDescription ?? ''}`.trim();
      item.quotes = { title: away, time: g.gameDate, place: g.venue?.name ?? null };
      items.push(item);
    }
  }
  return { items, pages: [] };
}

// ---- Alamo Drafthouse schedule data: the San Francisco market, New Mission only ----
// One item per film, with its showings as sessions.
export function alamo(body) {
  const doc = json(body);
  const data = doc?.data;
  if (!data || !Array.isArray(data.sessions) || !Array.isArray(data.presentations)) return { items: [], pages: [], error: 'not Alamo schedule data' };
  const cinema = (data.market?.[0]?.cinemas ?? []).find((c) => c.slug === 'new-mission');
  if (!cinema) return { items: [], pages: [], error: 'no New Mission cinema' };
  const place = {
    name: 'Alamo Drafthouse New Mission',
    address: [cinema.street1, cinema.city, cinema.state, cinema.postalCode].filter(Boolean).join(', '),
    lat: Number.isFinite(cinema.latitude) ? cinema.latitude : null,
    lon: Number.isFinite(cinema.longitude) ? cinema.longitude : null,
  };
  const bySlug = new Map(data.presentations.map((p) => [p.slug, p]));
  const films = new Map();
  for (const s of data.sessions) {
    if (s.cinemaId !== cinema.id || s.isHidden || !['ONSALE', 'SOLDOUT'].includes(s.status)) continue;
    const p = bySlug.get(s.presentationSlug);
    if (!p || p.isHidden || !p.show?.title) continue;
    const start = parseMoment(`${s.showTimeUtc}Z`);
    if (!Number.isFinite(start)) continue;
    if (!films.has(p.slug)) {
      const item = emptyItem();
      item.key = p.slug;
      item.link = `https://drafthouse.com/sf/show/${p.slug}`;
      item.title = squash(p.show.title);
      item.photo = p.show.landscapeHeroImage?.uri ?? null;
      item.place = { ...place };
      item.category = 'film screening';
      item.description = squash(`${item.title}. ${p.show.headline ?? ''} ${p.show.certification ? `Rated ${p.show.certification}.` : ''}`);
      item.quotes = { title: p.show.title, place: cinema.name, time: s.showTimeUtc };
      films.set(p.slug, item);
    }
    films.get(p.slug).sessions.push(sessionAt(start, null, s.status === 'SOLDOUT' ? 'sold_out' : 'live'));
  }
  return { items: [...films.values()], pages: [] };
}
