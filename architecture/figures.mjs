// The drawings of the design page. Each returns HTML that takes its colours from the page's CSS variables.
import { PICK } from './story.mjs';

const n = (x) => x.toLocaleString('en-GB');
const T = (x, y, s, cls = '', anchor = 'middle') => `<text x="${x}" y="${y}" class="${cls}" text-anchor="${anchor}">${s}</text>`;
const svg = (w, h, label, body) => `<div class="draw${w > 400 && w < 700 ? ' small' : ''}"><svg viewBox="0 0 ${w} ${h}" role="img" aria-label="${label}"><defs><marker id="tip${w}" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="8" markerHeight="8" orient="auto-start-reverse"><path d="M1 1 9 5 1 9z"/></marker></defs>${body.replaceAll('#tip', `#tip${w}`)}</svg></div>`;
const box = (x, y, w, h, a, b, cls = '') => `<g class="node ${cls}"><rect x="${x}" y="${y}" width="${w}" height="${h}" rx="14"/>${T(x + w / 2, y + (b ? h / 2 - 4 : h / 2 + 6), a, 'name')}${b ? T(x + w / 2, y + h / 2 + 17, b, 'small') : ''}</g>`;
const arrow = (d) => `<path class="arrow" d="${d}" marker-end="url(#tip)"/>`;
const bars = (rows, max, fmt = (v) => v) => `<div class="bars">${rows.map(([label, v, on, note]) => `<div class="bar${on ? ' on' : ''}"><span class="bl">${label}</span><span class="bt"><i style="width:${Math.max((v / max) * 100, v ? 1 : 0.4).toFixed(1)}%"></i></span><b>${fmt(v)}</b>${note ? `<em>${note}</em>` : ''}</div>`).join('')}</div>`;
const fig = (caption, body, cls = '') => `<figure class="fig ${cls}">${body}<figcaption>${caption}</figcaption></figure>`;

