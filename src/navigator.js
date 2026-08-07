'use strict';

/**
 * navigator.js
 * ---------------------------------------------------------------------------
 * Owns movement between the reference list and individual paper detail
 * pages. Rows are always (re)discovered dynamically via selectors.js —
 * never addressed by a hardcoded nth() index — because the list can
 * re-render between iterations.
 * ---------------------------------------------------------------------------
 */

const selectors = require('./selectors');

/**
 * Waits for the reference list to be ready. If the page has landed on
 * "Review home" (the default post-login tab, confirmed from a real run)
 * instead of References, clicks the References tab first.
 */
async function waitForReferenceList(page, config) {
  const rowsAlreadyVisible = await selectors.referenceRows(page).first().isVisible().catch(() => false);

  if (!rowsAlreadyVisible) {
    const referencesTab = selectors.referencesTab(page);
    const tabVisible = await referencesTab.first().isVisible().catch(() => false);
    if (tabVisible) {
      await referencesTab.first().click();
    }
  }

  await selectors.referenceListLoaded(page).waitFor({
    state: 'visible',
    timeout: config.NAVIGATION_TIMEOUT,
  });
}

async function countVisibleRows(page) {
  return selectors.referenceRows(page).count();
}

/**
 * Opens the paper at `rowIndex` (0-based, into the CURRENT dynamic row
 * set) by clicking its "Go" control, then waits for the detail page to
 * finish loading. Returns the row's fallback title (best-effort, taken
 * from the list row itself before navigating away) in case the detail
 * page's own title element can't be found later.
 */
async function openPaperAtRow(page, rowIndex, config, logger) {
  const rows = selectors.referenceRows(page);
  const row = rows.nth(rowIndex);

  await row.waitFor({ state: 'visible', timeout: config.NAVIGATION_TIMEOUT });

  const fallbackTitle = await selectors.titleForRow(row).innerText().catch(() => null);

  const goButton = selectors.goButtonForRow(row);
  await goButton.waitFor({ state: 'visible', timeout: config.TIMEOUT });
  await goButton.click();

  await selectors.paperDetailLoaded(page).waitFor({
    state: 'visible',
    timeout: config.NAVIGATION_TIMEOUT,
  });

  logger.debug(`Opened row ${rowIndex}${fallbackTitle ? ` ("${fallbackTitle}")` : ''}`);

  return { fallbackTitle };
}

/**
 * Returns from a paper detail page back to the reference list.
 *
 * CORRECTED: the previous version tried referencesTab() first and fell
 * back to a full page.goto() reload whenever it wasn't visible. A real
 * screenshot of the Item Details screen showed why that ALWAYS
 * happened: that screen's top nav has no "References" tab at all — only
 * the list screen does. So every single row was hitting the reload
 * fallback, which resets the list to its default (unfiltered, 36152-item)
 * view and forces the manual "please reselect the code group" wait on
 * every row — exactly the repeating "Manual code-group selection needed"
 * loop seen in download.log, and the main reason a 272-item run was
 * projecting a multi-hour ETA.
 *
 * Fixed order of preference, cheapest/most state-preserving first:
 *   1. The "Close/back" control that actually lives on the detail page.
 *   2. The References tab (kept as a fallback in case a future EPPI
 *      layout does expose it there, or navigation lands somewhere else).
 *   3. A full reload, only as a last resort.
 *
 * Still paired with ensureCodeGroupSelected() as a safety net regardless
 * — if the filter DOES turn out to reset even via Close/back, that
 * function will catch it and ask you to reselect rather than silently
 * processing the wrong papers.
 */
