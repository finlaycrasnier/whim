// D1's daily limit of rows written for the whole account (worker/src/d1-limits.js). The collector's own cap
// (usage.js, d1_rows_written 45,000) keeps its share small, but the connector and the loads write too. Once the
// account is over the limit every write throws until 00:00 UTC. The collector then stops the run early, and the jobs
// wait in D1 for a later run, as they do at its own caps.
import { isWriteLimitError } from '../../worker/src/d1-limits.js';

export { isWriteLimitError };

// The reason a run stopped, for the status line and the job results.
export const WRITE_LIMIT_WHY = "the Cloudflare account reached D1's daily limit of 100,000 rows written; writes start again at 00:00 UTC";

// Writes what the run used (usage.flush). Returns false, and writes nothing, when D1 refuses the write for its daily
// limit: the counts of that run are lost. Any other fault still throws.
export async function flushUsage(usage, db) {
  try {
    await usage.flush(db);
    return true;
  } catch (err) {
    if (!isWriteLimitError(err)) throw err;
    return false;
  }
}
