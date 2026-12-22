#!/usr/bin/env python3
"""Pairing check. On a page that lists many events, the date written closest to a record's name must be
one of that record's dates. It catches a right name with a neighbour's date, which the quote check
cannot see (the first run stored eight USF games that way).
Usage: python3 anchor.py <folder: out or out2> [slug ...] [--city <slug>]   Prints records to read by hand.
Run it from the working folder. The batch files hold the saved pages as paths from that folder."""
import html, json, os, re, sys, unicodedata
import cities
from collections import Counter
from datetime import date, timedelta
STOP = set("the a an and with at in of presents live show night tour sf san francisco feat featuring special guests guest for to on by from vs versus mens womens men women basketball party event".split())
MONTHS = {m: i + 1 for i, m in enumerate("jan feb mar apr may jun jul aug sep oct nov dec".split())}
DATE = re.compile(r"\b(20\d\d)[-/ ]?(0[1-9]|1[0-2])[-/ ]?([0-3]\d)\b|\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+([0-3]?\d)\b|\b(1[0-2]|0?[1-9])/([0-3]?\d)\b|\b([0-3]?\d),?\s+(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\b")
def plain(path):
    raw = open(path, errors="ignore").read().replace("\\/", "/").replace('\\"', '"').replace("\\n", " ")
    t = html.unescape(re.sub(r"<[^>]+>", " ", html.unescape(raw)))
    return unicodedata.normalize("NFKD", t).encode("ascii", "ignore").decode().lower()
def dates_in(text):
    out = []
    for m in DATE.finditer(text):
        if m.group(1): md = (int(m.group(2)), int(m.group(3)))
        elif m.group(4): md = (MONTHS[m.group(4)], int(m.group(5)))
        elif m.group(6): md = (int(m.group(6)), int(m.group(7)))
        else: md = (MONTHS[m.group(9)], int(m.group(8)))
        if 1 <= md[1] <= 31: out.append((m.start(), m.end(), md))
    return out
city, ARGS = cities.pop_city(sys.argv[1:])  # the check holds no city value: --city is accepted for one command line
if len(ARGS) < 1:
    print(__doc__); sys.exit(2)
folder = ARGS[0]; want = ARGS[1:]
STOP |= set(city.noise_words)
total = flagged = 0
for name in sorted(os.listdir(folder)):
    slug = name[:-5]
    if not name.endswith(".json") or name.startswith("_") or (want and slug not in want): continue
    d = json.load(open(os.path.join(folder, name)))
    use = Counter(d["evidence"][r["key"]]["facts"]["time"]["url"] for r in d["records"])
    cache = {}
    for r in d["records"]:
        url = d["evidence"][r["key"]]["facts"]["time"]["url"]
        if use[url] < 3 or url not in d.get("pages", {}) or not r["time"]["sessions"]: continue
        if url not in cache:
            t = plain(d["pages"][url]); cache[url] = (t, dates_in(t))
        page, found = cache[url]
        if not found: continue
        own = set()
        for s in r["time"]["sessions"]:
            day = date.fromisoformat(s["start"][:10])
            for shift in (0, 1):                      # a page may give the time in UTC, a day later
                x = day + timedelta(days=shift); own.add((x.month, x.day))
        words = [w for w in re.sub(r"[^a-z0-9]+", " ", unicodedata.normalize("NFKD", r["title"]).encode("ascii", "ignore").decode().lower()).split()
                 if w not in STOP and len(w) > 3]
        if not words: continue
        spots = [m.start() for w in words for m in re.finditer(r"\b" + re.escape(w) + r"\b", page)][:400]
        if not spots: continue
        total += 1
        nearest = []
        for pos in spots:
            best = min(found, key=lambda f: min(abs(f[0] - pos), abs(f[1] - pos)))
            if min(abs(best[0] - pos), abs(best[1] - pos)) <= 600: nearest.append(best[2])
        if nearest and not any(n in own for n in nearest):
            flagged += 1
            first = r["time"]["sessions"][0]["start"][:10]
            print(f"{slug} | {r['key'][:56]} | {r['title'][:36]} | stored {first} | dates beside the name: {sorted(set(nearest))[:4]}")
print(f"{total} records share a listing page; {flagged} to read by hand")
