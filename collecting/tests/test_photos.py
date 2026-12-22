"""photos.py: the drops before any request, file sniffing, the flyer rule, and the download rules.
A canned curl serves every reply, so no test reaches the network, and the host pause is set to 0."""
import os
import sys
import unittest

import support

sys.path.insert(0, support.SCRIPTS)
import fetch  # noqa: E402
import photos  # noqa: E402

HOST = "https://img.example.test"
ROBOTS = HOST + "/robots.txt"
IMAGE = HOST + "/events/hands-at-a-wheel.jpg"
GIF = "GIF89a" + "x" * 200  # a canned body is text, and a GIF header is plain ASCII


class Drops(unittest.TestCase):
    def test_clean_address_decodes_html_ampersands_and_unwraps_a_next_image_proxy(self):
        self.assertEqual(photos.clean_address("https://sfpl.org/a.png?h=1&amp;itok=x"), "https://sfpl.org/a.png?h=1&itok=x")
        wrapped = ("https://www.eventbrite.com/_next/image?url=https%3A%2F%2Fimg.evbuc.com%2Fhttps%253A%252F%252F"
                   "cdn.evbuc.com%252Fimages%252F1%252Foriginal%3Fw%3D940%26s%3Dab&w=940&q=75")
        self.assertEqual(photos.clean_address(wrapped),
                         "https://img.evbuc.com/https%3A%2F%2Fcdn.evbuc.com%2Fimages%2F1%2Foriginal?w=940&s=ab")
        self.assertEqual(photos.clean_address("https://x.test/a.jpg?copy=1&copyright=2"), "https://x.test/a.jpg?copy=1&copyright=2")

    def test_first_drop_reasons(self):
        blocked = {"tixr.com": "robots.txt answered 403 with a bot check", "sfballet.org": "Cloudflare challenge"}
        shared = {"https://team.test/share.jpg"}
        cases = {
            "planning/design/example-card-sf24.jpg": "not a web address",
            "https://ticketing.us.veezi.com/purchase/123?siteToken=x": "ticket page",
            "https://ticketing.us.veezi.com/ticketing/selecttickets/abc": "ticket page",
            "https://mrtipplessf.com/wp-content/uploads/MRT_Logo-FINALsf.png": "logo, icon or category image",
            "https://a.espncdn.com/i/teamlogos/nba/500/gs.png": "logo, icon or category image",
            "https://sfpl.org/sites/default/files/styles/x/public/topics/Poetry.png?itok=1": "logo, icon or category image",
            "https://cdn.test/img/icons/star.png": "logo, icon or category image",
            "https://team.test/share.jpg": "shared image",
            "https://static.tixr.com/a.jpg": "blocked host",
            "https://www.sfballet.org/a.jpg": "blocked host",
            "https://cdn.test/iconic-bridge.jpg": None,
            "https://gggp.org/wp-content/uploads/2025/12/UCMGnewlogo.png": "logo, icon or category image",
            "https://wp.presidio.gov/uploads/Alice-in-Wonderland-newsletter_2000x900_pantologo.jpg": None,
            "https://img.evbuc.com/https%3A%2F%2Fcdn.evbuc.com%2Fimages%2F1%2Foriginal?w=940": None,
        }
        for url, want in cases.items():
            with self.subTest(url=url):
                self.assertEqual(photos.first_drop(url, shared, blocked), want)

    def test_an_address_is_shared_from_four_different_titles(self):
        recs = [{"id": "a%d" % i, "title": t, "photo": "https://x.test/site.jpg"}
                for i, t in enumerate(["Gators vs A", "Gators vs B", "Gators vs C", "Gators vs D"])]
        recs += [{"id": "b%d" % i, "title": t, "photo": "https://x.test/show.jpg"}
                 for i, t in enumerate(["The Show", "The show", "Pride Night at The Show", "Tasting Night at The Show"])]
        self.assertEqual(photos.shared_addresses(recs), {"https://x.test/site.jpg"})

    def test_plan_groups_one_address_for_several_records_and_skips_records_with_none(self):
        recs = [{"id": "sf1", "title": "Tea Class", "photo": "https://x.test/tea.jpg"},
                {"id": "sf2", "title": "Tea Pairing", "photo": "https://x.test/tea.jpg"},
                {"id": "sf3", "title": "No picture", "photo": None}]
        to_fetch, outcomes, urls = photos.plan(recs, blocked={})
        self.assertEqual(dict(to_fetch), {"https://x.test/tea.jpg": ["sf1", "sf2"]})
        self.assertEqual(outcomes, {"sf3": ("none", "no photo address")})


class Files(unittest.TestCase):
    def test_sniff_reads_the_file_type_from_its_first_bytes(self):
        self.assertEqual(photos.sniff(b"\xff\xd8\xff\xe0rest"), "jpg")
        self.assertEqual(photos.sniff(b"\x89PNG\r\n\x1a\nrest"), "png")
        self.assertEqual(photos.sniff(b"GIF89a...."), "gif")
        self.assertEqual(photos.sniff(b"RIFF\x00\x00\x00\x00WEBPVP8 "), "webp")
        self.assertEqual(photos.sniff(b"\x00\x00\x00\x1cftypavif"), "avif")
        self.assertEqual(photos.sniff(b'<?xml version="1.0"?><svg xmlns="x"></svg>'), "svg")
        self.assertIsNone(photos.sniff(b"<!doctype html><html><body>Not found</body></html>"))

    def test_kind_of_leans_to_flyer_when_text_covers_the_image(self):
        self.assertEqual(photos.kind_of({"cover": 0.0, "chars": 0}), "photo")
        self.assertEqual(photos.kind_of({"cover": 0.03, "chars": 92}), "photo")  # a shop sign in a street photo
        self.assertEqual(photos.kind_of({"cover": 0.04, "chars": 20}), "flyer")
        self.assertEqual(photos.kind_of({"cover": 0.02, "chars": 250}), "flyer")

    def test_headers_of_last_reply_reads_only_the_final_reply(self):
        text = "HTTP/1.1 302 Found\r\nLocation: /a\r\n\r\nHTTP/1.1 200 OK\r\nContent-Type: image/jpeg\r\n\r\n"
        self.assertEqual(photos.headers_of_last_reply(text), {"content-type": "image/jpeg"})


