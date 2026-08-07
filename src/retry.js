'use strict';

/**
 * retry.js
 * ---------------------------------------------------------------------------
 * Generic retry wrapper. Wraps any async function; on failure it logs the
 * attempt, waits with exponential backoff, and tries again up to
 * `retries` times. Never throws past the caller silently — the final
 * failure is re-thrown so the caller (downloader.js) can decide whether
 * to mark the paper as failed and move on, per the "never crash the whole
 * app over one paper" requirement.
 * ---------------------------------------------------------------------------
 */

const { sleep } = require('./utils');

/**
 * @param {Function} fn - async function to attempt, receives (attemptNumber)
 * @param {Object} options
 * @param {number} options.retries - max attempts (from config.RETRIES)
 * @param {number} options.baseDelayMs - base backoff delay
 * @param {string} options.label - human-readable name for logging
 * @param {import('./logger')} options.logger
 */
async function withRetry(fn, { retries, baseDelayMs, label, logger }) {
  let lastError;

  for (let attempt = 1; attempt <= retries; attempt += 1) {
    try {
      logger.debug(`${label}: attempt ${attempt}/${retries}`);
      // eslint-disable-next-line no-await-in-loop
      return await fn(attempt);
    } catch (err) {
      lastError = err;
      logger.warn(`${label}: attempt ${attempt}/${retries} failed — ${err.message}`);

      if (attempt < retries) {
        const delay = baseDelayMs * 2 ** (attempt - 1);
        // eslint-disable-next-line no-await-in-loop
        await sleep(delay);
      }
    }
  }

  logger.error(`${label}: all ${retries} attempts failed — ${lastError.message}`);
  throw lastError;
}

module.exports = { withRetry };
