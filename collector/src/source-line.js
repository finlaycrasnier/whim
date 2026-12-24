// Records whose source gives a title and nothing else. The register says in one true sentence what such a source lists
// (sources.js: about), so no model has to guess it from the title. The sentence is the record's description, word for
// word. The rewrite and the profile, which only the taste matching reads, come from the hand-written texts below
// (sources.js: texts). The title still leads the activity text, so the name counts too. These records need only the
// embedding call.
import { SOURCE_BY_ID } from './sources.js';

// One pair of texts for each kind of listing. They keep the rules of model.js (textProblems) and say only what is true
// of every event of that kind.
export const LINE_TEXTS = Object.freeze({
  walk: {
    rewrite: 'You walk through part of a city with a volunteer guide and hear stories about the place. The effort is light, at a walking pace with stops to listen. You go around in a group, alone or with friends. The walk is outdoors, on streets and in public places. The mood is calm and curious.',
    profile: 'It feels like seeing the streets through the eyes of a local. People who like history and city stories tend to come. The pace is slow, with pauses to look and listen. The sound is one guide talking over the hum of the street.',
  },
  music: {
    rewrite: 'You watch and listen to live music played on a stage. The effort is low, and all you do is watch and listen. You are part of an audience, alone or with friends. The show is indoors, in a music venue. The mood is lively, with the music at the centre of the evening.',
    profile: 'It feels like a night out built around live music. Music fans tend to come, alone or in small groups. The pace follows the set, song by song. The sound is loud and the mood is lively.',
  },
  blues: {
    rewrite: 'You watch and listen to live blues played on a stage. The effort is low, and all you do is watch and listen. You are part of an audience, alone or with friends. The show is indoors, in a music club. The mood is warm, with the blues at the centre of the evening.',
    profile: 'It feels like a night in a music club, close to the players. People who love blues and live music tend to come. The pace follows the set, song by song. The sound is full and the mood is warm.',
  },
  club: {
    rewrite: 'You go out to a nightclub and dance to loud music. The effort is as high as you make it, on your feet on the dance floor. You are part of a crowd, alone or with friends. The night is indoors, in a club. The mood is lively and intense.',
    profile: 'It feels like a late night out on a dance floor. People who like dancing and club music tend to come. The pace is fast and steady. The sound is loud and the mood is full of energy.',
  },
  bar: {
    rewrite: 'You spend an evening out in a bar that puts on live music. The effort is low, and all you bring is yourself. You are among other guests, alone or with friends. The night is indoors, in a bar with a stage. The mood is lively and social.',
    profile: 'It feels like an easy night out in a local bar. People who like music and a drink with friends tend to come. The pace is relaxed. The sound is lively and the mood is sociable.',
  },
  show: {
    rewrite: 'You watch a live show on a big stage. The effort is low, and all you do is watch and listen. You are part of a large audience, alone or with friends. The show is indoors, in a large hall. The mood is lively, with the sense of a big occasion.',
    profile: 'It feels like a big night out, shared with a large hall. Fans of the act on stage tend to come. The pace follows the show. The sound is loud and the mood is excited.',
  },
  film: {
    rewrite: 'You sit and watch a film on the big screen. The effort is low, and all you do is watch and listen. You are part of an audience, alone or with friends. The screening is indoors, in a cinema. The mood is quiet and absorbed, with everyone watching the same story.',
    profile: 'It feels like settling into the dark for a story. People who love cinema tend to come, alone or with a friend. The pace is set by the film. The sound comes from the screen, and the room is quiet around it.',
  },
  comedy: {
    rewrite: 'You sit and watch comedy performed live on a stage. The effort is low, and all you do is listen and laugh. You are part of an audience, alone or with friends. The show is indoors, in a theatre. The mood is playful and light.',
    profile: 'It feels like a good laugh shared with a full room. People who like live comedy tend to come, often with friends. The pace is quick, from one joke to the next. The sound is talk from the stage and laughter from the seats.',
  },
});

const valueFor = (value, record) => (typeof value === 'function' ? value(record) : value) ?? null;
const same = (a, b) => String(a).trim().toLowerCase() === String(b).trim().toLowerCase();

const bare = (text) => String(text ?? '').toLowerCase().replace(/[\p{P}\p{S}\s]/gu, '');

// Whether a record's only text is its title: no description, or one that repeats the title (case, punctuation and spaces
// aside).
export const onlyTitle = (record) => !bare(record.description) || bare(record.description) === bare(record.title);

// The sentence that says what a source's listing is, or null when the register has none for it. record: an item or a
// record, for a source that lists several kinds.
export const sourceLine = (source, record) => valueFor(source?.about, record);

// The texts of a record whose only text is its title, or null when its own description says more, or its source has no
// sentence. A record staged before its source had a sentence, or with an older one, counts too. A source whose text
// never describes the event (sources.js: aboutAlways) gets its sentence whatever its record says.
export function lineTexts(record) {
  const source = SOURCE_BY_ID.get(record.source);
  const line = sourceLine(source, record);
  const said = record.description;
  if (!line || (!source.aboutAlways && said && !same(said, line) && !same(said, record.title) && said !== source.aboutBefore)) return null;
  return { description: line, ...LINE_TEXTS[valueFor(source.texts, record)], readBy: 'source-line' };
}

// The record with the price its source always has (sources.js: price), when the page gives none. The evidence says that
// the price comes from the register, and holds no quote.
export function withSourcePrice(record) {
  const price = SOURCE_BY_ID.get(record.source)?.price;
  if (!price || record.price || record.evidence?.empty?.price === 'read_failed') return record;
  const { price: _, ...empty } = record.evidence?.empty ?? {};
  const { empty: __, ...evidence } = record.evidence ?? {};
  return {
    ...record,
    price: { cents: price.cents, text: price.text },
    evidence: { ...evidence, facts: { ...evidence.facts, price: { from: 'source register', why: price.why } }, ...(Object.keys(empty).length ? { empty } : {}) },
  };
}
