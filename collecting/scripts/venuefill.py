#!/usr/bin/env python3
"""Step 7 of collecting, venue part. An event takes its venue's standing facts.

Usage: python3 venuefill.py <folder with <prefix>-collected-records.json> [--write] [--city <slug>] [--batch-dir <name>]

Order, per record and per empty fact:
  1. the venue register (collecting/register/venues-*.json for San Francisco; a city with no register skips
     this step and says so): facts read once from the venue's own pages. The public repo leaves these files out,
     and the script then does the same.
     A register fact is used only when its quote is on its saved page (same test as the checker).
     The saved pages are not in the repo: they must sit in the working folder, under the paths the
     register file lists (raw/register/...). Without them every register fact is refused.
  2. another record at the same venue: its address, or its step-free fact when every record at the
     venue that has one agrees.
A fact that stays empty gets a cause in the evidence entry under "empty": the cause the collecting
job found for the record (work/causes-<batch folder>.json in the working folder, written by gaps.py), or the venue register's cause for venue facts.
Codes: "not published", "blocked", "read failed". The age rule is taken from the venue only, never
from another event."""
import glob
import html
import json
import os
import re
import sys
import unicodedata
from collections import Counter, defaultdict

HERE = os.path.dirname(os.path.abspath(__file__))  # collecting/scripts
WORK = os.getcwd()  # the working folder
REGISTER = os.path.join(os.path.dirname(HERE), "register")
sys.path.insert(0, HERE)
import cities  # noqa: E402
from validate import forms, norm  # noqa: E402

PLACE_DROP = {"the", "theatre", "theater", "club", "hall"}
CODE = {"not published": "not published", "blocked": "blocked", "read failed": "read failed",
        "script": "read failed", "no site found": "not published", "not opened": "read failed"}
NOTE = {"script": "the page loads this by script and no reader showed it", "no site found": "the venue has no site of its own"}


def fold(text):
    text = unicodedata.normalize("NFKD", text or "").encode("ascii", "ignore").decode().lower()
    return re.sub(r"[^a-z0-9]+", " ", text).strip()


def place_key(name, noise=("sf", "san", "francisco")):
    w = [x for x in fold(name).split() if x not in PLACE_DROP and x not in noise]
    return " ".join(w) or fold(name)


def load_register(city):
    venues, bad = {}, Counter()
    DROP = defaultdict(list)
    drop_path = os.path.join(REGISTER, city.review_drop) if city.review_drop else None
    if drop_path and os.path.exists(drop_path):
        for d in json.load(open(drop_path, encoding="utf-8")):
            DROP[d["venue"]].append(d["fact"])
    for path in cities.register_files(city, city.venues_glob):
        doc = json.load(open(path, encoding="utf-8"))
        pages, cache = doc.get("pages", {}), {}

        def on_page(fact):
            url, quote = fact.get("url"), fact.get("quote")
            if not url or not quote or url not in pages:
                return False
            if url not in cache:
                p = pages[url] if os.path.isabs(pages[url]) else os.path.join(WORK, pages[url])
                try:
                    cache[url] = forms(open(p, encoding="utf-8", errors="ignore").read())
                except OSError:
                    cache[url] = []
            needles = {norm(quote), norm(html.unescape(quote))}
            return any(n and n in hay for hay in cache[url] for n in needles)

        for v in doc.get("venues", []):
            for name in DROP.get(v.get("venue"), []):
                if v.pop(name, None) is not None:
                    v.setdefault("causes", {})[name] = "not published"
                    bad["dropped in review: " + name] += 1
            keep = {"venue": v.get("venue"), "site": v.get("site"), "causes": dict(v.get("causes") or {})}
            for name in ("address", "step_free", "age_rule", "standing_price"):
                fact = v.get(name)
                if not isinstance(fact, dict):
                    continue
                if on_page(fact) and (not fact.get("matinee_quote") or on_page(dict(fact, quote=fact["matinee_quote"]))):
                    keep[name] = fact
                else:
                    bad[name] += 1
                    keep["causes"].setdefault(name, "read failed")
            venues[v.get("venue_key") or place_key(v.get("venue"), city.noise_words)] = keep
    return venues, bad


