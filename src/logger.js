'use strict';

/**
 * logger.js
 * ---------------------------------------------------------------------------
 * Writes every event to logs/download.log (timestamped, plain text) AND
 * echoes a colourized line to the console. No external logging library —
 * the spec restricts dependencies to fs-extra/Playwright/native modules,
 * so colour is done with raw ANSI escape codes.
 *
 * NEVER pass credentials/passwords/cookies into any log() call — auth.js
 * is written to only ever log the fact that login succeeded, not any
 * secret material.
 * ---------------------------------------------------------------------------
 */

const fs = require('fs-extra');
const path = require('path');
const { timestamp } = require('./utils');

const COLORS = {
  reset: '\x1b[0m',
  gray: '\x1b[90m',
  green: '\x1b[32m',
  yellow: '\x1b[33m',
  red: '\x1b[31m',
  cyan: '\x1b[36m',
  bold: '\x1b[1m',
};

const LEVEL_COLOR = {
  INFO: COLORS.cyan,
  SUCCESS: COLORS.green,
  WARN: COLORS.yellow,
  ERROR: COLORS.red,
  DEBUG: COLORS.gray,
};

class Logger {
  constructor({ logFolder }) {
    this.logFolder = logFolder;
    this.logFilePath = path.join(logFolder, 'download.log');
    fs.ensureDirSync(this.logFolder);
    fs.ensureFileSync(this.logFilePath);
  }

  _write(level, message) {
    const line = `[${timestamp()}] [${level}] ${message}`;

    // A log-file write failing (e.g. the folder was deleted out from
    // under a running process) must never crash the app — logging is a
    // side effect, not something worth losing an in-progress download
    // run over. Console output still happens either way.
    try {
      fs.appendFileSync(this.logFilePath, `${line}\n`, 'utf8');
    } catch {
      // swallow — console output below is the fallback record
    }

    const color = LEVEL_COLOR[level] || COLORS.reset;
    // eslint-disable-next-line no-console
    console.log(`${COLORS.gray}[${timestamp()}]${COLORS.reset} ${color}${level.padEnd(7)}${COLORS.reset} ${message}`);
  }

  info(message) { this._write('INFO', message); }
  success(message) { this._write('SUCCESS', message); }
  warn(message) { this._write('WARN', message); }
  error(message) { this._write('ERROR', message); }
  debug(message) { this._write('DEBUG', message); }

  /** Prints a plain, uncoloured banner line straight to console + log. */
  banner(message) {
    const line = `\n=== ${message} ===`;
    // eslint-disable-next-line no-console
    console.log(`${COLORS.bold}${line}${COLORS.reset}`);
    try {
      fs.appendFileSync(this.logFilePath, `${line}\n`, 'utf8');
    } catch {
      // swallow — see _write() above
    }
  }
}

module.exports = Logger;
