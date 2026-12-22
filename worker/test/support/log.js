// The tool-call log entries that carry ms, the duration of the call in whole milliseconds (mcp.js, callTool). The
// value changes from run to run, so the test logs check it here and leave it out of what each test compares.
import assert from 'node:assert/strict';

export const TIMED_KINDS = Object.freeze(['view', 'person_data', 'reply', 'feedback', 'report', 'details']);

// A log entry without its ms, after checking that a timed entry has one and that it is a whole number from 0.
export function withoutMs(entry) {
  if (!entry || !entry.data || !TIMED_KINDS.includes(entry.kind)) return entry;
  const { ms, ...data } = entry.data;
  assert.ok(Number.isInteger(ms) && ms >= 0, `${entry.kind} log entry has ms as a whole number: ${ms}`);
  return { ...entry, data };
}
