// The Whim look for every HTML page on whim.finlaycrasnier.com: sky-to-sea background,
// a white card, the kite mark and the lowercase "whim" wordmark. Also the icon and font
// files those pages load. Everything is served from this host: no page makes a request
// to any other site.
//
// Colours come from the Whim island page. Text colours are checked for WCAG AA on the
// surface they sit on: body text and links on white, the wordmark (large text) on white.
// No text sits directly on the sky gradient, because its light middle fails contrast.

import {
  ICON_SVG,
  ICON_64_PNG_BASE64,
  ICON_180_PNG_BASE64,
  FONT_500_PATH,
  FONT_500_WOFF2_BASE64,
  FONT_800_PATH,
  FONT_800_WOFF2_BASE64,
} from './assets.js';

export const WHIM_ORIGIN = 'https://whim.finlaycrasnier.com';
export const MCP_RESOURCE_URL = `${WHIM_ORIGIN}/mcp`;
export const ISLANDS_URL = 'https://finlaycrasnier.com/whim';
export const THEME_COLOR = '#2a8cff';
export { FONT_500_PATH, FONT_800_PATH };

// The CSP for brand pages. Fonts and icons come from this host only; styles are inline.
export const BRAND_CSP =
  "default-src 'none'; img-src 'self'; font-src 'self'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'";

const FONT_CACHE = 'public, max-age=31536000, immutable'; // the path changes when the file does
const ICON_CACHE = 'public, max-age=86400';
// An SVG opened on its own is a document. This keeps it inert.
const SVG_CSP = "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'";

const bytes = (b64) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));

// Static files for this host: path -> { type, body, cache, csp? }. Bodies decode once.
let assetTable;
export function brandAsset(pathname) {
  if (!assetTable) {
    const svg = { type: 'image/svg+xml', body: ICON_SVG, cache: ICON_CACHE, csp: SVG_CSP };
    const png64 = { type: 'image/png', body: bytes(ICON_64_PNG_BASE64), cache: ICON_CACHE };
    assetTable = new Map([
      ['/favicon.ico', png64],
      ['/favicon.svg', svg],
      ['/icon.svg', svg],
      ['/apple-touch-icon.png', { type: 'image/png', body: bytes(ICON_180_PNG_BASE64), cache: ICON_CACHE }],
      [FONT_500_PATH, { type: 'font/woff2', body: bytes(FONT_500_WOFF2_BASE64), cache: FONT_CACHE }],
      [FONT_800_PATH, { type: 'font/woff2', body: bytes(FONT_800_WOFF2_BASE64), cache: FONT_CACHE }],
    ]);
  }
  return assetTable.get(pathname) ?? null;
}

// The kite mark, inline so it needs no request. The kite bobs gently unless the visitor
// asks for reduced motion.
export const KITE_SVG = `<svg class="kite-mark" viewBox="0 0 32 32" aria-hidden="true" focusable="false"><rect width="32" height="32" rx="7" fill="#2A8CFF"/><g class="kite"><path d="M15 23Q11.8 25 13.6 27.3Q14.8 28.9 12 29.6" fill="none" stroke="#fff" stroke-width="1.5" stroke-linecap="round"/><path d="M17 4.5 8.5 12l8 .8z" fill="#FF6B5E"/><path d="M17 4.5 24.5 13l-8-.2z" fill="#FFD23F"/><path d="M24.5 13 15 23l1.5-10.2z" fill="#FF8AD4"/><path d="M8.5 12 15 23l1.5-10.2z" fill="#fff"/></g></svg>`;

