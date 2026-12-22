// Builds architecture/index.html, the interactive map, from ARCHITECTURE.md. Run: node architecture/build.mjs
// The map holds no text of its own except the box labels below, so the two cannot disagree.
// With a second path it also writes the page there, for the copy on finlaycrasnier.com.
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const here = (p) => fileURLToPath(new URL(p, import.meta.url));
const REPO = 'https://github.com/finlaycrasnier/whim/blob/main/';

// ---- Read ARCHITECTURE.md ----

export function parse(markdown) {
  const sections = [];
  let section = null;
  let item = null;
  let code = null; // the lines of an open code block
  for (const line of markdown.split('\n')) {
    let m;
    if (item && line.startsWith('```')) {
      if (code) item.body.push({ code: code.join('\n') });
      code = code ? null : [];
    } else if (code) {
      code.push(line);
    } else if (item && line.startsWith('|')) {
      const cells = line.slice(1, -1).split('|').map((c) => c.trim());
      const last = item.body.at(-1);
      if (!last?.table) item.body.push({ table: [cells] });
      else if (!cells.every((c) => /^-+$/.test(c))) last.table.push(cells);
    } else if ((m = /^## (\d+)\. (.+)$/.exec(line))) {
      section = { n: m[1], title: m[2], intro: '', items: [] };
      sections.push(section);
      item = null;
    } else if (section && (m = /^### (\d+\.\d+a?) (.+)$/.exec(line))) {
      item = { n: m[1], title: m[2], state: '', gap: '', body: [], numbers: '', alternative: '', cost: '' };
      section.items.push(item);
    } else if (item && !item.state && (m = /^\*\*(Partly built|Planned)\.?\*\*\s*(.*)$/.exec(line))) {
      item.state = m[1];
      item.gap = m[2];
    } else if (item && (m = /^- \*\*Where the numbers come from:\*\* (.+)$/.exec(line))) {
      item.numbers = m[1];
    } else if (item && (m = /^- \*\*(Alternative|Cost):\*\* (.+)$/.exec(line))) {
      item[m[1].toLowerCase()] = m[2];
    } else if (line.trim()) {
      if (item) item.body.push(line);
      else if (section) section.intro = line;
    }
  }
  for (const s of sections) {
    if (!s.intro) throw new Error(`section ${s.n} has no intro line`);
    for (const i of s.items) if (!i.body.length) throw new Error(`decision ${i.n} has no text`);
  }
  return sections;
}

// ---- Markdown to HTML, for the few marks the file uses ----

const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
export function inline(text) {
  return esc(text)
    .replace(/\[([^\]]+)\]\(([^)]+)\)/g, (_, label, url) => `<a href="${/^https?:/.test(url) ? url : REPO + url}">${label}</a>`)
    .replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>')
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\((\d+\.\d+a?)\)/g, '(<a href="#d$1">$1</a>)');
}

// ---- The map ----

// x, y, width, height, label, small label, section number (none for the parts outside Whim)
const BOXES = [
  [20, 60, 170, 64, 'Public event pages', 'venues, feeds, listings', null],
  [20, 180, 170, 64, 'Collecting', 'finds and checks facts', '5'],
  [20, 300, 170, 64, 'Embedding', 'turns text into vectors', '6'],
  [265, 180, 170, 64, 'Storage', 'activities and history', '4'],
  [265, 300, 170, 64, 'Matching', 'picks one, or none', '7'],
  [265, 420, 170, 64, 'Learning', 'rebuilds taste', '10'],
  [510, 180, 170, 64, 'Person data', 'likes, limits, setup', '8'],
  [510, 300, 170, 64, 'Cards', 'the picture in the chat', '9'],
  [510, 420, 170, 64, 'Connector', 'answers the agent', '2'],
  [755, 420, 170, 64, 'AI agent', 'Muse in WhatsApp', null],
  [755, 300, 170, 64, 'You', 'one pick a day', null],
];
// path, label, label x, label y
const ARROWS = [
  ['M105 124V178', 'pages', 113, 156],
  ['M105 244V298', 'text', 113, 276],
  ['M190 212H263', 'records', 227, 204],
  ['M190 332H228V230H263', 'vectors', 233, 268],
  ['M320 244V298', 'activities', 328, 268],
  ['M510 212H474V272H410V298', 'limits', 481, 264],
  ['M350 420V366', 'taste', 358, 398],
  ['M435 332H508', 'pick', 472, 324],
  ['M595 364V418', 'card', 603, 396],
  ['M510 452H437', 'replies', 473, 444],
  ['M680 442H753', 'pick', 716, 434],
  ['M755 464H682', 'free time', 718, 482],
  ['M840 420V366', 'chat', 848, 398],
];
const EVERYWHERE = ['1', '3', '11', '12', '13'];

