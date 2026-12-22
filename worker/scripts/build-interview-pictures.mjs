// Writes the two interview pictures as HTML pages, one 1080 by 1080 square each:
//   planning/design/interview-picture-1.html and interview-picture-2.html
// Run from the worker folder: node scripts/build-interview-pictures.mjs
//
// The tiles come from src/interview-tiles.js, so the image and the tool list the same activities.
// Each tile shows its number, its label and, on the right, an icon (the Noto Color Emoji font, under the
// Open Font License).
// The mascots come from the sketch page planning/design/onboarding/flow-1-playful.html, which holds
// the drawing code. Take a 1080 by 1080 screenshot of each page and save it beside the page as
// interview-picture-<n>.png, then run scripts/build-card-assets.mjs. The README has the commands.
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { INTERVIEW_PICTURES } from '../src/interview-tiles.js';

const designDir = fileURLToPath(new URL('../../planning/design/', import.meta.url));
const sketch = readFileSync(`${designDir}onboarding/flow-1-playful.html`, 'utf8');

// The mascot code sits between the page's <script> tag and the line that starts the page layout.
const from = sketch.indexOf('<script>');
const to = sketch.indexOf('const ISLE=');
if (from < 0 || to < from) throw new Error('the mascot code was not found in flow-1-playful.html');
const mascots = new Function(`${sketch.slice(from + '<script>'.length, to)}; return M;`)();

// Each picture's mascot, its mood and its sky.
const LOOK = {
  beam: { id: 'beam', mood: 'happy', sky: 'linear-gradient(#5ab4f3,#a5e2f7 52%,#49d3c8)' },
  kite: { id: 'ikite', mood: 'yuck', sky: 'linear-gradient(#ff9d8a,#ffd3a1 50%,#49d3c8)' },
};

const escapeHtml = (text) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

function page({ mascot, question, tiles }) {
  const look = LOOK[mascot];
  if (!look || !mascots[look.id]) throw new Error(`no drawing for the mascot ${mascot}`);
  const drawing = `<svg viewBox="0 0 120 122" width="250" height="254">${mascots[look.id].draw(look.mood)}</svg>`;
  const grid = tiles
    .map(({ label, colour, icon }, at) => `<div class="tile" style="background:${colour}"><b>${at + 1}</b><span>${escapeHtml(label)}</span><i>${icon}</i></div>`)
    .join('');
  return `<!doctype html><html><head><meta charset="utf-8"><link href="https://fonts.googleapis.com/css2?family=M+PLUS+Rounded+1c:wght@800&family=Noto+Color+Emoji&display=block" rel="stylesheet"><style>
*{box-sizing:border-box;margin:0}
body{width:1080px;height:1080px;overflow:hidden;font-family:"M PLUS Rounded 1c",sans-serif;font-weight:800;color:#17365c;background:${look.sky};padding:44px 48px 48px;display:flex;flex-direction:column;gap:26px}
.say{display:flex;align-items:center;gap:34px;height:254px}
.say svg{flex:none;display:block}
.bub{position:relative;background:#fff;border:7px solid #17365c;border-radius:44px;padding:26px 40px;font-size:60px;line-height:1.12;text-transform:lowercase}
.bub::before{content:"";position:absolute;left:-25px;top:50%;width:36px;height:36px;background:#fff;border-left:7px solid #17365c;border-bottom:7px solid #17365c;transform:translateY(-50%) rotate(45deg)}
.grid{flex:1;display:grid;grid-template-columns:1fr 1fr;grid-template-rows:repeat(4,1fr);gap:22px}
.tile{border:7px solid #fff;border-radius:34px;display:flex;align-items:center;gap:16px;font-size:44px;line-height:1.08;padding:6px 18px}
.tile b{flex:none;width:68px;height:68px;border-radius:50%;background:#17365c;color:#fff;font-size:42px;display:flex;align-items:center;justify-content:center;padding-bottom:4px}
.tile i{flex:none;font-style:normal;font-family:"Noto Color Emoji",sans-serif;font-weight:400;font-size:64px;line-height:1}
.tile span{flex:1}
</style></head><body>
<div class="say">${drawing}<div class="bub">${escapeHtml(question)}</div></div>
<div class="grid">${grid}</div>
</body></html>
`;
}

for (const picture of INTERVIEW_PICTURES) {
  const target = `${designDir}interview-picture-${picture.picture}.html`;
  writeFileSync(target, page(picture));
  console.log(`Wrote ${target}`);
}
