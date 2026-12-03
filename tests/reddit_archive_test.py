"""Exercise the pinned downloader with synthetic Reddit listings and media."""

import base64
import copy
import io
import json
import logging
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

import requests
from urllib3.response import HTTPResponse
from gallery_dl import config, extractor
from gallery_dl.downloader.ytdl import YoutubeDLDownloader

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "python"))
from reddit_archive import build_config, main

PNG = base64.b64decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=")


def post(post_id, url, **fields):
    return {"id": post_id, "url": url, "subreddit": "pics", "title": "Fixture",
            "permalink": f"/r/pics/comments/{post_id}/fixture/", "num_comments": 2,
            "created_utc": 1700000000, "is_video": False, "is_self": False,
            "selftext_html": "", **fields}


def listing(posts, after=None):
    return {"kind": "Listing", "data": {"children": [{"kind": "t3", "data": p} for p in posts], "after": after}}


class RedditArchiveTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.request = {"listingUrl": "https://www.reddit.com/r/pics/new/",
                        "outputDir": self.temp.name,
                        "archivePath": str(Path(self.temp.name) / "downloads.sqlite3"),
                        "cookies": {"reddit_session": "synthetic-secret"}, "browser": "chrome", "delayMs": 0}
        self.requests = []

    def response(self, session, method, url, **kwargs):
        self.requests.append((url, copy.deepcopy(kwargs.get("params"))))
        response = requests.Response()
        response.url = url
        response.status_code = 200
        response.reason = "OK"
        if url.startswith("https://www.reddit.com/r/pics/new/"):
            page = self.pages[kwargs.get("params", {}).get("after")]
            body = json.dumps(page).encode()
            content_type = "application/json"
        elif url.startswith("https://i.redd.it/"):
            body, content_type = PNG, "image/png"
            if "failed" in url:
                response.status_code, response.reason = 404, "Not Found"
        else:
            raise AssertionError(f"Unexpected network request: {url}")
        response.headers.update({"Content-Type": content_type, "Content-Length": str(len(body))})
        response.raw = HTTPResponse(io.BytesIO(body), preload_content=False)
        response._content = body
        return response

    def run_archive(self):
        logging.getLogger().handlers.clear()
        with patch.object(sys, "stdin", io.StringIO(json.dumps(self.request))), \
             patch.object(sys, "argv", []), \
             patch.object(requests.Session, "request", autospec=True, side_effect=self.response):
            return main()

    def test_downloads_gallery_crosspost_and_paginated_images_then_reuses_history(self):
        gallery = post("ab2", "https://www.reddit.com/gallery/ab2", gallery_data={"items": [
            {"media_id": "first"}, {"media_id": "second"}]}, media_metadata={
                "first": {"status": "valid", "s": {"u": "https://preview.redd.it/first.png?width=100&amp;s=abc"}},
                "second": {"status": "valid", "s": {"u": "https://preview.redd.it/second.png?width=100"}},
            })
        crosspost = post("ab3", "https://reddit.com/r/other/comments/ab4", crosspost_parent_list=[
            post("ab4", "https://i.redd.it/cross.png")])
        self.pages = {None: listing([post("ab1", "https://i.redd.it/single.png"), gallery], "t3_ab2"),
                      "t3_ab2": listing([crosspost, post("ab5", "", is_self=True)])}
        self.assertEqual(self.run_archive(), 0)
        files = list(Path(self.temp.name).glob("*.png"))
        self.assertEqual(len(files), 4)
        self.assertTrue(all(p.read_bytes() == PNG for p in files))
        self.assertTrue(Path(self.request["archivePath"]).exists())
        self.requests.clear()
        self.assertEqual(self.run_archive(), 0)
        self.assertEqual(len(self.requests), 2, "repeat runs should request listings only")
        self.assertEqual(self.requests[1][1]["after"], "t3_ab2")

    def test_post_limit_preserves_all_slides_in_the_last_selected_gallery(self):
        self.request["limit"] = 1
        self.pages = {None: listing([
            post("ab1", "https://www.reddit.com/gallery/ab1", gallery_data={"items": [
                {"media_id": "first"}, {"media_id": "second"}]}, media_metadata={
                    "first": {"status": "valid", "s": {"gif": "https://i.redd.it/first.png"}},
                    "second": {"status": "valid", "s": {"u": "https://i.redd.it/second.png"}},
                }), post("ab2", "https://i.redd.it/excluded.png")])}
        self.assertEqual(self.run_archive(), 0)
        self.assertEqual(len(list(Path(self.temp.name).glob("*.png"))), 2)
        self.assertFalse(any("excluded" in url for url, _ in self.requests))

    def test_media_failures_propagate_and_are_retried_on_next_run(self):
        self.pages = {None: listing([post("ab1", "https://i.redd.it/failed.png"), post("ab2", "https://i.redd.it/saved.png")])}
        self.assertNotEqual(self.run_archive(), 0)
        self.requests.clear()
        self.assertNotEqual(self.run_archive(), 0)
        self.assertTrue(any("failed.png" in url for url, _ in self.requests))
        self.assertFalse(any("saved.png" in url for url, _ in self.requests))

    def test_native_video_uses_ytdlp_post_extraction_with_domain_scoped_cookies(self):
        self.pages = {None: listing([post("ab1", "https://v.redd.it/video", is_video=True)])}
        observed = []

        def download(downloader, url, pathfmt):
            observed.append((url, [(c.name, c.domain) for c in downloader.session.cookies], downloader.forward_cookies))
            return False

        with patch.object(YoutubeDLDownloader, "download", download):
            self.assertNotEqual(self.run_archive(), 0)
        self.assertEqual(observed, [("ytdl:https://www.reddit.com/r/pics/comments/ab1/fixture/",
                                     [("reddit_session", ".reddit.com")], True)])

    def test_worker_keeps_config_and_child_sessions_isolated(self):
        settings = build_config(self.request)
        self.assertEqual(settings["cache"]["file"], ":memory:")
        self.assertFalse(settings["extractor"]["cookies-update"])
        self.assertFalse(settings["extractor"]["reddit"]["parent-session"])
        self.assertFalse(settings["extractor"]["reddit"]["previews"])
        self.assertEqual(settings["extractor"]["reddit"]["recursion"], 0)
        config.clear()
        for key, value in settings.items():
            config.set((), key, value)
        child = extractor.find("https://i.imgur.com/example.png")
        child.initialize()
        self.assertFalse(any(c.name == "reddit_session" for c in child.cookies))

    def test_browser_visit_cookie_reaches_reddit_without_requiring_login_cookies(self):
        self.request["cookies"] = {"loid": "synthetic-browser-visit-token"}
        settings = build_config(self.request)
        config.clear()
        for key, value in settings.items():
            config.set((), key, value)
        reddit = extractor.find(self.request["listingUrl"])
        reddit.initialize()
        prepared = reddit.session.prepare_request(requests.Request("GET", self.request["listingUrl"]))
        self.assertEqual(prepared.headers["Cookie"], "loid=synthetic-browser-visit-token")
        media = reddit.session.prepare_request(requests.Request("GET", "https://i.redd.it/example.png"))
        self.assertNotIn("Cookie", media.headers)

    def test_reddit_uses_selected_browser_headers_without_changing_child_sessions(self):
        for browser, marker in [("chrome", "Chrome/"), ("firefox", "Firefox/")]:
            with self.subTest(browser=browser):
                self.request["browser"] = browser
                config.clear()
                for key, value in build_config(self.request).items():
                    config.set((), key, value)
                reddit = extractor.find(self.request["listingUrl"])
                reddit.initialize()
                prepared = reddit.session.prepare_request(requests.Request("GET", self.request["listingUrl"]))
                self.assertIn(marker, prepared.headers["User-Agent"])
                self.assertEqual(prepared.headers["Sec-Fetch-Mode"], "navigate")
                self.assertIn("reddit_session=synthetic-secret", prepared.headers["Cookie"])
                child = extractor.find("https://i.imgur.com/example.png")
                child.initialize()
                self.assertNotIn("Sec-Fetch-Mode", child.session.headers)
                self.assertFalse(any(c.name == "reddit_session" for c in child.cookies))

    def test_listing_access_errors_return_failure(self):
        self.pages = {None: {"error": 403, "message": "Forbidden"}}
        self.assertNotEqual(self.run_archive(), 0)


if __name__ == "__main__":
    unittest.main()
