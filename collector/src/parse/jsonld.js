// Pages with embedded event data (schema.org JSON-LD): Eventbrite's listing and event pages, Funcheap's posts and the
// venue pages that carry it (Cafe du Nord, 1015 Folsom, the UK venues). It is the page's own statement in a fixed
// form, so no model reads it and the quote is exact. Only the <script type="application/ld+json"> blocks are read;
// the rest of the page is skipped.
//
// On an item page, the Event is the item. Events on one page with the same name are one item with many sessions
// (a show's performances), and an Event's subEvent list gives its sessions. On a listing page (an ItemList of
// Events, as Eventbrite's), each event becomes a page to read next, because the listing gives the day and not the
// time or the price. Register entries can change this:
//   listingItems   the listing's events are the items (the site's event pages cannot be read, or hold nothing more)
//   ignoreEndDate  the site writes the page's build time as endDate, so it is not read
//   localZ         the site writes Z on times that are local time
//   defaultPlace   the venue's name, address and map point, for a site whose location gives a name only, or a town
import { localDate, moneyText, parseMoment, priceCents, squash } from '../util.js';
import { absolute, areaOf, daySession, daySessions, decodeEntities, emptyItem, inArea, isTownName, joinPerformances, readMark, sessionAt, sortSessions, textOf, worseStatus } from './common.js';

// A block that is not strict JSON, read the way browsers' lenient readers do: raw control characters become spaces
// and a comma before } or ] is dropped (Harrow Arts Centre and Headstone Manor write both).
function lenient(text) {
  try {
    return JSON.parse(text.replace(/[\u0000-\u001f]+/g, ' ').replace(/,\s*([}\]])/g, '$1'));
  } catch {
    return undefined;
  }
}

