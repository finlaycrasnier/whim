#!/usr/bin/env python3
"""Second merge. Joins the checked batches in out2/ into one set of records, keeps every id the
first merge gave, and fills a kept record's empty facts from the duplicates merged into it.
Usage: python3 merge2.py <output folder> [--write] [--prev <folder>] [--city <slug>] [--batch-dir <name>]
                         [--take-over [--old <folder>] [--in-place]]
Without --write it only prints the plan: counts, merges, takeovers and unsure pairs.
Run it from the working folder: it reads the batches in out2/ there (the city's batch folder, or the
folder --batch-dir names). --prev names the folder of the last merge that was loaded (default:
planning/data in this repo). --city picks the city (default san_francisco): file names, id prefix,
first id, dates, zone and currency come from its profile in cities.py. Two small inputs come from
collecting/register/ when the profile names them: key-alias.json (required for San Francisco) and
drop-keys.json (optional).

First run for a city: when --prev holds no <prefix>-collected-* file, the previous set is empty and
new ids start at the city's first id. Only a city whose profile allows it may do this.

--take-over: a merged record that is the same activity as a hand-made record in --old (default: the
--prev folder) takes that record's id. The hand-made record, its evidence and its source text are removed
from <prefix>-records.json, <prefix>-evidence.json and <prefix>-source-text.json. With --write the
trimmed copies of those three files go into the output folder, next to the merged files, and --old stays
as it was, so the step can run again. With --in-place the files in --old are changed instead.
Same activity means the same place name and the same title (lower case, punctuation ignored), or the
same link (scheme, www. and a trailing slash ignored) with the same place (place name, address, or map
points within 300 m) or a close title. A shared link with neither is reported and left alone, and so is
a link that fits several records equally.
Each takeover is printed. Nothing is written without --write. After the write the script checks that no
id is in two files and exits 1 when one is.

Merge rule (step 5 of collecting): candidates share a place and a first start time.
A confident match merges, an unsure one does not. Per record, the official page beats the
ticket seller, which beats a listing site. The losing record is kept in the merged file
with a pointer to the record that stays."""
import difflib
import json
import math
import os
import re
import sys
import unicodedata
from collections import defaultdict

import cities  # noqa: E402  cities.py, next to this script

REGISTER = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "register")
ROLE_RANK = {"official page": 0, "ticket seller": 1, "listing site": 2}
BASE_STOP = {"the", "a", "an", "and", "with", "at", "in", "of", "presents", "live", "show", "night", "tour",
             "feat", "featuring", "special", "guests", "guest", "w", "dj", "set"}
PLACE_DROP = {"the", "theatre", "theater", "club", "hall"}
STOP = set(BASE_STOP)        # set by configure(): the base words and the city's own name
PLACE_STOP = set(PLACE_DROP)
PREV = os.path.join(os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))), "planning", "data")


def configure(city):
    """Sets the words that are ignored when titles and place names are compared."""
    STOP.clear()
    STOP.update(BASE_STOP, city.noise_words)
    PLACE_STOP.clear()
    PLACE_STOP.update(PLACE_DROP, city.noise_words)


configure(cities.get(cities.DEFAULT_CITY))
FILL = [  # record field, test for empty, evidence fact names that travel with it
    ("price", lambda r: (r.get("price") or {}).get("amount") is None, ["price_now"]),
    ("restrictions", lambda r: (r.get("restrictions") or {}).get("min_age") is None, ["restrictions"]),
    ("address", lambda r: not r.get("address"), ["address"]),
    ("map_location", lambda r: not r.get("map_location"), ["map_location"]),
    ("photo", lambda r: not r.get("photo"), []),
    ("duration_minutes", lambda r: not r.get("duration_minutes"), ["duration"]),
    ("booking", lambda r: (r.get("booking") or {}).get("required") is None, ["book_ahead_by"]),
    ("access", lambda r: (r.get("access") or {}).get("step_free") is None, ["access_notes"]),
    ("genre", lambda r: not r.get("genre"), ["genre"]),
]


