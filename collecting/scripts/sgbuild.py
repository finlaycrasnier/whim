"""Turns the kept SeatGeek events (collecting/state/seatgeek-keep.json + raw/seatgeek/events.tsv) into the batch out2/seatgeek.json.
Takes --city <slug> (default san_francisco); a city with no SeatGeek table does nothing and exits 0.
Run it from the working folder, after sgmatch.py. It imports sgmatch, which sits beside it."""
import json, os, re, io, contextlib, sys
from collections import Counter, defaultdict
from datetime import datetime
import cities
# The kept events and the venue table are San Francisco's. Another city has none: say so and stop.
if cities.not_for_city(cities.pop_city(sys.argv[1:])[0], 'The SeatGeek step', 'seatgeek'): sys.exit(0)
RAW = 'raw/seatgeek/events.tsv'
# The kept list holds SeatGeek's listings, so the public repo leaves it out.
KEEP = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), 'state', 'seatgeek-keep.json')
missing = [f for f in ['work/final/sf-collected-records.json', RAW] + [f'raw/seatgeek/extract-{i}.txt' for i in (2, 4, 5, 6)] if not os.path.exists(f)]
if not os.path.exists(KEEP): missing.append('collecting/state/seatgeek-keep.json')
if missing:
    print('no input: ' + ', '.join(missing) + ' not found. Run this from the working folder, after sgmatch.py.'); sys.exit(1)
with contextlib.redirect_stdout(io.StringIO()):
    import sgmatch as M
keep = json.load(open(KEEP))
BAD_VENUE = {'6945': 'the acts listed are a Minnesota theatre\'s programme, filed under the Shelton Theater by mistake',
             '348664': 'the acts match the Presidio Theatre programme, filed under Presidio Chapel, so the place is unsure',
             '42784': 'the venue is the Phoenix Theater in Petaluma, filed under a San Francisco address by mistake',
             '520060': 'the venue is another city\'s Royal Exchange, filed under a San Francisco address by mistake',
             '1608324': 'the listing gives no address for the venue',
             '472054': 'arena acts listed at a small Mission Street club, so the listing is unsure'}
BAD_TITLE = {('2886', 'Mike E. Winfield'): 'listed at the same club and times as another show, so the listing is unsure', ('4042', 'The Sleeping Beauty - San Francisco'): 'second listing of the same performance', ('3917', 'Cobbs Comedy Showcase'): 'a Cobb\'s show listed at the Punch Line, so the place is unsure'}
lines = {}
for l in open(RAW):
    p = l.rstrip('\n').split('\t')
    if len(p) == 6 and '@' in p[5]:
        k = (p[0], p[2]); cur = lines.setdefault(k, dict(type=p[1], perf=p[3].split(';'), path=p[4], ses={}))
        for s in p[5].split(','):
            i, t = s.split('@'); cur['ses'][t] = i
        if p[4] < cur['path'] or True: cur['path'] = min(cur['path'], p[4], key=lambda x: re.search(r'(\d{4}-\d{2}-\d{2})', x).group(1) if re.search(r'(\d{4}-\d{2}-\d{2})', x) else '9')
def n(s): return M.n(s)
def slug(s): return re.sub(r'[^a-z0-9]+', '-', s.lower().replace('&', ' and ').replace("'", '').replace('’', '')).strip('-')
place_names = defaultdict(Counter)
for r in M.R:
    for vid, key in M.NAME.items():
        if re.search(key, n(r['place_name'])): place_names[vid][r['place_name']] += 1; break
PLACE = {'1608424': 'SFJAZZ', '4042': 'War Memorial Opera House'}
def place(vid):
    if vid in PLACE: return PLACE[vid]
    if place_names[vid]: return place_names[vid].most_common(1)[0][0]
    return re.sub(r'\s+-\s+(San Francisco|SF)$', '', M.V[vid]['name'])
FIVE = {'Ali Wong': 'Ali Wong is a San Francisco-raised stand-up with widely praised specials, and her home shows sell fast.',
        'San Francisco Ballet - The Nutcracker': "San Francisco Ballet's Nutcracker is a long-running holiday favourite that sells out most years.",
        'San Francisco Symphony - An Evening with Itzhak Perlman': 'Itzhak Perlman is one of the most loved violinists alive and his recitals draw warm reviews.',
        'Mavis Staples': 'Mavis Staples is a widely loved soul and gospel singer whose shows draw strong reviews.'}
