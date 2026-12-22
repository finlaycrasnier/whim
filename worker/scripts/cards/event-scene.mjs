// The keyword rules that choose a card's scene from a record's kind, genre, title, place and description: a port of
// event_scene() in planning/design/scenes/assign.py, line for line. This module uses no Node API, so the collector
// Worker imports it too (collector/src/cards.js) and its scene cards match the static ones.

// The 30 scenes of planning/design/scenes/scenes.js. A test checks the list against that file.
export const SCENE_KEYS = Object.freeze([
  'arcade', 'cellar', 'museum', 'gallery', 'science', 'market', 'fair', 'climbing', 'bathhouse', 'coast', 'redwoods', 'lights',
  'bowling', 'minigolf', 'skating', 'jazz', 'food', 'games', 'volunteer', 'run', 'gig', 'dj', 'comedy', 'film', 'theater', 'yoga',
  'workshop', 'talk', 'sports', 'tour',
]);

// The scene for a record no rule matches.
export const FALLBACK_SCENE = 'tour';

const has = (t, ...patterns) => patterns.some((p) => new RegExp(p).test(t));

// Port of event_scene(r) in assign.py. r is the record as collected (kind in words, such as "Live shows").
export function eventScene(r) {
  const k = r.kind;
  const g = (r.genre || '').toLowerCase();
  const t = `${r.title} | ${r.place_name || ''}`.toLowerCase();
  if (k === 'Film' || has(g, 'film')) return 'film';
  if (k === 'Live shows') {
    if (has(g, 'comed', 'improv', 'stand-up', 'sketch') || has(t, 'comed', 'improv', 'stand-up', 'punch line', 'cobb', 'laugh', 'roast')) return 'comedy';
    if (has(t, 'b2b', 'rave\\b', '\\bdj')) return 'dj';
    if (has(t, 'karaoke', 'open mic')) return 'comedy';
    if (has(g, 'jazz') || has(t, 'jazz', 'quartet', 'quintet', 'trio\\b', 'tipple', 'bird and beckett', 'black cat', 'keys jazz', 'big band', 'swing')) return 'jazz';
    if (
      has(g, 'orchestr', 'classical', 'ballet', 'musical', 'theat', 'play', 'dance', 'string', 'opera', 'recital', 'burlesque', 'storytelling', 'talk', 'podcast', 'variety', 'game show') ||
      has(t, 'symphony', 'davies', 'opera', 'theat', 'curran', 'orpheum', 'herbst', 'nutcracker', 'ballet', 'chorus', 'choir', 'orchestra', 'philharmon', 'cello', 'violin', 'piano', 'recital', 'musical', 'christmas carol', 'podcast', 'reading')
    )
      return 'theater';
    if (
      has(g, 'house', 'techno', 'edm', 'disco', 'dub', 'electro', 'bass', 'dance', 'club', 'hiphop', 'hip hop', 'reggaeton', 'drum', 'trance') ||
      has(t, '\\bdj', 'dna lounge', '1015 folsom', 'audio', 'public works', 'endup', 'monarch', 'halcyon', 'temple', 'great northern', 'midway', 'f8', 'phonobar', 'madarae', 'rave', 'b2b', 'all night', 'extended set')
    )
      return 'dj';
    // Most live shows have no genre, so the title, place and description decide before the live band default:
    // comedy (SF Sketchfest shows, stand-up, improv, sketch), then a show with a live band, then club nights,
    // then stage shows (theatre companies, plays, drag, cabaret, burlesque, magic, poetry, lion dancing).
    const d = (r.description || '').toLowerCase();
    if (has(g, 'stand up', 'standup') || has(t, 'sketchfest', 'standup', 'sketch', 'the mab\\b') || has(d, 'sketchfest', 'comed', 'stand-up', 'standup', 'improv comedy', 'sketch comedy', 'sketch show'))
      return 'comedy';
    if (has(d, 'live band')) return 'gig';
    if (has(d, 'is a club party', 'with djs', 'djs play\\b', 'two djs', '\\d+ djs', 'b2b', 'bass.music', '\\bidm\\b')) return 'dj';
    if (
      has(g, 'drag', 'cabaret', 'magic', 'revue', 'stunt', 'poetry', 'circus') ||
      has(t, 'neo-futurist', 'z space', 'steindler', 'the marsh', 'oasis', 'playhouse', '\\bstage\\b', 'cabaret', 'burlesque', 'drag\\b', 'circus', 'clown') ||
      has(d, 'theatre company', 'theater company', 'short plays', 'new play', 'one-act', '\\bthe play\\b', 'cabaret', 'burlesque', '\\bdrag\\b', 'magician', 'magic show', 'impossible magic', 'circus', 'clown', 'performance art', 'spoken word', 'poetry', 'lion danc', 'solo show', 'one-man', 'one-woman', 'one-person', 'dance show', 'dance performance', 'a cappella', '\\bpoet\\b', '\\bopera\\b')
    )
      return 'theater';
    return 'gig';
  }
  if (k === 'Social and games') {
    if (has(t, 'roller', 'skate', '8 wheels')) return 'skating';
    if (has(t, 'karaoke', 'open mic')) return 'comedy';
    if (has(t, 'bowl')) return 'bowling';
    if (has(t, 'trivia', 'board game', 'chess', 'game night', 'games', 'd&d', 'dungeons', 'bingo', 'puzzle', 'mahjong', 'quiz', 'arcade', 'pinball', 'scrabble', 'go club')) return 'games';
    if (has(t, '\\bdj', 'dance', 'party', 'disco', 'club', 'nye', 'new year', 'salsa', 'latin', 'hip hop', 'house', 'techno', 'rave', 'swing', 'bachata', 'soundtrack', 'kilowatt', 'valencia room', 'audio', 'power exchange', 'after', 'reggaeton', 'sessions', 'vinyl')) return 'dj';
    return 'cellar';
  }
  if (k === 'Arts and culture') {
    if (has(t, 'tour', 'walk')) return 'tour';
    if (has(t, 'museum', 'gallery', 'exhibit', 'art opening', 'opening reception', '\\bart\\b', 'mural', 'biennial', 'installation')) return 'gallery';
    if (has(t, 'festival', 'parade', 'fair', 'market', 'celebration', 'lunar', 'new year')) return 'fair';
    if (has(t, 'glass', 'workshop', 'class', 'craft', 'print', 'make', 'paint', 'draw')) return 'workshop';
    return 'talk';
  }
  if (k === 'Learning and making') {
    if (has(t, 'talk', 'lecture', 'meetup', 'language', 'writing', 'book', 'author', 'reading', 'esl', 'english', 'sign language', 'conversation', 'tech', 'ai\\b', 'history', 'genealog', 'citizenship', 'tax', 'career', 'resume', 'computer', 'internet', 'research', 'club', 'discussion', 'story')) return 'talk';
    return 'workshop';
  }
  if (k === 'Exercise and sport') {
    if (has(t, 'roller', 'skate')) return 'skating';
    if (has(t, 'run\\b', 'runs\\b', 'running', 'run club', 'track', 'marathon', '5k', '10k', 'fun run', 'jog')) return 'run';
    if (has(t, 'yoga', 'pilates', 'salsa', 'samba', 'bachata', 'pop jam', 'stretch', 'tai chi', 'qigong', 'barre', 'dance', 'fitness', 'senior', 'zumba', 'fit\\b', 'bootcamp', 'fitness court', 'workout')) return 'yoga';
    if (has(t, 'climb', 'boulder')) return 'climbing';
    return 'sports';
  }
  if (k === 'Food and drink') {
    if (has(t, 'whisk', 'wine', 'cocktail', 'gin\\b', 'beer', 'sake', 'tasting', 'mixology', 'spirits', 'bar crawl', 'brew', 'distill', 'pub')) return 'cellar';
    if (has(t, 'market', 'pop-up', 'pop-ups', 'bazaar', 'night market')) return 'fair';
    return 'food';
  }
  if (k === 'Wellbeing') {
    if (has(t, 'banya', 'bathhouse', 'spa\\b', 'sauna', 'soak')) return 'bathhouse';
    return 'yoga';
  }
  if (k === 'Outdoors') {
    if (has(t, 'hike', 'trail', 'beach', 'coast', 'ocean', 'lands end', 'headlands', 'bridge')) return 'coast';
    if (has(t, 'garden', 'plant', 'park', 'tree', 'forest', 'bird', 'nature', 'presidio', 'campfire', 'redwood')) return 'redwoods';
    return 'tour';
  }
  if (k === 'Volunteering') return 'volunteer';
  return '??';
}

// The scene key from the rules alone, or the fallback when the rules give no scene.
export function ruleScene(r) {
  const key = eventScene(r);
  return SCENE_KEYS.includes(key) ? key : FALLBACK_SCENE;
}
