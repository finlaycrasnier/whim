"""The scripts read their inputs from the repo and their working data from the folder they run in. The collected files
are not in the repo, so the tests that need one put a made-up file in a copy of the scripts."""
import os
import unittest

import support


class SentfillTest(unittest.TestCase):
    def setUp(self):
        self.tmp = support.temp_folder()
        self.addCleanup(self.tmp.cleanup)
        self.folder = os.path.join(self.tmp.name, "final")
        self.key = "madeup|madeup:lantern-choir"
        self.judgment = {"mark": 5, "reason": " A made-up choir that everyone in the test likes. "}
        self.scripts = support.copy_of_repo(self.tmp.name, register={
            "sentiment/out-1.json": {self.key: self.judgment, "madeup|madeup:no-mark": {"mark": 9, "reason": "Not a mark."}}})
        batch, source_key = self.key.split("|", 1)
        blanket = {"mark": 3, "reason": "A blanket mark.", "date": "2026-12-10", "pages": ["https://example.test/"]}
        records = [{"id": "sf0001", "sentiment": dict(blanket)}, {"id": "sf0002", "sentiment": dict(blanket)}]
        evidence = {"sf0001": {"batch": batch, "source_key": source_key},
                    "sf0002": {"batch": "nobatch", "source_key": "nobatch:none"}}
        support.write_json(os.path.join(self.folder, "sf-collected-records.json"), {"records": records})
        support.write_json(os.path.join(self.folder, "sf-collected-evidence.json"), {"evidence": evidence})

    def test_a_judgment_in_the_register_replaces_the_blanket_mark(self):
        result = support.run_script("sentfill.py", [self.folder, "--write"], cwd=self.tmp.name, scripts=self.scripts)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("1 judgments on file, 1 applied", result.stdout)
        records = {r["id"]: r for r in support.read_json(os.path.join(self.folder, "sf-collected-records.json"))["records"]}
        self.assertEqual(records["sf0001"]["sentiment"], {"mark": self.judgment["mark"], "reason": self.judgment["reason"].strip(),
                                                          "date": "2026-12-10", "pages": []})
        self.assertEqual(records["sf0002"]["sentiment"]["reason"], "A blanket mark.")

    def test_with_no_sentiment_file_it_says_so_and_writes_nothing(self):
        path = os.path.join(self.folder, "sf-collected-records.json")
        before = support.read_json(path)
        scripts = support.copy_of_repo(os.path.join(self.tmp.name, "bare"))
        result = support.run_script("sentfill.py", [self.folder, "--write"], cwd=self.tmp.name, scripts=scripts)
        self.assertEqual(result.returncode, 1, result.stdout + result.stderr)
        self.assertIn("no input", result.stdout)
        self.assertEqual(support.read_json(path), before)


class Merge2Test(unittest.TestCase):
    def test_the_default_previous_load_is_planning_data_in_the_repo(self):
        with support.temp_folder() as tmp:
            os.makedirs(os.path.join(tmp, "out2"))  # a working folder with no batch
            stored = [dict(support.good_batch()["records"][0], id=f"sf000{n}", title=f"Made-up night {n}") for n in (31, 32)]
            evidence = {r["id"]: {"batch": "madeup", "source_key": f"madeup:{r['id']}"} for r in stored}
            scripts = support.copy_of_repo(tmp, data={
                "sf-collected-records.json": {"records": stored}, "sf-collected-evidence.json": {"evidence": evidence},
                "sf-collected-merged.json": {"merged": []}})
            result = support.run_script("merge2.py", [os.path.join(tmp, "merged")], cwd=tmp, scripts=scripts)
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertIn("0 records in 0 batches", result.stdout)
            self.assertIn("2 first-merge records not in this run", result.stdout)
            self.assertFalse(os.path.exists(os.path.join(tmp, "merged")), "a dry run must write nothing")

    def test_a_write_with_no_previous_source_text_stops_and_writes_nothing(self):
        with support.temp_folder() as tmp:
            os.makedirs(os.path.join(tmp, "out2"))
            os.makedirs(os.path.join(tmp, "prev"))
            result = support.run_script("merge2.py", [os.path.join(tmp, "merged"), "--write", "--prev", os.path.join(tmp, "prev")], cwd=tmp)
            self.assertEqual(result.returncode, 1, result.stdout + result.stderr)
            self.assertIn("sf-collected-source-text.json is missing", result.stdout)
            self.assertNotIn("Traceback", result.stderr)
            self.assertFalse(os.path.exists(os.path.join(tmp, "merged")))


