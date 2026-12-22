"""cities.py: the profiles, the --city option, and the checks that SF keeps its old values."""
import dataclasses
import os
import sys
import unittest
from datetime import date, datetime

import support

sys.path.insert(0, support.SCRIPTS)
import cities  # noqa: E402


class ProfilesTest(unittest.TestCase):
    def test_san_francisco_keeps_the_values_that_were_written_into_the_scripts(self):
        sf = cities.get("san_francisco")
        self.assertEqual((sf.prefix, sf.id_prefix, sf.first_id, sf.id_digits), ("sf", "sf", 31, 4))
        self.assertEqual(sf.new_id(31), "sf0031")
        self.assertEqual((sf.std_offset, sf.dst_offset), ("-08:00", "-07:00"))
        self.assertEqual((sf.dst_start, sf.dst_resume), (datetime(2027, 3, 14, 2, 0), datetime(2027, 3, 14, 3, 0)))
        self.assertEqual((sf.first_day, sf.last_day, sf.run_date), (date(2026, 12, 11), date(2027, 4, 1), "2026-12-10"))
        self.assertEqual(sf.run_start, "2026-12-10T16:00:00-08:00")
        self.assertEqual(sf.box, (37.70, 37.84, -122.53, -122.35))
        self.assertEqual(sf.viewbox, "-122.53,37.84,-122.35,37.70")
        self.assertEqual((sf.currency, sf.estimate_field, sf.batch_dir), ("USD", "normal_price_usd", "out2"))
        self.assertEqual(sf.search_suffix, ", San Francisco, CA")
        self.assertEqual(sf.user_agent, "activity-collector/0.1 (catalogue of things to do in San Francisco)")
        self.assertEqual(sf.file("records"), "sf-collected-records.json")
        self.assertEqual(sf.photo_manifest(), "sf-photos.json")
        self.assertEqual(sf.photo_inputs(), ["sf-records.json", "sf-collected-records.json"])

    def test_the_san_francisco_about_texts_are_the_ones_in_the_collected_files(self):
        sf = cities.get("san_francisco")
        data = os.path.join(support.COLLECTING, "..", "planning", "data")
        if not os.path.exists(os.path.join(data, sf.file("records"))):
            self.skipTest("planning/data/sf-collected-*.json are not in this clone (the public repo leaves them out)")
        for kind in ("records", "evidence", "merged", "sources", "id-register"):
            with self.subTest(kind=kind):
                doc = support.read_json(os.path.join(data, sf.file(kind)))
                self.assertEqual(doc["about"], sf.about[kind])

    def test_watford_has_the_values_of_the_run(self):
        wf = cities.get("watford")
        self.assertEqual((wf.prefix, wf.id_prefix, wf.first_id, wf.id_digits), ("watford", "wf", 31, 4))
        self.assertEqual(wf.new_id(31), "wf0031")
        self.assertEqual(wf.tz, "Europe/London")
        self.assertEqual((wf.std_offset, wf.dst_offset), ("+00:00", "+01:00"))
        self.assertEqual((wf.dst_start, wf.dst_resume), (datetime(2027, 3, 28, 1, 0), datetime(2027, 3, 28, 2, 0)))
        self.assertEqual((wf.run_date, wf.first_day, wf.last_day), ("2026-12-15", date(2026, 12, 16), date(2027, 4, 1)))
        self.assertEqual(wf.box, (51.52, 51.80, -0.62, -0.18))
        self.assertEqual((wf.currency, wf.estimate_field, wf.batch_dir), ("GBP", "normal_price_gbp", "out"))
        self.assertEqual(wf.country_codes, "gb")
        self.assertEqual(wf.viewbox, "-0.62,51.80,-0.18,51.52")
        self.assertEqual(wf.file("records"), "watford-collected-records.json")
        self.assertEqual(wf.photo_manifest(), "watford-photos.json")
        self.assertEqual(wf.photo_inputs(), ["watford-records.json", "watford-collected-records.json"])

    def test_london_has_the_values_of_the_run(self):
        ldn = cities.get("london")
        self.assertEqual((ldn.prefix, ldn.id_prefix, ldn.first_id, ldn.id_digits), ("london", "ldn", 1, 4))
        self.assertEqual(ldn.new_id(1), "ldn0001")
        self.assertEqual((ldn.tz, ldn.std_offset, ldn.dst_offset), ("Europe/London", "+00:00", "+01:00"))
        self.assertEqual((ldn.run_date, ldn.first_day, ldn.last_day), ("2026-12-15", date(2026, 12, 16), date(2027, 4, 1)))
        self.assertEqual(ldn.box, (51.28, 51.70, -0.52, 0.34))
        self.assertEqual(ldn.viewbox, "-0.52,51.70,0.34,51.28")
        self.assertEqual((ldn.currency, ldn.estimate_field, ldn.country_codes), ("GBP", "normal_price_gbp", "gb"))
        self.assertEqual(ldn.file("records"), "london-collected-records.json")
        self.assertEqual(ldn.photo_manifest(), "london-photos.json")
        self.assertTrue(ldn.inside(51.5074, -0.1278))    # Charing Cross
        self.assertFalse(ldn.inside(51.7520, -1.2577))   # Oxford

    def test_no_two_cities_share_a_file_prefix_or_an_id_prefix(self):
        profiles = list(cities.CITIES.values())
        self.assertEqual(len({c.prefix for c in profiles}), len(profiles))
        self.assertEqual(len({c.id_prefix for c in profiles}), len(profiles))

    def test_the_default_city_is_san_francisco(self):
        city, rest = cities.pop_city(["work/final", "--write"])
        self.assertEqual(city.slug, "san_francisco")
        self.assertEqual(rest, ["work/final", "--write"])

    def test_city_option_in_both_forms_and_anywhere(self):
        for argv in (["--city", "watford", "x"], ["x", "--city=watford"], ["x", "--city", "Watford"]):
            with self.subTest(argv=argv):
                city, rest = cities.pop_city(argv)
                self.assertEqual((city.slug, rest), ("watford", ["x"]))

    def test_an_unknown_city_exits_with_2(self):
        with self.assertRaises(SystemExit) as stop:
            cities.pop_city(["--city", "atlantis"])
        self.assertEqual(stop.exception.code, 2)

    def test_a_third_city_needs_only_a_profile(self):
        leeds = dataclasses.replace(cities.get("watford"), slug="leeds", name="Leeds", prefix="leeds", id_prefix="ld",
                                    box=(53.7, 53.9, -1.7, -1.4), first_id=1, id_digits=3)
        cities.CITIES["leeds"] = leeds
        try:
            self.assertEqual(cities.get("leeds").new_id(7), "ld007")
            self.assertEqual(cities.get("leeds").file("evidence"), "leeds-collected-evidence.json")
            self.assertTrue(cities.get("leeds").inside(53.8, -1.55))
            self.assertFalse(cities.get("leeds").inside(51.65, -0.4))
        finally:
            del cities.CITIES["leeds"]

    def test_the_script_lists_cities_and_prints_a_profile(self):
        with support.temp_folder() as tmp:
            listing = support.run_script("cities.py", [], cwd=tmp)
            self.assertEqual(listing.returncode, 2)
            self.assertIn("watford", listing.stdout)
            profile = support.run_script("cities.py", ["watford"], cwd=tmp)
            self.assertEqual(profile.returncode, 0, profile.stderr)
            self.assertIn('"id_prefix": "wf"', profile.stdout)


if __name__ == "__main__":
    unittest.main()
