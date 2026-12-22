"""The robots.txt reader in robots.py, checked against RFC 9309."""
import os
import sys
import unittest

import support

sys.path.insert(0, support.SCRIPTS)
import robots  # noqa: E402

SFPL = """#
# robots.txt
#
User-agent: *
# CSS, JS, Images
Allow: /core/*.css$
Allow: /core/*.css?
Allow: /core/*.js$
Allow: /core/*.png
# Directories
Disallow: /core/
Disallow: /profiles/
# Paths (clean URLs)
Disallow: /admin/
Disallow: /search/
Disallow: /media/oembed
Disallow: /*/media/oembed
"""


def allowed(text, path, agent=robots.TOKEN):
    return robots.parse(text, agent).allowed(path)


class Matching(unittest.TestCase):
    def test_the_sfpl_lines(self):
        rules = robots.parse(SFPL)
        self.assertTrue(rules.allowed("/core/misc/x.css"))
        self.assertFalse(rules.allowed("/core/misc/x.php"))
        self.assertFalse(rules.allowed("/core/misc/x.css.php"))   # "$" anchors the end
        self.assertTrue(rules.allowed("/core/misc/x.css?v=2"))
        self.assertTrue(rules.allowed("/events"))
        self.assertTrue(rules.allowed("/events?page=3"))
        self.assertFalse(rules.allowed("/search/x"))
        self.assertFalse(rules.allowed("/en/media/oembed"))
        self.assertFalse(rules.allowed("/media/oembed?url=x"))

    def test_the_longest_match_wins_whatever_the_order(self):
        text = "User-agent: *\nAllow: /a/b/\nDisallow: /a/\n"
        self.assertTrue(allowed(text, "/a/b/c"))
        self.assertFalse(allowed(text, "/a/c"))
        text = "User-agent: *\nDisallow: /a/b/\nAllow: /a/\n"
        self.assertFalse(allowed(text, "/a/b/c"))
        self.assertTrue(allowed(text, "/a/c"))

    def test_allow_wins_a_tie(self):
        self.assertTrue(allowed("User-agent: *\nDisallow: /page\nAllow: /page\n", "/page"))
        self.assertTrue(allowed("User-agent: *\nAllow: /page\nDisallow: /page\n", "/page"))

    def test_wildcards_and_the_end_anchor(self):
        text = "User-agent: *\nDisallow: /*.pdf$\nDisallow: /x*y*z\n"
        self.assertFalse(allowed(text, "/files/a.pdf"))
        self.assertTrue(allowed(text, "/files/a.pdf?download=1"))
        self.assertTrue(allowed(text, "/files/a.pdfx"))
        self.assertFalse(allowed(text, "/x-1-y-2-z-3"))
        self.assertTrue(allowed(text, "/x-1-z-2-y"))
        self.assertFalse(allowed("User-agent: *\nDisallow: /exact$\n", "/exact"))
        self.assertTrue(allowed("User-agent: *\nDisallow: /exact$\n", "/exact/more"))

    def test_an_empty_disallow_allows_everything(self):
        self.assertTrue(allowed("User-agent: *\nDisallow:\n", "/anything"))
        self.assertTrue(allowed("User-agent: *\nDisallow: \n", "/"))

    def test_robots_txt_itself_is_always_allowed(self):
        self.assertTrue(allowed("User-agent: *\nDisallow: /\n", "/robots.txt"))
        self.assertFalse(allowed("User-agent: *\nDisallow: /\n", "/robots.txt.bak"))

    def test_comments_and_unknown_lines_are_ignored(self):
        text = "User-agent: * # everyone\nSitemap: https://x.test/s.xml\nFoo: bar\nDisallow: /private # keep out\n"
        self.assertFalse(allowed(text, "/private"))
        self.assertTrue(allowed(text, "/public"))

    def test_no_rule_and_no_group_allow_everything(self):
        self.assertTrue(allowed("", "/x"))
        self.assertTrue(allowed("Disallow: /\n", "/x"))  # a rule before any group has no effect

    def test_percent_encoding_compares_consistently(self):
        text = "User-agent: *\nDisallow: /caf%C3%A9\nDisallow: /a%2fb\nDisallow: /%7Euser\n"
        self.assertFalse(allowed(text, "/café"))
        self.assertFalse(allowed(text, "/caf%c3%a9"))
        self.assertFalse(allowed(text, "/a%2Fb"))        # hex case does not matter
        self.assertTrue(allowed(text, "/a/b"))           # an encoded slash is not a slash
        self.assertFalse(allowed(text, "/~user"))        # "~" is unreserved, so %7E is the same
        self.assertFalse(allowed("User-agent: *\nDisallow: /a b\n", "/a%20b"))


