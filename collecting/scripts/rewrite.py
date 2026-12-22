#!/usr/bin/env python3
"""Activity text rewrite. Cuts the records that need a text into batches for agents, checks what the agents
wrote, and merges the checked texts into planning/data/activity-texts.json. The agents follow
collecting/briefs/REWRITE.md. The texts are inputs to embedding.

Usage:
  python3 rewrite.py batches <out_dir> [--size N] [--data DIR]
      Writes b000.json, b001.json, ... to out_dir: the records with a source text that have no text yet,
      whose source text changed since the text was written, or (all of them) when the prompt version changed.
      Size is 60 records a batch by default.
  python3 rewrite.py check <input> <output>
      Checks one batch output against its input. Prints one line for each problem and exits with 1, or prints PASS.
  python3 rewrite.py merge <in_dir> <out_dir> [--write --by NAME] [--data DIR]
      Checks each bNNN.json in out_dir against the same file in in_dir, and merges the batches that pass into
      the store. Without --write it prints what would change and writes nothing.
--data defaults to planning/data in this repo."""
import argparse
import datetime
import glob
import hashlib
import json
import os
import re
import sys

PROMPT_VERSION = "v1"
CUT = 3000
REWRITE_WORDS = (40, 80)
PROFILE_WORDS = (30, 60)
REPO = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
DEFAULT_DATA = os.path.join(REPO, "planning", "data")
STORE_NAME = "activity-texts.json"
STORE_ABOUT = ("The activity texts: for each activity record, a short rewrite and a profile made from its source text, "
               "in one fixed structure so that the style of the source does not reach the embedding. The texts come "
               "from collecting/briefs/REWRITE.md (prompt version below) and are inputs to embedding. Each entry holds "
               "the sha256 of the source text it was written from, the model that wrote it and the date (UTC). A record "
               "is written again when its source text changes or the prompt version changes. Made by "
               "collecting/scripts/rewrite.py.")

# What the check refuses. Whole words, case-insensitive, with a straight or curly apostrophe.
NEGATION = re.compile(r"\b(?:no|not|without|never|nothing|none|nor|don't|doesn't|isn't|aren't|won't|can't)\b", re.I)
DAYS = re.compile(r"\b(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday)s?\b", re.I)
# Month names. "May", "March" and "August" are also ordinary words (the verb may, to march, an august view), so
# they count only when capitalised in the middle of a sentence, or when a digit follows. A sentence that starts
# with "March" or "August" and has no digit after it is not caught. Short forms (Dec 18) count only before a digit.
MONTHS = re.compile(r"\b(?:january|february|april|june|july|september|october|november|december)\b", re.I)
AMBIGUOUS_MONTHS = re.compile(r"\b(May|March|August)\b")
SHORT_MONTHS = re.compile(r"\b(?:jan|feb|mar|apr|jun|jul|aug|sept?|oct|nov|dec)\.?\s+\d", re.I)
MONTH_DIGIT = re.compile(r"\b(?:may|march|august)\s+\d", re.I)
NUMERIC_DATE = re.compile(r"\b\d{4}-\d{2}-\d{2}\b|\b\d{1,2}/\d{1,2}(?:/\d{2,4})?\b")
CLOCK = re.compile(r"\b\d{1,2}:\d{2}\b|\b\d{1,2}\s?(?:a\.?m\.?|p\.?m\.?)(?![a-z])|\b\d{1,2}\s+o'clock\b", re.I)
PRICE = re.compile(r"[$£€¥]\s?\d|\bdollars?\b", re.I)
# The word "free" as a price. It is not a price word inside a hyphenated word (free-flowing, hands-free, free-form),
# and "feel free" is a polite phrase. Other prices are caught by PRICE above.
FREE = re.compile(r"(?<![\w-])(?<!feel )free(?![\w-])", re.I)
# Age rules: "all ages", "for adults", "adults only", "ages 8", "aged 8", "18 and over", "21+". A bare "over 18" is
# too vague to test, so it is not caught. "12 and up to 20 people" is a group size, not an age rule.
AGE = re.compile(r"\ball\s+ages\b|\bfor\s+adults\b|\badults?[\s-]+only\b|\b(?:ages|aged)\s+\d"
                 r"|\b\d+\s+and\s+(?:over|up(?!\s+to\b)|older)\b|\b\d+\+", re.I)
