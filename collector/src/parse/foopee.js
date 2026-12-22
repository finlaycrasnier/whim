// The List (foopee.com): plain HTML pages by week. The index page links to by-date.0.html and the next pages. A
// week page has a heading per day (<B>Sun Dec 13</B>) and one line per show:
//   <LI><B><A ...>Example Saloon, S.F.</A></B> <A>Paper Cranes</A>, <A>Bright Static</A> 21+ $15 4pm/5pm (early 21+ show)
// The source's notation (recorded in the hand run): a slash time is doors/show, so the second time is the start;
// "til 9pm" is the end; "a/a" is all ages; "21+" and "18+" are age limits; the first dollar amount is the price.
// Only shows in San Francisco (", S.F.") are kept.
import { clockMinutes, localToUtcMs, monthNumber, yearFor } from '../util.js';
import { absolute, emptyItem, readMark, sessionAt, squash, textOf, worseStatus } from './common.js';

const DAY = /<A NAME="[^"]*"><B>(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun) ([A-Z][a-z]{2}) (\d{1,2})<\/B><\/A>/g;
const SHOW = /<LI><B><A [^>]*>([^<]*)<\/A><\/B>([^\n]*)/g;

// The index page: the week pages to read.
function weekPages(body, base) {
  const out = [];
  const re = /<A HREF="(by-date\.\d+\.html)">/gi;
  let m;
  while ((m = re.exec(body)) !== null) {
    const url = absolute(m[1], base);
    if (url && !out.some((p) => p.url === url)) out.push({ url, step: 'list' });
  }
  return out;
}

// The facts after the band names: age, price, times. rest is the text after the last band.
export function readTail(rest) {
  const out = { minAge: null, ageQuote: null, priceText: null, cents: null, start: null, end: null, timeQuote: null };
  const age = /(a\/a|\d{2}\+)/.exec(rest);
  if (age) {
    out.ageQuote = age[1];
    out.minAge = age[1] === 'a/a' ? 0 : Number(age[1].slice(0, 2));
  }
  const price = /(\$\d+(?:\.\d{2})?(?:\/\$\d+(?:\.\d{2})?)*)/.exec(rest);
  if (price) {
    out.priceText = price[1];
    out.cents = Math.round(Number(price[1].split('/')[0].slice(1)) * 100);
  } else if (/\bfree\b/i.test(rest)) {
    out.priceText = 'free';
    out.cents = 0;
  }
  const time = /(\d{1,2}(?::\d{2})?[ap]m)(?:\/(\d{1,2}(?::\d{2})?[ap]m))?(?:\s+til\s+(\d{1,2}(?::\d{2})?[ap]m))?/.exec(rest);
  if (time) {
    out.timeQuote = time[0];
    out.start = clockMinutes(time[2] ?? time[1]);
    out.end = time[3] ? clockMinutes(time[3]) : null;
  }
  return out;
}

export function parse(body, ctx) {
  if (!/Listing By Date/i.test(body)) return { items: [], pages: weekPages(body, ctx.url) };
  const items = [];
  const days = [];
  let d;
  DAY.lastIndex = 0;
  while ((d = DAY.exec(body)) !== null) days.push({ at: d.index, month: monthNumber(d[1]), day: Number(d[2]), quote: d[0] });
  let s;
  SHOW.lastIndex = 0;
  while ((s = SHOW.exec(body)) !== null) {
    const venue = squash(s[1]);
    if (!/,\s*S\.F\.$/.test(venue)) continue;
    const day = [...days].reverse().find((x) => x.at < s.index);
    if (!day || !day.month) continue;
    const line = s[2];
    const bands = [];
    const bandRe = /<A [^>]*>([^<]*)<\/A>/g;
    let b;
    let lastEnd = 0;
    while ((b = bandRe.exec(line)) !== null) {
      bands.push(squash(b[1]));
      lastEnd = b.index + b[0].length;
    }
    if (bands.length === 0) continue;
    // A mark is read for each band. A support act marked cancelled or postponed is left out; the show takes a mark
    // only from its first band or from after the last one.
    const marks = bands.map((band) => readMark(band));
    const names = marks.filter((m, i) => i === 0 || !['cancelled', 'postponed'].includes(m.status)).map((m) => m.title);
    const tailText = textOf(line.slice(lastEnd));
    const status = worseStatus(marks[0].status ?? 'live', readMark(tailText).status ?? 'live');
    const tail = readTail(tailText);
    if (tail.start === null) continue;
    const year = yearFor(day.month, day.day, ctx.nowMs);
    const startMs = localToUtcMs(year, day.month, day.day, Math.floor(tail.start / 60), tail.start % 60);
    if (!Number.isFinite(startMs)) continue;
    let endMs = null;
    if (tail.end !== null) {
      const next = tail.end <= tail.start ? 1 : 0;
      const e = new Date(Date.UTC(year, day.month - 1, day.day + next));
      endMs = localToUtcMs(e.getUTCFullYear(), e.getUTCMonth() + 1, e.getUTCDate(), Math.floor(tail.end / 60), tail.end % 60);
    }
    const place = venue.replace(/,\s*S\.F\.$/, '');
    const title = names.join(', ');
    const item = emptyItem();
    const dayText = `${year}-${String(day.month).padStart(2, '0')}-${String(day.day).padStart(2, '0')}`;
    const act = marks[0].title;
    item.key = `${dayText}|${place}|${act}`;
    item.link = ctx.url;
    item.title = title;
    item.act = act;
    item.place.name = place;
    item.place.address = 'San Francisco';
    item.sessions.push(sessionAt(startMs, endMs, status));
    item.price = tail.priceText ? { cents: tail.cents, text: tail.priceText } : null;
    item.minAge = tail.minAge;
    item.category = 'concert';
    const lineText = squash(textOf(`${s[1]} ${line}`));
    item.description = `${title} at ${place}. ${lineText}`;
    item.quotes = { title: bands[0], time: tail.timeQuote, place: venue, price: tail.priceText, age: tail.ageQuote, day: day.quote, row: lineText };
    items.push(item);
  }
  return { items, pages: [] };
}