function svg(sections) {
  const name = (n) => sections.find((s) => s.n === n).title;
  const arrows = ARROWS.map(([d, label, x, y]) => {
    const middle = /H\d+$/.test(d) && !/V/.test(d);
    return `<path class="arrow" d="${d}" marker-end="url(#tip)"/><text class="flow" x="${x}" y="${y}"${middle ? ' text-anchor="middle"' : ''}>${label}</text>`;
  });
  const boxes = BOXES.map(([x, y, w, h, label, small, n]) => {
    const inner = `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="12"/><text class="name" x="${x + w / 2}" y="${y + 28}">${label}</text><text class="small" x="${x + w / 2}" y="${y + 47}">${small}</text>`;
    return n
      ? `<a class="box" href="#s${n}" data-section="${n}" aria-label="${esc(label)}: open ${esc(name(n))}">${inner}</a>`
      : `<g class="box outside">${inner}</g>`;
  });
  return `<svg viewBox="0 45 945 455" role="group" aria-label="How the parts of Whim connect"><defs><marker id="tip" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="7" markerHeight="7" orient="auto"><path d="M1 1 9 5 1 9z"/></marker></defs>${arrows.join('')}${boxes.join('')}</svg>`;
}

// A decision with no mark is running today, so only the others get a label.
const STATE_CLASS = { 'Partly built': 'part', Planned: 'planned' };
// One part of a decision's text: a paragraph, a formula or a table.
function part(p) {
  if (p.code !== undefined) return `<pre>${esc(p.code)}</pre>`;
  if (!p.table) return `<p>${inline(p)}</p>`;
  const row = (cells, tag) => `<tr>${cells.map((c) => `<${tag}>${inline(c)}</${tag}>`).join('')}</tr>`;
  const [head, ...rows] = p.table;
  return `<div class="scroll"><table><thead>${row(head, 'th')}</thead><tbody>${rows.map((c) => row(c, 'td')).join('')}</tbody></table></div>`;
}
function decision(i) {
  const row = (label, text) => (text ? `<p><b class="label">${label}:</b> ${inline(text[0].toUpperCase() + text.slice(1))}</p>` : '');
  return `<details class="decision" id="d${i.n}"><summary><span class="num">${i.n}</span><span class="title">${inline(i.title)}</span>${i.state ? `<span class="state ${STATE_CLASS[i.state]}">${i.state}</span>` : ''}</summary><div class="text">${i.body.map(part).join('')}${row('Where the numbers come from', i.numbers)}${row('Alternative', i.alternative)}${row('Cost', i.cost)}${row('Gap', i.gap)}</div></details>`;
}

export function page(sections) {
  const panels = sections.map((s) => `<section class="panel" id="s${s.n}" tabindex="-1"><h2>${s.title}</h2><p class="intro">${inline(s.intro)}</p>${s.items.map(decision).join('')}</section>`);
  const chips = EVERYWHERE.map((n) => `<a class="chip" href="#s${n}" data-section="${n}">${sections.find((s) => s.n === n).title}</a>`);
  return readFileSync(here('./template.html'), 'utf8')
    .replace('{{map}}', () => svg(sections))
    .replace('{{chips}}', () => chips.join(''))
    .replace('{{panels}}', () => panels.join('\n'));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const html = page(parse(readFileSync(here('../ARCHITECTURE.md'), 'utf8')));
  for (const out of [here('./index.html'), ...process.argv.slice(2)]) {
    writeFileSync(out, html);
    console.log(`wrote ${out}`);
  }
}
