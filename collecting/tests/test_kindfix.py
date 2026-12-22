import os
import unittest

import support


def record(rid, kind, title):
    return {"id": rid, "kind": kind, "title": title}


class KindfixTest(unittest.TestCase):
    def setUp(self):
        self.tmp = support.temp_folder()
        self.addCleanup(self.tmp.cleanup)
        self.folder = os.path.join(self.tmp.name, "final")
        listed = support.read_json(os.path.join(support.REGISTER, "kind-film.json"))
        batch, source_key = listed[0].split("|", 1)
        records = [
            record("sf0001", "Arts and culture", "A cinema programme item"),
            record("sf0002", "Live shows", "National Theatre Live: A Test Play"),
            record("sf0003", "Live shows", "A film with a live score"),
            record("sf0004", "Arts and culture", "A gallery talk"),
            record("sf0005", "Arts and culture", "An item named in the register list"),
        ]
        evidence = {
            "sf0001": {"batch": "film", "source_key": "film:1"},
            "sf0002": {"batch": "film", "source_key": "film:2"},
            "sf0003": {"batch": "film", "source_key": "film:3"},
            "sf0004": {"batch": "museums", "source_key": "museums:4"},
            "sf0005": {"batch": batch, "source_key": source_key},
        }
        support.write_json(os.path.join(self.folder, "sf-collected-records.json"), {"records": records})
        support.write_json(os.path.join(self.folder, "sf-collected-evidence.json"), {"evidence": evidence})

    def kinds(self):
        doc = support.read_json(os.path.join(self.folder, "sf-collected-records.json"))
        return {r["id"]: r["kind"] for r in doc["records"]}

    def test_dry_run_changes_no_file(self):
        before = self.kinds()
        result = support.run_script("kindfix.py", [self.folder], cwd=self.tmp.name)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertNotIn("written", result.stdout)
        self.assertEqual(self.kinds(), before)

    def test_write_sets_film_by_rule_and_by_the_register_list(self):
        result = support.run_script("kindfix.py", [self.folder, "--write"], cwd=self.tmp.name)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("written", result.stdout)
        self.assertEqual(self.kinds(), {
            "sf0001": "Film",            # Arts and culture from a cinema programme
            "sf0002": "Film",            # a filmed theatre broadcast
            "sf0003": "Live shows",      # a live score stays a live show
            "sf0004": "Arts and culture",
            "sf0005": "Film",            # listed in collecting/register/kind-film.json
        })

    def test_no_argument_prints_usage(self):
        result = support.run_script("kindfix.py", [], cwd=self.tmp.name)
        self.assertEqual(result.returncode, 2)
        self.assertIn("Usage", result.stdout)


if __name__ == "__main__":
    unittest.main()
