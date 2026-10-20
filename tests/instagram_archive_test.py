"""Run with the Python environment created by ft install instagram."""
import contextlib
import copy
import io
import json
import os
from pathlib import Path
import sys
import tempfile
import unittest
from types import SimpleNamespace
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "python"))
import instagram_archive as worker
import instagram_profile
import instaloader
import requests

COOKIES = {"sessionid": "987%3Asynthetic-secret", "csrftoken": "synthetic-csrf", "ds_user_id": "987"}


@contextlib.contextmanager
def working_directory(directory):
    previous = os.getcwd()
    os.chdir(directory)
    try:
        yield
    finally:
        os.chdir(previous)


def media_response(url):
    response = requests.Response()
    response.status_code = 200
    response.headers["Content-Type"] = "video/mp4" if url.endswith(".mp4") else "image/jpeg"
    response.raw = io.BytesIO(b"test-media")
    return response


class SessionTests(unittest.TestCase):
    def test_imports_existing_browser_session_without_login_or_persistence(self):
        with instaloader.Instaloader() as loader, \
             patch.object(loader, "test_login", return_value="viewer"), \
             patch.object(loader, "login", side_effect=AssertionError("Password login attempted")), \
             patch.object(loader, "save_session_to_file", side_effect=AssertionError("Session persisted")):
            worker.attach_session(loader, COOKIES)
            self.assertEqual(loader.context.username, "viewer")
            self.assertEqual(loader.save_session()["sessionid"], COOKIES["sessionid"])
            self.assertEqual(loader.context._session.headers["X-CSRFToken"], COOKIES["csrftoken"])

    def test_rejects_expired_session(self):
        with instaloader.Instaloader() as loader, patch.object(loader, "test_login", return_value=None):
            with self.assertRaisesRegex(instaloader.LoginRequiredException, "browser session"):
                worker.attach_session(loader, COOKIES)

    def test_redacts_both_encoded_and_decoded_cookie_values(self):
        output = io.StringIO()
        log = worker.RedactedLog(output, COOKIES)
        log.write("987%3Asynthetic-secret 987:synthetic-secret synthetic-csrf")
        self.assertNotIn("synthetic", output.getvalue())


class ArchiveTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.cwd = working_directory(self.temp.name)
        self.cwd.__enter__()
        self.addCleanup(self.cwd.__exit__, None, None, None)
        self.log = worker.RedactedLog(io.StringIO(), COOKIES)
        self.profile = SimpleNamespace(username="alice", userid=55, is_private=False, get_posts=lambda: iter([]))

    def run_archive(self, failures=None, private=False):
        failures = failures or {}
        self.calls = []
        self.profile.is_private = private
        self.profile.followed_by_viewer = False
        with contextlib.ExitStack() as stack:
            stack.enter_context(patch.object(instaloader.Instaloader, "test_login", return_value="viewer"))
            stack.enter_context(patch.object(instagram_profile, "resolve_profile", return_value=self.profile))
            for name in ["download_profilepic", "posts_download_loop", "download_reels",
                         "download_tagged", "download_stories", "download_highlights"]:
                def action(loader, *args, _name=name, **kwargs):
                    self.calls.append(_name)
                    if _name in failures:
                        if failures[_name] == "logged":
                            loader.context.error("rate limited")
                        else:
                            raise failures[_name]
                stack.enter_context(patch.object(instaloader.Instaloader, name, action))
            return worker.download_archive({"handle": "alice", "cookies": COOKIES}, self.log)

    def test_covers_every_section_and_keeps_credentials_out_of_manifest(self):
        result = self.run_archive()
        self.assertEqual(result["status"], "complete")
        self.assertEqual(len(self.calls), 6)
        self.assertEqual(list(result["sections"]), ["profile", "posts", "reels", "tagged", "stories", "highlights"])
        self.assertTrue(all(value["status"] == "complete" for value in result["sections"].values()))
        manifest = Path("manifest.json").read_text()
        self.assertNotIn("sessionid", manifest)
        self.assertNotIn("synthetic-secret", manifest)

    def test_caught_library_errors_are_partial_and_later_sections_continue(self):
        result = self.run_archive({"download_reels": "logged",
                                   "download_tagged": instaloader.ConnectionException("synthetic-csrf denied")})
        self.assertEqual(result["status"], "partial")
        self.assertEqual(result["sections"]["reels"]["status"], "partial")
        self.assertEqual(result["sections"]["highlights"]["status"], "complete")
        self.assertNotIn("synthetic-csrf", Path("manifest.json").read_text())
        self.assertEqual(self.run_archive()["status"], "complete")

    def test_missing_response_field_fails_only_its_section_and_can_be_rerun(self):
        result = self.run_archive({"download_reels": KeyError("edges")})
        self.assertEqual(result["status"], "partial")
        self.assertEqual(result["sections"]["reels"], {
            "status": "failed", "errors": ["Instagram reels response is missing required field 'edges'."]})
        for name in ["posts", "tagged", "stories", "highlights"]:
            self.assertEqual(result["sections"][name]["status"], "complete")
        self.assertEqual(json.loads(Path("manifest.json").read_text())["status"], "partial")
        self.assertIn("Continuing with the remaining sections", self.log.stream.getvalue())
        self.assertEqual(self.run_archive()["status"], "complete")

    def test_missing_field_error_redacts_credentials_in_manifest_and_progress(self):
        self.assertEqual(self.run_archive({"download_tagged": KeyError(COOKIES["csrftoken"])})["status"], "partial")
        for output in [Path("manifest.json").read_text(), self.log.stream.getvalue()]:
            self.assertIn("[redacted]", output)
            self.assertNotIn(COOKIES["csrftoken"], output)

    def test_interrupt_retains_section_state_and_can_be_rerun(self):
        result = self.run_archive({"posts_download_loop": KeyboardInterrupt()})
        self.assertEqual(result["status"], "interrupted")
        self.assertEqual(result["sections"]["posts"]["status"], "interrupted")
        self.assertEqual(result["sections"]["reels"]["status"], "pending")
        self.assertEqual(self.run_archive()["status"], "complete")

    def test_access_denied_and_profile_identity_changes_are_not_success(self):
        result = self.run_archive(private=True)
        self.assertEqual(result["status"], "failed")
        self.assertEqual(self.calls, [])
        self.assertEqual(self.run_archive()["status"], "complete")
        self.profile.userid = 56
        self.assertEqual(self.run_archive()["status"], "failed")
        # Repeated attempts must not erase the binding to the original account.
        self.assertEqual(self.run_archive()["status"], "failed")

    def test_different_output_owner_is_rejected_without_overwriting(self):
        self.run_archive()
        original = Path("manifest.json").read_bytes()
        with self.assertRaisesRegex(ValueError, "different profile"):
            worker.Archive("bob", ".")
        self.assertEqual(Path("manifest.json").read_bytes(), original)

    def test_own_private_profile_is_accessible_without_following_it(self):
        self.profile.userid = int(COOKIES["ds_user_id"])
        self.assertEqual(self.run_archive(private=True)["status"], "complete")

    def test_lookup_rate_limit_preserves_exact_cause_and_phase(self):
        with patch.object(instaloader.Instaloader, "test_login", return_value="viewer"), \
             patch.object(instaloader.InstaloaderContext, "get_json", side_effect=instaloader.AbortDownloadException(
                 'Query to https://www.instagram.com/web/search/topsearch/ responded with "429 Too Many Requests"')):
            result = worker.download_archive({"handle": "alice", "cookies": COOKIES}, self.log)
        self.assertEqual(result["status"], "partial")
        self.assertEqual(result["phase"], "resolving_profile")
        self.assertIn("429 Too Many Requests", result["error"])
        self.assertNotIn("Retry later", result["error"])
        self.assertTrue(all(section["status"] == "pending" for section in result["sections"].values()))

    def test_section_authentication_and_rate_limit_aborts_stop_later_sections(self):
        for response in ["401 Unauthorized", "403 Forbidden", "429 Too Many Requests"]:
            with self.subTest(response=response):
                result = self.run_archive({"download_reels": instaloader.AbortDownloadException(response)})
                self.assertEqual(result["status"], "partial")
                self.assertEqual(result["sections"]["reels"]["status"], "partial")
                self.assertIn(response, result["sections"]["reels"]["errors"][0])
                for name in ["tagged", "stories", "highlights"]:
                    self.assertEqual(result["sections"][name]["status"], "pending")

    def test_file_write_failure_marks_the_section_failed(self):
        result = self.run_archive({"download_profilepic": OSError("disk full")})
        self.assertEqual(result["status"], "failed")
        self.assertEqual(result["sections"]["profile"]["status"], "failed")
        self.assertIn("disk full", result["error"])
        self.assertEqual(result["sections"]["posts"]["status"], "pending")

    def test_archive_writes_only_internal_manifest_without_profile_export(self):
        with instaloader.Instaloader() as loader, contextlib.ExitStack() as stack:
            profile = instaloader.Profile(loader.context, {
                "id": "55", "username": "alice", "full_name": "Alice", "is_private": False})
            profile._has_full_metadata = True
            stack.enter_context(patch.object(instaloader.Instaloader, "test_login", return_value="viewer"))
            stack.enter_context(patch.object(instagram_profile, "resolve_profile", return_value=profile))
            stack.enter_context(patch.object(profile, "get_posts", return_value=iter([])))
            for name in ["download_profilepic", "download_reels", "download_tagged",
                         "download_stories", "download_highlights"]:
                stack.enter_context(patch.object(instaloader.Instaloader, name))
            result = worker.download_archive({"handle": "alice", "cookies": COOKIES}, self.log)
        self.assertEqual(result["status"], "complete")
        self.assertEqual(list(Path(".").iterdir()), [Path("manifest.json")])

    def test_previous_metadata_exports_are_left_untouched(self):
        previous = b'{"previous": "profile export"}'
        Path("profile.json").write_bytes(previous)
        self.assertEqual(self.run_archive()["status"], "complete")
        self.assertEqual(Path("profile.json").read_bytes(), previous)