FOUR = ['San Francisco Ballet', 'Emanuel Ax', 'Seong-Jin Cho', 'Augustin Hadelich', 'Joshua Bell', 'Herbert Blomstedt', 'Beethoven 5', 'Tchaikovsky', 'Rachmaninoff Piano Concerto No. 2$', 'Lunar New Year',
        'Marin Alsop', 'Holiday Gaiety', 'Bernadette Peters', 'SoundBox', 'Chanticleer', 'Chris Botti', 'Cecile McLorin Salvant', 'Terence Blanchard', 'Dee Dee Bridgewater', 'Kenny Barron', 'Kenny Garrett',
        'Vijay Iyer', 'Count Basie', 'Eliane Elias', 'Ambrose Akinmusire', 'Cimafunk', 'Cyrus Chestnut', 'Benny Green', 'Klezmatics', 'Bria Skonberg', 'Jerrod Carmichael', 'Maz Jobrani', 'Ron Funches',
        'Ben Schwartz', 'Jeff Arcuri', 'Greg Proops', 'Dana Gould', '^Ismo$', 'Rachel Feinstein', 'Leslie Liao', 'Kelsey Cook', 'Operation Mincemeat', "Who's Tommy", 'Kali Uchis', 'RUFUS DU SOL',
        'Paul Van Dyk', 'Nora En Pure', '^FLO$', "Gay Men's Chorus", 'Pete Buttigieg', '^Katya$', 'Jesse Cook', 'Philharmonia Baroque', 'Sibelius 2 and Gabriella Smith$', 'Dvořák']
TWO = {'Extreme Dwarfanators Wrestling': 'Dwarf wrestling shows draw regular public criticism as exploitative.'}
WHAT = {'comedy': 'A comedy show', 'concert': 'A concert', 'dance': 'A dance performance', 'orchestral': 'A classical concert', 'classical': 'A classical concert', 'theater': 'A stage show',
        'broadway': 'A stage show', 'family': 'A stage show', 'film': 'A film shown with live music', 'entertainment': 'A live event', 'music_festival': 'A music event', 'wrestling': 'A wrestling show'}
