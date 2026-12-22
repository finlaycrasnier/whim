// node embed.mjs <condition>  : embeds the pool's text for one condition and writes vec-<condition>.json
import { getPlatformProxy } from 'wrangler';
import fs from 'node:fs';
const cond = process.argv[2];
const pool = JSON.parse(fs.readFileSync('pool.json', 'utf8'));
let rw = {};
if (cond === 'rewrite') for (const f of fs.readdirSync('rewrites')) for (const r of JSON.parse(fs.readFileSync('rewrites/' + f, 'utf8'))) rw[r.id] = r;
const text = (r) => {
  if (cond === 'description') return `${r.title}. ${r.description}`;
  if (cond === 'source') return `${r.title}. ${r.source.slice(0, 6000)}`;
  if (cond === 'rewrite') { const x = rw[r.id]; if (!x) throw new Error('no rewrite ' + r.id); return `${r.title}. ${x.rewrite} ${x.profile}${r.genre ? ' Genre: ' + r.genre + '.' : ''}`; }
  throw new Error('bad condition');
};
const { env, dispose } = await getPlatformProxy({ configPath: './wrangler.jsonc' });
const out = {}; let tokens = 0;
for (let i = 0; i < pool.length; i += 25) {
  const chunk = pool.slice(i, i + 25);
  const r = await env.AI.run('@cf/qwen/qwen3-embedding-0.6b', { text: chunk.map(text) });
  tokens += r.usage?.prompt_tokens ?? 0;
  r.data.forEach((v, j) => { const n = Math.hypot(...v); out[chunk[j].id] = v.map((x) => x / n); });
}
fs.writeFileSync(`vec-${cond}.json`, JSON.stringify(out));
console.log(cond, Object.keys(out).length, 'vectors,', tokens, 'tokens');
await dispose();
