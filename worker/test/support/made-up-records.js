// Made-up activity records in the shape of planning/data/*-records.json, so the tests can fill a database as large as
// the live one. The collected records are not in this repo. Every title, place, act, organiser and page here is
// invented. The same call always gives the same records.

const ADJECTIVES = [
  'Amber', 'Borrowed', 'Copper', 'Drowsy', 'Eleventh', 'Folded', 'Gentle', 'Hollow', 'Indigo', 'Jolly', 'Kindled', 'Lopsided',
  'Marbled', 'Nimble', 'Orchard', 'Patchwork', 'Quiet', 'Rusty', 'Saffron', 'Tangled', 'Upside', 'Velvet', 'Wandering', 'Yonder',
];
const NOUNS = [
  'Anchor', 'Badger', 'Compass', 'Daffodil', 'Engine', 'Fiddle', 'Gazebo', 'Hedgehog', 'Icicle', 'Jigsaw', 'Kettle', 'Lantern',
  'Marmalade', 'Nutmeg', 'Otter', 'Pavilion', 'Quill', 'Rhubarb', 'Snowdrop', 'Teapot', 'Umbrella', 'Violet', 'Windmill', 'Zeppelin',
];
// Each kind with what a title adds to the name, and the genres it uses. null is a record with no genre.
const KINDS = [
  ['Live shows', ['Trio', 'Orchestra', 'Players'], ['made-up jazz', 'made-up folk', null]],
  ['Arts and culture', ['Exhibition', 'Gallery Night'], ['paper sculpture', null]],
  ['Food and drink', ['Tasting', 'Supper'], ['soup tasting', null]],
  ['Learning and making', ['Workshop', 'Talk'], ['kite making', null]],
  ['Exercise and sport', ['Run', 'Yoga Hour'], [null]],
  ['Social and games', ['Game Night', 'Social'], ['board games', null]],
  ['Film', ['Screening'], ['silent film', null]],
  ['Wellbeing', ['Sound Bath'], [null]],
  ['Outdoors', ['Walk'], ['bird walk', null]],
  ['Volunteering', ['Garden Morning'], [null]],
];

// Per city: the id and file prefix, the middle of the map, the winter UTC offset and the money. No id of a real record
// has an x after its prefix.
const CITIES = {
  sf: { id: 'sfx', lat: 37.77, lon: -122.43, offset: '-08:00', currency: 'USD', sign: '$', normalPrice: 'normal_price_usd' },
  watford: { id: 'wfx', lat: 51.657, lon: -0.396, offset: '+00:00', currency: 'GBP', sign: '£', normalPrice: 'normal_price_gbp' },
  london: { id: 'ldx', lat: 51.51, lon: -0.12, offset: '+00:00', currency: 'GBP', sign: '£', normalPrice: 'normal_price_gbp' },
};
const START_HOURS = [9, 11, 14, 17, 18, 19, 20, 21];

