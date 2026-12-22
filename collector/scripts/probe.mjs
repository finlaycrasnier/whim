// Reads public pages through the collector's own fetch routine (robots.txt, the user agent, one request at a time
// per site with its pause) and saves them. Used to save the fixture pages the parser tests read, and as the probe
// the first day after deploy repeats from Cloudflare (see collector/README.md).
//
//   node scripts/probe.mjs <out folder> <url> [<url> ...]
//
// Each page is saved as <out>/<n>.<html|json|txt> with an index.json of url, outcome and file. Pages are read one
// after another. A site that asks for a wait is waited for when the wait is under two minutes.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { memoryStore, readPage } from '../src/fetch-routine.js';

const [out, ...urls] = process.argv.slice(2);
if (!out || urls.length === 0) {
  console.error('usage: node scripts/probe.mjs <out folder> <url> [<url> ...]');
  process.exit(2);
}
mkdirSync(out, { recursive: true });
const store = memoryStore();
const index = [];
for (const [i, url] of urls.entries()) {
  let page;
  for (let tries = 0; tries < 5; tries++) {
    page = await readPage(url, { store, nowMs: Date.now(), accept: url.includes('json') || url.includes('api') ? 'application/json,*/*;q=0.5' : undefined });
    if (page.kind !== 'later' || page.waitMs > 120000) break;
    await new Promise((r) => setTimeout(r, page.waitMs));
  }
  const entry = { url, kind: page.kind, why: page.why ?? null, status: page.status ?? null };
  if (page.kind === 'ok') {
    const ext = /json/.test(page.type) ? 'json' : /calendar/.test(page.type) ? 'ics' : /html/.test(page.type) ? 'html' : 'txt';
    entry.file = `${i}.${ext}`;
    entry.bytes = page.body.length;
    entry.finalUrl = page.finalUrl;
    writeFileSync(join(out, entry.file), page.body);
  }
  index.push(entry);
  console.log(`${entry.kind.padEnd(8)} ${entry.status ?? ''} ${entry.bytes ?? ''} ${url}${entry.why ? ` (${entry.why})` : ''}`);
}
writeFileSync(join(out, 'index.json'), JSON.stringify(index, null, 1));
