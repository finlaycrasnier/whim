#!/usr/bin/env python3
"""Writes <prefix>-collected-id-register.json: each organiser and act id with the records that use it.
Usage: python3 idregister.py <folder with <prefix>-collected-records.json> [--city <slug>] [--old <folder>]
Then it checks that no record id is in two files: the collected records in the folder and the hand-made
records (<prefix>-records.json) in --old (default: planning/data in this repo). It exits 1 when one is."""
import json
import os
import sys
from collections import defaultdict

import cities

REPO_DATA = os.path.join(os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))), "planning", "data")
city, args = cities.pop_city(sys.argv[1:])
old_folder, args = cities.pop_option(args, "--old", REPO_DATA)
if len(args) < 1:
    print(__doc__)
    sys.exit(2)
folder = args[0]
records = json.load(open(os.path.join(folder, city.file("records")), encoding="utf-8"))["records"]
orgs, acts = defaultdict(list), defaultdict(list)
for r in records:
    if r.get("organiser_id"):
        orgs[r["organiser_id"]].append(r["id"])
    if r.get("act_id"):
        acts[r["act_id"]].append(r["id"])
doc = {"about": city.about["id-register"],
       "organisers": [{"id": k, "records": sorted(v)} for k, v in sorted(orgs.items())],
       "acts": [{"id": k, "records": sorted(v)} for k, v in sorted(acts.items())]}
with open(os.path.join(folder, city.file("id-register")), "w", encoding="utf-8") as fh:
    json.dump(doc, fh, ensure_ascii=False, indent=1)
    fh.write("\n")
print(len(orgs), "organisers,", len(acts), "acts")
faults = cities.check_ids(city, folder, old_folder)
if faults:
    print("ID CHECK FAILED:")
    for line in faults:
        print("  " + line)
    sys.exit(1)
print("id check: no id is in two files")
