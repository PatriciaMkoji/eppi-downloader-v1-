#!/usr/bin/env node
'use strict';

/**
 * debug-inspect.js
 * ---------------------------------------------------------------------------
 * NOT part of the main app. A standalone diagnostic to figure out exactly
 * why navigator.js finds 0 reference rows. Reuses your saved
 * auth/state.json (no need to log in again if it's still valid), opens a
 * headed browser, navigates to EPPI_BASE_URL, and prints counts + raw
 * markup for every locator the app depends on.
 *
 * Run with:
 *   node debug-inspect.js
 *
 * Leave the browser window open after it prints — the report is in your
 * terminal, but you can also poke around the page by hand while it's up.
 * ---------------------------------------------------------------------------
 */

const fs = require('fs-extra');
const path = require('path');
const { loadConfig } = require('./config');
const Logger = require('./src/logger');
const { getAuthenticatedContext } = require('./src/auth');
const navigator = require('./src/navigator');
const selectors = require('./src/selectors');

async function main() {
  const config = loadConfig();

  console.log('EPPI_BASE_URL:', config.EPPI_BASE_URL);
  console.log('AUTH_STATE_PATH:', config.AUTH_STATE_PATH);
  console.log('---');

  const logger = new Logger({ logFolder: config.LOG_FOLDER });

  // Reuses the SAME login flow as the real app: tries saved session first,
  // and if none/expired, opens a headed browser and waits (no timeout)
  // for you to log in by hand — watching every tab, same as index.js.
  const { browser, context, page } = await getAuthenticatedContext(config, logger);

  console.log('\nLanded on:', page.url());
  console.log('(If this is .../home or shows "Review home", clicking into References now — that tab is not the reference list.)');

  // CONFIRMED: login lands on Review Home, not References — click into it
  // before reporting, same as navigator.js does for the real run.
  const referencesTab = selectors.referencesTab(page);
  const tabVisible = await referencesTab.first().isVisible().catch(() => false);
  if (tabVisible) {
    await referencesTab.first().click();
  } else {
    console.log('Could not find a References tab to click — reporting on the current page as-is.');
  }

  console.log('\nWaiting up to 20s for at least one GO-button row to actually appear...');
  const rowAppeared = await selectors.referenceRows(page).first()
    .waitFor({ state: 'visible', timeout: 20000 })
    .then(() => true)
    .catch(() => false);
  console.log('At least one row appeared within 20s:', rowAppeared);

  if (config.EXPECTED_REFERENCE_COUNT || config.CODE_GROUP_NAME) {
    console.log('\nApplying the same code-group check as the real app (pass --code-group / --expected-count same as usual)...');
    await navigator.ensureCodeGroupSelected(page, config, logger);
  } else {
    console.log('\nNo --code-group / --expected-count passed — inspecting whatever list is currently showing, as-is.');
  }

  console.log('\n--- Sampling row count every 1s for 8s (reveals virtual scrolling vs. a one-time load) ---');
  for (let i = 0; i < 8; i += 1) {
    // eslint-disable-next-line no-await-in-loop
    const count = await selectors.referenceRows(page).count().catch(() => -1);
    console.log(`  t+${i}s: ${count} row(s) with a GO button in the DOM`);
    // eslint-disable-next-line no-await-in-loop
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }

  console.log('\nCurrent URL:', page.url());
  console.log('Page title:', await page.title());

  console.log('\n--- Scroll test: does the row count change after scrolling? ---');
  const beforeScroll = await selectors.referenceRows(page).count().catch(() => -1);
  await page.mouse.wheel(0, 800).catch(() => {});
  await new Promise((resolve) => setTimeout(resolve, 1500));
  const afterScroll = await selectors.referenceRows(page).count().catch(() => -1);
  console.log(`  Rows before scroll: ${beforeScroll}, after scrolling down: ${afterScroll}`);
  if (afterScroll !== beforeScroll) {
    console.log('  -> Row count CHANGED after scrolling: this is virtual scrolling. Rows only exist in the DOM while in view.');
  } else if (afterScroll <= 1) {
    console.log('  -> Row count did NOT change and stayed at 1 or fewer: likely a selector/markup mismatch, not virtual scrolling.');
  }

  console.log('\n--- Locator counts ---');
  const report = async (label, locator) => {
    try {
      const count = await locator.count();
      console.log(`${label}: ${count}`);
      return count;
    } catch (err) {
      console.log(`${label}: ERROR — ${err.message}`);
      return 0;
    }
  };

  await report('role=table', page.getByRole('table'));
  await report('role=row', page.getByRole('row'));
  await report('role=grid', page.getByRole('grid'));
  await report('role=gridcell', page.getByRole('gridcell'));
  await report('role=button (any)', page.getByRole('button'));
  await report('role=button name=GO (exact)', page.getByRole('button', { name: 'GO', exact: true }));
  await report('role=button name matches /^go$/i (anchored)', page.getByRole('button', { name: /^go$/i }));
  await report('text "GO" anywhere (exact)', page.getByText('GO', { exact: true }));
  await report('role=link name=References (exact)', page.getByRole('link', { name: 'References', exact: true }));
  await report('role=tab name=References (exact)', page.getByRole('tab', { name: 'References', exact: true }));
  await report('text "References" anywhere', page.getByText('References', { exact: true }));
  await report('text "Showing " anywhere', page.getByText(/^Showing /i));
  await report('iframe elements', page.locator('iframe'));

  console.log('\n--- Frames on this page ---');
  const frames = page.frames();
  console.log(`Total frames (including main): ${frames.length}`);
  frames.forEach((f, i) => console.log(`  [${i}] ${f.url()}`));

  console.log('\n--- First 3000 chars of <body> outerHTML ---');
  const bodyHtml = await page.locator('body').first().evaluate((el) => el.outerHTML).catch((err) => `ERROR: ${err.message}`);
  console.log(bodyHtml.slice(0, 3000));

  const outPath = path.join(__dirname, 'logs', 'debug-page-dump.html');
  await fs.ensureDir(path.dirname(outPath));
  await fs.writeFile(outPath, bodyHtml);
  console.log(`\nFull body HTML written to: ${outPath}`);

  const screenshotPath = path.join(__dirname, 'logs', 'debug-screenshot.png');
  await page.screenshot({ path: screenshotPath, fullPage: true });
  console.log(`Screenshot written to: ${screenshotPath}`);

  console.log('\n--- Opening the first paper to inspect its Download control ---');
  const firstRow = selectors.referenceRows(page).first();
  const rowClickable = await firstRow.isVisible().catch(() => false);

  if (!rowClickable) {
    console.log('No row available to open — skipping paper-detail inspection.');
  } else {
    await selectors.goButtonForRow(firstRow).click();

    const detailLoaded = await selectors.paperDetailLoaded(page).first()
      .waitFor({ state: 'visible', timeout: 20000 })
      .then(() => true)
      .catch(() => false);
    console.log('Paper detail page loaded:', detailLoaded);

    if (detailLoaded) {
      const title = await selectors.paperTitle(page).innerText().catch((err) => `ERROR: ${err.message}`);
      console.log('Detected title:', title);

      console.log('\nWaiting for the Documents section to actually finish loading (separate async fetch from the page shell)...');
      const documentsAppeared = await page.getByText(/^documents:?$/i).first()
        .waitFor({ state: 'visible', timeout: 15000 })
        .then(() => true)
        .catch(() => false);
      console.log('Documents label appeared within 15s:', documentsAppeared);
      await page.waitForLoadState('networkidle', { timeout: 8000 }).catch(() => {
        console.log('(networkidle wait timed out, continuing anyway)');
      });

      console.log('\n--- Every element whose text OR aria-label contains "download" (case-insensitive) ---');
      const candidates = await page.evaluate(() => {
        const norm = (s) => (s || '').replace(/\s+/g, ' ').trim();
        return Array.from(document.querySelectorAll('body *'))
          .filter((el) => {
            const text = norm(el.textContent);
            const ariaLabel = norm(el.getAttribute('aria-label'));
            const title = norm(el.getAttribute('title'));
            // Only leaf-ish matches (own text, not a huge container) or
            // elements whose aria-label/title mentions download.
            const ownTextOnly = el.children.length === 0 ? text : '';
            return /download/i.test(ownTextOnly) || /download/i.test(ariaLabel) || /download/i.test(title);
          })
          .map((el) => ({
            tag: el.tagName.toLowerCase(),
            role: el.getAttribute('role'),
            text: norm(el.textContent).slice(0, 60),
            ariaLabel: el.getAttribute('aria-label'),
            title: el.getAttribute('title'),
            className: (el.className || '').toString().slice(0, 80),
          }));
      }).catch((err) => [{ tag: 'ERROR', text: err.message }]);

      candidates.forEach((c, i) => {
        console.log(`  [${i}] <${c.tag}${c.role ? ` role="${c.role}"` : ''}> text="${c.text}" aria-label="${c.ariaLabel || ''}" title="${c.title || ''}" class="${c.className}"`);
      });
      if (candidates.length === 0) {
        console.log('  (no elements found mentioning "download" at all — the button may use an icon with no text/aria-label, or the row has no PDF)');
      }

      console.log('\n--- Region around "Documents" text (up to 2500 chars) ---');
      const docsHtml = await page.evaluate(() => {
        const norm = (s) => (s || '').replace(/\s+/g, ' ').trim();
        const el = Array.from(document.querySelectorAll('body *'))
          .find((e) => e.children.length === 0 && /^documents:?$/i.test(norm(e.textContent)));
        if (!el) return null;
        // Walk up a couple levels to get the surrounding table/section.
        const container = el.closest('table')?.parentElement || el.parentElement?.parentElement || el.parentElement;
        return container ? container.outerHTML : el.outerHTML;
      }).catch((err) => `ERROR: ${err.message}`);
      console.log(docsHtml ? docsHtml.slice(0, 2500) : '(could not find a "Documents" label on this page)');

      const paperScreenshotPath = path.join(__dirname, 'logs', 'debug-paper-screenshot.png');
      await page.screenshot({ path: paperScreenshotPath, fullPage: true });
      console.log(`\nPaper page screenshot written to: ${paperScreenshotPath}`);
    }
  }

  console.log('\n--- Done. Browser window left open for manual inspection. Press Ctrl+C to exit. ---');
}

main().catch((err) => {
  console.error('debug-inspect.js failed:', err);
  process.exit(1);
});
