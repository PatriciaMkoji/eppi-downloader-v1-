#!/usr/bin/env node
'use strict';

/**
 * index.js
 * ---------------------------------------------------------------------------
 * Entry point. Responsibilities kept deliberately thin: load config, wire
 * up the modules, run the main loop, handle graceful shutdown. All actual
 * logic lives in src/*.
 * ---------------------------------------------------------------------------
 */

const fs = require('fs-extra');
const path = require('path');

const { loadConfig } = require('./config');
const Logger = require('./src/logger');
const { getAuthenticatedContext } = require('./src/auth');
const navigator = require('./src/navigator');
const { processCurrentPaper, RESULT } = require('./src/downloader');
const { withRetry } = require('./src/retry');
const { ProgressTracker } = require('./src/progress');

async function main() {
  const config = loadConfig();

  await fs.ensureDir(config.DOWNLOAD_FOLDER);
  await fs.ensureDir(config.LOG_FOLDER);
  await fs.ensureDir(config.SCREENSHOT_FOLDER);
  await fs.ensureDir(path.dirname(config.AUTH_STATE_PATH));

  const logger = new Logger({ logFolder: config.LOG_FOLDER });
  logger.banner('EPPI Downloader starting');
  logger.info(`Target: up to ${config.MAX_DOWNLOADS} PDFs -> ${config.DOWNLOAD_FOLDER}`);

  if (config.EPPI_BASE_URL.includes('REPLACE_WITH_YOUR_REVIEW_URL')) {
    logger.error('EPPI_BASE_URL is still the placeholder value. Set it via the EPPI_BASE_URL env var or edit config.js before running.');
    process.exitCode = 1;
    return;
  }

  const progress = new ProgressTracker({
    progressFile: config.PROGRESS_FILE,
    saveEnabled: config.SAVE_PROGRESS,
    saveInterval: config.PROGRESS_SAVE_INTERVAL,
    logger,
  });

  if (config.RESUME) {
    const loaded = progress.load();
    logger.info(loaded
      ? `Resuming from row ${progress.state.lastProcessedRow + 1} (${progress.totalProcessed()} already processed).`
      : 'No existing progress.json found — starting from the beginning.');
  } else {
    progress.reset();
  }

  const { browser, context, page } = await getAuthenticatedContext(config, logger);

  if (config.LOGIN_ONLY) {
    logger.success('Login-only run complete. Session saved. Exiting.');
    await context.close();
    await browser.close();
    return;
  }

  page.setDefaultTimeout(config.TIMEOUT);

  let shuttingDown = false;
  const shutdown = async (signal) => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.warn(`Received ${signal} — saving progress and shutting down gracefully.`);
    progress.flush();
    await context.close().catch(() => {});
    await browser.close().catch(() => {});
    process.exit(0);
  };
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));

  try {
    await page.goto(config.EPPI_BASE_URL, { timeout: config.NAVIGATION_TIMEOUT });
    await navigator.waitForReferenceList(page, config);
    await navigator.ensureCodeGroupSelected(page, config, logger);

    // NOTE: rowIndex is relative to the CURRENT list page, not a global
    // offset across all 272 items — see the pagination handling below.
    // (Resuming with --resume across a page boundary isn't reconstructed
    // here; progress.state.lastProcessedRow is still tracked globally for
    // reporting, but a resumed run always restarts from list page 1.)
    let rowIndex = progress.state.lastProcessedRow + 1;
    let stopReason = 'cap'; // overwritten below if the list runs out first

    while (progress.state.successfulDownloads
      + progress.state.failedDownloads
      + progress.state.skippedExisting
      + progress.state.noPdfAttached < config.MAX_DOWNLOADS) {
      if (shuttingDown) { stopReason = 'interrupted'; break; }

      // eslint-disable-next-line no-await-in-loop
      const rowCount = await navigator.countVisibleRows(page);
      if (rowIndex >= rowCount) {
        // CORRECTED: previously this just stopped here, which silently
        // truncated any run past the first ~100 rows — the reference
        // list is paginated (100 items/page), and nothing advanced past
        // page 1 of however many. Try the next page before giving up.
        // eslint-disable-next-line no-await-in-loop
        const advanced = await navigator.goToNextListPage(page, config, logger);
        if (!advanced) {
          // This is the NORMAL, expected way a run ends when the
          // filtered list has fewer items than --max/MAX_DOWNLOADS (e.g.
          // --max=5000 against a 272-item code group): there's simply
          // nothing left to page into. Not an error, not a truncation.
          stopReason = 'exhausted';
          logger.info(`Reached the end of the reference list (processed ${rowIndex} rows on the final page). Stopping.`);
          break;
        }
        rowIndex = 0;
        continue;
      }

      // eslint-disable-next-line no-await-in-loop
      await processRow(page, context, rowIndex, config, logger, progress);
      rowIndex += 1;

      if (rowIndex % config.PROGRESS_LOG_INTERVAL === 0) {
        progress.printBanner({ target: config.MAX_DOWNLOADS });
      }
    }

    progress.printBanner({ target: config.MAX_DOWNLOADS, currentStatus: 'Finished' });
    const totalProcessed = progress.state.successfulDownloads
      + progress.state.failedDownloads
      + progress.state.skippedExisting
      + progress.state.noPdfAttached;
    if (stopReason === 'exhausted') {
      logger.success(`Finished: processed all ${totalProcessed} available reference(s) — that's fewer than the requested cap of ${config.MAX_DOWNLOADS}, so there was nothing left to do.`);
    } else if (stopReason === 'cap') {
      logger.success(`Finished: reached the requested cap of ${config.MAX_DOWNLOADS} processed reference(s).`);
    }
    logger.banner('EPPI Downloader finished');
  } catch (err) {
    logger.error(`Fatal error, stopping run: ${err.message}`);
    await captureScreenshot(page, config, logger, 'fatal-error');
    process.exitCode = 1;
  } finally {
    progress.flush();
    if (!shuttingDown) {
      await context.close().catch(() => {});
      await browser.close().catch(() => {});
    }
  }
}

