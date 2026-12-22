"""The scripts with --city watford: the checker, the first merge, the takeover of hand-made ids, the point checks,
and the steps that have nothing to do for a city with no register. No test reaches the network."""
import copy
import io
import json
import os
import sys
import unittest
from contextlib import redirect_stdout
from unittest import mock

import support
import watford_support as W

sys.path.insert(0, support.SCRIPTS)
import cities  # noqa: E402
import locate  # noqa: E402
import merge2  # noqa: E402
import photos  # noqa: E402
import validate  # noqa: E402

WF = cities.get("watford")
SF = cities.get("san_francisco")


class ValidateWatford(unittest.TestCase):
    def setUp(self):
        self.tmp = support.temp_folder()
        self.addCleanup(self.tmp.cleanup)
        self.folder = self.tmp.name

    def check(self, batch, *args):
        path = W.lay_out(self.folder, batch, directory="out")
        return support.run_script("validate.py", [path, *args], cwd=self.folder)

    def test_a_valid_watford_record_passes_with_the_city_option(self):
        result = self.check(W.watford_batch(), "--city", "watford")
        self.assertEqual(result.returncode, 0, result.stdout)
        self.assertIn("1 records, 0 faults", result.stdout)

    def test_the_same_record_fails_for_the_default_city(self):
        result = self.check(W.watford_batch())
        self.assertEqual(result.returncode, 1)
        self.assertIn("missing field 'normal_price_usd'", result.stdout)
        batch = W.watford_batch()
        batch["records"][0]["normal_price_usd"] = 8   # with the field present, the other faults show
        result = self.check(batch)
        self.assertIn("not in the form 2026-12-18T20:00:00-08:00", result.stdout)
        self.assertIn("price.currency must be USD", result.stdout)
        self.assertIn("map_location is outside San Francisco", result.stdout)
        self.assertIn("last_checked must be 2026-12-10", result.stdout)

    def test_a_san_francisco_style_record_fails_for_watford(self):
        result = self.check(W.sf_style(W.watford_batch()), "--city", "watford")
        self.assertEqual(result.returncode, 1)
        self.assertIn("not in the form 2026-12-18T20:00:00+00:00", result.stdout)
        self.assertIn("price.currency must be GBP", result.stdout)
        self.assertIn("map_location is outside the Watford area", result.stdout)

    def test_the_usd_field_name_fails_for_watford(self):
        batch = W.watford_batch()
        rec = batch["records"][0]
        rec["normal_price_usd"] = rec.pop("normal_price_gbp")
        result = self.check(batch, "--city", "watford")
        self.assertIn("missing field 'normal_price_gbp'", result.stdout)

    def test_dates_and_the_run_date_follow_the_city(self):
        batch = W.watford_batch()
        rec = batch["records"][0]
        rec["time"]["sessions"][0]["start"] = "2026-12-15T20:00:00+00:00"   # before the first day
        rec["last_checked"] = "2026-12-10"
        batch["evidence"][rec["key"]]["checked"] = "2026-12-10"
        rec["sentiment"]["date"] = "2026-12-10"
        out = self.check(batch, "--city", "watford").stdout
        self.assertIn("is before 2026-12-16", out)
        self.assertIn("last_checked must be 2026-12-15", out)
        self.assertIn("evidence.checked must be 2026-12-15", out)
        self.assertIn("the date 2026-12-15", out)

    def test_the_last_day_is_the_end_of_march(self):
        batch = W.watford_batch()
        batch["records"][0]["time"]["sessions"][0]["start"] = "2027-04-01T20:00:00+01:00"
        out = self.check(batch, "--city", "watford").stdout
        self.assertIn("is after 2027-03-31", out)

    def test_a_dst_option_in_the_wrong_place_for_the_clock_change(self):
        cases = [("2027-03-28T00:59:00+00:00", None),
                 ("2027-03-28T01:30:00+00:00", "does not exist"),
                 ("2027-03-28T01:30:00+01:00", "does not exist"),
                 ("2027-03-28T02:00:00+01:00", None),
                 ("2027-03-28T02:00:00+00:00", "offset +00:00 is wrong for that date, expected +01:00"),
                 ("2027-03-27T20:00:00+01:00", "offset +01:00 is wrong for that date, expected +00:00"),
                 ("2026-12-18T20:00:00-08:00", "not in the form")]
        for value, fault in cases:
            with self.subTest(value=value):
                parsed, error = validate.parse_iso(value, WF)
                if fault is None:
                    self.assertIsNone(error)
                else:
                    self.assertIn(fault, error)

    def test_the_san_francisco_clock_change_is_unchanged(self):
        self.assertIsNone(validate.parse_iso("2027-03-14T03:00:00-07:00", SF)[1])
        self.assertIn("write the same moment as 03:00 or later with -07:00", validate.parse_iso("2027-03-14T02:30:00-08:00", SF)[1])
        self.assertIn("expected -08:00", validate.parse_iso("2026-12-18T20:00:00-07:00", SF)[1])
        self.assertIn("not in the form", validate.parse_iso("2026-12-18T20:00:00+00:00", SF)[1])

    def test_the_map_box_edges(self):
        for lat, lon, ok in ((51.52, -0.62, True), (51.80, -0.18, True), (51.519, -0.4, False), (51.6, -0.17, False)):
            with self.subTest(lat=lat, lon=lon):
                self.assertEqual(WF.inside(lat, lon), ok)


