// The page Browser Rendering draws as a collected card. It has the layout of the cards the Mac draws
// (worker/scripts/cards/render.mjs layoutCard and cardElement): the picture with the label, the age limit and the photo
// credit, then the title, one line, and where, when, cost and time two to a row, each left out when it is ''. Change
// a size, colour or icon in both files. The photo and the two font weights are inline, so the browser fetches nothing.
export const SIZE = 1080;
export const TOP = 470;
export const LABEL = "whim · today's pick";

const escapeHtml = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

const KITE = '<svg class="kite" viewBox="0 0 32 32"><rect width="32" height="32" rx="7" fill="#2A8CFF"/><path d="M15 23Q11.8 25 13.6 27.3Q14.8 28.9 12 29.6" fill="none" stroke="#fff" stroke-width="1.5" stroke-linecap="round"/><path d="M17 4.5 8.5 12l8 .8z" fill="#FF6B5E"/><path d="M17 4.5 24.5 13l-8-.2z" fill="#FFD23F"/><path d="M24.5 13 15 23l1.5-10.2z" fill="#FF8AD4"/><path d="M8.5 12 15 23l1.5-10.2z" fill="#fff"/></svg>';
const FIELDS = [
  ['place', 'WHERE', '<path d="M12 1.5a7.5 7.5 0 0 0-7.5 7.5c0 5.6 7.5 13.5 7.5 13.5s7.5-7.9 7.5-13.5A7.5 7.5 0 0 0 12 1.5z" fill="#FF6B5E"/><circle cx="12" cy="9" r="2.8" fill="#fff"/>'],
  ['when', 'WHEN', '<circle cx="12" cy="12" r="10.5" fill="#2A8CFF"/><path d="M12 6.2V12l4 2.6" fill="none" stroke="#fff" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/>'],
  ['cost', 'COST', '<rect x="1.5" y="5" width="21" height="14" rx="3" fill="#3BB273"/><circle cx="12" cy="12" r="3.6" fill="#fff"/><circle cx="5.5" cy="12" r="1.3" fill="#fff"/><circle cx="18.5" cy="12" r="1.3" fill="#fff"/>'],
  ['time', 'TIME', '<rect x="9.5" y="0.8" width="5" height="3" rx="1" fill="#F59E2E"/><circle cx="12" cy="13.5" r="9.5" fill="#FFB347"/><path d="M12 8.5v5l3 2" fill="none" stroke="#fff" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/>'],
];

// Fits the words in the page, as layoutCard and fonts.mjs do: the title at the largest size from 92 to 64 that takes two
// lines and leaves room for the rest, the line in two lines, and the four facts at one size from 44 to 36. A text
// too long is cut at a word with three full stops. window.fitted resolves when the page may be drawn. The words are read
// from the page and written back as text. It is a string, because a bundler may rewrite the source of a function.
const FIT = String.raw`
window.fitted = Promise.all([document.fonts.load('500 44px R'), document.fonts.load('800 44px R')]).then(() => {
  const pen = document.createElement('canvas').getContext('2d');
  const fits = (text, weight, size, width) => {
    pen.font = weight + ' ' + size + 'px R, sans-serif';
    return pen.measureText(text).width <= width * 0.97;
  };
  const cut = (text, ok) => {
    if (ok(text)) return text;
    const tidy = (s) => s.replace(/[\s,;:–—\-·(/.]+$/u, '');
    const words = text.split(' ');
    for (let n = words.length - 1; n >= 1; n--) {
      const whole = words.slice(0, n).join(' ');
      if (/[.!?]$/.test(whole) && ok(whole)) return whole;
      if (tidy(whole) && ok(tidy(whole) + '...')) return tidy(whole) + '...';
    }
    const chars = [...text];
    for (let n = chars.length - 1; n >= 1; n--) {
      const head = tidy(chars.slice(0, n).join(''));
      if (head && ok(head + '...')) return head + '...';
    }
    return '...';
  };
  // Two lines at most: { lines, whole }.
  const wrap = (text, weight, size) => {
    const ok = (s) => fits(s, weight, size, 960);
    if (ok(text)) return { lines: [text], whole: true };
    const words = text.split(' ');
    let n = Math.max(1, words.length - 1);
    while (n > 1 && !ok(words.slice(0, n).join(' '))) n--;
    let first = words.slice(0, n).join(' ');
    let rest = words.slice(n).join(' ');
    if (!ok(first)) {
      const chars = [...first];
      let k = chars.length - 1;
      while (k > 1 && !ok(chars.slice(0, k).join(''))) k--;
      rest = (chars.slice(k).join('') + ' ' + rest).trim();
      first = chars.slice(0, k).join('');
    }
    return { lines: [first, cut(rest, ok)], whole: ok(rest) };
  };
  const words = (el) => el.textContent.replace(/\s+/g, ' ').trim();
  const put = (el, lines) => el.replaceChildren(...lines.map((text) => {
    const row = document.createElement('div');
    row.textContent = text;
    return row;
  }));
  const line = document.querySelector('.line');
  if (line) put(line, wrap(words(line), 500, 46).lines);
  const values = [...document.querySelectorAll('.value')];
  let size = 44;
  while (size > 36 && !values.every((v) => fits(words(v), 500, size, 460))) size -= 2;
  for (const v of values) {
    v.style.fontSize = size + 'px';
    v.textContent = cut(words(v), (s) => fits(s, 500, size, 460));
  }
  const title = document.querySelector('h1');
  const text = words(title);
  const room = 1080 - 470 - 44 - 36 - ['.line', '.facts'].reduce((sum, name) => {
    const el = document.querySelector(name);
    return sum + (el ? el.offsetHeight + parseFloat(getComputedStyle(el).marginTop) : 0);
  }, 0);
  const high = (s, lines) => lines * Math.round(s * 1.05) <= room;
  let best = 92;
  while (best >= 64) {
    const w = wrap(text, 800, best);
    if (w.whole && high(best, w.lines.length)) break;
    best -= 2;
  }
  if (best < 64) for (best = 64; best > 40 && !high(best, 2);) best -= 2;
  title.style.fontSize = best + 'px';
  title.style.lineHeight = Math.round(best * 1.05) + 'px';
  put(title, wrap(text, 800, best).lines);
  // The lines are cut to fit, so nothing has to hide what is below a line, such as the tail of a y.
  for (const el of [title, line]) if (el) el.style.overflow = 'visible';
});`;

