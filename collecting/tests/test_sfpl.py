"""sfpl.py: the library list page parser, the collect loop and the compare step. No test uses the network."""
import os
import unittest

import support


def block(about, time_tag, title, audiences=("Adults",), topics=("Tech Time",), branch=("sunset", "Sunset"),
          quickview="1001", inner=""):
    """One event block in the structure sfpl.org uses. Each holds a nested <article> for its image."""
    aud = "".join('<div class="js-hash-link field__item"><a href="/events?a=1" hreflang="en">%s</a></div>' % a
                  for a in audiences)
    top = "".join('<div class="js-hash-link field__item"><a href="/events?t=1" hreflang="en">%s</a></div>' % t
                  for t in topics)
    loc = ('<div class="field__item"><div about="/locations/%s" id="taxonomy-term-1">'
           '<a class="location--short-label" href="/locations/%s">'
           '<div class="field field--name-field-short-name field__item">%s</div></a></div></div>' % (branch[0], branch[0], branch[1])
           if branch else "")
    return (
        '<div class="views-row"><article about="/events/%s" class="event event--teaser teaser">\n'
        '<div class="event__image"><article class="media media--type-image"><img src="/x.png" alt="">'
        '</article></div>\n'
        '<div class="event__details"><div class="event__main"><header class="event__header">'
        '<div class="event__date"><div class="field field--name-field-event-date-and-time field__item">%s</div></div>'
        '%s'
        '<div class="event__name"><h2 class="event__title">\n  <a href="/events/%s" rel="bookmark"><span>%s</span>\n</a></h2></div>'
        '</header>'
        '<div class="event__audience"><div class="field field--name-field-event-audience field__items">%s</div></div>'
        '<div class="event__meta"><div class="event__topics">'
        '<div class="field field--name-field-event-topic field--topic-with-description field__items">%s</div></div></div>'
        '</div><div class="event__buttons"><div class="event__meta">'
        '<a class="btn btn--tertiary use-ajax btn--quickview" href="/quickview/%s">Quick View</a></div>'
        '<div class="event__location"><div class="field field--name-field-event-location field__items">%s</div></div>'
        '</div></div></article></div>\n'
    ) % (about, time_tag, inner, about, title, aud, top, quickview, loc)


def when(start, end=None):
    value = start + ("/" + end if end else "")
    return '<time datetime="%s">Friday</time>' % value


PAGE_0 = ("<html><body><div>1 - 25 of 6 results</div>"
          + block("2026/12/11/activity-test-craft", when("2026-12-11T13:00:00-08:00", "2026-12-11T14:30:00-08:00"),
                  "Activity: Test Craft", audiences=("Adults", "Families"), topics=("Arts", "Crafts"))
          + block("2026/12/12/storytime-test", when("2026-12-12T10:00:00-08:00"), "Storytime: Test Tales",
                  branch=None, quickview="1002")
          + block("2026/12/11/book-test-club", when("2026-12-11T15:00:00-08:00", "2026-12-11T16:00:00-08:00"),
                  "Book &amp; Film Club &quot;Night&quot;", quickview="1003")
          + block("2026/12/11/workshop-stray", when("2026-12-11T17:00:00-08:00", "2026-12-11T18:00:00-08:00"),
                  "Workshop:   Stray\n  Tag", inner="<div>An odd note</article></div>", quickview="1004")
          + block("2026/12/13/bad-start", when("2026-12-13"), "Bad Start", quickview="1005")
          + block("2026/12/14/no-time", "<span>Time to be announced</span>", "No Time Yet", quickview="1006")
          + '<footer><time datetime="2026-12-31T00:00:00-08:00">footer</time></footer></body></html>')

# Page 1 repeats one event from page 0, as when events move between pages during a run.
PAGE_1 = ("<html><body>"
          + block("2026/12/11/activity-test-craft", when("2026-12-11T13:00:00-08:00", "2026-12-11T14:30:00-08:00"),
                  "Activity: Test Craft")
          + block("2026/12/15/film-test", when("2026-12-15T18:00:00-08:00", "2026-12-15T20:00:00-08:00"), "Film: Test Film")
          + "</body></html>")

EMPTY = "<html><body><p>No events match.</p></body></html>"


