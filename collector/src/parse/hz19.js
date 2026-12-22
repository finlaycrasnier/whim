// 19hz.info, the Bay Area listing: one HTML table. Each dated row holds the day and time, "title @ venue (city)",
// the tags (the source's genre words), "price | age", the organisers and links, and a hidden date cell
// (<div class='shrink'>2026/12/17</div>). Rows with no hidden date are the weekly and monthly nights, which say
// "Mondays" and give no date, so they are left out. Only rows in San Francisco are kept.
import { localToUtcMs, priceCents } from '../util.js';
import { decodeEntities, emptyItem, readMark, sessionAt, squash, textOf } from './common.js';

// Rows and cells are cut with indexOf: a lazy regular expression over the 216 KB page costs about 15 ms of CPU, and
// indexOf about 0.5 ms.
function rowsOf(body) {
  const out = [];
  let i = body.indexOf('<tr');
  // The next </tr> is found once and kept until a row passes it, so a page with unclosed rows is still read once.
  let end = -2;
  while (i !== -1) {
    const next = body.indexOf('<tr', i + 3);
    if (end !== -1 && end < i) end = body.indexOf('</tr>', i);
    const stop = end !== -1 && (next === -1 || end < next) ? end : next === -1 ? body.length : next;
    const c = body.charCodeAt(i + 3);
    if (c === 62 || c === 32) out.push(body.slice(i, stop));
    i = next;
  }
  return out;
}

// The contents of each <td> of a row, up to the next <td> or the row's end.
function cellsOf(row) {
  return row.split('<td').slice(1).map((part) => part.slice(part.indexOf('>') + 1));
}

// "(10pm-2am)", "(8pm)", "(9:30pm-1:30am)". Returns [start minutes, end minutes or null].
function times(raw) {
  // A run over several days says "(Fri: 3pm-Sun: 10pm)": the start counts, and the end is on another day, so it is
  // left out.
  const days = raw.match(/\((?:Mon|Tue|Wed|Thu|Fri|Sat|Sun):|-(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun):/g) ?? [];
  const text = raw.replace(/(Mon|Tue|Wed|Thu|Fri|Sat|Sun):\s*/g, '');
  const span = times1(text);
  if (span && days.length > 1) span[1] = null;
  return span;
}

function times1(text) {
  const m = /\((\d{1,2})(?::(\d{2}))?\s*(am|pm)(?:\s*-\s*(\d{1,2})(?::(\d{2}))?\s*(am|pm))?\)/i.exec(text);
  if (!m) return null;
  const at = (h, min, ap) => ((Number(h) % 12) + (ap.toLowerCase() === 'pm' ? 12 : 0)) * 60 + Number(min ?? 0);
  return [at(m[1], m[2], m[3]), m[4] ? at(m[4], m[5], m[6]) : null];
}

function age(text) {
  const m = /(\d{2})\s*\+?\s*$/.exec(text.trim());
  if (/all ages|a\/a/i.test(text)) return 0;
  return m ? Number(m[1]) : null;
}

// A big page is read in parts (ctx.from, ctx.limit count the San Francisco rows), so each queue run stays inside
// its CPU budget. total says how many rows the page holds.
export function parse(body, ctx = {}) {
  const items = [];
  const rows = rowsOf(body).filter((r) => r.includes("class='shrink'") && r.includes('(San Francisco)'));
  const from = ctx.from ?? 0;
  for (const raw of rows.slice(from, from + (ctx.limit ?? Infinity))) {
    const date = /<div class='shrink'>(\d{4})\/(\d{2})\/(\d{2})<\/div>/.exec(raw);
    if (!date) continue;
    const cells = cellsOf(raw);
    if (cells.length < 4) continue;
    const titleCell = cells[1];
    const venueMatch = /@\s*([^<]*?)\s*\(([^)]*)\)\s*$/.exec(textOf(titleCell));
    if (!venueMatch || venueMatch[2].trim().toLowerCase() !== 'san francisco') continue;
    const linkMatch = /<a\s[^>]*href='([^']*)'[^>]*>([\s\S]*?)<\/a>/i.exec(titleCell);
    const title = squash(textOf(linkMatch ? linkMatch[2] : titleCell.split('@')[0]));
    if (!title) continue;
    const span = times(textOf(cells[0]));
    if (!span) continue;
    const [y, mo, d] = [Number(date[1]), Number(date[2]), Number(date[3])];
    const startMs = localToUtcMs(y, mo, d, Math.floor(span[0] / 60), span[0] % 60);
    let endMs = null;
    if (span[1] !== null) {
      const endDay = span[1] <= span[0] ? new Date(Date.UTC(y, mo - 1, d + 1)) : new Date(Date.UTC(y, mo - 1, d));
      endMs = localToUtcMs(endDay.getUTCFullYear(), endDay.getUTCMonth() + 1, endDay.getUTCDate(), Math.floor(span[1] / 60), span[1] % 60);
    }
    if (!Number.isFinite(startMs)) continue;
    const priceAge = textOf(cells[3]);
    const [priceText, ageText] = priceAge.includes('|') ? priceAge.split('|').map((s) => s.trim()) : [priceAge.trim(), ''];
    const item = emptyItem();
    const link = linkMatch ? decodeEntities(linkMatch[1]) : null;
    item.key = `${y}-${date[2]}-${date[3]}|${readMark(title).title}|${venueMatch[1]}`;
    item.link = link;
    item.title = title;
    item.place.name = squash(venueMatch[1]);
    item.place.address = 'San Francisco';
    item.sessions.push(sessionAt(startMs, endMs));
    const cents = priceText ? priceCents(priceText) : null;
    item.price = priceText ? { cents, text: priceText } : null;
    item.minAge = ageText ? age(ageText) : null;
    item.genre = squash(textOf(cells[2])) || null;
    item.organiser = squash(textOf(cells[4] ?? '')) || null;
    item.category = 'club night';
    item.description = squash(`${title} at ${item.place.name}. ${item.genre ? `Music: ${item.genre}.` : ''} ${priceAge}`);
    const rowText = textOf(raw);
    item.quotes = { title, time: textOf(cells[0]), place: venueMatch[0], price: priceText || null, age: ageText || null, genre: item.genre, row: rowText };
    items.push(item);
  }
  return { items, pages: [], total: rows.length };
}
