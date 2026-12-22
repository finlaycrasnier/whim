// The venue sites that share one WordPress ticketing plugin (event pages at /tm-event/<name>/): The Independent,
// August Hall, Brick and Mortar, Neck of the Woods and Bimbo's 365 Club. The plugin writes no JSON-LD, so two
// parsers read its plain HTML.
//
//   tmlist   a list page (the home page, then /page/2/ and on). Each /tm-event/ link on the site's own host is an
//            item page to read. The "next" link gives the next list page, up to source.maxPages pages.
//   tmevent  an event page. Most pages carry an "Add to Google Calendar" link that holds the start in the venue's
//            local time (dates=20270211T200000/...) and the street address (location=...). A page without it
//            (Bimbo's) gives the day and the clock time in its own spans. The rest comes from the event block: the
//            title, the price, the age line, and the buy button, which says sold out, cancelled or moved.
//
// Sold out and cancelled events stay in the list, with the session's status set. An event the venue says has moved
// to another room is left out, because the page no longer says where it is.
import { clockMinutes, localToUtcMs, monthNumber, priceCents, squash, yearFor } from '../util.js';
import { areaOf, decodeEntities, emptyItem, hrefs, inArea, sessionAt, textOf } from './common.js';

const EVENT_LINK = /^https?:\/\/[^/]+\/tm-event\/[a-z0-9-]+\/$/;
const NEXT_PAGE = /<a\b[^>]*class="[^"]*\bnext\b[^"]*\bpage-numbers\b[^"]*"[^>]*\shref="([^"]+)"|<a\b[^>]*\shref="([^"]+)"[^>]*class="[^"]*\bnext\b[^"]*\bpage-numbers\b/i;

export function list(body, ctx) {
  const host = new URL(ctx.url).host;
  const pages = [];
  for (const url of hrefs(body, ctx.url)) {
    if (EVENT_LINK.test(url) && new URL(url).host === host) pages.push({ url, step: 'item' });
  }
  const m = NEXT_PAGE.exec(body);
  const next = m ? new URL(decodeEntities(m[1] ?? m[2]), ctx.url) : null;
  const pageNumber = Number(/\/page\/(\d+)\/?$/.exec(new URL(ctx.url).pathname)?.[1] ?? 1);
  if (next && next.host === host && pageNumber < (ctx.source.maxPages ?? 8)) pages.push({ url: next.href, step: 'list' });
  return { items: [], pages };
}

// The raw (not decoded) value of a query parameter in the Google Calendar link, so it can be quoted as it stands.
const param = (query, name) => new RegExp(`(?:^|&(?:amp;|#038;)?)${name}=([^&]*)`).exec(query)?.[1] ?? null;
// "420+Mason+St%2CSan+Francisco%2CCalifornia%2CUS" as "420 Mason St, San Francisco, California".
// Null when the value is not valid percent-encoding.
const street = (s) => {
  let decoded;
  try {
    decoded = decodeURIComponent(s.replace(/\+/g, ' '));
  } catch {
    return null;
  }
  return decoded.split(',').map(squash).filter((p) => p !== '' && !/^(?:US|USA)$/.test(p)).join(', ') || null;
};

const WEEKDAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];

// The start of an event page with no Google Calendar link: the day written as "February 10, 2027", "Fri, Dec 18" or
// "Mon | Feb 1", and the clock time written as "8:00 pm" or "Show: 08:00 pm". A day with no year takes the year that
// puts it on the weekday the page names, else the nearest coming one. Returns UTC ms or NaN.
function startFromSpans(block, nowMs, zone) {
  const dayText = textOf(/class="tw-event-date"[^>]*>([\s\S]*?)<\/span>/.exec(block)?.[1] ?? '');
  const timeText = textOf(/class="tw-event-time"[^>]*>([\s\S]*?)<\/span>/.exec(block)?.[1] ?? '');
  const month = /\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+(\d{1,2})\b/i.exec(dayText);
  const clock = /(\d{1,2}(?::\d{2})?\s*[ap]\.?m\.?)/i.exec(timeText);
  const minutes = clock ? clockMinutes(clock[1]) : null;
  if (!month || minutes === null) return NaN;
  const m = monthNumber(month[1]);
  const d = Number(month[2]);
  const written = /\b(20\d{2})\b/.exec(dayText)?.[1];
  const weekday = /\b(sun|mon|tue|wed|thu|fri|sat)[a-z]*\b/i.exec(dayText)?.[1]?.toLowerCase();
  let year = written ? Number(written) : yearFor(m, d, nowMs, zone);
  if (!written && weekday && WEEKDAYS[new Date(Date.UTC(year, m - 1, d)).getUTCDay()] !== weekday) year += 1;
  return localToUtcMs(year, m, d, Math.floor(minutes / 60), minutes % 60, zone);
}

