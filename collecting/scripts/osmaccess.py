#!/usr/bin/env python3
"""Step 7 of collecting, second source for step-free access. For a venue already matched to an
OpenStreetMap place (venue_id "osm:<type>/<id>") whose records hold no step-free fact, read the
place's "wheelchair" tag from OpenStreetMap's public lookup service.

Usage: python3 osmaccess.py <folder with <prefix>-collected-records.json> [--write] [--city <slug>]

The venue's own statement always wins: this step only fills an empty fact. yes -> true, no -> false,
limited -> stays empty with the note in the access text. Up to 50 places per request, one request a
second, identified user agent, replies saved under raw/osm/ and cached in work/osm-tags.json
(work/osm-tags-<city>.json for a city other than San Francisco).
The tag is reported by map contributors, and the evidence says so.
Run it from the working folder: the cache and the saved replies live under it."""
import json
import os
import subprocess
import sys
import time
from collections import Counter

import cities

WORK = os.getcwd()  # the working folder
LETTER = {"node": "N", "way": "W", "relation": "R"}


def main():
    city, args = cities.pop_city(sys.argv[1:])
    if not args:
        print(__doc__)
        return 2
    cache_path = os.path.join(WORK, "work", city.osm_cache)
    ua = city.user_agent
    folder = args[0]
    write = "--write" in args
    rpath, epath = os.path.join(folder, city.file("records")), os.path.join(folder, city.file("evidence"))
    rdoc, edoc = json.load(open(rpath, encoding="utf-8")), json.load(open(epath, encoding="utf-8"))
    records, evidence = rdoc["records"], edoc["evidence"]
    cache = json.load(open(cache_path)) if os.path.exists(cache_path) else {}
    want = sorted({r["venue_id"] for r in records if (r.get("venue_id") or "").startswith("osm:")
                   and (r.get("access") or {}).get("step_free") is None} - set(cache))
    os.makedirs(os.path.join(WORK, "raw", "osm"), exist_ok=True)
    for i in range(0, len(want), 50):
        chunk = want[i:i + 50]
        ids = ",".join(LETTER[v[4:].split("/")[0]] + v.split("/")[1] for v in chunk)
        url = f"https://nominatim.openstreetmap.org/lookup?osm_ids={ids}&format=jsonv2&extratags=1&addressdetails=0"
        out = subprocess.run(["curl", "-s", "--fail", "--max-time", "40", "-A", ua, url], capture_output=True, text=True, check=True).stdout
        name = f"raw/osm/lookup-{int(time.time())}-{i // 50}.json"
        open(os.path.join(WORK, name), "w", encoding="utf-8").write(out)
        got = {f"osm:{x['osm_type']}/{x['osm_id']}": x for x in json.loads(out)}
        for v in chunk:
            x = got.get(v)
            cache[v] = {"url": url, "file": name, "name": (x or {}).get("name"), "wheelchair": ((x or {}).get("extratags") or {}).get("wheelchair")}
        json.dump(cache, open(cache_path, "w"), indent=1)
        time.sleep(1.1)
    did = Counter()
    for r in records:
        v = r.get("venue_id")
        if not v or v not in cache or (r.get("access") or {}).get("step_free") is not None:
            continue
        tag = cache[v]["wheelchair"]
        did[f"tag {tag}"] += 1
        if tag not in ("yes", "no", "limited"):
            continue
        acc = dict(r.get("access") or {})
        note = {"yes": "OpenStreetMap lists the place as wheelchair accessible.", "no": "OpenStreetMap lists the place as not wheelchair accessible.",
                "limited": "OpenStreetMap lists the place as having limited wheelchair access."}[tag]
        if tag != "limited":
            acc["step_free"] = tag == "yes"
        acc["text"] = acc.get("text") or note
        r["access"] = acc
        ev = evidence[r["id"]]
        ev.setdefault("facts", {})["access_notes"] = {"url": cache[v]["url"], "quote": f'"wheelchair":"{tag}"',
                                                      "from": "OpenStreetMap, reported by map contributors"}
        if tag != "limited" and "step-free" in ev.get("empty", {}):
            ev["empty"].pop("step-free")
            if not ev["empty"]:
                ev.pop("empty")
    print(f"{len(want)} places looked up now, {len(cache)} cached; records by tag: {dict(did)}")
    if write:
        for path, doc in ((rpath, rdoc), (epath, edoc)):
            with open(path, "w", encoding="utf-8") as fh:
                json.dump(doc, fh, ensure_ascii=False, indent=1)
                fh.write("\n")
        print("written")
    return 0


if __name__ == "__main__":
    sys.exit(main())
