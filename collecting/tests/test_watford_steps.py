"""Steps after the merge, for Watford: the ones that depend on San Francisco hand registers do nothing and exit 0,
and the others read and write watford-collected-* files with the Watford settings. No test reaches the network."""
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
import venueid  # noqa: E402

WF = cities.get("watford")


def records_file(folder, records, evidence=None, prefix="watford"):
    support.write_json(os.path.join(folder, f"{prefix}-collected-records.json"), {"records": records})
    support.write_json(os.path.join(folder, f"{prefix}-collected-evidence.json"),
                       {"evidence": evidence if evidence is not None else {r["id"]: {"batch": "b", "source_key": f"b:{r['id']}"} for r in records}})


def snapshot(folder):
    out = {}
    for root, _, names in os.walk(folder):
        for n in names:
            with open(os.path.join(root, n), "rb") as fh:
                out[os.path.join(root, n)] = fh.read()
    return out


class NoRegisterTest(unittest.TestCase):
    def setUp(self):
        self.tmp = support.temp_folder()
        self.addCleanup(self.tmp.cleanup)
        self.folder = os.path.join(self.tmp.name, "final")
        rec = W.watford_record()
        rec.pop("key")
        rec["id"] = "wf0031"
        rec["kind"] = "Arts and culture"
        records_file(self.folder, [rec])
        self.work = os.path.join(self.tmp.name, "work")
        os.makedirs(self.work)

    def test_sentfill_and_kindfix_say_so_and_write_nothing(self):
        before = snapshot(self.tmp.name)
        for name in ("sentfill.py", "kindfix.py"):
            with self.subTest(script=name):
                result = support.run_script(name, [self.folder, "--city", "watford", "--write"], cwd=self.work)
                self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
                self.assertIn("nothing to do", result.stdout)
                self.assertNotIn("written", result.stdout.split())
        self.assertEqual(snapshot(self.tmp.name), before)

    def test_the_seatgeek_library_and_first_merge_steps_say_so_and_exit_0(self):
        before = snapshot(self.tmp.name)
        cases = {"sgmatch.py": ["-q"], "sgbuild.py": ["-q"], "sfpl.py": ["collect"], "merge.py": [self.folder, "--write"]}
        for name, args in cases.items():
            with self.subTest(script=name):
                bin_dir, marker = support.make_fake_curl(self.tmp.name)
                result = support.run_script(name, args + ["--city", "watford"], cwd=self.work, bin_dir=bin_dir)
                self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
                self.assertIn("has no data for Watford", result.stdout)
                self.assertFalse(os.path.exists(marker), name + " tried to reach the network")
        os.remove(os.path.join(self.tmp.name, "fakebin", "curl"))
        os.rmdir(os.path.join(self.tmp.name, "fakebin"))
        self.assertEqual(snapshot(self.tmp.name), before)

    def test_san_francisco_is_still_the_default_for_these_steps(self):
        result = support.run_script("kindfix.py", [self.folder], cwd=self.work)
        self.assertNotIn("nothing to do", result.stdout)  # the default city reads sf-collected-* and finds none
        self.assertNotEqual(result.returncode, 0)

    def test_venuefill_runs_for_watford_without_a_register(self):
        records = [dict(W.watford_record(), id="wf0031", address="1 Example Road, Watford, WD17 1AA", price={"amount": None, "currency": "GBP", "text": None}),
                   dict(W.watford_record(), id="wf0032", address=None, price={"amount": None, "currency": "GBP", "text": None},
                        place_name="Test Arms")]
        for r in records:
            r.pop("key")
        records_file(self.folder, records)
        support.write_json(os.path.join(self.work, "work", "causes-out.json"), {"b": {"b:wf0032": {"price": "not published"}}})
        result = support.run_script("venuefill.py", [self.folder, "--city", "watford", "--write"], cwd=self.work)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertIn("No venue register for Watford", result.stdout)
        out = {r["id"]: r for r in support.read_json(os.path.join(self.folder, "watford-collected-records.json"))["records"]}
        self.assertEqual(out["wf0032"]["address"], "1 Example Road, Watford, WD17 1AA")
        ev = support.read_json(os.path.join(self.folder, "watford-collected-evidence.json"))["evidence"]
        self.assertEqual(ev["wf0032"]["empty"]["price"], {"code": "not published", "tried": "2026-12-15"})

    def test_idregister_writes_the_watford_file(self):
        rec = {"id": "wf0031", "organiser_id": "org:test-arms", "act_id": None}
        records_file(self.folder, [rec])
        result = support.run_script("idregister.py", [self.folder, "--city", "watford"], cwd=self.work)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        doc = support.read_json(os.path.join(self.folder, "watford-collected-id-register.json"))
        self.assertEqual(doc["organisers"], [{"id": "org:test-arms", "records": ["wf0031"]}])
        self.assertEqual(doc["about"], WF.about["id-register"])
        self.assertFalse(os.path.exists(os.path.join(self.folder, "sf-collected-id-register.json")))

    def test_osmaccess_uses_the_watford_files_and_cache_name(self):
        result = support.run_script("osmaccess.py", [self.folder, "--city", "watford", "--write"], cwd=self.work)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertIn("0 places looked up now", result.stdout)

    def test_review2_checks_a_batch_with_the_watford_window(self):
        batch = W.watford_batch()
        W.lay_out(self.work, batch)
        batch["records"][0]["time"]["sessions"][0]["start"] = "2026-12-14T20:00:00+00:00"   # before the run date
        support.write_json(os.path.join(self.work, "out", "test.json"), batch)
        result = support.run_script("review2.py", ["test", "--city", "watford"], cwd=self.work)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertIn("('date', 'test:quiz', '2026-12-14')", result.stdout)
        self.assertIn("FAIL", result.stdout)   # the checker, run for Watford, rejects the date too

    def test_gaps_and_anchor_accept_the_city_option(self):
        W.lay_out(self.work, W.watford_batch())
        os.makedirs(os.path.join(self.work, "work", "fetch"))
        open(os.path.join(self.work, "work", "fetch", "log.jsonl"), "w").close()
        gaps = support.run_script("gaps.py", ["out", "--city", "watford"], cwd=self.work)
        self.assertEqual(gaps.returncode, 0, gaps.stdout + gaps.stderr)
        self.assertTrue(os.path.exists(os.path.join(self.work, "work", "causes-out.json")))
        anchor = support.run_script("anchor.py", ["out", "--city", "watford"], cwd=self.work)
        self.assertEqual(anchor.returncode, 0, anchor.stdout + anchor.stderr)


