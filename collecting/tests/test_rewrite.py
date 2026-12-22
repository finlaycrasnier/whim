"""rewrite.py: batches, check and merge, on small fixture files in temporary folders."""
import hashlib
import json
import os
import unittest

import support

REWRITE = ("You join a small group and make a clay bowl at a wheel. It takes steady hands and patience, and a teacher "
           "helps each person. You talk with the people beside you while you work. It happens in a bright indoor studio. "
           "The mood is calm and friendly.")
PROFILE = ("A relaxed, hands-on session. People who like making things come, often with a friend. The pace is slow, "
           "the room is quiet apart from low talk, and the mood is warm and unhurried.")


def sha(text):
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def words(n):
    return " ".join(["word"] * n)


class RewriteTestBase(unittest.TestCase):
    def setUp(self):
        self.tmp = support.temp_folder()
        self.addCleanup(self.tmp.cleanup)
        self.root = self.tmp.name
        self.data = os.path.join(self.root, "data")
        self.inn = os.path.join(self.root, "in")
        self.out = os.path.join(self.root, "out")
        os.makedirs(self.out)
        self.sources = {"a1": "Clay class text.", "a2": "Walk in the park.", "a3": "Late night comedy.", "a4": ""}
        self.write_data(self.sources)

    def write_data(self, sources):
        recs = [{"id": rid, "title": f"Title {rid}", "kind": "Classes", "genre": None, "setting": "indoors"}
                for rid in sources]
        support.write_json(os.path.join(self.data, "x-records.json"), {"about": "x", "records": recs})
        texts = {rid: {"url": "https://example.test/" + rid, "fetched": "2026-12-10", "text": t}
                 for rid, t in sources.items()}
        support.write_json(os.path.join(self.data, "x-source-text.json"), {"about": "x", "texts": texts})

    def store_path(self):
        return os.path.join(self.data, "activity-texts.json")

    def write_store(self, texts, version="v1"):
        support.write_json(self.store_path(), {"about": "x", "prompt_version": version, "texts": texts})

    def run_rw(self, *args):
        return support.run_script("rewrite.py", [str(a) for a in args], cwd=self.root)

    def batches(self, *extra):
        result = self.run_rw("batches", self.inn, "--data", self.data, *extra)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        return result

    def batch(self, name="b000.json"):
        return support.read_json(os.path.join(self.inn, name))

    def ids(self, name="b000.json"):
        return [r["id"] for r in self.batch(name)]

    def good_output(self, name="b000.json"):
        out = [{"id": r["id"], "rewrite": REWRITE, "profile": PROFILE} for r in self.batch(name)]
        support.write_json(os.path.join(self.out, name), out)
        return out

    def check(self, out_items, name="b000.json"):
        path = os.path.join(self.out, "t-" + name)
        support.write_json(path, out_items)
        return self.run_rw("check", os.path.join(self.inn, name), path)


