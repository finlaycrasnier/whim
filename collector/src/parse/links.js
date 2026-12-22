// A list page that is an index: it names each item's own page, and the item page holds the facts (design: "The list
// page is an index"). The register entry gives the pattern an item link matches (source.itemPattern), and the item
// pages are read with the source's item parser (jsonld by default).
//
// The list page may be an HTML page (its <a href> links) or an RSS or Atom feed (its <link> elements). A feed's dates
// are when a post was published, not when the event is, so only its links are read. stripQuery: the site's robots.txt
// forbids some queries (The Horn forbids ?format=), so a link's query is dropped before it is matched.
//
// urlDate: a link that carries its event's day in the path (Biscuits and Blues writes /find-a-show/20261218name).
// The pattern's three groups are the year, month and day. A link whose day has passed in the source's city is left
// out, so the item pages of a list that keeps old events are not read.
import { absolute, areaOf, decodeEntities, hrefs } from './common.js';
import { localDate } from '../util.js';

// The links of an RSS or Atom feed: <link>address</link> and <link href="address"/>.
function feedLinks(body, base) {
  const out = [];
  const re = /<link\b[^>]*?(?:\shref\s*=\s*["']([^"']*)["'][^>]*\/?>|>\s*(?:<!\[CDATA\[)?\s*([^<\s\]]+)\s*(?:\]\]>)?\s*<\/link>)/gi;
  let m;
  while ((m = re.exec(body)) !== null) {
    const url = absolute(decodeEntities(m[1] ?? m[2]), base);
    if (url) out.push(url);
  }
  return out;
}

export function parse(body, ctx) {
  const pattern = new RegExp(ctx.source.itemPattern);
  const skip = ctx.source.skipPattern ? new RegExp(ctx.source.skipPattern) : null;
  const dated = ctx.source.urlDate ? new RegExp(ctx.source.urlDate) : null;
  const today = dated ? localDate(ctx.nowMs, areaOf(ctx.source).timeZone) : null;
  const isFeed = /^\s*(?:<\?xml[^>]*>\s*)?<(?:rss|feed)\b/i.test(body);
  const found = isFeed ? feedLinks(body, ctx.url) : hrefs(body, ctx.url);
  const pages = [];
  const seen = new Set();
  for (let url of found) {
    if (ctx.source.stripQuery === true) {
      const u = new URL(url);
      u.search = '';
      url = u.href;
    }
    if (seen.has(url) || !pattern.test(url) || (skip && skip.test(url)) || url === ctx.url) continue;
    const day = dated ? dated.exec(url) : null;
    if (day && `${day[1]}-${day[2]}-${day[3]}` < today) continue;
    seen.add(url);
    pages.push({ url, step: 'item' });
  }
  return { items: [], pages };
}
