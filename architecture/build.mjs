// Builds architecture/index.html, the page "How I designed Whim". Run: node architecture/build.mjs
// story.mjs holds the words of the main part, figures.mjs the drawings, and ARCHITECTURE.md the full list of decisions at the end.
// The build stops when a number or a decision that the story names is no longer in ARCHITECTURE.md, so the two cannot disagree.
// With a second path it also writes the page there, for the copy on finlaycrasnier.com.
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { BROKE, FACTS, FORCES, FORKS, PICK, UNSURE } from './story.mjs';
import { figure, funnel, score, system } from './figures.mjs';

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
    .replace(/\(([1-9]\d*\.\d+a?)\)/g, '(<a href="#d$1">$1</a>)');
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

// ---- The story ----

function check(sections, markdown) {
  for (const f of FACTS) if (!markdown.includes(f)) throw new Error(`the story uses "${f}", and ARCHITECTURE.md no longer has it`);
  const known = new Set(sections.flatMap((s) => s.items.map((i) => i.n)));
  for (const r of [...FORKS.flatMap((f) => f.refs), ...BROKE.map((b) => b[2]), ...UNSURE.map((u) => u[3])]) if (!known.has(r)) throw new Error(`the story names decision ${r}, which does not exist`);
  const out = PICK.slice(1, 4).reduce((sum, p) => sum + Number(p[2].match(/^[\d,]+/)[0].replace(',', '')), 0);
  if (out + PICK[3][0] !== PICK[0][0]) throw new Error('the counts of the real pick do not add up');
}
const ref = (r) => `<a href="#d${r}">${r}</a>`;
const pip = (k) => `<span class="pip f-${k}" aria-hidden="true"></span>`;
function fork(f) {
  const paths = f.options.map(([kind, name, why]) => `<li class="${kind}"><b>${name}${kind === 'tried' ? '<span class="tag">tried first</span>' : ''}</b>${why}</li>`);
  return `<section class="fork k-${f.forces[0]}" id="${f.id}"><header class="read"><h2>${f.q}</h2><p class="why">${f.forces.map((k) => `<span>${pip(k)}${FORCES[k][0]}</span>`).join('')}</p></header><ul class="paths read">${paths.join('')}</ul><div class="think read">${f.think.map((p) => `<p>${p}</p>`).join('')}</div>${figure(f.fig)}<p class="cost read"><b>What it cost.</b> ${f.cost} <span class="refs">Details: ${f.refs.map(ref).join(', ')}</span></p></section>`;
}
const table = (rows, heads) => rows.map((r) => `<tr>${r.map((c, i) => (i === r.length - 1 ? `<td data-l="Details">${ref(c)}</td>` : `<td data-l="${heads[i]}">${i === 0 && r.length > 3 ? `<b>${c}</b>` : c}</td>`)).join('')}</tr>`).join('');
const image = (name) => `data:image/jpeg;base64,${readFileSync(here(name)).toString('base64')}`;

export function page(markdown) {
  const sections = parse(markdown);
  check(sections, markdown);
  const fill = {
    system: system(), funnel: funnel(), score: score(),
    forces: Object.entries(FORCES).map(([k, [name, text]]) => `<li><h3>${pip(k)}${name}</h3><p>${text}</p></li>`).join(''),
    toc: FORKS.map((f) => `<li><a href="#${f.id}">${f.short}</a></li>`).join(''),
    forks: FORKS.map(fork).join('\n'),
    broke: table(BROKE, ['What happened', 'What changed']),
    unsure: table(UNSURE, ['Part', 'Today', 'I’ll revisit it when']),
    count: String(sections.reduce((sum, s) => sum + s.items.length, 0)),
    panels: sections.map((s) => `<details id="s${s.n}"><summary><span class="title">${s.title}</span><span class="count">${s.items.length}</span></summary><p class="intro">${inline(s.intro)}</p>${s.items.map(decision).join('')}</details>`).join('\n'),
    island: image('./island.jpg'), setup: image('./setup.jpg'),
  };
  // Two passes, because the figures hold a picture of their own.
  const put = (html) => html.replace(/\{\{(\w+)\}\}/g, (_, k) => fill[k]);
  return put(put(readFileSync(here('./template.html'), 'utf8')));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const html = page(readFileSync(here('../ARCHITECTURE.md'), 'utf8'));
  for (const out of [here('./index.html'), ...process.argv.slice(2)]) {
    writeFileSync(out, html);
    console.log(`wrote ${out}`);
  }
}
