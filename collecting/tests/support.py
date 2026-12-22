"""Shared helpers for the collecting tests. Standard library only. No test uses the network."""
import json
import os
import shutil
import stat
import subprocess
import sys
import tempfile

sys.dont_write_bytecode = True

TESTS = os.path.dirname(os.path.abspath(__file__))
COLLECTING = os.path.dirname(TESTS)
SCRIPTS = os.path.join(COLLECTING, "scripts")
REGISTER = os.path.join(COLLECTING, "register")
STATE = os.path.join(COLLECTING, "state")


def make_fake_curl(folder):
    """A curl that fails and leaves a marker file. Put first on PATH, it proves that no script reached the network."""
    bin_dir = os.path.join(folder, "fakebin")
    os.makedirs(bin_dir, exist_ok=True)
    marker = os.path.join(folder, "curl-was-called")
    path = os.path.join(bin_dir, "curl")
    with open(path, "w") as fh:
        fh.write(f"#!/bin/sh\necho called >> '{marker}'\nexit 99\n")
    os.chmod(path, os.stat(path).st_mode | stat.S_IXUSR)
    return bin_dir, marker


CANNED_CURL = r"""
import json, sys

def main(args):
    folder = sys.argv[1]
    with open(folder + "/replies.json") as fh:
        replies = json.load(fh)
    takes_value = {"-A", "-D", "-o", "-w", "-H", "--max-redirs", "--max-time", "--user-agent"}
    opts, url, i = {}, None, 0
    while i < len(args):
        if args[i] in takes_value:
            opts[args[i]] = args[i + 1]; i += 2
        elif args[i].startswith("-"):
            i += 1
        else:
            url = args[i]; i += 1
    with open(folder + "/calls.txt", "a") as fh:
        fh.write(url + "\n")
    reply = replies.get(url, {"code": 404, "body": "not found"})
    if "fail" in reply:
        sys.stderr.write("curl: (6) " + reply["fail"] + "\n")
        return 6
    status = "HTTP/1.1 %d Canned\r\n" % reply["code"]
    head = status + "".join("%s: %s\r\n" % kv for kv in reply.get("headers", {}).items()) + "\r\n"
    if "-D" in opts:
        with open(opts["-D"], "w") as fh:
            fh.write(head)
    if "-o" in opts:
        with open(opts["-o"], "w") as fh:
            fh.write(reply.get("body", ""))
    if "-w" in opts:
        sys.stdout.write(opts["-w"].replace("%{http_code}", str(reply["code"])).replace("%{url_effective}", url))
    return 0

sys.exit(main(sys.argv[2:]))
"""


def make_canned_curl(folder, replies):
    """A curl that serves canned replies and never reaches the network. Put first on PATH.
    replies maps a URL to {"code", "body", "headers"} or to {"fail": message}, a request that gets no
    answer. A URL not in replies gets 404. It honours -o, -D and -w as fetch.py calls it, and writes
    each URL it was asked for to calls.txt. Returns the bin folder and a function that lists the calls."""
    canned = os.path.join(folder, "canned")
    bin_dir = os.path.join(folder, "fakebin")
    os.makedirs(canned, exist_ok=True)
    os.makedirs(bin_dir, exist_ok=True)
    write_json(os.path.join(canned, "replies.json"), replies)
    with open(os.path.join(canned, "curl.py"), "w") as fh:
        fh.write(CANNED_CURL)
    path = os.path.join(bin_dir, "curl")
    with open(path, "w") as fh:
        fh.write(f"#!/bin/sh\nexec '{sys.executable}' '{canned}/curl.py' '{canned}' \"$@\"\n")
    os.chmod(path, os.stat(path).st_mode | stat.S_IXUSR)

    def calls():
        try:
            with open(os.path.join(canned, "calls.txt")) as fh:
                return fh.read().split()
        except OSError:
            return []
    return bin_dir, calls


def copy_of_repo(folder, register=None, data=None):
    """Copies the collecting scripts, register and state under folder, and adds made-up register and planning/data
    files ({path in the folder: document}). The collected files are not in the repo, so a test that needs one runs
    the scripts of such a copy. Returns the copy's scripts folder, for run_script."""
    root = os.path.join(folder, "repo")
    for part in ("scripts", "register", "state"):
        shutil.copytree(os.path.join(COLLECTING, part), os.path.join(root, "collecting", part),
                        ignore=shutil.ignore_patterns("sentiment", "venues-*.json", "__pycache__"))
    for path, doc in (register or {}).items():
        write_json(os.path.join(root, "collecting", "register", path), doc)
    for path, doc in (data or {}).items():
        write_json(os.path.join(root, "planning", "data", path), doc)
    return os.path.join(root, "collecting", "scripts")