class VenueidWatford(unittest.TestCase):
    def tearDown(self):
        locate.configure(cities.get("san_francisco"))

    def test_a_watford_venue_is_matched_by_name_with_the_uk_suffix(self):
        queries = []
        reply = [{"lat": "51.6562", "lon": "-0.3902", "name": "Test Arms", "display_name": "Test Arms, Watford", "osm_type": "node",
                  "osm_id": 7, "category": "amenity", "type": "pub"}]

        def fake_run(cmd, **kw):
            queries.append(cmd[-1])
            return mock.Mock(stdout=json.dumps(reply))
        with support.temp_folder() as tmp:
            folder = os.path.join(tmp, "final")
            rec = {"id": "wf0031", "place_name": "Test Arms", "map_location": {"lat": 51.656, "lon": -0.39}, "venue_id": None, "access": {"step_free": None}}
            records_file(folder, [rec])
            old = os.getcwd()
            os.chdir(tmp)
            try:
                with mock.patch.object(locate.subprocess, "run", fake_run), mock.patch.object(venueid.time, "sleep", lambda s: None), \
                        mock.patch.object(sys, "argv", ["venueid.py", folder, "--city", "watford", "--write"]), redirect_stdout(io.StringIO()):
                    venueid.main()
            finally:
                os.chdir(old)
            out = support.read_json(os.path.join(folder, "watford-collected-records.json"))["records"][0]
            self.assertEqual(out["venue_id"], "osm:node/7")
        self.assertTrue(queries and queries[0].startswith("https://nominatim.openstreetmap.org/search?"))
        self.assertIn("Test+Arms%2C+UK", queries[0])
        self.assertIn("countrycodes=gb", queries[0])

    def test_a_watford_venue_140_m_east_is_still_matched(self):
        reply = [{"lat": "51.656", "lon": str(-0.39 + 0.14 / 69), "name": "Test Arms", "display_name": "Test Arms, Watford",
                  "osm_type": "node", "osm_id": 8, "category": "amenity", "type": "pub"}]
        with support.temp_folder() as tmp:
            folder = os.path.join(tmp, "final")
            rec = {"id": "wf0031", "place_name": "Test Arms", "map_location": {"lat": 51.656, "lon": -0.39}, "venue_id": None, "access": {"step_free": None}}
            records_file(folder, [rec])
            old = os.getcwd()
            os.chdir(tmp)
            try:
                with mock.patch.object(locate.subprocess, "run", lambda cmd, **kw: mock.Mock(stdout=json.dumps(reply))), \
                        mock.patch.object(venueid.time, "sleep", lambda s: None), \
                        mock.patch.object(sys, "argv", ["venueid.py", folder, "--city", "watford", "--write"]), redirect_stdout(io.StringIO()):
                    venueid.main()
            finally:
                os.chdir(old)
            out = support.read_json(os.path.join(folder, "watford-collected-records.json"))["records"][0]
            self.assertEqual(out["venue_id"], "osm:node/8")


if __name__ == "__main__":
    unittest.main()