class MergeWatford(unittest.TestCase):
    def setUp(self):
        self.tmp = support.temp_folder()
        self.addCleanup(self.tmp.cleanup)
        self.root = self.tmp.name
        self.work = os.path.join(self.root, "work")
        os.makedirs(self.work)
        self.prev = os.path.join(self.root, "prev")
        os.makedirs(self.prev)
        self.final = os.path.join(self.root, "final")

    def merge(self, *args):
        return support.run_script("merge2.py", [self.final, "--city", "watford", "--prev", self.prev, *args], cwd=self.work)

    def batch(self, records):
        W.lay_out(self.work, W.watford_batch(records))

    def records(self, folder=None):
        doc = support.read_json(os.path.join(folder or self.final, "watford-collected-records.json"))
        return {r["id"]: r for r in doc["records"]}

    def test_first_run_with_no_previous_files_starts_at_wf0031(self):
        self.batch([W.watford_record(), W.watford_record("test:two", "Open Mic", "https://example-wf.test/mic", "Mic Bar", "2026-12-19T20:00:00+00:00")])
        result = self.merge("--write")
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertIn("FIRST RUN for Watford", result.stdout)
        recs = self.records()
        self.assertEqual(sorted(recs), ["wf0031", "wf0032"])
        self.assertEqual(recs["wf0031"]["title"], "Pub Quiz at the Test Arms")
        for kind in ("records", "evidence", "source-text", "merged", "sources"):
            self.assertTrue(os.path.exists(os.path.join(self.final, f"watford-collected-{kind}.json")), kind)
        self.assertEqual([n for n in os.listdir(self.final) if n.startswith("sf-")], [])
        about = support.read_json(os.path.join(self.final, "watford-collected-records.json"))["about"]
        self.assertIn("Watford", about)
        self.assertEqual(recs["wf0031"]["last_checked"], "2026-12-15")

    def test_a_dry_run_on_a_first_run_writes_nothing(self):
        self.batch([W.watford_record()])
        result = self.merge()
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertFalse(os.path.exists(self.final))

    def test_a_second_run_keeps_ids_and_continues_from_the_highest(self):
        self.batch([W.watford_record(), W.watford_record("test:two", "Open Mic", "https://example-wf.test/mic", "Mic Bar", "2026-12-19T20:00:00+00:00")])
        self.assertEqual(self.merge("--write").returncode, 0)
        loaded = os.path.join(self.root, "loaded")
        os.rename(self.final, loaded)
        self.prev = loaded
        self.batch([W.watford_record("test:three", "Quiz Two", "https://example-wf.test/q2", "Other Arms", "2026-12-17T20:00:00+00:00"),
                    W.watford_record(), W.watford_record("test:two", "Open Mic", "https://example-wf.test/mic", "Mic Bar", "2026-12-19T20:00:00+00:00")])
        result = self.merge("--write")
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertNotIn("FIRST RUN", result.stdout)
        recs = self.records()
        self.assertEqual(sorted(recs), ["wf0031", "wf0032", "wf0033"])
        self.assertEqual(recs["wf0033"]["title"], "Quiz Two")
        self.assertEqual(recs["wf0031"]["title"], "Pub Quiz at the Test Arms")

    def test_a_city_that_was_loaded_before_refuses_a_missing_last_load(self):
        os.makedirs(os.path.join(self.work, "out2"))
        result = support.run_script("merge2.py", [self.final, "--prev", self.prev], cwd=self.work)
        self.assertEqual(result.returncode, 1)
        self.assertIn("has been loaded before", result.stdout)
        self.assertNotIn("Traceback", result.stderr)

    def test_a_previous_folder_with_part_of_a_load_is_refused(self):
        self.batch([W.watford_record()])
        support.write_json(os.path.join(self.prev, "watford-collected-records.json"), {"records": []})
        result = self.merge()
        self.assertEqual(result.returncode, 1)
        self.assertIn("holds part of the last load only", result.stdout)

    def test_the_batch_folder_can_be_named(self):
        W.lay_out(self.work, W.watford_batch(), directory="batches")
        self.assertEqual(self.merge("--write", "--batch-dir", "batches").returncode, 0)
        self.assertEqual(sorted(self.records()), ["wf0031"])
        missing = self.merge("--batch-dir", "nowhere")
        self.assertEqual(missing.returncode, 1)
        self.assertIn("no input", missing.stdout)


