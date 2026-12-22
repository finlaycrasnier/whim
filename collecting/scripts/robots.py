#!/usr/bin/env python3
"""A robots.txt reader that follows RFC 9309. fetch.py uses it for every page.

  python3 <repo>/collecting/scripts/robots.py <saved robots.txt> <path>...

The command line form checks paths against a saved robots.txt and prints allowed or forbidden for each.

How it reads a file:
- It reads at most the first 500 KiB. A line cut by that limit is dropped.
- A comment starts at "#". Lines it does not know are ignored.
- A group is one or more User-agent lines and the rules after them. The groups that name our product
  token (activity-collector, any case) apply, merged into one. When none names it, the "*" groups apply.
- The rule with the longest path pattern wins. Allow wins a tie. "*" matches any run of characters,
  and a "$" at the end anchors the end of the path. An empty Disallow allows everything.
- /robots.txt itself is always allowed.
- Paths and patterns are compared after the same percent-encoding clean-up (RFC 9309 section 2.2.2).
- Crawl-delay of the chosen groups is returned when it is a number. When merged groups give several, the
  largest one counts.
"""
import re
import sys

TOKEN = 'activity-collector'
LIMIT = 500 * 1024
UNRESERVED = set('ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-._~')
_ESCAPE = re.compile(r'%([0-9A-Fa-f]{2})')


def normalise(path):
    """Puts a path or a pattern in one percent-encoded form, so the two compare as equal octets.
    An escape of an unreserved character is decoded. Other escapes get upper-case hex digits.
    A character outside printable ASCII is encoded as UTF-8 octets."""
    def unescape(m):
        ch = chr(int(m.group(1), 16))
        return ch if ch in UNRESERVED else '%' + m.group(1).upper()
    path = _ESCAPE.sub(unescape, path)
    out = []
    for ch in path:
        if 0x21 <= ord(ch) <= 0x7e:
            out.append(ch)
        else:
            out.extend('%%%02X' % b for b in ch.encode('utf-8'))
    return ''.join(out)


def matches(pattern, path):
    """True when the pattern matches the path from its start. "*" matches any run, a final "$" anchors the end."""
    anchored = pattern.endswith('$')
    if anchored:
        pattern = pattern[:-1]
    parts = pattern.split('*')
    if not path.startswith(parts[0]):
        return False
    pos = len(parts[0])
    if len(parts) == 1:
        return pos == len(path) if anchored else True
    for part in parts[1:-1]:
        found = path.find(part, pos)
        if found < 0:
            return False
        pos = found + len(part)
    last = parts[-1]
    if anchored:
        return len(path) - len(last) >= pos and path.endswith(last)
    return path.find(last, pos) >= 0


def product(value):
    """The product token on a User-agent line, in lower case. "*" stays "*"."""
    value = value.strip().lower()
    if value.startswith('*'):
        return '*'
    m = re.match(r'[a-z_-]+', value)
    return m.group(0) if m else ''


class Robots:
    """The rules that apply to one agent, read from one robots.txt."""

    def __init__(self, rules, crawl_delay):
        self.rules = rules              # list of (allow, normalised pattern)
        self.crawl_delay = crawl_delay  # seconds, or None

    def allowed(self, target):
        """target is the path, with its query after "?" when there is one."""
        target = normalise(target or '/')
        if target == '/robots.txt' or target.startswith('/robots.txt?'):
            return True
        best = None  # (pattern length, allow)
        for allow, pattern in self.rules:
            if matches(pattern, target):
                key = (len(pattern), allow)
                if best is None or key > best:
                    best = key
        return True if best is None else best[1]


def parse(data, agent=TOKEN):
    """Reads robots.txt text or bytes and returns the Robots for agent."""
    if isinstance(data, str):
        data = data.encode('utf-8', errors='replace')
    if len(data) > LIMIT:
        data = data[:LIMIT]
        cut = data.rfind(b'\n')
        data = data[:cut + 1] if cut >= 0 else b''
    text = data.decode('utf-8', errors='replace')
    if text.startswith('﻿'):
        text = text[1:]

    groups = []          # each is [agents, rules, delays]
    current = None
    in_agents = False    # True while the lines read so far in this group are User-agent lines
    for line in text.splitlines():
        line = line.split('#', 1)[0].strip()
        if ':' not in line:
            continue
        key, value = line.split(':', 1)
        key = key.strip().lower()
        value = value.strip()
        if key == 'user-agent':
            if current is None or not in_agents:
                current = [set(), [], []]
                groups.append(current)
            current[0].add(product(value))
            in_agents = True
        elif key in ('allow', 'disallow'):
            in_agents = False
            if current is None or not value:
                continue     # a rule before any group, or an empty rule: no effect
            if not value.startswith(('/', '*')):
                value = '/' + value
            current[1].append((key == 'allow', normalise(value)))
        elif key == 'crawl-delay':
            in_agents = False
            if current is None:
                continue
            try:
                delay = float(value)
            except ValueError:
                continue
            if delay >= 0 and delay == delay and delay != float('inf'):
                current[2].append(delay)

    agent = agent.lower()
    chosen = [g for g in groups if agent in g[0]] or [g for g in groups if '*' in g[0]]
    rules = [r for g in chosen for r in g[1]]
    delays = [d for g in chosen for d in g[2]]
    return Robots(rules, max(delays) if delays else None)


def read(path, agent=TOKEN):
    """Reads a saved robots.txt. Only the first 500 KiB is read."""
    with open(path, 'rb') as f:
        return parse(f.read(LIMIT + 1), agent)


def main(argv):
    if len(argv) < 3:
        print(__doc__)
        return 2
    try:
        robots = read(argv[1])
    except OSError as e:
        print('no input: %s' % e)
        return 1
    for target in argv[2:]:
        print('%s %s' % ('allowed  ' if robots.allowed(target) else 'forbidden', target))
    if robots.crawl_delay is not None:
        print('crawl-delay %g seconds' % robots.crawl_delay)
    return 0


if __name__ == '__main__':
    sys.exit(main(sys.argv))
