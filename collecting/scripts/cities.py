#!/usr/bin/env python3
"""City profiles for the collecting scripts. One profile per city holds every value that differs between
cities: file prefix, ids, time zone and clock change, dates, map box, currency, search settings and the
hand registers. A script takes `--city <slug>` and reads its values from here. A new city needs only a
new profile in CITIES.

Usage: python3 cities.py            lists the cities
       python3 cities.py <slug>     prints one profile as JSON

Scripts call pop_city(argv) first. It removes `--city <slug>` (or `--city=<slug>`) from the arguments
and returns the profile. San Francisco is the default, so a call with no `--city` behaves as before."""
import json
import os
import re
import sys
from dataclasses import asdict, dataclass, field
from datetime import date, datetime, timedelta

DEFAULT_CITY = "san_francisco"


@dataclass(frozen=True)
class City:
    slug: str
    name: str
    prefix: str                  # file prefix: <prefix>-collected-records.json, <prefix>-records.json
    id_prefix: str               # a collected id is <id_prefix><number>, the number padded to id_digits
    first_id: int                # the first number given to a record collected for the first time
    id_digits: int
    old_id_prefix: str           # prefix of the hand-made ids that a takeover may reuse
    tz: str                      # time zone name, for people. The offsets below are what the checker uses
    std_offset: str              # UTC offset in winter
    dst_offset: str              # UTC offset after the clocks go forward
    dst_start: datetime          # local time when the clocks go forward (the first hour that does not exist)
    dst_resume: datetime         # local time that the clocks show right after the jump
    run_date: str                # the day of the collection run: last_checked, sentiment.date, evidence.checked
    run_start: str               # sessions that start before this moment have started (merge2)
    first_day: date              # the first day a session may start
    last_day: date               # the day after the last day a session may start
    box: tuple                   # south, north, west, east
    viewbox: str                 # the box as OpenStreetMap writes it: west,north,east,south. Written out, so the lookup address stays the same as before
    centre: tuple                # a seller's default point for the city name (lat, lon)
    km_per_degree_lon: float
    currency: str
    estimate_field: str          # the estimated usual price, in the city's currency
    area: str                    # words for "map_location is outside ..."
    search_suffix: str           # added to a place name or an address for the OpenStreetMap search
    address_pattern: str         # an address that matches this needs no suffix
    country_codes: str           # OpenStreetMap countrycodes filter, or "" for none
    user_agent_place: str        # the place named in the user agent of OpenStreetMap lookups
    noise_words: tuple           # words dropped from place names and titles when they are compared
    batch_dir: str               # the folder of the batches that merge2 joins
    first_batch_dir: str         # the folder review2 compares them with
    venues_glob: str             # register/ files of venue facts, or "" for none
    review_drop: str             # register/ file of venue facts dropped in review, or ""
    sentiment_glob: str          # register/ files of sentiment judgments, or ""
    kind_film: str               # register/ file of records to set to Film, or ""
    key_alias: str               # register/ file that maps a corrected source key to the key it corrects, or ""
    drop_keys: str               # register/ file of source keys to leave out, or ""
    first_run_ok: bool           # false once the city's first load exists: a missing last load is then a mistake
    locate_deny: str             # register/ file of place names whose search match was cleared in review, or ""
    locate_cache: str            # work/ file that caches OpenStreetMap search replies
    osm_cache: str               # work/ file that caches OpenStreetMap wheelchair tags
    first_merge: bool            # the city had a hand-run first merge (merge.py)
    seatgeek: bool               # the SeatGeek venue table and extracts exist for this city
    library: bool                # the library list-page script exists for this city
    about: dict = field(default_factory=dict)  # the "about" text of each merged file

    @property
    def example_start(self):
        return f"2026-12-18T20:00:00{self.std_offset}"

    @property
    def last_session_day(self):
        return self.last_day - timedelta(days=1)

    @property
    def user_agent(self):
        return f"activity-collector/0.1 (catalogue of things to do in {self.user_agent_place})"

    def new_id(self, n):
        return f"{self.id_prefix}{n:0{self.id_digits}d}"

    def file(self, kind):
        """File name of a collected file: kind is records, evidence, source-text, merged, sources or id-register."""
        return f"{self.prefix}-collected-{kind}.json"

    def old_file(self, kind):
        """File name of a hand-made file: kind is records, evidence or source-text."""
        return f"{self.prefix}-{kind}.json"

    def inside(self, lat, lon):
        return self.box[0] <= lat <= self.box[1] and self.box[2] <= lon <= self.box[3]

    def photo_inputs(self):
        return [self.old_file("records"), self.file("records")]

    def photo_manifest(self):
        return f"{self.prefix}-photos.json"


