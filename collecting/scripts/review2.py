#!/usr/bin/env python3
"""Reviewer's check of one second-run batch: checker result, records that vanished, fact counts,
changed values on existing records, and odd values.
Usage: python3 review2.py <batch slug> [--city <slug>] [--batch-dir <name>] [--old-dir <name>]
Run it from the working folder: it compares <old folder>/<slug>.json with <batch folder>/<slug>.json
(out/ and out2/ for San Francisco, out/ and out/ for Watford, which has one run) and runs validate.py
(from this folder, with the same --city) on the second."""
import json, os, subprocess, sys
import cities
city, ARGS = cities.pop_city(sys.argv[1:])
BATCH, ARGS = cities.pop_option(ARGS, '--batch-dir', city.batch_dir)
OLD, ARGS = cities.pop_option(ARGS, '--old-dir', city.first_batch_dir)
if len(ARGS) < 1:
    print(__doc__); sys.exit(2)
slug = ARGS[0]
new = json.load(open(f'{BATCH}/{slug}.json')); old = json.load(open(f'{OLD}/{slug}.json'))
N = {r['key']: r for r in new['records']}; O = {r['key']: r for r in old['records']}
print(slug, '|', subprocess.run([sys.executable, os.path.join(os.path.dirname(os.path.abspath(__file__)), 'validate.py'), f'{BATCH}/{slug}.json', '--city', city.slug], capture_output=True, text=True).stdout.strip().splitlines()[-1],
      '|', len(O), '->', len(N))
gone = sorted(set(O) - set(N))
for k in gone:
    print('  GONE', k[:70], '|', O[k]['title'][:50])
def facts(R):
    R = list(R)
    return {'price': sum(r['price']['amount'] is not None for r in R), 'age': sum(r['restrictions']['min_age'] is not None for r in R),
            'end': sum(bool(r['time']['sessions']) and all(s.get('end') for s in r['time']['sessions']) for r in R),
            'length': sum(bool(r.get('duration_minutes')) for r in R), 'address': sum(bool(r.get('address')) for r in R),
            'photo': sum(bool(r.get('photo')) for r in R), 'access': sum((r.get('access') or {}).get('step_free') is not None for r in R)}
print('  before', facts(O.values())); print('  after ', facts(N.values()))
changed = 0
for k in set(O) & set(N):
    for f in ('title', 'kind', 'place_name', 'status'):
        if O[k][f] != N[k][f]:
            changed += 1; print('  CHANGED', f, '|', k[:50], '|', str(O[k][f])[:40], '->', str(N[k][f])[:40])
    so = sorted(s['start'] for s in O[k]['time']['sessions']); sn = sorted(s['start'] for s in N[k]['time']['sessions'])
    if so and sn and so[0] != sn[0] and so[0] not in sn:
        print('  START MOVED', k[:60], so[0][:16], '->', sn[0][:16])
    if O[k]['price']['amount'] is not None and O[k]['price']['amount'] != N[k]['price']['amount']:
        print('  PRICE CHANGED', k[:60], O[k]['price']['amount'], '->', N[k]['price']['amount'])
odd = []
for r in N.values():
    for s in r['time']['sessions']:
        if not (city.run_date <= s['start'][:10] <= str(city.last_session_day)): odd.append(('date', r['key'][:50], s['start'][:10]))
        if s.get('end') and s['end'] <= s['start']: odd.append(('end<=start', r['key'][:50], s['start']))
        if s['start'][11:13] < '06' : odd.append(('early', r['key'][:50], s['start'][:16]))
    p = r['price']['amount']
    if p is not None and (p < 0 or p > 600): odd.append(('price', r['key'][:50], p))
    a = r['restrictions']['min_age']
    if a is not None and a > 21: odd.append(('age', r['key'][:50], a))
    if len(r['description']) < 60: odd.append(('short description', r['key'][:50], r['description'][:40]))
print('  odd:', len(odd), odd[:8])
