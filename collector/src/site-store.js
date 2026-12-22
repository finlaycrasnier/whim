// The fetch routine's store in D1 (contract in fetch-routine.js). Each claim is one keyed write, so two jobs can never
// read one site at once: the write succeeds only when the site's next request time has passed.
import { REFUSALS_IN_A_ROW, SEED_BLOCKED } from './fetch-rules.js';
import { BOOK, gapOf } from './jobs.js';

// The prefix of a site's turn row (takeTurn).
export const WAIT = 'wait:';
// The prefix of the row that counts a site's refusals in a row (refuseSite), in slow_count. The site's own slow_count
// counts its 429 and 503 answers.
export const REFUSED = 'refused:';

export function siteStore(db) {
  return {
    async claimSite(site, nowMs, leaseMs) {
      if (Object.prototype.hasOwnProperty.call(SEED_BLOCKED, site)) return { ok: false, blocked: SEED_BLOCKED[site] };
      const won = await db.all(
        `INSERT INTO collector_sites (site, next_at) VALUES (?1, ?2 + ?3)
         ON CONFLICT (site) DO UPDATE SET next_at = ?2 + ?3
         WHERE collector_sites.next_at <= ?2 AND collector_sites.rest_until <= ?2 AND collector_sites.blocked_reason IS NULL
         RETURNING next_at`,
        site, nowMs, leaseMs,
      );
      if (won.length) return { ok: true };
      const row = await db.first('SELECT next_at, rest_until, blocked_reason FROM collector_sites WHERE site = ?1', site);
      if (!row) return { ok: false, readyAt: nowMs + 1000, blocked: null };
      return { ok: false, readyAt: Math.max(row.next_at, row.rest_until), blocked: row.blocked_reason, resting: row.rest_until > nowMs };
    },
    async releaseSite(site, nextAt) {
      await db.run('UPDATE collector_sites SET next_at = ?2 WHERE site = ?1', site, nextAt);
    },
    async slowSite(site) {
      const row = await db.first('UPDATE collector_sites SET slow_count = slow_count + 1 WHERE site = ?1 RETURNING slow_count', site);
      return row ? row.slow_count : 1;
    },
    async restSite(site, until) {
      await db.run('UPDATE collector_sites SET rest_until = max(rest_until, ?2), slow_count = 0 WHERE site = ?1', site, until);
    },
    async blockSite(site, why, nowMs) {
      await db.run(
        `INSERT INTO collector_sites (site, blocked_reason, blocked_at) VALUES (?1, ?2, ?3)
         ON CONFLICT (site) DO UPDATE SET blocked_reason = ?2, blocked_at = ?3`,
        site, why, nowMs,
      );
    },
    async refuseSite(site) {
      const row = await db.first(
        `INSERT INTO collector_sites (site, slow_count) VALUES (?1, 1)
         ON CONFLICT (site) DO UPDATE SET slow_count = CASE WHEN slow_count >= ?2 THEN 1 ELSE slow_count + 1 END RETURNING slow_count`,
        REFUSED + site, REFUSALS_IN_A_ROW,
      );
      return row ? row.slow_count : 1;
    },
    async okSite(site, { page = true } = {}) {
      await db.run('UPDATE collector_sites SET slow_count = 0 WHERE site IN (?1, ?2) AND slow_count > 0', site, page ? REFUSED + site : site);
    },
    queriesLeft: () => db.queriesLeft(),
    async readRobots(origin) {
      const row = await db.first('SELECT status, body, fetched_at FROM collector_robots WHERE origin = ?1', origin);
      return row ? { status: row.status, body: row.body, fetchedAt: row.fetched_at } : null;
    },
    async saveRobots(origin, status, body, fetchedAt) {
      await db.run(
        `INSERT INTO collector_robots (origin, status, body, fetched_at) VALUES (?1, ?2, ?3, ?4)
         ON CONFLICT (origin) DO UPDATE SET status = ?2, body = ?3, fetched_at = ?4`,
        origin, status, body, fetchedAt,
      );
    },
    // The gap between two jobs to the site goes in its booking row (jobs.js bookSlots), as slow_count.
    async notePause(site, pauseMs) {
      await db.run(
        `INSERT INTO collector_sites (site, slow_count) VALUES (?1, ?2) ON CONFLICT (site) DO UPDATE SET slow_count = ?2`,
        BOOK + site, gapOf(pauseMs),
      );
    },
    // A slow request widens that gap until robots.txt is next read (notePause above), never narrows it.
    async noteSlow(site, busyMs) {
      await db.run(
        `INSERT INTO collector_sites (site, slow_count) VALUES (?1, ?2) ON CONFLICT (site) DO UPDATE SET slow_count = ?2 WHERE slow_count < ?2`,
        BOOK + site, gapOf(busyMs),
      );
    },
    // The turn to wait for the site inside the consumer (fetch-routine.js waitForSite) lives in a row named
    // wait:<site>, whose next_at is the end of the turn. The fetch routine's claims and the bookings never read it.
    async takeTurn(site, nowMs, leaseMs) {
      const won = await db.all(
        `INSERT INTO collector_sites (site, next_at) VALUES (?1, ?2 + ?3)
         ON CONFLICT (site) DO UPDATE SET next_at = ?2 + ?3 WHERE collector_sites.next_at <= ?2
         RETURNING next_at`,
        WAIT + site, nowMs, leaseMs,
      );
      return won.length > 0;
    },
    async dropTurn(site) {
      await db.run('UPDATE collector_sites SET next_at = 0 WHERE site = ?1', WAIT + site);
    },
  };
}
