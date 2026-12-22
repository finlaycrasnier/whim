"""fetch.py: robots.txt replies, the 24 hour robots copy, Crawl-delay and Retry-After.
A canned curl serves every reply, so no test reaches the network, and no test sleeps through a wait."""
import email.utils
import json
import os
import sys
import time
import unittest

import support

sys.path.insert(0, support.SCRIPTS)
import fetch  # noqa: E402

HOST = "https://library.example.test"
ROBOTS = HOST + "/robots.txt"
PAGE = HOST + "/events?page=0"
BODY = "<html><body>" + "<p>An event list.</p>" * 50 + "</body></html>"


def log_entries(tmp):
    path = os.path.join(tmp, "work", "fetch", "log.jsonl")
    if not os.path.exists(path):
        return []
    with open(path) as fh:
        return [json.loads(line) for line in fh]


class FetchRun(unittest.TestCase):
    def setUp(self):
        self.tmp = support.temp_folder()
        self.addCleanup(self.tmp.cleanup)
        self.work = self.tmp.name
        self.saved = os.path.join(self.work, "work", "fetch", "robots", "library.example.test.txt")

    def run_fetch(self, replies, url=PAGE):
        bin_dir, self.calls = support.make_canned_curl(self.work, replies)
        started = time.time()
        result = support.run_script("fetch.py", [url, "--out", "raw/lib/page.html"], cwd=self.work, bin_dir=bin_dir)
        self.elapsed = time.time() - started
        return result

    def save_robots(self, text, age_hours):
        os.makedirs(os.path.dirname(self.saved), exist_ok=True)
        with open(self.saved, "w") as fh:
            fh.write(text)
        then = time.time() - age_hours * 3600
        os.utime(self.saved, (then, then))

    def page_saved(self):
        return os.path.exists(os.path.join(self.work, "raw", "lib", "page.html"))

    def test_robots_503_forbids_the_site_for_now_with_no_page_request(self):
        result = self.run_fetch({ROBOTS: {"code": 503, "body": "busy"}, PAGE: {"code": 200, "body": BODY}})
        self.assertEqual(result.returncode, 3, result.stdout + result.stderr)
        self.assertIn("ROBOTS", result.stdout)
        self.assertIn("could not be read", result.stdout)
        self.assertEqual(self.calls(), [ROBOTS])
        self.assertFalse(os.path.exists(self.saved), "no robots copy may be saved")
        blocked = os.path.join(self.work, "work", "fetch", "blocked.json")
        self.assertFalse(os.path.exists(blocked) and "example.test" in support.read_json(blocked))
        self.assertIn("robots-unreachable", [e["result"] for e in log_entries(self.work)])

    def test_robots_with_no_answer_forbids_the_site_for_now(self):
        result = self.run_fetch({ROBOTS: {"fail": "Could not resolve host"}, PAGE: {"code": 200, "body": BODY}})
        self.assertEqual(result.returncode, 3, result.stdout + result.stderr)
        self.assertIn("could not be read", result.stdout)
        self.assertEqual(self.calls(), [ROBOTS])

    def test_robots_4xx_means_no_rules_and_5xx_means_try_later(self):
        # RFC 9309 and Google: 401, 403 and 404 for robots.txt mean no rules. 503 means do not fetch now.
        for code, want_exit, want_calls in ((401, 0, 2), (403, 0, 2), (404, 0, 2), (503, 3, 1)):
            with self.subTest(code=code):
                tmp = support.temp_folder()
                self.addCleanup(tmp.cleanup)
                self.work = tmp.name
                self.saved = os.path.join(self.work, "work", "fetch", "robots", "library.example.test.txt")
                result = self.run_fetch({ROBOTS: {"code": code, "body": "<Error><Code>AccessDenied</Code></Error>"},
                                         PAGE: {"code": 200, "body": BODY}})
                self.assertEqual(result.returncode, want_exit, result.stdout + result.stderr)
                self.assertEqual(self.calls(), [ROBOTS, PAGE][:want_calls])
                self.assertEqual(self.page_saved(), want_exit == 0)
                blocked = os.path.join(self.work, "work", "fetch", "blocked.json")
                self.assertFalse(os.path.exists(blocked) and "example.test" in support.read_json(blocked))

    def test_robots_404_allows_the_page(self):
        result = self.run_fetch({ROBOTS: {"code": 404, "body": "not found"}, PAGE: {"code": 200, "body": BODY}})
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertTrue(result.stdout.startswith("OK 200"))
        self.assertEqual(self.calls(), [ROBOTS, PAGE])
        with open(self.saved) as fh:
            self.assertEqual(fh.read(), "")
        self.assertTrue(self.page_saved())

    def test_a_wildcard_disallow_stops_the_page(self):
        url = HOST + "/en/media/oembed"
        result = self.run_fetch({ROBOTS: {"code": 200, "body": "User-agent: *\nDisallow: /*/media/oembed\n"}}, url=url)
        self.assertEqual(result.returncode, 3, result.stdout + result.stderr)
        self.assertIn("ROBOTS robots.txt forbids this path", result.stdout)
        self.assertEqual(self.calls(), [ROBOTS])

    def test_a_fresh_copy_is_used_with_no_request(self):
        self.save_robots("User-agent: *\nDisallow: /events\n", age_hours=1)
        result = self.run_fetch({ROBOTS: {"code": 200, "body": ""}, PAGE: {"code": 200, "body": BODY}})
        self.assertEqual(result.returncode, 3, result.stdout + result.stderr)
        self.assertEqual(self.calls(), [])

    def test_a_copy_older_than_24_hours_is_fetched_again(self):
        self.save_robots("User-agent: *\nDisallow:\n", age_hours=25)
        new = "User-agent: *\nDisallow: /events\n"
        result = self.run_fetch({ROBOTS: {"code": 200, "body": new}, PAGE: {"code": 200, "body": BODY}})
        self.assertEqual(result.returncode, 3, result.stdout + result.stderr)
        self.assertEqual(self.calls(), [ROBOTS])
        with open(self.saved) as fh:
            self.assertEqual(fh.read(), new)

    def test_a_failed_refetch_keeps_the_old_copy(self):
        old = "User-agent: *\nDisallow: /private\n"
        self.save_robots(old, age_hours=30)
        result = self.run_fetch({ROBOTS: {"code": 500, "body": "error"}, PAGE: {"code": 200, "body": BODY}})
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertEqual(self.calls(), [ROBOTS, PAGE])
        with open(self.saved) as fh:
            self.assertEqual(fh.read(), old)
        self.assertIn("robots-kept", [e["result"] for e in log_entries(self.work)])

    def test_a_failed_refetch_keeps_the_old_copy_that_forbids(self):
        self.save_robots("User-agent: *\nDisallow: /events\n", age_hours=30)
        result = self.run_fetch({ROBOTS: {"fail": "Connection timed out"}, PAGE: {"code": 200, "body": BODY}})
        self.assertEqual(result.returncode, 3, result.stdout + result.stderr)
        self.assertEqual(self.calls(), [ROBOTS])

    def test_a_crawl_delay_longer_than_the_pause_is_logged_and_used(self):
        robots = "User-agent: *\nCrawl-delay: 2\n"
        result = self.run_fetch({ROBOTS: {"code": 200, "body": robots}, PAGE: {"code": 200, "body": BODY}})
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertGreaterEqual(self.elapsed, 2.0)  # the page waited 2 seconds after robots.txt
        delays = [e for e in log_entries(self.work) if e["result"] == "crawl-delay"]
        self.assertEqual([e["pause"] for e in delays], [2.0])

    def test_retry_after_3600_rests_the_site_and_exits_5_without_sleeping(self):
        replies = {ROBOTS: {"code": 404}, PAGE: {"code": 429, "body": "slow down", "headers": {"Retry-After": "3600"}}}
        result = self.run_fetch(replies)
        self.assertEqual(result.returncode, 5, result.stdout + result.stderr)
        self.assertTrue(result.stdout.startswith("RATE example.test"), result.stdout)
        self.assertIn("rests until", result.stdout)
        self.assertLess(self.elapsed, 15)
        self.assertEqual(self.calls(), [ROBOTS, PAGE])
        self.assertFalse(self.page_saved())
        until = support.read_json(os.path.join(self.work, "work", "fetch", "resting.json"))["example.test"]
        self.assertAlmostEqual(until, time.time() + 3600, delta=60)
        again = self.run_fetch(replies)  # the next call sees the rest and asks nothing
        self.assertEqual(again.returncode, 5)
        self.assertEqual(self.calls(), [ROBOTS, PAGE])

    def test_retry_after_as_a_date_rests_the_site_until_that_date(self):
        later = time.time() + 7200
        replies = {ROBOTS: {"code": 404}, PAGE: {"code": 503, "body": "busy",
                                                  "headers": {"Retry-After": email.utils.formatdate(later, usegmt=True)}}}
        result = self.run_fetch(replies)
        self.assertEqual(result.returncode, 5, result.stdout + result.stderr)
        self.assertIn("rests until", result.stdout)
        self.assertLess(self.elapsed, 15)
        until = support.read_json(os.path.join(self.work, "work", "fetch", "resting.json"))["example.test"]
        self.assertAlmostEqual(until, later, delta=60)


