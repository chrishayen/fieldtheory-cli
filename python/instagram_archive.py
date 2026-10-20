"""Instaloader adapter. Receives browser cookies only over stdin, never saves a session."""
import contextlib
import json
import os
from pathlib import Path
import sys
from datetime import datetime, timezone
from urllib.parse import unquote

import instaloader
import instagram_profile
from instagram_reuse import ReuseIndex

VERSION = "4.15.3"
SECTIONS = ("profile", "posts", "reels", "tagged", "stories", "highlights")


class ArchiveDownloader(instaloader.Instaloader):
    """Download media with optional local reuse; retain only internal resume state."""
    def __init__(self, reuse=None, **options):
        super().__init__(
            download_pictures=True, download_videos=True, download_video_thumbnails=True,
            download_comments=False, download_geotags=False, save_metadata=False,
            post_metadata_txt_pattern="", storyitem_metadata_txt_pattern="",
            **options,
        )
        self.reuse = reuse

    def download_post(self, post, target):
        if self.reuse is not None:
            self.reuse.stage_post(self, post, target)
        return super().download_post(post, target)


def now():
    return datetime.now(timezone.utc).isoformat()


class RedactedLog:
    def __init__(self, stream, cookies):
        self.stream = stream
        self.secrets = sorted({v for value in cookies.values() for v in (value, unquote(value)) if v},
                              key=len, reverse=True)

    def clean(self, text):
        for secret in self.secrets:
            text = text.replace(secret, "[redacted]")
        return text

    def write(self, text):
        return self.stream.write(self.clean(text))

    def flush(self):
        self.stream.flush()


class Archive:
    """Durable section results; errors caught by Instaloader still mark a run partial."""
    def __init__(self, handle, output):
        self.reuse = None
        self.path = Path(output) / "manifest.json"
        self.previous = json.loads(self.path.read_text()) if self.path.exists() else None
        if self.previous and (self.previous.get("platform") != "instagram" or
                              self.previous.get("handle") != handle):
            raise ValueError("Output directory belongs to a different profile. Choose another --output directory.")
        self.data = {"schemaVersion": 1, "platform": "instagram", "handle": handle,
                     "profileUrl": f"https://www.instagram.com/{handle}/", "status": "running",
                     "startedAt": now(), "sections": {name: {"status": "pending"} for name in SECTIONS}}
        if self.previous and self.previous.get("profileId"):
            self.data["profileId"] = self.previous["profileId"]
        self.save()

    def save(self):
        if self.reuse is not None:
            self.data["reuse"] = self.reuse.summary()
        self.data["updatedAt"] = now()
        temporary = self.path.with_suffix(".json.tmp")
        with temporary.open("w", encoding="utf-8") as file:
            json.dump(self.data, file, indent=2)
            file.flush()
            os.fsync(file.fileno())
        temporary.replace(self.path)

    def section(self, name, loader, action, log):
        result = self.data["sections"][name]
        result["status"] = "running"
        self.save()
        print(f"Instagram: downloading {name}…", file=log, flush=True)
        errors_before = len(loader.context.error_log)
        try:
            action()
            errors = loader.context.error_log[errors_before:]
            result.update(status="partial" if errors else "complete",
                          errors=[log.clean(str(error)) for error in errors])
        except KeyboardInterrupt:
            result["status"] = "interrupted"
            raise
        except instaloader.AbortDownloadException as error:
            result.update(status="partial", errors=[log.clean(str(error))])
            raise
        except instaloader.InstaloaderException as error:
            result.update(status="partial", errors=[log.clean(str(error))])
            print(f"Instagram: {name} could not finish: {error}", file=log, flush=True)
        except KeyError as error:
            message = log.clean(f"Instagram {name} response is missing required field {error}.")
            result.update(status="failed", errors=[message])
            print(message + " Continuing with the remaining sections.", file=log, flush=True)
        except Exception as error:
            result.update(status="failed", errors=[log.clean(str(error))])
            raise
        finally:
            self.save()

    def finish(self, status=None):
        self.data["status"] = status or ("complete" if all(
            section["status"] in ("complete", "skipped") for section in self.data["sections"].values()
        ) else "partial")
        self.save()
        return self.data


