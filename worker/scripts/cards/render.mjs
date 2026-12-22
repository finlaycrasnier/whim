// Draws one session card: a 1080 by 1080 JPEG in the layout of planning/design/card-template.html (the target is
// planning/design/example-card-sf24.jpg, which is not in the repo because its photo is a venue's). The picture
// fills the top 470 pixels, with the label top left and the photo credit bottom right. Title, one line, then
// where, when, cost and time sit on white below.
//
// Three steps, all local and free:
// 1. The picture (sharp, and resvg for a scene): a photo cropped to cover; a flyer, a portrait or a small image
//    shown whole on a blurred, darkened copy of itself; or the record's scene.
// 2. The text layer (Satori to SVG, resvg to pixels): everything but the picture, on a clear background. The lines
//    and sizes come from layoutCard, which measures the text first (fonts.mjs).
// 3. sharp lays the text layer over the picture on white and writes a JPEG of at most MAX_BYTES, lowering the
//    quality step by step when a busy photo needs it.
import { createRequire } from 'node:module';
import { FAMILY, fitLine, measure, satoriFonts, wrap } from './fonts.mjs';
import { SCENE } from './scenes.mjs';

const require = createRequire(import.meta.url);
const sharp = require('sharp');
const { Resvg } = require('@resvg/resvg-js');
const satori = (await import('satori')).default;

export const SIZE = 1080;
export const TOP = 470;
// A card file must stay under 150 KB (planning/card-photos-plan.md, "Risks"). The encoder aims below this.
export const MAX_BYTES = 140 * 1024;
const QUALITIES = [84, 78, 72, 66, 60, 54, 48, 42];
const WHOLE_MARGIN = 24;
// The strip at the bottom of the picture that the credit line takes.
const CREDIT_CLEAR = 44;

const INK = '#16304d';
const MUTED = '#4a6178';
const PAD_X = 60;
const PAD_TOP = 44;
const BOTTOM_MIN = 36;
const TEXT_W = SIZE - 2 * PAD_X;
const COL_GAP = 40;
const COL_W = (TEXT_W - COL_GAP) / 2;

const TITLE = { weight: 800, max: 92, min: 64, lineHeight: 1.05, maxLines: 2 };
const HOOK = { weight: 500, size: 46, lineHeight: 1.3, maxLines: 2, gap: 14 };
const FACTS = { gap: 38, rowGap: 26, labelSize: 32, labelLineHeight: 1.2, labelGap: 4, valueMax: 44, valueMin: 36, valueLineHeight: 1.2 };
const PILL = { left: 48, top: 48, size: 42, icon: 58, padLeft: 14, padRight: 34, padY: 12, gap: 16 };
export const LABEL = "whim · today's pick";

const svgUri = (svg) => `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`;
const KITE = svgUri(
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="7" fill="#2A8CFF"/><path d="M15 23Q11.8 25 13.6 27.3Q14.8 28.9 12 29.6" fill="none" stroke="#fff" stroke-width="1.5" stroke-linecap="round"/><path d="M17 4.5 8.5 12l8 .8z" fill="#FF6B5E"/><path d="M17 4.5 24.5 13l-8-.2z" fill="#FFD23F"/><path d="M24.5 13 15 23l1.5-10.2z" fill="#FF8AD4"/><path d="M8.5 12 15 23l1.5-10.2z" fill="#fff"/></svg>',
);
// The four field icons, drawn flat in the island palette (the template's emoji are not in the card font).
const ICONS = {
  where: svgUri('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path d="M12 1.5a7.5 7.5 0 0 0-7.5 7.5c0 5.6 7.5 13.5 7.5 13.5s7.5-7.9 7.5-13.5A7.5 7.5 0 0 0 12 1.5z" fill="#FF6B5E"/><circle cx="12" cy="9" r="2.8" fill="#fff"/></svg>'),
  when: svgUri('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><circle cx="12" cy="12" r="10.5" fill="#2A8CFF"/><path d="M12 6.2V12l4 2.6" fill="none" stroke="#fff" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg>'),
  cost: svgUri('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><rect x="1.5" y="5" width="21" height="14" rx="3" fill="#3BB273"/><circle cx="12" cy="12" r="3.6" fill="#fff"/><circle cx="5.5" cy="12" r="1.3" fill="#fff"/><circle cx="18.5" cy="12" r="1.3" fill="#fff"/></svg>'),
  time: svgUri('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><rect x="9.5" y="0.8" width="5" height="3" rx="1" fill="#F59E2E"/><circle cx="12" cy="13.5" r="9.5" fill="#FFB347"/><path d="M12 8.5v5l3 2" fill="none" stroke="#fff" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg>'),
};
const FIELD_LABELS = [
  ['where', 'WHERE'],
  ['when', 'WHEN'],
  ['cost', 'COST'],
  ['time', 'TIME'],
];