// The JSON-LD blocks of a page, parsed. A block that does not parse, even leniently, is skipped.
export function blocks(body) {
  const out = [];
  const re = /<script\b[^>]*type\s*=\s*["']?application\/ld\+json["']?[^>]*>([\s\S]*?)<\/script>/gi;
  let m;
  while ((m = re.exec(body)) !== null) {
    const text = m[1].trim();
    try {
      out.push(JSON.parse(text));
    } catch {
      // A broken block is read leniently once, else skipped, as a browser would.
      const value = lenient(text);
      if (value !== undefined) out.push(value);
    }
  }
  return out;
}

const isEvent = (node) => {
  const t = node && node['@type'];
  return (Array.isArray(t) ? t : [t]).some((x) => typeof x === 'string' && /Event$/.test(x));
};

// Every Event node in the blocks, also inside @graph, ItemList elements and arrays.
export function events(value, out = [], depth = 0) {
  if (depth > 6 || value === null || typeof value !== 'object') return out;
  if (Array.isArray(value)) {
    for (const v of value) events(v, out, depth + 1);
    return out;
  }
  if (isEvent(value)) {
    out.push(value);
    return out;
  }
  for (const [k, v] of Object.entries(value)) if (k !== '@context') events(v, out, depth + 1);
  return out;
}

const text = (v) => (typeof v === 'string' ? squash(decodeEntities(v)) : null);
const first = (v) => (Array.isArray(v) ? v[0] : v);
const number = (v) => (v === null || v === undefined || v === '' ? NaN : Number(v));

function imageOf(v) {
  const i = first(v);
  if (typeof i === 'string') return i;
  if (i && typeof i === 'object' && typeof i.url === 'string') return i.url;
  return null;
}

function placeOf(location) {
  const loc = first(location);
  const place = { name: null, address: null, lat: null, lon: null };
  if (typeof loc === 'string') return { place: { ...place, name: text(loc) }, online: false };
  if (!loc || typeof loc !== 'object') return { place, online: false };
  const types = [].concat(loc['@type'] ?? []);
  if (types.includes('VirtualLocation')) return { place, online: true };
  place.name = text(loc.name);
  const a = loc.address;
  if (typeof a === 'string') place.address = text(a);
  else if (a && typeof a === 'object') {
    const street = text(a.streetAddress);
    const city = text(a.addressLocality);
    place.address = street && city && street.toLowerCase().includes(city.toLowerCase()) ? street : [street, city, text(a.addressRegion), text(a.postalCode)].filter(Boolean).join(', ') || null;
  }
  const geo = loc.geo;
  if (geo && Number.isFinite(number(geo.latitude)) && Number.isFinite(number(geo.longitude))) {
    place.lat = number(geo.latitude);
    place.lon = number(geo.longitude);
  }
  return { place, online: false };
}

const STATUS = { EventCancelled: 'cancelled', EventPostponed: 'postponed', EventRescheduled: 'rescheduled' };

// The reading options of a source: its area's zone and currency, and the entry's own flags.
export function optionsOf(source, nowMs = NaN) {
  const area = areaOf(source);
  return {
    zone: area.timeZone,
    currency: area.currency,
    localZ: source.localZ === true,
    ignoreEnd: source.ignoreEndDate === true,
    openListing: source.rank === 0,
    nowMs,
    defaultPlace: source.defaultPlace ?? null,
  };
}

const offersOf = (node) => [].concat(node.offers ?? []).filter((o) => o && typeof o === 'object');

// The status a node states: its eventStatus, else sold out when every offer is, else the given one.
function statusOf(node, otherwise) {
  const word = String(node.eventStatus ?? '').split('/').pop();
  const offers = offersOf(node);
  const soldOut = offers.length > 0 && offers.every((o) => /SoldOut$/.test(String(o.availability ?? '')));
  return STATUS[word] ?? (soldOut ? 'sold_out' : otherwise);
}

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;
const DAY_MS = 86400000;

// The types whose timed span over several days is open on each of them.
const SPAN_TYPES = new Set(['ExhibitionEvent', 'Festival']);

// The sessions of a node's startDate and endDate, as { sessions, run } (common.js daySessions), or null when the start
// does not read. An all-day event (a date-only start) that lasts more than a day gives a session for each day, and so
// does a timed exhibition or festival. A timed event that ends within a day of its start (a night that ends after
// midnight) is one session. Any other timed span over several days (a weekly course from its first date to its last)
// keeps its first date only, with no end, and so does every timed event on an open listing site (Eventbrite).
function sessionsOf(node, status, options) {
  const startText = typeof node.startDate === 'string' ? node.startDate.trim() : null;
  if (!startText) return null;
  const read = (t) => parseMoment(t, options.zone, { localZ: options.localZ });
  const endText = !options.ignoreEnd && typeof node.endDate === 'string' ? node.endDate.trim() : '';
  const end = read(endText);
  // An end at midnight is the end of the day before.
  const to = DATE_ONLY.test(endText) ? endText : Number.isFinite(end) ? localDate(end - 1000, options.zone) : null;
  const today = Number.isFinite(options.nowMs) ? localDate(options.nowMs, options.zone) : null;
  if (DATE_ONLY.test(startText)) return daySessions(daySession(startText, status), startText, to, today);
  const start = read(startText);
  if (!Number.isFinite(start)) return null;
  const from = localDate(start, options.zone);
  // A date-only end is a last day, so it is compared with the start's day.
  const longer = DATE_ONLY.test(endText) ? endText > from : end - start > DAY_MS;
  if (!longer) return { sessions: [sessionAt(start, DATE_ONLY.test(endText) ? null : end, status)], run: null };
  const one = { sessions: [sessionAt(start, null, status)], run: null };
  const types = [].concat(node['@type'] ?? []);
  if (options.openListing || !types.some((t) => SPAN_TYPES.has(t))) return one;
  const days = daySessions(start > options.nowMs ? sessionAt(start, null, status) : daySession(from, status), from, to, today);
  return days.run ? days : one;
}

// One Event node as an item. Returns null when it has no name or no start. options: optionsOf(source); San
// Francisco's when not given.
export function eventItem(node, pageUrl, options = { zone: 'America/Los_Angeles', currency: 'USD' }) {
  const startText = typeof node.startDate === 'string' ? node.startDate.trim() : null;
  const written = text(node.name);
  if (!written || !startText) return null;
  // The mark is read here too, because the page's events are joined by name (joinByName) and each keeps its status.
  const { title: name, status: mark } = readMark(written);
  const item = emptyItem();
  item.link = absolute(typeof node.url === 'string' ? node.url : pageUrl, pageUrl) ?? pageUrl;
  item.key = item.link;
  item.title = name;
  item.description = node.description ? textOf(String(node.description)).slice(0, 4000) : null;
  item.photo = imageOf(node.image);
  const { place, online } = placeOf(node.location);
  item.place = place;
  // The register's venue stands in when the page names no address and no point, or names only a town ("Harrow").
  const fallback = options.defaultPlace;
  const townOnly = isTownName(place.name) && (!place.address || isTownName(place.address));
  if (fallback && (townOnly || (!place.address && !(Number.isFinite(place.lat) && Number.isFinite(place.lon))))) {
    item.place = { ...fallback, name: place.name && !townOnly ? place.name : fallback.name };
  }
  item.online = online || /OnlineEventAttendanceMode$/.test(String(node.eventAttendanceMode ?? ''));
  const offers = offersOf(node);
  const status = worseStatus(statusOf(node, 'live'), mark);
  const own = sessionsOf(node, status, options);
  if (!own) return null;
  // A subEvent list gives the sessions (one per performance); the event's own dates span the run.
  for (const sub of [].concat(node.subEvent ?? [])) {
    if (!sub || typeof sub !== 'object') continue;
    const s = sessionsOf(sub, worseStatus(statusOf(sub, status), mark), options);
    if (s) item.sessions.push(...s.sessions);
  }
  if (item.sessions.length === 0) Object.assign(item, own);
  else sortSessions(item);
  const offer = offers[0];
  if (offer) {
    const amount = offer.lowPrice ?? offer.price;
    const n = Number(amount);
    // An offer with no currency is in the source city's currency; an offer in another currency is not read.
    const currency = offer.priceCurrency ?? options.currency;
    if (amount !== undefined && amount !== null && amount !== '' && Number.isFinite(n) && currency === options.currency) {
      const money = (v) => moneyText(v, currency);
      const high = Number(offer.highPrice);
      item.price = { cents: Math.round(n * 100), text: Number.isFinite(high) && high > n ? `${money(n)} to ${money(high)}` : n === 0 ? 'Free' : money(n) };
    } else if (typeof amount === 'string' && priceCents(amount, options.currency) !== null) {
      item.price = { cents: priceCents(amount, options.currency), text: amount };
    }
  }
  const org = first(node.organizer);
  item.organiser = org && typeof org === 'object' ? text(org.name) : text(org);
  const performer = first(node.performer);
  item.act = performer && typeof performer === 'object' ? text(performer.name) : text(performer);
  const age = String(node.typicalAgeRange ?? '');
  const ageMatch = /^(\d{1,2})\s*[-+]/.exec(age);
  if (ageMatch) item.minAge = Number(ageMatch[1]);
  item.category = [].concat(node['@type'] ?? []).filter((t) => t !== 'Event').join(', ') || null;
  item.quotes = { title: node.name, time: startText, place: place.name, price: offer ? String(offer.lowPrice ?? offer.price ?? '') || null : null, age: ageMatch ? age : null };
  return item;
}

// The items of one event page, one per name. The first keeps its key (the page's address); another name on the same
// page is keyed by the page and its name.
function joinByName(items, pageUrl) {
  const groups = new Map();
  for (const it of items) {
    const name = it.title.trim().toLowerCase();
    if (!groups.has(name)) groups.set(name, []);
    groups.get(name).push(it);
  }
  return [...groups.values()].map((group, i) => joinPerformances(group, i > 0 && group[0].key === pageUrl ? `${pageUrl}#${group[0].title}` : group[0].key));
}

// An item page or a listing page.
export function parse(body, ctx) {
  const source = ctx.source;
  const area = areaOf(source);
  const options = optionsOf(source, ctx.nowMs);
  const nodes = events(blocks(body));
  const items = [];
  const pages = [];
  const listing = ctx.step === 'list' && (nodes.length > 1 || source.listingJsonLd === true);
  for (const node of nodes) {
    const item = eventItem(node, ctx.url, options);
    if (!item) continue;
    // Online events and events in other places (Eventbrite mixes in promoted events from other countries) are left
    // out before any page is read.
    if (item.online || !inArea(item.place, area)) continue;
    if (listing && source.listingItems === true) {
      // An event with no page of its own is keyed by its title and start on the listing.
      if (item.link === ctx.url) item.key = `${ctx.url}#${item.title}|${item.quotes.time}`;
      items.push(item);
      continue;
    }
    if (listing) {
      // The listing names the event; its own page holds the time and the price.
      if (new URL(item.link).host !== new URL(ctx.url).host) continue;
      if (item.link && item.link !== ctx.url && !pages.some((p) => p.url === item.link)) pages.push({ url: item.link, step: 'item', context: { title: item.title } });
      continue;
    }
    // A page about one event can carry other events (related shows). Those at the page's own address count.
    if (nodes.length > 1 && item.link !== ctx.url) continue;
    items.push(item);
  }
  if (listing) return { items, pages };
  return { items: joinByName(items, ctx.url), pages };
}
