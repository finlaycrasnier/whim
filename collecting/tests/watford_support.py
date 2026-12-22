"""Fixtures for the Watford tests: a batch in the Watford format, built the way support.good_batch builds a San Francisco one."""
import copy
import os

import support

PAGE = ("<html><body><h1>Pub Quiz at the Test Arms</h1>"
        "<p>Doors 19:00. Tickets £8 at the door. All ages welcome.</p>"
        "<p>Address: 1 Example Road, Watford, WD17 1AA</p></body></html>")
POINT = {"lat": 51.656, "lon": -0.39}
RUN = "2026-12-15"


def watford_record(key="test:quiz", title="Pub Quiz at the Test Arms", link="https://example-wf.test/quiz",
                   place="Test Arms", start="2026-12-18T20:00:00+00:00"):
    return {
        "key": key, "title": title,
        "description": "A weekly pub quiz in a small bar. Teams of up to six answer five rounds, and the bar stays open all night.",
        "photo": None, "link": link, "place_name": place, "address": "1 Example Road, Watford, WD17 1AA",
        "map_location": dict(POINT), "venue_id": None, "organiser_id": "org:test-arms", "act_id": None,
        "kind": "Social and games", "genre": None, "setting": "indoors", "after_dark": "any_time", "status": "live",
        "time": {"fixed_start": True, "text": "Fri 2026-12-18, 20:00", "repeats": None,
                 "sessions": [{"start": start, "end": None, "status": "live"}],
                 "hours": [], "until": None, "closed_dates": []},
        "duration_minutes": None, "price": {"amount": 8, "currency": "GBP", "text": "£8 at the door"},
        "booking": {"required": None, "lead_hours": None, "text": None},
        "restrictions": {"min_age": 0, "id_required": None, "text": "All ages welcome"},
        "company": "better_with_company", "kit_or_skill": None, "alcohol_centred": False,
        "access": {"step_free": None, "text": None}, "normal_reach_minutes": 30, "normal_price_gbp": 8,
        "last_checked": RUN,
        "sentiment": {"mark": 3, "reason": "A small local night with little written about it.", "date": RUN, "pages": []},
    }


def watford_evidence(link):
    return {"checked": RUN,
            "facts": {"time": {"url": link, "quote": "Doors 19:00"},
                      "price_now": {"url": link, "quote": "Tickets £8 at the door"},
                      "restrictions": {"url": link, "quote": "All ages welcome"},
                      "address": {"url": link, "quote": "1 Example Road, Watford, WD17 1AA"}},
            "notes": "", "sources": [{"name": "example-wf.test", "url": link, "read_method": "page", "role": "official page"}]}


def watford_batch(records=None, page_rel="raw/test/page.html"):
    """A valid Watford batch. records is a list of watford_record() results (default: one)."""
    records = records or [watford_record()]
    return {"source_report": [{"source": "example-wf.test", "url": "https://example-wf.test/", "read_method": "page",
                               "status": "collected", "reason": "Test fixture.", "items_seen": len(records),
                               "items_kept": len(records), "items_skipped": 0, "skip_reasons": {}}],
            "pages": {r["link"]: page_rel for r in records}, "records": records,
            "evidence": {r["key"]: watford_evidence(r["link"]) for r in records},
            "source_text": {r["key"]: "Pub Quiz at the Test Arms. Doors 19:00. Tickets £8 at the door. All ages welcome." for r in records}}


def lay_out(folder, batch, directory="out", name="test", page_text=PAGE):
    """Writes <directory>/<name>.json and the saved page under folder. Returns the batch path."""
    page_path = os.path.join(folder, next(iter(batch["pages"].values())))
    os.makedirs(os.path.dirname(page_path), exist_ok=True)
    with open(page_path, "w", encoding="utf-8") as fh:
        fh.write(page_text)
    path = os.path.join(folder, directory, name + ".json")
    support.write_json(path, batch)
    return path


def sf_style(batch):
    """The same batch written the San Francisco way: dollars, -08:00, a point in San Francisco, the old run date."""
    batch = copy.deepcopy(batch)
    for r in batch["records"]:
        r["price"]["currency"] = "USD"
        r["map_location"] = {"lat": 37.77, "lon": -122.42}
        for s in r["time"]["sessions"]:
            s["start"] = s["start"].replace("+00:00", "-08:00")
    return batch
