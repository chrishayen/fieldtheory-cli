# Contributing to Field Theory CLI

Field Theory CLI is MIT-licensed local-first software for bookmark sync, Library workflows, portable commands, and agent-facing knowledge tools.

## Local Setup

```bash
npm ci
npm run build
npm test
```

The Instagram subprocess tests need Python 3.9+ on PATH. To run the additional
archive tests against the pinned Instaloader library, create and activate a Python
virtual environment, then run:

```bash
python -m pip install -r python/requirements.txt
npm run test:instagram
```

Alternatively, use the Python executable reported by `ft install instagram --json`:
`<python-executable> -m unittest discover -s tests -p 'instagram_*_test.py'`.
These tests use synthetic cookies and mocked network responses; they do not read
your browser session or download real Instagram content.

Reddit archive tests require the pinned downloader dependencies in a Python 3.10+
virtual environment:

```bash
python -m pip install -r python/reddit-requirements.txt
npm run test:reddit
```

Alternatively, run `<python-executable> -m unittest discover -s tests -p 'reddit_*_test.py'`
with the interpreter reported by `ft install reddit --json`. These tests exercise
the actual gallery-dl extraction, pagination, downloads, and history with synthetic
Reddit responses. They do not contact Reddit or read your browser session.

## Contribution Terms

By submitting a PR, patch, or contribution, you certify that you have the right to contribute it and agree to license it under the MIT License.

No CLA is required. No `git commit -s` signoff is required by default.

Maintainers may ask for explicit signoff on larger, sensitive, or ambiguous contributions.

## Security

Do not include browser cookies, OAuth tokens, X session data, local bookmark databases, or private `~/.fieldtheory` content in issues, tests, fixtures, or screenshots.

Use `SECURITY.md` for suspected vulnerabilities or private data exposure.
