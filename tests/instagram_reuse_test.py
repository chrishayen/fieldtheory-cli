import io
import json
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "python"))
from instagram_reuse import ReuseIndex
from instagram_archive import ArchiveDownloader
from instagram_archive_test import working_directory
from instaloader import Post
import requests

JPEG = b"\xff\xd8\xff" + b"synthetic-jpeg" + b"\xff\xd9"
MP4 = b"\x00\x00\x00\x18ftypisom" + b"synthetic-video"


def carousel(loader, owner="55"):
    return Post(loader.context, {
        "id": "900", "shortcode": "post", "__typename": "GraphSidecar", "is_video": False,
        "taken_at_timestamp": 1700000000, "owner": {"id": owner, "username": "alice"},
        "display_url": "https://example.test/101.jpg", "edge_media_to_caption": {"edges": []},
        "edge_sidecar_to_children": {"edges": [
            {"node": {"id": "101", "is_video": False, "display_url": "https://example.test/101.jpg"}},
            {"node": {"id": "102", "is_video": True, "display_url": "https://example.test/102.jpg",
                      "video_url": "https://example.test/102.mp4"}},
            {"node": {"id": "103", "is_video": False, "display_url": "https://example.test/103.jpg"}},
        ]},
    })


class ReuseTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.source = Path(temporary.name) / "source"
        self.output = Path(temporary.name) / "archive"
        self.source.mkdir()
        self.output.mkdir()
        self.cwd = working_directory(self.output)
        self.cwd.__enter__()
        self.addCleanup(self.cwd.__exit__, None, None, None)

    def write(self, name, content=JPEG):
        file = self.source / name
        file.parent.mkdir(parents=True, exist_ok=True)
        file.write_bytes(content)
        return file

    def loader(self, index):
        return ArchiveDownloader(reuse=index, dirname_pattern="posts/{target}", filename_pattern="{mediaid}",
                                 iphone_support=False, quiet=True)

    def test_reuses_mixed_carousel_by_slide_id_and_downloads_only_missing_media(self):
        first = self.write("alice_1700000000_101_55.jpg")
        self.write("alice_1700000000_102_55.jpg")
        video = self.write("video/alice_1700000000_102_55.mp4", MP4)
        index = ReuseIndex(self.source)
        before = {p: p.read_bytes() for p in (first, video)}
        response = requests.Response()
        response.status_code = 200
        response.headers["Content-Type"] = "image/jpeg"
        response.raw = io.BytesIO(JPEG)
        with self.loader(index) as loader, patch.object(loader.context, "get_raw", return_value=response) as fetch:
            post = carousel(loader)
            loader.download_post(post, "alice")
            fetch.assert_called_once_with("https://example.test/103.jpg")
            self.assertEqual(index.summary()["reusedFiles"], 3)
            self.assertEqual(Path("posts/alice/900_1.jpg").resolve(), first)
            self.assertEqual(Path("posts/alice/900_2.mp4").resolve(), video)
            loader.download_post(post, "alice")
            self.assertEqual(fetch.call_count, 1)
        self.assertEqual({p: p.read_bytes() for p in before}, before)

    def test_does_not_reuse_other_owners_edits_derived_files_or_incomplete_media(self):
        self.write("alice_1700000000_101_999.jpg")
        self.write("alice_1700000000_102_55_rotate.jpg")
        self.write("sorted/alice_1700000000_103_55.jpg")
        self.write("datasets/alice_1700000000_103_55.jpg")
        self.write("video/frames/alice_1700000000_103_55.jpg")
        self.write("alice_1700000000_104_55.jpg", JPEG[:-2])
        self.write("alice_1700000000_105_55.mp4", b"")
        index = ReuseIndex(self.source)
        self.assertEqual(index.summary()["idMatchedCandidates"], 1)
        self.assertEqual(index.summary()["invalidFiles"], 2)
        with self.loader(index) as loader:
            index.stage_post(loader, carousel(loader), "alice")
        self.assertEqual(index.summary()["reusedFiles"], 0)

    def test_timestamp_matches_require_dataset_owner_and_exact_slide(self):
        self.write("id", b"55")
        dated = self.write("2023-11-14_22-13-20_UTC_1.jpg")
        self.write("2023-11-14_22-13-20_UTC_1_rotate.jpg")
        index = ReuseIndex(self.source)
        self.assertEqual(index.summary()["timestampCandidates"], 1)
        with self.loader(index) as loader:
            index.stage_post(loader, carousel(loader, "99"), "wrong-owner")
            self.assertEqual(index.summary()["reusedFiles"], 0)
            index.stage_post(loader, carousel(loader), "alice")
            self.assertEqual(Path("posts/alice/900_1.jpg").resolve(), dated)
            self.assertFalse(Path("posts/alice/900_2.jpg").exists())

    def test_iphone_sidecar_ids_survive_instaloader_conversion(self):
        source = self.write("alice_1700000000_101_55.jpg")
        index = ReuseIndex(self.source)
        with self.loader(index) as loader:
            post = Post.from_iphone_struct(loader.context, {
                "pk": "900", "code": "post", "media_type": 8, "taken_at": 1700000000,
                "has_liked": False, "like_count": 0, "caption": None,
                "user": {"pk": "55", "username": "alice", "is_private": False,
                         "full_name": "Alice", "profile_pic_url": "https://example.test/avatar.jpg"},
                "carousel_media": [{"pk": "101", "media_type": 1,
                                    "image_versions2": {"candidates": [{"url": "https://example.test/101.jpg"}]}}],
            })
            self.assertNotIn("id", post._node["edge_sidecar_to_children"]["edges"][0]["node"])
            index.stage_post(loader, post, "alice")
            self.assertEqual(Path("posts/alice/900_1.jpg").resolve(), source)

    def test_existing_archive_files_are_not_replaced_and_paths_stay_in_archive(self):
        self.write("alice_1700000000_101_55.jpg")
        index = ReuseIndex(self.source)
        existing = Path("posts/alice/900_1.jpg")
        existing.parent.mkdir(parents=True)
        existing.write_bytes(b"existing download")
        with self.loader(index) as loader:
            index.stage_post(loader, carousel(loader), "alice")
            self.assertEqual(existing.read_bytes(), b"existing download")
            self.assertFalse(existing.is_symlink())
            with self.assertRaises(ValueError):
                index.stage_post(loader, carousel(loader), "../../outside")


if __name__ == "__main__":
    unittest.main()
