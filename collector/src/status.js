// The daily status line in the admin log (the LOG key-value store that the admin site lists), so Finlay can see each
// day's run without doing anything. Written by the 00:30 UTC slice about the UTC day that just ended.
import { CAPS, utcDay } from './usage.js';
import { AREA_LIST } from './areas.js';
import { SOURCE_BY_ID } from './sources.js';
import { OUTSIDE_AREA, UNCLEAR } from './golive.js';

const DAY_MS = 86400000;

// The numbers of one UTC day. Returns the data object of the log entry.
export async function dayStatus(db, day) {
  const from = `${day}T00:00:00Z`;
  const to = `${utcDay(Date.parse(from) + DAY_MS)}T00:00:00Z`;
  const [usage, runs, staging, failed, sources, state] = await db.batch([
    ['SELECT counter, used FROM collector_usage WHERE day = ?1', day],
    [`SELECT source_id, result, item_count FROM collector_runs WHERE started_at >= ?1 AND started_at < ?2`, from, to],
    [`SELECT source_id, state, reason = ?3 AS outside, reason = ?4 AS unclear, count(*) AS n FROM collector_staging WHERE updated_at >= ?1 AND updated_at < ?2
      GROUP BY source_id, state, outside, unclear`, from, to, OUTSIDE_AREA, UNCLEAR],
    [`SELECT count(*) AS n FROM collector_failed_jobs WHERE failed_at >= ?1 AND failed_at < ?2`, from, to],
    [`SELECT id, status, reason FROM collector_sources WHERE status IN ('held', 'blocked')`],
    ['SELECT every_days FROM collector_state WHERE id = 1'],
  ]);
  const used = Object.fromEntries(usage.map((r) => [r.counter, Math.round(r.used * 10) / 10]));
  const registered = sources.filter((s) => SOURCE_BY_ID.has(s.id));
  const passed = runs.filter((r) => r.result === 'passed');
  const records = {};
  for (const r of staging) records[r.state] = (records[r.state] ?? 0) + r.n;
  const outside = staging.filter((r) => r.outside).reduce((n, r) => n + r.n, 0);
  // Held because nothing says what the event is: the records are at fault, not the collector (alerts.js).
  const unclear = staging.filter((r) => r.state === 'held' && r.unclear).reduce((n, r) => n + r.n, 0);
  // The same counts for each city, by the city of the source.
  const cityOf = (sourceId) => SOURCE_BY_ID.get(sourceId)?.city ?? null;
  const cities = {};
  for (const area of AREA_LIST) {
    const mine = (rows) => rows.filter((r) => cityOf(r.source_id) === area.key);
    const cityRuns = mine(runs);
    const cityStaging = mine(staging);
    if (cityRuns.length === 0 && cityStaging.length === 0) continue;
    const cityRecords = {};
    for (const r of cityStaging) cityRecords[r.state] = (cityRecords[r.state] ?? 0) + r.n;
    cities[area.key] = {
      name: area.name,
      sources_read: cityRuns.length,
      sources_passed: cityRuns.filter((r) => r.result === 'passed').length,
      items_seen: cityRuns.reduce((n, r) => n + r.item_count, 0),
      records: cityRecords,
      outside_area: cityStaging.filter((r) => r.outside).reduce((n, r) => n + r.n, 0),
    };
  }
  const data = {
    day,
    sources_read: runs.length,
    sources_passed: passed.length,
    items_seen: runs.reduce((n, r) => n + r.item_count, 0),
    records,
    outside_area: outside,
    unclear,
    cities,
    failed_jobs: failed[0]?.n ?? 0,
    held: registered.filter((s) => s.status === 'held').map((s) => s.id),
    blocked: registered.filter((s) => s.status === 'blocked').map((s) => s.id),
    used,
    caps_hit: Object.keys(CAPS).filter((k) => (used[k] ?? 0) >= CAPS[k]),
    every_days: state[0]?.every_days ?? 1,
  };
  data.line = statusLine(data);
  return data;
}

// One plain line, for the admin log's data column.
export function statusLine(d) {
  const parts = [
    `${d.day}: ${d.sources_passed} of ${d.sources_read} sources read well, ${d.items_seen} items seen`,
    `${d.records.live ?? 0} went live, ${d.records.merged ?? 0} merged, ${d.records.skipped ?? 0} skipped${d.outside_area ? ` (${d.outside_area} outside every area)` : ''}, ${d.records.held ?? 0} held${d.unclear ? ` (${d.unclear} do not say what they are)` : ''}`,
    ...Object.values(d.cities ?? {}).map((c) => `${c.name}: ${c.sources_passed} of ${c.sources_read} sources, ${c.items_seen} items, ` +
      `${c.records.live ?? 0} live, ${c.records.merged ?? 0} merged, ${c.records.skipped ?? 0} skipped${c.outside_area ? ` (${c.outside_area} outside every area)` : ''}, ${c.records.held ?? 0} held`),
    `${Math.round(d.used.neurons ?? 0)} neurons, ${Math.round((d.used.browser_ms ?? 0) / 1000)} browser seconds, ${d.used.kv_writes ?? 0} KV writes`,
  ];
  if (d.failed_jobs) parts.push(`${d.failed_jobs} jobs failed`);
  if (d.held.length) parts.push(`held: ${d.held.join(', ')}`);
  if (d.blocked.length) parts.push(`blocked: ${d.blocked.join(', ')}`);
  if (d.caps_hit.length) parts.push(`caps reached: ${d.caps_hit.join(', ')}`);
  if (d.every_days === 2) parts.push('reading every second day');
  return parts.join('; ');
}

// Writes the entry in the connector's log format (worker/src/index.js, writeLog), which the admin site lists.
export async function writeStatus(deps, data) {
  const { log, nowMs, usage } = deps;
  if (!log || !usage.has('kv_writes', 1)) return false;
  const ts = new Date(nowMs).toISOString();
  const rand = [...crypto.getRandomValues(new Uint8Array(4))].map((b) => b.toString(16).padStart(2, '0')).join('');
  await log.put(`log:${ts}:${rand}`, JSON.stringify({ ts, kind: 'collector_run', method: 'CRON', route: 'collector', data }));
  usage.add('kv_writes', 1);
  return true;
}
