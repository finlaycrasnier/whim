// A thin wrapper round the D1 binding that counts the rows each query reads and writes, so the collector can stop at
// its own daily caps (usage.js). D1 reports rows_read and rows_written on every result. A stand-in without them (the
// tests' FakeD1) reports changes, which counts as rows written.
//
// Also counts the queries of one invocation: D1 allows 50 on the free plan, so a step checks queriesLeft() before
// work that needs several.

export const QUERY_LIMIT = 50;
// Queries kept back for the end of an invocation: the usage write and the job's own end.
const RESERVE = 4;

export class Db {
  constructor(d1) {
    this.d1 = d1;
    this.rowsRead = 0;
    this.rowsWritten = 0;
    this.queries = 0;
  }

  count(result) {
    const meta = result?.meta ?? {};
    this.rowsRead += Number.isFinite(meta.rows_read) ? meta.rows_read : 0;
    this.rowsWritten += Number.isFinite(meta.rows_written) ? meta.rows_written : Number.isFinite(meta.changes) ? meta.changes : 0;
    return result;
  }

  queriesLeft() {
    return QUERY_LIMIT - RESERVE - this.queries;
  }

  stmt(sql, params) {
    return this.d1.prepare(sql).bind(...params.map((v) => (v === undefined ? null : typeof v === 'boolean' ? (v ? 1 : 0) : v)));
  }

  async all(sql, ...params) {
    this.queries += 1;
    return this.count(await this.stmt(sql, params).all()).results ?? [];
  }

  async first(sql, ...params) {
    return (await this.all(sql, ...params))[0] ?? null;
  }

  async run(sql, ...params) {
    this.queries += 1;
    return this.count(await this.stmt(sql, params).run());
  }

  // statements: [[sql, ...params], ...]. One round trip; it succeeds or fails as a whole.
  async batch(statements) {
    if (statements.length === 0) return [];
    this.queries += statements.length;
    const results = await this.d1.batch(statements.map(([sql, ...params]) => this.stmt(sql, params)));
    for (const r of results) this.count(r);
    return results.map((r) => r.results ?? []);
  }

  // Like batch, and returns the number of rows each statement changed, so a count needs no rows sent back.
  async batchCount(statements) {
    if (statements.length === 0) return [];
    this.queries += statements.length;
    const results = await this.d1.batch(statements.map(([sql, ...params]) => this.stmt(sql, params)));
    for (const r of results) this.count(r);
    return results.map((r) => (Number.isFinite(r.meta?.changes) ? r.meta.changes : 0));
  }
}
