// The card font, M PLUS Rounded 1c (SIL Open Font License 1.1), weights 500 and 800, from the
// @fontsource/m-plus-rounded-1c dev dependency. Fontsource splits the font into subsets by Unicode range
// (latin, latin-ext, the Japanese chunks [0] to [119] and others). The renderer loads latin and latin-ext for every
// card and adds a subset only when the card's text needs it.
//
// Satori draws the text. This module measures it first with opentype.js, from the same files, so the renderer can
// choose a size and break lines itself: Satori then draws exactly the lines given, one per element.
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

const require = createRequire(import.meta.url);
const opentype = require('opentype.js');

export const FAMILY = 'M PLUS Rounded 1c';
const PACKAGE_DIR = dirname(require.resolve('@fontsource/m-plus-rounded-1c/package.json'));
const FILES_DIR = join(PACKAGE_DIR, 'files');
const ALWAYS = ['latin', 'latin-ext'];

// Each range is [first code point, last code point, subset name], latin first so it wins where ranges overlap.
const RANGES = (() => {
  const map = JSON.parse(readFileSync(join(PACKAGE_DIR, 'unicode.json'), 'utf8'));
  const names = Object.keys(map).sort((a, b) => rank(a) - rank(b));
  const out = [];
  for (const name of names) {
    for (const part of map[name].split(',')) {
      const m = /^U\+([0-9a-f]+)(?:-([0-9a-f]+))?$/i.exec(part.trim());
      if (!m) continue;
      out.push([parseInt(m[1], 16), parseInt(m[2] ?? m[1], 16), name.replace(/^\[(\d+)\]$/, '$1')]);
    }
  }
  return out;
})();

function rank(name) {
  const at = ALWAYS.indexOf(name);
  return at >= 0 ? at : 2;
}

// The subset that covers a code point, or null when no subset does.
export function subsetOf(codePoint) {
  for (const [lo, hi, name] of RANGES) if (codePoint >= lo && codePoint <= hi) return name;
  return null;
}

const fileData = new Map();
function fontFile(subset, weight) {
  const key = `${subset}-${weight}`;
  if (!fileData.has(key)) fileData.set(key, readFileSync(join(FILES_DIR, `m-plus-rounded-1c-${subset}-${weight}-normal.woff`)));
  return fileData.get(key);
}

const parsed = new Map();
function parsedFont(subset, weight) {
  const key = `${subset}-${weight}`;
  if (!parsed.has(key)) {
    const b = fontFile(subset, weight);
    parsed.set(key, opentype.parse(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength)));
  }
  return parsed.get(key);
}

// The Satori font list for a set of texts: latin and latin-ext, plus any subset the texts need, in weights 500
// and 800.
export function satoriFonts(texts) {
  const subsets = new Set(ALWAYS);
  for (const text of texts) for (const ch of text) {
    const s = subsetOf(ch.codePointAt(0));
    if (s) subsets.add(s);
  }
  const out = [];
  for (const subset of subsets) for (const weight of [500, 800]) out.push({ name: FAMILY, data: fontFile(subset, weight), weight, style: 'normal' });
  return out;
}

// Emoji, variation selectors, joiners and control characters never reach the card: the font has no emoji, and the
// card's icons are drawn. A character no subset covers is dropped too, so the card never shows an empty box.
const PICTOGRAPHIC = /[\p{Extended_Pictographic}\u{1F1E6}-\u{1F1FF}\u{FE00}-\u{FE0F}\u{200D}\u{20E3}\u{E0020}-\u{E007F}]/gu;
export function cleanText(value) {
  if (typeof value !== 'string') return '';
  const text = value.normalize('NFC').replace(PICTOGRAPHIC, '').replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ');
  let out = '';
  for (const ch of text) if (/\s/.test(ch) || subsetOf(ch.codePointAt(0)) !== null) out += ch;
  return out.replace(/\s+/g, ' ').trim();
}

// The width of a text in pixels at a size and weight. Each run of characters from one subset is measured with that
// subset's font, with kerning.
export function measure(text, weight, size) {
  let width = 0;
  let run = '';
  let runSubset = null;
  const flush = () => {
    if (run) width += parsedFont(runSubset, weight).getAdvanceWidth(run, size, { kerning: true });
    run = '';
  };
  for (const ch of text) {
    const s = subsetOf(ch.codePointAt(0)) ?? 'latin';
    if (s !== runSubset) {
      flush();
      runSubset = s;
    }
    run += ch;
  }
  flush();
  return width;
}

