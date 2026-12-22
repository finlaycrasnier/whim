#!/usr/bin/env python3
"""Checker for one collected batch. Usage: python3 validate.py <working folder>/out2/<slug>.json [--city <slug>]
The saved pages named in the batch's "pages" resolve from the folder that holds out/ and out2/
(the working folder), so the batch file must sit in a folder one level below it.
Prints each fault with the record key, then PASS or FAIL.
--city <slug> (default san_francisco) picks the city's box, dates, clock change, currency and field names."""
import html
import json
import os
import re
import sys
from datetime import date, datetime

import cities

KINDS = {"Arts and culture", "Outdoors", "Wellbeing", "Volunteering", "Learning and making",
         "Live shows", "Social and games", "Exercise and sport", "Food and drink", "Film"}
STATUS = {"live", "sold_out", "cancelled", "postponed", "rescheduled"}
COMPANY = {"alone_ok", "better_with_company", "needs_company"}
SETTING = {"indoors", "outdoors", None}
AFTER_DARK = {"daylight_only", "any_time", "better_after_dark", None}
DAYS = {"mon", "tue", "wed", "thu", "fri", "sat", "sun"}
READ = {"data", "markup", "page", "browser"}
ROLE = {"official page", "ticket seller", "listing site"}
REQUIRED = ["key", "title", "description", "photo", "link", "place_name", "address", "map_location",
            "venue_id", "organiser_id", "act_id", "kind", "genre", "setting", "after_dark", "status",
            "time", "duration_minutes", "price", "booking", "restrictions", "company", "kit_or_skill",
            "alcohol_centred", "access", "normal_reach_minutes", "{estimate}", "last_checked",
            "sentiment"]
WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"]
SLUG_ORG = re.compile(r"^org:[a-z0-9]+(-[a-z0-9]+)*$")
SLUG_ACT = re.compile(r"^act:[a-z0-9]+(-[a-z0-9]+)*$")
TAG = re.compile(r"<[^>]+>")
WS = re.compile(r"\s+")


def norm(text):
    return WS.sub(" ", text).strip()


def forms(raw):
    """The saved reply in the forms a quote may be copied from."""
    out = [raw]
    unescaped = html.unescape(raw)
    out.append(unescaped)
    out.append(TAG.sub(" ", unescaped))
    json_un = raw.replace("\\/", "/").replace('\\"', '"').replace("\\n", " ").replace("\\r", " ").replace("\\t", " ")
    try:
        json_un2 = re.sub(r"\\u([0-9a-fA-F]{4})", lambda m: chr(int(m.group(1), 16)), json_un)
    except Exception:
        json_un2 = json_un
    out.append(json_un2)
    out.append(html.unescape(json_un2))
    out.append(TAG.sub(" ", html.unescape(json_un2)))
    return [norm(x) for x in out]


def iso_pattern(city):
    offsets = "|".join(re.escape(o) for o in (city.std_offset, city.dst_offset))
    return re.compile(r"^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(" + offsets + r")$")


def parse_iso(value, city):
    m = iso_pattern(city).match(value or "")
    if not m:
        return None, f"not in the form {city.example_start}"
    y, mo, d, h, mi, s, off = m.groups()
    try:
        naive = datetime(int(y), int(mo), int(d), int(h), int(mi), int(s))
    except ValueError:
        return None, "not a real date or time"
    if city.dst_start <= naive < city.dst_resume:
        return None, (f"that hour does not exist on the night the clocks go forward; write the same moment as "
                      f"{city.dst_resume:%H:%M} or later with {city.dst_offset}")
    want = city.dst_offset if naive >= city.dst_start else city.std_offset
    if off != want:
        return None, f"offset {off} is wrong for that date, expected {want}"
    return naive, None