async function returnToList(page, config, logger) {
  // Defensive: a real run showed Close/back's click blocked by a stray
  // <ngb-modal-window> (most likely a session/inactivity warning,
  // surfaced by the long per-paper stalls the pdfViewerDownloadButton
  // bug used to cause). That bug is fixed, but Escape is a cheap,
  // harmless no-op if no modal is present, and prevents a leftover
  // modal from ever wedging the whole run again.
  await page.keyboard.press('Escape').catch(() => {});

  const closeBack = selectors.closeBackButton(page);
  const closeBackVisible = await closeBack.first().isVisible().catch(() => false);

  if (closeBackVisible) {
    await closeBack.first().click();
  } else {
    const referencesTab = selectors.referencesTab(page);
    const tabClickable = await referencesTab.first().isVisible().catch(() => false);

    if (tabClickable) {
      await referencesTab.first().click();
    } else {
      logger.debug('Neither Close/back nor the References tab was clickable, falling back to a full page reload.');
      await page.goto(config.EPPI_BASE_URL, { timeout: config.NAVIGATION_TIMEOUT });
    }
  }

  await waitForReferenceList(page, config);
  await ensureCodeGroupSelected(page, config, logger);
}

/**
 * Advances the reference list to its next page (e.g. page 1 of 3 -> 2 of
 * 3) via the paginator's "Next" button and waits for the new page's rows
 * to load. Returns false if there's no next page (button absent,
 * invisible, or disabled), so the caller knows to stop.
 *
 * ADDED: nothing in the codebase previously touched pagination at all —
 * the reference list only loads 100 rows into the DOM at a time (a real
 * debug-inspect.js run confirmed the row count stays at 100 even after
 * scrolling, so this isn't virtual-scroll, it's real pagination). A run
 * targeting all 272 items in "EGM papers version 6" would silently stop
 * after the first 100 once index.js's rowIndex caught up to the current
 * page's row count, with no error — just "No more rows available".
 */
async function goToNextListPage(page, config, logger) {
  const nextButton = selectors.listNextPageButton(page);
  const isVisible = await nextButton.first().isVisible().catch(() => false);
  if (!isVisible) return false;

  const isDisabled = await nextButton.first().isDisabled().catch(() => false);
  if (isDisabled) return false;

  const firstRowBefore = selectors.referenceRows(page).first();
  await nextButton.first().click();

  // Wait for the row set to actually change (first row detaches/re-renders)
  // rather than a fixed sleep, then confirm rows are visible again.
  await firstRowBefore.waitFor({ state: 'hidden', timeout: config.NAVIGATION_TIMEOUT }).catch(() => {});
  await selectors.referenceListLoaded(page).waitFor({
    state: 'visible',
    timeout: config.NAVIGATION_TIMEOUT,
  });

  logger.debug('Advanced to the next reference list page.');
  return true;
}

/**
 * Guards against the reference list not being filtered to the code group
 * you actually want. Only acts if config.EXPECTED_REFERENCE_COUNT or
 * config.CODE_GROUP_NAME is set AND the list doesn't already match —
 * cheap no-op otherwise.
 *
 * CONFIRMED: the code group lives nested inside a collapsed "Allocations"
 * node in the Codes tree. Reliably automating an unknown, multi-level
 * expand-and-select sequence in a tree we can't fully see in advance
 * isn't safe — a wrong click could apply the wrong code silently.
 * Instead, this DETECTS the mismatch and asks you to select it by hand
 * in the already-open browser, then waits (no timeout, same pattern as
 * manual login) until the change is confirmed.
 *
 * CONFIRMED (across several real runs): the "Showing <group name>."
 * label frequently fails to populate with the actual name at all (shows
 * just "Showing" with nothing after it), even once the filter is
 * genuinely applied correctly. The "Showing 100 items of <total>" count
 * tracked the real filter state reliably every time instead. So if
 * EXPECTED_REFERENCE_COUNT is set, that's what's actually checked —
 * CODE_GROUP_NAME is used only to word the on-screen instructions.
 */