// Satori's line layout can differ from this measure by a pixel or two, so every fit keeps this much spare room.
const SAFETY = 0.97;

// A CJK character can end a line by itself, so a run of them breaks between any two characters.
const BREAK_ANYWHERE = /[⺀-鿿가-힯豈-﫿＀-￯]/u;

function tokens(text) {
  const out = [];
  for (const word of text.split(' ')) {
    if (!BREAK_ANYWHERE.test(word)) {
      out.push(word);
      continue;
    }
    let part = '';
    for (const ch of word) {
      if (BREAK_ANYWHERE.test(ch)) {
        if (part) out.push(part);
        out.push({ glue: ch });
        part = '';
      } else part += ch;
    }
    if (part) out.push(part);
  }
  return out;
}

// Three full stops: the font's own ellipsis sits at mid height, in the Japanese style.
const ELLIPSIS = '...';
const TRAILING = /[\s,;:–—\-·(/.]+$/u;

// The longest start of text that fits width with an ellipsis after it, cut at a word where it can be.
function cutToFit(text, fits) {
  if (fits(text)) return text;
  const words = text.split(' ');
  for (let n = words.length - 1; n >= 1; n--) {
    const whole = words.slice(0, n).join(' ');
    // A cut right after a full stop, question mark or exclamation mark needs no ellipsis.
    if (/[.!?]$/.test(whole) && fits(whole)) return whole;
    const head = whole.replace(TRAILING, '');
    if (head && fits(head + ELLIPSIS)) return head + ELLIPSIS;
  }
  // One long word: cut it by characters.
  const chars = [...text];
  for (let n = chars.length - 1; n >= 1; n--) {
    const head = chars.slice(0, n).join('').replace(TRAILING, '');
    if (head && fits(head + ELLIPSIS)) return head + ELLIPSIS;
  }
  return ELLIPSIS;
}

// Breaks text into at most maxLines lines of at most width pixels. Returns { lines, cut }, where cut is true when
// the text did not fit and the last line ends with an ellipsis.
export function wrap(text, { weight, size, width, maxLines }) {
  const room = width * SAFETY;
  const fits = (line) => measure(line, weight, size) <= room;
  const lines = [];
  let line = '';
  const list = tokens(text);
  for (let i = 0; i < list.length; i++) {
    const t = list[i];
    const piece = typeof t === 'string' ? t : t.glue;
    const joined = line === '' ? piece : typeof t === 'string' && !/[⺀-鿿]$/u.test(line) ? `${line} ${piece}` : `${line}${piece}`;
    if (fits(joined)) {
      line = joined;
      continue;
    }
    if (line !== '') {
      lines.push(line);
      line = piece;
    } else {
      line = piece;
    }
    // A single word wider than the line: break it by characters.
    while (!fits(line)) {
      const chars = [...line];
      let n = chars.length - 1;
      while (n > 1 && !fits(chars.slice(0, n).join(''))) n--;
      lines.push(chars.slice(0, n).join(''));
      line = chars.slice(n).join('');
    }
    if (lines.length >= maxLines) break;
  }
  if (line !== '' && lines.length < maxLines) lines.push(line);
  const used = lines.join(' ').replace(/\s+/g, '');
  const whole = text.replace(/\s+/g, '');
  if (lines.length <= maxLines && used === whole) return { lines, cut: false };
  // Too long: keep maxLines - 1 lines, and cut the rest into the last one.
  const kept = lines.slice(0, maxLines - 1);
  const keptChars = kept.join('').replace(/\s+/g, '').length;
  let rest = '';
  let count = 0;
  for (const ch of text) {
    if (count >= keptChars) rest += ch;
    if (!/\s/.test(ch)) count++;
  }
  return { lines: [...kept, cutToFit(rest.trim(), fits)], cut: true };
}

// One line: the largest size from max down to min, in steps of 2, at which the text fits. Below min, the text is cut
// with an ellipsis at min. Returns { size, line, cut }.
export function fitLine(text, { weight, max, min, width }) {
  for (let size = max; size >= min; size -= 2) {
    if (measure(text, weight, size) <= width * SAFETY) return { size, line: text, cut: false };
  }
  return { size: min, line: cutToFit(text, (l) => measure(l, weight, min) <= width * SAFETY), cut: true };
}
