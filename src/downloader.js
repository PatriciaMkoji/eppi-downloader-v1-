'use strict';

/**
 * downloader.js
 * ---------------------------------------------------------------------------
 * Given a page already sitting on a paper's detail view, determines
 * whether a PDF is attached and, if so, downloads it.
 *
 * Download strategy:
 *   Playwright can intercept a browser download natively via the
 *   `page.on('download', ...)` / `context.waitForEvent('download')` event,
 *   which fires whenever a click triggers a real file download — this
 *   works whether the link points straight at a PDF or opens one in a new
 *   tab that immediately downloads. This is tried FIRST and is the
 *   preferred path (no interaction with the browser's PDF viewer UI).
 *
 *   If clicking "Download" instead opens Chromium's built-in PDF viewer
 *   (a popup tab on a blob: URL — happens when the browser decides to
 *   render the PDF inline rather than download it), we do NOT try to
 *   click anything inside that viewer. Five straight live runs proved
 *   every one of `getByRole('button', {name:'Download'})`,
 *   `[title="Download"]`, and `#download` times out at exactly 30s on
 *   every single paper — the viewer's toolbar controls are drawn by the
 *   PDFium plugin surface itself (an <embed type="application/pdf">),
 *   which does not expose a clickable "Download" element to Playwright's
 *   DOM/accessibility queries at all, no matter how it's selected.
 *   Instead, since the popup's own URL IS the blob holding the PDF
 *   bytes, we just fetch() that blob from inside the popup's own page
 *   context and write it to disk ourselves — no UI interaction, and no
 *   `download` event needed for this path.
 * ---------------------------------------------------------------------------
 */

const path = require('path');
const fs = require('fs-extra');
const selectors = require('./selectors');
const { sanitizeFilename, resolveUniqueFilename } = require('./utils');

const RESULT = Object.freeze({
  SUCCESS: 'success',
  NO_PDF: 'no_pdf',
  SKIPPED_EXISTING: 'skipped_existing',
  FAILED: 'failed',
});

/**
 * @returns {{status: string, filePath?: string, title?: string, error?: string}}
 */
async function processCurrentPaper(page, context, fallbackTitle, config, logger) {
  const title = await resolveTitle(page, fallbackTitle);

  // CONFIRMED via a live debug-inspect.js run: the Documents table (and
  // therefore any Download button) is populated by its own async fetch
  // that finishes AFTER the page shell/title/abstract are already
  // visible. Checking downloadButton() right away is a race that can
  // read "no PDF attached" for a paper that has one. Wait for the
  // section's own "Documents:" label first (bounded by config.TIMEOUT);
  // if it never shows up, this paper genuinely has no Documents section.
  await selectors.documentsSectionLoaded(page)
    .waitFor({ state: 'visible', timeout: config.TIMEOUT })
    .catch(() => {});

  const downloadBtn = selectors.downloadButton(page);
  const hasFile = await downloadBtn.first().isVisible().catch(() => false);

  if (!hasFile) {
    logger.info(`No Download button for "${title}" — no PDF attached.`);
    return { status: RESULT.NO_PDF, title };
  }

  const baseName = sanitizeFilename(title, { maxLength: config.MAX_FILENAME_LENGTH });
  const targetPath = path.join(config.DOWNLOAD_FOLDER, `${baseName}.pdf`);
  const alreadyExists = await fs.pathExists(targetPath);

  if (alreadyExists && !config.OVERWRITE_EXISTING) {
    logger.info(`Skipping "${title}" — already downloaded.`);
    return { status: RESULT.SKIPPED_EXISTING, title };
  }

  if (alreadyExists && config.OVERWRITE_EXISTING) {
    logger.debug(`"${title}" already exists — overwriting (OVERWRITE_EXISTING=true).`);
  }

  try {
    const filePath = await downloadPdf(page, context, downloadBtn.first(), targetPath, config, logger);
    logger.success(`Downloaded "${title}" -> ${path.basename(filePath)}`);
    return { status: RESULT.SUCCESS, title, filePath };
  } catch (err) {
    logger.error(`Failed to download "${title}": ${err.message}`);
    return { status: RESULT.FAILED, title, error: err.message };
  }
}

