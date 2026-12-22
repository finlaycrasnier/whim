#!/usr/bin/env python3
"""Checks map locations after the lookups. Usage: python3 locfix.py <folder> [--write] [--city <slug>]
1. A location that is a seller's default for the city name (the city's centre point), or that lies
   outside the city's map box, is cleared, so the address lookup can set it.
2. Records that share a street address must share a location. When they sit more than 300 m apart,
   all take the point most of them hold."""
import json
import math
import os
import re
import sys
import unicodedata
from collections import Counter, defaultdict

import cities

KM_LON = 88  # kilometres in a degree of longitude; main() sets it from the city


def fold(t):
    t = unicodedata.normalize("NFKD", t or "").encode("ascii", "ignore").decode().lower()
    return re.sub(r"[^a-z0-9]+", " ", t).strip()


def km(a, b):
    return math.hypot((a["lat"] - b["lat"]) * 111, (a["lon"] - b["lon"]) * KM_LON)


def addr_key(addr):
    m = re.match(r"(\d+)\s+([a-z0-9]+(?:\s+[a-z0-9]+)?)", fold(addr))
    return f"{m.group(1)} {m.group(2)}" if m else None


def main():
    global KM_LON
    city, args = cities.pop_city(sys.argv[1:])
    if not args:
        print(__doc__)
        return 2
    KM_LON = city.km_per_degree_lon
    centre = city.centre
    folder, write = args[0], "--write" in args
    rpath, epath = os.path.join(folder, city.file("records")), os.path.join(folder, city.file("evidence"))
    rdoc, edoc = json.load(open(rpath, encoding="utf-8")), json.load(open(epath, encoding="utf-8"))
    R, E = rdoc["records"], edoc["evidence"]
    did = Counter()
    for r in R:
        loc = r.get("map_location")
        if not loc:
            continue
        is_centre = abs(loc["lat"] - centre[0]) < 2e-4 and abs(loc["lon"] - centre[1]) < 2e-4
        outside = not city.inside(loc["lat"], loc["lon"])
        if is_centre or outside:
            r["map_location"] = None
            E[r["id"]].get("facts", {}).pop("map_location", None)
            did["cleared: city centre default" if is_centre else "cleared: outside the city"] += 1
    groups = defaultdict(list)
    for r in R:
        k = addr_key(r.get("address") or "")
        if k and r.get("map_location"):
            groups[k].append(r)
    for k, g in groups.items():
        if len(g) < 2 or max(km(g[0]["map_location"], x["map_location"]) for x in g) <= 0.3:
            continue
        votes = Counter()
        for x in g:
            votes[next((c for c in votes if km({"lat": c[0], "lon": c[1]}, x["map_location"]) <= 0.15), (x["map_location"]["lat"], x["map_location"]["lon"]))] += 1
        (lat, lon), n = votes.most_common(1)[0]
        if n * 2 <= len(g) and len(votes) > 1 and votes.most_common(2)[1][1] == n:
            did["left: no majority"] += 1
            continue
        donor = next(x for x in g if km({"lat": lat, "lon": lon}, x["map_location"]) <= 0.15)
        for x in g:
            if km({"lat": lat, "lon": lon}, x["map_location"]) > 0.3:
                x["map_location"] = dict(donor["map_location"])
                src = E[donor["id"]].get("facts", {}).get("map_location")
                E[x["id"]].setdefault("facts", {})["map_location"] = dict(src, taken_from=donor["id"]) if isinstance(src, dict) else {"taken_from": donor["id"]}
                if (x.get("venue_id") or "") != (donor.get("venue_id") or ""):
                    x["venue_id"] = donor.get("venue_id")
                did["moved to the venue's majority point"] += 1
    print(dict(did), "|", sum(1 for r in R if r.get("map_location")), "of", len(R), "located")
    if write:
        for path, doc in ((rpath, rdoc), (epath, edoc)):
            with open(path, "w", encoding="utf-8") as fh:
                json.dump(doc, fh, ensure_ascii=False, indent=1)
                fh.write("\n")
        print("written")


if __name__ == "__main__":
    sys.exit(main())
