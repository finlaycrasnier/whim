// The venue sites run by Another Planet Entertainment: The Castro Theatre and Bill Graham Civic Auditorium in San
// Francisco. Each site's home page lists every coming event as a card, so one page gives the whole programme and no
// event page is read. A card is <div class="mix detail-information"> and holds the show title, a support line, the
// start (itemprop="startDate" content="January 22, 2027 8:00pm", local time) and the buttons. A button with the class
// "soldout" marks a sold-out show. The sites name no venue in a card, so the register's defaultPlace is the place.
import { localToUtcMs, monthNumber, squash } from '../util.js';
import { areaOf, decodeEntities, emptyItem, inArea, sessionAt, textOf } from './common.js';

// The site's own category words, in words the kind rules know ("music" alone settles no kind, "live music" does).
const CATEGORY_WORDS = { music: 'live music', 'arts-theatre': 'theatre', comedy: 'comedy', film: 'film', community: 'community' };

const CARD = '<div class="mix detail-information"';
const START = /itemprop="startDate"\s+content="(([A-Za-z]+)\s+(\d{1,2}),\s+(\d{4})\s+(\d{1,2}):(\d{2})\s*([ap])m)"/i;

export function parse(body, ctx) {
  const area = areaOf(ctx.source);
  const place = ctx.source.defaultPlace ?? { name: null, address: null, lat: null, lon: null };
  const items = [];
  const seen = new Set();
  const parts = body.split(CARD).slice(1);
  for (const part of parts) {
    // The last card runs on into the footer, so a card is read up to its own closing buttons.
    const card = part.slice(0, 6000);
    const link = /href="(https?:\/\/[^"]*\/events\/[^"]+)"/.exec(card);
    const when = START.exec(card);
    const title = /class="show-title"[^>]*>([\s\S]*?)<\/h2>/.exec(card);
    if (!link || !when || !title) continue;
    const month = monthNumber(when[2]);
    let hour = Number(when[5]) % 12;
    if (when[7].toLowerCase() === 'p') hour += 12;
    const ms = month ? localToUtcMs(Number(when[4]), month, Number(when[3]), hour, Number(when[6]), area.timeZone) : NaN;
    const url = decodeEntities(link[1]).replace(/\/$/, '');
    if (!Number.isFinite(ms) || seen.has(url)) continue;
    seen.add(url);
    const item = emptyItem();
    item.key = url;
    item.link = url;
    item.title = squash(textOf(title[1]));
    const support = /class="support"[^>]*>([\s\S]*?)<\/(?:div|h3)>/.exec(card);
    const note = support ? textOf(support[1]) : '';
    item.description = note !== '' ? note.slice(0, 500) : null;
    const image = /<img\b[^>]*\ssrc="([^"]+)"/.exec(card);
    item.photo = image ? decodeEntities(image[1]) : null;
    item.place = { ...place };
    if (!inArea(item.place, area)) continue;
    const category = /data-category="([^"]*)"/.exec(part.slice(0, 400));
    item.category = category ? squash(category[1]).split(' ').filter((w) => w !== 'all').map((w) => CATEGORY_WORDS[w] ?? w.replace(/-/g, ' ')).join(', ') || null : null;
    item.sessions.push(sessionAt(ms, null, /class="[^"]*\bsoldout\b/.test(card) ? 'sold_out' : 'live'));
    item.quotes = { title: title[1].trim(), time: when[1], place: null };
    items.push(item);
  }
  return { items, pages: [] };
}