class TakeoverWatford(MergeWatford):
    def setUp(self):
        super().setUp()
        self.old = os.path.join(self.root, "old")

        def old_record(rid, link, place, title):
            return {"id": rid, "title": title, "link": link, "place_name": place}
        self.old_records = [
            old_record("wf01", "https://www.example-wf.test/", "Museum Place", "The Old Museum"),          # same link and place as record A
            old_record("wf02", "https://other.test/x", "Test Hall", "Quiz Night!"),                        # same place and title as B
            old_record("wf03", "https://other.test/y", "Nowhere", "No match for this one"),               # stays
        ]
        support.write_json(os.path.join(self.old, "watford-records.json"), {"about": "old", "records": self.old_records})
        support.write_json(os.path.join(self.old, "watford-evidence.json"), {"about": "old", "evidence": {r["id"]: {"checked": "x"} for r in self.old_records}})
        support.write_json(os.path.join(self.old, "watford-source-text.json"), {"about": "old", "texts": {r["id"]: {"text": r["id"]} for r in self.old_records}})
        self.batch([
            W.watford_record("test:a", "Museum Visit", "http://example-wf.test", "Museum Place", "2026-12-18T10:00:00+00:00"),
            W.watford_record("test:b", "quiz night", "https://example-wf.test/b", "test hall", "2026-12-18T20:00:00+00:00"),
            W.watford_record("test:c", "Something Else", "https://example-wf.test/c", "Third Place", "2026-12-19T20:00:00+00:00"),
        ])

    def old_state(self):
        state = {}
        for n in sorted(os.listdir(self.old)):
            with open(os.path.join(self.old, n), "rb") as fh:
                state[n] = fh.read()
        return state

    def test_a_dry_run_prints_each_takeover_and_writes_nothing(self):
        before = self.old_state()
        result = self.merge("--take-over", "--old", self.old)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertIn("would take over wf01: 'Museum Visit'", result.stdout)
        self.assertIn("would take over wf02: 'quiz night'", result.stdout)
        self.assertIn("2 of 3 hand-made records taken over, 1 stay", result.stdout)
        self.assertEqual(self.old_state(), before)
        self.assertFalse(os.path.exists(self.final))

    def test_write_gives_the_old_ids_and_removes_the_old_records(self):
        before = self.old_state()
        result = self.merge("--take-over", "--old", self.old, "--write")
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        recs = self.records()
        self.assertEqual(set(recs), {"wf01", "wf02", "wf0031"})
        self.assertEqual(recs["wf01"]["title"], "Museum Visit")
        self.assertEqual(recs["wf02"]["title"], "quiz night")
        self.assertEqual(recs["wf0031"]["title"], "Something Else")
        evidence = support.read_json(os.path.join(self.final, "watford-collected-evidence.json"))["evidence"]
        self.assertIn("Took the id of the hand-made record wf01", evidence["wf01"]["notes"])
        texts = support.read_json(os.path.join(self.final, "watford-collected-source-text.json"))["texts"]
        self.assertEqual(set(texts), {"wf01", "wf02", "wf0031"})
        for name, key in (("watford-records.json", "records"), ("watford-evidence.json", "evidence"), ("watford-source-text.json", "texts")):
            doc = support.read_json(os.path.join(self.final, name))     # the trimmed copies sit with the merged files
            ids = [r["id"] for r in doc[key]] if key == "records" else list(doc[key])
            self.assertEqual(ids, ["wf03"], name)
        self.assertEqual(self.old_state(), before)                      # --old is not touched, so the step can run again
        self.assertIn("id check: no id is in two files", result.stdout)

    def test_in_place_changes_the_files_in_old(self):
        result = self.merge("--take-over", "--old", self.old, "--in-place", "--write")
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        for name, key in (("watford-records.json", "records"), ("watford-evidence.json", "evidence"), ("watford-source-text.json", "texts")):
            doc = support.read_json(os.path.join(self.old, name))
            ids = [r["id"] for r in doc[key]] if key == "records" else list(doc[key])
            self.assertEqual(ids, ["wf03"], name)
            self.assertFalse(os.path.exists(os.path.join(self.final, name)), name)

    def test_a_second_run_gives_the_same_ids(self):
        self.assertEqual(self.merge("--take-over", "--old", self.old, "--write").returncode, 0)
        first = {r["id"]: r["title"] for r in self.records().values()}
        again = self.merge("--take-over", "--old", self.old, "--write")
        self.assertEqual(again.returncode, 0, again.stdout)
        self.assertEqual({r["id"]: r["title"] for r in self.records().values()}, first)

    def test_a_leftover_old_record_with_a_taken_id_makes_idregister_fail(self):
        self.assertEqual(self.merge("--take-over", "--old", self.old, "--write").returncode, 0)
        loaded = support.run_script("idregister.py", [self.final, "--city", "watford", "--old", self.old], cwd=self.work)
        self.assertEqual(loaded.returncode, 1)          # --old still holds wf01: the files were not loaded yet
        self.assertIn("ID CHECK FAILED", loaded.stdout)
        fine = support.run_script("idregister.py", [self.final, "--city", "watford", "--old", self.final], cwd=self.work)
        self.assertEqual(fine.returncode, 0, fine.stdout)

    def test_the_old_files_are_not_touched_without_the_flag(self):
        before = self.old_state()
        result = self.merge("--write", "--prev", self.prev)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertEqual(sorted(self.records()), ["wf0031", "wf0032", "wf0033"])
        self.assertEqual(self.old_state(), before)

    def test_a_missing_source_text_file_is_skipped_with_a_note(self):
        os.remove(os.path.join(self.old, "watford-source-text.json"))
        result = self.merge("--take-over", "--old", self.old, "--write")
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertIn("watford-source-text.json: not in", result.stdout)

    def test_a_link_shared_by_two_old_records_is_not_guessed(self):
        self.old_records.append({"id": "wf04", "title": "Twin", "link": "https://example-wf.test/c", "place_name": "Third Place"})
        self.old_records.append({"id": "wf05", "title": "Twin two", "link": "https://example-wf.test/c/", "place_name": "Third Place"})
        support.write_json(os.path.join(self.old, "watford-records.json"), {"about": "old", "records": self.old_records})
        result = self.merge("--take-over", "--old", self.old)
        self.assertIn("NOT taken over: 'Something Else' matches 2 hand-made records", result.stdout)
        self.assertIn("2 of 5 hand-made records taken over", result.stdout)

    def test_two_records_that_fit_one_id_equally_take_none_of_it(self):
        self.batch([
            W.watford_record("test:a", "Museum Visit", "http://example-wf.test", "Museum Place", "2026-12-18T10:00:00+00:00"),
            W.watford_record("test:a2", "Museum Evening", "https://www.example-wf.test/", "Museum Place", "2026-12-19T10:00:00+00:00"),
        ])
        result = self.merge("--take-over", "--old", self.old, "--write")
        self.assertEqual(result.returncode, 0, result.stdout)
        self.assertIn("wf01 (The Old Museum) fits 2 records equally", result.stdout)
        self.assertEqual(set(self.records()), {"wf0031", "wf0032"})

    def test_the_record_that_matches_by_link_and_by_name_wins_the_id(self):
        self.batch([
            W.watford_record("test:a", "Museum Visit", "http://example-wf.test", "Museum Place", "2026-12-18T10:00:00+00:00"),
            W.watford_record("test:a2", "The Old Museum", "https://www.example-wf.test/", "Museum Place", "2026-12-19T10:00:00+00:00"),
        ])
        result = self.merge("--take-over", "--old", self.old, "--write")
        self.assertEqual(result.returncode, 0, result.stdout)
        recs = self.records()
        self.assertEqual(recs["wf01"]["title"], "The Old Museum")
        self.assertIn("'Museum Visit' also matches wf01, which fits 'The Old Museum' better", result.stdout)

    def test_a_record_that_already_has_an_id_says_so(self):
        self.assertEqual(self.merge("--write").returncode, 0)  # a first load without the takeover
        loaded = os.path.join(self.root, "loaded")
        os.rename(self.final, loaded)
        self.prev = loaded
        result = self.merge("--take-over", "--old", self.old)
        self.assertIn("already has the id wf0031 and also matches wf01", result.stdout)

    def test_the_id_check_fails_loudly_for_an_id_in_two_files(self):
        old_records = os.path.join(self.old, "watford-records.json")
        os.makedirs(self.final)
        support.write_json(os.path.join(self.final, "watford-collected-records.json"), {"records": [{"id": "wf01"}, {"id": "wf0031"}]})
        self.assertEqual(cities.check_ids(WF, self.final, self.old), [f"id wf01 is in {old_records} and in {os.path.join(self.final, 'watford-collected-records.json')}"])
        support.write_json(os.path.join(self.final, "watford-collected-records.json"), {"records": [{"id": "wf0031"}, {"id": "wf0031"}]})
        self.assertIn("appears twice", cities.check_ids(WF, self.final, self.old)[0])
        # idregister.py exits 1 and says so
        support.write_json(os.path.join(self.final, "watford-collected-records.json"), {"records": [{"id": "wf01", "organiser_id": "org:x"}]})
        result = support.run_script("idregister.py", [self.final, "--city", "watford", "--old", self.old], cwd=self.work)
        self.assertEqual(result.returncode, 1)
        self.assertIn("ID CHECK FAILED", result.stdout)

    def test_the_id_check_passes_when_the_ids_are_apart(self):
        os.makedirs(self.final)
        support.write_json(os.path.join(self.final, "watford-collected-records.json"), {"records": [{"id": "wf0031", "organiser_id": "org:x"}]})
        result = support.run_script("idregister.py", [self.final, "--city", "watford", "--old", self.old], cwd=self.work)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertTrue(os.path.exists(os.path.join(self.final, "watford-collected-id-register.json")))