class BatchesTest(RewriteTestBase):
    def test_all_records_with_text_are_selected_in_id_order_with_the_batch_fields(self):
        result = self.batches()
        self.assertEqual(self.ids(), ["a1", "a2", "a3"])
        self.assertEqual(self.batch()[0], {"id": "a1", "title": "Title a1", "kind": "Classes", "genre": None,
                                           "setting": "indoors", "source": "Clay class text."})
        self.assertIn("3 records in 1 batches", result.stdout)
        self.assertIn("1 records have no source text", result.stdout)

    def test_new_and_changed_records_are_selected_and_current_ones_are_not(self):
        self.write_store({"a1": {"source_fingerprint": sha("Clay class text.")},
                          "a2": {"source_fingerprint": sha("An older text.")}})
        self.batches()
        self.assertEqual(self.ids(), ["a2", "a3"])

    def test_a_new_prompt_version_selects_every_record(self):
        self.write_store({rid: {"source_fingerprint": sha(t)} for rid, t in self.sources.items()}, version="v0")
        self.batches()
        self.assertEqual(self.ids(), ["a1", "a2", "a3"])

    def test_a_current_store_selects_nothing(self):
        self.write_store({rid: {"source_fingerprint": sha(t)} for rid, t in self.sources.items() if t})
        result = self.batches()
        self.assertEqual(os.listdir(self.inn), [])
        self.assertIn("0 records in 0 batches", result.stdout)

    def test_source_is_cut_at_3000_characters_and_the_fingerprint_uses_the_full_text(self):
        long_text = "x" * 3500
        self.write_data({"a1": long_text})
        self.batches()
        self.assertEqual(len(self.batch()[0]["source"]), 3000)
        os.remove(os.path.join(self.inn, "b000.json"))
        self.write_store({"a1": {"source_fingerprint": sha(long_text)}})
        self.batches()
        self.assertEqual(os.listdir(self.inn), [])

    def test_size_splits_batches(self):
        self.batches("--size", "2")
        self.assertEqual(sorted(os.listdir(self.inn)), ["b000.json", "b001.json"])
        self.assertEqual(self.ids("b000.json"), ["a1", "a2"])
        self.assertEqual(self.ids("b001.json"), ["a3"])

    def test_records_may_be_a_plain_list(self):
        support.write_json(os.path.join(self.data, "x-records.json"),
                           [{"id": "a1", "title": "T", "kind": "Classes", "genre": None, "setting": "indoors"}])
        self.batches()
        self.assertEqual(self.ids(), ["a1"])


