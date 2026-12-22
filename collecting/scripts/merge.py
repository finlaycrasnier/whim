#!/usr/bin/env python3
"""Joins the checked batches in out/ into one set of records.
Usage: python3 merge.py <output folder> [--write] [--city <slug>]
Only San Francisco had a first merge; another city exits 0 with a note. Use merge2.py --city <slug> for its first run.
Run it from the working folder: it reads the batches in out/ there.
Without --write it only prints the plan: counts, merges and unsure pairs.

Merge rule (step 5 of collecting): candidates share a place and a first start time.
A confident match merges, an unsure one does not. Per record, the official page beats the
ticket seller, which beats a listing site. The losing record is kept in the merged file
with a pointer to the record that stays."""
import json
import os
import re
import sys
import unicodedata
from collections import defaultdict

import cities

WORK = os.getcwd()  # the working folder
ROLE_RANK = {"official page": 0, "ticket seller": 1, "listing site": 2}
STOP = {"the", "a", "an", "and", "with", "at", "in", "of", "presents", "live", "show", "night", "tour",
        "sf", "san", "francisco", "feat", "featuring", "special", "guests", "guest", "w", "dj", "set"}
FIRST_ID = 31


def fold(text):
    text = unicodedata.normalize("NFKD", text or "").encode("ascii", "ignore").decode().lower()
    return re.sub(r"[^a-z0-9]+", " ", text).strip()


def place_key(name):
    words = [w for w in fold(name).split() if w not in {"the", "sf", "san", "francisco", "theatre", "theater", "club", "hall"}]
    return " ".join(words) or fold(name)


def tokens(title):
    return {w for w in fold(title).split() if w not in STOP and len(w) > 1}


def first_start(rec):
    starts = sorted(s["start"] for s in rec["time"]["sessions"])
    return starts[0] if starts else None


def rank(rec, evidence):
    roles = [ROLE_RANK.get(s.get("role"), 3) for s in evidence.get("sources", [])]
    return min(roles) if roles else 3


def similar(a, b):
    ta, tb = tokens(a["title"]), tokens(b["title"])
    if not ta or not tb:
        return 0.0
    return len(ta & tb) / min(len(ta), len(tb))