async function ensureCodeGroupSelected(page, config, logger) {
  if (!config.EXPECTED_REFERENCE_COUNT && !config.CODE_GROUP_NAME) return;

  const targetDescription = config.CODE_GROUP_NAME || `${config.EXPECTED_REFERENCE_COUNT} items`;

  if (config.EXPECTED_REFERENCE_COUNT) {
    const currentCount = await selectors.totalReferenceCount(page);
    if (currentCount === config.EXPECTED_REFERENCE_COUNT) {
      logger.debug(`Reference list already shows the expected ${config.EXPECTED_REFERENCE_COUNT} items.`);
      return;
    }

    logger.warn(`Reference list shows ${currentCount === null ? 'an unrecognized count' : `${currentCount} items`}, not the expected ${config.EXPECTED_REFERENCE_COUNT}.`);
    logger.banner('Manual code-group selection needed');
    logger.info(`Please select "${targetDescription}" in the Codes panel now, in the open browser window.`);
    logger.info(`Waiting — no timeout — until the total item count reads exactly ${config.EXPECTED_REFERENCE_COUNT}.`);

    await waitForCountToMatch(page, config.EXPECTED_REFERENCE_COUNT, logger);

    logger.success(`Reference list now shows the expected ${config.EXPECTED_REFERENCE_COUNT} items.`);
    return;
  }

  // No count configured — fall back to the less reliable name-text
  // match. Kept for cases where you don't yet know the expected total.
  const currentText = await selectors.currentListLabelText(page);
  if (currentText.toLowerCase().includes(config.CODE_GROUP_NAME.toLowerCase())) {
    logger.debug(`Reference list already filtered to "${config.CODE_GROUP_NAME}".`);
    return;
  }

  logger.warn(`Reference list shows "${currentText || 'unknown'}", not "${config.CODE_GROUP_NAME}".`);
  logger.banner('Manual code-group selection needed');
  logger.info(`Please select "${config.CODE_GROUP_NAME}" in the Codes panel now, in the open browser window.`);
  logger.info('Waiting — no timeout — until the list label confirms the change.');
  logger.info('Tip: if you know the expected total item count, pass --expected-count=N next time — it\'s proven more reliable than this text label.');

  await waitForLabelToInclude(page, config.CODE_GROUP_NAME, logger);

  logger.success(`Reference list now filtered to "${config.CODE_GROUP_NAME}".`);
}

/**
 * Polls the total reference count until it matches the expected value.
 * A genuine, documented exception to "no arbitrary sleeps": we're
 * bridging an indefinite manual UI interaction with a re-render
 * Playwright has no event to hook.
 */
async function waitForCountToMatch(page, expectedCount, logger) {
  let iteration = 0;
  const STATUS_EVERY = 10; // ~15s at the 1.5s poll interval below

  // eslint-disable-next-line no-constant-condition
  while (true) {
    const count = await selectors.totalReferenceCount(page);
    if (count === expectedCount) return count;

    if (iteration % STATUS_EVERY === 0) {
      logger.info(`Still waiting — currently reading: ${count === null ? '(no count found)' : `${count} items`}`);
    }
    iteration += 1;

    // eslint-disable-next-line no-await-in-loop
    await new Promise((resolve) => setTimeout(resolve, 1500));
  }
}

/**
 * Polls the "Showing ___." label until it contains the target text.
 * A genuine, documented exception to "no arbitrary sleeps": we're
 * bridging an indefinite manual UI interaction (however many clicks it
 * takes you) with a label re-render Playwright has no event to hook —
 * there's no DOM mutation event we can reliably waitFor() here instead.
 */
async function waitForLabelToInclude(page, target, logger) {
  const targetLower = target.toLowerCase();
  let iteration = 0;
  const STATUS_EVERY = 10; // ~15s at the 1.5s poll interval below

  // eslint-disable-next-line no-constant-condition
  while (true) {
    const text = await selectors.currentListLabelText(page);
    if (text.toLowerCase().includes(targetLower)) return text;

    if (iteration % STATUS_EVERY === 0) {
      logger.info(`Still waiting — currently reading: "${text || '(nothing found)'}"`);
    }
    iteration += 1;

    // eslint-disable-next-line no-await-in-loop
    await new Promise((resolve) => setTimeout(resolve, 1500));
  }
}

module.exports = {
  waitForReferenceList,
  countVisibleRows,
  openPaperAtRow,
  returnToList,
  ensureCodeGroupSelected,
  goToNextListPage,
};
