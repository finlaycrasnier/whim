// The collector's daily caps, each below a free limit (collector plan, section 5, and the appendix of limits). The
// free allowances reset at 00:00 UTC, so the counters are kept per UTC day. When a cap is reached the day's work of
// that kind stops, and the jobs wait in D1 for the next day. Freshness gives; nothing ever bills.
//
//   counter          cap          free limit
//   neurons          8,000        10,000 a day (Workers AI)
//   browser_ms       8 minutes    10 minutes a day (Browser Rendering)
//   d1_rows_written  45,000       100,000 a day, shared with the connector
//   d1_rows_read     1,000,000    5,000,000 a day, shared with the connector
//   queue_ops        6,000        10,000 a day (three a message)
//   kv_writes        100          1,000 a day, shared with the connector (its sign-in tokens and log); about 45
//                                 card writes a day fit, and card screenshots past the cap wait for the next day
//   kv_deletes       900          1,000 a day
//   requests         20,000       100,000 Worker requests a day; counts the pages the collector reads

export const CAPS = Object.freeze({
  neurons: 8000,
  browser_ms: 8 * 60 * 1000,
  d1_rows_written: 45000,
  d1_rows_read: 1000000,
  queue_ops: 6000,
  kv_writes: 100,
  kv_deletes: 900,
  requests: 20000,
});

// Browser time kept for the browser reads of sites, which come before card upgrades (collector plan, section 1).
export const BROWSER_READ_RESERVE_MS = 2 * 60 * 1000;
// Queue operations per message: a write, a read and a delete (an assumption in the plan's appendix).
export const OPS_PER_MESSAGE = 3;

export const utcDay = (ms) => new Date(ms).toISOString().slice(0, 10);

export class Usage {
  constructor(day, used = {}) {
    this.day = day;
    this.used = Object.fromEntries(Object.keys(CAPS).map((k) => [k, Number(used[k] ?? 0)]));
    this.added = Object.fromEntries(Object.keys(CAPS).map((k) => [k, 0]));
  }

  static async load(db, nowMs) {
    const day = utcDay(nowMs);
    const rows = await db.all('SELECT counter, used FROM collector_usage WHERE day = ?1', day);
    return new Usage(day, Object.fromEntries(rows.map((r) => [r.counter, r.used])));
  }

  total(counter) {
    return this.used[counter] + this.added[counter];
  }

  left(counter) {
    return CAPS[counter] - this.total(counter);
  }

  // True when amount more stays within the cap.
  has(counter, amount = 1) {
    return this.total(counter) + amount <= CAPS[counter];
  }

  add(counter, amount) {
    if (!Number.isFinite(amount) || amount <= 0) return;
    this.added[counter] += amount;
  }

  // The first counter at or over its cap, or null. A hit D1 cap stops all work: the connector shares the database.
  stopped() {
    for (const k of ['d1_rows_written', 'd1_rows_read', 'queue_ops']) if (this.total(k) >= CAPS[k]) return k;
    return null;
  }

  // Writes what this invocation added, as one keyed statement that adds to the day's totals. The D1 rows the
  // invocation used come from the Db wrapper, counted here before the write. The rows this statement writes itself are
  // added to what it stores: one for each counter, and one more (the key's index entry) for a counter with no row yet
  // today. A counter has a row exactly when something was used of it, so no extra read or write is needed. Two
  // invocations that both start a counter's row count one row too many, which errs towards the cap.
  async flush(db) {
    this.add('d1_rows_written', db.rowsWritten);
    this.add('d1_rows_read', db.rowsRead);
    db.rowsWritten = 0;
    db.rowsRead = 0;
    const rows = Object.entries(this.added).filter(([, v]) => v > 0).map(([counter, used]) => ({ counter, used }));
    if (rows.length === 0) return;
    let own = rows.find((r) => r.counter === 'd1_rows_written');
    if (!own) rows.push((own = { counter: 'd1_rows_written', used: 0 }));
    own.used += rows.reduce((n, r) => n + (this.used[r.counter] > 0 ? 1 : 2), 0);
    await db.run(
      `INSERT INTO collector_usage (day, counter, used)
       SELECT ?1, json_extract(value, '$.counter'), json_extract(value, '$.used') FROM json_each(?2)
       WHERE true
       ON CONFLICT (day, counter) DO UPDATE SET used = used + excluded.used`,
      this.day,
      JSON.stringify(rows),
    );
    // What the wrapper counted for the statement above is in the stored figures already.
    db.rowsWritten = 0;
    db.rowsRead = 0;
    for (const { counter, used } of rows) {
      this.used[counter] += used;
      this.added[counter] = 0;
    }
  }
}
