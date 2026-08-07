'use strict';

/**
 * utils.js
 * ---------------------------------------------------------------------------
 * Small, pure, dependency-free helper functions shared across modules.
 * Nothing here touches Playwright, the filesystem, or config directly
 * (aside from receiving values as arguments) — keeps these easy to test.
 * ---------------------------------------------------------------------------
 */

/**
 * Sanitizes a string into a safe, cross-platform filename.
 *   - Strips characters illegal on Windows/macOS/Linux: \ / : * ? " < > |
 *   - Collapses whitespace, trims leading/trailing space and dots.
 *   - Truncates to maxLength (reserving room for a numeric suffix and
 *     extension) so paths stay well under OS limits.
 *   - Falls back to a generic name if the result would be empty.
 */
function sanitizeFilename(rawTitle, { maxLength = 150, fallback = 'untitled-paper' } = {}) {
  if (!rawTitle || typeof rawTitle !== 'string') {
    return fallback;
  }

  let cleaned = rawTitle
    .replace(/[\\/:*?"<>|]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^\.+|\.+$/g, '');

  if (cleaned.length === 0) {
    cleaned = fallback;
  }

  if (cleaned.length > maxLength) {
    cleaned = cleaned.slice(0, maxLength).trim();
  }

  return cleaned;
}

/**
 * Given a desired base filename (no extension), returns a filename
 * guaranteed not to collide in `dir`, appending " (2)", " (3)", etc.
 * Not currently called by downloader.js, which treats an existing
 * <title>.pdf strictly as "already downloaded" per the duplicate-skip
 * spec. Kept here as a ready-made helper for anyone who later wants
 * collision-avoidance for two *different* papers that happen to
 * sanitize to the same title, without touching downloader.js's logic.
 */
async function resolveUniqueFilename(fsExtra, dir, baseName, ext) {
  let candidate = `${baseName}${ext}`;
  let counter = 2;
  // eslint-disable-next-line no-await-in-loop
  while (await fsExtra.pathExists(require('path').join(dir, candidate))) {
    candidate = `${baseName} (${counter})${ext}`;
    counter += 1;
  }
  return candidate;
}

/**
 * Formats milliseconds as H:MM:SS or M:SS.
 */
function formatDuration(ms) {
  if (!Number.isFinite(ms) || ms < 0) return '0:00';
  const totalSeconds = Math.floor(ms / 1000);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  const pad = (n) => String(n).padStart(2, '0');
  return hours > 0 ? `${hours}:${pad(minutes)}:${pad(seconds)}` : `${minutes}:${pad(seconds)}`;
}

/**
 * Formats a fraction (0..1) as a whole-number percentage string.
 */
function formatPercent(done, total) {
  if (!total || total <= 0) return '0%';
  return `${Math.round((done / total) * 100)}%`;
}

/**
 * Simple sleep helper — used ONLY where Playwright offers no event/state
 * to wait on (e.g. brief settle time after a popup closes). Every other
 * wait in the codebase should use waitForSelector/waitForLoadState/
 * waitForEvent/locator.waitFor() instead of this.
 */
function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * ISO-8601 timestamp for log lines.
 */
function timestamp() {
  return new Date().toISOString();
}

module.exports = {
  sanitizeFilename,
  resolveUniqueFilename,
  formatDuration,
  formatPercent,
  sleep,
  timestamp,
};
