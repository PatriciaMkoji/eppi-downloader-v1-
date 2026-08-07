# EPPI Downloader

A production-grade Playwright automation that logs into EPPI Reviewer Web,
walks through a review's reference list, and downloads every attached PDF
— up to a configurable maximum (default 500) — with resume support,
retries, progress tracking, and structured logging.

## Contents

- [Installation](#installation)
- [Before your first run](#before-your-first-run)
- [Authentication](#authentication)
- [Running](#running)
- [Configuration](#configuration)
- [Changing the maximum number of downloads](#changing-the-maximum-number-of-downloads)
- [Resume support](#resume-support)
- [Folder structure](#folder-structure)
- [Logging](#logging)
- [Troubleshooting](#troubleshooting)
- [Adapting to your real EPPI markup](#adapting-to-your-real-eppi-markup)
- [Testing strategy](#testing-strategy)

## Installation

Requires Node.js 18+.

```bash
cd eppi-downloader
npm install
npx playwright install chromium   # downloads the Chromium browser binary
```

## Before your first run

1. Open `config.js` and replace the `EPPI_BASE_URL` placeholder with the
   URL your EPPI Reviewer review opens to — or set it as an environment
   variable instead:

   ```bash
   export EPPI_BASE_URL="https://your-eppi-review-url"
   ```

2. Compare `src/selectors.js` against your own Playwright Codegen
   recording of the EPPI workflow. Every EPPI-specific assumption
   (row structure, the "Go" button, the Documents section, the download
   control, login markers) lives in that single file — see
   [Adapting to your real EPPI markup](#adapting-to-your-real-eppi-markup).

## Authentication

Credentials are **never** hardcoded, stored, or logged.

- **First run:** the app opens a headed Chromium window and waits — with
  no timeout — for you to log in manually. Once it detects the reference
  list has loaded, it saves your session (cookies + local storage) to
  `auth/state.json` and continues.
- **Later runs:** the saved session is reused automatically
  (`USE_EXISTING_SESSION=true`). If it's expired, you'll be prompted to
  log in manually again, and the refreshed session is saved.
- `auth/state.json` is sensitive — it's excluded via `.gitignore` and
  should never be committed or shared.

To force a fresh login even if a saved session exists:

```bash
node index.js --fresh-login
```

To only perform login and exit (useful for pre-authenticating before a
long unattended run):

```bash
npm run login
# equivalent to: node index.js --login-only
```

## Running

```bash
npm start
```

Recommended first run — verify everything against a small batch before
committing to hundreds of downloads:

```bash
npm run test-run          # equivalent to: node index.js --max=5
```

### CLI flags

| Flag | Effect |
|---|---|
| `--max=N` | Override `MAX_DOWNLOADS` for this run |
| `--headless` / `--no-headless` | Override `HEADLESS` |
| `--resume` | Resume from `progress.json` instead of starting over |
| `--overwrite` | Override `OVERWRITE_EXISTING` (re-download files that already exist) |
| `--fresh-login` | Ignore any saved session and log in manually again |
| `--login-only` | Save/refresh the session and exit without downloading |
| `--base-url=URL` | Override `EPPI_BASE_URL` for this run |
| `--code-group="Name"` | The Codes-panel group name to tell you to select (used for on-screen messages only) |
| `--expected-count=N` | The total item count that confirms the right group is selected — **use this**, it's proven far more reliable than the group-name label itself, which frequently fails to render the name even when the filter is applied correctly |
| `--download-folder=PATH` | Override `DOWNLOAD_FOLDER` |
| `--log-folder=PATH` | Override `LOG_FOLDER` |
| `--timeout=MS` | Override `TIMEOUT` |
| `--retries=N` | Override `RETRIES` |

## Configuration

All settings live in `config.js` and can be overridden via environment
variable or CLI flag. Resolution order: **CLI flag > environment
variable > default in config.js**.

| Setting | Env var | Default | Meaning |
|---|---|---|---|
| `EPPI_BASE_URL` | `EPPI_BASE_URL` | placeholder — **must be set** | Where the review's reference list opens |
| `MAX_DOWNLOADS` | `EPPI_MAX_DOWNLOADS` | `500` | Stop after this many papers processed |
| `DOWNLOAD_FOLDER` | `EPPI_DOWNLOAD_FOLDER` | `./downloads` | Where PDFs are saved |
| `LOG_FOLDER` | `EPPI_LOG_FOLDER` | `./logs` | Where `download.log` and screenshots go |
| `HEADLESS` | `EPPI_HEADLESS` | `false` | Run Chromium headless (login is always headed) |
| `TIMEOUT` | `EPPI_TIMEOUT` | `30000` ms | Default Playwright action timeout |
| `RETRIES` | `EPPI_RETRIES` | `3` | Retry attempts per paper before marking it failed |
| `USE_EXISTING_SESSION` | `EPPI_USE_EXISTING_SESSION` | `true` | Reuse `auth/state.json` if present and valid |
| `SAVE_PROGRESS` | `EPPI_SAVE_PROGRESS` | `true` | Write `progress.json` as the run proceeds |
| `OVERWRITE_EXISTING` | `EPPI_OVERWRITE_EXISTING` | `false` | Re-download files that already exist on disk |

## Changing the maximum number of downloads

Either edit `MAX_DOWNLOADS` in `config.js`, set `EPPI_MAX_DOWNLOADS`, or
pass `--max=N` on the command line. If fewer references exist than the
maximum, the run stops naturally when it runs out of rows; if more exist,
it stops exactly at the maximum.

## Resume support

Progress is written to `progress.json` after every processed row (by
default):

```json
{
  "lastProcessedRow": 173,
  "successfulDownloads": 171,
  "failedDownloads": 2,
  "skippedExisting": 18,
  "noPdfAttached": 5,
  "totalRowsSeen": 176,
  "updatedAt": "2026-08-03T09:15:00.000Z"
}
```

If the app crashes or you stop it (`Ctrl+C` triggers a graceful shutdown
that flushes progress before exiting), rerun with:

```bash
node index.js --resume
```

It picks up at `lastProcessedRow + 1`. Without `--resume`, every run
starts fresh from row 0.

**Important:** resuming assumes the reference list's filter/sort order is
identical to the run that produced `progress.json` — since EPPI Reviewer
renders rows dynamically, changing filters or sort between runs will
change which paper is at a given row index.

## Folder structure

```
eppi-downloader/
├── auth/                # Saved Playwright session (state.json) — gitignored
├── downloads/           # Downloaded PDFs, named after the paper title
├── logs/
│   ├── download.log     # Timestamped log of every event
│   └── screenshots/     # Auto-captured on unrecoverable errors
├── src/
│   ├── auth.js          # Manual-login flow + storage state persistence
│   ├── downloader.js    # PDF detection + download capture
│   ├── logger.js        # File + console logging
│   ├── navigator.js     # Dynamic row discovery, list/detail navigation
│   ├── progress.js      # progress.json persistence, console progress banner
│   ├── retry.js         # Generic exponential-backoff retry wrapper
│   ├── selectors.js     # ALL EPPI-specific DOM assumptions — edit this first
│   └── utils.js         # Filename sanitization, time formatting, sleep
├── config.js             # All tunables — CLI flag > env var > default
├── index.js               # Entry point / orchestrator
├── playwright.config.js   # Optional config for @playwright/test smoke tests
└── progress.json          # Created at runtime (resume state)
```

## Logging

Every event is timestamped and written to `logs/download.log`, mirrored
to the console with colour-coded levels (INFO / SUCCESS / WARN / ERROR /
DEBUG). Passwords, cookies, and other credential material are never
logged — `auth.js` only ever logs the fact that login succeeded or
expired.

The console also prints a progress block after each paper:

```
==================================
Current:    Understanding Digital Finance
Status:     Downloaded
Downloaded: 145
Remaining:  355
Failed:     2
Skipped:    18
No PDF:     5
Progress:   29%
Elapsed:    12:34
ETA:        30:42
==================================
```

## Troubleshooting

**"EPPI_BASE_URL is still the placeholder value"**
Set it in `config.js` or via the `EPPI_BASE_URL` environment variable.

**Login never completes / hangs on "Opening browser..."**
The app waits indefinitely for `selectors.loggedInMarker` to become
visible. If your EPPI build's post-login page doesn't match that
selector, update it in `src/selectors.js`.

**Rows aren't found / "No more rows available" immediately**
Your build's markup for the reference list doesn't match
`selectors.referenceRows`. Re-record with Playwright Codegen and update
`src/selectors.js` accordingly — nothing else needs to change.

**Downloads fail with "No download event or viewer popup detected"**
Chromium either didn't recognize the click as a download trigger, or the
viewer popup selector doesn't match. Check `logs/screenshots/` for a
capture at the moment of failure, and adjust
`selectors.downloadControl` / `selectors.pdfViewerDownloadButton`.

**A paper keeps failing after all retries**
It's logged as `failed` in `progress.json` and the run continues — it
will not retry automatically on a later `--resume` run unless you first
delete `progress.json` or manually rewind `lastProcessedRow`.

## Adapting to your real EPPI markup

`src/selectors.js` is the only file written from assumptions rather than
your actual account (EPPI Reviewer wasn't accessible while building
this). Each function there is documented with the assumption it makes.
To adapt it:

1. Run `npx playwright codegen <your-eppi-url>` (you mentioned you've
   already done this) and compare the generated locators against what's
   in `selectors.js`.
2. Update only the relevant function — every caller uses
   `getByRole`/`getByText`-style locators, never raw CSS, so most fixes
   are a one-line change to a role or name pattern.
3. Re-run `npm run test-run` (`--max=5`) to confirm.

## Testing strategy

1. `npm run test-run` (`--max=5`) — confirms login, row discovery,
   detail navigation, and download capture all work end to end on a
   handful of papers.
2. `node index.js --max=20` — confirms behaviour holds over more
   iterations (memory, popup handling, filename collisions).
3. `node index.js --max=100` — confirms retry/backoff and progress
   persistence behave correctly under longer runs; try killing it
   mid-run with `Ctrl+C` and resuming with `--resume`.
4. `node index.js` (full 500) — the real run, once 1–3 are clean.