class PlanTakeovers(unittest.TestCase):
    def test_links_are_the_same_after_scheme_www_and_a_trailing_slash(self):
        same = ["https://www.Example.com/a/", "http://example.com/a", "example.com/a", "HTTPS://WWW.EXAMPLE.COM/a///"]
        self.assertEqual(len({merge2.norm_link(u) for u in same}), 1)
        self.assertNotEqual(merge2.norm_link("https://example.com/a"), merge2.norm_link("https://example.com/b"))
        self.assertNotEqual(merge2.norm_link("https://example.com/a?x=1"), merge2.norm_link("https://example.com/a"))

    def test_a_group_matches_through_any_member(self):
        old = [{"id": "wf09", "link": "https://official.test/e", "place_name": "P", "title": "T"}]
        members = [{"link": "https://listing.test/e", "place_name": "Q", "title": "Other"},
                   {"link": "http://www.official.test/e/", "place_name": "p", "title": "Other 2"}]
        taken, notes = merge2.plan_takeovers([(0, members)], old)
        self.assertEqual(taken, {0: ("wf09", "same link and place or title")})
        self.assertEqual(notes, [])

    def test_a_shared_listing_link_with_another_place_and_title_takes_nothing(self):
        listing = "https://www.hertfordshire.gov.uk/services/libraries-and-archives/events-and-things-to-do/library-events.aspx"
        old = [{"id": "wf28", "link": listing, "place_name": "North Watford Library", "title": "Author interview watch party, North Watford Library",
                "map_location": {"lat": 51.68032, "lon": -0.39434}}]
        members = [{"link": listing, "place_name": "Central Library", "title": "Rhyme Time for under fives",
                    "map_location": {"lat": 51.6575, "lon": -0.4005}}]
        taken, notes = merge2.plan_takeovers([(0, members)], old)
        self.assertEqual(taken, {})
        self.assertEqual(len(notes), 1)
        self.assertIn("NOT taken over: 'Rhyme Time for under fives' has the link of wf28", notes[0])

    def test_a_shared_link_with_map_points_within_300_m_or_a_close_title_takes_the_id(self):
        old = [{"id": "wf28", "link": "https://list.test/events", "place_name": "North Watford Library", "title": "Author interview watch party",
                "map_location": {"lat": 51.68032, "lon": -0.39434}}]
        near = [{"link": "https://list.test/events", "place_name": "N. Watford Lib", "title": "Book talk",
                 "map_location": {"lat": 51.6815, "lon": -0.39434}}]
        far = [{"link": "https://list.test/events", "place_name": "N. Watford Lib", "title": "Book talk",
                "map_location": {"lat": 51.6835, "lon": -0.39434}}]
        titled = [{"link": "https://list.test/events", "place_name": "Elsewhere", "title": "Author Interview Watch Party!"}]
        self.assertEqual(merge2.plan_takeovers([(0, near)], old)[0], {0: ("wf28", "same link and place or title")})
        self.assertEqual(merge2.plan_takeovers([(0, far)], old)[0], {})
        self.assertEqual(merge2.plan_takeovers([(0, titled)], old)[0], {0: ("wf28", "same link and place or title")})

    def test_a_link_match_and_a_name_match_on_the_same_old_record_is_the_strongest(self):
        old = [{"id": "wf01", "link": "https://a.test/", "place_name": "Hall", "title": "Show"},
               {"id": "wf02", "link": "https://b.test/", "place_name": "Hall", "title": "Show"}]
        members = [{"link": "https://a.test", "place_name": "hall", "title": "SHOW!"}]
        taken, notes = merge2.plan_takeovers([(0, members)], old)
        self.assertEqual(taken, {0: ("wf01", "same link, same place and title")})


