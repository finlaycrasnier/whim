import os
import unittest

import support

CENTRE = {"lat": 37.7749295, "lon": -122.4194155}


def record(rid, address, loc):
    return {"id": rid, "address": address, "map_location": loc, "venue_id": None}


class LocfixTest(unittest.TestCase):
    def setUp(self):
        self.tmp = support.temp_folder()
        self.addCleanup(self.tmp.cleanup)
        self.folder = os.path.join(self.tmp.name, "final")
        near_a = {"lat": 37.7600, "lon": -122.4100}
        near_b = {"lat": 37.7601, "lon": -122.4101}
        far = {"lat": 37.7900, "lon": -122.4400}
        records = [
            record("sf0001", None, dict(CENTRE)),                              # the seller's default point
            record("sf0002", None, {"lat": 38.5, "lon": -122.4}),              # outside the city
            record("sf0003", "100 Example Street, San Francisco", near_a),
            record("sf0004", "100 Example Street, San Francisco", near_b),
            record("sf0005", "100 Example Street, San Francisco", far),        # same address, 3 km away
            record("sf0006", None, {"lat": 37.7700, "lon": -122.4300}),        # a good point, left alone
        ]
        evidence = {r["id"]: {"facts": {"map_location": {"url": "https://example.test/", "quote": "x"}}} for r in records}
        support.write_json(os.path.join(self.folder, "sf-collected-records.json"), {"records": records})
        support.write_json(os.path.join(self.folder, "sf-collected-evidence.json"), {"evidence": evidence})

    def load(self):
        records = {r["id"]: r for r in support.read_json(os.path.join(self.folder, "sf-collected-records.json"))["records"]}
        evidence = support.read_json(os.path.join(self.folder, "sf-collected-evidence.json"))["evidence"]
        return records, evidence

    def test_dry_run_changes_no_file(self):
        before = self.load()
        result = support.run_script("locfix.py", [self.folder], cwd=self.tmp.name)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(self.load(), before)

    def test_write_clears_bad_points_and_moves_a_stray_record_to_the_venue_point(self):
        result = support.run_script("locfix.py", [self.folder, "--write"], cwd=self.tmp.name)
        self.assertEqual(result.returncode, 0, result.stderr)
        records, evidence = self.load()
        self.assertIsNone(records["sf0001"]["map_location"])
        self.assertNotIn("map_location", evidence["sf0001"]["facts"])
        self.assertIsNone(records["sf0002"]["map_location"])
        self.assertEqual(records["sf0005"]["map_location"], records["sf0003"]["map_location"])
        self.assertEqual(evidence["sf0005"]["facts"]["map_location"]["taken_from"], "sf0003")
        self.assertEqual(records["sf0004"]["map_location"], {"lat": 37.7601, "lon": -122.4101})
        self.assertEqual(records["sf0006"]["map_location"], {"lat": 37.7700, "lon": -122.4300})

    def test_no_argument_prints_usage(self):
        result = support.run_script("locfix.py", [], cwd=self.tmp.name)
        self.assertEqual(result.returncode, 2)
        self.assertIn("Checks map locations", result.stdout)


if __name__ == "__main__":
    unittest.main()