const pad = (n, width = 2) => String(n).padStart(width, '0');
const slug = (text) => text.toLowerCase().replace(/[^a-z0-9]+/g, '-');
const dayAfter = (from, n) => new Date(Date.parse(`${from}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

function madeUpRecord(city, i) {
  const c = CITIES[city];
  const name = `${ADJECTIVES[i % 24]} ${NOUNS[(i + Math.floor(i / 24)) % 24]}`;
  const [kind, forms, genres] = KINDS[i % KINDS.length];
  // The name repeats after 576 records and the round number keeps the title unique.
  const round = Math.floor(i / 576) + 1;
  const title = `${name} ${forms[i % forms.length]}${round > 1 ? ` ${round}` : ''}`;
  const place = i % 150;
  const placeName = `${NOUNS[place % 24]} ${['Hall', 'Yard', 'Rooms', 'House', 'Barn', 'Cellar', 'Loft'][Math.floor(place / 24)]}`;
  // One record in 40 has no map location, one in 25 is listed by day with no time.
  const located = i % 40 !== 39;
  const byDay = i % 25 === 24;
  const sessions = Array.from({ length: 1 + (i % 3) }, (_, n) => {
    const day = dayAfter('2026-12-10', (i * 5) % 50 + n * 7);
    if (byDay) return { start: day, end: null, status: 'live' };
    const hour = START_HOURS[(i + Math.floor(i / 8)) % START_HOURS.length];
    const at = (h) => `${day}T${pad(h)}:00:00${c.offset}`;
    return { start: at(hour), end: i % 4 === 0 ? null : at(hour + 2), status: i % 30 === 29 ? 'sold_out' : 'live' };
  });
  const amount = [0, 5, 12, 18, 25, 40, 75, null][i % 8];
  const alcohol = kind === 'Food and drink' && i % 20 === 2;
  return {
    id: `${c.id}${pad(i + 1, 4)}`,
    title,
    description: `A made-up ${kind.toLowerCase()} event for the tests. ${name} meets at ${placeName}.`,
    photo: null,
    link: `https://example.com/${city}/${slug(title)}`,
    place_name: placeName,
    address: `${place + 1} Example Street`,
    map_location: located ? { lat: Number((c.lat + ((place % 15) - 7) * 0.003).toFixed(5)), lon: Number((c.lon + (Math.floor(place / 15) - 5) * 0.004).toFixed(5)) } : null,
    venue_id: place % 3 === 0 ? `made-up:${city}/${place + 1}` : null,
    organiser_id: i % 5 === 0 ? `org:made-up-${city}-${i % 60}` : null,
    act_id: kind === 'Live shows' ? `act:made-up-${city}-${i % 400}` : null,
    kind,
    genre: genres[Math.floor(i / KINDS.length) % genres.length],
    setting: kind === 'Outdoors' || kind === 'Volunteering' ? 'outdoors' : i % 7 === 0 ? null : 'indoors',
    after_dark: kind === 'Outdoors' ? 'daylight_only' : null,
    status: 'live',
    time: { fixed_start: true, text: sessions.map((s) => s.start.slice(0, 16)).join(', '), repeats: null, sessions, hours: [], until: null, closed_dates: [] },
    duration_minutes: i % 4 === 0 ? null : { min: 120, max: 120 },
    price: { amount, currency: c.currency, text: amount === null ? null : amount === 0 ? 'Free' : `${c.sign}${amount}` },
    booking: { required: [true, false, null][i % 3], lead_hours: null, text: null },
    restrictions: { min_age: [null, 0, 18, 21][i % 4], id_required: null, text: null },
    company: ['alone_ok', 'better_with_company', 'alone_ok', 'needs_company'][Math.floor(i / 3) % 4],
    kit_or_skill: null,
    alcohol_centred: alcohol,
    access: { step_free: [null, true, null, false][Math.floor(i / 2) % 4], text: null },
    normal_reach_minutes: 30,
    [c.normalPrice]: 20,
    last_checked: '2026-12-10',
    // The first San Francisco record holds the latest mark, so "the latest mark" has one answer.
    sentiment: { mark: [3, 4, 3, 5, 2, 3, 4][i % 7], reason: 'A made-up mark for the tests.', date: city === 'sf' && i === 0 ? '2026-12-10' : `2026-12-0${1 + (i % 9)}`, pages: [] },
  };
}

// How many records each city gets. San Francisco holds more than 3,000, about what the live catalogue held in December 2026.
export const MADE_UP_COUNTS = Object.freeze({ sf: 3200, watford: 60, london: 200 });

// { "<city>-made-up-records.json": { records } } for every city.
export function madeUpFiles(counts = MADE_UP_COUNTS) {
  return Object.fromEntries(
    Object.entries(counts).map(([city, n]) => [`${city}-made-up-records.json`, { about: 'Made-up records for the tests.', records: Array.from({ length: n }, (_, i) => madeUpRecord(city, i)) }]),
  );
}