SF_ABOUT = {
    "records": "San Francisco activities and events collected on 2026-12-10 in two runs by research agents that followed the nine collecting steps by hand, from public pages read while logged out. Same typed record as sf-records.json, with four more fields: address (as the source states it), after_dark, last_checked and sentiment (a mark from 1 to 5 by judgment, with a reason). null means unknown. Times are local to San Francisco. Ids continue from the 30 hand-made records. venue_id is null until a later pass matches each place. Each fact's page and quote are in sf-collected-evidence.json, and a checker confirmed that every quote is on the saved page.",
    "evidence": "Evidence log for sf-collected-records.json, keyed by record id: the page and a word-for-word quote for each fact, the pages each record was read from, and the batch and source key it came from. Checked on 2026-12-10.",
    "source-text": "Source text for sf-collected-records.json, keyed by record id: the part of the source about that activity only, as found, with markup removed. Not rewritten.",
    "merged": "Records that lost a merge on 2026-12-10, each with a pointer to the record that stays. Kept so a later run that meets the same source item does not create the duplicate again.",
    "sources": "One row per source read on 2026-12-10: how it was read, its status with a reason, and its item counts.",
    "id-register": "Register of the organiser and act ids used in sf-collected-records.json, made on 10 December 2026. The ids follow the rule in id-register.json. This file lists each id with the records that use it. It holds no names: the collecting run stored ids only. An id of the form org:eventbrite-organiser-<number> stands for an Eventbrite organiser whose name the listing data did not give.",
}

WATFORD_ABOUT = {
    "records": "Watford (UK) activities and events collected on 2026-12-15 by research agents that followed the collecting steps, from public pages read while logged out. Same typed record as watford-records.json, with four more fields: address (as the source states it), after_dark, last_checked and sentiment (a mark from 1 to 5 by judgment, with a reason). null means unknown. Times are local UK time. Prices are in pounds. A record that is the same activity as one of the 30 hand-made records keeps that record's id (wf01 to wf30). Other ids start at wf0031. venue_id is null until a later pass matches each place. Each fact's page and quote are in watford-collected-evidence.json, and a checker confirmed that every quote is on the saved page.",
    "evidence": "Evidence log for watford-collected-records.json, keyed by record id: the page and a word-for-word quote for each fact, the pages each record was read from, and the batch and source key it came from. Checked on 2026-12-15.",
    "source-text": "Source text for watford-collected-records.json, keyed by record id: the part of the source about that activity only, as found, with markup removed. Not rewritten.",
    "merged": "Records that lost a merge on 2026-12-15, each with a pointer to the record that stays. Kept so a later run that meets the same source item does not create the duplicate again.",
    "sources": "One row per source read on 2026-12-15: how it was read, its status with a reason, and its item counts.",
    "id-register": "Register of the organiser and act ids used in watford-collected-records.json, made on 15 December 2026. The ids follow the rule in id-register.json. This file lists each id with the records that use it. It holds no names: the collecting run stored ids only.",
}