const STYLE = `
@font-face { font-family: "M PLUS Rounded 1c"; font-style: normal; font-weight: 500; font-display: swap; src: url(${FONT_500_PATH}) format("woff2"); }
@font-face { font-family: "M PLUS Rounded 1c"; font-style: normal; font-weight: 800; font-display: swap; src: url(${FONT_800_PATH}) format("woff2"); }
:root { color-scheme: light; --ink: #16304d; --muted: #4a6178; --link: #0f6ad1; --link-hover: #0a4f9e; --brand: #1479e6;
  --coral: #ff6b5e; --sun: #ffd23f; --pink: #ff8ad4; --mist: #9fdcff; --tint: #eef6ff; --rule: #d6e6f7; --focus: #0b2f5c; }
*, *::before, *::after { box-sizing: border-box; }
html { background: #16a8e8; -webkit-text-size-adjust: 100%; text-size-adjust: 100%; }
body { margin: 0; min-height: 100vh; min-height: 100dvh; display: flex; flex-direction: column; align-items: center;
  padding: max(20px, env(safe-area-inset-top)) 16px max(24px, env(safe-area-inset-bottom));
  font: 500 17px/1.6 "M PLUS Rounded 1c", ui-rounded, system-ui, -apple-system, "Segoe UI", sans-serif; color: var(--ink); background: transparent; }
body::before { content: ""; position: fixed; inset: 0; z-index: -1;
  background: radial-gradient(60px 22px at 18% 14%, rgba(255,255,255,.55), transparent 70%),
    radial-gradient(90px 26px at 80% 24%, rgba(255,255,255,.45), transparent 70%),
    linear-gradient(#2a8cff, #9fdcff 38%, #2fc4e0 40%, #16a8e8); }
.top { width: 100%; max-width: 36rem; display: flex; justify-content: center; margin: 4px 0 18px; }
.brand { display: inline-flex; align-items: center; gap: 10px; padding: 7px 20px 7px 7px; border-radius: 999px; background: #fff;
  color: var(--brand); text-decoration: none; font-weight: 800; font-size: 26px; line-height: 1; letter-spacing: .01em;
  box-shadow: 0 6px 20px rgba(0, 80, 160, .2); }
.brand span { padding-bottom: 3px; }
.kite-mark { width: 40px; height: 40px; flex: none; border-radius: 10px; display: block; }
.kite { transform-box: fill-box; transform-origin: 50% 35%; animation: bob 4.5s ease-in-out infinite; }
@keyframes bob { 0%, 100% { transform: translateY(0) rotate(-4deg); } 50% { transform: translateY(-1.2px) rotate(4deg); } }
@media (prefers-reduced-motion: reduce) { .kite { animation: none; } }
.hero .top { margin: 12px 0 22px; }
.hero .brand { font-size: 36px; gap: 12px; padding: 9px 26px 9px 9px; }
.hero .kite-mark { width: 58px; height: 58px; border-radius: 14px; }
.card { width: 100%; max-width: 36rem; background: #fff; border-radius: 28px; padding: 34px 34px 30px; overflow-wrap: anywhere;
  box-shadow: 0 24px 60px -16px rgba(0, 55, 120, .38), 0 2px 6px rgba(0, 55, 120, .08); }
.card > :last-child { margin-bottom: 0; }
h1 { font-weight: 800; font-size: clamp(1.625rem, 1.25rem + 1.6vw, 2.125rem); line-height: 1.22; margin: 0 0 .55em; text-wrap: balance; }
h2 { font-weight: 800; font-size: 1.25rem; line-height: 1.3; margin: 1.9em 0 .6em; }
p, ul, ol { margin: 0 0 1em; }
ul { padding-left: 1.25em; }
li { margin: 0 0 .4em; }
strong { font-weight: 800; }
a { color: var(--link); text-decoration-thickness: .08em; text-underline-offset: .18em; }
a:hover { color: var(--link-hover); }
:focus-visible { outline: 3px solid var(--focus); outline-offset: 3px; border-radius: 8px; }
.lead { font-size: 1.125rem; color: var(--muted); }
.meta { font-size: .9375rem; color: var(--muted); }
.steps { list-style: none; padding: 0; margin: 0 0 1.4em; counter-reset: step; }
.steps > li { counter-increment: step; position: relative; padding-left: 50px; margin: 0 0 18px; min-height: 34px; }
.steps > li::before { content: counter(step); position: absolute; left: 0; top: -2px; width: 34px; height: 34px; border-radius: 50%;
  display: grid; place-items: center; font-weight: 800; font-size: 16px; line-height: 1; color: #142a44; background: var(--coral); }
.steps > li:nth-child(2)::before { background: var(--sun); }
.steps > li:nth-child(3)::before { background: var(--pink); }
.steps > li:nth-child(4)::before { background: var(--mist); }
.say { display: block; margin: 10px 0 0; padding: 14px 16px; background: var(--tint); border-radius: 20px 20px 20px 6px;
  -webkit-user-select: all; user-select: all; }
.url { display: inline-block; margin-top: 8px; padding: 6px 13px; border-radius: 999px; background: #fff; border: 1px solid var(--rule);
  color: #0b3d7a; font: 500 .875rem/1.45 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; overflow-wrap: anywhere; }
.done { display: flex; align-items: center; gap: 10px; margin: 0; padding: 14px 16px; border-radius: 18px; background: #fff7d6; font-weight: 800; }
.done::before { content: ""; flex: none; width: 10px; height: 10px; border-radius: 50%; background: var(--coral); box-shadow: 16px 0 0 var(--sun), 32px 0 0 var(--pink); margin-right: 32px; }
.note { font-size: .9375rem; color: var(--muted); background: var(--tint); border-radius: 16px; padding: 12px 16px; }
.warn { font-size: .9375rem; color: #6b3500; background: #fff3e2; border: 1px solid #ffd6a3; border-radius: 16px; padding: 12px 16px; }
.actions { display: flex; gap: 12px; margin: 26px 0 0; }
.btn { flex: 1 1 0; min-height: 52px; padding: 0 22px; border-radius: 999px; border: 2px solid var(--link); cursor: pointer;
  font-family: inherit; font-weight: 800; font-size: 1.0625rem; line-height: 1; }
.btn-primary { background: var(--link); color: #fff; box-shadow: 0 8px 18px -6px rgba(15, 106, 209, .55); }
.btn-primary:hover { background: var(--link-hover); border-color: var(--link-hover); }
.btn-secondary { background: #fff; color: var(--link); }
.btn-secondary:hover { background: var(--tint); }
.foot { width: 100%; max-width: 36rem; margin-top: auto; padding-top: 22px; }
.foot ul { list-style: none; margin: 0; padding: 0; display: flex; flex-wrap: wrap; justify-content: center; gap: 10px; }
.foot li { margin: 0; }
.foot a { display: inline-block; padding: 8px 16px; border-radius: 999px; background: rgba(255, 255, 255, .94); color: var(--link);
  font-size: .9375rem; font-weight: 800; text-decoration: none; box-shadow: 0 4px 14px rgba(0, 80, 160, .16); }
.foot a:hover { background: #fff; color: var(--link-hover); }
@media (max-width: 420px) {
  body { padding-left: 12px; padding-right: 12px; font-size: 16px; }
  .card { padding: 26px 20px 22px; border-radius: 24px; }
  .hero .brand { font-size: 30px; }
  .hero .kite-mark { width: 48px; height: 48px; border-radius: 12px; }
  .btn { padding: 0 16px; }
  .steps .say { margin-left: -50px; padding: 12px 14px; }
  .url { padding: 6px 11px; }
}
`;