class CheckTest(RewriteTestBase):
    def setUp(self):
        super().setUp()
        self.batches()

    def good(self):
        return [{"id": r["id"], "rewrite": REWRITE, "profile": PROFILE} for r in self.batch()]

    def problems_of(self, items):
        result = self.check(items)
        return result.returncode, result.stdout

    def test_a_good_output_passes(self):
        self.assertEqual(word_range(REWRITE, 40, 80), True)
        self.assertEqual(word_range(PROFILE, 30, 60), True)
        code, out = self.problems_of(self.good())
        self.assertEqual((code, out.strip()), (0, "PASS 3 records"))

    def test_word_counts(self):
        items = self.good()
        items[0]["rewrite"] = words(39)
        items[1]["rewrite"] = words(81)
        items[2]["profile"] = words(29)
        code, out = self.problems_of(items)
        self.assertEqual(code, 1)
        self.assertIn("a1: rewrite has 39 words", out)
        self.assertIn("a2: rewrite has 81 words", out)
        self.assertIn("a3: profile has 29 words", out)
        items = self.good()
        items[0]["profile"] = words(61)
        self.assertIn("a1: profile has 61 words", self.problems_of(items)[1])
        items = self.good()
        items[0]["rewrite"], items[1]["profile"] = words(40), words(60)
        self.assertEqual(self.problems_of(items)[0], 0)

    def test_negation_words_are_caught_as_whole_words(self):
        for bad in ("It is not loud.", "People don’t sit.", "Nothing is needed.", "Entry without a ticket.", "NO talking."):
            with self.subTest(bad=bad):
                items = self.good()
                items[0]["rewrite"] = REWRITE + " " + bad
                code, out = self.problems_of(items)
                self.assertEqual(code, 1)
                self.assertIn("a1: rewrite has a negation", out)
        items = self.good()
        items[0]["profile"] = PROFILE + " Notes and a snow day are fine, as is a nose."
        self.assertEqual(self.problems_of(items)[0], 0)

    def test_dates_days_and_months(self):
        cases = ["Held on Friday evening.", "Runs on Saturdays.", "Starts 2026-12-18.", "On 12/18 only.",
                 "Held in December.", "Dec 18 is the start.", "Held in May.", "Held on May 5.", "Held in March.",
                 "Late August is warm."]
        for bad in cases:
            with self.subTest(bad=bad):
                items = self.good()
                items[0]["profile"] = PROFILE + " " + bad
                code, out = self.problems_of(items)
                self.assertEqual(code, 1, bad)
                self.assertIn("a1: profile has a", out)
        # The verb "may", a verb "march" and a sentence that opens with a lowercase-safe word are not dates.
        items = self.good()
        items[0]["profile"] = PROFILE + " You may join in. Groups march along the path. Mayor talks happen."
        self.assertEqual(self.problems_of(items)[0], 0)

    def test_clock_times(self):
        for bad in ("Starts at 7pm.", "Starts at 7 PM.", "Starts at 19:30.", "Starts at 7:30 PM.", "Doors at 8 p.m.", "Back by 6 o'clock."):
            with self.subTest(bad=bad):
                items = self.good()
                items[1]["rewrite"] = REWRITE + " " + bad
                code, out = self.problems_of(items)
                self.assertEqual(code, 1)
                self.assertIn("a2: rewrite has a clock time", out)
        items = self.good()
        items[1]["rewrite"] = REWRITE + " Groups of 12 people meet for 90 minutes."
        self.assertEqual(self.problems_of(items)[0], 0)

    def test_prices(self):
        for bad in ("Costs $25.", "Costs £10.", "Costs €5.", "Twenty dollars.", "One Dollar."):
            with self.subTest(bad=bad):
                items = self.good()
                items[2]["profile"] = PROFILE + " " + bad
                code, out = self.problems_of(items)
                self.assertEqual(code, 1)
                self.assertIn("a3: profile has a price", out)

    def check_rule(self, bad_texts, good_texts, expect):
        for bad in bad_texts:
            with self.subTest(bad=bad):
                items = self.good()
                items[1]["profile"] = PROFILE + " " + bad
                code, out = self.problems_of(items)
                self.assertEqual(code, 1, bad)
                self.assertIn("a2: profile has " + expect, out)
        for fine in good_texts:
            with self.subTest(fine=fine):
                items = self.good()
                items[1]["profile"] = PROFILE + " " + fine
                code, out = self.problems_of(items)
                self.assertEqual((code, out.strip()), (0, "PASS 3 records"), fine)

    def test_age_rules(self):
        self.check_rule(
            ["Open to all ages.", "Made for adults.", "Adults only.", "An adult-only evening.", "Ages 8 to 12 join in.",
             "Children aged 6 take part.", "For people 18 and over.", "For people 21 and up.", "For people 65 and older.",
             "A 21+ crowd."],
            ["Open to over 18 people.", "Groups of 12 and up to 20 people meet.", "Adults and children join in.",
             "Kids of every age take part.", "A caged bird sings."],
            "an age rule")

    def test_booking_words(self):
        self.check_rule(
            ["Reserve a spot.", "A reserved seat.", "A reservation helps.", "Reservations help.", "Buy a ticket.",
             "A ticket booth sits outside.", "Tickets help.", "A ticketed show.", "RSVP helps.", "Sign up first.",
             "Anyone who signs up joins.", "Register first.", "Registration opens.", "It is sold out.", "A presale runs."],
            ["A walk by the reservoir.", "A registry of songs is kept.", "A ticking clock sets the pace.",
             "People sign the guest book and sit down."],
            "a booking word")

    def test_the_word_free_is_a_price_unless_hyphenated_or_polite(self):
        self.check_rule(
            ["Entry is free.", "Free to join.", "A FREE class.", "Free, then calm."],
            ["A free-flowing talk.", "A hands-free setup.", "A free-form dance.", "Feel free to join in.",
             "A carefree mood.", "A sugar-free snack."],
            "a price word (free)")

    def test_dashes(self):
        for bad in ("A calm \u2014 quiet room.", "A calm \u2013 quiet room."):
            with self.subTest(bad=bad):
                items = self.good()
                items[0]["rewrite"] = REWRITE + " " + bad
                code, out = self.problems_of(items)
                self.assertEqual(code, 1)
                self.assertIn("a1: rewrite has a dash", out)
        items = self.good()
        items[0]["rewrite"] = REWRITE + " A well-known, hands-on class."
        self.assertEqual(self.problems_of(items)[0], 0)

    def test_id_mismatches(self):
        good = self.good()
        code, out = self.problems_of(good[:2])
        self.assertEqual(code, 1)
        self.assertIn("a3: missing", out)
        code, out = self.problems_of(good + [{"id": "zz9", "rewrite": REWRITE, "profile": PROFILE}])
        self.assertIn("zz9: not in the input", out)
        code, out = self.problems_of(good + [good[0]])
        self.assertIn("a1: duplicated", out)
        code, out = self.problems_of([good[1], good[0], good[2]])
        self.assertEqual(code, 1)
        self.assertIn("different order", out)

    def test_a_file_that_does_not_parse_or_is_not_a_list(self):
        path = os.path.join(self.out, "bad.json")
        with open(path, "w") as fh:
            fh.write("{not json")
        result = self.run_rw("check", os.path.join(self.inn, "b000.json"), path)
        self.assertEqual(result.returncode, 1)
        self.assertIn("does not parse", result.stdout)
        support.write_json(path, {"id": "a1"})
        result = self.run_rw("check", os.path.join(self.inn, "b000.json"), path)
        self.assertEqual(result.returncode, 1)
        self.assertIn("not a JSON list", result.stdout)

    def test_a_missing_field_is_reported(self):
        items = self.good()
        del items[0]["profile"]
        self.assertIn("a1: profile is missing", self.problems_of(items)[1])


