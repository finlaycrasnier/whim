// A robots.txt reader that follows RFC 9309, ported line for line from collecting/scripts/robots.py so the
// automatic collector reads robots.txt exactly as the hand run did.
//
// - It reads at most the first 500 KiB. A line cut by that limit is dropped.
// - A comment starts at "#". Lines it does not know are ignored.
// - A group is one or more User-agent lines and the rules after them. The groups that name our product token
//   (activity-collector, any case) apply, merged into one. When none names it, the "*" groups apply.
// - The rule with the longest path pattern wins. Allow wins a tie. "*" matches any run of characters, and a "$" at
//   the end anchors the end of the path. An empty Disallow allows everything.
// - /robots.txt itself is always allowed.
// - Paths and patterns are compared after the same percent-encoding clean-up (RFC 9309 section 2.2.2).
// - Crawl-delay of the chosen groups is returned when it is a number. When merged groups give several, the largest
//   one counts.

export const TOKEN = 'activity-collector';
export const LIMIT = 500 * 1024;
const UNRESERVED = /^[A-Za-z0-9\-._~]$/;

const encoder = new TextEncoder();

// Puts a path or a pattern in one percent-encoded form, so the two compare as equal octets. An escape of an
// unreserved character is decoded. Other escapes get upper-case hex digits. A character outside printable ASCII is
// encoded as UTF-8 octets.
export function normalise(path) {
  const unescaped = path.replace(/%([0-9A-Fa-f]{2})/g, (m, hex) => {
    const ch = String.fromCharCode(parseInt(hex, 16));
    return UNRESERVED.test(ch) ? ch : `%${hex.toUpperCase()}`;
  });
  let out = '';
  for (const ch of unescaped) {
    const code = ch.codePointAt(0);
    if (code >= 0x21 && code <= 0x7e) out += ch;
    else for (const b of encoder.encode(ch)) out += `%${b.toString(16).toUpperCase().padStart(2, '0')}`;
  }
  return out;
}

// True when the pattern matches the path from its start. "*" matches any run, a final "$" anchors the end.
export function matches(pattern, path) {
  const anchored = pattern.endsWith('$');
  if (anchored) pattern = pattern.slice(0, -1);
  const parts = pattern.split('*');
  if (!path.startsWith(parts[0])) return false;
  let pos = parts[0].length;
  if (parts.length === 1) return anchored ? pos === path.length : true;
  for (const part of parts.slice(1, -1)) {
    const found = path.indexOf(part, pos);
    if (found < 0) return false;
    pos = found + part.length;
  }
  const last = parts[parts.length - 1];
  if (anchored) return path.length - last.length >= pos && path.endsWith(last);
  return path.indexOf(last, pos) >= 0;
}

// The product token on a User-agent line, in lower case. "*" stays "*".
function product(value) {
  const v = value.trim().toLowerCase();
  if (v.startsWith('*')) return '*';
  const m = /^[a-z_-]+/.exec(v);
  return m ? m[0] : '';
}

export class Robots {
  constructor(rules, crawlDelay) {
    this.rules = rules; // [allow, normalised pattern]
    this.crawlDelay = crawlDelay; // seconds, or null
  }

  // target is the path, with its query after "?" when there is one.
  allowed(target) {
    const t = normalise(target || '/');
    if (t === '/robots.txt' || t.startsWith('/robots.txt?')) return true;
    let best = null; // [pattern length, allow]
    for (const [allow, pattern] of this.rules) {
      if (!matches(pattern, t)) continue;
      if (best === null || pattern.length > best[0] || (pattern.length === best[0] && allow && !best[1])) best = [pattern.length, allow];
    }
    return best === null ? true : best[1];
  }
}

// Reads robots.txt text and returns the Robots for agent.
export function parseRobots(data, agent = TOKEN) {
  let bytes = typeof data === 'string' ? encoder.encode(data) : data;
  if (bytes.length > LIMIT) {
    bytes = bytes.subarray(0, LIMIT);
    const cut = bytes.lastIndexOf(0x0a);
    bytes = cut >= 0 ? bytes.subarray(0, cut + 1) : new Uint8Array(0);
  }
  let text = new TextDecoder('utf-8', { fatal: false }).decode(bytes);
  if (text.startsWith('﻿')) text = text.slice(1);

  const groups = []; // [agents Set, rules, delays]
  let current = null;
  let inAgents = false;
  for (const raw of text.split(/\r\n|\r|\n/)) {
    const line = raw.split('#', 1)[0].trim();
    const colon = line.indexOf(':');
    if (colon < 0) continue;
    const key = line.slice(0, colon).trim().toLowerCase();
    let value = line.slice(colon + 1).trim();
    if (key === 'user-agent') {
      if (current === null || !inAgents) {
        current = [new Set(), [], []];
        groups.push(current);
      }
      current[0].add(product(value));
      inAgents = true;
    } else if (key === 'allow' || key === 'disallow') {
      inAgents = false;
      if (current === null || !value) continue; // a rule before any group, or an empty rule: no effect
      if (!value.startsWith('/') && !value.startsWith('*')) value = `/${value}`;
      current[1].push([key === 'allow', normalise(value)]);
    } else if (key === 'crawl-delay') {
      inAgents = false;
      if (current === null) continue;
      if (!/^[+-]?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/i.test(value)) continue;
      const delay = Number(value);
      if (Number.isFinite(delay) && delay >= 0) current[2].push(delay);
    }
  }
  const a = agent.toLowerCase();
  let chosen = groups.filter((g) => g[0].has(a));
  if (chosen.length === 0) chosen = groups.filter((g) => g[0].has('*'));
  const rules = chosen.flatMap((g) => g[1]);
  const delays = chosen.flatMap((g) => g[2]);
  return new Robots(rules, delays.length ? Math.max(...delays) : null);
}