// The whole system: a slow half and a fast half round one database
const ALT = 'Event pages feed a collector once a day. It writes records to a database. When the AI agent asks, the connector reads the database and answers with one pick or nothing. Replies go back to the database.';
export const system = () => `<div class="wide">${across()}</div><div class="tall">${down()}</div>`;
const across = () => svg(960, 430, ALT, `
<rect class="zone slow" x="8" y="40" width="372" height="380" rx="22"/><rect class="zone fast" x="580" y="40" width="372" height="380" rx="22"/>
${T(194, 26, 'Once a day, slow', 'zt')}${T(766, 26, 'When the agent asks, 10 ms', 'zt')}
${box(94, 64, 200, 62, 'Event pages', 'venues, feeds, listings', 'out')}${box(94, 194, 200, 70, 'Collector', 'reads, checks, merges')}${box(94, 332, 200, 66, 'Small AI models', 'write and check texts')}
${arrow('M194 126V190')}${T(204, 164, 'pages', 'flow', 'start')}${arrow('M176 264V328')}${arrow('M212 332V268')}${T(168, 302, 'source text', 'flow', 'end')}${T(222, 302, 'texts, vectors', 'flow', 'start')}
<g class="node db"><path d="M400 176c0-16 36-26 80-26s80 10 80 26v106c0 16-36 26-80 26s-80-10-80-26z"/><path class="lid" d="M400 176c0 16 36 26 80 26s80-10 80-26"/>${T(480, 236, 'Database', 'name')}${T(480, 258, 'activities, picks,', 'small')}${T(480, 276, 'replies', 'small')}</g>
${arrow('M294 229H396')}${T(345, 219, 'records', 'flow')}
${box(666, 194, 200, 70, 'Connector', 'filters, scores, decides')}${box(666, 64, 200, 62, 'Pick or nothing', 'with a send-by time', 'soft')}${box(604, 332, 150, 66, 'AI agent', 'Muse in WhatsApp', 'out')}${box(804, 332, 124, 66, 'You', '', 'out')}
${arrow('M560 214H662')}${T(611, 204, 'activities', 'flow')}${arrow('M666 246H564')}${T(615, 268, 'replies', 'flow')}
${arrow('M766 194V130')}${arrow('M692 332V268')}${T(684, 304, 'free times', 'flow', 'end')}${arrow('M866 95H918V300H740V328')}${T(858, 292, 'pick', 'flow')}${arrow('M754 358H800')}${arrow('M804 380H758')}
`);
// The same picture for a phone
const down = () => svg(340, 640, ALT, `
<rect class="zone slow" x="8" y="30" width="324" height="184" rx="18"/><rect class="zone fast" x="8" y="422" width="324" height="204" rx="18"/>
${T(16, 20, 'Once a day, slow', 'zt', 'start')}${T(328, 412, 'When the agent asks', 'zt', 'end')}
${box(24, 44, 140, 52, 'Event pages', 'venues, listings', 'out')}${box(24, 138, 140, 60, 'Collector', 'reads, checks')}${box(196, 138, 124, 60, 'AI models', 'write, check')}
${arrow('M94 96V134')}${arrow('M164 158H192')}${arrow('M196 180H168')}${arrow('M94 198V262')}${T(104, 244, 'records', 'flow', 'start')}
<g class="node db"><path d="M50 280c0-12 50-20 120-20s120 8 120 20v58c0 12-50 20-120 20s-120-8-120-20z"/><path class="lid" d="M50 280c0 12 50 20 120 20s120-8 120-20"/>${T(170, 322, 'Database', 'name')}${T(170, 342, 'activities, picks, replies', 'small')}</g>
${arrow('M84 356V434')}${T(76, 390, 'activities', 'flow', 'end')}${arrow('M112 438V360')}${T(120, 384, 'replies', 'flow', 'start')}
${box(24, 438, 140, 60, 'Connector', 'scores, decides')}${box(196, 438, 124, 60, 'Pick', 'or nothing', 'soft')}${box(24, 550, 140, 60, 'AI agent', 'Muse', 'out')}${box(236, 550, 84, 60, 'You', '', 'out')}
${arrow('M164 468H192')}${arrow('M56 550V502')}${T(64, 530, 'free times', 'flow', 'start')}${arrow('M258 498V526H148V546')}${T(204, 519, 'pick', 'flow')}${arrow('M164 570H232')}${arrow('M236 590H168')}
`);

// One real pick, narrowing
export const funnel = () => `<ol class="funnel">${PICK.map(([v, a, b], i) => `<li${i === PICK.length - 1 ? ' class="last"' : ''}><span class="fw"><i style="width:${Math.max(1.4, Math.sqrt(v / PICK[0][0]) * 100).toFixed(1)}%"></i></span><b>${n(v)}</b><span class="ft">${a}${b ? `<em>${b}</em>` : ''}</span></li>`).join('')}</ol>`;

// The worked example: how a $40 show becomes 0.56
export const score = () => `<div class="sum">
<div class="step"><span>Taste</span><b>+0.90</b><em>it feels like things you liked</em></div>
<div class="step"><span>Appeal</span><b>+0.25</b><em>a model marks its popularity 4 out of 5</em></div>
<div class="step"><span>Squeezed to 0–1</span><b>0.76</b><em>an average activity gets 0.50</em></div>
<div class="step"><span>Price</span><b>× 0.74</b><em>$40, and you usually spend $28</em></div>
<div class="step on"><span>Final score</span><b>0.56</b><em>above 0.5, so it goes out</em></div></div>`;