# Booking words, whole words: the brief leaves out booking details. A ticket booth or a ticketed show counts too.
BOOKING = re.compile(r"\b(?:reserve|reserved|reservations?|tickets?|ticketed|rsvp|signs?[\s-]+up|register|registration"
                     r"|sold\s+out|presale)\b", re.I)
DASH = re.compile("[\u2014\u2013]")


def fingerprint(text):
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def word_count(text):
    return len(text.split())


def read_json(path):
    with open(path, encoding="utf-8") as fh:
        return json.load(fh)


def write_json(path, doc):
    with open(path, "w", encoding="utf-8") as fh:
        json.dump(doc, fh, ensure_ascii=False, indent=1, sort_keys=True)
        fh.write("\n")


def load_sources(data):
    """Returns (records, sources). records maps id to the record fields the batches carry, in file order. sources
    maps id to the full source text. A record with no source text is in records and not in sources."""
    records, sources = {}, {}
    for path in sorted(glob.glob(os.path.join(data, "*-records.json"))):
        prefix = os.path.basename(path)[: -len("-records.json")]
        doc = read_json(path)
        recs = doc["records"] if isinstance(doc, dict) else doc
        text_path = os.path.join(data, prefix + "-source-text.json")
        # The public repo has no source-text files: a record without one has no source text.
        if os.path.exists(text_path):
            texts = read_json(text_path).get("texts", {})
        else:
            texts = {}
            print(f"{text_path} is missing: the records in {os.path.basename(path)} have no source text and are skipped")
        for rec in recs:
            rid = rec["id"]
            if rid in records:
                continue
            records[rid] = rec
            entry = texts.get(rid)
            text = entry.get("text") if isinstance(entry, dict) else None
            if isinstance(text, str) and text.strip():
                sources[rid] = text
    return records, sources


def load_store(data):
    path = os.path.join(data, STORE_NAME)
    if not os.path.exists(path):
        return {"prompt_version": PROMPT_VERSION, "texts": {}}
    doc = read_json(path)
    if not isinstance(doc, dict) or not isinstance(doc.get("texts", {}), dict):
        raise ValueError(f"{path} is not a store file")
    doc.setdefault("texts", {})
    return doc


def check_texts(input_path, output_path):
    """Returns the problems in one batch output, one line each."""
    problems = []
    try:
        batch_in = read_json(input_path)
    except (OSError, ValueError) as err:
        return [f"{input_path}: input does not parse ({err})"]
    in_ids = [r["id"] for r in batch_in]
    try:
        out = read_json(output_path)
    except (OSError, ValueError) as err:
        return [f"{output_path}: does not parse ({err})"]
    if not isinstance(out, list):
        return [f"{output_path}: not a JSON list"]
    out_ids = []
    for pos, item in enumerate(out):
        if isinstance(item, dict) and isinstance(item.get("id"), str):
            out_ids.append(item["id"])
        else:
            problems.append(f"item {pos}: no id")
    seen = set()
    for rid in out_ids:
        if rid in seen:
            problems.append(f"{rid}: duplicated")
        seen.add(rid)
    for rid in in_ids:
        if rid not in seen:
            problems.append(f"{rid}: missing from the output")
    for rid in sorted(seen - set(in_ids)):
        problems.append(f"{rid}: not in the input")
    if not problems and out_ids != in_ids:
        problems.append("ids are in a different order from the input: " + next(
            f"{b} where {a} is expected" for a, b in zip(in_ids, out_ids) if a != b))
    for item in out:
        if not isinstance(item, dict) or not isinstance(item.get("id"), str):
            continue
        rid = item["id"]
        for field, (low, high) in (("rewrite", REWRITE_WORDS), ("profile", PROFILE_WORDS)):
            text = item.get(field)
            if not isinstance(text, str):
                problems.append(f"{rid}: {field} is missing or not text")
                continue
            n = word_count(text)
            if not low <= n <= high:
                problems.append(f"{rid}: {field} has {n} words, needs {low} to {high}")
            problems.extend(f"{rid}: {field} {why}" for why in banned(text))
    return problems