class Decisions(unittest.TestCase):
    NOW = 1_800_000_000.0

    def test_retry_after_reads_seconds_and_dates(self):
        self.assertEqual(fetch.retry_after("HTTP/1.1 429 x\r\nRetry-After: 120\r\n\r\n", self.NOW), 120)
        date = email.utils.formatdate(self.NOW + 300, usegmt=True)
        self.assertAlmostEqual(fetch.retry_after("HTTP/2 503\r\nretry-after: %s\r\n" % date, self.NOW), 300, delta=1)
        past = email.utils.formatdate(self.NOW - 300, usegmt=True)
        self.assertEqual(fetch.retry_after("HTTP/2 503\r\nRetry-After: %s\r\n" % past, self.NOW), 0)
        self.assertIsNone(fetch.retry_after("HTTP/2 503\r\nRetry-After: soon\r\n", self.NOW))
        self.assertIsNone(fetch.retry_after("HTTP/2 503\r\n", self.NOW))

    def test_retry_after_reads_the_last_reply_of_a_redirect_chain(self):
        chain = "HTTP/1.1 301 x\r\nRetry-After: 900\r\nLocation: /b\r\n\r\nHTTP/1.1 429 x\r\nRetry-After: 90\r\n\r\n"
        self.assertEqual(fetch.retry_after(chain, self.NOW), 90)
        chain = "HTTP/1.1 301 x\r\nRetry-After: 900\r\n\r\nHTTP/1.1 429 x\r\n\r\n"
        self.assertIsNone(fetch.retry_after(chain, self.NOW))

    def test_the_wait_plan(self):
        self.assertEqual(fetch.slow_plan(None, 0, self.NOW), ("sleep", 60))
        self.assertEqual(fetch.slow_plan(5, 0, self.NOW), ("sleep", 60))       # at least 60 seconds
        self.assertEqual(fetch.slow_plan(120, 1, self.NOW), ("sleep", 120))
        self.assertEqual(fetch.slow_plan(600, 0, self.NOW), ("sleep", 600))
        self.assertEqual(fetch.slow_plan(601, 0, self.NOW), ("rest", self.NOW + 601))
        self.assertEqual(fetch.slow_plan(86400, 0, self.NOW), ("rest", self.NOW + 86400))
        self.assertEqual(fetch.slow_plan(120, 2, self.NOW), ("rest", self.NOW + 1800))  # the third slow reply

    def test_what_a_robots_reply_means(self):
        cases = {(200, "User-agent: *\nDisallow: /x\n"): "rules", (200, "<html><body>Home</body></html>"): "none",
                 (204, ""): "rules", (404, "gone"): "none", (410, ""): "none", (400, ""): "none",
                 (401, ""): "none", (403, "<Error><Code>AccessDenied</Code></Error>"): "none",
                 (200, "<title>Just a moment...</title>"): "blocked", (403, "<title>Just a moment...</title>"): "blocked",
                 (429, ""): "rate", (500, ""): "unreachable", (503, ""): "unreachable", (0, ""): "unreachable",
                 (301, ""): "unreachable"}
        for (code, body), meaning in cases.items():
            with self.subTest(code=code, body=body):
                self.assertEqual(fetch.robots_reply(code, body), meaning)

    def test_a_robots_copy_is_stale_after_24_hours(self):
        self.assertFalse(fetch.robots_stale(self.NOW - 23 * 3600, self.NOW))
        self.assertTrue(fetch.robots_stale(self.NOW - 25 * 3600, self.NOW))

    def test_the_pause_is_the_larger_of_the_setting_and_the_crawl_delay(self):
        self.assertEqual(fetch.pause_for("example.test", None), fetch.DEFAULT_PAUSE)
        self.assertEqual(fetch.pause_for("example.test", 0.5), fetch.DEFAULT_PAUSE)
        self.assertEqual(fetch.pause_for("example.test", 10), 10)
        self.assertEqual(fetch.pause_for("eventbrite.com", 2), 4.0)


if __name__ == "__main__":
    unittest.main()