def fill_from(rec, ev, donor, donor_ev, label, filled):
    """Copies a fact the record lacks from a donor record, with the donor's evidence."""
    for field, empty, facts in FILL:
        if empty(rec) and not empty(donor):
            rec[field] = donor[field]
            for name in facts:
                if name in (donor_ev.get("facts") or {}):
                    ev.setdefault("facts", {})[name] = dict(donor_ev["facts"][name], taken_from=label)
            filled[field] += 1
    ends = {s["start"]: s.get("end") for s in donor["time"]["sessions"] if s.get("end")}
    for s in rec["time"]["sessions"]:
        if not s.get("end") and s["start"] in ends:
            s["end"] = ends[s["start"]]
            filled["session end"] += 1
    known = {(x.get("url"), x.get("role")) for x in ev.get("sources", [])}
    for x in donor_ev.get("sources", []):
        if (x.get("url"), x.get("role")) not in known:
            ev.setdefault("sources", []).append(x)


def fold(text):
    text = unicodedata.normalize("NFKD", text or "").encode("ascii", "ignore").decode().lower()
    return re.sub(r"[^a-z0-9]+", " ", text).strip()


def place_key(name):
    words = [w for w in fold(name).split() if w not in PLACE_STOP]
    return " ".join(words) or fold(name)


def tokens(title):
    return {w for w in fold(title).split() if w not in STOP and len(w) > 1}


def first_start(rec):
    starts = sorted(s["start"] for s in rec["time"]["sessions"])
    return starts[0] if starts else None


def rank(rec, evidence):
    roles = [ROLE_RANK.get(s.get("role"), 3) for s in evidence.get("sources", [])]
    return min(roles) if roles else 3


def close(x, y):
    """Same word, allowing a typing slip in a word of five letters or more."""
    return x == y or (min(len(x), len(y)) >= 5 and difflib.SequenceMatcher(None, x, y).ratio() >= 0.8)


HEAD_SPLIT = re.compile(r",|\bwith\b|\bw/|\bft\b|\bfeat\b| - | – |:|\+|&|\band\b|\bpresents?\b|\bpresented\b", re.I)


def similar(a, b):
    """Share of the shorter title's words found in the longer one. Two more signals, both from the
    second run's unsure pairs: a listing site misspells names ("Jess Wiliamson"), and a venue titles
    a show by its tour while a listing names the first act ("JD McPherson, Melissa Carper")."""
    ta, tb = tokens(a["title"]), tokens(b["title"])
    if not ta or not tb:
        return 0.0
    if fold(a["title"]).replace(" ", "") == fold(b["title"]).replace(" ", ""):
        return 1.0
    small, big = sorted((ta, tb), key=len)
    score = sum(1 for x in small if any(close(x, y) for y in big)) / len(small)
    for x, y in ((a, b), (b, a)):
        head = [w for w in fold(HEAD_SPLIT.split(x["title"], maxsplit=1)[0]).split() if w not in STOP and len(w) > 1]
        other = fold(y["title"]).split()
        if head and (len(head) >= 2 or len(head[0]) >= 6) and all(any(close(w, t) for t in other) for w in head):
            score = max(score, 0.8)
        elif len(head) >= 2 and any(w in other for w in head) and all(
                any(w == t or (len(w) >= 4 and difflib.SequenceMatcher(None, w, t).ratio() >= 0.8) for t in other) for w in head):
            score = max(score, 0.8)  # one name exact, the other a slip: "Tomm Lefroy", "Jason Lyte"
    return score


def norm_link(url):
    """A link with the scheme, a leading www. and a trailing slash removed, and the host in lower case."""
    url = (url or "").strip()
    url = re.sub(r"^[a-zA-Z][a-zA-Z0-9+.-]*://", "", url)
    host, sep, rest = url.partition("/")
    host = host.lower()
    if host.startswith("www."):
        host = host[4:]
    return (host + sep + rest).rstrip("/")