def banned(text):
    """Returns what a text holds that the brief forbids, as short phrases like 'has a negation (not)'."""
    text = text.replace("’", "'")
    found = []

    def add(label, matches):
        words = sorted({m.strip().lower() for m in matches})
        if words:
            found.append(f"has {label} ({', '.join(words)})")

    add("a negation", [m.group(0) for m in NEGATION.finditer(text)])
    days = [m.group(0) for m in DAYS.finditer(text)]
    add("a day name", days)
    months = [m.group(0) for m in MONTHS.finditer(text)] + [m.group(0) for m in SHORT_MONTHS.finditer(text)]
    months += [m.group(0) for m in MONTH_DIGIT.finditer(text)]
    for m in AMBIGUOUS_MONTHS.finditer(text):
        before = text[: m.start()].rstrip()
        if before and before[-1] not in ".!?":
            months.append(m.group(0))
    add("a month name", months)
    add("a date", [m.group(0) for m in NUMERIC_DATE.finditer(text)])
    add("a clock time", [m.group(0) for m in CLOCK.finditer(text)])
    add("a price", [m.group(0) for m in PRICE.finditer(text)])
    add("a price word", [m.group(0) for m in FREE.finditer(text)])
    add("an age rule", [m.group(0) for m in AGE.finditer(text)])
    add("a booking word", [m.group(0) for m in BOOKING.finditer(text)])
    add("a dash", [m.group(0) for m in DASH.finditer(text)])
    return found


def selected(records, sources, store):
    """Returns the ids that need a text, sorted, as (id, reason) pairs."""
    stale_version = store.get("prompt_version") != PROMPT_VERSION
    out = []
    for rid in sorted(sources):
        entry = store["texts"].get(rid)
        if stale_version:
            out.append((rid, "version"))
        elif entry is None:
            out.append((rid, "new"))
        elif entry.get("source_fingerprint") != fingerprint(sources[rid]):
            out.append((rid, "changed"))
    return out


def cmd_batches(args):
    records, sources = load_sources(args.data)
    try:
        store = load_store(args.data)
    except (OSError, ValueError) as err:
        print(err)
        return 1
    skipped = len(records) - len(sources)
    todo = selected(records, sources, store)
    items = []
    for rid, _ in todo:
        rec = records[rid]
        items.append({"id": rid, "title": rec.get("title"), "kind": rec.get("kind"), "genre": rec.get("genre"),
                      "setting": rec.get("setting"), "source": sources[rid][:CUT]})
    os.makedirs(args.out_dir, exist_ok=True)
    count = 0
    for start in range(0, len(items), args.size):
        write_json_list(os.path.join(args.out_dir, f"b{count:03d}.json"), items[start:start + args.size])
        count += 1
    reasons = {why: sum(1 for _, w in todo if w == why) for why in ("new", "changed", "version")}
    detail = ", ".join(f"{n} {why}" for why, n in reasons.items() if n)
    print(f"{len(items)} records in {count} batches of up to {args.size}" + (f" ({detail})" if detail else ""))
    if skipped:
        print(f"{skipped} records have no source text and are skipped")
    leftover = sorted(n for n in os.listdir(args.out_dir)
                      if re.fullmatch(r"b\d{3,}\.json", n) and int(n[1:-5]) >= count)
    if leftover:
        print(f"note: {len(leftover)} older batch files remain in {args.out_dir} ({leftover[0]} onward). Remove them before merging.")
    return 0


def write_json_list(path, items):
    with open(path, "w", encoding="utf-8") as fh:
        json.dump(items, fh, ensure_ascii=False, indent=1)
        fh.write("\n")


def batch_names(folder):
    return sorted(n for n in os.listdir(folder) if re.fullmatch(r"b\d{3,}\.json", n)) if os.path.isdir(folder) else []


def cmd_check(args):
    problems = check_texts(args.input, args.output)
    for line in problems:
        print(line)
    if problems:
        return 1
    print(f"PASS {len(read_json(args.output))} records")
    return 0