// A full HTML page in the Whim shell. `title` is escaped here. `body` is trusted HTML:
// callers escape every value that did not come from this codebase. `hero` makes the
// header larger (home page).
export function brandPage({ title, body, hero = false, escapeHtml }) {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="robots" content="noindex, nofollow">
<meta name="theme-color" content="${THEME_COLOR}">
<title>${escapeHtml(title)}</title>
<link rel="icon" href="/favicon.ico" sizes="64x64" type="image/png">
<link rel="icon" href="/favicon.svg" type="image/svg+xml">
<link rel="apple-touch-icon" href="/apple-touch-icon.png">
<link rel="preload" href="${FONT_500_PATH}" as="font" type="font/woff2" crossorigin>
<link rel="preload" href="${FONT_800_PATH}" as="font" type="font/woff2" crossorigin>
<style>${STYLE}</style>
</head>
<body${hero ? ' class="hero"' : ''}>
<header class="top"><a class="brand" href="/" aria-label="whim home">${KITE_SVG}<span>whim</span></a></header>
<main class="card">
${body}
</main>
<footer class="foot">
<nav aria-label="More from Whim"><ul>
<li><a href="/privacy">Privacy</a></li>
<li><a href="/terms">Terms</a></li>
<li><a href="${ISLANDS_URL}">Visit the islands</a></li>
</ul></nav>
</footer>
</body>
</html>
`;
}
