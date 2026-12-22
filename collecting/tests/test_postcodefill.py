"""postcodefill.py: a record with a postcode and no map location gets a point. No test reaches the network."""
import os
import unittest

import support

IN_WATFORD = {"lat": 51.6565, "lon": -0.3903}
DONOR_FACT = {"url": "https://example.org/venue", "quote": "1 High Street"}


def record(rid, address, loc=None):
    return {"id": rid, "address": address, "map_location": loc}


class PostcodeFillTest(unittest.TestCase):
    def setUp(self):
        self.tmp = support.temp_folder()
        self.addCleanup(self.tmp.cleanup)
        self.work = self.tmp.name
        self.folder = os.path.join(self.work, "final")
        records = [
            record("wf0001", "1 High Street, Watford WD17 1AA", dict(IN_WATFORD)),
            record("wf0002", "The Hall, High Street, Watford, wd171aa"),          # same postcode, written another way
            record("wf0003", "2 Park Road, Bushey WD23 3EE"),                     # a saved postcodes.io answer, inside
            record("wf0004", "3 Royal Mile, Edinburgh EH1 1RE"),                  # a saved answer, outside the area
            record("wf0005", "Meet at the station entrance"),                     # no postcode
            record("wf0006", "4 Lost Lane, Watford WD99 9ZZ"),                    # the postcode is not known
        ]
        evidence = {r["id"]: {"facts": {}, "notes": None} for r in records}
        evidence["wf0001"]["facts"]["map_location"] = dict(DONOR_FACT)
        support.write_json(os.path.join(self.folder, "watford-collected-records.json"), {"records": records})
        support.write_json(os.path.join(self.folder, "watford-collected-evidence.json"), {"evidence": evidence})
        saved = os.path.join(self.work, "raw", "postcodes")
        support.write_json(os.path.join(saved, "WD233EE.json"), {"status": 200, "result": {"latitude": 51.6431, "longitude": -0.3602}})
        support.write_json(os.path.join(saved, "EH11RE.json"), {"status": 200, "result": {"latitude": 55.9502, "longitude": -3.1875}})
        support.write_json(os.path.join(saved, "WD999ZZ.json"), {"status": 404, "error": "Postcode not found"})
        self.bin_dir, self.marker = support.make_fake_curl(self.work)

    def run_fill(self, *extra):
        return support.run_script("postcodefill.py", [self.folder, "--city", "watford", *extra], cwd=self.work, bin_dir=self.bin_dir)

    def load(self):
        records = {r["id"]: r for r in support.read_json(os.path.join(self.folder, "watford-collected-records.json"))["records"]}
        evidence = support.read_json(os.path.join(self.folder, "watford-collected-evidence.json"))["evidence"]
        return records, evidence

    def test_dry_run_changes_no_file(self):
        before = self.load()
        result = self.run_fill()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("dry run", result.stdout)
        self.assertEqual(self.load(), before)

    def test_fills_from_a_shared_postcode_and_from_a_saved_answer(self):
        result = self.run_fill("--write")
        self.assertEqual(result.returncode, 0, result.stderr)
        records, evidence = self.load()
        self.assertEqual(records["wf0002"]["map_location"], IN_WATFORD)
        self.assertEqual(records["wf0003"]["map_location"], {"lat": 51.6431, "lon": -0.3602})
        self.assertEqual(evidence["wf0002"]["facts"]["map_location"], dict(DONOR_FACT, taken_from="wf0001"))
        self.assertIn("record wf0001", evidence["wf0002"]["notes"])
        self.assertEqual(evidence["wf0003"]["facts"]["map_location"]["url"], "https://api.postcodes.io/postcodes/WD233EE")
        self.assertIn("postcode WD23 3EE", evidence["wf0003"]["notes"])

    def test_leaves_records_it_cannot_place(self):
        result = self.run_fill("--write")
        self.assertEqual(result.returncode, 0, result.stderr)
        records, evidence = self.load()
        for rid in ("wf0004", "wf0005", "wf0006"):
            self.assertIsNone(records[rid]["map_location"], rid)
            self.assertNotIn("map_location", evidence[rid]["facts"], rid)
        self.assertIn("'outside the area': 1", result.stdout)
        self.assertIn("'no postcode': 1", result.stdout)
        self.assertIn("'not found': 1", result.stdout)

    def test_saved_answers_need_no_network(self):
        self.run_fill("--write")
        self.assertFalse(os.path.exists(self.marker), "a saved postcode answer must not be fetched again")


if __name__ == "__main__":
    unittest.main()