const F = {
  split: () => fig('Who holds what.', `<div class="two"><div class="card on"><h4>Whim</h4><ul><li>A catalogue, checked every day</li><li>What you liked, and how it went</li><li>The choice</li></ul></div><div class="card"><h4>Your agent</h4><ul><li>The conversation and the wording</li><li>Your calendar</li><li>Booking, after it asks you</li></ul></div></div>`),
  deadline: () => fig('The deadline for a show that starts at 19:30 and is 35 minutes away, with 60 minutes of notice. Whim also counts back 60 minutes from when booking closes, and uses whichever time comes first.', svg(560, 156, 'A line from 10:00 to 19:30. The agent can send the pick until 17:55. Then come 60 minutes of notice and 35 minutes of travel.', `
<rect class="span ok" x="24" y="56" width="308" height="34" rx="8"/><rect class="span warn" x="336" y="56" width="118" height="34" rx="8"/><rect class="span warn2" x="458" y="56" width="70" height="34" rx="8"/>
${T(178, 78, 'free to send any time', 'inbar')}${T(395, 78, '60 min', 'inbar')}${T(493, 78, 'travel', 'inbar')}
<path class="tick strong" d="M334 34V104"/>${T(334, 26, 'send by 17:55', 'mark')}<path class="tick" d="M530 48V104"/>${T(530, 122, '19:30', 'flow')}${T(530, 145, 'show', 'flow')}<path class="tick" d="M24 48V104"/>${T(24, 122, '10:00', 'flow', 'start')}${T(24, 145, 'daily check', 'flow', 'start')}`)),
  calls: () => {
    const row = (dir, text, cls = '') => `<li class="${dir} ${cls}"><span>${text}</span></li>`;
    const col = (title, rows, end, on) => `<div class="card${on ? ' on' : ''}"><h4>${title}</h4><div class="seq"><div class="heads"><b>Agent</b><b>Whim</b></div><ul>${rows}</ul></div><p class="end">${end}</p></div>`;
    return fig('The same busy week, two ways.', `<div class="two">${col('Check each suggestion', row('r', 'a pick, please') + row('l', 'comedy, Tuesday') + row('r', 'busy') + row('l', 'gallery, Thursday') + row('r', 'busy') + row('l', 'pottery, Friday') + row('r', 'busy'), 'Three clashes, and no pick.')}${col('Send the gaps first', row('r', 'free Wed 18:00–23:00 and Sat 10:00–16:00') + row('l', 'jazz, Wednesday 19:30'), 'One call, and it fits.', true)}</div>`);
  },
  quote: () => fig('What happens to one fact, such as a price.', `<div class="flow3"><div class="fbox">Event page</div><div class="fsplit"><div class="fcol"><i>the page has it as data</i><div class="fbox on">Code reads it</div><i>always</i><div class="fbox good">Stored, with its page</div></div><div class="fcol"><i>only in a sentence</i><div class="fbox">A model returns the value and the exact words</div><i>a script looks for those words on the page</i><div class="fpair"><div class="fbox good">Found: stored, with the quote</div><div class="fbox bad">Not found: left empty</div></div></div></div></div>`),
  match: () => fig('One of the two setup pictures, next to the published test closest to Whim’s case (recommending with no training) and my own test of the texts.', `<div class="two pic"><img src="{{setup}}" width="520" height="520" alt="A Whim setup picture: a lighthouse asks which of these you would do, above eight numbered activities such as a clifftop walk, roller disco and mini golf." loading="lazy"><div><h4>Which method ranks best?</h4>${bars([['Qwen3 encoder, 8B', 0.43], ['Qwen3 encoder, 0.6B (Whim’s)', 0.401, true], ['Keyword search', 0.362], ['GPT-4.1 chooses', 0.283]], 0.5, (v) => v.toFixed(2))}<h4>What should it read?</h4>${bars([['The card’s own words', 1.36], ['A rewrite in one fixed order', 1.76, true]], 3, (v) => `${v} / 3`)}<p class="src"><a href="https://arxiv.org/abs/2512.13001">Kusano et al., 2025</a> · <a href="https://github.com/finlaycrasnier/whim/tree/main/planning/evaluations/rewrite-2026-12-12">Whim’s test</a></p></div></div>`),
  bar: () => {
    const X = (v) => 30 + v * 500;
    const row = (y, name, dots, k) => `${T(30, y - 26, name, 'mark', 'start')}<path class="axis" d="M30 ${y}H530"/>${dots.map((v, i) => `<circle class="dot ${v > 0.5 ? 'go' : 'stay'}" cx="${X(v)}" cy="${y}" r="9"/>${i < k ? `<circle class="ring" cx="${X(v)}" cy="${y}" r="14"/>` : ''}`).join('')}`;
    return fig('Made-up scores for two people. Yellow dots clear the bar, and rings are what you’d get from “send my top three”, which holds back four good picks for one person and sends three bad ones to the other.', svg(560, 236, 'Two rows of dots with a line at 0.5. The first person has seven activities above the line. The second has none.', `<path class="barline" d="M${X(0.5)} 28V204"/>${T(X(0.5), 20, 'the bar, 0.5', 'mark')}${row(88, 'Likes a lot of what’s on', [0.88, 0.82, 0.77, 0.71, 0.66, 0.61, 0.56, 0.42, 0.3], 3)}${row(172, 'Likes very little of it', [0.45, 0.38, 0.34, 0.25, 0.19, 0.12], 3)}${T(30, 226, '0', 'flow')}${T(530, 226, '1', 'flow')}`));
  },
  price: () => {
    const X = (p) => 50 + (p / 110) * 480; const Y = (f) => 190 - f * 150; const f = (p) => (p <= 28 ? 1 : 0.5 ** ((p - 28) / 28));
    const pts = Array.from({ length: 111 }, (_, p) => `${X(p).toFixed(1)} ${Y(f(p)).toFixed(1)}`).join('L');
    const dot = (p, dx, dy, a = 'start') => `<circle class="dot go" cx="${X(p)}" cy="${Y(f(p))}" r="7"/>${T(X(p) + dx, Y(f(p)) + dy, `$${p}: ${Math.round(f(p) * 100)}%`, 'mark', a)}`;
    return fig('How much of the score is left at each price, for someone who usually spends $28.', svg(560, 230, 'The share of the score kept is 100% up to $28, 74% at $40, 50% at $56 and 17% at $100.', `<path class="area" d="M${pts}L${X(110)} 190L50 190Z"/><path class="line" d="M${pts}"/><path class="axis" d="M50 190H530"/><path class="tick" d="M${X(28)} 36V190"/>${T(X(28) - 8, 60, 'usual', 'flow', 'end')}${T(X(28) - 8, 81, 'spend', 'flow', 'end')}${dot(40, 14, 0)}${dot(56, 14, -2)}${dot(100, 30, -20, 'end')}${[0, 28, 56, 84, 110].map((p) => T(X(p), 212, `$${p}`, 'flow')).join('')}`));
  },
  weights: () => fig('How far each event moves your taste.', bars([['Went, and would go again', 1, true], ['Said yes, outcome unknown', 0.3], ['Went, didn’t say if they’d repeat it', 0.3], ['Said yes, didn’t go', 0.1], ['Asked for details', 0.1], ['Said no, or nothing', 0]], 1)),
  limits: () => {
    const five = [['Vectors are cut in half', '512 numbers in place of 1,024'], ['Easy filters run inside the database', 'only hundreds reach the code'], ['Vectors stay in memory', 'between requests'], ['Cards are drawn in advance', 'drawing one takes hundreds of ms'], ['The collector does one page per job', 'a queue hands them out']];
    return fig('Five decisions that one limit made for me, and what the fix did for database reads.', `<div class="fan"><div class="hub"><b>10 ms</b><span>of computing time per request</span></div><ul>${five.map(([a, b]) => `<li><b>${a}</b><span>${b}</span></li>`).join('')}</ul></div><h4>Database rows read for one pick</h4>${bars([['Before', 165000], ['After', 29000, true]], 165000, n)}`);
  },
};
export const figure = (name) => F[name]();