def same_place(a, b):
    """Same place name, same address, or map points within 300 m when both have one."""
    if place_key(a.get("place_name")) and place_key(a.get("place_name")) == place_key(b.get("place_name")):
        return True
    if fold(a.get("address")) and fold(a.get("address")) == fold(b.get("address")):
        return True
    pa, pb = a.get("map_location"), b.get("map_location")
    if pa and pb:
        dlon = (pa["lon"] - pb["lon"]) * math.cos(math.radians((pa["lat"] + pb["lat"]) / 2))
        return 111.2 * math.hypot(pa["lat"] - pb["lat"], dlon) <= 0.3
    return False


def plan_takeovers(candidates, old_records):
    """Decides which merged record takes which hand-made id.
    candidates: a list of (index, [{link, place_name, title}, ...]) with one entry per record that was
      merged into the kept record (the kept one included), in the order the records are kept.
    old_records: the hand-made records ({id, link, place_name, title, ...}).
    Returns (taken, notes). taken maps an index to (old id, reason). notes are lines for the person to read.
    A record that matches more than one hand-made record is left alone and reported. When two or more
    records fit one hand-made record, the one that matches by link and by place and title wins; if they
    fit equally, none takes it and the notes say so."""
    by_link, by_name = defaultdict(list), defaultdict(set)
    for old in old_records:
        if old.get("link"):
            by_link[norm_link(old["link"])].append(old)
        by_name[(fold(old.get("place_name")), fold(old.get("title")))].add(old["id"])
    title_of = {old["id"]: old.get("title") for old in old_records}
    proposals, notes = [], []
    for order, (idx, members) in enumerate(candidates):
        link_ids, name_ids, link_only = set(), set(), set()
        for m in members:
            for old in by_link.get(norm_link(m["link"]), []) if m.get("link") else []:
                if same_place(m, old) or similar({"title": m.get("title")}, {"title": old.get("title")}) >= 0.8:
                    link_ids.add(old["id"])
                else:
                    link_only.add(old["id"])
            name_ids |= by_name.get((fold(m.get("place_name")), fold(m.get("title"))), set())
        for old_id in sorted(link_only - link_ids - name_ids):
            notes.append(f"  NOT taken over: '{members[0]['title'][:50]}' has the link of {old_id} ({title_of[old_id]}) but not its place or title")
        both = link_ids & name_ids
        if both:
            pool, strength, why = both, 2, "same link, same place and title"
        elif link_ids:
            pool, strength, why = link_ids, 1, "same link and place or title"
        elif name_ids:
            pool, strength, why = name_ids, 1, "same place and title"
        else:
            continue
        if len(pool) > 1:
            names = ", ".join(f"{i} ({title_of[i]})" for i in sorted(pool))
            notes.append(f"  NOT taken over: '{members[0]['title'][:50]}' matches {len(pool)} hand-made records ({why}): {names}")
            continue
        proposals.append((-strength, order, idx, next(iter(pool)), why))
    taken = {}
    wanted = defaultdict(list)
    for strength, order, idx, old_id, why in proposals:
        wanted[old_id].append((strength, order, idx, why))
    heads = {idx: members[0]["title"] for idx, members in candidates}
    for old_id, rows in sorted(wanted.items()):
        rows.sort()
        best = [r for r in rows if r[0] == rows[0][0]]
        if len(best) > 1:  # several records fit equally well: guessing would give the id to the wrong one
            names = "; ".join(f"'{heads[r[2]][:40]}'" for r in best[:4]) + (" ..." if len(best) > 4 else "")
            notes.append(f"  NOT taken over: {old_id} ({title_of[old_id]}) fits {len(best)} records equally ({best[0][3]}): {names}")
            continue
        taken[best[0][2]] = (old_id, best[0][3])
        for _, _, idx, _ in rows[1:]:
            notes.append(f"  NOT taken over: '{heads[idx][:50]}' also matches {old_id}, which fits '{heads[best[0][2]][:40]}' better")
    return taken, notes


def read_json_if(path):
    return json.load(open(path, encoding="utf-8")) if os.path.exists(path) else None


def write_like(path, doc, original_text):
    """Writes doc in the repo's JSON layout. The file ends with a newline only when it did before."""
    text = json.dumps(doc, ensure_ascii=False, indent=1) + ("\n" if original_text.endswith("\n") else "")
    with open(path, "w", encoding="utf-8") as fh:
        fh.write(text)


