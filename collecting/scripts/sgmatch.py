"""Match the SeatGeek extract against stored records. Writes work/sg/new.json (events not stored).
Takes --city <slug> (default san_francisco); a city with no SeatGeek table does nothing and exits 0.
Run it from the working folder. Reads work/final/sf-collected-records.json and raw/seatgeek/extract-*.txt."""
import json, os, re, sys
from collections import defaultdict, Counter
from datetime import datetime
import cities
# The SeatGeek venue table below is San Francisco's. Another city has none: say so and stop.
if cities.not_for_city(cities.pop_city(sys.argv[1:])[0], 'The SeatGeek step', 'seatgeek'): sys.exit(0)
INPUTS = ['work/final/sf-collected-records.json'] + [f'raw/seatgeek/extract-{i}.txt' for i in (2, 4, 5, 6)]
missing = [f for f in INPUTS if not os.path.exists(f)]
if missing:
    print('no input: ' + ', '.join(missing) + ' not found. Run this from the working folder, after the merge steps.'); sys.exit(1)
R = json.load(open('work/final/sf-collected-records.json'))['records']
def n(s): return re.sub(r'[^a-z0-9]+', ' ', (s or '').lower().replace('’', "'").replace("'", '')).strip()
V = {}
for f, cols in (('raw/seatgeek/extract-2.txt', 8), ('raw/seatgeek/extract-5.txt', 6), ('raw/seatgeek/extract-6.txt', 6)):
    t = open(f).read()
    t = t.split('\n---\n')[0] if cols == 8 else t.split('\n---\n')[1]
    for line in t.strip().split('\n'):
        p = line.split('\t')
        if cols == 8: vid, name, addr, city, pc, lat, lon, url = p
        else: (vid, name, addr, pc, lat, lon), city = p, 'San Francisco'
        V[vid] = dict(name=name, address=addr, city=city, postal=pc, lat=float(lat), lon=float(lon))
G = defaultdict(set); TYPE = {}
for f in ('raw/seatgeek/extract-4.txt', 'raw/seatgeek/extract-5.txt', 'raw/seatgeek/extract-6.txt'):
    t = open(f).read().split('\n---\n')[0]
    for line in t.strip().split('\n'):
        p = line.split('\t')
        if len(p) != 4 or not p[0].isdigit(): continue
        G[(p[0], p[2])] |= set(p[3].split(',')); TYPE[(p[0], p[2])] = p[1]
def dt(s): return datetime(2026 if s[:2] == '12' else 2027, int(s[:2]), int(s[2:4]), int(s[4:6]), int(s[6:8]))
# our sessions by venue: by name rule or by distance to the venue point
import math
def km(a, b, c, d): return 111.2 * math.hypot(a - c, (b - d) * math.cos(math.radians(a)))
NAME = {'3917': r'punch ?line', '2886': r'cobb', '310756': r'(san francisco|sf) playhouse', '2934': r'orpheum', '649': r'^(the )?independent( sf)?$', '4042': r'war memorial opera',
 '819': r'davies', '1608424': r'sf ?jazz', '1057': r'great american music', '467029': r'chase center', '3557': r'^(the )?castro( theat\w+)?$', '3764': r'golden gate theat',
 '324': r'^(the )?fillmore( san francisco| sf)?$', '78766': r'midway', '1322': r'cafe du nord', '47558': r'^(the )?chapel( sf)?$', '348664': r'presidio chapel', '1303': r'palace of fine arts',
 '1325': r'bill graham', '39291': r'sobrato', '6945': r'shelton', '2453': r'rickshaw', '7709': r'brick (and )?mortar', '2152': r'august hall', '340289': r'^(the )?masonic', '561': r'regency ballroom',
 '3196': r'curran', '64432': r'^audio( sf| nightclub)?$', '8102': r'1015 folsom', '1032': r'bimbo', '524': r'warfield', '8487': r'public works', '6385': r'pier 48', '1819': r'herbst',
 '419687': r'halcyon', '520549': r'pier 80', '5397': r'marines memorial', '10008': r'great northern', '49691': r'goldstein', '227543': r'sound ?box', '49796': r'feinstein', '472054': r'^arena sf$',
 '520060': r'royal exchange', '441541': r'gray area', '48759': r'grand nightclub|^the grand$', '47628': r'foundry', '9628': r'swedish american', '72704': r'ignatius', '1369': r'scottish rite',
 '77335': r'mission dolores basilica|^mission dolores$', '17268': r'legion of honor', '438305': r'hotel via', '9524': r'dna lounge', '6468': r'brava', '1608324': r'888 warehouse',
 '5869': r'toni rembe|american conservatory|^a c t', '9737': r'neck of the woods', '1609327': r'4 star', '42784': r'phoenix theat', '11495': r'biscuits', '521382': r'kilowatt', '22': r'oracle park'}
