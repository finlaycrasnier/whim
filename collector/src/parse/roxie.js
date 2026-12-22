// The Roxie Theater's calendar page (roxie.com/calendar/): one page with every month the cinema has scheduled, so
// one read gives all its screenings and no film page is read. Each month is <div id="full-month-2026-12">; each day
// is <span class="calendar-day">18</span> followed by that day's films, and each film shows its title, its link and
// the time of each screening (<span class="film-showtime">8:05 pm</span>). One film is one item, with a session for
// each screening. Days that have passed are dropped. A "Theater Closed" notice is not a film and is left out.
//
// The film's own page is the link. Later months link a film by its post id (?p=34744), which robots.txt forbids
// reading, so the collector links to it and never reads it. The same film can have both forms, so a film is grouped
// by its title and its key comes from the title.
import { clockMinutes, localToUtcMs, squash } from '../util.js';
import { areaOf, decodeEntities, emptyItem, inArea, readMark, sessionAt, textOf } from './common.js';

// A plain comparison sorts the sessions: localeCompare loads the locale data, which cost 9 ms of CPU on a cold start.
const FILM = /<span class="film"><a href="([^"]*)"><p class="film-title">([\s\S]*?)<\/p><\/a><a[^>]*><span class="film-showtime"[^>]*>([^<]*)<\/span>/g;
const CLOSED = /^\s*theat(?:er|re)\s+closed\b/i;

const slug = (title) => title.toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

export function parse(body, ctx) {
  const area = areaOf(ctx.source);
  const place = ctx.source.defaultPlace ?? { name: null, address: null, lat: null, lon: null };
  const films = new Map();
  const months = body.split('id="full-month-').slice(1);
  for (const month of months) {
    const ym = /^(\d{4})-(\d{2})"/.exec(month);
    if (!ym) continue;
    const days = month.split('<span class="calendar-day">').slice(1);
    for (const day of days) {
      const dayNumber = /^(\d{1,2})</.exec(day);
      if (!dayNumber) continue;
      FILM.lastIndex = 0;
      let m;
      while ((m = FILM.exec(day)) !== null) {
        const rawTitle = m[2].trim();
        // A mark ("SOLD OUT - Example Film") belongs to this screening, not to the film.
        const { title, status } = readMark(squash(textOf(rawTitle)));
        const minutes = clockMinutes(m[3]);
        if (title === '' || CLOSED.test(title) || minutes === null) continue;
        const ms = localToUtcMs(Number(ym[1]), Number(ym[2]), Number(dayNumber[1]), Math.floor(minutes / 60), minutes % 60, area.timeZone);
        if (!Number.isFinite(ms) || ms < ctx.nowMs - 3 * 3600000) continue;
        const key = slug(title);
        if (key === '') continue;
        const link = decodeEntities(m[1]).split('#')[0];
        const film = films.get(key) ?? { title, rawTitle, link, firstTime: m[3].trim(), starts: new Set(), sessions: [] };
        // A pretty film address beats a post-id one.
        if (!/\?/.test(link) && /\?/.test(film.link)) film.link = link;
        if (!film.starts.has(ms)) {
          film.starts.add(ms);
          film.sessions.push(sessionAt(ms, null, status ?? 'live'));
        }
        films.set(key, film);
      }
    }
  }
  const items = [];
  for (const [key, film] of films) {
    const item = emptyItem();
    item.key = `${new URL(ctx.url).origin}/film#${key}`;
    item.link = film.link;
    item.title = film.title;
    item.place = { ...place };
    if (!inArea(item.place, area)) continue;
    item.sessions = film.sessions.sort((a, b) => (a.start < b.start ? -1 : 1));
    item.quotes = { title: film.rawTitle, time: film.firstTime, place: null };
    items.push(item);
  }
  return { items, pages: [] };
}
