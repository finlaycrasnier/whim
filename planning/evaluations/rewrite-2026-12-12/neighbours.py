# python3 neighbours.py cond1 cond2 ... : top-5 neighbours per seed, objective metrics, and judge packets
import json, sys, random, re
from urllib.parse import urlparse
conds = sys.argv[1:]
pool = {r['id']: r for r in json.load(open('pool.json'))}
seeds = json.load(open('seeds.json'))
V = {c: json.load(open(f'vec-{c}.json')) for c in conds}
norm = lambda t: re.sub(r'[^a-z]', '', (t or '').lower())[:40]
dom = lambda u: urlparse(u).netloc.replace('www.', '')
def top(c, s, k=5):
    v = V[c][s]; out = []
    for i, w in V[c].items():
        if i == s or norm(pool[i]['title']) == norm(pool[s]['title']): continue
        out.append((sum(a * b for a, b in zip(v, w)), i))
    out.sort(reverse=True); return [i for _, i in out[:k]]
res = {c: {s: top(c, s) for s in seeds} for c in conds}
json.dump(res, open('neighbours.json', 'w'))
for c in conds:
    sd = sum(dom(pool[n]['url']) == dom(pool[s]['url']) for s in seeds for n in res[c][s]) / (5 * len(seeds))
    sk = sum(pool[n]['kind'] == pool[s]['kind'] for s in seeds for n in res[c][s]) / (5 * len(seeds))
    # how often a neighbour shares the seed's source site, against the base rate in the pool
    print(f'{c:12s} same source site {sd:.2f} | same kind {sk:.2f}')
base = sum(dom(pool[a]['url']) == dom(pool[b]['url']) for a in seeds for b in pool if a != b) / (len(seeds) * (len(pool) - 1))
print(f'base rate same source site in pool {base:.2f}')
rng = random.Random(7); packets = []
for s in seeds:
    cands = sorted({n for c in conds for n in res[c][s]}); rng.shuffle(cands)
    item = lambda i: {'id': i, 'title': pool[i]['title'], 'kind': pool[i]['kind'], 'genre': pool[i]['genre'], 'text': pool[i]['source'][:700]}
    packets.append({'seed': item(s), 'candidates': [item(i) for i in cands]})
json.dump(packets, open('packets.json', 'w'), indent=1)
print('packets', len(packets), 'candidates', sum(len(p['candidates']) for p in packets))