def main(path, city):
    required = [f.replace("{estimate}", city.estimate_field) for f in REQUIRED]
    base = os.path.dirname(os.path.dirname(os.path.abspath(path)))
    with open(path, encoding="utf-8") as fh:
        batch = json.load(fh)
    faults = []

    def bad(key, message):
        faults.append(f"{key}: {message}")

    for top in ("source_report", "pages", "records", "evidence", "source_text"):
        if top not in batch:
            bad("(file)", f"missing top-level '{top}'")
    if faults:
        return finish(faults, 0)

    if not batch["source_report"]:
        bad("(file)", "source_report is empty")
    for row in batch["source_report"]:
        for field in ("source", "url", "read_method", "status", "reason"):
            if field not in row:
                bad("(source_report)", f"a row lacks '{field}'")
        if row.get("status") not in {"collected", "held", "blocked"}:
            bad("(source_report)", f"status {row.get('status')!r} is not collected, held or blocked")

    page_cache = {}

    def page_forms(url):
        if url in page_cache:
            return page_cache[url]
        rel = batch["pages"].get(url)
        if not rel:
            page_cache[url] = None
            return None
        full = os.path.join(base, rel)
        if not os.path.isfile(full):
            page_cache[url] = False
            return False
        with open(full, encoding="utf-8", errors="replace") as fh:
            page_cache[url] = forms(fh.read())
        return page_cache[url]

    seen = set()
    for rec in batch["records"]:
        key = rec.get("key") or "(no key)"
        if key in seen:
            bad(key, "key appears twice")
        seen.add(key)
        for field in required:
            if field not in rec:
                bad(key, f"missing field '{field}'")
        if any(f.startswith(key + ": missing field") for f in faults):
            continue

        for field in ("title", "place_name", "link"):
            if not isinstance(rec[field], str) or not rec[field].strip():
                bad(key, f"{field} is empty")
        if isinstance(rec["link"], str) and not rec["link"].startswith(("http://", "https://")):
            bad(key, "link is not a web address")
        if rec["photo"] is not None and not str(rec["photo"]).startswith(("http://", "https://")):
            bad(key, "photo is not a web address or null")
        if isinstance(rec["title"], str) and len(rec["title"]) > 8 and rec["title"].isupper():
            bad(key, "title is in capitals")

        desc = rec["description"]
        if not isinstance(desc, str) or not (80 <= len(desc) <= 650):
            bad(key, "description must be 80 to 650 characters")
        elif "—" in desc or "–" in desc:
            bad(key, "description holds a dash character (em or en dash)")
        else:
            count = len(re.findall(r"[.!?](\s|$)", desc))
            if not 2 <= count <= 5:
                bad(key, f"description has {count} sentences, want 2 to 4")

        if rec["kind"] not in KINDS:
            bad(key, f"kind {rec['kind']!r} is not one of the nine kinds")
        if rec["status"] not in STATUS:
            bad(key, f"status {rec['status']!r} not allowed")
        if rec["status"] == "cancelled":
            bad(key, "cancelled activities are skipped, not stored")
        if rec["company"] not in COMPANY:
            bad(key, f"company {rec['company']!r} not allowed")
        if rec["setting"] not in SETTING:
            bad(key, f"setting {rec['setting']!r} not allowed")
        if rec["after_dark"] not in AFTER_DARK:
            bad(key, f"after_dark {rec['after_dark']!r} not allowed")
        if rec["setting"] == "outdoors" and rec["after_dark"] is None:
            bad(key, "an outdoor record needs after_dark")
        if rec["venue_id"] is not None:
            bad(key, "venue_id must be null in this run")
        if rec["organiser_id"] is not None and not SLUG_ORG.match(str(rec["organiser_id"])):
            bad(key, "organiser_id is not org:<slug>")
        if rec["act_id"] is not None and not SLUG_ACT.match(str(rec["act_id"])):
            bad(key, "act_id is not act:<slug> or null")
        if rec["alcohol_centred"] not in (True, False, None):
            bad(key, "alcohol_centred must be true, false or null")
        if rec["last_checked"] != city.run_date:
            bad(key, f"last_checked must be {city.run_date}")
        for field in ("normal_reach_minutes", city.estimate_field):
            if not isinstance(rec[field], (int, float)) or isinstance(rec[field], bool):
                bad(key, f"{field} must be a number (it is an estimate and is never empty)")

        loc = rec["map_location"]
        if loc is not None:
            if not isinstance(loc, dict) or not all(isinstance(loc.get(k), (int, float)) for k in ("lat", "lon")):
                bad(key, "map_location must be {lat, lon} or null")
            elif not city.inside(loc["lat"], loc["lon"]):
                bad(key, f"map_location is outside {city.area}")

        time = rec["time"]
        if not isinstance(time, dict) or any(k not in time for k in ("fixed_start", "text", "repeats", "sessions", "hours", "until", "closed_dates")):
            bad(key, "time lacks one of fixed_start, text, repeats, sessions, hours, until, closed_dates")
        else:
            sessions, hours = time["sessions"], time["hours"]
            if not sessions and not hours:
                bad(key, "no session and no opening hours")
            if len(sessions) > 30:
                bad(key, "more than 30 sessions")
            starts = []
            for s in sessions:
                start, err = parse_iso(s.get("start"), city)
                if err:
                    bad(key, f"session start {s.get('start')!r} {err}")
                    continue
                starts.append(start)
                if s.get("end") is not None:
                    end, err = parse_iso(s["end"], city)
                    if err:
                        bad(key, f"session end {s['end']!r} {err}")
                    elif end <= start:
                        bad(key, "a session ends before it starts")
                if s.get("status") not in STATUS:
                    bad(key, f"session status {s.get('status')!r} not allowed")
                if start.date() < city.first_day:
                    bad(key, f"session {s['start']} is before {city.first_day}")
                if start.date() >= city.last_day:
                    bad(key, f"session {s['start']} is after {city.last_session_day}")
            if starts and isinstance(time["text"], str):
                m = re.match(r"^(Mon|Tue|Wed|Thu|Fri|Sat|Sun) (\d{4})-(\d{2})-(\d{2})", time["text"])
                if m:
                    d = date(int(m.group(2)), int(m.group(3)), int(m.group(4)))
                    if WEEKDAYS[d.weekday()] != m.group(1):
                        bad(key, f"time.text says {m.group(1)} but {d} is a {WEEKDAYS[d.weekday()]}")
            for h in hours:
                if not set(h.get("days", [])) <= DAYS or not h.get("days"):
                    bad(key, "opening hours days must be from mon..sun")
                for field in ("open", "close"):
                    if not re.match(r"^\d{2}:\d{2}$", str(h.get(field))):
                        bad(key, f"opening hours {field} must be HH:MM")

        dur = rec["duration_minutes"]
        if dur is not None and not (isinstance(dur, dict) and all(isinstance(dur.get(k), (int, float)) for k in ("min", "max")) and 0 < dur["min"] <= dur["max"]):
            bad(key, "duration_minutes must be {min, max} or null")

        price = rec["price"]
        if not isinstance(price, dict) or any(k not in price for k in ("amount", "currency", "text")):
            bad(key, "price needs amount, currency and text")
        else:
            if price["amount"] is not None and (not isinstance(price["amount"], (int, float)) or price["amount"] < 0):
                bad(key, "price.amount must be a number or null")
            if price["currency"] != city.currency:
                bad(key, f"price.currency must be {city.currency}")
        for field, keys in (("booking", ("required", "lead_hours", "text")), ("restrictions", ("min_age", "id_required", "text")), ("access", ("step_free", "text"))):
            if not isinstance(rec[field], dict) or any(k not in rec[field] for k in keys):
                bad(key, f"{field} needs {', '.join(keys)}")

        sent = rec["sentiment"]
        if not isinstance(sent, dict) or sent.get("mark") not in (1, 2, 3, 4, 5):
            bad(key, "sentiment.mark must be a whole number from 1 to 5")
        elif not str(sent.get("reason", "")).strip() or sent.get("date") != city.run_date or not isinstance(sent.get("pages"), list):
            bad(key, f"sentiment needs a reason, the date {city.run_date} and a pages list")

        ev = batch["evidence"].get(key)
        if not isinstance(ev, dict):
            bad(key, "no evidence entry")
            continue
        facts = ev.get("facts") or {}
        need = ["time"]
        if isinstance(price, dict) and price.get("amount") is not None:
            need.append("price_now")
        if isinstance(rec["restrictions"], dict) and rec["restrictions"].get("min_age") is not None:
            need.append("restrictions")
        if rec["genre"] is not None:
            need.append("genre")
        if rec["address"] is not None:
            need.append("address")
        for name in need:
            if name not in facts:
                bad(key, f"evidence lacks a quote for '{name}'")
        for name, fact in facts.items():
            url, quote = (fact or {}).get("url"), (fact or {}).get("quote")
            if not url or not quote:
                bad(key, f"evidence '{name}' needs url and quote")
                continue
            hay = page_forms(url)
            if hay is None:
                bad(key, f"evidence '{name}': {url} is not listed in pages")
            elif hay is False:
                bad(key, f"evidence '{name}': the saved file for {url} does not exist")
            else:
                needles = {norm(quote), norm(html.unescape(quote))}
                if not any(n and n in h for n in needles for h in hay):
                    bad(key, f"evidence '{name}': quote not found in the saved page: {quote[:80]!r}")
        if not ev.get("sources"):
            bad(key, "evidence has no sources")
        for src in ev.get("sources") or []:
            if src.get("read_method") not in READ or src.get("role") not in ROLE or not src.get("url"):
                bad(key, "a source needs url, read_method (data, markup, page, browser) and role (official page, ticket seller, listing site)")
        if ev.get("checked") != city.run_date:
            bad(key, f"evidence.checked must be {city.run_date}")

        text = batch["source_text"].get(key)
        if not isinstance(text, str) or len(text.strip()) < 40:
            bad(key, "source_text is missing or under 40 characters")
        elif len(text) > 1700:
            bad(key, "source_text is over 1,500 characters")

    return finish(faults, len(batch["records"]))


def finish(faults, count):
    for line in faults:
        print(line)
    keys = {f.split(": ")[0] for f in faults}
    print(f"\n{count} records, {len(faults)} faults in {len(keys)} records or sections")
    print("PASS" if not faults else "FAIL")
    return 0 if not faults else 1


if __name__ == "__main__":
    city, args = cities.pop_city(sys.argv[1:])
    if len(args) != 1:
        print(__doc__)
        sys.exit(2)
    sys.exit(main(args[0], city))
