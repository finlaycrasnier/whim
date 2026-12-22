#!/usr/bin/env python3
"""Gap report. For each batch and each fact: how many records hold it, and for the empty ones the cause.
  not published  the record's own page was read and does not state the fact
  script     the page loads the fact by script and no reader showed it
  read failed  the page did not answer
A cause the collecting job wrote in the evidence entry (under "gaps") wins over the derived one.
  blocked    the record's own page, or every page it links to, is on a site that refuses readers
  not opened no page of the record's own was read: the next pass must open it
Usage: python3 gaps.py <folder> [slug ...] [--city <slug>]   Writes work/gaps-<folder>.json with the keys to open next.
Run it from the working folder. It reads work/fetch/log.jsonl (the fetch log) and the blocked sites in
collecting/state/blocked.json, plus any that work/fetch/blocked.json added."""
import json, os, sys
from urllib.parse import urlsplit
import cities, fetch  # fetch.site() is the one rule for the site of a host
from collections import Counter, defaultdict
def site(u):
    return fetch.site(urlsplit(u).netloc)  # one rule for the site of a host, shared with fetch.py
city, ARGS = cities.pop_city(sys.argv[1:])  # the report holds no city value: --city is accepted for one command line
if len(ARGS) < 1:
    print(__doc__); sys.exit(2)
folder = ARGS[0]; want = ARGS[1:]
SEED = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), 'state', 'blocked.json')
blocked = json.load(open(SEED))
if os.path.exists('work/fetch/blocked.json'): blocked.update(json.load(open('work/fetch/blocked.json')))
if not os.path.exists('work/fetch/log.jsonl'):
    print('no input: work/fetch/log.jsonl not found. Run this from the working folder that holds the fetch log.'); sys.exit(1)
log = {}
for line in open('work/fetch/log.jsonl'):
    e = json.loads(line); log[e['url']] = e['result']
FIELDS = [('price', lambda r: r['price']['amount'] is not None), ('age rule', lambda r: r['restrictions']['min_age'] is not None),
          ('end or length', lambda r: bool(r.get('duration_minutes')) or (bool(r['time']['sessions']) and all(s.get('end') for s in r['time']['sessions'])) or bool(r['time'].get('hours'))),
          ('address', lambda r: bool(r.get('address'))), ('photo', lambda r: bool(r.get('photo'))),
          ('booking', lambda r: (r.get('booking') or {}).get('required') is not None),
          ('step-free', lambda r: (r.get('access') or {}).get('step_free') is not None)]
todo = defaultdict(list); grand = Counter(); n_all = 0; per = {}
print(f"{'batch':11} {'n':>4} | " + ' | '.join(f"{f[0]:>13}" for f in FIELDS) + " | empty facts by cause")
for name in sorted(os.listdir(folder)):
    slug = name[:-5]
    if not name.endswith('.json') or name.startswith('_') or (want and slug not in want): continue
    d = json.load(open(os.path.join(folder, name))); pages = d.get('pages', {})
    cause = Counter(); filled = Counter()
    for r in d['records']:
        ev = d['evidence'][r['key']]
        urls = {s.get('url') for s in ev.get('sources', []) if s.get('url')} | {f.get('url') for f in ev.get('facts', {}).values() if isinstance(f, dict)}
        own = r['link']
        own_read = own in pages or log.get(own) == 'ok' or any(u and u != own and site(u) == site(own) and (u in pages) and len(urlsplit(u).path) > 1 and urlsplit(u).path.rstrip('/') == urlsplit(own).path.rstrip('/') for u in urls)
        own_blocked = site(own) in blocked or log.get(own) in ('blocked', 'robots')
        tick = [u for u in [(r.get('booking') or {}).get('url')] + [x.get('url') for x in ev.get('sources', [])] + list(ev.get('tried', []) if isinstance(ev.get('tried'), list) else []) if isinstance(u, str)]
        tick_blocked = any(site(u) in blocked or log.get(u) in ('blocked', 'robots') for u in tick)
        for fname, has in FIELDS:
            if has(r): filled[fname] += 1; continue
            c = 'blocked' if own_blocked else ('not published' if own_read else 'not opened')
            told = (ev.get('gaps') or {}).get(fname) or (ev.get('gaps') or {}).get({'end or length': 'end time', 'step-free': 'step_free', 'age rule': 'age'}.get(fname, fname))
            if told in ('not published', 'blocked', 'script', 'read failed'): c = told
            elif c == 'not published' and fname == 'price' and tick_blocked: c = 'blocked'
            cause[c] += 1; grand[(fname, c)] += 1
            per.setdefault(slug, {}).setdefault(r['key'], {})[fname] = c
            if c == 'not opened': todo[slug].append((r['key'], fname))
    n = len(d['records']); n_all += n
    print(f"{slug:11} {n:4} | " + ' | '.join(f"{filled[f[0]]:>4} ({100*filled[f[0]]//max(n,1):>3}%)   " for f in FIELDS) + ' | ' + ', '.join(f"{k} {v}" for k, v in cause.most_common()))
print(f"\n{n_all} records. Empty facts by field and cause:")
for fname, _ in FIELDS:
    print(f"  {fname:14}", {c: grand[(fname, c)] for c in ('not opened', 'not published', 'blocked', 'script', 'read failed') if grand[(fname, c)]})
if not want:  # a run on one batch must not replace the shared list
    json.dump(per, open(f'work/causes-{os.path.basename(folder)}.json', 'w'))
    json.dump({k: sorted({x[0] for x in v}) for k, v in todo.items()}, open(f'work/gaps-{os.path.basename(folder)}.json', 'w'), indent=1)
print('records with a page not opened, per batch:', {k: len({x[0] for x in v}) for k, v in todo.items()})
