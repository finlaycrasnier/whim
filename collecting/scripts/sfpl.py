#!/usr/bin/env python3
"""San Francisco Public Library events, read from the list pages at sfpl.org/events. The site has no feed.

  python3 <repo>/collecting/scripts/sfpl.py parse <saved page>...
  python3 <repo>/collecting/scripts/sfpl.py collect
  python3 <repo>/collecting/scripts/sfpl.py compare [--records <path>]

Run it from the working folder.

parse    reads saved list pages and writes work/sfpl/items.json: one item per event, with the page it
         came from and the exact datetime="..." text as its quote. A block with no time tag, no
         datetime, a start that is not an ISO date-time with an offset, or no title is skipped and
         counted. Nothing is filled in. A link seen on an earlier page is dropped and counted.
collect  fetches https://sfpl.org/events?page=N into raw/sfpl/page-N.html for N from 0, through
         fetch.py only. It stops at a page with no event block, at a page with no new event, when
         fetch.py exits non-zero (it then exits with the same code), or after 150 pages. Then it runs
         parse on the pages it saved.
compare  compares work/sfpl/items.json with the stored records (default:
         planning/data/sf-collected-records.json in this repo) and writes work/sfpl/compare.json.
"""
import json
import os
import re
import subprocess
import sys
from datetime import datetime
from html.parser import HTMLParser

WORK = os.getcwd()  # the working folder
SCRIPTS = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, SCRIPTS)
import cities  # noqa: E402
RECORDS = os.path.join(os.path.dirname(os.path.dirname(SCRIPTS)), 'planning', 'data', 'sf-collected-records.json')
SITE = 'https://sfpl.org'
LIST_URL = SITE + '/events?page=%d'
MAX_PAGES = 150
EXAMPLES = 20
ITEMS = os.path.join('work', 'sfpl', 'items.json')
COMPARE = os.path.join('work', 'sfpl', 'compare.json')

# An event block starts here. Each block also holds a nested <article> for its image, so a match up
# to the next </article> ends too early. The page is split at each start instead.
START = re.compile(r'<article\b[^>]*?\babout="(/events/[^"]+)"')
ARTICLE_TAG = re.compile(r'<(/?)article\b[^>]*>', re.I)
TIME_TAG = re.compile(r'<time\b[^>]*>', re.I)
DATETIME = re.compile(r'\bdatetime=("([^"]*)"|\'([^\']*)\')', re.I)
ISO = re.compile(r'\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})')


def usage():
    print(__doc__)
    return 2


def instant(text):
    """The moment an ISO date-time with an offset names, or None."""
    if not isinstance(text, str) or not ISO.fullmatch(text):
        return None
    try:
        value = datetime.fromisoformat(text.replace('Z', '+00:00'))
    except ValueError:
        return None
    return value if value.tzinfo is not None else None


def squash(text):
    return re.sub(r'\s+', ' ', text or '').strip()


def blocks(page):
    """Yields (about path, block text) for each event block. A block runs to the next block's start.
    The last block ends where its own <article> closes, counting the nested ones."""
    starts = list(START.finditer(page))
    for i, m in enumerate(starts):
        end = starts[i + 1].start() if i + 1 < len(starts) else len(page)
        text = page[m.start():end]
        if i + 1 == len(starts):
            depth = 0
            for tag in ARTICLE_TAG.finditer(text):
                depth += -1 if tag.group(1) else 1
                if depth == 0:
                    text = text[:tag.end()]
                    break
        yield m.group(1), text


