#!/usr/bin/env python3
"""Step 8 of collecting, second pass. Replaces a blanket sentiment mark with the per-record
judgment in collecting/register/sentiment/out-*.json, keyed by "<batch>|<source key>".
Usage: python3 sentfill.py <folder with <prefix>-collected-records.json> [--write] [--city <slug>]
A city with no sentiment register (see cities.py) has nothing to do: the script says so and exits 0.
The public repo leaves the San Francisco judgments out. Without them the script stops and writes nothing."""
import glob
import json
import os
import sys
from collections import Counter

import cities

REGISTER = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "register")


def main():
    city, args = cities.pop_city(sys.argv[1:])
    if not args:
        print(__doc__)
        return 2
    if not city.sentiment_glob:
        print(f"No sentiment register for {city.name}: nothing to do, nothing written.")
        return 0
    register_paths = cities.register_files(city, city.sentiment_glob)
    if not register_paths:
        print(f"no input: collecting/register/{city.sentiment_glob} not found. The public repo leaves these files out.")
        return 1
    folder = args[0]
    write = "--write" in args
    rpath, epath = os.path.join(folder, city.file("records")), os.path.join(folder, city.file("evidence"))
    rdoc, edoc = json.load(open(rpath, encoding="utf-8")), json.load(open(epath, encoding="utf-8"))
    marks = {}
    for path in register_paths:
        for k, v in json.load(open(path, encoding="utf-8")).items():
            if isinstance(v, dict) and v.get("mark") in (1, 2, 3, 4, 5) and isinstance(v.get("reason"), str) and len(v["reason"]) > 12:
                marks[k] = v
    before, after, n = Counter(), Counter(), 0
    for r in rdoc["records"]:
        ev = edoc["evidence"][r["id"]]
        m = marks.get(f"{ev.get('batch')}|{ev.get('source_key')}")
        before[r["sentiment"]["mark"]] += 1
        if m:
            r["sentiment"] = {"mark": m["mark"], "reason": m["reason"].strip(), "date": city.run_date, "pages": []}
            n += 1
        after[r["sentiment"]["mark"]] += 1
    print(f"{len(marks)} judgments on file, {n} applied. Marks before {dict(sorted(before.items()))}, after {dict(sorted(after.items()))}")
    if write:
        with open(rpath, "w", encoding="utf-8") as fh:
            json.dump(rdoc, fh, ensure_ascii=False, indent=1)
            fh.write("\n")
        print("written")


if __name__ == "__main__":
    sys.exit(main())