def cmd_merge(args):
    if args.write and not args.by:
        print("--by NAME is required with --write")
        return 2
    records, sources = load_sources(args.data)
    try:
        store = load_store(args.data)
    except (OSError, ValueError) as err:
        print(err)
        return 1
    old_version = store.get("prompt_version") != PROMPT_VERSION
    texts = {} if old_version else dict(store["texts"])
    if old_version:
        print(f"note: the store is on prompt version {store.get('prompt_version')}, not {PROMPT_VERSION}. "
              f"Its {len(store['texts'])} entries are dropped when this is written.")
    today = datetime.datetime.now(datetime.timezone.utc).date().isoformat()
    counts = {"new": 0, "replaced": 0, "unchanged": 0}
    failed, merged_batches, waiting = [], 0, 0
    for name in batch_names(args.in_dir):
        out_path = os.path.join(args.out_dir, name)
        if not os.path.exists(out_path):
            waiting += 1
            continue
        in_path = os.path.join(args.in_dir, name)
        problems = check_texts(in_path, out_path)
        if not problems:
            for item in read_json(in_path):
                rid = item["id"]
                if rid not in sources:
                    problems.append(f"{rid}: no source text in {args.data} now")
                elif sources[rid][:CUT] != item.get("source"):
                    problems.append(f"{rid}: the source text changed since the batch was made")
        if problems:
            failed.append((name, problems))
            continue
        merged_batches += 1
        for item in read_json(out_path):
            rid = item["id"]
            entry = {"rewrite": item["rewrite"], "profile": item["profile"],
                     "source_fingerprint": fingerprint(sources[rid]),
                     "written_by": args.by or "", "written": today}
            old = texts.get(rid)
            if old is None:
                counts["new"] += 1
            elif all(old.get(k) == entry[k] for k in ("rewrite", "profile", "source_fingerprint")):
                counts["unchanged"] += 1
                continue
            else:
                counts["replaced"] += 1
            texts[rid] = entry
    for name, problems in failed:
        print(f"{name} fails and is not merged:")
        for line in problems:
            print(f"  {line}")
    if waiting:
        print(f"{waiting} batches have no output file yet")
    print(f"{merged_batches} batches pass: {counts['new']} new, {counts['replaced']} replaced, "
          f"{counts['unchanged']} unchanged; {len(texts)} texts in the store after the merge")
    if args.write:
        doc = {"about": STORE_ABOUT, "prompt_version": PROMPT_VERSION, "texts": texts}
        write_json(os.path.join(args.data, STORE_NAME), doc)
        print(f"written {os.path.join(args.data, STORE_NAME)}")
    else:
        print("dry run, nothing written (add --write --by NAME)")
    return 1 if failed else 0


def build_parser():
    parser = argparse.ArgumentParser(prog="rewrite.py", description=__doc__.split("\n\nUsage:")[0])
    sub = parser.add_subparsers(dest="cmd")
    p = sub.add_parser("batches", help="cut the records that need a text into batch files")
    p.add_argument("out_dir")
    p.add_argument("--size", type=int, default=60, help="records in a batch (default 60)")
    p.add_argument("--data", default=DEFAULT_DATA, help="folder with the *-records.json files (default planning/data)")
    p = sub.add_parser("check", help="check one batch output against its input")
    p.add_argument("input")
    p.add_argument("output")
    p = sub.add_parser("merge", help="merge the batches that pass the check into the store")
    p.add_argument("in_dir")
    p.add_argument("out_dir")
    p.add_argument("--write", action="store_true", help="write the store (default is a dry run)")
    p.add_argument("--by", help="name of the model that wrote the texts (required with --write)")
    p.add_argument("--data", default=DEFAULT_DATA, help="folder with the records and the store (default planning/data)")
    return parser


def main(argv=None):
    parser = build_parser()
    if not (sys.argv[1:] if argv is None else argv):
        print(__doc__)
        return 2
    args = parser.parse_args(argv)
    if args.cmd == "batches" and args.size < 1:
        parser.error("--size must be at least 1")
    return {"batches": cmd_batches, "check": cmd_check, "merge": cmd_merge}[args.cmd](args)


if __name__ == "__main__":
    sys.exit(main())
