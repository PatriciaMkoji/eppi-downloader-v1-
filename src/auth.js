'use strict';

/**
 * auth.js
 * ---------------------------------------------------------------------------
 * Handles EPPI Reviewer authentication WITHOUT ever touching a username or
 * password directly. The browser is opened headed, the human logs in by
 * hand, and Playwright's storage state (cookies + localStorage) is saved
 * to disk for reuse on future runs.
 *
 * Flow:
 *   1. If USE_EXISTING_SESSION and auth/state.json exists, launch a
 *      context pre-loaded with it and verify it still works.
 *   2. If no valid session, launch a fresh (headed, regardless of the
 *      HEADLESS config setting — you can't log in by hand headlessly)
 *      context, pause on the login page, and wait for the human to
 *      finish. Detection is done by polling for `selectors.loggedInMarker`
 *      rather than any fixed sleep.
 *   3. Save storage state, return a ready-to-use, authenticated context.
 * ---------------------------------------------------------------------------
 */

const fs = require('fs-extra');
const { chromium } = require('playwright');
const selectors = require('./selectors');

/**
 * Ensures we end up with an authenticated Playwright BrowserContext.
 * Returns { browser, context, page } — `page` is whichever tab actually
 * ends up authenticated (see note in waitForManualLoginCompletion about
 * login sometimes completing in a popup). Caller owns closing
 * browser/context; `page` is ready to use immediately.
 */
async function getAuthenticatedContext(config, logger) {
  await fs.ensureDir(require('path').dirname(config.AUTH_STATE_PATH));

  const hasSavedState = config.USE_EXISTING_SESSION && await fs.pathExists(config.AUTH_STATE_PATH);

  if (hasSavedState) {
    logger.info('Found existing session, attempting to reuse it.');
    const { browser, context, page } = await launchWithState(config);

    const stillValid = await isSessionValid(page, config);
    if (stillValid) {
      logger.success('Existing session is still valid.');
      return { browser, context, page };
    }

    logger.warn('Existing session has expired.');
    await context.close();
    await browser.close();
  }

  return performManualLogin(config, logger);
}

/** Launches a context from saved state and navigates to EPPI_BASE_URL. */
async function launchWithState(config) {
  const browser = await chromium.launch({ headless: config.HEADLESS });
  const context = await browser.newContext({ storageState: config.AUTH_STATE_PATH });
  context.setDefaultTimeout(config.TIMEOUT);
  const page = await context.newPage();
  await page.goto(config.EPPI_BASE_URL, { timeout: config.NAVIGATION_TIMEOUT });
  return { browser, context, page };
}

async function isSessionValid(page, config) {
  try {
    await selectors.loggedInMarker(page).first().waitFor({
      state: 'visible',
      timeout: 8000,
    });
    // A login form present alongside a marker would be unusual, but guard
    // against false positives on a login page that happens to render a nav.
    const loginVisible = await selectors.loginFormPresent(page).first()
      .isVisible()
      .catch(() => false);
    return !loginVisible;
  } catch {
    return false;
  }
}

/**
 * Opens a headed browser, waits for the human to complete login manually,
 * then persists storage state. Runs regardless of config.HEADLESS, since
 * a human cannot interact with a headless browser.
 */
async function performManualLogin(config, logger) {
  logger.banner('Manual login required');
  logger.info('Opening browser — please log in to EPPI Reviewer manually.');
  logger.info('The script will detect completion automatically, even if your login flow opens a new tab.');

  const browser = await chromium.launch({ headless: false });
  const context = await browser.newContext();
  context.setDefaultTimeout(config.TIMEOUT);
  const page = await context.newPage();

  await page.goto(config.EPPI_BASE_URL, { timeout: config.NAVIGATION_TIMEOUT });

  const activePage = await waitForManualLoginCompletion(context, page, logger);

  await context.storageState({ path: config.AUTH_STATE_PATH });
  logger.success(`Session saved to ${config.AUTH_STATE_PATH}`);

  // If the caller wants a headless context for the actual run, restart
  // with the freshly-saved state so HEADLESS is honoured from here on.
  if (config.HEADLESS) {
    await context.close();
    await browser.close();
    return launchWithState(config);
  }

  return { browser, context, page: activePage };
}

/**
 * Waits — with no timeout ceiling — for the logged-in marker to appear on
 * ANY tab, not just the one that started the flow.
 *
 * CONFIRMED (from a real Codegen recording): your institution's login
 * flow opens the authenticated app in a separate popup/tab rather than
 * navigating the original page. This watches the starting page AND any
 * page that opens afterward, resolving with whichever one actually shows
 * the logged-in marker first. Still fully event-driven — no polling
 * sleep — by racing an indefinite locator wait per page.
 */
function waitForManualLoginCompletion(context, initialPage, logger) {
  return new Promise((resolve) => {
    const watched = new Set();

    const watch = (candidatePage) => {
      if (watched.has(candidatePage)) return;
      watched.add(candidatePage);

      selectors.loggedInMarker(candidatePage).first()
        .waitFor({ state: 'visible', timeout: 0 })
        .then(() => {
          context.off('page', watch);
          resolve(candidatePage);
        })
        .catch(() => {}); // page closed or errored before login completed — ignore
    };

    watch(initialPage);
    context.on('page', watch);
  }).then((activePage) => {
    logger.success(`Login detected (${activePage.url()}).`);
    return activePage;
  });
}

module.exports = { getAuthenticatedContext };
