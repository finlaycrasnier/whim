// Great American Music Hall's calendar page (gamh.com/calendar/). The page lists the venue's next two weeks or so of
// shows from the ticket seller's embedded widget, one block for each show, and loads the rest by script (which the
// collector does not run). A block holds the title, the day ("Sat Dec 26", with no year), the door and show times
// ("7:00PM"), the price, an age limit, a genre and a buy button. The year comes from the weekday: the first year, this
// one or the next, in which that day falls on that weekday. The ticket seller's pages are linked and never read.
import { clockMinutes, localDate, localToUtcMs, monthNumber, priceCents, squash } from '../util.js';
import { areaOf, decodeEntities, emptyItem, inArea, sessionAt, textOf } from './common.js';

const BLOCK = 'seetickets-list-event-container';
const WEEKDAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];

// The year of a month and day that fall on a weekday, seen on a page read at nowMs: this year or the next, whichever
// puts the day within a month before now or later. Returns null when neither fits.
function yearOf(weekday, month, day, nowMs, zone) {
  const today = localDate(nowMs, zone);
  const year = Number(today.slice(0, 4));
  for (const y of [year, year + 1]) {
    const at = new Date(Date.UTC(y, month - 1, day));
    if (at.getUTCMonth() !== month - 1 || WEEKDAYS[at.getUTCDay()] !== weekday) continue;
    if (at.getTime() >= Date.parse(`${today}T00:00:00Z`) - 31 * 86400000) return y;
  }
  return null;
}

const field = (block, cls) => new RegExp(`class="[^"]*\\b${cls}\\b[^"]*"[^>]*>([\\s\\S]*?)</(?:p|span|div)>`).exec(block)?.[1] ?? null;

export function parse(body, ctx) {
  const area = areaOf(ctx.source);
  const place = ctx.source.defaultPlace ?? { name: null, address: null, lat: null, lon: null };
  const items = [];
  const seen = new Set();
  for (const block of body.split(BLOCK).slice(1)) {
    const link = /class="[^"]*\bevent-title\b[^"]*"[^>]*>\s*<a\b[^>]*\shref="([^"]+)"[^>]*>([\s\S]*?)<\/a>/.exec(block);
    const day = /([A-Z][a-z]{2})\s+([A-Z][a-z]{2})\s+(\d{1,2})/.exec(field(block, 'event-date') ?? '');
    if (!link || !day) continue;
    const title = squash(textOf(link[2]));
    if (title === '' || /\b\d+[- ]show pass\b/i.test(title)) continue;
    const month = monthNumber(day[2]);
    const year = month ? yearOf(day[1].toLowerCase(), month, Number(day[3]), ctx.nowMs, area.timeZone) : null;
    const show = /(\d{1,2}(?::\d{2})?\s*[AP]M)/i.exec(field(block, 'see-showtime') ?? '') ?? /(\d{1,2}(?::\d{2})?\s*[AP]M)/i.exec(field(block, 'see-doortime') ?? '');
    const minutes = show ? clockMinutes(show[1]) : null;
    if (!year || minutes === null) continue;
    const ms = localToUtcMs(year, month, Number(day[3]), Math.floor(minutes / 60), minutes % 60, area.timeZone);
    const url = decodeEntities(link[1]);
    const key = url.split('?')[0].toLowerCase();
    if (!Number.isFinite(ms) || seen.has(key)) continue;
    seen.add(key);
    const item = emptyItem();
    item.key = key;
    item.link = url;
    item.title = title;
    item.place = { ...place };
    if (!inArea(item.place, area)) continue;
    const support = field(block, 'supporting-talent');
    const subtitle = field(block, 'event-subtitle');
    const note = squash(textOf(`${subtitle ?? ''} ${support ? `with ${textOf(support)}` : ''}`));
    item.description = note !== '' ? note.slice(0, 500) : null;
    const price = field(block, 'price');
    const cents = price ? priceCents(textOf(price), area.currency) : null;
    if (cents !== null) item.price = { cents, text: squash(textOf(price)) };
    const ages = field(block, 'ages');
    if (ages) {
      const n = /(\d{1,2})\s*\+/.exec(ages);
      if (n) item.minAge = Number(n[1]);
      else if (/all\s+ages/i.test(ages)) item.minAge = 0;
    }
    const genre = field(block, 'genre');
    item.category = genre ? squash(textOf(genre)) || null : null;
    const photo = /<img\b[^>]*\ssrc="(https?:\/\/[^"]+)"/.exec(block);
    item.photo = photo ? decodeEntities(photo[1]) : null;
    const button = /seetickets-buy-btn[^>]*>([^<]*)<\/a>/.exec(block)?.[1] ?? '';
    const status = /\bsold\s*out\b/i.test(button) ? 'sold_out' : /\bcancel+ed\b/i.test(button) ? 'cancelled' : 'live';
    item.sessions.push(sessionAt(ms, null, status));
    item.quotes = {
      title: link[2].trim(),
      time: `${day[1]} ${day[2]} ${day[3]}`,
      place: null,
      price: price ? textOf(price) : null,
      age: ages && item.minAge !== null ? textOf(ages) : null,
    };
    items.push(item);
  }
  return { items, pages: [] };
}