def word_range(text, low, high):
    return low <= len(text.split()) <= high


class MergeTest(RewriteTestBase):
    def setUp(self):
        super().setUp()
        self.batches("--size", "2")   # b000 holds a1, a2 and b001 holds a3
        self.good_output("b000.json")
        self.good_output("b001.json")

    def merge(self, *extra):
        return self.run_rw("merge", self.inn, self.out, "--data", self.data, *extra)

    def store(self):
        return support.read_json(self.store_path())

    def test_dry_run_prints_the_counts_and_writes_nothing(self):
        result = self.merge()
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertIn("3 new, 0 replaced, 0 unchanged", result.stdout)
        self.assertFalse(os.path.exists(self.store_path()))

    def test_write_needs_by(self):
        result = self.merge("--write")
        self.assertEqual(result.returncode, 2)
        self.assertFalse(os.path.exists(self.store_path()))

    def test_write_adds_entries_with_the_full_source_fingerprint(self):
        long_text = "y" * 3500
        self.write_data({"a1": long_text, "a2": "Walk in the park.", "a3": "Late night comedy."})
        self.batches("--size", "2")
        self.good_output("b000.json")
        self.good_output("b001.json")
        result = self.merge("--write", "--by", "test-model")
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        doc = self.store()
        self.assertEqual(doc["prompt_version"], "v1")
        self.assertIn("collecting/briefs/REWRITE.md", doc["about"])
        self.assertEqual(sorted(doc["texts"]), ["a1", "a2", "a3"])
        entry = doc["texts"]["a1"]
        self.assertEqual(entry["source_fingerprint"], sha(long_text))
        self.assertEqual(entry["written_by"], "test-model")
        self.assertRegex(entry["written"], r"^\d{4}-\d{2}-\d{2}$")
        self.assertEqual((entry["rewrite"], entry["profile"]), (REWRITE, PROFILE))
        with open(self.store_path(), encoding="utf-8") as fh:
            raw = fh.read()
        self.assertTrue(raw.endswith("}\n"))
        self.assertEqual(raw, json.dumps(doc, ensure_ascii=False, indent=1, sort_keys=True) + "\n")

    def test_write_replaces_a_changed_text_and_keeps_other_entries(self):
        keep = {"rewrite": "kept", "profile": "kept", "source_fingerprint": "f", "written_by": "old", "written": "2026-01-01"}
        stale = dict(keep, source_fingerprint=sha("An older text."))
        self.write_store({"a2": stale, "zz": keep, "a3": dict(keep, rewrite=REWRITE, profile=PROFILE,
                                                              source_fingerprint=sha("Late night comedy."))})
        os.remove(os.path.join(self.inn, "b000.json"))
        os.remove(os.path.join(self.inn, "b001.json"))
        self.batches()
        self.good_output("b000.json")
        result = self.merge("--write", "--by", "m2")
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertEqual(self.ids(), ["a1", "a2"])
        doc = self.store()
        self.assertEqual(doc["texts"]["zz"], keep)
        self.assertEqual(doc["texts"]["a2"]["rewrite"], REWRITE)
        self.assertEqual(doc["texts"]["a2"]["written_by"], "m2")
        self.assertEqual(doc["texts"]["a2"]["source_fingerprint"], sha("Walk in the park."))
        self.assertIn("a3", doc["texts"])
        self.assertIn("1 new, 1 replaced, 0 unchanged", result.stdout)

    def test_a_failing_batch_is_not_merged_and_is_listed(self):
        out = support.read_json(os.path.join(self.out, "b000.json"))
        out[0]["rewrite"] = REWRITE + " It is not loud."
        support.write_json(os.path.join(self.out, "b000.json"), out)
        result = self.merge("--write", "--by", "m")
        self.assertEqual(result.returncode, 1)
        self.assertIn("b000.json fails", result.stdout)
        self.assertIn("a1: rewrite has a negation", result.stdout)
        self.assertEqual(sorted(self.store()["texts"]), ["a3"])

    def test_a_batch_without_an_output_file_is_skipped(self):
        os.remove(os.path.join(self.out, "b001.json"))
        result = self.merge("--write", "--by", "m")
        self.assertEqual(result.returncode, 0)
        self.assertIn("1 batches have no output file yet", result.stdout)
        self.assertEqual(sorted(self.store()["texts"]), ["a1", "a2"])

    def test_a_batch_made_from_an_older_source_is_not_merged(self):
        self.write_data({"a1": "A changed text.", "a2": "Walk in the park.", "a3": "Late night comedy."})
        result = self.merge("--write", "--by", "m")
        self.assertEqual(result.returncode, 1)
        self.assertIn("a1: the source text changed", result.stdout)
        self.assertEqual(sorted(self.store()["texts"]), ["a3"])

    def test_an_old_prompt_version_drops_old_entries_when_written(self):
        self.write_store({"zz": {"rewrite": "old", "profile": "old", "source_fingerprint": "f"}}, version="v0")
        os.remove(os.path.join(self.inn, "b000.json"))
        os.remove(os.path.join(self.inn, "b001.json"))
        self.batches("--size", "2")
        os.remove(os.path.join(self.out, "b001.json"))
        self.good_output("b000.json")
        result = self.merge("--write", "--by", "m")
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        doc = self.store()
        self.assertEqual(doc["prompt_version"], "v1")
        self.assertEqual(sorted(doc["texts"]), ["a1", "a2"])