ours = defaultdict(list)
for r in R:
    if r.get('status') == 'ended': continue
    p, ad = n(r['place_name']), n(r.get('address')); ml = r.get('map_location')
    for vid, key in NAME.items():
        v = V.get(vid)
        if not v: continue
        how = None
        if re.search(key, p): how = 'name'
        elif n(v['address']).split(' ')[0].isdigit() and (' ' + ' '.join(n(v['address']).split(' ')[:2]) + ' ') in (' ' + ad + ' '): how = 'near'
        elif ml and abs(v['lat'] - 37.7749) > 1e-3 and km(ml['lat'], ml['lon'], v['lat'], v['lon']) < 0.12: how = 'near'
        if how:
            for x in r['time']['sessions']:
                ours[vid].append((datetime.fromisoformat(x['start']).replace(tzinfo=None), r['id'], r['title'], how))
STOP = {'san', 'francisco', 'the', 'with', 'and', 'at', 'in', 'concert', 'live', 'tour', 'a', 'of', 'sf', 'rescheduled', 'from', 'show', 'presents', 'an', 'evening'}
def toks(t): return {w for w in n(re.sub(r'\((?:18|21)\+\)|\(Rescheduled[^)]*\)|\(Moved[^)]*\)', '', t)).split() if w not in STOP and len(w) > 1}
def sim(a, b):
    A, B = toks(a), toks(b)
    return len(A & B) / max(1, min(len(A), len(B)))
out = {'new': [], 'extra': [], 'stats': Counter()}
# SeatGeek twins: the same show listed again three hours later
byvd = defaultdict(list)
for (vid, title), ss in G.items():
    for s in ss: byvd[(vid, s[:4])].append((dt(s), title))
twin = set()
for (vid, d), lst in byvd.items():
    for a, ta in lst:
        for b, tb in lst:
            if (b - a).total_seconds() == 10800 and (ta == tb or sim(ta, tb) >= 0.6):
                twin.add((vid, tb, b))
pairs = Counter((v, t) for v, t, _ in twin)
for (vid, title), ss in sorted(G.items()):
    if vid not in V or V[vid]['city'] != 'San Francisco': out['stats']['outside the city'] += len(ss); continue
    mine = ours.get(vid, [])
    left, drop = [], 0
    for s in sorted(ss):
        d = dt(s)
        if (vid, title, d) in twin and (pairs[(vid, title)] >= 2 or not any(t == title and x == d for (x, t) in byvd[(vid, s[:4])] if False)):
            if pairs[(vid, title)] >= 2 or any(tb != title for (a, tb) in byvd[(vid, s[:4])] if (d - a).total_seconds() == 10800):
                drop += 1; continue
        if any(abs((d - m[0]).total_seconds()) <= 6000 and (m[3] == 'name' or sim(title, m[2]) >= 0.5) for m in mine): out['stats']['already stored (same venue, same time)'] += 1; continue
        if any(m[0].date() == d.date() and sim(title, m[2]) >= 0.5 for m in mine): out['stats']['already stored (same venue, day and title)'] += 1; continue
        left.append(s)
    out['stats']['twin listing dropped'] += drop
    if not left: continue
    known = [m for m in mine if sim(title, m[2]) >= 0.6]
    rec = dict(venue_id=vid, venue=V[vid]['name'], type=TYPE[(vid, title)], title=title, sessions=left, all=len(ss))
    if known: rec['stored'] = sorted({m[1] for m in known}); out['extra'].append(rec); out['stats']['extra dates of a stored show'] += len(left)
    else: out['new'].append(rec); out['stats']['new sessions'] += len(left)
os.makedirs('work/sg', exist_ok=True)
json.dump(out, open('work/sg/new.json', 'w'), indent=1)
print(dict(out['stats'])); print('new events', len(out['new']), '| stored shows with extra dates', len(out['extra']))
c = Counter(); cs = Counter()
for x in out['new']: c[x['venue']] += 1; cs[x['venue']] += len(x['sessions'])
for v, k in c.most_common()[:0]: print(f'  {k:3} events {cs[v]:3} sessions  {v}')
print('extra:')
import sys
if '-q' in sys.argv: sys.exit() 
for x in out['extra'][:400]: print('  ', x['venue'][:22], '|', x['title'][:44], '|', len(x['sessions']), 'of', x['all'], x['stored'][:2])
