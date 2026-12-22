// The activity log view at /log. auth.js calls readLog and logHtml only after every sign-in check passes.
//
// The connector Worker (worker/) writes one entry per tool call, pick and reply to the LOG store,
// under keys of the form log:<ISO time>:<8 hex characters>. This Worker only reads that store.
// readLog gets a reader with list and get and nothing else, so this file cannot write or delete.
//
// This file is a copy of the connector's old log view, not an import: the admin Worker shares no code with worker/.

const LOG_PREFIX = 'log:';
// The page shows at most this many entries, newest first.
export const LOG_PAGE_LIMIT = 200;
// Reads at most this many list pages of 1000 keys (20,000 keys). Past that count the view stops
// showing the newest entries, so the history must move to a database before then.
const LOG_LIST_MAX_PAGES = 20;

// True for /log and /log/ only.
export function isLogPath(pathname) {
  return pathname === '/log' || pathname === '/log/';
}

export function escapeHtml(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

// Wraps a KV binding so the caller gets list and get only.
export function readOnly(kv) {
  return {
    list: (options) => kv.list(options),
    get: (key) => kv.get(key),
  };
}

// Returns the newest LOG_PAGE_LIMIT entries, newest first. Key names sort by time, so the
// newest keys are the last ones. An entry that is gone, not valid JSON or not an object is skipped.
export async function readLog(store) {
  const names = [];
  let cursor;
  for (let i = 0; i < LOG_LIST_MAX_PAGES; i++) {
    const res = await store.list({ prefix: LOG_PREFIX, limit: 1000, ...(cursor ? { cursor } : {}) });
    for (const k of res.keys) names.push(k.name);
    if (res.list_complete === false && res.cursor) cursor = res.cursor;
    else break;
  }
  names.sort();
  const newest = names.slice(-LOG_PAGE_LIMIT).reverse();
  const values = await Promise.all(newest.map((n) => store.get(n)));
  const entries = [];
  for (const v of values) {
    if (v == null) continue; // deleted between list and get
    let entry;
    try {
      entry = JSON.parse(v);
    } catch {
      continue; // a corrupt entry does not fail the whole page
    }
    if (entry !== null && typeof entry === 'object' && !Array.isArray(entry)) entries.push(entry);
  }
  return entries;
}

// The log as one HTML page. Every value from an entry is escaped. The page uses one inline
// style block and nothing else, so it works under the admin CSP.
export function logHtml(entries) {
  const cell = (v) => `<td>${escapeHtml(v ?? '')}</td>`;
  const rows = entries
    .map(
      (e) =>
        `<tr>${cell(e.ts)}${cell(e.kind)}${cell(e.method)}${cell(e.route)}<td><code>${escapeHtml(
          JSON.stringify(e.data ?? {}),
        )}</code></td>${cell(e.userAgent)}</tr>`,
    )
    .join('\n');
  const count = `${entries.length} ${entries.length === 1 ? 'entry' : 'entries'}`;
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<title>Whim log</title>
<style>
body { font-family: system-ui, sans-serif; line-height: 1.5; max-width: 80rem; margin: 1.5rem auto; padding: 0 1rem; color: #1a1a1a; background: #fff; }
table { border-collapse: collapse; width: 100%; font-size: 0.875rem; }
th, td { border: 1px solid #ccc; padding: 0.25rem 0.5rem; text-align: left; vertical-align: top; overflow-wrap: anywhere; }
</style>
</head>
<body>
<main>
<h1>Whim log</h1>
<p><a href="/">Records</a> · <a href="/log?format=json">JSON</a></p>
<p>${count}, newest first (at most ${LOG_PAGE_LIMIT}).</p>
<table>
<thead><tr><th>Time</th><th>Kind</th><th>Method</th><th>Route</th><th>Data</th><th>User agent</th></tr></thead>
<tbody>
${rows}
</tbody>
</table>
</main>
</body>
</html>
`;
}