class Parse(unittest.TestCase):
    def setUp(self):
        self.tmp = support.temp_folder()
        self.addCleanup(self.tmp.cleanup)
        self.work = self.tmp.name
        for name, text in (("page-0.html", PAGE_0), ("page-1.html", PAGE_1)):
            path = os.path.join(self.work, "raw", "sfpl", name)
            os.makedirs(os.path.dirname(path), exist_ok=True)
            with open(path, "w", encoding="utf-8") as fh:
                fh.write(text)

    def parse(self, *pages):
        result = support.run_script("sfpl.py", ["parse"] + list(pages), cwd=self.work)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        return result, support.read_json(os.path.join(self.work, "work", "sfpl", "items.json"))

    def test_every_block_is_found_and_read(self):
        result, doc = self.parse("raw/sfpl/page-0.html")
        items = {i["link"].rsplit("/", 1)[1]: i for i in doc["items"]}
        self.assertEqual(sorted(items), ["activity-test-craft", "book-test-club", "storytime-test", "workshop-stray"])
        self.assertIn("event blocks: 6", result.stdout)
        craft = items["activity-test-craft"]
        self.assertEqual(craft, {
            "link": "https://sfpl.org/events/2026/12/11/activity-test-craft", "title": "Activity: Test Craft",
            "start": "2026-12-11T13:00:00-08:00", "end": "2026-12-11T14:30:00-08:00",
            "branch_path": "/locations/sunset", "branch_name": "Sunset",
            "audiences": ["Adults", "Families"], "topics": ["Arts", "Crafts"], "quickview_id": "1001",
            "page": "raw/sfpl/page-0.html",
            "quote": 'datetime="2026-12-11T13:00:00-08:00/2026-12-11T14:30:00-08:00"'})

    def test_the_quote_is_on_the_saved_page(self):
        _, doc = self.parse("raw/sfpl/page-0.html")
        for item in doc["items"]:
            with open(os.path.join(self.work, item["page"]), encoding="utf-8") as fh:
                self.assertIn(item["quote"], fh.read())

    def test_an_item_with_no_end_keeps_end_empty(self):
        _, doc = self.parse("raw/sfpl/page-0.html")
        story = next(i for i in doc["items"] if i["link"].endswith("storytime-test"))
        self.assertEqual(story["start"], "2026-12-12T10:00:00-08:00")
        self.assertIsNone(story["end"])
        self.assertIsNone(story["branch_path"])
        self.assertIsNone(story["branch_name"])

    def test_entities_are_decoded_and_whitespace_collapsed(self):
        _, doc = self.parse("raw/sfpl/page-0.html")
        titles = {i["link"].rsplit("/", 1)[1]: i["title"] for i in doc["items"]}
        self.assertEqual(titles["book-test-club"], 'Book & Film Club "Night"')
        self.assertEqual(titles["workshop-stray"], "Workshop: Stray Tag")

    def test_a_stray_close_tag_does_not_cut_a_block(self):
        _, doc = self.parse("raw/sfpl/page-0.html")
        stray = next(i for i in doc["items"] if i["link"].endswith("workshop-stray"))
        self.assertEqual(stray["quickview_id"], "1004")
        self.assertEqual(stray["branch_name"], "Sunset")

    def test_blocks_with_no_time_or_a_bad_start_are_skipped_and_counted(self):
        result, doc = self.parse("raw/sfpl/page-0.html")
        reasons = {s["link"].rsplit("/", 1)[1]: s["reason"] for s in doc["skipped"]}
        self.assertEqual(reasons["no-time"], "no time tag")  # the footer's time tag is not taken
        self.assertTrue(reasons["bad-start"].startswith("start is not an ISO date-time with an offset"))
        self.assertIn("items skipped: 2", result.stdout)

    def test_a_link_on_two_pages_is_kept_once(self):
        result, doc = self.parse("raw/sfpl/page-0.html", "raw/sfpl/page-1.html")
        links = [i["link"] for i in doc["items"]]
        self.assertEqual(len(links), len(set(links)))
        self.assertEqual(len(links), 5)
        self.assertEqual([d["link"].rsplit("/", 1)[1] for d in doc["duplicates"]], ["activity-test-craft"])
        self.assertIn("duplicate links removed: 1", result.stdout)

    def test_a_missing_page_is_a_clean_exit(self):
        result = support.run_script("sfpl.py", ["parse", "raw/sfpl/none.html"], cwd=self.work)
        self.assertEqual(result.returncode, 1)
        self.assertIn("no input", result.stdout)
        self.assertNotIn("Traceback", result.stderr)