class MediaTests(unittest.TestCase):
    def test_failed_or_interrupted_media_does_not_export_metadata(self):
        with tempfile.TemporaryDirectory() as directory, working_directory(directory), \
             worker.ArchiveDownloader(dirname_pattern="posts/{target}", filename_pattern="{mediaid}",
                                      quiet=True) as loader:
            post = instaloader.Post(loader.context, {
                "id": "55", "shortcode": "post", "__typename": "GraphImage", "is_video": False,
                "taken_at_timestamp": 1700000000, "owner": {"id": "77", "username": "alice"},
                "edge_media_to_caption": {"edges": [{"node": {"text": "Available caption"}}]}})
            for error in [instaloader.ConnectionException("Media unavailable"), KeyboardInterrupt()]:
                with self.subTest(error=type(error).__name__), \
                     patch.object(instaloader.Instaloader, "download_post", side_effect=error):
                    with self.assertRaises(type(error)):
                        loader.download_post(post, "alice")
            self.assertEqual(list(Path(".").iterdir()), [])

    def test_real_instaloader_downloads_every_carousel_item_and_resumes_without_redownloading(self):
        node = {
            "id": "12345", "shortcode": "testpost", "__typename": "GraphSidecar", "is_video": False,
            "taken_at_timestamp": 1700000000, "owner": {"id": "55", "username": "alice"},
            "display_url": "https://cdn.example/one.jpg",
            "edge_media_to_parent_comment": {"count": 42, "edges": []},
            "location": {"id": "99", "name": "Test location", "has_public_page": True},
            "edge_media_to_caption": {"edges": [{"node": {"text": "Test carousel caption"}}]},
            "edge_sidecar_to_children": {"edges": [
                {"node": {"id": "1", "is_video": False, "display_url": "https://cdn.example/one.jpg"}},
                {"node": {"id": "2", "is_video": True, "display_url": "https://cdn.example/poster.jpg",
                          "video_url": "https://cdn.example/two.mp4"}},
                {"node": {"id": "3", "is_video": False, "display_url": "https://cdn.example/three.jpg"}},
            ]},
        }
        with tempfile.TemporaryDirectory() as directory, working_directory(directory), \
             worker.ArchiveDownloader(dirname_pattern="{target}", filename_pattern="{mediaid}",
                                      iphone_support=False, quiet=True) as loader:
            post = instaloader.Post(loader.context, node)
            with patch.object(loader.context, "get_raw", side_effect=media_response) as fetch, \
                 patch.object(loader.context, "get_json", side_effect=AssertionError("Unexpected API request")), \
                 patch.object(post, "get_comments", side_effect=AssertionError("Comments requested")):
                loader.download_post(post, "posts")
                self.assertEqual(fetch.call_count, 4)
                self.assertEqual(len(list(Path("posts").glob("*.jpg"))), 3)
                self.assertEqual(len(list(Path("posts").glob("*.mp4"))), 1)
                self.assertEqual({p.name for p in Path("posts").iterdir()},
                                 {"12345_1.jpg", "12345_2.jpg", "12345_2.mp4", "12345_3.jpg"})
                loader.download_post(post, "posts")
                self.assertEqual(fetch.call_count, 4)

    def test_story_photos_and_videos_download_without_metadata_or_captions(self):
        with tempfile.TemporaryDirectory() as directory, working_directory(directory), \
             worker.ArchiveDownloader(dirname_pattern="{target}", filename_pattern="{mediaid}",
                                      iphone_support=False, quiet=True) as loader:
            owner = instaloader.Profile(loader.context, {"id": "55", "username": "alice"})
            items = [instaloader.StoryItem(loader.context, {
                "id": media_id, "taken_at_timestamp": 1700000000,
                "__typename": "GraphStoryVideo" if is_video else "GraphStoryImage",
                "is_video": is_video, "caption": "Story caption",
                "display_resources": [{"src": f"https://cdn.example/{media_id}.jpg"}],
                "video_resources": [{"src": f"https://cdn.example/{media_id}.mp4"}],
            }, owner) for media_id, is_video in [("101", False), ("102", True)]]
            with patch.object(loader.context, "get_raw", side_effect=media_response) as fetch, \
                 patch.object(loader.context, "get_json", side_effect=AssertionError("Unexpected API request")):
                for item in items:
                    loader.download_storyitem(item, "stories")
                self.assertEqual({p.name for p in Path("stories").iterdir()},
                                 {"101.jpg", "102.jpg", "102.mp4"})
                self.assertEqual(fetch.call_count, 3)
                for item in items:
                    loader.download_storyitem(item, "stories")
                self.assertEqual(fetch.call_count, 3)

    def test_real_iterator_persists_cursor_after_interruption(self):
        from instaloader.nodeiterator import NodeIterator, resumable_iteration
        from instaloader import save_structure_to_file, load_structure_from_file
        first_page = {"edges": [{"node": {"id": 1}}, {"node": {"id": 2}}],
                      "page_info": {"has_next_page": False, "end_cursor": "end"}}
        with tempfile.TemporaryDirectory() as directory, worker.ArchiveDownloader(quiet=True) as loader:
            def iterator():
                return NodeIterator(loader.context, "query", lambda data: data, lambda node: node,
                                    first_data=copy.deepcopy(first_page))
            filename = lambda magic: str(Path(directory) / (magic + ".json.xz"))
            current = iterator()
            with self.assertRaises(KeyboardInterrupt):
                with resumable_iteration(loader.context, current, load_structure_from_file,
                                         save_structure_to_file, filename):
                    next(current)
                    raise KeyboardInterrupt()
            self.assertTrue(list(Path(directory).glob("*.json.xz")))
            resumed = iterator()
            with resumable_iteration(loader.context, resumed, load_structure_from_file,
                                     save_structure_to_file, filename) as (is_resuming, start_index):
                self.assertTrue(is_resuming)
                self.assertEqual([node["id"] for node in resumed], [1, 2])


if __name__ == "__main__":
    unittest.main()