// ---- Layout ----

const lineBox = (size, lineHeight) => Math.round(size * lineHeight);

// Chooses the lines and sizes for a card's words, so everything fits the 610 pixels under the picture.
// The title takes the largest size from 92 down to 64 at which it fits in two lines at most, then cuts. The line
// takes two lines, then cuts. Each fact takes one line at 44 down to 36, then cuts. A fact the record does not
// know is '' and is left out, and the facts that remain fill the grid in order, two to a row.
// facts: { title, hook, where, when, cost, time }. Returns { title: { size, lines }, hook: [lines], fields, values },
// where fields lists the [key, label] pairs shown.
export function layoutCard(facts) {
  const hook = facts.hook ? wrap(facts.hook, { weight: HOOK.weight, size: HOOK.size, width: TEXT_W, maxLines: HOOK.maxLines }).lines : [];
  // The four facts share one size, the largest at which all fit (44 down to 36), so the grid reads evenly.
  // A whole place name reads better than a larger cut one. A fact too long at 36 is cut.
  const fields = FIELD_LABELS.filter(([key]) => typeof facts[key] === 'string' && facts[key].trim() !== '');
  const texts = Object.fromEntries(fields.map(([key]) => [key, facts[key]]));
  const shared = Math.min(FACTS.valueMax, ...fields.map(([key]) => fitLine(texts[key], { weight: 500, max: FACTS.valueMax, min: FACTS.valueMin, width: COL_W }).size));
  const values = {};
  for (const [key] of fields) {
    const fit = fitLine(texts[key], { weight: 500, max: shared, min: shared, width: COL_W });
    values[key] = { size: shared, line: fit.line };
  }
  const hookBlock = hook.length ? HOOK.gap + hook.length * lineBox(HOOK.size, HOOK.lineHeight) : 0;
  const cell = lineBox(FACTS.labelSize, FACTS.labelLineHeight) + FACTS.labelGap + lineBox(FACTS.valueMax, FACTS.valueLineHeight);
  const rows = Math.ceil(fields.length / 2);
  const factsBlock = rows ? FACTS.gap + rows * cell + (rows - 1) * FACTS.rowGap : 0;
  const budget = SIZE - TOP - PAD_TOP - BOTTOM_MIN - hookBlock - factsBlock;
  const fitsHeight = (size, lines) => lines * lineBox(size, TITLE.lineHeight) <= budget;
  let title = null;
  for (let size = TITLE.max; size >= TITLE.min; size -= 2) {
    const w = wrap(facts.title, { weight: TITLE.weight, size, width: TEXT_W, maxLines: TITLE.maxLines });
    if (!w.cut && fitsHeight(size, w.lines.length)) {
      title = { size, lines: w.lines };
      break;
    }
  }
  if (!title) {
    let size = TITLE.min;
    while (size > 40 && !fitsHeight(size, TITLE.maxLines)) size -= 2;
    title = { size, lines: wrap(facts.title, { weight: TITLE.weight, size, width: TEXT_W, maxLines: TITLE.maxLines }).lines };
  }
  return { title, hook, fields, values };
}

// The width of the label pill, so a picture shown whole can sit clear of it.
export function pillRight() {
  return PILL.left + PILL.padLeft + PILL.icon + PILL.gap + Math.ceil(measure(LABEL, 800, PILL.size)) + PILL.padRight;
}

// ---- The text layer (Satori) ----

const h = (type, style, children) => ({ type, props: { style, children } });
const img = (src, size, style = {}) => ({ type: 'img', props: { src, width: size, height: size, style } });
const line = (text, style) => h('div', { display: 'flex', whiteSpace: 'pre', ...style }, text);