class LocfixWatford(unittest.TestCase):
    def setUp(self):
        self.tmp = support.temp_folder()
        self.addCleanup(self.tmp.cleanup)
        self.folder = os.path.join(self.tmp.name, "final")
        wf_points = {"wf0031": {"lat": 51.66, "lon": -0.40}, "wf0032": {"lat": 51.65, "lon": -0.41}}
        records = [{"id": k, "address": None, "map_location": v, "venue_id": None} for k, v in wf_points.items()]
        records.append({"id": "wf0033", "address": None, "map_location": {"lat": 37.77, "lon": -122.42}, "venue_id": None})   # a San Francisco point
        records.append({"id": "wf0034", "address": None, "map_location": {"lat": 51.6565, "lon": -0.3903}, "venue_id": None})  # the default point
        evidence = {r["id"]: {"facts": {"map_location": {"url": "https://example.test/", "quote": "x"}}} for r in records}
        support.write_json(os.path.join(self.folder, "watford-collected-records.json"), {"records": records})
        support.write_json(os.path.join(self.folder, "watford-collected-evidence.json"), {"evidence": evidence})

    def load(self):
        return {r["id"]: r for r in support.read_json(os.path.join(self.folder, "watford-collected-records.json"))["records"]}

    def test_watford_points_stay_and_points_outside_the_box_are_cleared(self):
        result = support.run_script("locfix.py", [self.folder, "--city", "watford", "--write"], cwd=self.tmp.name)
        self.assertEqual(result.returncode, 0, result.stderr)
        recs = self.load()
        self.assertEqual(recs["wf0031"]["map_location"], {"lat": 51.66, "lon": -0.40})
        self.assertEqual(recs["wf0032"]["map_location"], {"lat": 51.65, "lon": -0.41})
        self.assertIsNone(recs["wf0033"]["map_location"])
        self.assertIsNone(recs["wf0034"]["map_location"])

    def test_the_default_city_still_clears_a_point_outside_san_francisco(self):
        result = support.run_script("locfix.py", [self.folder, "--write"], cwd=self.tmp.name)
        # the default city reads sf-collected-* files, so the Watford folder holds nothing it can use
        self.assertNotEqual(result.returncode, 0)
        sf_folder = os.path.join(self.tmp.name, "sf")
        support.write_json(os.path.join(sf_folder, "sf-collected-records.json"), {"records": [
            {"id": "sf0031", "address": None, "map_location": {"lat": 51.66, "lon": -0.40}, "venue_id": None},
            {"id": "sf0032", "address": None, "map_location": {"lat": 37.77, "lon": -122.42}, "venue_id": None}]})
        support.write_json(os.path.join(sf_folder, "sf-collected-evidence.json"), {"evidence": {"sf0031": {"facts": {}}, "sf0032": {"facts": {}}}})
        result = support.run_script("locfix.py", [sf_folder, "--write"], cwd=self.tmp.name)
        self.assertEqual(result.returncode, 0, result.stderr)
        recs = {r["id"]: r for r in support.read_json(os.path.join(sf_folder, "sf-collected-records.json"))["records"]}
        self.assertIsNone(recs["sf0031"]["map_location"])
        self.assertEqual(recs["sf0032"]["map_location"], {"lat": 37.77, "lon": -122.42})


