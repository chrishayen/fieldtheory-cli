"""Index existing original media and attach verified matches to an archive."""
from pathlib import Path
import re

ID_NAME = re.compile(r"[A-Za-z0-9._]+_\d{10}_(?P<media>\d+)_(?P<owner>\d+)\.(?P<ext>jpg|mp4)")
DATE_NAME = re.compile(r"(?P<date>\d{4}-\d\d-\d\d_\d\d-\d\d-\d\d_UTC)(?:_(?P<slide>\d+))?\.(?P<ext>jpg|mp4)")


def intact_media(path):
    if path.is_symlink() or not path.is_file() or path.stat().st_size < 12:
        return False
    with path.open("rb") as file:
        header = file.read(12)
        if path.suffix == ".mp4":
            return header[4:8] == b"ftyp"
        file.seek(-2, 2)
        return header.startswith(b"\xff\xd8\xff") and file.read() == b"\xff\xd9"


class ReuseIndex:
    def __init__(self, source):
        self.source = Path(source).resolve()
        if not self.source.is_dir():
            raise ValueError(f"Reuse directory does not exist: {self.source}")
        self.by_id = {}
        self.by_date = {}
        self.reused = set()
        self.invalid = 0
        id_file = self.source / "id"
        self.profile_id = id_file.read_text().strip() if id_file.is_file() else None
        if self.profile_id is not None and not self.profile_id.isdigit():
            raise ValueError("Reuse directory has an invalid Instagram profile id file.")
        # Original downloads live at the top level or in video/. Do not treat
        # sorted copies, training images, extracted frames or edits as originals.
        roots = [self.source]
        video = self.source / "video"
        if video.is_dir() and not video.is_symlink():
            roots.append(video)
        for root in roots:
            for file in sorted(root.iterdir()):
                identity = ID_NAME.fullmatch(file.name)
                dated = DATE_NAME.fullmatch(file.name) if root == self.source and self.profile_id else None
                if not identity and not dated:
                    continue
                if not intact_media(file):
                    self.invalid += 1
                    continue
                if identity:
                    key = (identity["owner"], identity["media"], identity["ext"])
                    self.by_id.setdefault(key, file)
                elif dated:
                    key = (self.profile_id, dated["date"], dated["slide"], dated["ext"])
                    self.by_date[key] = file

    def summary(self):
        return {"sourceDir": str(self.source), "profileId": self.profile_id,
                "idMatchedCandidates": len(self.by_id), "timestampCandidates": len(self.by_date),
                "invalidFiles": self.invalid, "reusedFiles": len(self.reused)}

    def stage_post(self, loader, post, target):
        owner = str(post.owner_id)
        timestamp = post.date_utc.strftime("%Y-%m-%d_%H-%M-%S_UTC")
        dirname = loader.dirname_pattern.format(target=target, profile=post.owner_username)
        base = Path(dirname) / loader.format_filename(post, target=target)
        if post.typename == "GraphSidecar":
            # Instaloader's public sidecar tuple omits media IDs. These are the
            # two representations used by the pinned version; no extra requests.
            videos = post.get_is_videos()
            node = post._node
            edges = node.get("edge_sidecar_to_children", {}).get("edges", [])
            if not edges and post._full_metadata_dict:
                edges = post._full_metadata_dict.get("edge_sidecar_to_children", {}).get("edges", [])
            iphone = node.get("iphone_struct", {}).get("carousel_media", [])
            media_ids = [str(edge.get("node", {}).get("id", "")) for edge in edges]
            if iphone:
                media_ids = [str(item.get("pk", "")) for item in iphone]
            items = [(media_ids[i] if i < len(media_ids) else "", str(i + 1), video)
                     for i, video in enumerate(videos)]
        else:
            items = [(str(post.mediaid), None, post.is_video)]
        for media_id, slide, video in items:
            for extension in (["jpg", "mp4"] if video else ["jpg"]):
                source = self.by_id.get((owner, media_id, extension)) or self.by_date.get(
                    (owner, timestamp, slide, extension))
                if source is None:
                    continue
                destination = Path(str(base) + (f"_{slide}" if slide else "") + f".{extension}")
                # Generated paths must remain inside this archive, even for a
                # tagged post owned by another account.
                destination.parent.resolve().relative_to(Path.cwd().resolve())
                if destination.exists():
                    if destination.is_symlink() and destination.resolve() == source:
                        self.reused.add(str(destination))
                    continue
                if destination.is_symlink():
                    raise ValueError(f"Archive contains a broken link: {destination}")
                destination.parent.mkdir(parents=True, exist_ok=True)
                destination.symlink_to(source)
                self.reused.add(str(destination))
