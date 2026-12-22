"""fetch.site(): one site per host. A registry ending such as co.uk is not a site. gaps.py and photos.py use the same rule."""
import os
import sys
import unittest

import support

sys.path.insert(0, support.SCRIPTS)
import fetch  # noqa: E402
import photos  # noqa: E402


class SiteTest(unittest.TestCase):
    def test_a_host_under_a_shared_ending_keeps_three_labels(self):
        cases = {
            "www.hollywoodbowl.co.uk": "hollywoodbowl.co.uk",
            "herts.spydus.co.uk": "spydus.co.uk",
            "hollywoodbowl.co.uk": "hollywoodbowl.co.uk",
            "www.watford.gov.uk": "watford.gov.uk",
            "www.threerivers.gov.uk:443": "threerivers.gov.uk",
            "shop.example.com.au": "example.com.au",
        }
        for host, want in cases.items():
            with self.subTest(host=host):
                self.assertEqual(fetch.site(host), want)

    def test_other_hosts_behave_as_before(self):
        cases = {"www.sfpl.org": "sfpl.org", "example.com": "example.com", "a.b.example.com": "example.com",
                 "WWW.Eventbrite.COM": "eventbrite.com", "localhost": "localhost"}
        for host, want in cases.items():
            with self.subTest(host=host):
                self.assertEqual(fetch.site(host), want)

    def test_every_shared_ending_is_listed(self):
        for ending in ("co.uk", "org.uk", "gov.uk", "ac.uk", "me.uk", "ltd.uk", "plc.uk", "net.uk", "nhs.uk", "sch.uk",
                       "police.uk", "com.au", "net.au", "org.au", "co.nz", "org.nz", "co.jp", "co.za", "com.br",
                       "com.mx", "co.in"):
            self.assertIn(ending, fetch.SHARED_ENDINGS)
            self.assertEqual(fetch.site("www.name." + ending), "name." + ending)

    def test_photos_blocks_one_co_uk_site_and_not_every_co_uk_site(self):
        url = "https://www.hollywoodbowl.co.uk/a.jpg"
        self.assertIsNone(photos.first_drop(url, set(), {"other.co.uk": "x"}))
        self.assertEqual(photos.first_drop(url, set(), {"hollywoodbowl.co.uk": "x"}), "blocked host")
        self.assertIsNone(photos.first_drop(url, set(), {"co.uk": "an old, wrong entry"}))


class GapsAgreesTest(unittest.TestCase):
    def run_gaps(self, blocked):
        batch = support.good_batch()
        rec = batch["records"][0]
        rec["link"] = "https://www.hollywoodbowl.co.uk/event/1"
        rec["price"] = {"amount": None, "currency": "USD", "text": None}
        with support.temp_folder() as tmp:
            support.lay_out_batch(tmp, batch)
            os.makedirs(os.path.join(tmp, "work", "fetch"))
            open(os.path.join(tmp, "work", "fetch", "log.jsonl"), "w").close()
            support.write_json(os.path.join(tmp, "work", "fetch", "blocked.json"), blocked)
            result = support.run_script("gaps.py", ["out2"], cwd=tmp)
            self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
            return support.read_json(os.path.join(tmp, "work", "causes-out2.json"))["test"]["test:jazz-night"]["price"]

    def test_a_block_on_another_co_uk_host_does_not_block_this_one(self):
        self.assertEqual(self.run_gaps({"other.co.uk": "403"}), "not opened")
        self.assertEqual(self.run_gaps({"co.uk": "an old, wrong entry"}), "not opened")

    def test_a_block_on_this_host_blocks_it(self):
        self.assertEqual(self.run_gaps({"hollywoodbowl.co.uk": "403"}), "blocked")


if __name__ == "__main__":
    unittest.main()
