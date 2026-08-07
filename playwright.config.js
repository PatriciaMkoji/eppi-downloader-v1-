'use strict';

/**
 * playwright.config.js
 * ---------------------------------------------------------------------------
 * This app drives Playwright directly (see index.js / src/auth.js) rather
 * than through the @playwright/test runner, since it's a long-running
 * batch job, not a test suite. This file exists for the OPTIONAL case
 * where you want to write smoke tests against src/selectors.js (e.g.
 * "does referenceListLoaded() resolve on a real logged-in session?")
 * using `npx playwright test`. It intentionally mirrors config.js's
 * timeout/headless defaults so ad-hoc tests behave like the real run.
 *
 * Not required for `npm start` — only relevant if you add a tests/
 * directory and install @playwright/test as a dev dependency.
 * ---------------------------------------------------------------------------
 */

const { loadConfig } = require('./config');

const config = loadConfig([]);

module.exports = {
  testDir: './tests',
  timeout: config.TIMEOUT,
  fullyParallel: false,
  workers: 1,
  reporter: [['list']],
  use: {
    headless: config.HEADLESS,
    actionTimeout: config.TIMEOUT,
    navigationTimeout: config.NAVIGATION_TIMEOUT,
    storageState: config.AUTH_STATE_PATH,
    trace: 'retain-on-failure',
  },
};