def run_script(name, args, cwd, bin_dir=None, scripts=SCRIPTS):
    """Runs one script from collecting/scripts (or a copy of it) in the folder cwd. Returns the finished process."""
    env = dict(os.environ, PYTHONDONTWRITEBYTECODE="1")
    if bin_dir:
        env["PATH"] = bin_dir + os.pathsep + env.get("PATH", "")
    return subprocess.run([sys.executable, os.path.join(scripts, name)] + list(args), cwd=cwd,
                          capture_output=True, text=True, env=env, timeout=120)


def write_json(path, doc):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w", encoding="utf-8") as fh:
        json.dump(doc, fh, ensure_ascii=False, indent=1)


def read_json(path):
    with open(path, encoding="utf-8") as fh:
        return json.load(fh)


def temp_folder():
    """A new empty folder, to use as a working folder. The caller removes it with cleanup()."""
    return tempfile.TemporaryDirectory(prefix="collecting-test-")


PAGE = ("<html><body><h1>Jazz Night at the Test Room</h1>"
        "<p>Doors 19:00. Tickets $25 at the door. All ages welcome.</p>"
        "<p>Address: 100 Example Street, San Francisco, CA 94110</p></body></html>")


def good_batch(page_rel="raw/test/page.html"):
    """One valid batch with one record. Every quote is on PAGE."""
    url = "https://example.test/jazz-night"
    rec = {
        "key": "test:jazz-night", "title": "Jazz Night at the Test Room",
        "description": "A weekly jazz night in a small room. A local trio plays two sets, and the bar stays open between them.",
        "photo": None, "link": url, "place_name": "Test Room", "address": "100 Example Street, San Francisco, CA 94110",
        "map_location": None, "venue_id": None, "organiser_id": "org:test-room", "act_id": None,
        "kind": "Live shows", "genre": None, "setting": "indoors", "after_dark": "any_time", "status": "live",
        "time": {"fixed_start": True, "text": "Fri 2026-12-18, 20:00", "repeats": None,
                 "sessions": [{"start": "2026-12-18T20:00:00-08:00", "end": None, "status": "live"}],
                 "hours": [], "until": None, "closed_dates": []},
        "duration_minutes": None, "price": {"amount": 25, "currency": "USD", "text": "$25 at the door"},
        "booking": {"required": None, "lead_hours": None, "text": None},
        "restrictions": {"min_age": 0, "id_required": None, "text": "All ages welcome"},
        "company": "better_with_company", "kit_or_skill": None, "alcohol_centred": False,
        "access": {"step_free": None, "text": None}, "normal_reach_minutes": 30, "normal_price_usd": 25,
        "last_checked": "2026-12-10",
        "sentiment": {"mark": 3, "reason": "A small local night with little written about it.", "date": "2026-12-10", "pages": []},
    }
    evidence = {"checked": "2026-12-10",
                "facts": {"time": {"url": url, "quote": "Doors 19:00"},
                          "price_now": {"url": url, "quote": "Tickets $25 at the door"},
                          "restrictions": {"url": url, "quote": "All ages welcome"},
                          "address": {"url": url, "quote": "100 Example Street, San Francisco, CA 94110"}},
                "notes": "",
                "sources": [{"name": "example.test", "url": url, "read_method": "page", "role": "official page"}]}
    return {"source_report": [{"source": "example.test", "url": "https://example.test/", "read_method": "page",
                               "status": "collected", "reason": "Test fixture.", "items_seen": 1, "items_kept": 1,
                               "items_skipped": 0, "skip_reasons": {}}],
            "pages": {url: page_rel}, "records": [rec], "evidence": {rec["key"]: evidence},
            "source_text": {rec["key"]: "Jazz Night at the Test Room. Doors 19:00. Tickets $25 at the door. All ages welcome."}}


def lay_out_batch(folder, batch, page_text=PAGE):
    """Writes out2/test.json and the saved page under folder. Returns the batch path."""
    page_rel = next(iter(batch["pages"].values()))
    page_path = os.path.join(folder, page_rel)
    os.makedirs(os.path.dirname(page_path), exist_ok=True)
    with open(page_path, "w", encoding="utf-8") as fh:
        fh.write(page_text)
    path = os.path.join(folder, "out2", "test.json")
    write_json(path, batch)
    return path