class Download(unittest.TestCase):
    def setUp(self):
        self.tmp = support.temp_folder()
        self.addCleanup(self.tmp.cleanup)
        self.work = self.tmp.name
        state = os.path.join(self.work, "work", "fetch")
        for d in ("locks", "robots"):
            os.makedirs(os.path.join(state, d))
        saved = (fetch.STATE, fetch.pause_for, os.environ["PATH"])
        self.path0 = os.environ["PATH"]
        fetch.STATE = state
        fetch.pause_for = lambda key, delay: 0  # no test sleeps through a host pause
        self.addCleanup(self.restore, saved)
        self.part = os.path.join(self.work, "img.part")

    @staticmethod
    def restore(saved):
        fetch.STATE, fetch.pause_for, os.environ["PATH"] = saved

    def get(self, replies, url=IMAGE, sites=None):
        bin_dir, self.calls = support.make_canned_curl(self.work, replies)
        os.environ["PATH"] = bin_dir + os.pathsep + self.path0
        self.sites = sites if sites is not None else photos.defaultdict(photos.Site)
        return photos.download(url, self.part, self.sites)

    def test_an_image_is_saved_with_its_type(self):
        out = self.get({ROBOTS: {"code": 404, "body": ""}, IMAGE: {"code": 200, "body": GIF}})
        self.assertEqual(out, ("saved", "", "gif"))
        self.assertEqual(self.calls(), [ROBOTS, IMAGE])

    def test_robots_txt_that_forbids_the_path_stops_the_request(self):
        out = self.get({ROBOTS: {"code": 200, "body": "User-agent: *\nDisallow: /events/\n"},
                        IMAGE: {"code": 200, "body": GIF}})
        self.assertEqual(out, ("dropped", "robots.txt refuses", None))
        self.assertEqual(self.calls(), [ROBOTS])

    def test_a_page_in_place_of_an_image_is_dropped(self):
        out = self.get({ROBOTS: {"code": 404, "body": ""}, IMAGE: {"code": 200, "body": "<html><body>hi</body></html>"}})
        self.assertEqual(out, ("dropped", "not an image", None))

    def test_a_redirect_to_a_veezi_purchase_page_is_never_opened(self):
        target = "https://ticketing.us.veezi.com/purchase/42?siteToken=x"
        out = self.get({ROBOTS: {"code": 404, "body": ""},
                        IMAGE: {"code": 302, "body": "", "headers": {"Location": target}}})
        self.assertEqual(out, ("dropped", "redirect to a ticket page", None))
        self.assertNotIn(target, self.calls())

    def test_a_redirect_is_checked_against_the_robots_txt_of_its_host(self):
        other = "https://cdn.other.test/hands.jpg"
        out = self.get({ROBOTS: {"code": 404, "body": ""},
                        IMAGE: {"code": 301, "body": "", "headers": {"Location": other}},
                        "https://cdn.other.test/robots.txt": {"code": 200, "body": "User-agent: *\nDisallow: /\n"},
                        other: {"code": 200, "body": GIF}})
        self.assertEqual(out, ("dropped", "robots.txt refuses", None))
        self.assertNotIn(other, self.calls())

    def test_one_403_fails_the_image_and_three_in_a_row_block_the_site(self):
        sites = photos.defaultdict(photos.Site)
        replies = {ROBOTS: {"code": 404, "body": ""}}
        urls = [HOST + "/p%d.jpg" % i for i in range(4)]
        for u in urls:
            replies[u] = {"code": 403, "body": "<Error>AccessDenied</Error>"}
        outs = [self.get(replies, url=u, sites=sites) for u in urls]
        self.assertEqual(outs[0], ("failed", "HTTP 403", None))
        self.assertEqual(outs[2], ("failed", "HTTP 403", None))
        self.assertEqual(outs[3], ("dropped", "blocked host", None))
        self.assertIn("example.test", fetch.load_blocked())
        self.assertNotIn(urls[3], self.calls())

    def test_curl_stopping_at_the_size_cap_drops_the_image_whatever_its_exit_code(self):
        for rc in (63, 56):
            with self.subTest(rc=rc):
                photos_curl = photos.curl_image
                photos.curl_image = lambda url, out, hdr, rc=rc: (200, rc, "curl: (%d) Maximum file size exceeded" % rc)
                try:
                    out = self.get({ROBOTS: {"code": 404, "body": ""}})
                finally:
                    photos.curl_image = photos_curl
                self.assertEqual(out, ("dropped", "over 10 MB", None))

    def test_a_site_on_the_blocked_list_gets_no_request(self):
        blocked_host = "https://static.tixr.com/a.jpg"
        out = self.get({}, url=blocked_host)
        self.assertEqual(out[0], "dropped")
        self.assertEqual(self.calls(), [])


if __name__ == "__main__":
    unittest.main()