class LocateWatford(unittest.TestCase):
    """locate.py with a canned search reply: no request leaves the process."""

    def tearDown(self):
        locate.configure(SF)

    def test_the_search_address_has_the_country_and_the_box(self):
        locate.configure(WF)
        seen = []

        def fake_run(cmd, **kw):
            seen.append(cmd)
            return mock.Mock(stdout="[]")
        with mock.patch.object(locate.subprocess, "run", fake_run):
            url, _ = locate.search("Studio Tour Drive, Leavesden, WD25 7LR, UK")
        self.assertIn("countrycodes=gb", url)
        self.assertIn("viewbox=-0.62%2C51.80%2C-0.18%2C51.52", url)
        self.assertIn("bounded=1", url)
        self.assertIn("Watford, UK", seen[0][seen[0].index("-A") + 1])

    def test_the_san_francisco_search_address_has_no_country_filter(self):
        locate.configure(SF)
        with mock.patch.object(locate.subprocess, "run", lambda cmd, **kw: mock.Mock(stdout="[]")):
            url, _ = locate.search("100 Example Street, San Francisco, CA")
        self.assertNotIn("countrycodes", url)
        self.assertIn("viewbox=-122.53%2C37.84%2C-122.35%2C37.70", url)

    def test_main_locates_a_watford_record_by_address_and_adds_the_uk_suffix(self):
        queries = []
        reply = [{"lat": "51.69098", "lon": "-0.41829", "name": "Studio", "display_name": "Studio, Leavesden, UK",
                  "osm_type": "way", "osm_id": 5, "category": "tourism", "type": "attraction"}]

        def fake_run(cmd, **kw):
            queries.append(cmd[-1])
            return mock.Mock(stdout=json.dumps(reply))
        with support.temp_folder() as tmp:
            folder = os.path.join(tmp, "final")
            rec = {"id": "wf0031", "place_name": "Studio", "address": "Studio Tour Drive, Leavesden WD25 7LR", "map_location": None, "venue_id": None}
            support.write_json(os.path.join(folder, "watford-collected-records.json"), {"records": [rec]})
            support.write_json(os.path.join(folder, "watford-collected-evidence.json"), {"evidence": {"wf0031": {"facts": {}}}})
            old_cwd = os.getcwd()
            os.chdir(tmp)
            try:
                with mock.patch.object(locate.subprocess, "run", fake_run), mock.patch.object(locate.time, "sleep", lambda s: None), \
                        mock.patch.object(sys, "argv", ["locate.py", folder, "--city", "watford", "--write"]), redirect_stdout(io.StringIO()):
                    locate.main()
            finally:
                os.chdir(old_cwd)
            out = support.read_json(os.path.join(folder, "watford-collected-records.json"))["records"][0]
            self.assertEqual(out["map_location"], {"lat": 51.69098, "lon": -0.41829})
            self.assertTrue(os.path.exists(os.path.join(tmp, "work", "locate-cache-watford.json")))
            self.assertFalse(os.path.exists(os.path.join(tmp, "work", "locate-cache.json")))
            ev = support.read_json(os.path.join(folder, "watford-collected-evidence.json"))["evidence"]["wf0031"]
            self.assertIn("on 2026-12-15", ev["notes"])
        self.assertTrue(any("WD25+7LR%2C+UK" in q or "WD25 7LR, UK" in q for q in queries), queries)


