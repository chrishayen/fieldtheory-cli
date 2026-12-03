"""Configure a single gallery-dl invocation; credentials arrive only over stdin."""

import json
import sys


def build_config(request):
    reddit = {
        "api": "rest",
        "cookies": request["cookies"],
        # Cookies alone still hit Reddit's network-security block with the
        # default HTTP client. Match the browser's headers and TLS ciphers.
        "browser": request["browser"],
        "comments": 0,
        "morecomments": False,
        "selftext": False,
        "recursion": 0,
        "previews": False,
        "videos": "ytdl",
        "limit": 100,
        "sleep-request": request["delayMs"] / 1000,
        "filename": "{id}_{num:03}_{filename}.{extension}",
        "directory": [],
        "parent-directory": True,
        "parent-metadata": "_reddit",
        "parent-session": False,
    }
    if request.get("limit") is not None:
        reddit["post-range"] = f"1-{request['limit']}"
    return {
        "extractor": {
            "base-directory": request["outputDir"],
            "archive": request["archivePath"],
            "archive-event": ["file"],
            "skip": True,
            "cookies-update": False,
            "input": False,
            "retries": 3,
            "timeout": 30,
            "reddit": reddit,
        },
        "downloader": {
            "ytdl": {
                "module": "yt_dlp",
                "forward-cookies": True,
                "raw-options": {"noplaylist": True},
            },
        },
        "cache": {"file": ":memory:"},
        "output": {"mode": "terminal", "progress": False},
    }


def main():
    import gallery_dl
    from gallery_dl import config

    request = json.load(sys.stdin)
    # No user gallery-dl configuration, authentication cache, or postprocessors.
    config.clear()
    for key, value in build_config(request).items():
        config.set((), key, value)
    sys.argv = ["gallery-dl", "--config-ignore", "--no-input", "--no-colors", request["listingUrl"]]
    return gallery_dl.main()


if __name__ == "__main__":
    sys.exit(main())