class Collect(unittest.TestCase):
    def test_collect_stops_cleanly_when_fetch_refuses(self):
        with support.temp_folder() as tmp:
            bin_dir, marker = support.make_fake_curl(tmp)
            support.write_json(os.path.join(tmp, "work", "fetch", "blocked.json"), {"sfpl.org": "test refusal"})
            result = support.run_script("sfpl.py", ["collect"], cwd=tmp, bin_dir=bin_dir)
            self.assertEqual(result.returncode, 4, result.stdout + result.stderr)
            self.assertIn("BLOCKED sfpl.org", result.stdout)
            self.assertIn("Collecting stops at page 0", result.stdout)
            self.assertIn("nothing to parse", result.stdout)
            self.assertNotIn("Traceback", result.stderr)
            self.assertFalse(os.path.exists(marker), "fetch.py must not call curl for a blocked site")
            self.assertFalse(os.path.exists(os.path.join(tmp, "work", "sfpl", "items.json")))

    def test_collect_reads_pages_until_one_holds_no_event(self):
        with support.temp_folder() as tmp:
            replies = {"https://sfpl.org/robots.txt": {"code": 200, "body": "User-agent: *\nDisallow: /search/\n"},
                       "https://sfpl.org/events?page=0": {"code": 200, "body": PAGE_0},
                       "https://sfpl.org/events?page=1": {"code": 200, "body": EMPTY}}
            bin_dir, calls = support.make_canned_curl(tmp, replies)
            result = support.run_script("sfpl.py", ["collect"], cwd=tmp, bin_dir=bin_dir)
            self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
            self.assertIn("page 1 holds no event block", result.stdout)
            self.assertEqual(calls(), ["https://sfpl.org/robots.txt", "https://sfpl.org/events?page=0",
                                       "https://sfpl.org/events?page=1"])
            doc = support.read_json(os.path.join(tmp, "work", "sfpl", "items.json"))
            self.assertEqual(len(doc["items"]), 4)


class Compare(unittest.TestCase):
    def test_compare_counts_matches_and_differences(self):
        with support.temp_folder() as tmp:
            for name, text in (("page-0.html", PAGE_0), ("page-1.html", PAGE_1)):
                path = os.path.join(tmp, "raw", "sfpl", name)
                os.makedirs(os.path.dirname(path), exist_ok=True)
                with open(path, "w", encoding="utf-8") as fh:
                    fh.write(text)
            parsed = support.run_script("sfpl.py", ["parse", "raw/sfpl/page-0.html", "raw/sfpl/page-1.html"], cwd=tmp)
            self.assertEqual(parsed.returncode, 0, parsed.stdout + parsed.stderr)

            def rec(slug, title, sessions):
                return {"link": "https://sfpl.org/events/" + slug, "title": title, "status": "live",
                        "time": {"sessions": [{"start": s, "end": e, "status": "live"} for s, e in sessions]}}
            records = [
                rec("2026/12/11/activity-test-craft", "Test  craft",   # the list label "Activity: " is left out
                    [("2026-12-04T13:00:00-08:00", None), ("2026-12-11T13:00:00-08:00", "2026-12-11T14:30:00-08:00")]),
                rec("2026/12/12/storytime-test", "Storytime: Test Tales", [("2026-12-12T10:00:00-08:00", "2026-12-12T10:30:00-08:00")]),
                rec("2026/12/11/book-test-club", "Book & Film Club \"Night\"", [("2026-12-11T15:30:00-08:00", None)]),
                rec("2026/11/30/past-event", "Past Event", [("2026-11-30T10:00:00-08:00", None)]),
                rec("2026/12/20/later-event", "Later Event", [("2026-12-20T10:00:00-08:00", None)]),
                {"link": "https://example.test/other", "title": "Not the library", "time": {"sessions": []}},
            ]
            path = os.path.join(tmp, "records.json")
            support.write_json(path, {"records": records})
            result = support.run_script("sfpl.py", ["compare", "--records", path], cwd=tmp)
            self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
            out = support.read_json(os.path.join(tmp, "work", "sfpl", "compare.json"))
            self.assertEqual(out["stored_library_records"], 5)
            self.assertEqual(out["list_items"], 5)
            self.assertEqual(out["matched_by_link"], 3)
            self.assertEqual(out["start_among_stored_sessions"], 2)
            self.assertEqual(out["end_agrees"], 1)
            self.assertEqual(out["title_agrees"], 2)
            self.assertEqual(out["title_agrees_without_list_label"], 1)
            diffs = out["differences"]
            self.assertEqual([d["link"].rsplit("/", 1)[1] for d in diffs["start not among stored sessions"]], ["book-test-club"])
            self.assertEqual(diffs["end differs"][0]["stored_end"], "2026-12-12T10:30:00-08:00")
            self.assertIsNone(diffs["end differs"][0]["list_end"])
            self.assertEqual(diffs["title differs"], [])
            missing = out["stored_not_on_list"]
            self.assertEqual([r["title"] for r in missing["dated_before_earliest_list_item"]], ["Past Event"])
            self.assertEqual([r["title"] for r in missing["dated_after_latest_list_item"] + missing["other"]], ["Later Event"])
            self.assertEqual(sorted(i["link"].rsplit("/", 1)[1] for i in out["on_list_not_stored"]),
                             ["film-test", "workshop-stray"])
            self.assertIn("stored but not on the list: 2", result.stdout)

    def test_compare_with_no_items_is_a_clean_exit(self):
        with support.temp_folder() as tmp:
            result = support.run_script("sfpl.py", ["compare"], cwd=tmp)
            self.assertEqual(result.returncode, 1)
            self.assertIn("no input", result.stdout)
            self.assertNotIn("Traceback", result.stderr)


if __name__ == "__main__":
    unittest.main()
