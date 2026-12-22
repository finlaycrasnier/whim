#!/usr/bin/env python3
"""Gives a map location to UK records that have a postcode in the address and no map location yet.

  python3 <repo>/collecting/scripts/postcodefill.py --city <slug> <folder> [--write]

Run it from the working folder, after locate.py and locfix.py. For each record with no map location:
1. Another record in the file with the same postcode and a map location: copy that point and its evidence.
2. Else ask postcodes.io for the postcode's centre, through fetch.py (robots.txt, pacing, one user agent).
A point outside the city's collecting area is not used. The evidence names the address it came from.
Without --write it prints the counts and changes no file. Pages are kept under raw/postcodes/.
"""
import json, os, re, subprocess, sys

import cities

HERE = os.path.dirname(os.path.abspath(__file__))
POSTCODE = re.compile(r"\b([A-Z]{1,2}\d[A-Z\d]?)\s*(\d[A-Z]{2})\b")


def postcode_of(address):
    m = POSTCODE.search((address or "").upper())
    return f"{m.group(1)} {m.group(2)}" if m else None


def lookup(code):
    """The centre of a postcode from postcodes.io, or None. Reads a saved answer when there is one."""
    out = os.path.join("raw", "postcodes", code.replace(" ", "") + ".json")
    url = "https://api.postcodes.io/postcodes/" + code.replace(" ", "")
    if not os.path.exists(out):
        os.makedirs(os.path.dirname(out), exist_ok=True)
        done = subprocess.run([sys.executable, os.path.join(HERE, "fetch.py"), url, "--out", out], capture_output=True, text=True)
        if done.returncode != 0 or not os.path.exists(out):
            return None
    try:
        result = json.load(open(out, encoding="utf-8")).get("result") or {}
    except ValueError:
        return None
    if result.get("latitude") is None or result.get("longitude") is None:
        return None
    return url, float(result["latitude"]), float(result["longitude"])


def main():
    city, args = cities.pop_city(sys.argv[1:])
    if not args:
        print(__doc__)
        return 2
    folder, write = args[0], "--write" in args
    rec_path = os.path.join(folder, city.file("records"))
    ev_path = os.path.join(folder, city.file("evidence"))
    doc = json.load(open(rec_path, encoding="utf-8"))
    ev_doc = json.load(open(ev_path, encoding="utf-8"))
    known = {}
    for rec in doc["records"]:
        code = postcode_of(rec.get("address"))
        if code and rec.get("map_location"):
            known.setdefault(code, (rec["map_location"], rec["id"]))
    stats = {"no postcode": 0, "copied": 0, "looked up": 0, "not found": 0, "outside the area": 0}
    for rec in doc["records"]:
        if rec.get("map_location"):
            continue
        code = postcode_of(rec.get("address"))
        if not code:
            stats["no postcode"] += 1
            continue
        if code in known:
            point, donor = dict(known[code][0]), known[code][1]
            src = ev_doc["evidence"].get(donor, {}).get("facts", {}).get("map_location")
            fact = dict(src, taken_from=donor) if isinstance(src, dict) else {"taken_from": donor}
            how, where = "copied", f"record {donor}, which has the same postcode"
        else:
            hit = lookup(code)
            if not hit:
                stats["not found"] += 1
                continue
            url, lat, lon = hit
            if not city.inside(lat, lon):
                stats["outside the area"] += 1
                continue
            point, how, where = {"lat": round(lat, 5), "lon": round(lon, 5)}, "looked up", "postcodes.io"
            fact = {"url": url, "quote": f"Postcode {code} in the address"}
            known[code] = (point, rec["id"])
        stats[how] += 1
        rec["map_location"] = point
        ev = ev_doc["evidence"][rec["id"]]
        ev["facts"]["map_location"] = fact
        note = f"Map location from the postcode {code} ({where}) on {city.run_date}."
        ev["notes"] = (ev.get("notes") + " " if ev.get("notes") else "") + note
    located = sum(1 for r in doc["records"] if r.get("map_location"))
    print(stats, f"| {located} of {len(doc['records'])} records have a map location")
    if write:
        for path, d in ((rec_path, doc), (ev_path, ev_doc)):
            text = open(path, encoding="utf-8").read()
            with open(path, "w", encoding="utf-8") as f:
                f.write(json.dumps(d, ensure_ascii=False, indent=1) + ("\n" if text.endswith("\n") else ""))
        print("written")
    else:
        print("dry run, nothing written (add --write)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