LONDON_ABOUT = {
    "records": "London (UK) activities and events collected on 2026-12-15 by research agents that followed the collecting steps, from public pages read while logged out. Same typed record as the other cities, with four more fields: address (as the source states it), after_dark, last_checked and sentiment (a mark from 1 to 5 by judgment, with a reason). null means unknown. Times are local UK time. Prices are in pounds. Ids start at ldn0001. venue_id is null until a later pass matches each place. Each fact's page and quote are in london-collected-evidence.json, and a checker confirmed that every quote is on the saved page.",
    "evidence": "Evidence log for london-collected-records.json, keyed by record id: the page and a word-for-word quote for each fact, the pages each record was read from, and the batch and source key it came from. Checked on 2026-12-15.",
    "source-text": "Source text for london-collected-records.json, keyed by record id: the part of the source about that activity only, as found, with markup removed. Not rewritten.",
    "merged": "Records that lost a merge on 2026-12-15, each with a pointer to the record that stays. Kept so a later run that meets the same source item does not create the duplicate again.",
    "sources": "One row per source read on 2026-12-15: how it was read, its status with a reason, and its item counts.",
    "id-register": "Register of the organiser and act ids used in london-collected-records.json, made on 15 December 2026. The ids follow the rule in id-register.json. This file lists each id with the records that use it. It holds no names: the collecting run stored ids only.",
}

CITIES = {
    "san_francisco": City(
        slug="san_francisco", name="San Francisco", prefix="sf", id_prefix="sf", first_id=31, id_digits=4,
        old_id_prefix="sf", tz="America/Los_Angeles", std_offset="-08:00", dst_offset="-07:00",
        dst_start=datetime(2027, 3, 14, 2, 0), dst_resume=datetime(2027, 3, 14, 3, 0),
        run_date="2026-12-10", run_start="2026-12-10T16:00:00-08:00",
        first_day=date(2026, 12, 11), last_day=date(2027, 4, 1),
        box=(37.70, 37.84, -122.53, -122.35), viewbox="-122.53,37.84,-122.35,37.70", centre=(37.7749295, -122.4194155), km_per_degree_lon=88,
        currency="USD", estimate_field="normal_price_usd", area="San Francisco",
        search_suffix=", San Francisco, CA", address_pattern=r"san francisco", country_codes="",
        user_agent_place="San Francisco", noise_words=("sf", "san", "francisco"),
        batch_dir="out2", first_batch_dir="out",
        venues_glob="venues-[0-9]*.json", review_drop="review-drop.json",
        sentiment_glob="sentiment/out-*.json", kind_film="kind-film.json",
        key_alias="key-alias.json", drop_keys="drop-keys.json", first_run_ok=False,
        locate_deny="locate-deny.json", locate_cache="locate-cache.json", osm_cache="osm-tags.json",
        first_merge=True, seatgeek=True, library=True, about=SF_ABOUT),
    "watford": City(
        slug="watford", name="Watford", prefix="watford", id_prefix="wf", first_id=31, id_digits=4,
        old_id_prefix="wf", tz="Europe/London", std_offset="+00:00", dst_offset="+01:00",
        dst_start=datetime(2027, 3, 28, 1, 0), dst_resume=datetime(2027, 3, 28, 2, 0),
        run_date="2026-12-15", run_start="2026-12-15T16:00:00+00:00",
        first_day=date(2026, 12, 16), last_day=date(2027, 4, 1),
        box=(51.52, 51.80, -0.62, -0.18), viewbox="-0.62,51.80,-0.18,51.52", centre=(51.6565, -0.3903), km_per_degree_lon=69,
        currency="GBP", estimate_field="normal_price_gbp", area="the Watford area",
        search_suffix=", UK", address_pattern=r"\b(uk|united kingdom|england)\b", country_codes="gb",
        user_agent_place="Watford, UK", noise_words=("watford",),
        batch_dir="out", first_batch_dir="out",
        venues_glob="", review_drop="", sentiment_glob="", kind_film="",
        key_alias="", drop_keys="watford-drop-keys.json", first_run_ok=True,
        locate_deny="", locate_cache="locate-cache-watford.json", osm_cache="osm-tags-watford.json",
        first_merge=False, seatgeek=False, library=False, about=WATFORD_ABOUT),
    "london": City(
        slug="london", name="London", prefix="london", id_prefix="ldn", first_id=1, id_digits=4,
        old_id_prefix="ldn", tz="Europe/London", std_offset="+00:00", dst_offset="+01:00",
        dst_start=datetime(2027, 3, 28, 1, 0), dst_resume=datetime(2027, 3, 28, 2, 0),
        run_date="2026-12-15", run_start="2026-12-15T16:00:00+00:00",
        first_day=date(2026, 12, 16), last_day=date(2027, 4, 1),
        box=(51.28, 51.70, -0.52, 0.34), viewbox="-0.52,51.70,0.34,51.28", centre=(51.5074, -0.1278), km_per_degree_lon=69,
        currency="GBP", estimate_field="normal_price_gbp", area="the London area",
        search_suffix=", London, UK", address_pattern=r"\b(uk|united kingdom|england)\b", country_codes="gb",
        user_agent_place="London, UK", noise_words=("london",),
        batch_dir="out", first_batch_dir="out",
        venues_glob="", review_drop="", sentiment_glob="", kind_film="",
        key_alias="", drop_keys="london-drop-keys.json", first_run_ok=True,
        locate_deny="", locate_cache="locate-cache-london.json", osm_cache="osm-tags-london.json",
        first_merge=False, seatgeek=False, library=False, about=LONDON_ABOUT),
}


