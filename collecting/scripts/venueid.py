#!/usr/bin/env python3
"""Matches a located venue to its OpenStreetMap place, so the wheelchair tag can be read.
Usage: python3 venueid.py <folder> [--write] [--city <slug>]
For each place with a map location, no venue_id and no step-free fact: one name search (cached,
one request a second). A match is accepted only when the returned name is close to the place name
AND the returned point lies within 150 m of the record's own map location."""
import json
import math
import os
import re
import sys
import time
from collections import Counter

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import cities  # noqa: E402
import locate  # noqa: E402


def km(a, b, km_lon):
    return math.hypot((a["lat"] - b["lat"]) * 111, (a["lon"] - b["lon"]) * km_lon)


def main():
    city, args = cities.pop_city(sys.argv[1:])
    if not args:
        print(__doc__)
        return 2
    locate.configure(city)
    folder, write = args[0], "--write" in args
    rpath = os.path.join(folder, city.file("records"))
    rdoc = json.load(open(rpath, encoding="utf-8"))
    os.makedirs(os.path.dirname(locate.CACHE), exist_ok=True)
    cache = json.load(open(locate.CACHE, encoding="utf-8")) if os.path.exists(locate.CACHE) else {}
    did = Counter()
    for r in rdoc["records"]:
        if r.get("venue_id") or not r.get("map_location") or (r.get("access") or {}).get("step_free") is not None:
            continue
        short = re.split(r"[,(]| - ", r["place_name"])[0].strip()
        if not locate.words(short) or re.match(r"^\d", short) or short.lower().startswith(("meet", "corner")):
            did["no venue name"] += 1
            continue
        query = f"{short}{city.search_suffix}"
        ckey = f"name|{locate.fold(query)}"
        if ckey not in cache:
            try:
                url, results = locate.search(query)
                cache[ckey] = {"url": url, "results": [
                    {"lat": float(x["lat"]), "lon": float(x["lon"]), "name": x.get("name") or "", "display_name": x.get("display_name") or "",
                     "osm_type": x.get("osm_type"), "osm_id": x.get("osm_id"), "category": x.get("category"), "type": x.get("type")} for x in results]}
            except Exception as err:
                cache[ckey] = {"url": None, "results": [], "error": type(err).__name__}
            json.dump(cache, open(locate.CACHE, "w", encoding="utf-8"), ensure_ascii=False)
            time.sleep(1.1)
        hit = None
        for x in cache[ckey].get("results", []):
            want, got = locate.words(short), locate.words(x["name"] or x["display_name"].split(",")[0])
            if want and got and len(want & got) / len(want) >= 0.6 and x.get("category") not in {"highway", "boundary", "place"} \
                    and km(r["map_location"], x, city.km_per_degree_lon) <= 0.15 and x.get("osm_type") and x.get("osm_id"):
                hit = x
                break
        if hit:
            r["venue_id"] = f"osm:{hit['osm_type']}/{hit['osm_id']}"
            did["matched"] += 1
        else:
            did["no match"] += 1
    print(dict(did))
    if write:
        with open(rpath, "w", encoding="utf-8") as fh:
            json.dump(rdoc, fh, ensure_ascii=False, indent=1)
            fh.write("\n")
        print("written")


if __name__ == "__main__":
    sys.exit(main())
