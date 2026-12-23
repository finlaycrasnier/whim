// A title as a card shows it. Listing sites carry titles in capitals, with a start time or a venue code typed in. No
// imports, so the collector Worker can use it too.

// Words that keep their capitals when a title in capitals is set in title case.
const KEEP = new Set(['DJ', 'DJS', 'MC', 'SF', 'LA', 'NYC', 'UK', 'USA', 'EU', 'LDN', 'NYE', 'NYD', 'VIP', 'BBC', 'TV', 'FM', 'EP', 'LP', 'AI', 'VR', 'BYOB', 'LGBT', 'LGBTQ', 'LGBTQIA', 'BIPOC', 'POC', 'QTPOC', 'RNB', 'UKG', 'DNB', 'EDM', 'FKA', 'HIIT', 'BJJ', 'MMA', 'NFL', 'NBA', 'WNBA', 'UFC', 'F1', 'DIY', 'OG', 'ABBA', 'AC', 'DC', 'II', 'III', 'IV', 'VI', 'VII', 'VIII', 'IX', 'XL', 'XXL', 'MLK', 'SOMA', 'MOMA', 'SFMOMA', 'ASMR', 'BBQ', 'GAA', 'RSC', 'NT']);
const SMALL = new Set(['a', 'an', 'and', 'as', 'at', 'by', 'for', 'from', 'in', 'of', 'on', 'or', 'the', 'to', 'vs', 'with', 'ft', 'x']);

// True for a title written in capitals: at least two words, and few lower case letters. One word in capitals is
// more likely an artist's own spelling (LILITH, NAZA).
export function inCapitals(title) {
  const upper = (title.match(/\p{Lu}/gu) ?? []).length;
  const lower = (title.match(/\p{Ll}/gu) ?? []).length;
  return upper >= 8 && lower <= upper * 0.25 && title.split(/\s+/).filter((w) => /\p{L}{2}/u.test(w)).length >= 2;
}

function titleCase(title) {
  let first = true;
  return title.replace(/[\p{L}\p{M}\d&'’]+/gu, (word, at) => {
    const starts = first || /(?:[:!?.–—|(]|\s-)\s*$/.test(title.slice(0, at));
    first = false;
    const own = /['’]S$/i.exec(word)?.[0] ?? '';
    if (own && KEEP.has(word.slice(0, -2).toUpperCase())) return word.slice(0, -2) + own.toLowerCase();
    if (KEEP.has(word.toUpperCase()) || /\d/.test(word) || /&/.test(word)) return /\d(?:ST|ND|RD|TH|AM|PM)$/.test(word) ? word.toLowerCase() : word;
    const low = word.toLowerCase();
    if (low === 'w' || (!starts && SMALL.has(low))) return low;
    return low.charAt(0).toUpperCase() + low.slice(1);
  });
}

// "FREE BASKETBALL SESSION :SATURDAY: INTERMEDIATE : 12.00-1.00pm @RMS" becomes
// "Free Basketball Session: Saturday: Intermediate". The card's own line shows the time.
export function tidyTitle(title) {
  const shouts = inCapitals(title);
  const plain = title
    .replace(/\s*[:,–—-]?\s*\(?\d{1,2}[.:]\d{2}\s*(?:[ap]\.?m\.?)?\s*(?:-|–|to)\s*\d{1,2}[.:]\d{2}\s*(?:[ap]\.?m\.?)?\)?/gi, ' ')
    .replace(/\s+@[A-Z]{2,6}\b\s*$/, '')
    .replace(/\s*[•·]\s*(?=,|$)/g, '')
    .replace(/\s+:(?=\p{L})/gu, ': ')
    .replace(/\s+([:,;!?)])/g, '$1')
    .replace(/(?<=\p{L}):(?=[\p{L}(])/gu, shouts ? ': ' : ':')
    .replace(/(?<=\p{L}{2})\(/gu, shouts ? ' (' : '(')
    .replace(/\s+/g, ' ')
    .replace(/[\s:,;–—-]+$/u, '')
    .trim();
  const kept = plain.length >= 4 ? plain : title;
  return inCapitals(kept) ? titleCase(kept) : kept;
}
