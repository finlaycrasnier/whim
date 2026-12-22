import os
import unittest

import support


class ValidateTest(unittest.TestCase):
    def setUp(self):
        self.tmp = support.temp_folder()
        self.folder = self.tmp.name
        self.addCleanup(self.tmp.cleanup)

    def check(self, batch, page_text=support.PAGE):
        path = support.lay_out_batch(self.folder, batch, page_text)
        return support.run_script("validate.py", [path], cwd=self.folder)

    def test_good_batch_passes(self):
        result = self.check(support.good_batch())
        self.assertEqual(result.returncode, 0, result.stdout)
        self.assertIn("PASS", result.stdout)
        self.assertIn("1 records, 0 faults", result.stdout)

    def test_quote_missing_from_saved_page_is_a_fault(self):
        batch = support.good_batch()
        batch["evidence"]["test:jazz-night"]["facts"]["price_now"]["quote"] = "Tickets $40 at the door"
        result = self.check(batch)
        self.assertEqual(result.returncode, 1)
        self.assertIn("FAIL", result.stdout)
        self.assertIn("test:jazz-night: evidence 'price_now': quote not found in the saved page", result.stdout)

    def test_quote_is_found_after_html_markup_and_entities_are_removed(self):
        page = "<p>Tickets&nbsp;are <b>$25</b> at the door &amp; online.</p> Doors 19:00 All ages welcome 100 Example Street, San Francisco, CA 94110"
        batch = support.good_batch()
        facts = batch["evidence"]["test:jazz-night"]["facts"]
        facts["price_now"]["quote"] = "Tickets are $25 at the door & online."
        result = self.check(batch, page)
        self.assertEqual(result.returncode, 0, result.stdout)

    def test_page_file_that_does_not_exist_is_a_fault(self):
        batch = support.good_batch()
        path = support.lay_out_batch(self.folder, batch)
        os.remove(os.path.join(self.folder, "raw", "test", "page.html"))
        result = support.run_script("validate.py", [path], cwd=self.folder)
        self.assertEqual(result.returncode, 1)
        self.assertIn("the saved file for https://example.test/jazz-night does not exist", result.stdout)

    def test_wrong_offset_is_a_fault(self):
        batch = support.good_batch()
        batch["records"][0]["time"]["sessions"][0]["start"] = "2026-12-18T20:00:00-07:00"
        result = self.check(batch)
        self.assertEqual(result.returncode, 1)
        self.assertIn("offset -07:00 is wrong for that date, expected -08:00", result.stdout)

    def test_wrong_weekday_in_the_time_text_is_a_fault(self):
        batch = support.good_batch()
        batch["records"][0]["time"]["text"] = "Mon 2026-12-18, 20:00"
        result = self.check(batch)
        self.assertEqual(result.returncode, 1)
        self.assertIn("time.text says Mon but 2026-12-18 is a Fri", result.stdout)

    def test_no_argument_prints_usage(self):
        result = support.run_script("validate.py", [], cwd=self.folder)
        self.assertEqual(result.returncode, 2)
        self.assertIn("Usage", result.stdout)

    def test_validator_does_not_change_the_batch_file(self):
        path = support.lay_out_batch(self.folder, support.good_batch())
        with open(path, "rb") as fh:
            before = fh.read()
        support.run_script("validate.py", [path], cwd=self.folder)
        with open(path, "rb") as fh:
            self.assertEqual(before, fh.read())


if __name__ == "__main__":
    unittest.main()