class Fields(HTMLParser):
    """Reads the title, audiences, topics, branch and Quick View id from one event block."""

    def __init__(self):
        HTMLParser.__init__(self, convert_charrefs=True)
        self.divs = []          # class of each open <div>
        self.title = None
        self.audiences, self.topics = [], []
        self.branch_path = self.branch_name = self.quickview_id = None
        self._title = self._link = self._short = None
        self._kind = None

    def inside(self, name):
        return any(name in c for c in self.divs)

    def handle_starttag(self, tag, attrs):
        attrs = dict(attrs)
        cls = attrs.get('class') or ''
        if tag == 'div':
            self.divs.append(cls)
            about = attrs.get('about') or ''
            if (about.startswith('/locations/') and self.branch_path is None
                    and self.inside('field--name-field-event-location')):
                self.branch_path = about
            if 'field--name-field-short-name' in cls and self.inside('field--name-field-event-location') \
                    and self.branch_name is None:
                self._short = []
        elif tag == 'h2' and 'event__title' in cls.split() and self.title is None:
            self._title = []
        elif tag == 'a':
            m = re.fullmatch(r'/quickview/(\d+)', attrs.get('href') or '')
            if m and self.quickview_id is None:
                self.quickview_id = m.group(1)
            if self.inside('field--name-field-event-audience'):
                self._link, self._kind = [], self.audiences
            elif self.inside('field--name-field-event-topic'):
                self._link, self._kind = [], self.topics

    def handle_endtag(self, tag):
        if tag == 'div' and self.divs:
            cls = self.divs.pop()
            if 'field--name-field-short-name' in cls and self._short is not None:
                self.branch_name = squash(''.join(self._short)) or None
                self._short = None
        elif tag == 'h2' and self._title is not None:
            self.title = squash(''.join(self._title))
            self._title = None
        elif tag == 'a' and self._link is not None:
            label = squash(''.join(self._link))
            if label:
                self._kind.append(label)
            self._link = self._kind = None

    def handle_data(self, data):
        for part in (self._title, self._link, self._short):
            if part is not None:
                part.append(data)


def read_block(about, text, page_name):
    """Returns (item, None) or (None, reason)."""
    tag = TIME_TAG.search(text)
    if not tag:
        return None, 'no time tag'
    attr = DATETIME.search(tag.group(0))
    if not attr:
        return None, 'time tag has no datetime'
    value = attr.group(2) if attr.group(2) is not None else attr.group(3)
    start, _, end = value.partition('/')
    if instant(start) is None:
        return None, 'start is not an ISO date-time with an offset: %r' % start
    fields = Fields()
    fields.feed(text)
    fields.close()
    if not fields.title:
        return None, 'no title'
    return {
        'link': SITE + about,
        'title': fields.title,
        'start': start,
        'end': end or None,
        'branch_path': fields.branch_path,
        'branch_name': fields.branch_name,
        'audiences': fields.audiences,
        'topics': fields.topics,
        'quickview_id': fields.quickview_id,
        'page': page_name,
        'quote': attr.group(0),
    }, None


def page_name(path):
    full = os.path.abspath(path)
    rel = os.path.relpath(full, WORK)
    return full if rel.startswith('..') else rel


def parse(paths):
    missing = [p for p in paths if not os.path.isfile(p)]
    if missing:
        print('no input: %s not found' % ', '.join(missing))
        return 1
    items, skipped, dupes, odd_ends = [], [], [], []
    seen = {}
    n_blocks = 0
    for path in paths:
        name = page_name(path)
        with open(path, encoding='utf-8', errors='replace') as f:
            page = f.read()
        for about, text in blocks(page):
            n_blocks += 1
            item, reason = read_block(about, text, name)
            if item is None:
                skipped.append({'page': name, 'link': SITE + about, 'reason': reason})
                continue
            if item['end'] is not None and instant(item['end']) is None:
                odd_ends.append(item['link'])
            first = seen.get(item['link'])
            if first is not None:
                dupes.append({'link': item['link'], 'kept_from': first['page'], 'dropped_from': name,
                              'differs': (first['start'], first['title']) != (item['start'], item['title'])})
                continue
            seen[item['link']] = item
            items.append(item)
    os.makedirs(os.path.dirname(ITEMS), exist_ok=True)
    with open(ITEMS, 'w', encoding='utf-8') as f:
        json.dump({'pages': [page_name(p) for p in paths], 'items': items, 'skipped': skipped,
                   'duplicates': dupes}, f, ensure_ascii=False, indent=1)
    print('pages read: %d' % len(paths))
    print('event blocks: %d' % n_blocks)
    print('items kept: %d' % len(items))
    print('items skipped: %d' % len(skipped))
    for s in skipped:
        print('  %s: %s (%s)' % (s['reason'], s['link'], s['page']))
    print('duplicate links removed: %d (%d differ in start or title)'
          % (len(dupes), sum(1 for d in dupes if d['differs'])))
    if odd_ends:
        print('items whose end is not an ISO date-time with an offset (kept as given): %d' % len(odd_ends))
    print('written %s' % ITEMS)
    return 0