def trim_old_files(city, old_folder, ids, write, to_folder=None):
    """Removes the hand-made records in ids, with their evidence and source text, from the three
    hand-made files in old_folder, and writes the trimmed files to to_folder (default: old_folder itself).
    Returns lines that say what was done (or would be)."""
    to_folder = to_folder or old_folder
    lines = []
    for kind in ("records", "evidence", "source-text"):
        path = os.path.join(old_folder, city.old_file(kind))
        if not os.path.exists(path):
            lines.append(f"  {city.old_file(kind)}: not in {old_folder}, nothing to remove")
            continue
        raw = open(path, encoding="utf-8").read()
        doc = json.loads(raw)
        if kind == "records":
            before = len(doc["records"])
            doc["records"] = [r for r in doc["records"] if r["id"] not in ids]
            removed = before - len(doc["records"])
        else:
            table = doc["evidence"] if kind == "evidence" else (doc["texts"] if isinstance(doc.get("texts"), dict) else doc)
            removed = 0
            for rid in ids:
                if table.pop(rid, None) is not None:
                    removed += 1
        lines.append(f"  {city.old_file(kind)}: {removed} removed" + ("" if write else " (dry run)"))
        if write and removed:
            os.makedirs(to_folder, exist_ok=True)
            write_like(os.path.join(to_folder, city.old_file(kind)), doc, raw)
    return lines


def load_prev(city, prev):
    """The last loaded merge: (evidence, records by id, merged list, first_run). A first run has no
    <prefix>-collected-* file in prev. Only a city whose profile allows it may start that way."""
    names = {k: os.path.join(prev, city.file(k)) for k in ("evidence", "records", "merged")}
    present = {k: os.path.exists(p) for k, p in names.items()}
    if not os.path.isdir(prev):
        raise ValueError(f"--prev {prev} is not a folder. Nothing was written.")
    if not any(present.values()):
        if not city.first_run_ok:
            raise ValueError(f"{names['records']} is missing. {city.name} has been loaded before, so --prev must hold its last load. Nothing was written.")
        print(f"FIRST RUN for {city.name}: no {city.prefix}-collected-* file in {prev}. The previous set is empty; "
              f"new ids start at {city.new_id(city.first_id)}.")
        return {}, {}, [], True
    missing = [os.path.basename(p) for k, p in names.items() if not present[k]]
    if missing:
        raise ValueError(f"{prev} holds part of the last load only: {', '.join(missing)} is missing. Nothing was written.")
    ev = json.load(open(names["evidence"], encoding="utf-8"))["evidence"]
    recs = {r["id"]: r for r in json.load(open(names["records"], encoding="utf-8"))["records"]}
    merged = json.load(open(names["merged"], encoding="utf-8"))["merged"]
    return ev, recs, merged, False


