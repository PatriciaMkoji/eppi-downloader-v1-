'use strict';

/**
 * config.js
 * ---------------------------------------------------------------------------
 * Single source of truth for every tunable value in the application.
 *
 * Resolution order (highest priority wins):
 *   1. CLI flags            (--max=50, --headless, --resume, --overwrite ...)
 *   2. Environment variables (EPPI_MAX_DOWNLOADS, EPPI_HEADLESS, ...)
 *   3. Defaults defined below
 *
 * No other module should hardcode a timeout, retry count, path, or flag.
 * If you need a new tunable, add it here first.
 * ---------------------------------------------------------------------------
 */

const path = require('path');

const DEFAULTS = {
  // --- Target -----------------------------------------------------------
  // The URL EPPI Reviewer Web opens to (your project's review/reference
  // list screen). This is account/review-specific, so it is deliberately
  // NOT guessed — set it via EPPI_BASE_URL or edit the default below.
  EPPI_BASE_URL: process.env.EPPI_BASE_URL || 'https://eppi.ioe.ac.uk/eppireviewer-web/Main',

  // Optional: the exact Codes-panel group name the reference list should
  // be filtered to (e.g. "EGM papers version 6"). Used only for the
  // messages shown while waiting — see EXPECTED_REFERENCE_COUNT below
  // for what actually confirms the selection.
  CODE_GROUP_NAME: '',

  // Optional: the exact total item count the reference list should show
  // once correctly filtered (e.g. 272 for "EGM papers version 6").
  // CONFIRMED more reliable than matching the group-name text: a real
  // run showed the "Showing <name>." label failing to populate with the
  // name at all, while the "Showing 100 items of <total>" count tracked
  // the actual filter correctly every time. If set, this is what's
  // actually checked; CODE_GROUP_NAME becomes just a label for the
  // messages telling you what to select.
  EXPECTED_REFERENCE_COUNT: '',

  // Optional: the exact total item count that group should show (e.g.
  // 272). A real run showed the descriptive "Showing <name>." label can
  // disappear after pagination interactions even though the filter is
  // still correctly applied, leaving only a "Showing N items of N"
  // counter — which doesn't mention the group name at all. Set this and
  // a "Showing <count> items of <count>" match counts as confirmation
  // too, alongside (not instead of) the name check.
  CODE_GROUP_ITEM_COUNT: 0,

  // --- Volume -------------------------------------------------------------
  // Upper bound on how many references to PROCESS in one run (successes +
  // failures + skips + no-PDF, not just successful downloads — see
  // index.js's loop condition). This is a CEILING, not a target: if the
  // filtered reference list has fewer items than this, the run finishes
  // cleanly once it runs out of pages (see navigator.goToNextListPage) —
  // it does not wait, retry, or error out trying to reach this number.
  MAX_DOWNLOADS: 5000,

  // --- Filesystem ---------------------------------------------------------
  DOWNLOAD_FOLDER: path.join(__dirname, 'downloads'),
  LOG_FOLDER: path.join(__dirname, 'logs'),
  SCREENSHOT_FOLDER: path.join(__dirname, 'logs', 'screenshots'),
  AUTH_STATE_PATH: path.join(__dirname, 'auth', 'state.json'),
  PROGRESS_FILE: path.join(__dirname, 'progress.json'),
  REPORT_FILE: path.join(__dirname, 'logs', 'report.csv'),

  // --- Browser behaviour ----------------------------------------------
  HEADLESS: false,
  TIMEOUT: 30000,              // ms, default Playwright action/navigation timeout
  NAVIGATION_TIMEOUT: 45000,   // ms, page-level navigation (list -> paper -> list)
  DOWNLOAD_TIMEOUT: 60000,     // ms, waiting for a download event to fire

  // --- Resilience -----------------------------------------------------
  RETRIES: 3,
  RETRY_BASE_DELAY_MS: 1000,   // used for exponential backoff between retries

  // --- Session ----------------------------------------------------------
  USE_EXISTING_SESSION: true,

  // --- Progress / resume ------------------------------------------------
  SAVE_PROGRESS: true,
  PROGRESS_SAVE_INTERVAL: 1,   // save progress.json every N processed papers

  // --- File handling ------------------------------------------------------
  OVERWRITE_EXISTING: false,
  MAX_FILENAME_LENGTH: 150,    // characters, keeps well under OS path limits

  // --- Console output -----------------------------------------------------
  PROGRESS_LOG_INTERVAL: 1,    // print a progress block every N papers
};