def get(slug):
    key = (slug or DEFAULT_CITY).strip().lower().replace("-", "_")
    if key not in CITIES:
        raise KeyError(key)
    return CITIES[key]


def pop_option(argv, name, default=None):
    """Removes `name value` or `name=value` from argv. Returns (value, the other arguments).
    The last one wins. A name with no value at the end is an error."""
    value, rest, i = default, [], 0
    while i < len(argv):
        arg = argv[i]
        if arg == name:
            if i + 1 >= len(argv):
                print(f"{name} needs a value")
                raise SystemExit(2)
            value = argv[i + 1]
            i += 2
            continue
        if arg.startswith(name + "="):
            value = arg[len(name) + 1:]
        else:
            rest.append(arg)
        i += 1
    return value, rest


def pop_city(argv):
    """Takes `--city <slug>` out of argv. Returns (the city, the other arguments). An unknown city
    prints the known ones and exits with 2."""
    slug, rest = pop_option(argv, "--city", DEFAULT_CITY)
    try:
        return get(slug), rest
    except KeyError:
        print(f"unknown city {slug!r}. Known cities: {', '.join(sorted(CITIES))}")
        raise SystemExit(2)


def not_for_city(city, what, flag):
    """For a step that depends on San Francisco hand data. Prints a note and returns True when the
    city has none, so the script exits 0 and writes nothing."""
    if getattr(city, flag):
        return False
    print(f"{what} has no data for {city.name}: nothing to do, nothing written.")
    return True


def register_files(city, pattern):
    """Paths in collecting/register/ for a glob pattern from the profile. [] when the city has none."""
    import glob
    if not pattern:
        return []
    register = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "register")
    return sorted(glob.glob(os.path.join(register, pattern)))


def check_ids(city, new_folder, old_folder):
    """Fails loudly when a record id is used twice: in two files, or twice in one. Looks at
    <prefix>-collected-records.json in new_folder and <prefix>-records.json in old_folder (either may
    be missing). Returns a list of faults. An empty list means each id appears once."""
    where = {}
    faults = []
    for folder, name in ((old_folder, city.old_file("records")), (new_folder, city.file("records"))):
        path = os.path.join(folder, name) if folder else None
        if not path or not os.path.exists(path):
            continue
        with open(path, encoding="utf-8") as fh:
            ids = [r["id"] for r in json.load(fh)["records"]]
        for rid in ids:
            if rid in where:
                faults.append(f"id {rid} is in {where[rid]} and in {path}" if where[rid] != path else f"id {rid} appears twice in {path}")
            else:
                where[rid] = path
    return faults


def main():
    if len(sys.argv) < 2:
        print(__doc__)
        print("Cities:", ", ".join(sorted(CITIES)))
        return 2
    try:
        city = get(sys.argv[1])
    except KeyError:
        print(f"unknown city {sys.argv[1]!r}. Known cities: {', '.join(sorted(CITIES))}")
        return 2
    print(json.dumps(asdict(city), indent=1, default=str, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    sys.exit(main())