class Groups(unittest.TestCase):
    def test_our_group_is_chosen_before_the_star_group(self):
        text = "User-agent: *\nDisallow: /\n\nUser-agent: Activity-Collector\nDisallow: /private\n"
        self.assertTrue(allowed(text, "/events"))
        self.assertFalse(allowed(text, "/private"))

    def test_the_star_group_applies_when_no_group_names_us(self):
        text = "User-agent: otherbot\nDisallow: /\n\nUser-agent: *\nDisallow: /private\n"
        self.assertTrue(allowed(text, "/events"))
        self.assertFalse(allowed(text, "/private"))
        self.assertTrue(allowed("User-agent: otherbot\nDisallow: /\n", "/events"))

    def test_a_product_token_with_a_version_matches(self):
        self.assertFalse(allowed("User-agent: activity-collector/0.1\nDisallow: /\n", "/x"))
        self.assertTrue(allowed("User-agent: activity-collectorbot\nDisallow: /\n", "/x"))

    def test_groups_that_name_us_are_merged(self):
        text = ("User-agent: activity-collector\nDisallow: /a\n\n"
                "User-agent: *\nDisallow: /c\n\n"
                "User-agent: otherbot\nUser-agent: ACTIVITY-COLLECTOR\nDisallow: /b\n")
        self.assertFalse(allowed(text, "/a"))
        self.assertFalse(allowed(text, "/b"))
        self.assertTrue(allowed(text, "/c"))

    def test_several_user_agent_lines_form_one_group(self):
        text = "User-agent: otherbot\nUser-agent: activity-collector\nDisallow: /x\n"
        self.assertFalse(allowed(text, "/x"))


class CrawlDelay(unittest.TestCase):
    def test_the_chosen_group_gives_the_crawl_delay(self):
        text = "User-agent: *\nCrawl-delay: 3\n\nUser-agent: activity-collector\nCrawl-delay: 7.5\nDisallow: /x\n"
        self.assertEqual(robots.parse(text).crawl_delay, 7.5)
        self.assertEqual(robots.parse(text, "otherbot").crawl_delay, 3)

    def test_a_crawl_delay_that_is_not_a_number_is_ignored(self):
        self.assertIsNone(robots.parse("User-agent: *\nCrawl-delay: soon\n").crawl_delay)
        self.assertIsNone(robots.parse("User-agent: *\nCrawl-delay: nan\n").crawl_delay)
        self.assertIsNone(robots.parse("User-agent: *\nDisallow: /x\n").crawl_delay)

    def test_merged_groups_keep_the_largest_crawl_delay(self):
        text = "User-agent: activity-collector\nCrawl-delay: 2\n\nUser-agent: activity-collector\nCrawl-delay: 5\n"
        self.assertEqual(robots.parse(text).crawl_delay, 5)


class SizeLimit(unittest.TestCase):
    def test_only_the_first_500_kib_is_read(self):
        head = "User-agent: *\nDisallow: /early\n"
        pad_line = "# " + "x" * 97 + "\n"                     # 100 bytes
        padding = pad_line * ((robots.LIMIT - len(head)) // 100 - 1)
        before_cut = robots.LIMIT - len(head) - len(padding)
        cut_line = "Disallow: /cut-" + "y" * before_cut + "z" * 40 + "\n"   # crosses the limit among the y
        tail = "Disallow: /late\n" + pad_line * 1100             # past the limit, about 600 KiB in all
        text = head + padding + cut_line + tail
        self.assertGreater(len(text), 600 * 1024)
        rules = robots.parse(text)
        self.assertFalse(rules.allowed("/early"))
        self.assertTrue(rules.allowed("/late"))
        # The line cut by the limit is dropped. Kept short, it would forbid this path.
        self.assertTrue(rules.allowed("/cut-" + "y" * before_cut + "q"))

    def test_read_takes_a_saved_file(self):
        with support.temp_folder() as tmp:
            path = os.path.join(tmp, "robots.txt")
            with open(path, "w") as fh:
                fh.write(SFPL)
            self.assertFalse(robots.read(path).allowed("/search/x"))


if __name__ == "__main__":
    unittest.main()