export function item(body, ctx) {
  const source = ctx.source;
  const area = areaOf(source);
  const none = { items: [], pages: [] };
  // The event block starts at the plugin's detail container (the plugin's upcoming-event widget has the same id but
  // not the class). Related events come after it, so nothing outside the block is read.
  const found = /<div\b[^>]*\bid="tw-responsive"[^>]*\bclass="[^"]*\btm-event-details\b/.exec(body);
  if (!found) return none;
  const start = found.index;
  const related = body.indexOf('related-events', start);
  const block = body.slice(start, related > 0 ? related : start + 20000);

  const gcal = /href="https?:\/\/(?:www\.)?google\.com\/calendar\/event\?([^"]*)"/.exec(block)?.[1] ?? null;
  const dates = gcal ? /(?:^|&|;)dates=(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(?=\/|&|$)/.exec(gcal) : null;
  let ms;
  let timeQuote;
  if (dates) {
    ms = localToUtcMs(Number(dates[1]), Number(dates[2]), Number(dates[3]), Number(dates[4]), Number(dates[5]), area.timeZone);
    timeQuote = `${dates[1]}${dates[2]}${dates[3]}T${dates[4]}${dates[5]}${dates[6]}`;
  } else {
    ms = startFromSpans(block, ctx.nowMs, area.timeZone);
    timeQuote = /class="tw-event-time"[^>]*>\s*([^<]*?)\s*</.exec(block)?.[1] ?? null;
  }
  if (!Number.isFinite(ms) || !timeQuote) return none;

  // The title: the block's own name element. The quote is the page's raw words.
  const rawTitle = /class="tw-name[^"]*"[^>]*>\s*([^<]*?)\s*<\/div>/.exec(block)?.[1] ?? '';
  if (rawTitle === '') return none;

  // The buy button: its class and words say sold out, cancelled, postponed or moved.
  const buyArea = block.slice(0, block.indexOf('google-calendar') > 0 ? block.indexOf('google-calendar') : block.length);
  const button = /<a\b[^>]*class="[^"]*\btw-buy-tix-btn\b([^"]*)"[^>]*>([^<]*)</.exec(buyArea);
  const words = squash(textOf(button?.[2] ?? ''));
  if (/\bmoved\b/i.test(words)) return none;
  let status = 'live';
  if (/\bcancel+ed\b/i.test(words)) status = 'cancelled';
  else if (/\bpostponed\b/i.test(words)) status = 'postponed';
  else if (/\btw_soldout\b/.test(button?.[1] ?? '') || /\bsold\s*out\b/i.test(words)) status = 'sold_out';

  const out = emptyItem();
  out.key = ctx.url;
  out.link = ctx.url;
  out.title = squash(decodeEntities(rawTitle));
  const defaults = source.defaultPlace ?? { name: null, address: null, lat: null, lon: null };
  const rawAddress = gcal ? param(gcal, 'location') : null;
  const gcalAddress = rawAddress ? street(rawAddress) : null;
  const address = gcalAddress ? rawAddress : null;
  const written = /class="tw-venue-address[^"]*"[^>]*>\s*([^<]*?)\s*</.exec(block)?.[1] ?? null;
  out.place = { ...defaults, address: gcalAddress ?? (written ? squash(decodeEntities(written)).replace(/\s+,/g, ',') : defaults.address) };
  if (!inArea(out.place, area)) return none;
  out.sessions.push(sessionAt(ms, null, status));
  const image = /class="event-img[^"]*"[^>]*\ssrc="([^"]+)"/.exec(block);
  out.photo = image ? decodeEntities(image[1]) : null;

  const description = /class="tw-description"[^>]*>([\s\S]*?)<\/div>/.exec(block);
  const text = description ? textOf(description[1]) : '';
  out.description = text !== '' ? text.slice(0, 1000) : null;

  const price = /class="tw-price"[^>]*>\s*([^<]*?)\s*</.exec(block);
  const cents = price ? priceCents(price[1], area.currency) : null;
  if (cents !== null) out.price = { cents, text: price[1] };
  const age = /class="tw-age-restriction"[^>]*>\s*([^<]*?)\s*</.exec(block);
  if (age) {
    const n = /(\d{1,2})\s*(?:\+|and\s+(?:over|up|older))/i.exec(age[1]);
    if (n) out.minAge = Number(n[1]);
    else if (/all\s+ages/i.test(age[1])) out.minAge = 0;
  }
  out.quotes = {
    title: rawTitle,
    time: timeQuote,
    place: address ?? written,
    price: cents !== null ? price[1] : null,
    age: out.minAge !== null ? age[1] : null,
  };
  return { items: [out], pages: [] };
}