// facts: { title, line, place, when, cost, time, age }, each a text, '' or missing when unknown. photo: { type, base64,
// credit }. fonts: { w500, w800 } as base64.
export function cardHtml(facts, photo, fonts) {
  const shown = FIELDS.filter(([key]) => String(facts[key] ?? '').trim() !== '');
  const cells = shown.map(([key, label, icon]) => `<div class="cell"><div class="label"><svg viewBox="0 0 24 24">${icon}</svg>${label}</div><div class="value">${escapeHtml(facts[key])}</div></div>`).join('');
  return `<!doctype html><html><head><meta charset="utf-8"><style>
@font-face{font-family:R;font-weight:500;src:url(data:font/woff2;base64,${fonts.w500}) format('woff2')}
@font-face{font-family:R;font-weight:800;src:url(data:font/woff2;base64,${fonts.w800}) format('woff2')}
*{margin:0;box-sizing:border-box}
body{width:${SIZE}px;height:${SIZE}px;font-family:R,sans-serif;font-weight:500;color:#16304d;background:#fff;overflow:hidden}
.top{position:relative;height:${TOP}px;background:#3b6e8f url(data:${photo.type};base64,${photo.base64}) center 22%/cover no-repeat}
.top:after{content:'';position:absolute;inset:0;background:linear-gradient(180deg,rgba(0,0,0,.28),rgba(0,0,0,0) 45%)}
.pill,.age{position:absolute;z-index:1;top:48px;height:82px;display:flex;align-items:center;background:#fff;font-weight:800;font-size:42px;line-height:1;border-radius:99px;white-space:nowrap}
.pill{left:48px;color:#1479e6;padding:0 34px 0 14px}
.age{right:48px;padding:0 28px}
.kite{width:58px;height:58px;margin-right:16px}
.credit{position:absolute;z-index:1;right:16px;bottom:10px;max-width:${SIZE - 32}px;padding:2px 4px;font-size:20px;color:#fff;opacity:.85;text-shadow:0 1px 3px rgba(0,0,0,.6);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.body{padding:44px 60px 0}
h1{font-weight:800;font-size:64px;line-height:67px;max-height:194px;overflow:hidden}
.line{margin-top:14px;font-size:46px;line-height:60px;color:#4a6178;max-height:120px;overflow:hidden}
h1 div,.line div{white-space:nowrap}
.facts{margin-top:38px;display:grid;grid-template-columns:460px 460px;gap:26px 40px}
.label{display:flex;align-items:center;height:38px;margin-bottom:4px;font-weight:800;font-size:32px;letter-spacing:1.92px;color:#4a6178}
.label svg{width:36px;height:36px;margin-right:12px}
.value{height:53px;line-height:53px;font-size:44px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
</style></head><body><div class="top"><div class="pill">${KITE}${escapeHtml(LABEL)}</div>${facts.age ? `<div class="age">${escapeHtml(facts.age)}</div>` : ''}${photo.credit ? `<div class="credit">${escapeHtml(photo.credit)}</div>` : ''}</div>
<div class="body"><h1>${escapeHtml(facts.title)}</h1>${facts.line ? `<div class="line">${escapeHtml(facts.line)}</div>` : ''}
${cells ? `<div class="facts">${cells}</div>` : ''}</div><script>${FIT}</script></body></html>`;
}
