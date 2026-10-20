"""Exercise current profile responses with the real media and feed download loops."""
import contextlib
import copy
import io
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from instagram_archive_test import COOKIES, media_response, working_directory, worker
import instaloader
from instaloader.nodeiterator import NodeIterator


class FeedTests(unittest.TestCase):
    def test_current_profile_downloads_older_videos_through_posts_and_reels(self):
        # Minimal shape of the saved profile response that triggered the crash:
        # modern counts are present, but no separate IGTV connection exists.
        profile_data = {"pk": "55", "username": "alice", "full_name": "Alice",
                        "is_private": False, "media_count": 1, "total_clips_count": 1}
        video_url = "https://cdn.example/older.mp4"
        node = {
            "id": "1300744220131166913", "shortcode": "older", "__typename": "GraphVideo",
            "is_video": True, "taken_at_timestamp": 1469280816,
            "display_url": "https://cdn.example/older.jpg", "video_url": video_url,
            "iphone_struct": {"video_versions": [{"url": video_url}]},
        }

        def feed(profile):
            return NodeIterator(
                profile._context, "feed", lambda data: data,
                lambda data: instaloader.Post(profile._context, data, profile),
                first_data={"count": 1, "edges": [{"node": copy.deepcopy(node)}],
                            "page_info": {"has_next_page": False, "end_cursor": None}},
            )

        with tempfile.TemporaryDirectory() as directory, working_directory(directory), \
             contextlib.ExitStack() as stack:
            stack.enter_context(patch.object(instaloader.Instaloader, "test_login", return_value="viewer"))
            stack.enter_context(patch.object(instaloader.InstaloaderContext, "doc_id_graphql_query",
                                             return_value={"data": {"user": profile_data}}))
            search = stack.enter_context(patch.object(instaloader.InstaloaderContext, "get_json",
                return_value={"users": [{"user": {"pk": "55", "username": "alice"}}]}))
            fetch = stack.enter_context(patch.object(instaloader.InstaloaderContext, "get_raw",
                                                     side_effect=media_response))
            stack.enter_context(patch.object(instaloader.Profile, "get_posts", feed))
            stack.enter_context(patch.object(instaloader.Profile, "get_reels", feed))
            obsolete = stack.enter_context(patch.object(instaloader.Instaloader, "download_igtv",
                side_effect=AssertionError("Obsolete IGTV download attempted")))
            for name in ["download_tagged", "download_stories", "download_highlights"]:
                stack.enter_context(patch.object(instaloader.Instaloader, name))
            log = worker.RedactedLog(io.StringIO(), COOKIES)
            request = {"handle": "alice", "cookies": COOKIES, "skipProfileImages": True}

            result = worker.download_archive(request, log)
            self.assertEqual(result["status"], "complete")
            self.assertEqual(json.loads(Path("manifest.json").read_text())["profileId"], "55")
            self.assertNotIn("igtv", result["sections"])
            obsolete.assert_not_called()
            for section in ["posts", "reels"]:
                files = sorted(Path(section, "alice").iterdir())
                self.assertEqual({file.suffix for file in files}, {".jpg", ".mp4"})
                self.assertEqual(len(files), 2)
                for file in files:
                    self.assertTrue(file.name.startswith("2016-07-23_"))
                    self.assertEqual(file.read_bytes(), b"test-media")
            self.assertEqual(fetch.call_count, 4)
            self.assertEqual(worker.download_archive(request, log)["status"], "complete")
            self.assertEqual(fetch.call_count, 4)
            search.assert_called_once_with("web/search/topsearch/", params={
                "context": "blended", "query": "alice", "include_reel": False, "__a": 1})


if __name__ == "__main__":
    unittest.main()