// The label pill, top left: the kite and "whim · today's pick".
function pillElement() {
  return h(
    'div',
    {
      position: 'absolute',
      left: PILL.left,
      top: PILL.top,
      display: 'flex',
      alignItems: 'center',
      background: '#fff',
      color: '#1479e6',
      fontWeight: 800,
      fontSize: PILL.size,
      lineHeight: 1,
      borderRadius: 99,
      padding: `${PILL.padY}px ${PILL.padRight}px ${PILL.padY}px ${PILL.padLeft}px`,
    },
    [img(KITE, PILL.icon, { marginRight: PILL.gap }), h('div', { display: 'flex' }, LABEL)],
  );
}

function cardElement(layout, { credit, age, badgeUnderLabel }) {
  const top = h('div', { position: 'relative', display: 'flex', width: SIZE, height: TOP, backgroundImage: 'linear-gradient(180deg, rgba(0,0,0,0.28), rgba(0,0,0,0) 45%)' }, [
    pillElement(),
    // An age limit sits top right, level with the label, so it shows before anyone reads the details. Over an
    // image shown whole it sits under the label instead, on the blurred copy, so it covers none of the image.
    ...(age
      ? [
          h(
            'div',
            { position: 'absolute', ...(badgeUnderLabel ? { left: PILL.left, top: PILL.top + PILL.icon + 2 * PILL.padY + 16 } : { right: PILL.left, top: PILL.top }), height: PILL.icon + 2 * PILL.padY, display: 'flex', alignItems: 'center', background: '#fff', color: INK, fontWeight: 800, fontSize: PILL.size, lineHeight: 1, borderRadius: 99, padding: `0 ${PILL.padLeft + 14}px` },
            age,
          ),
        ]
      : []),
    ...(credit
      ? [h('div', { position: 'absolute', right: 16, bottom: 10, display: 'flex', color: '#fff', fontSize: 20, fontWeight: 500, opacity: 0.85, textShadow: '0 1px 3px rgba(0,0,0,0.6)' }, credit)]
      : []),
  ]);
  const titleLines = layout.title.lines.map((t) => line(t, { fontSize: layout.title.size, fontWeight: TITLE.weight, height: lineBox(layout.title.size, TITLE.lineHeight), lineHeight: TITLE.lineHeight, alignItems: 'center' }));
  const hookLines = layout.hook.map((t) => line(t, { fontSize: HOOK.size, fontWeight: HOOK.weight, color: MUTED, height: lineBox(HOOK.size, HOOK.lineHeight), lineHeight: HOOK.lineHeight, alignItems: 'center' }));
  const field = ([key, label]) =>
    h('div', { display: 'flex', flexDirection: 'column', width: COL_W }, [
      h('div', { display: 'flex', alignItems: 'center', height: lineBox(FACTS.labelSize, FACTS.labelLineHeight), marginBottom: FACTS.labelGap, fontSize: FACTS.labelSize, fontWeight: 800, color: MUTED, letterSpacing: FACTS.labelSize * 0.06 }, [
        img(ICONS[key], 36, { marginRight: 12 }),
        h('div', { display: 'flex' }, label),
      ]),
      line(layout.values[key].line, { fontSize: layout.values[key].size, fontWeight: 500, height: lineBox(FACTS.valueMax, FACTS.valueLineHeight), alignItems: 'center' }),
    ]);
  const row = (pair, style = {}) =>
    h('div', { display: 'flex', flexDirection: 'row', ...style }, pair.length === 2 ? [field(pair[0]), h('div', { display: 'flex', width: COL_GAP }, []), field(pair[1])] : [field(pair[0])]);
  const pairs = [];
  for (let i = 0; i < layout.fields.length; i += 2) pairs.push(layout.fields.slice(i, i + 2));
  const body = h('div', { display: 'flex', flexDirection: 'column', padding: `${PAD_TOP}px ${PAD_X}px 0` }, [
    ...titleLines,
    ...(hookLines.length ? [h('div', { display: 'flex', flexDirection: 'column', marginTop: HOOK.gap }, hookLines)] : []),
    ...(pairs.length ? [h('div', { display: 'flex', flexDirection: 'column', marginTop: FACTS.gap }, pairs.map((pair, i) => row(pair, i ? { marginTop: FACTS.rowGap } : {})))] : []),
  ]);
  return h('div', { display: 'flex', flexDirection: 'column', width: SIZE, height: SIZE, fontFamily: FAMILY, color: INK }, [top, body]);
}

