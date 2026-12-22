// iCalendar feeds (RFC 5545): SF Sketchfest's sched.com feed and DNA Lounge's calendar. One VEVENT is one item.
// DTSTART in UTC (…Z), as a local time with a TZID, or as a date (VALUE=DATE). A TZID the collector knows is read in
// that zone; any other (Vortex writes TZID=UTC+0 on London local times) is read in the source city's zone. A source
// marked localZ writes Z on local times, so its Z is read in the city's zone too.
// LOCATION is "Place, street, city" or "Place: street, city". GEO gives the map point. STATUS:CANCELLED cancels.
import { localToUtcMs, squash, ZONE_NAMES } from '../util.js';
import { areaOf, daySession, emptyItem, inArea, sessionAt } from './common.js';

// Joins folded lines and splits the file into [name, params, value] properties.
function properties(block) {
  const lines = block.replace(/\r\n/g, '\n').replace(/\n[ \t]/g, '').split('\n');
  const out = [];
  for (const line of lines) {
    const colon = line.indexOf(':');
    if (colon < 0) continue;
    // A parameter value can be quoted and hold a colon (ALTREP="https://…"), so find the colon outside quotes.
    let i = 0;
    let quoted = false;
    for (; i < line.length; i++) {
      if (line[i] === '"') quoted = !quoted;
      else if (line[i] === ':' && !quoted) break;
    }
    const head = line.slice(0, i);
    const [name, ...params] = head.split(';');
    out.push([name.toUpperCase(), params.join(';'), line.slice(i + 1)]);
  }
  return out;
}

const unescape = (v) => v.replace(/\\n/gi, '\n').replace(/\\([,;\\])/g, '$1');

// A DTSTART or DTEND value. Returns { ms } or { day } or null.
function moment(params, value, cityZone, localZ) {
  const d = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})(Z)?)?$/.exec(value.trim());
  if (!d) return null;
  if (!d[4] || /VALUE=DATE(?!-)/i.test(params)) return { day: `${d[1]}-${d[2]}-${d[3]}` };
  if (d[7] && !localZ) return { ms: Date.UTC(Number(d[1]), Number(d[2]) - 1, Number(d[3]), Number(d[4]), Number(d[5]), Number(d[6])) };
  const tzid = /(?:^|;)TZID="?([^";:]+)"?/i.exec(params)?.[1] ?? null;
  const zone = tzid && ZONE_NAMES.includes(tzid) ? tzid : cityZone;
  const ms = localToUtcMs(Number(d[1]), Number(d[2]), Number(d[3]), Number(d[4]), Number(d[5]), zone);
  return Number.isFinite(ms) ? { ms } : null;
}

export function parse(body, ctx) {
  if (!body.includes('BEGIN:VCALENDAR')) return { items: [], pages: [], error: 'not an iCalendar feed' };
  const area = areaOf(ctx.source);
  const localZ = ctx.source.localZ === true;
  const items = [];
  // A big feed is read in parts (ctx.from, ctx.limit count events), so each queue run stays inside its CPU budget.
  const blocks = [];
  const re = /BEGIN:VEVENT([\s\S]*?)END:VEVENT/g;
  let m;
  while ((m = re.exec(body)) !== null) blocks.push(m[1]);
  const from = ctx.from ?? 0;
  for (const block of blocks.slice(from, from + (ctx.limit ?? Infinity))) {
    const props = properties(block);
    const get = (name) => props.find((p) => p[0] === name) ?? null;
    const uid = get('UID');
    const summary = get('SUMMARY');
    const start = get('DTSTART');
    if (!uid || !summary || !start) continue;
    const begin = moment(start[1], start[2], area.timeZone, localZ);
    if (!begin) continue;
    const endProp = get('DTEND');
    const end = endProp ? moment(endProp[1], endProp[2], area.timeZone, localZ) : null;
    const status = (get('STATUS')?.[2] ?? '').toUpperCase() === 'CANCELLED' ? 'cancelled' : 'live';
    const item = emptyItem();
    item.key = uid[2].trim();
    item.title = squash(unescape(summary[2]));
    const url = get('URL')?.[2]?.trim() ?? null;
    item.link = url ? url.replace(/^http:\/\/([a-z0-9-]+\.sched\.com)/, 'https://$1') : /^https?:\/\//.test(item.key) ? item.key : ctx.source.home ?? null;
    item.description = squash(unescape(get('DESCRIPTION')?.[2] ?? '')).slice(0, 4000) || null;
    const location = unescape(get('LOCATION')?.[2] ?? '');
    if (location) {
      const colon = location.indexOf(':');
      const comma = location.indexOf(',');
      const cut = colon > 0 && (comma < 0 || colon < comma) ? colon : comma;
      item.place.name = squash(cut > 0 ? location.slice(0, cut) : location) || null;
      item.place.address = cut > 0 ? squash(location.slice(cut + 1)) || null : null;
    }
    const geo = get('GEO');
    if (geo) {
      const [lat, lon] = geo[2].split(';').map(Number);
      if (Number.isFinite(lat) && Number.isFinite(lon)) Object.assign(item.place, { lat, lon });
    }
    if (!inArea(item.place, area)) continue;
    if (begin.day) item.sessions.push(daySession(begin.day, status));
    else item.sessions.push(sessionAt(begin.ms, end?.ms ?? null, status));
    item.category = squash(unescape(get('CATEGORIES')?.[2] ?? '')) || null;
    // row: the event's own unfolded lines, where the quote check looks first.
    item.quotes = { title: summary[2], time: start[2], place: get('LOCATION')?.[2] ?? null, row: block.replace(/\r\n/g, '\n').replace(/\n[ \t]/g, '') };
    items.push(item);
  }
  return { items, pages: [], total: blocks.length };
}