def collect():
    fetch = os.path.join(SCRIPTS, 'fetch.py')
    saved, seen = [], set()
    code = 0
    for n in range(MAX_PAGES):
        url, out = LIST_URL % n, os.path.join('raw', 'sfpl', 'page-%d.html' % n)
        r = subprocess.run([sys.executable, fetch, url, '--out', out], capture_output=True, text=True)
        message = r.stdout.strip() or r.stderr.strip()[-500:] or 'no message'
        print('page %d: %s' % (n, message))
        if r.returncode != 0:
            print('fetch.py exited with %d. Collecting stops at page %d.' % (r.returncode, n))
            code = r.returncode
            break
        saved.append(out)
        with open(out, encoding='utf-8', errors='replace') as f:
            links = {about for about, _ in blocks(f.read())}
        if not links:
            print('page %d holds no event block. Collecting is done.' % n)
            break
        if not links - seen:
            print('page %d holds no event that an earlier page did not. Collecting stops.' % n)
            break
        seen |= links
    else:
        print('stopped at the limit of %d pages' % MAX_PAGES)
    if not saved:
        print('no page saved, so nothing to parse')
        return code
    parse(saved)
    return code


def fold(text):
    return squash(text).casefold()


LABEL = re.compile(r'[^:]{1,40}:\s+')
CANCELED = ('canceled:', 'cancelled:')


def title_forms(title):
    """The folded title, then the title with each leading label such as "Activity: " removed in turn.
    The list puts a label before most titles. The stored records mostly hold the title without it."""
    forms = [fold(title)]
    rest = squash(title)
    while True:
        m = LABEL.match(rest)
        if not m or m.end() == len(rest):
            return forms
        rest = rest[m.end():]
        forms.append(fold(rest))


def link_key(link):
    link = (link or '').split('#', 1)[0].rstrip('/')
    return link.lower() if link.lower().startswith(SITE) else link


def same_moment(a, b):
    if a is None or b is None:
        return a is None and b is None
    x, y = instant(a), instant(b)
    return x == y if x is not None and y is not None else a == b


def load_records(path):
    with open(path, encoding='utf-8') as f:
        doc = json.load(f)
    if isinstance(doc, dict) and isinstance(doc.get('records'), list):
        return doc['records']
    if isinstance(doc, dict):
        return [r for r in doc.values() if isinstance(r, dict)]
    return [r for r in doc if isinstance(r, dict)]