def attach_session(loader, cookies):
    # Public API imports the browser session in memory. The numeric account ID is
    # only a temporary label until test_login verifies the actual logged-in user.
    loader.load_session(cookies["ds_user_id"], cookies)
    username = loader.test_login()
    if not username:
        raise instaloader.LoginRequiredException(
            "Instagram rejected the browser session. Open instagram.com in that browser, "
            "complete any login/checkpoint, and retry.")
    loader.context.username = username


def download_archive(request, log):
    output = Path.cwd()
    archive = Archive(request["handle"], output)
    if request.get("reuseFrom"):
        archive.reuse = ReuseIndex(request["reuseFrom"])
        archive.save()
        stats = archive.reuse.summary()
        print(f"Instagram: {stats['idMatchedCandidates'] + stats['timestampCandidates']} existing media files available for reuse.", file=log, flush=True)
    loader = ArchiveDownloader(
        reuse=archive.reuse,
        dirname_pattern="{target}", filename_pattern="{date_utc}_UTC_{mediaid}",
        max_connection_attempts=3, request_timeout=60, sanitize_paths=True,
        fatal_status_codes=[401, 403, 429],
    )
    try:
        archive.data["phase"] = "authenticating"
        archive.save()
        attach_session(loader, request["cookies"])
        archive.data["phase"] = "resolving_profile"
        archive.save()
        known_id = archive.previous.get("profileId") if archive.previous else None
        if archive.reuse and archive.reuse.profile_id:
            if known_id and known_id != archive.reuse.profile_id:
                raise ValueError("Reuse dataset belongs to a different Instagram profile.")
            known_id = archive.reuse.profile_id
        profile = instagram_profile.resolve_profile(loader.context, request["handle"], known_id)
        if archive.reuse and archive.reuse.profile_id not in (None, str(profile.userid)):
            raise ValueError("Reuse dataset belongs to a different Instagram profile.")
        if archive.previous and archive.previous.get("profileId") not in (None, str(profile.userid)):
            raise ValueError("This username now belongs to a different account. Choose another --output directory.")
        archive.data["profileId"] = str(profile.userid)
        if profile.is_private and not (profile.followed_by_viewer or
                                       profile.userid == int(request["cookies"]["ds_user_id"])):
            raise instaloader.PrivateProfileNotFollowedException(
                "Your browser session cannot view this private profile. Follow it in Instagram first.")

        def profile_image():
            if not request.get("skipProfileImages"):
                loader.download_profilepic(profile)

        actions = {
            "profile": profile_image,
            "posts": lambda: loader.posts_download_loop(profile.get_posts(), profile.username,
                                                        owner_profile=profile, possibly_pinned=3),
            "reels": lambda: loader.download_reels(profile),
            "tagged": lambda: loader.download_tagged(profile),
            "stories": lambda: loader.download_stories(userids=[profile.userid], filename_target=profile.username),
            "highlights": lambda: loader.download_highlights(profile),
        }
        for name, action in actions.items():
            archive.data["phase"] = name
            loader.dirname_pattern = name + "/{target}"
            archive.section(name, loader, action, log)
        return archive.finish()
    except KeyboardInterrupt:
        return archive.finish("interrupted")
    except instaloader.AbortDownloadException as error:
        phase = archive.data["phase"]
        archive.data["error"] = (f"Instagram stopped during {phase}: {log.clean(str(error))}. "
                                 "Existing media is retained.")
        if phase != "resolving_profile":
            archive.data["error"] += " Retry later using the same command."
        return archive.finish("partial")
    except Exception as error:
        archive.data["error"] = log.clean(str(error))
        return archive.finish("failed")
    finally:
        loader.close()


def main():
    if instaloader.__version__ != VERSION:
        print(f"Instaloader {VERSION} is required. Run ft install instagram.", file=sys.stderr)
        return 1
    if sys.argv[1:] == ["--check"]:
        return 0
    os.umask(0o077)
    request = json.load(sys.stdin)
    log = RedactedLog(sys.stderr, request["cookies"])
    with contextlib.redirect_stdout(log), contextlib.redirect_stderr(log):
        try:
            result = download_archive(request, log)
        except Exception as error:
            print(log.clean(str(error)), file=log)
            return 1
    print(json.dumps(result))
    return 0 if result["status"] == "complete" else 130 if result["status"] == "interrupted" else 1


if __name__ == "__main__":
    sys.exit(main())
