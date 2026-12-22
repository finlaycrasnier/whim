// San Francisco Public Library events, from the list pages at sfpl.org/events?page=N (the site has no feed). Ported
// from collecting/scripts/sfpl.py: an event block starts at <article … about="/events/…">, its start and end are the
// datetime="start/end" of its <time> tag, its title is the h2.event__title, and its branch is the short name in the
// event location field. A block with no time tag, no ISO start with an offset, or no title is skipped. Nothing is
// filled in.
import { squash } from '../util.js';
import { emptyItem, sessionAt, textOf } from './common.js';

const SITE = 'https://sfpl.org';
const START = /<article\b[^>]*?\babout="(\/events\/[^"]+)"/g;
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})$/;

function blocks(page) {
  const starts = [...page.matchAll(START)];
  return starts.map((m, i) => {
    let text = page.slice(m.index, i + 1 < starts.length ? starts[i + 1].index : page.length);
    if (i + 1 === starts.length) {
      let depth = 0;
      for (const tag of text.matchAll(/<(\/?)article\b[^>]*>/gi)) {
        depth += tag[1] ? -1 : 1;
        if (depth === 0) {
          text = text.slice(0, tag.index + tag[0].length);
          break;
        }
      }
    }
    return { about: m[1], text };
  });
}

// The link words of the first field whose class holds name: the links in its field__item elements, up to the next
// field. (Read as any link in the next 4000 characters, the audience field also took the topic links, the "Quick
// View" button and the branch name.)
function field(text, name, max = 6) {
  const i = text.indexOf(name);
  if (i < 0) return [];
  const next = text.indexOf('field--name-', i + name.length);
  const rest = text.slice(i, next < 0 ? i + 4000 : Math.min(next, i + 4000));
  return [...rest.matchAll(/class="[^"]*\bfield__item\b[^"]*"[^>]*>\s*<a\b[^>]*>([\s\S]*?)<\/a>/gi)].slice(0, max).map((m) => squash(textOf(m[1]))).filter(Boolean);
}

export function parse(body, ctx) {
  const items = [];
  const seen = new Set(ctx.context?.seen ?? []);
  for (const { about, text } of blocks(body)) {
    const tag = /<time\b[^>]*>/i.exec(text);
    if (!tag) continue;
    const attr = /\bdatetime=("([^"]*)"|'([^']*)')/i.exec(tag[0]);
    if (!attr) continue;
    const value = attr[2] ?? attr[3];
    const [start, end] = value.split('/');
    if (!ISO.test(start)) continue;
    const titleMatch = /<h2\b[^>]*class="[^"]*\bevent__title\b[^"]*"[^>]*>([\s\S]*?)<\/h2>/i.exec(text);
    const title = titleMatch ? squash(textOf(titleMatch[1])) : '';
    if (!title) continue;
    const link = SITE + about;
    if (seen.has(link)) continue;
    seen.add(link);
    const startMs = Date.parse(start);
    const endMs = end && ISO.test(end) ? Date.parse(end) : null;
    const loc = text.indexOf('field--name-field-event-location');
    const shortName = loc >= 0 ? /field--name-field-short-name[^>]*>([\s\S]*?)<\/div>/.exec(text.slice(loc)) : null;
    const branch = shortName ? squash(textOf(shortName[1])) : null;
    const audiences = field(text, 'field--name-field-event-audience');
    const topics = field(text, 'field--name-field-event-topic');
    const item = emptyItem();
    item.key = link;
    item.link = link;
    item.title = title;
    item.place.name = branch ? (/library/i.test(branch) ? branch : `${branch} Library`) : 'San Francisco Public Library';
    item.place.address = 'San Francisco';
    item.sessions.push(sessionAt(startMs, endMs));
    // Every word of the field, not the first six, so an adult audience late in a long list still counts.
    item.audience = audiences.length ? field(text, 'field--name-field-event-audience', 30) : null;
    item.category = [...topics, ...audiences].join(', ') || null;
    item.organiser = 'San Francisco Public Library';
    item.description = squash(`${title}. A San Francisco Public Library programme${branch ? ` at ${item.place.name}` : ''}. ${topics.length ? `Topics: ${topics.join(', ')}.` : ''} ${audiences.length ? `For: ${audiences.join(', ')}.` : ''}`);
    item.quotes = { title, time: attr[0], place: branch };
    items.push(item);
  }
  // The next list page, while this one held events (sfpl.py stops at a page with no event or no new event).
  const pages = [];
  const page = Number(new URL(ctx.url).searchParams.get('page') ?? '0');
  const maxPages = ctx.source.maxPages ?? 150;
  if (items.length > 0 && page + 1 < maxPages) pages.push({ url: `${SITE}/events?page=${page + 1}`, step: 'list' });
  return { items, pages };
}