class UsageTest(RewriteTestBase):
    def test_no_argument_prints_usage(self):
        result = self.run_rw()
        self.assertEqual(result.returncode, 2)
        self.assertIn("Usage", result.stdout)

    def test_defaults_to_the_repo_data_folder(self):
        repo_data = os.path.join(os.path.dirname(support.COLLECTING), "planning", "data")
        ids, with_text = set(), set()
        for name in sorted(os.listdir(repo_data)):
            if not name.endswith("-records.json"):
                continue
            doc = support.read_json(os.path.join(repo_data, name))
            recs = doc["records"] if isinstance(doc, dict) else doc
            text_path = os.path.join(repo_data, name[: -len("-records.json")] + "-source-text.json")
            texts = support.read_json(text_path).get("texts", {}) if os.path.exists(text_path) else {}
            for rec in recs:
                ids.add(rec["id"])
                entry = texts.get(rec["id"])
                if isinstance(entry, dict) and isinstance(entry.get("text"), str) and entry["text"].strip():
                    with_text.add(rec["id"])
        result = self.run_rw("batches", self.inn)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        skipped = len(ids) - len(with_text)
        if skipped:
            self.assertIn(f"{skipped} records have no source text and are skipped", result.stdout)
        written = []
        for name in sorted(os.listdir(self.inn)):
            written += [item["id"] for item in support.read_json(os.path.join(self.inn, name))]
        self.assertTrue(set(written) <= with_text)
        self.assertNotIn("a1", written)
        self.assertIn(f"{len(written)} records in ", result.stdout)

if __name__ == "__main__":
    unittest.main()
