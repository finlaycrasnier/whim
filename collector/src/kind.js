// Kind and keep-or-skip by rule (collector plan, section 2). A rule decides when it can; when no rule applies, the
// model step asks a small model (model.js), with the typed list of things that are not Whim activities.
//
// The kind list is the record definition's (worker/migrations/0001_initial.sql), kept in one place.
export const KINDS = Object.freeze([
  'exercise_and_sport', 'outdoors', 'arts_and_culture', 'live_shows', 'food_and_drink',
  'social_and_games', 'learning_and_making', 'wellbeing', 'volunteering', 'film',
]);

// The kind in words, as the collected records and the card scenes name it.
export const KIND_WORDS = Object.freeze({
  exercise_and_sport: 'Exercise and sport', outdoors: 'Outdoors', arts_and_culture: 'Arts and culture', live_shows: 'Live shows',
  food_and_drink: 'Food and drink', social_and_games: 'Social and games', learning_and_making: 'Learning and making',
  wellbeing: 'Wellbeing', volunteering: 'Volunteering', film: 'Film',
});

// Things sources list that are not Whim activities (design, "Relevance runs once"). A match skips the record.
const SKIP_RULES = [
  [/\b(city council|board of supervisors|commission meeting|public hearing|town hall meeting|committee meeting|board meeting)\b/i, 'a government meeting'],
  [/\b(support group|recovery meeting|alcoholics anonymous|narcotics anonymous|al-anon|grief group|in recovery|12[- ]step|(?:[1-9]|1[0-2])(?:st|nd|rd|th)[- ]step)\b/i, 'a support group'],
  [/\b(mass|worship service|sunday service|shabbat service|bible study|prayer meeting|liturgy)\b/i, 'a religious service'],
  [/\b(conference|summit|expo|trade show|symposium|convention)\b/i, 'a conference'],
  [/\b(storytime|story time|toddler|baby ?time|preschool|kids only|for kids|children's|teen (club|program)|homework help)\b/i, 'a children-only programme'],
  [/\b(league (sign[- ]?up|registration)|season registration|tryouts?)\b/i, 'a season-long league sign-up'],
  [/\b(webinar|virtual event|online event|livestream only|zoom)\b/i, 'online'],
  [/\b(hiring event|career fair|job fair|recruiting|networking for (founders|investors)|pitch night|demo day|investor)\b/i, 'a business event'],
  [/\b(tax help|tax prep|citizenship class|esl class|computer class|benefits enrollment|notary)\b/i, 'a public service'],
];

// An age range with an age word next to it: "age 3-5", "ages 5-11", "aged 7 to 9", "7-9yrs", "13-16 year olds". A range
// with no age word is a time, a date or a distance. "5-10 years of jazz", "aged 12-16 months" and "malts aged 10-15
// years" are lengths of time: a range of months, weeks, days or hours is never an age, and "aged" right after a food or
// drink is how long it was kept.
const AGED_THINGS = String.raw`\b(?:whisk(?:e)?ys?|malts?|scotch|bourbon|rums?|brandy|cognac|ports?|wines?|cheeses?|beef|steaks?|hams?|barrel|cask|oak|beers?|tequilas?|añejos?|mezcal|gin|sake|sherry)\s+`;
const AGE_RANGES = [
  new RegExp(String.raw`(?<!${AGED_THINGS})\bage[sd]?:?\s*(\d{1,2})\s*(?:-|–|—|to)\s*(\d{1,2})(?!\d|[.:/]\d|\s*[ap]\.?m\b|\s*(?:months?|weeks?|days?|hours?)\b)`, 'gi'),
  /(?<![\d.:/])(\d{1,2})\s*(?:-|–|—|to)\s*(\d{1,2})\s*(?:y\/o|(?:yrs?|years?)[\s-]*olds?|yrs(?!\s+of\s+(?!age\b)))(?![a-z])/gi,
  new RegExp(String.raw`(?<![\d.:/])(?<!${AGED_THINGS}aged\s*)(\d{1,2})\s*(?:-|–|—|to)\s*(\d{1,2})\s*years(?!\s+of\s+(?!age\b))(?![a-z])`, 'gi'),
];

// True when a range's upper age is under 18. "12-4" is a time, so the lower number must be the smaller.
const forChildren = (words) => AGE_RANGES.some((re) =>
  [...words.matchAll(re)].some(([, from, to]) => Number(from) < Number(to) && Number(to) < 18));

// Words that settle a kind, tried in order on the source's category, then the title. First match wins.
const KIND_RULES = [
  ['film', /\b(film|movie|cinema|screening|documentary)\b/i],
  ['volunteering', /\b(volunteer|volunteering|cleanup|clean-up|stewards?|habitat restoration|tree planting)\b/i],
  ['exercise_and_sport', /\b(run club|5k|10k|half marathon|marathon|yoga|pilates|bootcamp|workout|climbing|bouldering|basketball game|baseball game|soccer|cycling|bike ride|pickleball|skate|skating|fitness)\b/i],
  ['wellbeing', /\b(meditation|sound bath|breathwork|mindfulness|zen|sauna|spa|qigong|tai chi|wellness)\b/i],
  ['food_and_drink', /\b(tasting|wine|beer|cocktail|brunch|dinner|supper club|food|cooking class|chocolate|coffee|tea ceremony|happy hour|pop-up kitchen|night market)\b/i],
  ['outdoors', /\b(hike|hiking|walking tour|walk|nature|garden|birding|bird walk|beach|park tour|tide ?pool|stargazing)\b/i],
  ['live_shows', /\b(concert|live music|gig|dj|club night|comedy|stand-up|standup|improv|theatre|theater|musical|opera|ballet|dance performance|drag|cabaret|burlesque|open mic|karaoke|symphony|orchestra|jazz|show)\b/i],
  ['learning_and_making', /\b(workshop|class|lecture|talk|course|lesson|craft|sewing|knitting|pottery|ceramics|writing|book club|author|reading)\b/i],
  ['arts_and_culture', /\b(exhibition|exhibit|gallery|museum|art opening|art show|tour|festival|parade|cultural)\b/i],
  ['social_and_games', /\b(trivia|bingo|board games?|game night|chess|mahjong|meetup|mixer|social|party|dance party|speed dating|singles)\b/i],
];

// The kind by rule: the source's own kind, else the first rule that matches the category, then the title. Returns a
// kind or null (no rule applies; the model decides).
export function kindByRule(record) {
  if (record.kind && KINDS.includes(record.kind)) return record.kind;
  for (const field of [record.category, record.title]) {
    if (!field) continue;
    for (const [kind, re] of KIND_RULES) if (re.test(field)) return kind;
  }
  return null;
}

// Who a library programme must be for, when its page says who it is for. The library lists teens and children apart.
const ADULT_AUDIENCE = /\b(?:adults?|seniors?|famil(?:y|ies)|everyone|all[\s-]ages)\b/i;

// The audience words of a library record, or null when its page gives none. A record staged before the audience was
// kept has it only in the sentence parse/sfpl.js ends its description with ("For: Teens.").
function audienceOf(record) {
  if (record.audience?.length) return record.audience;
  const m = record.source === 'sfpl' ? /\bFor: ([^.]+)\.$/.exec(record.description ?? '') : null;
  return m ? m[1].split(', ') : null;
}

// Keep or skip by rule. Returns { decision: 'skip', why } or { decision: 'keep' } or { decision: 'unsure' }.
export function keepOrSkip(record) {
  if (record.approval) return { decision: 'skip', why: 'the host approves each guest' };
  const words = `${record.title} | ${record.category ?? ''}`;
  for (const [re, why] of SKIP_RULES) if (re.test(words)) return { decision: 'skip', why };
  if (forChildren(words)) return { decision: 'skip', why: 'a children-only programme' };
  const audience = audienceOf(record);
  if (audience && !audience.some((a) => ADULT_AUDIENCE.test(a))) return { decision: 'skip', why: `a programme for ${audience.join(', ').toLowerCase()} only` };
  // A source with its own kind lists Whim activities only (club nights, gigs, films, games, tours).
  if (record.kind) return { decision: 'keep' };
  return kindByRule(record) ? { decision: 'keep' } : { decision: 'unsure' };
}
