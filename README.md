# Field Theory CLI

Sync and store bookmarks locally, manage Field Theory Library and command workflows, and make local context available to Claude Code, Codex, or any agent with shell access.

Free and open source. Designed for Mac.

Field Theory CLI also acts as the command-line companion to the Field Theory Mac app: it knows the local `~/.fieldtheory` paths, can open Library pages in the packaged app, installs agent skills, and can download packaged app releases from the release feed.

## Repository Family

Field Theory is split across sibling repositories:

- [`afar1/fieldtheory`](https://github.com/afar1/fieldtheory): Field Theory Mac app source.
- [`afar1/fieldtheory-cli`](https://github.com/afar1/fieldtheory-cli): this CLI, licensed under MIT.
- [`afar1/fieldtheory-plugin`](https://github.com/afar1/fieldtheory-plugin): Field Theory Codex plugin and skills.
- [`afar1/field-releases`](https://github.com/afar1/field-releases): packaged Mac app release artifacts and updater metadata.

Use the app source repo for Mac app issues, this repo for CLI issues, the plugin repo for agent-plugin issues, and the release feed only for installer, download, update-feed, or release-artifact problems.

## Install

```bash
npm install -g fieldtheory
```

Requires Node.js 20+. A Chrome-family browser or Firefox is recommended for session sync; OAuth is available for all platforms.

## Quick start

```bash
# 1. Sync your bookmarks (needs a supported browser logged into X)
ft sync

# 2. Search them
ft search "distributed systems"

# 3. Explore
ft viz
ft categories
ft stats
```

On first run, `ft sync` extracts your X session from your browser and downloads your bookmarks into `~/.fieldtheory/bookmarks/`.

Bookmark media uses the date and time you added the bookmark. Sync decodes X's bookmark
ordering key, writes that time into image/video date metadata and filesystem modification
times, and repairs already downloaded files without downloading them again. ExifTool must
be installed and available on `PATH`. Unknown dates remain unknown; tweet publication and
download times are never substituted for a missing bookmark date. Shared author avatars
are excluded from date stamping and person recognition.

Media is saved under `media/YYYY-MM-DD/` using the bookmark's local calendar date.
Files without a reliable bookmark date use `media/undated/`; shared author avatars use
their download date. Sync refreshes manifest paths for files moved into date folders
and downloads genuinely missing files again.

Sync detects faces locally with SCRFD and extracts ArcFace embeddings using CUDA ONNX
Runtime. Recognition covers bookmark, X-profile, and Instagram archives using
the same scanner as the gallery, including existing shared-file links. Setup requires
Python 3.11+ and NVIDIA CUDA 13 with cuDNN 9; models and dependencies are installed into
an isolated environment. Images, features, and name matching stay local.

Person names are suggestions from literal caption text and explicitly registered aliases.
Posting accounts are not treated as the pictured person. Conflicting caption names clear
the group's suggested name; multi-person files cannot supply naming evidence. Ambiguous
matches stay unassigned instead of creating another group on every encounter. Videos are
sampled at three points. Review individual images before using them as training data.
Reddit media remains browsable but is excluded from recognition, person groups, and
person dataset reviews and exports.

The existing `get-bookmarks` zsh alias runs `sync` and includes these stages automatically.
The first recognition pass can take longer; later runs reuse indexed files and names.

```bash
ft install people              # Set up the verified SCRFD/ArcFace CUDA runtime
ft people --workers 4           # Index eligible archives, excluding Reddit, without contacting X
ft people --rebuild --workers 4 # Back up the face index and rebuild using the current model
ft people --limit 100           # Limit new/changed files in the recognition pass
ft people alias --name "Mio Imada" --aliases "imada mio" "今田美桜"
ft sync --no-people             # Download and date media, skipping recognition
```

`ft people` indexes faces; bookmark date repair runs during sync. `FT_PEOPLE_PYTHON`
selects a Python executable containing the required OpenCV/CUDA runtime. The face index,
curation decisions, and isolated runtime live under the bookmark data directory. Older
face indexes must be explicitly rebuilt; saved image approvals and corrections are kept
separately and survive a rebuild. InsightFace model weights have their own research-use
license; see the [official model zoo](https://github.com/deepinsight/insightface/tree/master/model_zoo).

The recognition worker keeps embeddings in `bookmark-people.json` and publishes a
compact `people-catalog.json` for the gallery. Gallery reads never load face embeddings;
large archives can exceed JavaScript's single-string limit without breaking browsing.

## Commands

### Sync

| Command | Description |
|---------|-------------|
| `ft sync` | Download and sync bookmarks, then fetch any missing media (photos, video posters, capped videos). No API required. |
| `ft sync --no-media` | Sync bookmarks only; skip the media download pass |
| `ft sync --skip-profile-images` | Sync bookmarks and post media but skip author profile images |
| `ft sync --rebuild` | Full re-crawl of all bookmarks |
| `ft sync --continue` | Resume a paused or interrupted sync from the saved cursor |
| `ft sync --gaps` | Backfill quoted tweets, expand truncated/X Article text, enrich linked articles, and fill any media gaps |
| `ft sync --folders` | Also sync X bookmark folder tags (read-only mirror of X state) |
| `ft sync --folder <name>` | Sync a single folder by name (exact or unambiguous prefix) |
| `ft sync --classify` | Sync then classify new bookmarks with LLM |
| `ft sync --api` | Sync via OAuth API (cross-platform) |
| `ft auth` | Set up OAuth for API-based sync (optional) |

### Search and browse

| Command | Description |
|---------|-------------|
| `ft search <query>` | Full-text search with BM25 ranking |
| `ft list` | Filter by author, date, category, domain, or folder |
| `ft list --folder <name>` | Show bookmarks in an X bookmark folder |
| `ft show <id>` | Show one bookmark in detail |
| `ft sample <category>` | Random sample from a category |
| `ft stats` | Top authors, languages, date range |
| `ft viz` | Terminal dashboard with sparklines, categories, and domains |
| `ft categories` | Show category distribution |
| `ft domains` | Subject domain distribution |
| `ft folders` | Show X bookmark folder distribution (requires `ft sync --folders` first) |

### Classification

| Command | Description |
|---------|-------------|
| `ft classify` | Classify by category and domain using LLM |
| `ft classify --regex` | Classify by category using simple regex |
| `ft classify-domains` | Classify by subject domain only (LLM) |
| `ft classify --engine <name>` | Override the LLM engine for one run (also works on `ft sync --classify` and `ft classify-domains`) |
| `ft model` | View or change the default LLM engine |

### Knowledge base

| Command | Description |
|---------|-------------|
| `ft md` | Export bookmarks as individual markdown files, including enriched article text |
| `ft md --changed` | Re-export only markdown files whose source bookmark data changed |
| `ft wiki` | Compile a Karpathy-style interlinked knowledge base |
| `ft ask <question>` | Ask questions against the knowledge base |
| `ft ask <question> --save` | Ask and save the answer as a concept page |
| `ft lint` | Health-check the wiki for broken links and missing pages |
| `ft lint --fix` | Auto-fix fixable wiki issues |

### Possibility runs

| Command | Description |
|---------|-------------|
| `ft seeds search "<query>" --create` | Save a bookmark-grounded seed |
| `ft repos add <path>` | Add a repo to the default repo set |
| `ft possible` | Interactive seed + repo + frame wizard |
| `ft possible run --defaults` | Re-run with the most-recently-used seed and saved repos |
| `ft possible run --background` | Start a run as a background job |
| `ft possible prompt <node-id>` | Print the goal prompt for one plotted node |
| `ft possible nightly install` | Install a nightly Possible run on macOS |

### Field Theory app companion

| Command | Description |
|---------|-------------|
| `ft paths --json` | Show canonical bookmarks, Library, Commands, and compatibility paths |
| `ft status --json` | Show bookmark/classification status plus Field Theory paths |
| `ft library search <query>` | Search local Field Theory Library markdown |
| `ft library show <path>` | Print a Library page and its version metadata with `--json` |
| `ft library create <path> --stdin` | Create a new Library page under `~/.fieldtheory/library` |
| `ft library update <path> --stdin --expected-sha256 <hash>` | Replace a Library page with conflict protection |
| `ft library delete <path>` | Move a Library page to Trash; the Mac app owns remote sync tombstones |
| `ft library open <path>` | Open a Library page in the Field Theory Mac app |
| `ft commands list` | List portable commands under `~/.fieldtheory/commands` |
| `ft commands new <name>` | Create a reusable portable command |
| `ft commands validate [name]` | Check command shape and guardrails |
| `ft install app` | Download and install the latest Field Theory Mac app from `afar1/field-releases` |

`ft library open` targets the packaged Field Theory app by bundle id (`com.fieldtheory.app`) instead of trusting the system-wide `fieldtheory://` handler. That avoids accidentally opening a generic Electron development app when another checkout registered the same URL scheme.

For local Field Theory app development, point the CLI at the dev checkout:

```bash
export FT_APP_DEV_DIR=/Users/you/dev/fieldtheory/mac-app
ft library open notes/example.md
```

Packaged variants can override the bundle id with `FT_APP_BUNDLE_ID`. Advanced development launchers can set `FT_APP_OPEN_COMMAND` to an executable that receives the deep-link URL as its first argument.

### Agent integration

| Command | Description |
|---------|-------------|
| `ft skill install` | Install `/fieldtheory` skill for Claude Code and Codex |
| `ft skill show` | Print skill content to stdout |
| `ft skill uninstall` | Remove installed skill files |

### Utilities

| Command | Description |
|---------|-------------|
| `ft index` | Rebuild search index from JSONL cache (preserves classifications) |
| `ft fetch-media` | Backfill/download X media assets for existing bookmarks (default: all pending bookmarks) |
| `ft fetch-media <profile-media-url>` | Download every photo from an X profile media timeline at original resolution, with a resumable per-profile manifest |
| `ft fetch-media <instagram-profile-url>` | Download accessible Instagram photos and videos from posts, reels, stories, highlights, tagged posts, and profile pictures using your browser session |
| `ft fetch-media <subreddit-url>` | Download images, galleries, GIFs, and videos from a subreddit; also accepts `r/name` |
| `ft fetch-media --skip-profile-images` | Download post media without author profile images |
| `ft status` | Show sync/classification status and data location |
| `ft path` | Print data directory path |

### Web asset browser (proof of concept)

Run `ft assets` to browse downloaded media in a dark web gallery. It includes bookmark,
X profile, Instagram, and subreddit downloads, with filename search, source/collection
filters, image previews, video/audio playback, and original-file downloads. Bookmark
media also supports person-name search, an **All people** filter, and **Person A–Z**
sorting. Date sorting and the preview's **Bookmarked** field use the bookmark-added
timestamp. Files without a known bookmark date sort last.

Matching person names appear once in a global people list across sources. Selecting a
person includes every face group with that name; source and collection filters narrow
the matching files. Unnamed face groups remain separate until a name is available.

The **Training dataset** panel lets you combine alternate names, approve or exclude
individual images, and correct a wrong person by entering the right name before approval.
**Unassigned / needs review** exposes files without a named match. Use the review filter
to revisit approved, unreviewed, or excluded files. An optional per-image description is
saved with the approval and appended to your training trigger when exported.

Face-match suggestions and caption-only candidates have separate review views. A caption
mention can surface a saved photo even when a face was not detected or matched; it is
explicitly marked as unconfirmed and never counts as an approved training image.

**Export approved images** writes full-resolution JPG/PNG/WEBP originals, matching `.txt`
captions, and a `provenance.jsonl` manifest. Exact duplicate files are removed; unreviewed
and excluded images are never exported. Images changed after approval require another
review, and an existing dataset directory is never overwritten. Gallery exports stay in
`~/.fieldtheory/bookmarks/datasets/`; nothing is automatically copied into a training
application's folders. The CLI can use another directory only when explicitly requested:

```bash
ft people export --person "Mio Imada" --trigger mioimada --output /path/to/new/dataset
```

```bash
ft assets
ft assets --port 8080 --root /path/to/custom-downloads /another/media-folder
ft assets --host 127.0.0.1
```

The server listens on `0.0.0.0:4318` by default and prints access links for this machine's
network addresses. Open one from another device on the same network or VPN; keep the
terminal running. The key in the link signs you in automatically, or enter the printed
access key on the sign-in screen. Set `FT_ASSET_TOKEN` to keep the same key across restarts;
otherwise each launch generates a new one. For public internet access, put the server
behind an HTTPS reverse proxy; the built-in server uses HTTP.

Use **Refresh library** after downloads finish. `--root` adds custom output folders to the
standard archive locations; `FT_DATA_DIR` is respected. Only supported image, video,
and audio files are served, never cookie/session files or download manifests. Reused
Instagram media file symlinks are included; directory symlinks are skipped. Reviews are
saved separately from media; exports create copies. The browser streams originals
directly, so large images can load slowly on remote connections and playback depends
on the browser's codec support.

### Subreddit media downloads

Install the Reddit downloader once (Python 3.10+ with `venv` and `pip`), and install `ffmpeg` on your system for video/audio merging:

```bash
ft install reddit
ft fetch-media r/EarthPorn --browser chrome --limit 100
ft fetch-media https://www.reddit.com/r/aww/ --browser chrome --output ./reddit-archive
ft fetch-media 'https://www.reddit.com/r/pics/top/?t=month' --browser firefox --limit 50 --json
ft fetch-media r/pics --browser firefox
```

Subreddit names and root URLs select the newest posts. URLs can select `/new`, `/hot`, `/top`, `/rising`, or `/controversial`; top and controversial listings accept `t=hour|day|week|month|year|all`. `--limit` bounds the number of posts processed, including text-only posts, and keeps all slides from each selected gallery. Without a limit, the downloader follows the listing until Reddit stops returning posts. Reddit listings expose a limited history, so this does not guarantee a complete historical archive of a subreddit.

Downloads include Reddit-hosted photos, gallery slides, GIFs, native videos with audio where available, crossposted media, and linked media supported by [gallery-dl](https://gdl-org.github.io/docs/supportedsites.html). Native video extraction and merging use yt-dlp and ffmpeg. Unsupported links and text-only posts are skipped. Comments and links in post bodies are not crawled. Failed external media is not replaced with a preview thumbnail.

Open the subreddit in your browser first, sign in if needed, then select that browser with `--browser`. The existing `--chrome-user-data-dir`, `--chrome-profile-directory`, and `--firefox-profile-dir` options select a browser profile. `FT_BROWSER`, `FT_CHROME_USER_DATA_DIR`, and `FT_CHROME_PROFILE_DIRECTORY` also select a session using the CLI's shared browser settings. Reddit requests use gallery-dl's matching Chrome or Firefox headers and TLS ciphers; Chromium-based browsers use the Chrome request profile. Reddit cookies, including its `loid` browser-visit cookie, travel to the downloader over an in-memory pipe, stay scoped to Reddit, and are not saved in the archive.

Without a browser/profile selection, requests use the Chrome request profile without cookies and Reddit may return **"You've been blocked by network security."** The CLI reports whether browser cookies were sent and records `failureReason: "reddit-network-block"` in the result. If no cookies were sent, repeat the command with `--browser chrome` or `--browser firefox`. If cookies were sent, verify that the subreddit loads in that exact browser profile, then retry once to read fresh cookies. Reddit may still restrict automated access from a session or network. Reinstalling the downloader or repeatedly retrying the same request does not refresh browser cookies.

Media is stored under `~/.fieldtheory/bookmarks/subreddit-media/<name>/`, or `FT_DATA_DIR/subreddit-media/<name>/`, unless `--output` is supplied. Each output directory belongs to one subreddit. `downloads.sqlite3` records successfully downloaded assets; repeat the command to check the listing again, skip saved assets, and retry failures. Keep this history file with its media: manually deleting media does not remove its download-history entries. Partial transfer files are retained for the downloader to resume where supported.

`manifest.json` records the latest run's source, paths, and status. `complete` means the exposed listing finished; a run with `--limit` reports `limited`. Failures report `partial` with exit code 1; Ctrl-C reports `interrupted` with exit code 130. `--json` keeps the result on stdout and progress on stderr. A forced shutdown may leave `.reddit-downloading` in the output directory; remove it only after confirming that no downloader is still running.

Reddit supports `--delay-ms` (default 600), but rejects `--max-bytes`, `--max-pages`, `--retry-failed`, `--cookies`, `--reuse-from`, and `--skip-profile-images`. There is no per-file size cap. `ft install reddit --python /path/to/python` chooses the setup interpreter. Setup installs pinned gallery-dl and yt-dlp versions under `FT_DATA_DIR/tools/reddit`; to use another environment, install `python/reddit-requirements.txt` there and set `FT_REDDIT_PYTHON` to its Python executable.

### Instagram profile archives

Install the Instagram downloader once (requires Python 3.9+ with `venv` and `pip`):

```bash
ft install instagram
```

Log into Instagram in your browser, then pass a profile URL:

```bash
ft fetch-media https://www.instagram.com/username/ --browser chrome
ft fetch-media https://www.instagram.com/username/ --browser firefox
ft fetch-media https://www.instagram.com/username/ --browser chrome --chrome-profile-directory "Profile 1" --output ./instagram-archive
ft fetch-media https://www.instagram.com/username/ --browser chrome --reuse-from /path/to/existing-dataset
```

The CLI reads your existing Instagram session using the same Chromium/Firefox cookie readers as X, including Linux Safe Storage/KWallet support. It passes cookies to [Instaloader](https://instaloader.github.io/) over an in-memory pipe. There is no password login or saved Instagram session file. Use `--chrome-user-data-dir` or `--firefox-profile-dir` to select a custom browser location. Bare `@handles` continue to select X; Instagram requires a profile URL.

The archive includes all carousel slides, photos, videos and thumbnails, reels, current stories, highlights and their covers, tagged posts, and the profile picture. Profile videos, including older videos originally published as IGTV, are collected through posts and reels. Downloads save media only: comment and geotag requests are disabled, and captions and profile/post/story metadata are not exported. It can only retrieve content your session can access; expired stories, deleted posts, and inaccessible private content cannot be recovered.

By default, archives are stored under `~/.fieldtheory/bookmarks/profile-media/instagram/<username>/`, or under `FT_DATA_DIR/profile-media/instagram/<username>/` when overridden. `--output` selects a different archive directory. Each archive has a `manifest.json` reporting completion or failure for profile pictures, posts, reels, tagged posts, stories, and highlights. If a response is missing a required field, that section is marked failed and the remaining sections continue; the overall result is partial. Explicit authentication/rate-limit aborts, cancellation, and filesystem errors stop the run. `--json` prints the result on stdout; progress goes to stderr. Partial/failed downloads exit with code 1 and interruptions with code 130 when handled gracefully.

Run the same command again to update or resume. Existing media is reused, and the downloader keeps its internal manifest and iteration checkpoints for supported feeds. Previously saved metadata files are left untouched. An incomplete section is reported as partial, so a login challenge or rate limit is not mistaken for a complete archive. Instagram downloads have no size or page cap; the X-specific `--max-bytes`, `--max-pages`, `--delay-ms`, `--cookies`, and `--retry-failed` options and bookmark `--limit` are rejected. `--skip-profile-images` skips the account's profile picture.

`--reuse-from` scans original JPG/MP4 downloads in the source directory and its immediate `video/` directory. It recognizes `<username>_<timestamp>_<media-id>_<owner-id>` filenames and Instaloader's UTC timestamp filenames when the dataset has a numeric `id` file. Matching uses the post owner and each carousel slide's media ID, or its timestamp and slide number. Files with invalid media signatures, edited filenames, sorted copies, and extracted frames are excluded. Matches become symbolic links in the new archive, leaving the source files unchanged and avoiding another download or full copy. Keep the source dataset mounted at the same path; symbolic-link support is required. Instagram still needs to provide post listings and media URLs to locate files, so reuse cannot remove a server rate limit.

For a new profile, the downloader searches Instagram for an exact username match, then verifies the account ID against fresh profile information. Similar usernames and conflicting IDs are rejected. A missing search result is reported as a lookup failure; it does not establish that the account does not exist. The verified ID is retained in the internal manifest, and subsequent runs or reuse datasets with an account ID bypass search. This lookup avoids the `web_profile_info` endpoint, which can return HTTP 429 even on a first request. Rate-limit errors identify the exact failed phase and server response.

Setup installs the pinned Instaloader version into an isolated environment under `FT_DATA_DIR/tools/instagram`. To choose Python, use `ft install instagram --python /path/to/python`. To use an existing environment instead, install `python/requirements.txt` there and set `FT_INSTAGRAM_PYTHON` to its Python executable.

## Agent integration

Install the `/fieldtheory` skill so your agent automatically searches your bookmarks when relevant:

```bash
ft skill install     # Auto-detects Claude Code and Codex
```

Then ask your agent:

> "What have I bookmarked about cancer research in the last three years and how has it progressed?"

> "I bookmarked a number of new open source AI memory tools. Pick the best one and figure out how to incorporate it in this repo."

> "Your goal is to look at AI agent bookmarks and come up with a roadmap plotted in the grid of what I should do next across the Field Theory CLI and Mac app projects."

> "Every day please sync any new X bookmarks using the Field Theory CLI."

Works with Claude Code, Codex, or any agent with shell access.

## Scheduling

Sync with cron:

```bash
# Sync every morning at 7am
0 7 * * * ft sync

# Sync and classify every morning
0 7 * * * ft sync --classify
```

Run Possible every night on macOS with LaunchAgent:

```bash
ft seeds search "agents" --days 90 --limit 8 --frame leverage-specificity --create
ft repos add ~/dev/fieldtheory
ft repos add ~/dev/fieldtheory-cli

ft possible nightly install --time 02:00 --defaults --model opus --effort medium --nodes 5
ft possible nightly show
```

Nightly schedules are stored under `~/.fieldtheory/ideas/nightly/`. Each tick starts a normal background job under `~/.fieldtheory/ideas/jobs/`, using your local logged-in CLI sessions and the current `PATH` captured in the LaunchAgent plist.

`ft` respects standard proxy environment variables for network requests: `HTTPS_PROXY`, `HTTP_PROXY`, `ALL_PROXY`, and `NO_PROXY`.

## Data

Data is stored locally under `~/.fieldtheory/`:

```
~/.fieldtheory/bookmarks/
  bookmarks.jsonl         # raw bookmark cache (one per line)
  bookmarks.db            # SQLite FTS5 search index
  bookmarks-meta.json     # sync metadata
  oauth-token.json        # OAuth token (if using API mode, chmod 600)

~/.fieldtheory/library/
  index.md                # markdown knowledge base (ft wiki / ft md)

~/.fieldtheory/commands/
  *.md                    # portable commands used by Field Theory and agents

~/.fieldtheory/ideas/
  seeds/runs/nodes/       # Possible seeds, runs, and node prompt artifacts
  batches/jobs/nightly/   # Multi-repo batches, background jobs, and schedules
```

Override locations with `FT_DATA_DIR`, `FT_LIBRARY_DIR`, and `FT_COMMANDS_DIR`:

```bash
export FT_DATA_DIR=/path/to/custom/dir
export FT_LIBRARY_DIR=/path/to/custom/library
export FT_COMMANDS_DIR=/path/to/custom/commands
```

To remove bookmark and Library data: `rm -rf ~/.fieldtheory/bookmarks ~/.fieldtheory/library`

## Field Theory Repos

The CLI is one piece of the Field Theory repo family.

- [`afar1/fieldtheory`](https://github.com/afar1/fieldtheory): Field Theory Mac app source, licensed under AGPL-3.0-or-later.
- [`afar1/fieldtheory-cli`](https://github.com/afar1/fieldtheory-cli): this CLI, licensed under MIT.
- [`afar1/fieldtheory-plugin`](https://github.com/afar1/fieldtheory-plugin): Field Theory Codex plugin and skills, licensed under MIT.
- [`afar1/field-releases`](https://github.com/afar1/field-releases): packaged Mac app release artifacts and updater metadata only.

File app-source issues in the app source repo. Keep binary installer, updater, and release-feed issues out of this CLI repo unless the bug is caused by `ft install app` or CLI launch behavior.

## Categories

| Category | What it catches |
|----------|----------------|
| **tool** | GitHub repos, CLI tools, npm packages, open-source projects |
| **security** | CVEs, vulnerabilities, exploits, supply chain |
| **technique** | Tutorials, demos, code patterns, "how I built X" |
| **launch** | Product launches, announcements, "just shipped" |
| **research** | ArXiv papers, studies, academic findings |
| **opinion** | Takes, analysis, commentary, threads |
| **commerce** | Products, shopping, physical goods |

Use `ft classify` for LLM-powered classification that catches what regex misses.

## Windows Notes

In PowerShell, use `fieldtheory` or `ft.cmd` instead of `ft` because `ft` is already a built-in alias for `Format-Table`.

If browser session sync cannot find the right profile, pass the browser and profile explicitly:

```powershell
fieldtheory sync --browser chrome --chrome-profile-directory "Default"
fieldtheory sync --browser edge --chrome-profile-directory "Default"
```

For Firefox, if profile detection misses the profile, pass the profile directory explicitly with `--firefox-profile-dir`.

If cookie extraction still fails, close the browser completely and retry. As a last resort, pass cookies manually:

```powershell
fieldtheory sync --cookies <ct0> <auth_token>
```

Treat `ct0` and `auth_token` like passwords. Do not paste them into logs, issues, or chat.

## Platform support

| Feature | macOS | Linux | Windows |
|---------|-------|-------|---------|
| Session sync (`ft sync`) | Chrome, Chromium, Brave, Edge, Helium, Comet, Dia, Firefox | Chrome, Chromium, Brave, Edge, Firefox | Chrome, Chromium, Brave, Edge, Firefox |
| OAuth API sync (`ft sync --api`) | Yes | Yes | Yes |
| Search, list, classify, viz, wiki | Yes | Yes | Yes |

Session sync extracts cookies from your browser's local database. Use `ft sync --browser <name>` to pick a browser. On Windows, Firefox requires Node.js 22.5+ or `sqlite3` on PATH. For unsupported browsers or platforms, use `ft auth` + `ft sync --api`.

## Security

**Your data stays local.** No telemetry or analytics. Bookmark sync contacts X; Instagram archives contact Instagram and its media servers; subreddit downloads contact Reddit and linked media hosts. `ft install instagram` and `ft install reddit` download their dependencies from the configured Python package index.

**Chrome session sync** reads cookies from Chrome's local database, uses them for the sync request, and discards them. Cookies are never stored separately.

**Instagram profile downloads** import the selected browser's Instagram cookies in memory and never write those credentials into the archive or a separate session file.

**OAuth tokens** are stored with `chmod 600` (owner-only). Treat `~/.fieldtheory/bookmarks/oauth-token.json` like a password.

**The default sync uses X's internal GraphQL API**, the same API that x.com uses in your browser. For the official v2 API, use `ft auth` + `ft sync --api`.

Do not open a public issue for suspected vulnerabilities, exposed credentials, auth bypasses, token-handling bugs, or private data exposure. Use the private maintainer contact in `SECURITY.md`.

## Contributing

By submitting a PR, patch, or contribution, you certify that you have the right to contribute it and agree to license it under the MIT License.

No CLA is required. Maintainers may ask for explicit signoff on larger, sensitive, or ambiguous contributions.

## License

MIT — [fieldtheory.dev/cli](https://fieldtheory.dev/cli)

## Star History

<a href="https://www.star-history.com/?repos=afar1%2Ffieldtheory-cli&type=date&legend=top-left">
 <picture>
   <source media="(prefers-color-scheme: dark)" srcset="https://api.star-history.com/chart?repos=afar1/fieldtheory-cli&type=date&theme=dark&legend=top-left" />
   <source media="(prefers-color-scheme: light)" srcset="https://api.star-history.com/chart?repos=afar1/fieldtheory-cli&type=date&legend=top-left" />
   <img alt="Star History Chart" src="https://api.star-history.com/chart?repos=afar1/fieldtheory-cli&type=date&legend=top-left" />
 </picture>
</a>
