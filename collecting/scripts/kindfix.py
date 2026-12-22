#!/usr/bin/env python3
"""Sets the kind Film on film screenings. Usage: python3 kindfix.py <folder> [--write] [--city <slug>]
The collecting brief listed nine kinds and left Film out, so screenings were filed under Arts and
culture. Rule: every Arts and culture record from a cinema's programme is Film, a filmed theatre
broadcast shown in a cinema is Film, and the records listed in collecting/register/kind-film.json (read by eye,
keyed by batch and source key) are Film. A screening with a live score or a dance party stays Live shows.
A city with no such register (see cities.py) has nothing to do: the script says so and exits 0."""
import json
import os
import re
import sys
from collections import Counter

import cities

REGISTER = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "register")


def main():
    city, args = cities.pop_city(sys.argv[1:])
    if not args:
        print(__doc__)
        return 2
    if not city.kind_film:
        print(f"No film register for {city.name}: nothing to do, nothing written.")
        return 0
    folder, write = args[0], "--write" in args
    rpath, epath = os.path.join(folder, city.file("records")), os.path.join(folder, city.file("evidence"))
    rdoc, E = json.load(open(rpath, encoding="utf-8")), json.load(open(epath, encoding="utf-8"))["evidence"]
    listed = set(json.load(open(os.path.join(REGISTER, city.kind_film), encoding="utf-8")))
    did = Counter()
    for r in rdoc["records"]:
        ev = E[r["id"]]
        key = f"{ev.get('batch')}|{ev.get('source_key')}"
        why = None
        if ev.get("batch") == "film" and r["kind"] == "Arts and culture":
            why = "cinema programme"
        elif ev.get("batch") == "film" and re.match(r"(?i)(national theatre live|nt live)\b", r["title"]):
            why = "filmed theatre broadcast"
        elif key in listed:
            why = "listed after a read by eye"
        if why and r["kind"] != "Film":
            r["kind"] = "Film"
            did[why] += 1
    print(dict(did), "| kinds now:", Counter(r["kind"] for r in rdoc["records"]).most_common())
    if write:
        with open(rpath, "w", encoding="utf-8") as fh:
            json.dump(rdoc, fh, ensure_ascii=False, indent=1)
            fh.write("\n")
        print("written")


if __name__ == "__main__":
    sys.exit(main())