def main():
    city, args = cities.pop_city(sys.argv[1:])
    if cities.not_for_city(city, "The first merge", "first_merge"):
        return 0
    if not args:
        print(__doc__)
        return 2
    out_dir, write = args[0], "--write" in args
    items = []
    reports = []
    for name in sorted(os.listdir(os.path.join(WORK, "out"))):
        if not name.endswith(".json"):
            continue
        slug = name[:-5]
        batch = json.load(open(os.path.join(WORK, "out", name), encoding="utf-8"))
        for row in batch["source_report"]:
            reports.append({"batch": slug, **row})
        for rec in batch["records"]:
            items.append({"slug": slug, "rec": rec, "ev": batch["evidence"][rec["key"]],
                          "text": batch["source_text"][rec["key"]]})
    print(f"{len(items)} records in {len({i['slug'] for i in items})} batches")

    # Group candidates: same place and same first start, or the same link.
    groups = defaultdict(list)
    for idx, item in enumerate(items):
        start = first_start(item["rec"])
        if start:
            groups[("slot", place_key(item["rec"]["place_name"]), start)].append(idx)
    by_link = defaultdict(list)
    for idx, item in enumerate(items):
        by_link[item["rec"]["link"].rstrip("/").lower()].append(idx)

    loser_of = {}
    unsure = []

    def settle(a, b, why):
        ia, ib = items[a], items[b]
        ra, rb = rank(ia["rec"], ia["ev"]), rank(ib["rec"], ib["ev"])
        keep, lose = (a, b) if ra <= rb else (b, a)
        while keep in loser_of:
            keep = loser_of[keep]
        if lose != keep and lose not in loser_of:
            loser_of[lose] = keep
            print(f"  merge ({why}): '{items[lose]['rec']['title'][:50]}' [{items[lose]['slug']}] -> '{items[keep]['rec']['title'][:50]}' [{items[keep]['slug']}]")

    for (kind, place, start), members in groups.items():
        for i in range(len(members)):
            for j in range(i + 1, len(members)):
                a, b = members[i], members[j]
                if items[a]["slug"] == items[b]["slug"]:
                    continue  # one source lists two things in one slot: not the same thing
                score = similar(items[a]["rec"], items[b]["rec"])
                if score >= 0.6:
                    settle(a, b, f"same place and start, titles {score:.2f}")
                else:
                    unsure.append((a, b, score))
    for link, members in by_link.items():
        if len(members) > 1:
            for other in members[1:]:
                a, b = members[0], other
                if first_start(items[a]["rec"]) == first_start(items[b]["rec"]) and items[a]["slug"] != items[b]["slug"]:
                    settle(a, b, "same link and start")

    print(f"{len(loser_of)} merged, {len(unsure)} unsure pairs left apart")
    for a, b, score in unsure:
        print(f"  unsure {score:.2f}: '{items[a]['rec']['title'][:45]}' [{items[a]['slug']}] | '{items[b]['rec']['title'][:45]}' [{items[b]['slug']}] @ {items[a]['rec']['place_name']} {first_start(items[a]['rec'])}")

    kept = [i for i in range(len(items)) if i not in loser_of]
    kept.sort(key=lambda i: (first_start(items[i]["rec"]) or "9999", items[i]["rec"]["title"]))
    ids = {}
    for n, idx in enumerate(kept):
        ids[idx] = f"sf{FIRST_ID + n:04d}"
    events = sum(1 for i in kept if items[i]["rec"]["time"]["sessions"])
    print(f"{len(kept)} records kept: {events} with dated sessions, {len(kept) - events} standing")
    by_kind = defaultdict(int)
    for i in kept:
        by_kind[items[i]["rec"]["kind"]] += 1
    print("by kind:", dict(sorted(by_kind.items(), key=lambda kv: -kv[1])))
    marks = defaultdict(int)
    for i in kept:
        marks[items[i]["rec"]["sentiment"]["mark"]] += 1
    print("sentiment marks:", dict(sorted(marks.items())))

    if not write:
        return 0

    os.makedirs(out_dir, exist_ok=True)
    records, evidence, source_text, merged = [], {}, {}, []
    for idx in kept:
        item = items[idx]
        rec = dict(item["rec"])
        key = rec.pop("key")
        new = {"id": ids[idx]}
        new.update(rec)
        records.append(new)
        ev = dict(item["ev"])
        ev["source_key"] = key
        ev["batch"] = item["slug"]
        evidence[ids[idx]] = ev
        ev_time = (item["ev"].get("facts") or {}).get("time") or {}
        source_text[ids[idx]] = {"url": ev_time.get("url") or item["rec"].get("link"),
                                 "fetched": item["ev"].get("checked"), "text": item["text"]}
    for lose, keep in loser_of.items():
        while keep in loser_of:
            keep = loser_of[keep]
        item = items[lose]
        merged.append({"merged_into": ids[keep], "source_key": item["rec"]["key"], "batch": item["slug"],
                       "record": item["rec"], "evidence": item["ev"]})

    def dump(name, doc):
        with open(os.path.join(out_dir, name), "w", encoding="utf-8") as fh:
            json.dump(doc, fh, ensure_ascii=False, indent=1)
            fh.write("\n")

    dump("sf-collected-records.json", {
        "about": "San Francisco activities and events collected on 2026-12-10 by research agents that followed the nine collecting steps by hand, from public pages read while logged out. Same typed record as sf-records.json, with four more fields: address (as the source states it), after_dark, last_checked and sentiment (a mark from 1 to 5 by judgment, with a reason). null means unknown. Times are local to San Francisco. Ids continue from the 30 hand-made records. venue_id is null until a later pass matches each place. Each fact's page and quote are in sf-collected-evidence.json, and a checker confirmed that every quote is on the saved page.",
        "records": records})
    dump("sf-collected-evidence.json", {
        "about": "Evidence log for sf-collected-records.json, keyed by record id: the page and a word-for-word quote for each fact, the pages each record was read from, and the batch and source key it came from. Checked on 2026-12-10.",
        "evidence": evidence})
    dump("sf-collected-source-text.json", {
        "about": "Source text for sf-collected-records.json, keyed by record id: the part of the source about that activity only, as found, with markup removed. Not rewritten.",
        "texts": source_text})
    dump("sf-collected-merged.json", {
        "about": "Records that lost a merge on 2026-12-10, each with a pointer to the record that stays. Kept so a later run that meets the same source item does not create the duplicate again.",
        "merged": merged})
    dump("sf-collected-sources.json", {
        "about": "One row per source read on 2026-12-10: how it was read, its status with a reason, and its item counts.",
        "sources_register": [{"name": r["source"], "url": r["url"], "read_method": r["read_method"], "status": r["status"],
                              "reason": r["reason"], "items_seen": r.get("items_seen"), "items_kept": r.get("items_kept"),
                              "batch": r["batch"], "tested": "2026-12-10"} for r in reports]})
    print(f"wrote {len(records)} records to {out_dir}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