/**
 * Processes a single reference row end-to-end: open it, detect/download
 * the PDF (with retries), update progress, return to the list. Any error
 * here is caught so one bad paper never aborts the whole run.
 */
async function processRow(page, context, rowIndex, config, logger, progress) {
  try {
    const { fallbackTitle } = await withRetry(
      () => navigator.openPaperAtRow(page, rowIndex, config, logger),
      { retries: config.RETRIES, baseDelayMs: config.RETRY_BASE_DELAY_MS, label: `Open row ${rowIndex}`, logger },
    );

    const result = await withRetry(
      () => processCurrentPaper(page, context, fallbackTitle, config, logger),
      { retries: config.RETRIES, baseDelayMs: config.RETRY_BASE_DELAY_MS, label: `Download row ${rowIndex}`, logger },
    );

    switch (result.status) {
      case RESULT.SUCCESS: progress.recordSuccess(); break;
      case RESULT.NO_PDF: progress.recordNoPdf(); break;
      case RESULT.SKIPPED_EXISTING: progress.recordSkippedExisting(); break;
      default: progress.recordFailure(); break;
    }

    await navigator.returnToList(page, config, logger);
  } catch (err) {
    logger.error(`Row ${rowIndex} failed after all retries: ${err.message}`);
    await captureScreenshot(page, config, logger, `row-${rowIndex}-error`);
    progress.recordFailure();

    // Best-effort recovery: try to get back to the list so the loop can
    // continue with the next row rather than dying entirely.
    try {
      await navigator.returnToList(page, config, logger);
    } catch (recoveryErr) {
      logger.error(`Could not recover navigation after row ${rowIndex}: ${recoveryErr.message}. Reloading list.`);
      await page.goto(config.EPPI_BASE_URL, { timeout: config.NAVIGATION_TIMEOUT }).catch(() => {});
      await navigator.waitForReferenceList(page, config).catch(() => {});
    }
  } finally {
    progress.recordRowProcessed(rowIndex);
  }
}

async function captureScreenshot(page, config, logger, label) {
  try {
    const filePath = path.join(config.SCREENSHOT_FOLDER, `${label}-${Date.now()}.png`);
    await page.screenshot({ path: filePath, fullPage: true });
    logger.info(`Saved error screenshot -> ${filePath}`);
  } catch (err) {
    logger.warn(`Could not capture error screenshot: ${err.message}`);
  }
}

main().catch((err) => {
  // eslint-disable-next-line no-console
  console.error('Unhandled fatal error:', err);
  process.exit(1);
});