class FetchTest(unittest.TestCase):
    def test_a_site_on_the_tracked_blocked_list_stays_blocked_with_no_request(self):
        blocked = support.read_json(os.path.join(support.STATE, "blocked.json"))
        host = next(h for h in sorted(blocked) if h.count(".") == 1)
        with support.temp_folder() as tmp:
            bin_dir, marker = support.make_fake_curl(tmp)
            result = support.run_script("fetch.py", [f"https://www.{host}/events", "--out", "raw/x/page.html"], cwd=tmp, bin_dir=bin_dir)
            self.assertEqual(result.returncode, 4, result.stdout + result.stderr)
            self.assertIn(f"BLOCKED {host}", result.stdout)
            self.assertFalse(os.path.exists(marker), "fetch.py must not call curl for a blocked site")
            self.assertFalse(os.path.exists(os.path.join(tmp, "raw", "x", "page.html")))


class GapsTest(unittest.TestCase):
    def test_a_record_on_a_blocked_site_gets_the_cause_blocked(self):
        blocked = support.read_json(os.path.join(support.STATE, "blocked.json"))
        host = next(h for h in sorted(blocked) if h.count(".") == 1)
        batch = support.good_batch()
        rec = batch["records"][0]
        rec["link"] = f"https://{host}/event/1"
        rec["price"] = {"amount": None, "currency": "USD", "text": None}
        with support.temp_folder() as tmp:
            support.lay_out_batch(tmp, batch)
            os.makedirs(os.path.join(tmp, "work", "fetch"))
            open(os.path.join(tmp, "work", "fetch", "log.jsonl"), "w").close()
            result = support.run_script("gaps.py", ["out2"], cwd=tmp)
            self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
            causes = support.read_json(os.path.join(tmp, "work", "causes-out2.json"))
            self.assertEqual(causes["test"]["test:jazz-night"]["price"], "blocked")

    def test_no_fetch_log_is_a_clean_exit(self):
        with support.temp_folder() as tmp:
            support.lay_out_batch(tmp, support.good_batch())
            result = support.run_script("gaps.py", ["out2"], cwd=tmp)
            self.assertEqual(result.returncode, 1)
            self.assertIn("no input", result.stdout)
            self.assertNotIn("Traceback", result.stderr)


class SeatGeekTest(unittest.TestCase):
    EXTRACTS = {"extract-2.txt": "1\tTest Room\t100 Example Street\tSan Francisco\t94110\t37.76\t-122.42\thttps://example.test/\n---\n",
                "extract-4.txt": "\n---\n",
                "extract-5.txt": "none\n---\n1\tTest Room\t100 Example Street\t94110\t37.76\t-122.42\n",
                "extract-6.txt": "none\n---\n1\tTest Room\t100 Example Street\t94110\t37.76\t-122.42\n"}

    def lay_out(self, tmp, extracts):
        support.write_json(os.path.join(tmp, "work", "final", "sf-collected-records.json"), {"records": []})
        os.makedirs(os.path.join(tmp, "raw", "seatgeek"))
        open(os.path.join(tmp, "raw", "seatgeek", "events.tsv"), "w").close()
        for name in extracts:
            with open(os.path.join(tmp, "raw", "seatgeek", name), "w") as fh:
                fh.write(self.EXTRACTS[name])

    def test_missing_extracts_are_a_clean_exit(self):
        for name in ("sgmatch.py", "sgbuild.py"):
            with self.subTest(script=name), support.temp_folder() as tmp:
                self.lay_out(tmp, ["extract-2.txt"])
                result = support.run_script(name, ["-q"], cwd=tmp)
                self.assertEqual(result.returncode, 1, result.stdout + result.stderr)
                self.assertIn("no input", result.stdout)
                self.assertIn("raw/seatgeek/extract-4.txt", result.stdout)
                self.assertNotIn("Traceback", result.stderr)

    def test_sgmatch_creates_the_output_folder(self):
        with support.temp_folder() as tmp:
            self.lay_out(tmp, self.EXTRACTS)
            result = support.run_script("sgmatch.py", ["-q"], cwd=tmp)
            self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
            out = support.read_json(os.path.join(tmp, "work", "sg", "new.json"))
            self.assertEqual(out["new"], [])


if __name__ == "__main__":
    unittest.main()