def main():
    city, args = cities.pop_city(sys.argv[1:])
    batch_dir, args = cities.pop_option(args, "--batch-dir", city.batch_dir)
    if not args:
        print(__doc__)
        return 2
    today = city.run_date
    folder = args[0]
    write = "--write" in args
    rpath, epath = os.path.join(folder, city.file("records")), os.path.join(folder, city.file("evidence"))
    rdoc, edoc = json.load(open(rpath, encoding="utf-8")), json.load(open(epath, encoding="utf-8"))
    records, evidence = rdoc["records"], edoc["evidence"]
    register, bad = load_register(city)
    if not city.venues_glob:
        print(f"No venue register for {city.name}: facts come from other records at the same venue only.")
    elif not register:
        print(f"collecting/register/{city.venues_glob} not found (the public repo leaves these files out): facts come from other records at the same venue only.")
    causes_path = os.path.join(WORK, "work", f"causes-{batch_dir}.json")
    causes = json.load(open(causes_path)) if os.path.exists(causes_path) else {}

    by_venue = defaultdict(list)
    for r in records:
        by_venue[place_key(r["place_name"], city.noise_words)].append(r)

    did = Counter()
    for key, group in by_venue.items():
        reg = register.get(key, {})
        addr_votes = Counter(r["address"] for r in group if r.get("address"))
        acc = [(r, (r.get("access") or {}).get("step_free")) for r in group]
        acc_vals = {v for _, v in acc if v is not None}
        acc_donor = next((r for r, v in acc if v is not None), None) if len(acc_vals) == 1 else None
        for r in group:
            ev = evidence[r["id"]]
            facts = ev.setdefault("facts", {})
            if not r.get("address"):
                if "address" in reg:
                    r["address"] = reg["address"]["value"]
                    facts["address"] = {"url": reg["address"]["url"], "quote": reg["address"]["quote"], "from": "venue page"}
                    did["address from the venue's page"] += 1
                elif addr_votes:
                    top = addr_votes.most_common(1)[0][0]
                    donor = next(x for x in group if x.get("address") == top)
                    r["address"] = top
                    src = evidence[donor["id"]].get("facts", {}).get("address")
                    facts["address"] = dict(src, taken_from=donor["id"]) if isinstance(src, dict) else {"taken_from": donor["id"]}
                    did["address from another record at the venue"] += 1
            if (r.get("access") or {}).get("step_free") is None:
                if "step_free" in reg:
                    f = reg["step_free"]
                    r["access"] = dict(r.get("access") or {}, step_free=f["value"], text=f.get("text") or (r.get("access") or {}).get("text"))
                    facts["access_notes"] = {"url": f["url"], "quote": f["quote"], "from": "venue page"}
                    did["step-free from the venue's page"] += 1
                elif acc_donor is not None and acc_donor is not r:
                    r["access"] = dict(r.get("access") or {}, step_free=acc_donor["access"]["step_free"],
                                       text=(r.get("access") or {}).get("text") or acc_donor["access"].get("text"))
                    src = evidence[acc_donor["id"]].get("facts", {}).get("access_notes")
                    facts["access_notes"] = dict(src, taken_from=acc_donor["id"]) if isinstance(src, dict) else {"taken_from": acc_donor["id"]}
                    did["step-free from another record at the venue"] += 1
            if (r.get("restrictions") or {}).get("min_age") is None and "age_rule" in reg and reg["age_rule"].get("min_age") is not None:
                f = reg["age_rule"]
                old = r.get("restrictions") or {}
                r["restrictions"] = dict(old, min_age=f["min_age"], text=old.get("text") or f.get("text"))
                facts["restrictions"] = {"url": f["url"], "quote": f["quote"], "from": "venue page"}
                did["age rule from the venue's page"] += 1

            # A venue's standing price: the standard ticket, when the event's own pages gave none.
            if (r.get("price") or {}).get("amount") is None and "standing_price" in reg and r["time"]["sessions"]:
                f = reg["standing_price"]
                early = f.get("matinee_amount") is not None and all(s["start"][11:16] < f["matinee_before"] for s in r["time"]["sessions"])
                r["price"] = dict(r.get("price") or {}, amount=f["matinee_amount"] if early else f["amount"], currency=city.currency, text=f["text"])
                facts["price"] = {"url": f["url"], "quote": f["matinee_quote"] if early else f["quote"], "from": "venue page, standard ticket"}
                did["price from the venue's standard ticket"] += 1

            # causes for what is still empty
            told = (causes.get(ev.get("batch"), {}) or {}).get(ev.get("source_key"), {})
            empty = {}
            tests = [("price", (r.get("price") or {}).get("amount") is None, None),
                     ("age rule", (r.get("restrictions") or {}).get("min_age") is None, "age_rule"),
                     ("end or length", not (r.get("duration_minutes") or (r["time"].get("sessions") and all(s.get("end") for s in r["time"]["sessions"])) or r["time"].get("hours")), None),
                     ("address", not r.get("address"), "address"),
                     ("photo", not r.get("photo"), None),
                     ("booking", (r.get("booking") or {}).get("required") is None, None),
                     ("step-free", (r.get("access") or {}).get("step_free") is None, "step_free")]
            for fname, is_empty, regname in tests:
                if not is_empty:
                    continue
                raw = told.get(fname)
                if regname and regname in (reg.get("causes") or {}):
                    raw = reg["causes"][regname]
                elif regname and reg and raw in (None, "not opened"):
                    raw = "not published"
                raw = raw or "not opened"
                entry = {"code": CODE.get(raw, "read failed"), "tried": today}
                if raw in NOTE:
                    entry["note"] = NOTE[raw]
                if raw == "not opened":
                    entry["note"] = "no page of the record's own was read"
                empty[fname] = entry
            if empty:
                ev["empty"] = empty
            else:
                ev.pop("empty", None)

    n = len(records)
    print(f"{n} records at {len(by_venue)} venues; register holds {len(register)} venues; register facts refused (quote not on page): {dict(bad)}")
    for k, v in did.most_common():
        print(f"  {v:5} {k}")
    print("\nfact            filled   | empty, by cause")
    tests = [("price", lambda r: (r.get("price") or {}).get("amount") is not None), ("age rule", lambda r: (r.get("restrictions") or {}).get("min_age") is not None),
             ("end or length", lambda r: bool(r.get("duration_minutes") or (r["time"].get("sessions") and all(s.get("end") for s in r["time"]["sessions"])) or r["time"].get("hours"))),
             ("address", lambda r: bool(r.get("address"))), ("map location", lambda r: bool(r.get("map_location"))), ("photo", lambda r: bool(r.get("photo"))),
             ("booking", lambda r: (r.get("booking") or {}).get("required") is not None), ("step-free", lambda r: (r.get("access") or {}).get("step_free") is not None)]
    no_cause = 0
    for fname, has in tests:
        filled = sum(1 for r in records if has(r))
        c = Counter()
        for r in records:
            if not has(r) and fname != "map location":
                e = evidence[r["id"]].get("empty", {}).get(fname)
                c[(e or {}).get("code", "NO CAUSE") + (" (page not read)" if (e or {}).get("note", "").startswith("no page") else "")] += 1
        no_cause += c.get("NO CAUSE", 0)
        print(f"  {fname:14} {filled:5} {100 * filled // n:3}% | {dict(c.most_common())}")
    print("empty facts with no cause:", no_cause)
    if write:
        for path, doc in ((rpath, rdoc), (epath, edoc)):
            with open(path, "w", encoding="utf-8") as fh:
                json.dump(doc, fh, ensure_ascii=False, indent=1)
                fh.write("\n")
        print("written")
    return 0


if __name__ == "__main__":
    sys.exit(main())