def compare(records_path):
    for path in (ITEMS, records_path):
        if not os.path.isfile(path):
            print('no input: %s not found' % path)
            return 1
    with open(ITEMS, encoding='utf-8') as f:
        items = json.load(f)['items']
    stored = [r for r in load_records(records_path)
              if isinstance(r.get('link'), str) and r['link'].startswith(SITE + '/events/')]
    by_link = {link_key(i['link']): i for i in items}
    starts = [instant(i['start']) for i in items]
    earliest = min(starts) if starts else None
    latest = max(starts) if starts else None
    stored_starts = []

    matched, start_ok, end_ok, title_ok, label_ok = 0, 0, 0, 0, 0
    diffs = {'start not among stored sessions': [], 'end differs': [], 'title differs': [],
             'canceled on the list, not in the stored record': []}
    before, after, other = [], [], []
    stored_links = set()
    for r in stored:
        stored_links.add(link_key(r['link']))
        sessions = [s for s in ((r.get('time') or {}).get('sessions') or []) if isinstance(s, dict)]
        moments = [m for m in (instant(s.get('start')) for s in sessions) if m is not None]
        stored_starts.extend(moments)
        item = by_link.get(link_key(r['link']))
        if item is None:
            entry = {'link': r['link'], 'title': r.get('title'), 'starts': [s.get('start') for s in sessions]}
            if earliest is not None and moments and max(moments) < earliest:
                before.append(entry)
            elif latest is not None and moments and min(moments) > latest:
                after.append(entry)
            else:
                other.append(entry)
            continue
        matched += 1
        session = next((s for s in sessions if same_moment(s.get('start'), item['start'])), None)
        if session is None:
            diffs['start not among stored sessions'].append(
                {'link': item['link'], 'list_start': item['start'], 'stored_starts': [s.get('start') for s in sessions]})
        else:
            start_ok += 1
            if same_moment(session.get('end'), item['end']):
                end_ok += 1
            else:
                diffs['end differs'].append({'link': item['link'], 'start': item['start'],
                                             'list_end': item['end'], 'stored_end': session.get('end')})
        if fold(r.get('title')) == fold(item['title']):
            title_ok += 1
        else:
            if fold(r.get('title')) in title_forms(item['title']):
                label_ok += 1
            else:
                diffs['title differs'].append({'link': item['link'], 'list_title': item['title'],
                                               'stored_title': r.get('title')})
        stored_status = {r.get('status')} | {s.get('status') for s in sessions}
        if fold(item['title']).startswith(CANCELED) and not stored_status & {'canceled', 'cancelled'}:
            diffs['canceled on the list, not in the stored record'].append(
                {'link': item['link'], 'list_title': item['title'], 'stored_status': r.get('status')})

    newest_stored = max(stored_starts) if stored_starts else None
    not_stored = [i for i in items if link_key(i['link']) not in stored_links]
    beyond = [i for i in not_stored if newest_stored is not None and instant(i['start']) > newest_stored]
    result = {
        'records_file': records_path,
        'stored_library_records': len(stored),
        'list_items': len(items),
        'list_earliest_start': earliest.isoformat() if earliest else None,
        'list_latest_start': latest.isoformat() if latest else None,
        'matched_by_link': matched,
        'start_among_stored_sessions': start_ok,
        'end_agrees': end_ok,
        'title_agrees': title_ok,
        'title_agrees_without_list_label': label_ok,
        'differences': diffs,
        'stored_not_on_list': {'dated_before_earliest_list_item': before,
                               'dated_after_latest_list_item': after,
                               'other': other},
        'on_list_not_stored': not_stored,
        'on_list_not_stored_after_latest_stored_session': len(beyond),
    }
    os.makedirs(os.path.dirname(COMPARE), exist_ok=True)
    with open(COMPARE, 'w', encoding='utf-8') as f:
        json.dump(result, f, ensure_ascii=False, indent=1)

    print('stored library records: %d' % len(stored))
    print('list items: %d (starts %s to %s)' % (len(items), result['list_earliest_start'], result['list_latest_start']))
    print('stored records that match an item by link: %d' % matched)
    print('  item start among the stored session starts: %d' % start_ok)
    print('  end agrees, for those starts: %d' % end_ok)
    print('  title agrees after whitespace and case folding: %d' % title_ok)
    print('  title agrees once the list label such as "Activity: " is removed: %d' % label_ok)
    for kind, rows in diffs.items():
        print('%s: %d' % (kind, len(rows)))
        for row in rows[:EXAMPLES]:
            print('  ' + json.dumps(row, ensure_ascii=False))
    print('stored but not on the list: %d' % (len(before) + len(after) + len(other)))
    print('  dated before the earliest list item: %d' % len(before))
    print('  the rest: %d (%d of them dated after the latest list item)' % (len(after) + len(other), len(after)))
    for row in (other + after)[:EXAMPLES]:
        print('  ' + json.dumps(row, ensure_ascii=False))
    print('on the list but not stored: %d (%d of them start after the latest stored session)'
          % (len(not_stored), len(beyond)))
    for i in not_stored[:EXAMPLES]:
        print('  ' + json.dumps({'link': i['link'], 'title': i['title'], 'start': i['start']}, ensure_ascii=False))
    print('written %s' % COMPARE)
    return 0


def main(argv):
    city, rest = cities.pop_city(argv[1:])  # --city <slug>: only San Francisco has a library list
    if cities.not_for_city(city, 'The library list step', 'library'):
        return 0
    argv = argv[:1] + rest
    if len(argv) < 2:
        return usage()
    mode, rest = argv[1], argv[2:]
    if mode == 'parse':
        return parse(rest) if rest else usage()
    if mode == 'collect' and not rest:
        return collect()
    if mode == 'compare':
        if not rest:
            return compare(RECORDS)
        if len(rest) == 2 and rest[0] == '--records':
            return compare(rest[1])
    return usage()


if __name__ == '__main__':
    sys.exit(main(sys.argv))