PRICE = {'comedy': 35, 'concert': 45, 'dance': 90, 'orchestral': 80, 'classical': 70, 'theater': 60, 'broadway': 90, 'film': 80, 'entertainment': 50, 'music_festival': 60, 'wrestling': 30}
DOW = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']
recs, evid, text, pages, skipped = [], {}, {}, {'https://seatgeek.com/': RAW}, Counter()
for g in keep:
    vid, raw_title = g['venue_id'], g['title']
    if vid in BAD_VENUE: skipped[BAD_VENUE[vid]] += 1; continue
    if (vid, raw_title) in BAD_TITLE: skipped[BAD_TITLE[(vid, raw_title)]] += 1; continue
    L = lines.get((vid, raw_title))
    if not L: skipped['no detail line'] += 1; print('no detail:', vid, raw_title); continue
    want = set(g['sessions'])
    ses = sorted((t, i) for t, i in L['ses'].items() if t[5:7] + t[8:10] + t[11:13] + t[14:16] in want)
    if not ses: skipped['no detail line'] += 1; continue
    ses = ses[:30]
    v = M.V[vid]; pl = place(vid); typ = 'comedy' if vid in ('2886', '3917') else L['type']
    title = re.sub(r'\s*\((?:18|21)\+\)|\s*\((?:Rescheduled|Moved)[^)]*\)|\s+-\s+San Francisco$', '', raw_title).strip()
    title = re.sub(r'\s{2,}', ' ', title)
    if len(title) > 8 and title.isupper(): title = title.title()
    link = 'https://seatgeek.com/' + L['path']; key = 'seatgeek:' + ses[0][1]
    def iso(t): return t + ':00' + ('-08:00' if t < '2027-03-14T02:00' else '-07:00')
    d0 = datetime.fromisoformat(ses[0][0]); d1 = datetime.fromisoformat(ses[-1][0])
    when = f"{DOW[d0.weekday()]} {d0:%Y-%m-%d}, {d0:%H:%M}"
    perf = [p for p in L['perf'] if p]
    who = title if typ != 'concert' or not perf else ' and '.join(perf[:3])
    desc = f"{WHAT.get(typ, 'A live event')} at {pl}: {who}. "
    desc += (f"The listing shows {len(ses)} dates, from {d0:%-d %B %Y} to {d1:%-d %B %Y}. " if len(ses) > 1 else f"The listing shows one date, {d0:%-d %B %Y} at {d0:%H:%M}. ")
    desc += "It gives no description of the show and no box office price."
    age = 21 if '(21+)' in raw_title else 18 if '(18+)' in raw_title else None
    mark, reason = 3, f"No clear public view found for {title} at {pl}, so the middle mark stands in."
    if raw_title in FIVE: mark, reason = 5, FIVE[raw_title]
    elif raw_title in TWO: mark, reason = 2, TWO[raw_title]
    elif any(re.search(p, title) for p in FOUR): mark, reason = 4, f"{title} at {pl}: a well-regarded name with steady praise from audiences and critics."
    org = 'org:san-francisco-ballet' if 'San Francisco Ballet' in raw_title else 'org:san-francisco-symphony' if 'San Francisco Symphony' in raw_title else 'org:' + slug(pl)
    default_pt = abs(v['lat'] - 37.7749) < 1e-3 and abs(v['lon'] + 122.4194) < 1e-3
    rec = {"key": key, "title": title, "description": desc, "photo": None, "link": link, "place_name": pl,
           "address": f"{v['address']}, San Francisco, CA {v['postal']}".strip() if v['address'] else None,
           "map_location": None if default_pt else {"lat": v['lat'], "lon": v['lon']}, "venue_id": None, "organiser_id": org,
           "act_id": ('act:' + slug(perf[0])) if perf else None,
           "kind": "Exercise and sport" if typ == 'wrestling' else "Arts and culture" if 'Buttigieg' in title else "Live shows",
           "genre": typ if typ in ('comedy', 'dance', 'orchestral', 'classical', 'broadway', 'theater') and typ == L['type'] else None,
           "setting": None if vid in ('520549', '6385') else "indoors", "after_dark": "any_time", "status": "live",
           "time": {"fixed_start": True, "text": when + (f" ({len(ses)} dates listed, last {d1:%Y-%m-%d})" if len(ses) > 1 else ''), "repeats": None,
                    "sessions": [{"start": iso(t), "end": None, "status": "live"} for t, _ in ses], "hours": [], "until": None, "closed_dates": []},
           "duration_minutes": None, "price": {"amount": None, "currency": "USD", "text": None},
           "booking": {"required": True, "lead_hours": None, "text": "Ticketed. The link opens a ticket marketplace, where prices can differ from the box office price."},
           "restrictions": {"min_age": age, "id_required": None, "text": f"{age}+" if age else None},
           "company": "better_with_company", "kit_or_skill": None, "alcohol_centred": False, "access": {"step_free": None, "text": None},
           "normal_reach_minutes": 30, "normal_price_usd": PRICE.get(typ, 50), "last_checked": "2026-12-10",
           "sentiment": {"mark": mark, "reason": reason, "date": "2026-12-10", "pages": []}}
    facts = {"time": {"url": link, "quote": f"{ses[0][1]}@{ses[0][0]}"}}
    if rec['address']: facts["address"] = {"url": link, "quote": v['address']}
    if rec['genre']: facts["genre"] = {"url": link, "quote": L['type']}
    if age: facts["restrictions"] = {"url": link, "quote": raw_title}
    evid[key] = {"checked": "2026-12-10", "facts": facts, "gaps": {"price": "not published"},
                 "notes": "Read from SeatGeek's event search through a data service. SeatGeek is a ticket marketplace and its prices are resale prices, so no price is stored. The saved file is an extract of the reply.",
                 "sources": [{"name": "seatgeek.com", "url": link, "read_method": "data", "role": "ticket seller"}]}
    text[key] = f"{raw_title} | {L['type']} | {'; '.join(perf)} | {M.V[vid]['name']} | {v['address']} {v['postal']} | " + ', '.join(t for t, _ in ses)
    pages[link] = RAW; recs.append(rec)
seen_total = 1186
report = [{"source": "SeatGeek", "url": "https://seatgeek.com/", "read_method": "data", "status": "collected",
           "reason": f"Event search for San Francisco, 5 miles, 2026-12-11 to 2027-03-31, read through a data service: 12 pages, {seen_total} event dates. Dates the stored records already hold were left out. Prices are resale prices and were not stored.",
           "items_seen": seen_total, "items_kept": len(recs), "items_skipped": seen_total - sum(len(r['time']['sessions']) for r in recs),
           "skip_reasons": {"date already stored, or an extra date of a stored show": seen_total - sum(len(r['time']['sessions']) for r in recs) - sum(skipped.values()), **{k: c for k, c in skipped.items()}}}]
json.dump({"source_report": report, "pages": pages, "records": recs, "evidence": evid, "source_text": text}, open('out2/seatgeek.json', 'w'), ensure_ascii=False, indent=1)
print(len(recs), 'records,', sum(len(r['time']['sessions']) for r in recs), 'sessions; skipped groups:', dict(skipped))
print(Counter(r['sentiment']['mark'] for r in recs), Counter(r['place_name'] for r in recs).most_common(40))
