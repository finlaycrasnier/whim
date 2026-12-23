// The photo of a card whose event has none that can be read: a photo of the venue, else a stock photo that fits the
// kind of activity (its scene key). place-photos.json lists the photos with their credits. It is generated, and
// bundled into the Worker, so a lookup costs no query.
//   places: { "<city key>|<place name, as placeKey writes it>": [url, credit] }
//   stock:  { "<scene key>": [[url, credit], ...] }, and "<city key>|<scene key>" for one city, which comes first: a
//           walking tour in London must not show the Golden Gate Bridge.
import { creditName } from '../../worker/scripts/cards/credit.mjs';
import DATA from './place-photos.json' with { type: 'json' };

// "Slim's" and "Slims" are one name, and so are "Café Du Nord" and "Cafe du Nord".
const normalised = (name) => String(name ?? '').normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase()
  .replace(/['’‘ʼ`]/g, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

// The key of a place in the list.
export const placeKey = (city, name) => `${city}|${normalised(name)}`;

// A place name up to its first comma, " - " or "(": "Main Hall" for "Main Hall (upstairs), 1 High St".
const shortName = (name) => String(name ?? '').split(/,| [-–—] |\(/)[0];

// FNV-1a: a small hash that spreads ids which differ in one letter.
function hash(text) {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193);
  return h >>> 0;
}

// The lookups over one list of photos. The tests pass their own list.
export function photoBook({ places, stock }) {
  const credits = new Map([...Object.values(places), ...Object.values(stock).flat()]);
  return {
    // The address of the photo to use, or null. seed: the activity's public id. It picks one stock photo of the
    // scene, always the same one, so two events of one kind mostly show different photos.
    fallbackPhoto({ city, place, scene, seed }) {
      for (const name of [place, shortName(place)]) {
        const venue = normalised(name) && places[placeKey(city, name)];
        if (venue) return venue[0];
      }
      const list = [stock[`${city}|${scene}`], stock[scene]].find((l) => l?.length) ?? [];
      return list.length ? list[hash(String(seed)) % list.length][0] : null;
    },
    // The credit line of a photo: the listed one, else the site it comes from. link: the event's own page, which names
    // the site when the photo sits on a rented image server.
    creditOf(url, link) {
      const listed = credits.get(url);
      if (listed) return listed;
      const name = URL.canParse(url) ? creditName(new URL(url).hostname, link) : '';
      return name ? `Photo: ${name}` : '';
    },
  };
}

export const PHOTOS = photoBook(DATA);
export const { fallbackPhoto, creditOf } = PHOTOS;
