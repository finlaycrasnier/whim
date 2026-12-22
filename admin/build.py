"""Builds the admin site into admin/dist: the records dashboard as a full web page, its data, and the hosting rules.
Reads planning/data/<place>-records.json, <place>-evidence.json and the source lists. It reads stored records only.
Run from the repo root: python3 admin/build.py"""
import json, glob, os, re
from urllib.parse import urlparse

PLACES = {'sf': 'San Francisco', 'sf-collected': 'San Francisco', 'watford': 'Watford'}
COLLECTED = {'sf': 'Collected by hand by research agents. First collected 27 November 2026, checked again 29 November 2026.',
             'sf-collected': 'Collected by hand by research agents on 10 December 2026.',
             'watford': 'Collected by hand by research agents on 30 November 2026.'}

def host(u):
    try: return (urlparse(u).hostname or '').replace('www.', '')
    except Exception: return ''

records, sources = [], {}
def source(key, **kw):
    s = sources.setdefault(key, {'key': key, 'name': kw.get('name') or key, 'host': kw.get('host'), 'url': kw.get('url'), 'methods': [], 'places': [], 'record_ids': [], 'covers': None, 'tested': None, 'status': 'found'})
    for f in ('covers', 'tested'):
        if kw.get(f) and not s[f]: s[f] = kw[f]
    m = kw.get('method')
    if m and m not in s['methods']: s['methods'].append(m)
    pl = kw.get('place')
    if pl and pl not in s['places']: s['places'].append(pl)
    return s

for path in sorted(glob.glob('planning/data/*-records.json')):
    key = os.path.basename(path).split('-records')[0]
    place = PLACES.get(key, key)
    doc = json.load(open(path))
    ev_path = f'planning/data/{key}-evidence.json'
    ev = json.load(open(ev_path))['evidence'] if os.path.exists(ev_path) else {}
    for r in doc['records']:
        r = dict(r); e = ev.get(r['id'], {})
        r['city'] = place
        r['evidence'] = e.get('facts') or {}
        r['notes'] = e.get('notes'); r['checked'] = e.get('checked'); r['address'] = e.get('address') or r.get('address')
        r['collected'] = COLLECTED.get(key); r['read_note'] = e.get('read_note')
        srcs = e.get('sources') or [{'name': host(r['link']), 'url': r['link'], 'read_method': 'page'}]
        r['sources'] = [{'name': s.get('name') or host(s.get('url')), 'url': s.get('url'), 'host': host(s.get('url')), 'read_method': s.get('read_method') or 'page', 'role': s.get('role')} for s in srcs]
        r['source_hosts'] = sorted({s['host'] for s in r['sources'] if s['host']})
        t = r['time']
        ends = bool(t.get('until')) or bool(t.get('sessions'))
        forever = bool(t.get('repeats')) and not re.search(r'\bto \d{4}|\buntil\b', t.get('repeats') or '') and not t.get('until')
        r['shape'] = ('repeating' if t.get('repeats') else 'standing') if not ends else ('repeating' if forever else 'event')
        records.append(r)
        for s in r['sources']:
            if not s['host']: continue
            x = source(s['host'], name=s['host'], host=s['host'], url='https://' + s['host'], method=s['read_method'], place=place)
            x['status'] = 'used'
            if r['id'] not in x['record_ids']: x['record_ids'].append(r['id'])

# Sources a collection run found and tested, whether or not a record came from them
for path in sorted(glob.glob('planning/data/*-sources.json')):
    key = os.path.basename(path).split('-sources')[0]; place = PLACES.get(key, key)
    for s in json.load(open(path)).get('sources_register', []):
        h = host(s.get('url') or '')
        x = source(h or s.get('name'), name=h or s.get('name'), host=h or None, url=s.get('url'), method=s.get('read_method'), place=place,
                   covers=(s.get('name') or '') + ((': ' + s['covers']) if s.get('covers') else ''), tested=s.get('tested'))

# Sources researched for the collection design (San Francisco), from the written list
ACCESS = [('open', 'data'), ('key', 'data-key'), ('markup', 'markup'), ('page', 'page'), ('browser', 'browser'), ('blocked', 'blocked'), ('paid', 'paid')]
md = 'planning/data/sf-sources.md'
if os.path.exists(md):
    for line in open(md, encoding='utf-8'):
        if not line.startswith('|') or line.startswith('|---') or line.startswith('| Source'): continue
        c = [x.strip() for x in line.strip().strip('|').split('|')]
        if len(c) < 3: continue
        acc = c[2].lower(); method = next((m for k, m in ACCESS if acc.startswith(k)), 'other')
        name = re.sub(r'\s*\(`[^)]*\)', '', c[0]).replace('`', '')
        k = 'research:' + name
        x = source(k, name=name, host=None, url=None, method=method, place='San Francisco', covers=c[1], tested=(c[3] if len(c) > 3 and c[3] else None))
        x['status'] = 'researched'; x['access_text'] = c[2]

out = {'records': records, 'sources': sorted(sources.values(), key=lambda s: (-len(s['record_ids']), s['name'].lower()))}
os.makedirs('admin/dist', exist_ok=True)
json.dump(out, open('admin/dist/data.json', 'w'), ensure_ascii=False)
from collections import Counter
print('records', len(records), dict(Counter(r['city'] for r in records)), '| sources', len(out['sources']), dict(Counter(s['status'] for s in out['sources'])), '| bytes', os.path.getsize('admin/dist/data.json'))


# The page: admin/page.html holds the title, styles, markup and script. Wrap it as a full document.
page = open('admin/page.html', encoding='utf-8').read()
cut = page.index('<div class="wrap">')
doc = ('<!doctype html>\n<html lang="en">\n<head>\n<meta charset="utf-8">\n<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">\n'
       '<meta name="robots" content="noindex, nofollow">\n<style>body{margin:0}img{max-width:100%}[hidden]{display:none!important}</style>\n'
       + page[:cut] + '</head>\n<body>\n' + page[cut:] + '\n</body>\n</html>\n')
open('admin/dist/index.html', 'w', encoding='utf-8').write(doc)

open('admin/dist/robots.txt', 'w').write('User-agent: *\nDisallow: /\n')
print('admin site built in admin/dist:', sorted(os.listdir('admin/dist')))