def main(argv=None):
    argv = list(sys.argv[1:] if argv is None else argv)
    city, argv = cities.pop_city(argv)
    configure(city)
    prev_opt, argv = cities.pop_option(argv, "--prev", PREV)
    batch_dir, argv = cities.pop_option(argv, "--batch-dir", city.batch_dir)
    old_opt, argv = cities.pop_option(argv, "--old", None)
    write, take_over, in_place = "--write" in argv, "--take-over" in argv, "--in-place" in argv
    argv = [a for a in argv if a not in ("--write", "--take-over", "--in-place")]
    if not argv:
        print(__doc__)
        return 2
    out_dir = argv[0]
    work = os.getcwd()  # the working folder
    prev = prev_opt  # the last merge that was loaded: every id it gave is kept
    old_folder = old_opt or prev
    batch_path = os.path.join(work, batch_dir)
    if not os.path.isdir(batch_path):
        print(f"no input: {batch_path} is not a folder. Run this from the working folder that holds {batch_dir}/.")
        return 1
    try:
        prev_ev, prev_recs, prev_merged, first_run = load_prev(city, prev)
    except ValueError as stop:
        # A missing source text is named first, as before the first-run rule existed.
        prev_text_path = os.path.join(prev, city.file("source-text"))
        if write and os.path.isdir(prev) and not os.path.exists(prev_text_path):
            print(f"{prev_text_path} is missing. --write needs it to carry over the source text of records this run drops. Nothing was written.")
            return 1
        print(stop)
        return 1
    # The public repo has no source-text files. A dry run does not read this one, and a write needs it
    # unless this is a first run (nothing to carry over).
    prev_text_path = os.path.join(prev, city.file("source-text"))
    if write and not first_run and not os.path.exists(prev_text_path):
        print(f"{prev_text_path} is missing. --write needs it to carry over the source text of records this run drops. Nothing was written.")
        return 1
    items = []
    reports = []
    dropped_keys = set()
    dropped = []  # out of scope: an online-only event, or a key an admin listed after a read
    DROP_KEYS = set()
    for name in ([city.drop_keys] if city.drop_keys else []):
        drop_path = os.path.join(REGISTER, name)
        if os.path.exists(drop_path):
            DROP_KEYS |= set(json.load(open(drop_path, encoding="utf-8")))
    ONLINE = re.compile(r"(?i)\b(virtual|via zoom|online event|online only|webinar)\b")
    for name in sorted(os.listdir(batch_path)):
        if not name.endswith(".json"):
            continue
        slug = name[:-5]
        batch = json.load(open(os.path.join(batch_path, name), encoding="utf-8"))
        for row in batch["source_report"]:
            reports.append({"batch": slug, **row})
        for rec in batch["records"]:
            if rec["key"] in DROP_KEYS or ONLINE.search(f"{rec.get('address') or ''} | {rec.get('place_name') or ''}"):
                dropped.append(f"{slug}: {rec['key']} | {rec['title'][:50]}")
                dropped_keys.add((slug, rec["key"]))
                continue
            items.append({"slug": slug, "rec": rec, "ev": batch["evidence"][rec["key"]],
                          "text": batch["source_text"][rec["key"]]})
    print(f"{len(items)} records in {len({i['slug'] for i in items})} batches")
    print(f"{len(dropped)} dropped as out of scope:", dropped)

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
    # A stored record keeps its place: when one copy is the record the last load stored, it stays the
    # kept copy, and the other copy only fills its empty facts. Otherwise titles and kinds change
    # between loads for no reason a user could see.
    stored = {(e["batch"], e["source_key"]) for e in prev_ev.values()}

    def settle(a, b, why):
        ia, ib = items[a], items[b]
        ra, rb = rank(ia["rec"], ia["ev"]), rank(ib["rec"], ib["ev"])
        keep, lose = (a, b) if ra <= rb else (b, a)
        sa, sb = (ia["slug"], ia["rec"]["key"]) in stored, (ib["slug"], ib["rec"]["key"]) in stored
        if sa != sb:
            keep, lose = (a, b) if sa else (b, a)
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
    id_of_key = {(e["batch"], e["source_key"]): rid for rid, e in prev_ev.items()}
    for m in prev_merged:
        id_of_key.setdefault((m["batch"], m["source_key"]), m["merged_into"])
    alias_path = os.path.join(REGISTER, city.key_alias) if city.key_alias else None
    alias = json.load(open(alias_path, encoding="utf-8")) if alias_path and os.path.exists(alias_path) else {}
    for batch, pairs in alias.items():  # a corrected record keeps the id of the record it corrects
        for new_key, old_key in pairs.items():
            if (batch, old_key) in id_of_key:
                id_of_key[(batch, new_key)] = id_of_key[(batch, old_key)]
    members = defaultdict(list)
    for idx in range(len(items)):
        top = idx
        while top in loser_of:
            top = loser_of[top]
        members[top].append(idx)
    ids, used = {}, set()
    for idx in kept:
        have = sorted({id_of_key[(items[m]["slug"], items[m]["rec"]["key"])] for m in members[idx]
                       if (items[m]["slug"], items[m]["rec"]["key"]) in id_of_key})
        have = [h for h in have if h not in used]
        if have:
            ids[idx] = have[0]
            used.add(have[0])
    # Takeover: a record with no id yet that is the same activity as a hand-made record takes its id.
    old_records = []
    if take_over:
        old_doc = read_json_if(os.path.join(old_folder, city.old_file("records")))
        old_records = old_doc["records"] if old_doc else []
        print(f"takeover: {len(old_records)} hand-made records in {os.path.join(old_folder, city.old_file('records'))}")
    candidates = [(idx, [dict(items[m]["rec"]) for m in members[idx]]) for idx in kept if idx not in ids]
    for idx in kept:  # a record that already has an id cannot take one: say so when it matches
        if take_over and idx in ids:
            hit, _ = plan_takeovers([(idx, [dict(items[m]["rec"]) for m in members[idx]])], [o for o in old_records if o["id"] != ids[idx]])
            if idx in hit:
                print(f"  NOT taken over: '{items[idx]['rec']['title'][:50]}' already has the id {ids[idx]} and also matches {hit[idx][0]}")
    taken, notes = plan_takeovers(candidates, old_records) if take_over else ({}, [])
    old_title = {o["id"]: o.get("title") for o in old_records}
    for idx, (old_id, why) in sorted(taken.items(), key=lambda kv: kept.index(kv[0])):
        ids[idx] = old_id
        used.add(old_id)
        print(f"  {'takes over' if write else 'would take over'} {old_id}: '{items[idx]['rec']['title'][:50]}' [{items[idx]['slug']}] ({why}; old title '{(old_title.get(old_id) or '')[:50]}')")
    for line in notes:
        print(line)
    if take_over:
        print(f"takeover: {len(taken)} of {len(old_records)} hand-made records taken over, {len(old_records) - len(taken)} stay")
    numbers = [int(r[len(city.id_prefix):]) for r in prev_recs if r[len(city.id_prefix):].isdigit()]
    next_n = max([city.first_id - 1] + numbers) + 1
    fresh = 0
    for idx in kept:
        if idx not in ids:
            ids[idx] = city.new_id(next_n)
            next_n += 1
            fresh += 1
    gone = sorted(set(prev_recs) - set(ids.values()))
    over = f"{len(taken)} taken over, " if take_over else ""
    print(f"ids: {len(kept) - fresh - len(taken)} kept from the first merge, {over}{fresh} new, {len(gone)} first-merge records not in this run: {gone[:40]}")
    # No id may sit in two files. Check the plan before anything is written.
    still_old = {o["id"] for o in old_records} - {i for i, _ in taken.values()}
    final_ids = list(ids.values()) + [g for g in gone]
    clash = sorted({i for i in final_ids if final_ids.count(i) > 1} | (set(final_ids) & still_old))
    if clash:
        print(f"ID CHECK FAILED: these ids would be in two places: {clash}. Nothing was written.")
        return 1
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
    filled = defaultdict(int)
    for idx in kept:
        item = items[idx]
        rec = dict(item["rec"])
        key = rec.pop("key")
        new = {"id": ids[idx]}
        new.update(rec)
        records.append(new)
        ev = json.loads(json.dumps(item["ev"]))
        ev["source_key"] = key
        ev["batch"] = item["slug"]
        if idx in taken:
            ev["notes"] = ((ev.get("notes") or "") + f" Took the id of the hand-made record {taken[idx][0]} ({taken[idx][1]}).").strip()
        new["time"] = json.loads(json.dumps(new["time"]))
        for m in members[idx]:
            if m != idx:
                fill_from(new, ev, items[m]["rec"], items[m]["ev"], f"{items[m]['slug']}: {items[m]['rec']['key']}", filled)
        old = prev_recs.get(ids[idx])
        if old:  # facts a later pass set on the first merge: map lookup and venue id
            old_ev = prev_ev[ids[idx]]
            if not new.get("map_location") and old.get("map_location"):
                new["map_location"] = old["map_location"]
                if "map_location" in old_ev.get("facts", {}):
                    ev.setdefault("facts", {})["map_location"] = old_ev["facts"]["map_location"]
            if not new.get("venue_id") and old.get("venue_id"):
                new["venue_id"] = old["venue_id"]
            # A date leaves a record only on evidence. A run that lists other dates of a show or a
            # repeating activity did not read the page of an earlier date again, or read a list cut
            # at the session limit, so the earlier date stays. A record with one session then and
            # one now is a single event whose page was read again: the new date replaces the old.
            have = {s["start"] for s in new["time"]["sessions"]}
            if not (len(old["time"]["sessions"]) == 1 and len(new["time"]["sessions"]) == 1):
                keep = [s for s in old["time"]["sessions"]
                        if s["start"] > city.run_start and s["start"] not in have]
                if keep:
                    new["time"]["sessions"] = sorted(new["time"]["sessions"] + json.loads(json.dumps(keep)), key=lambda s: s["start"])
                    ev["notes"] = ((ev.get("notes") or "") + f" {len(keep)} date(s) kept from the earlier run: this run did not read their pages again.").strip()
                    filled["sessions kept from the earlier run"] += len(keep)
        for span in new["time"].get("hours") or []:
            if span.get("close") == "24:00":
                span["close"] = "00:00"
        evidence[ids[idx]] = ev
        ev_time = (item["ev"].get("facts") or {}).get("time") or {}
        source_text[ids[idx]] = {"url": ev_time.get("url") or item["rec"].get("link"),
                                 "fetched": item["ev"].get("checked"), "text": item["text"]}
    for g in gone:  # a record the first merge held and this run no longer lists stays as it was
        records.append(prev_recs[g]); evidence[g] = prev_ev[g]
        if (prev_ev[g].get("batch"), prev_ev[g].get("source_key")) in dropped_keys:
            # The database never deletes an activity, so a record that leaves the catalogue keeps
            # its row and takes the status "ended".
            prev_recs[g]["status"] = "ended"
            if "Withdrawn" not in (prev_ev[g].get("notes") or ""):
                prev_ev[g]["notes"] = ((prev_ev[g].get("notes") or "") + f" Withdrawn on {city.run_date}: outside the scope (an online-only event).").strip()
    prev_text = json.load(open(prev_text_path, encoding="utf-8"))["texts"] if gone else {}
    for g in gone:
        source_text[g] = prev_text[g]
    records.sort(key=lambda r: r["id"])
    print("facts filled from merged duplicates:", dict(filled))
    seen_keys = {(items[l]["slug"], items[l]["rec"]["key"]) for l in loser_of}
    for m in prev_merged:
        if (m["batch"], m["source_key"]) not in seen_keys and (m["batch"], m["source_key"]) not in {(e["batch"], e["source_key"]) for e in evidence.values()}:
            merged.append(m)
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

    dump(city.file("records"), {"about": city.about["records"], "records": records})
    dump(city.file("evidence"), {"about": city.about["evidence"], "evidence": evidence})
    dump(city.file("source-text"), {"about": city.about["source-text"], "texts": source_text})
    dump(city.file("merged"), {"about": city.about["merged"], "merged": merged})
    dump(city.file("sources"), {
        "about": city.about["sources"],
        "sources_register": [{"name": r["source"], "url": r["url"], "read_method": r["read_method"], "status": r["status"],
                              "reason": r["reason"], "items_seen": r.get("items_seen"), "items_kept": r.get("items_kept"),
                              "batch": r["batch"], "tested": city.run_date} for r in reports]})
    print(f"wrote {len(records)} records to {out_dir}")
    old_now = old_folder
    if taken:
        target = old_folder if in_place else out_dir
        print(f"hand-made records taken over; trimmed copies of the hand-made files go to {target}:")
        for line in trim_old_files(city, old_folder, {i for i, _ in taken.values()}, True, target):
            print(line)
        old_now = target
    faults = cities.check_ids(city, out_dir, old_now)
    if faults:
        print("ID CHECK FAILED:")
        for line in faults:
            print("  " + line)
        return 1
    if take_over:
        print("id check: no id is in two files")
    return 0


if __name__ == "__main__":
    sys.exit(main())