async function resolveTitle(page, fallbackTitle) {
  const detailTitle = await selectors.paperTitle(page).innerText().catch(() => null);
  return (detailTitle && detailTitle.trim()) || fallbackTitle || 'untitled-paper';
}

/**
 * Performs the actual click + download capture. Clicking Download opens
 * a viewer TAB — Chromium's own built-in PDF viewer, not a custom popup
 * with a nested iframe (see the file header and captureDownload below
 * for why we no longer try to click anything inside it).
 */
async function downloadPdf(page, context, downloadButton, targetPath, config, logger) {
  await fs.ensureDir(path.dirname(targetPath));

  await downloadButton.waitFor({ state: 'visible', timeout: config.TIMEOUT });

  await captureDownload(page, context, async () => {
    await downloadButton.click();
  }, targetPath, config, logger);

  return targetPath;
}

/**
 * Clicks the given action and races two outcomes:
 *   1. A native `download` event on the page/context (preferred, direct
 *      — writes targetPath via Playwright's own download.saveAs()).
 *   2. A new popup page that renders Chromium's built-in PDF viewer on a
 *      blob: URL. Rather than clicking anything inside that viewer, we
 *      pull the PDF bytes straight out of the blob from inside the
 *      popup's own page context (same-origin fetch of its own URL) and
 *      write targetPath ourselves.
 */
async function captureDownload(page, context, clickAction, targetPath, config, logger) {
  const directDownloadPromise = page.waitForEvent('download', { timeout: config.DOWNLOAD_TIMEOUT }).catch(() => null);
  const popupPromise = context.waitForEvent('page', { timeout: config.DOWNLOAD_TIMEOUT }).catch(() => null);

  await clickAction();

  const first = await Promise.race([
    directDownloadPromise.then((d) => (d ? { type: 'download', value: d } : null)),
    popupPromise.then((p) => (p ? { type: 'popup', value: p } : null)),
  ]);

  if (first && first.type === 'download') {
    await first.value.saveAs(targetPath);
    return;
  }

  if (first && first.type === 'popup') {
    logger.debug('Download opened a viewer popup — reading the PDF bytes directly from its blob URL.');
    const popup = first.value;

    try {
      // The popup navigates straight to a blob: URL holding the PDF
      // bytes (confirmed via screenshots — e.g.
      // blob:https://eppi.ioe.ac.uk/<uuid>). Wait for that navigation to
      // actually land before trying to fetch it.
      await popup.waitForURL(/^blob:/, { timeout: config.NAVIGATION_TIMEOUT }).catch(() => {});
      await popup.waitForLoadState('load', { timeout: config.NAVIGATION_TIMEOUT }).catch(() => {});

      const url = popup.url();
      if (!/^blob:/i.test(url)) {
        throw new Error(`Viewer popup never reached a blob: URL (got "${url}").`);
      }

      // fetch() the blob from inside the popup's own context — it's the
      // same document that created the object URL, so this is a plain
      // same-origin read with no navigation/UI involved at all.
      const base64 = await popup.evaluate(async (blobUrl) => {
        const res = await fetch(blobUrl);
        const buf = await res.arrayBuffer();
        const bytes = new Uint8Array(buf);
        let binary = '';
        for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
        return btoa(binary);
      }, url);

      await fs.writeFile(targetPath, Buffer.from(base64, 'base64'));
    } finally {
      // Always close the popup, success or failure — leaving it open on
      // error is what caused stray tabs to pile up in earlier runs.
      await popup.close().catch(() => {});
    }
    return;
  }

  // Neither fired within the timeout — surface a clear error for retry.js.
  throw new Error('No download event or viewer popup detected within timeout.');
}

module.exports = { processCurrentPaper, RESULT };