// The text layer as premultiplied RGBA pixels, SIZE by SIZE.
export async function textLayer(facts, { credit = '', badgeUnderLabel = false } = {}) {
  const layout = layoutCard(facts);
  const texts = [LABEL, credit, facts.age || '', ...layout.title.lines, ...layout.hook, ...Object.values(layout.values).map((v) => v.line), 'WHEREWHENCOSTTIME'];
  const svg = await satori(cardElement(layout, { credit, age: facts.age || '', badgeUnderLabel }), { width: SIZE, height: SIZE, fonts: satoriFonts(texts) });
  const rendered = new Resvg(svg, { font: { loadSystemFonts: false } }).render();
  return { pixels: rendered.pixels, layout };
}

// ---- The picture ----

const RAW = { width: SIZE, height: TOP, channels: 3 };

// A scene, drawn to fill 1080 by 470 (its own preserveAspectRatio slice crops it to cover).
export function scenePicture(key) {
  const svg = SCENE[key];
  if (typeof svg !== 'string') throw new Error(`no scene ${key}`);
  const sized = svg.replace(/^<svg\b/, `<svg xmlns="http://www.w3.org/2000/svg" width="${SIZE}" height="${TOP}"`);
  const rendered = new Resvg(sized, { font: { loadSystemFonts: false } }).render();
  return sharp(rendered.pixels, { raw: { width: SIZE, height: TOP, channels: 4, premultiplied: true } }).removeAlpha().raw().toBuffer();
}

// How a photo is shown: 'cover' fills the box, 'whole' shows it all on a blurred copy. A flyer, a portrait, or an
// image that cover would enlarge more than 1.6 times is shown whole.
export function photoFit({ kind, width, height }) {
  if (kind === 'flyer' || height > width) return 'whole';
  return Math.max(SIZE / width, TOP / height) > 1.6 ? 'whole' : 'cover';
}

// A photo from the cache, as raw RGB pixels for the top of the card.
// A photo from the cache: { pixels, whole }, where pixels are raw RGB for the top of the card and whole says the
// image is shown whole on a blurred copy of itself.
export async function photoPicture(file, kind) {
  const meta = await sharp(file).metadata();
  const turned = (meta.orientation ?? 1) >= 5;
  const width = turned ? meta.height : meta.width;
  const height = turned ? meta.width : meta.height;
  const source = () => sharp(file, { failOn: 'none' }).rotate();
  if (photoFit({ kind, width, height }) === 'cover') {
    // The template's background-position: centred across, 22% down.
    const scale = Math.max(SIZE / width, TOP / height);
    const w = Math.max(SIZE, Math.round(width * scale));
    const hgt = Math.max(TOP, Math.round(height * scale));
    const pixels = await source()
      .resize(w, hgt)
      .extract({ left: Math.round((w - SIZE) / 2), top: Math.round((hgt - TOP) * 0.22), width: SIZE, height: TOP })
      .flatten({ background: '#3b6e8f' })
      .removeAlpha()
      .raw()
      .toBuffer();
    return { pixels, whole: false };
  }
  const back = await source().resize(SIZE, TOP, { fit: 'cover' }).flatten({ background: '#3b6e8f' }).blur(28).modulate({ brightness: 0.55 }).removeAlpha().raw().toBuffer();
  // A margin of WHOLE_MARGIN all round, so the blurred copy frames the image, and room at the bottom for the
  // credit, which white text on a white flyer would hide.
  const scale = Math.min((SIZE - 2 * WHOLE_MARGIN) / width, (TOP - WHOLE_MARGIN - CREDIT_CLEAR) / height, 1.6);
  const fw = Math.round(width * scale);
  const fh = Math.round(height * scale);
  const front = await source().resize(fw, fh).flatten({ background: '#ffffff' }).removeAlpha().raw().toBuffer();
  // Centred in the space right of the label when it fits there, so the label covers none of a flyer's text.
  // A wider image is centred on the card and sits under the label, as a cropped photo does.
  const clearLeft = pillRight() + WHOLE_MARGIN;
  const room = SIZE - WHOLE_MARGIN - clearLeft;
  const left = fw <= room ? clearLeft + Math.round((room - fw) / 2) : Math.round((SIZE - fw) / 2);
  const top = WHOLE_MARGIN + Math.round((TOP - WHOLE_MARGIN - CREDIT_CLEAR - fh) / 2);
  // A soft shadow under the image, drawn on a clear layer the size of the picture.
  const shadow = await sharp({ create: { width: SIZE, height: TOP, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } })
    .composite([{ input: { create: { width: fw, height: fh, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0.5 } } }, left, top: Math.min(top + 6, TOP - fh) }])
    .png()
    .toBuffer();
  const softShadow = await sharp(shadow).blur(10).png().toBuffer();
  const pixels = await sharp(back, { raw: RAW })
    .composite([
      { input: softShadow, left: 0, top: 0 },
      { input: front, raw: { width: fw, height: fh, channels: 3 }, left, top },
    ])
    .removeAlpha()
    .raw()
    .toBuffer();
  return { pixels, whole: true };
}

