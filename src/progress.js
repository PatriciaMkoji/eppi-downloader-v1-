'use strict';

/**
 * progress.js
 * ---------------------------------------------------------------------------
 * Owns progress.json (resume support) and the console progress banner.
 *
 * progress.json shape:
 * {
 *   "lastProcessedRow": 173,
 *   "successfulDownloads": 171,
 *   "failedDownloads": 2,
 *   "skippedExisting": 18,
 *   "noPdfAttached": 5,
 *   "totalRowsSeen": 176,
 *   "updatedAt": "2026-08-03T09:15:00.000Z"
 * }
 *
 * "lastProcessedRow" is a 0-based index into the dynamically-discovered
 * row order for this run. Because EPPI Reviewer renders rows dynamically
 * (see selectors.referenceRows), resuming assumes the same filter/sort is
 * in effect between runs — the README calls this out explicitly.
 * ---------------------------------------------------------------------------
 */

const fs = require('fs-extra');
const { formatDuration, formatPercent, timestamp } = require('./utils');

const EMPTY_STATE = {
  lastProcessedRow: -1,
  successfulDownloads: 0,
  failedDownloads: 0,
  skippedExisting: 0,
  noPdfAttached: 0,
  totalRowsSeen: 0,
  updatedAt: null,
};

class ProgressTracker {
  constructor({ progressFile, saveEnabled, saveInterval, logger }) {
    this.progressFile = progressFile;
    this.saveEnabled = saveEnabled;
    this.saveInterval = Math.max(1, saveInterval);
    this.logger = logger;
    this.state = { ...EMPTY_STATE };
    this.startedAt = Date.now();
    this._sinceLastSave = 0;
  }

  /** Loads existing progress.json if present, for --resume. Returns true if found. */
  load() {
    if (!fs.pathExistsSync(this.progressFile)) {
      return false;
    }
    try {
      const raw = fs.readJsonSync(this.progressFile);
      this.state = { ...EMPTY_STATE, ...raw };
      return true;
    } catch (err) {
      this.logger.warn(`Could not parse existing progress.json, starting fresh — ${err.message}`);
      return false;
    }
  }

  reset() {
    this.state = { ...EMPTY_STATE };
    this._persist();
  }

  _persist() {
    if (!this.saveEnabled) return;
    this.state.updatedAt = timestamp();
    fs.writeJsonSync(this.progressFile, this.state, { spaces: 2 });
  }

  /** Call after every processed row, regardless of outcome. */
  recordRowProcessed(rowIndex) {
    this.state.lastProcessedRow = rowIndex;
    this.state.totalRowsSeen = Math.max(this.state.totalRowsSeen, rowIndex + 1);
    this._sinceLastSave += 1;
    if (this._sinceLastSave >= this.saveInterval) {
      this._persist();
      this._sinceLastSave = 0;
    }
  }

  recordSuccess() { this.state.successfulDownloads += 1; }
  recordFailure() { this.state.failedDownloads += 1; }
  recordSkippedExisting() { this.state.skippedExisting += 1; }
  recordNoPdf() { this.state.noPdfAttached += 1; }

  /** Forces a write regardless of saveInterval — used on shutdown. */
  flush() {
    if (!this.saveEnabled) return;
    this.state.updatedAt = timestamp();
    fs.writeJsonSync(this.progressFile, this.state, { spaces: 2 });
  }

  totalProcessed() {
    return this.state.successfulDownloads
      + this.state.failedDownloads
      + this.state.skippedExisting
      + this.state.noPdfAttached;
  }

  /** Prints the "Downloaded / Remaining / Failed / Skipped" console block. */
  printBanner({ target, currentTitle, currentStatus }) {
    const done = this.totalProcessed();
    const remaining = Math.max(0, target - done);
    const elapsedMs = Date.now() - this.startedAt;
    const perItemMs = done > 0 ? elapsedMs / done : 0;
    const etaMs = perItemMs * remaining;

    const lines = [
      '==================================',
      currentTitle ? `Current:    ${currentTitle}` : null,
      currentStatus ? `Status:     ${currentStatus}` : null,
      `Downloaded: ${this.state.successfulDownloads}`,
      `Remaining:  ${remaining}`,
      `Failed:     ${this.state.failedDownloads}`,
      `Skipped:    ${this.state.skippedExisting}`,
      `No PDF:     ${this.state.noPdfAttached}`,
      `Progress:   ${formatPercent(done, target)}`,
      `Elapsed:    ${formatDuration(elapsedMs)}`,
      `ETA:        ${formatDuration(etaMs)}`,
      '==================================',
    ].filter(Boolean);

    // eslint-disable-next-line no-console
    console.log(lines.join('\n'));
  }
}

module.exports = { ProgressTracker, EMPTY_STATE };