class PhotosWatford(unittest.TestCase):
    def tearDown(self):
        photos.configure(SF)

    def test_the_inputs_and_the_manifest_are_the_cities(self):
        photos.configure(WF)
        self.assertEqual([os.path.basename(p) for p in photos.INPUTS], ["watford-records.json", "watford-collected-records.json"])
        self.assertEqual(os.path.basename(photos.MANIFEST), "watford-photos.json")
        self.assertTrue(photos.CACHE_ROOT.endswith(os.path.join("collecting", "cache", "watford")))
        photos.configure(SF)
        self.assertEqual([os.path.basename(p) for p in photos.INPUTS], ["sf-records.json", "sf-collected-records.json"])
        self.assertEqual(os.path.basename(photos.MANIFEST), "sf-photos.json")
        self.assertTrue(photos.CACHE_ROOT.endswith(os.path.join("collecting", "cache")))

    def test_plan_reads_watford_files_only_and_makes_no_request(self):
        with support.temp_folder() as tmp:
            data = os.path.join(tmp, "data")
            support.write_json(os.path.join(data, "watford-records.json"), {"records": [{"id": "wf01", "title": "A", "photo": "https://img.example.test/a.jpg"}]})
            support.write_json(os.path.join(data, "watford-collected-records.json"), {"records": [{"id": "wf0031", "title": "B", "photo": "https://img.example.test/b.jpg"}]})
            support.write_json(os.path.join(data, "sf-records.json"), {"records": [{"id": "sf01", "title": "C", "photo": "https://img.example.test/c.jpg"}]})
            buf = io.StringIO()
            with mock.patch.object(photos, "DATA", data), mock.patch.object(photos.subprocess, "run", side_effect=AssertionError("a request")), \
                    redirect_stdout(buf), mock.patch.object(sys, "stderr", io.StringIO()):
                code = photos.main(["--city", "watford", "plan"])
            self.assertEqual(code, 0)
            self.assertIn("2 records, 2 with a photo address", buf.getvalue() + "")