// ---- The scene card ----

// A scene card: the scene fills the whole square under the label, with no event text. The collector Worker shows it
// for a new activity until its own card is drawn, and the message carries the facts (planning/collector-plan.md,
// section 4). Returns a JPEG Buffer.
export async function renderSceneCard(key) {
  const svg = SCENE[key];
  if (typeof svg !== 'string') throw new Error(`no scene ${key}`);
  const sized = svg.replace(/^<svg\b/, `<svg xmlns="http://www.w3.org/2000/svg" width="${SIZE}" height="${SIZE}"`);
  const scene = new Resvg(sized, { font: { loadSystemFonts: false } }).render();
  const element = h('div', { display: 'flex', position: 'relative', width: SIZE, height: SIZE, backgroundImage: 'linear-gradient(180deg, rgba(0,0,0,0.28), rgba(0,0,0,0) 30%)' }, [pillElement()]);
  const layerSvg = await satori(element, { width: SIZE, height: SIZE, fonts: satoriFonts([LABEL]) });
  const layer = new Resvg(layerSvg, { font: { loadSystemFonts: false } }).render();
  return sharp(scene.pixels, { raw: { width: SIZE, height: SIZE, channels: 4, premultiplied: true } })
    .composite([{ input: layer.pixels, raw: { width: SIZE, height: SIZE, channels: 4, premultiplied: true }, left: 0, top: 0 }])
    .flatten({ background: '#ffffff' })
    .removeAlpha()
    .jpeg({ quality: 80, mozjpeg: true })
    .toBuffer();
}

// ---- The card ----

// The card as a JPEG Buffer. picture: raw RGB pixels, SIZE by TOP. Returns { jpeg, quality, layout }.
// badgeUnderLabel: the picture is an image shown whole, so the age badge goes under the label.
export async function renderCard(picture, facts, { credit = '', badgeUnderLabel = false } = {}) {
  const { pixels, layout } = await textLayer(facts, { credit, badgeUnderLabel });
  const flat = await sharp({ create: { width: SIZE, height: SIZE, channels: 3, background: '#ffffff' } })
    .composite([
      { input: picture, raw: RAW, left: 0, top: 0 },
      { input: pixels, raw: { width: SIZE, height: SIZE, channels: 4, premultiplied: true }, left: 0, top: 0 },
    ])
    .removeAlpha()
    .raw()
    .toBuffer();
  // mozjpeg makes the smallest files but is slow, so a fast encode picks the quality first. mozjpeg's file at the
  // same quality is smaller, and the loop steps down again in the rare case it is not.
  const raw = { raw: { width: SIZE, height: SIZE, channels: 3 } };
  let start = QUALITIES.length - 1;
  for (let i = 0; i < QUALITIES.length; i++) {
    const trial = await sharp(flat, raw).jpeg({ quality: QUALITIES[i], optimiseCoding: true }).toBuffer();
    if (trial.length <= MAX_BYTES) {
      start = i;
      break;
    }
  }
  let jpeg = null;
  let quality = 0;
  for (let i = start; i < QUALITIES.length; i++) {
    quality = QUALITIES[i];
    jpeg = await sharp(flat, raw).jpeg({ quality, mozjpeg: true }).toBuffer();
    if (jpeg.length <= MAX_BYTES) break;
  }
  return { jpeg, quality, layout };
}
