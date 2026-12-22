#!/usr/bin/env python3
"""Finds the map location and the OpenStreetMap id of each place in the merged records.
Usage: python3 locate.py <folder with <prefix>-collected-records.json> [--write] [--city <slug>]

One lookup per distinct place, at most one request a second, through OpenStreetMap's
public search (Nominatim), limited to the city's map box (cities.py). A match is accepted only when it is
inside the city and either the address was searched or the returned name is close to the
place name. An unsure match leaves the record as it is. Results are cached in work/locate-cache.json
(work/locate-cache-<city>.json for a city other than San Francisco, in the working folder). The names whose
match was cleared in review are in collecting/register/locate-deny.json (San Francisco only)."""
import json
import os
import re
import subprocess
import sys
import time
import unicodedata
import urllib.parse
import urllib.request

import cities

HERE = os.path.dirname(os.path.abspath(__file__))  # collecting/scripts
WORK = os.getcwd()  # the working folder
BASE_DROP = {"the", "theatre", "theater", "club", "hall", "bar", "and", "of", "at", "room"}
# These are set by configure(city). San Francisco is the default.
CITY = cities.get(cities.DEFAULT_CITY)
CACHE = os.path.join(WORK, "work", CITY.locate_cache)
DENY = set()
UA = CITY.user_agent
DROP = set(BASE_DROP) | set(CITY.noise_words)


def configure(city):
    """Points this module at one city: its map box, search settings, cache and deny list."""
    global CITY, CACHE, DENY, UA, DROP
    CITY = city
    CACHE = os.path.join(os.getcwd(), "work", city.locate_cache)
    deny = os.path.join(os.path.dirname(HERE), "register", city.locate_deny) if city.locate_deny else None
    DENY = set(json.load(open(deny))) if deny and os.path.exists(deny) else set()
    UA = city.user_agent
    DROP = set(BASE_DROP) | set(city.noise_words)


configure(CITY)


def fold(text):
    text = unicodedata.normalize("NFKD", text or "").encode("ascii", "ignore").decode().lower()
    return re.sub(r"[^a-z0-9]+", " ", text).strip()


def words(text):
    return {w for w in fold(text).split() if w not in DROP and len(w) > 1}


def search(query):
    params = {"q": query, "format": "jsonv2", "limit": 3, "viewbox": CITY.viewbox, "bounded": 1, "addressdetails": 0}
    if CITY.country_codes:
        params["countrycodes"] = CITY.country_codes
    url = "https://nominatim.openstreetmap.org/search?" + urllib.parse.urlencode(params)
    out = subprocess.run(["curl", "-s", "--fail", "--max-time", "30", "-A", UA, url],
                         capture_output=True, text=True, check=True).stdout
    return url, json.loads(out)


def inside(lat, lon):
    return CITY.inside(lat, lon)


def main():
    city, args = cities.pop_city(sys.argv[1:])
    if not args:
        print(__doc__)
        return 2
    configure(city)
    folder, write = args[0], "--write" in args
    rec_path = os.path.join(folder, city.file("records"))
    ev_path = os.path.join(folder, city.file("evidence"))
    doc = json.load(open(rec_path, encoding="utf-8"))
    ev_doc = json.load(open(ev_path, encoding="utf-8"))
    os.makedirs(os.path.dirname(CACHE), exist_ok=True)
    cache = json.load(open(CACHE, encoding="utf-8")) if os.path.exists(CACHE) else {}

    def clean_address(addr):
        addr = re.sub(r"\s+", " ", addr).strip()
        if not re.search(city.address_pattern, addr.lower()):
            addr += city.search_suffix
        return addr

    stats = {"had": 0, "by_address": 0, "by_name": 0, "unsure": 0, "failed": 0}
    for rec in doc["records"]:
        if rec.get("map_location"):
            stats["had"] += 1
            continue
        name, addr = rec["place_name"], rec.get("address")
        tries = []
        if addr and re.search(r"\d", addr):
            tries.append(("address", clean_address(addr)))
        short = re.split(r"[,(]| - ", name)[0].strip()
        if fold(short) not in DENY:  # a name match that the first run's review cleared stays cleared
            tries.append(("name", f"{short}{city.search_suffix}"))
        hit = None
        for how, query in tries:
            ckey = f"{how}|{fold(query)}"
            if ckey not in cache:
                try:
                    url, results = search(query)
                    cache[ckey] = {"url": url, "results": [
                        {"lat": float(r["lat"]), "lon": float(r["lon"]), "name": r.get("name") or "",
                         "display_name": r.get("display_name") or "", "osm_type": r.get("osm_type"),
                         "osm_id": r.get("osm_id"), "category": r.get("category"), "type": r.get("type")} for r in results]}
                except Exception as err:  # network fault or refusal: leave the record as it is
                    cache[ckey] = {"url": None, "results": [], "error": type(err).__name__}
                json.dump(cache, open(CACHE, "w", encoding="utf-8"), ensure_ascii=False)
                time.sleep(1.1)
            entry = cache[ckey]
            if entry.get("error"):
                stats["failed"] += 1
                continue
            for r in entry["results"]:
                if not inside(r["lat"], r["lon"]):
                    continue
                if how == "address":
                    hit = (how, entry["url"], r)
                    break
                want, got = words(short), words(r["name"] or r["display_name"].split(",")[0])
                if want and got and len(want & got) / len(want) >= 0.6 and r.get("category") not in {"highway", "boundary", "place"}:
                    hit = (how, entry["url"], r)
                    break
            if hit:
                break
        if not hit:
            stats["unsure"] += 1
            continue
        how, url, r = hit
        stats["by_address" if how == "address" else "by_name"] += 1
        rec["map_location"] = {"lat": round(r["lat"], 5), "lon": round(r["lon"], 5)}
        if how == "name" and r.get("osm_type") and r.get("osm_id"):
            rec["venue_id"] = f"osm:{r['osm_type']}/{r['osm_id']}"
        ev = ev_doc["evidence"][rec["id"]]
        ev["facts"]["map_location"] = {"url": url, "quote": r["display_name"]}
        note = f"Map location from OpenStreetMap search by {how} on {city.run_date}."
        ev["notes"] = (ev.get("notes") + " " if ev.get("notes") else "") + note

    total = len(doc["records"])
    located = sum(1 for r in doc["records"] if r.get("map_location"))
    print(stats, f"| {located} of {total} records have a map location")
    if write:
        for path, d in ((rec_path, doc), (ev_path, ev_doc)):
            with open(path, "w", encoding="utf-8") as fh:
                json.dump(d, fh, ensure_ascii=False, indent=1)
                fh.write("\n")
        print("written")


if __name__ == "__main__":
    sys.exit(main())