/**
 * Parses process.argv into a flat object of CLI overrides.
 * Supports: --max=50, --headless, --resume, --overwrite, --login-only,
 *           --no-headless, --download-folder=/some/path
 */
function parseCliArgs(argv) {
  const args = {};
  for (const raw of argv) {
    if (!raw.startsWith('--')) continue;
    const eqIndex = raw.indexOf('=');
    if (eqIndex === -1) {
      const key = raw.slice(2);
      args[key] = true;
    } else {
      const key = raw.slice(2, eqIndex);
      const value = raw.slice(eqIndex + 1);
      args[key] = value;
    }
  }
  return args;
}

function toBool(value, fallback) {
  if (value === undefined || value === null) return fallback;
  if (typeof value === 'boolean') return value;
  return ['1', 'true', 'yes', 'on'].includes(String(value).toLowerCase());
}

function toInt(value, fallback) {
  if (value === undefined || value === null || value === '') return fallback;
  const n = parseInt(value, 10);
  return Number.isNaN(n) ? fallback : n;
}

/**
 * Builds the final, resolved configuration object.
 * @param {string[]} argv - process.argv.slice(2), injectable for testing
 */
function loadConfig(argv = process.argv.slice(2)) {
  const cli = parseCliArgs(argv);
  const env = process.env;

  const config = {
    EPPI_BASE_URL: cli['base-url'] || env.EPPI_BASE_URL || DEFAULTS.EPPI_BASE_URL,
    CODE_GROUP_NAME: cli['code-group'] || env.EPPI_CODE_GROUP_NAME || DEFAULTS.CODE_GROUP_NAME,
    EXPECTED_REFERENCE_COUNT: toInt(cli['expected-count'], toInt(env.EPPI_EXPECTED_REFERENCE_COUNT, DEFAULTS.EXPECTED_REFERENCE_COUNT || null)),

    MAX_DOWNLOADS: toInt(cli.max, toInt(env.EPPI_MAX_DOWNLOADS, DEFAULTS.MAX_DOWNLOADS)),

    DOWNLOAD_FOLDER: cli['download-folder'] || env.EPPI_DOWNLOAD_FOLDER || DEFAULTS.DOWNLOAD_FOLDER,
    LOG_FOLDER: cli['log-folder'] || env.EPPI_LOG_FOLDER || DEFAULTS.LOG_FOLDER,
    SCREENSHOT_FOLDER: DEFAULTS.SCREENSHOT_FOLDER,
    AUTH_STATE_PATH: cli['auth-state'] || env.EPPI_AUTH_STATE_PATH || DEFAULTS.AUTH_STATE_PATH,
    PROGRESS_FILE: DEFAULTS.PROGRESS_FILE,
    REPORT_FILE: DEFAULTS.REPORT_FILE,

    HEADLESS: cli.headless
      ? true
      : cli['no-headless']
        ? false
        : toBool(env.EPPI_HEADLESS, DEFAULTS.HEADLESS),

    TIMEOUT: toInt(cli.timeout, toInt(env.EPPI_TIMEOUT, DEFAULTS.TIMEOUT)),
    NAVIGATION_TIMEOUT: DEFAULTS.NAVIGATION_TIMEOUT,
    DOWNLOAD_TIMEOUT: DEFAULTS.DOWNLOAD_TIMEOUT,

    RETRIES: toInt(cli.retries, toInt(env.EPPI_RETRIES, DEFAULTS.RETRIES)),
    RETRY_BASE_DELAY_MS: DEFAULTS.RETRY_BASE_DELAY_MS,

    USE_EXISTING_SESSION: cli['fresh-login']
      ? false
      : toBool(env.EPPI_USE_EXISTING_SESSION, DEFAULTS.USE_EXISTING_SESSION),

    SAVE_PROGRESS: toBool(env.EPPI_SAVE_PROGRESS, DEFAULTS.SAVE_PROGRESS),
    PROGRESS_SAVE_INTERVAL: DEFAULTS.PROGRESS_SAVE_INTERVAL,

    OVERWRITE_EXISTING: cli.overwrite ? true : toBool(env.EPPI_OVERWRITE_EXISTING, DEFAULTS.OVERWRITE_EXISTING),
    MAX_FILENAME_LENGTH: DEFAULTS.MAX_FILENAME_LENGTH,

    PROGRESS_LOG_INTERVAL: DEFAULTS.PROGRESS_LOG_INTERVAL,

    // Runtime flags consumed directly by index.js
    RESUME: Boolean(cli.resume),
    LOGIN_ONLY: Boolean(cli['login-only']),
  };

  return config;
}

module.exports = { loadConfig, DEFAULTS };
