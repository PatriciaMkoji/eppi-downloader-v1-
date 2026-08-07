'use strict';

/**
 * selectors.js
 * ---------------------------------------------------------------------------
 * EVERY assumption this project makes about EPPI Reviewer Web's DOM,
 * navigation, or workflow lives in this one file.
 *
 * These were originally written without live access to your account.
 * They've since been reconciled against a real Playwright Codegen
 * recording of your actual login → filter → download workflow, and
 * updated in place — sections marked CONFIRMED reflect real observed
 * behaviour rather than a guess. Anything still marked ASSUMPTION has
 * not yet been exercised against your account and may need adjusting.
 *
 * Guidance for editing after Codegen:
 *   - Prefer role/text-based locators (getByRole/getByText) over CSS.
 *   - Each function receives a Playwright `page` and returns a Locator
 *     (or array of Locators) — never a raw string. Callers never touch
 *     CSS directly. ONE exception: currentListLabelText() returns a
 *     string directly, because it has to try two different underlying
 *     element types (see its own comment for why).
 *   - Keep functions pure: no waiting/clicking here, just locating.
 *     navigator.js and downloader.js own the actual interactions/waits.
 * ---------------------------------------------------------------------------
 */

const selectors = {
  /**
   * True once the reference list screen has finished loading — meaning
   * at least one reference row with a "Go" button is actually visible.
   *
   * PREVIOUSLY this checked for any <table>, which turned out to be a
   * false positive: landing on eppi.ioe.ac.uk/eppireviewer-web/Main after
   * login opens on the "Review home" tab, which also contains a table
   * (review stats), not the reference list. That made this check pass
   * while zero actual rows existed. Fixed by requiring the same
   * has-a-Go-button condition referenceRows() uses.
   */
  referenceListLoaded(page) {
    return page.getByRole('row').filter({ has: page.getByRole('button', { name: 'GO', exact: true }) }).first();
  },

  /**
   * CONFIRMED: the top-of-page tab that switches from "Review home" (the
   * default landing tab post-login) to the References screen where rows
   * with Go buttons actually live.
   */
  referencesTab(page) {
    return page.getByRole('link', { name: 'References', exact: true })
      .or(page.getByRole('tab', { name: 'References', exact: true }))
      .or(page.getByRole('button', { name: 'References', exact: true }));
  },

  /**
   * Returns a Locator matching ALL currently visible reference rows.
   * Row discovery must always be dynamic — never index by nth() against
   * a hardcoded count. Callers iterate this locator's count at runtime.
   *
   * CONFIRMED (from a real Codegen recording and a live debug dump): the
   * per-row control is a button with the EXACT accessible name "GO". A
   * loose case-insensitive /go/i match was tried first and turned out to
   * also match the page's "Logout" button (contains "go" as a
   * substring) — exact matching avoids that false positive.
   */
  referenceRows(page) {
    return page.getByRole('row').filter({ has: page.getByRole('button', { name: 'GO', exact: true }) });
  },

  /**
   * Given a row Locator, returns the clickable "Go" control for that row.
   */
  goButtonForRow(row) {
    return row.getByRole('button', { name: 'GO', exact: true });
  },

  /**
   * Given a row Locator, returns the best-effort title text for logging/
   * filenames BEFORE navigating into the paper (used as a fallback if the
   * detail page's title element can't be found).
   */
  titleForRow(row) {
    return row.getByRole('cell').first();
  },

  /**
   * True once a single paper/reference's detail view has finished loading
   * after clicking "Go".
   *
   * CONFIRMED BUG FIX: this used to wait for an <h1>-level heading,
   * assuming the paper's title was marked up that way. A real failure
   * showed the page had loaded perfectly (confirmed via the auto-saved
   * error screenshot — full title, abstract, Documents table all
   * visible) but the script still timed out waiting, because "Item
   * Details" — the STATIC page-level header, not anything paper-specific
   * — is the actual level-1 heading. Fixed by instead waiting for the
   * "Item <N> of <total>" counter shown near the top-left of this
   * screen, which is genuinely per-paper and always present once loaded.
   */
  paperDetailLoaded(page) {
    return page.getByText(/^Item\s+\d+\s+of\s+\d+/i);
  },

  /**
   * The paper's title element on the detail page (used for filenames).
   * Same root cause as paperDetailLoaded above: it's a real heading tag,
   * just not level 1 — "Item Details" occupies that level as the
   * page's static header. Rather than guess a specific level, this
   * matches any heading tag that ISN'T that known static text.
   */
  paperTitle(page) {
    return page.locator('h1, h2, h3, h4, h5').filter({ hasNotText: 'Item Details' }).first();
  },

  /**
   * CORRECTED: earlier comment here claimed the Download control has no
   * separate loading step. A live debug-inspect.js run proved that
   * wrong — the "Documents:" table is populated by its own async fetch
   * that finishes AFTER paperDetailLoaded() (the "Item N of M" counter)
   * is already visible. Checking downloadButton() immediately after that
   * is a race: it read "no PDF attached" for a paper (id 130428540) that
   * a screenshot moments later showed clearly HAS a PDF with a working
   * Download button. Callers must wait on documentsSectionLoaded() first.
   */
  documentsSectionLoaded(page) {
    return page.getByText('Documents:', { exact: false });
  },

  /**
   * A paper's detail page shows a "Download" control inside the
   * Documents table's Actions column once that table has finished
   * loading (see documentsSectionLoaded above) — may be a <button> or
   * an <a> depending on exact markup, so this accepts either role.
   */
  downloadButton(page) {
    return page.getByRole('button', { name: 'Download', exact: true })
      .or(page.getByRole('link', { name: 'Download', exact: true }));
  },

  /**
   * CONFIRMED (from a real screenshot of the Item Details screen): the
   * top nav bar there has no "References" tab at all — that tab only
   * exists on the References LIST screen. Instead there's a "Close/back"
   * control next to the refresh icon that returns to the list while
   * preserving its filter/pagination state. returnToList() in
   * navigator.js should try this FIRST, before ever falling back to
   * referencesTab() (which will never be visible from this screen) or a
   * full page reload.
   */
  closeBackButton(page) {
    return page.getByRole('link', { name: /close\s*\/\s*back/i })
      .or(page.getByRole('button', { name: /close\s*\/\s*back/i }))
      .or(page.getByText(/close\s*\/\s*back/i));
  },

  /**
   * CONFIRMED (from a real page dump): the reference list is paginated
   * 100 rows at a time ("Page: 1 of 3", "Showing 100 items of 272") via
   * a "Next" page-link button — separate from the per-paper Item
   * Details "Next" button, and only present on the list screen so
   * there's no collision between the two. Nothing in the codebase was
   * clicking this, so a run against 272 items would silently stop after
   * the first 100 rows once index.js's rowIndex reached the DOM's
   * current row count.
   */
  listNextPageButton(page) {
    return page.getByRole('button', { name: 'Next', exact: true })
      .or(page.getByRole('link', { name: 'Next', exact: true }));
  },

  /**
   * NO LONGER USED by downloader.js — kept only as a documented dead end.
   * Five straight live runs proved this never becomes visible: the popup
   * tab (blob:https://eppi.ioe.ac.uk/...) is Chromium's own built-in PDF
   * viewer, and its toolbar (download/print icons, top-right) is drawn
   * by the PDFium plugin surface itself, not exposed as a queryable DOM/
   * accessibility element under ANY of these selectors regardless of how
   * it's targeted. downloader.js now reads the PDF bytes directly from
   * the popup's blob: URL via fetch() instead of clicking anything here.
   */
  pdfViewerDownloadButton(viewerPage) {
    return viewerPage.getByRole('button', { name: 'Download' })
      .or(viewerPage.locator('[title="Download"]'))
      .or(viewerPage.locator('#download'));
  },

  /**
   * Returns the CURRENT TEXT of every "Showing ___" element/input value
   * on the page, normalized and joined — as a plain string, not a
   * Locator (unlike every other function here). Callers just check
   * whether their target text appears anywhere in the result.
   *
   * This went through two failed narrower attempts before landing here:
   *   1. getByText() with an anchored regex — matched nothing at all,
   *      even when the label was visibly correct on screen. Root cause:
   *      the regex used a literal space character, but EPPI appears to
   *      render this label with non-breaking spaces, which a literal
   *      " " in a JS regex does not match even though it's visually
   *      identical.
   *   2. Restricting to text ending in "." to disambiguate from the
   *      "Showing 100 items of 272" pagination counter — unnecessary
   *      complexity, since the counter will just never happen to
   *      contain whatever code-group name we're actually looking for.
   *
   * Fixed by doing the whole scan inside page.evaluate() (so we use the
   * browser's own regex engine and \s, which correctly matches
   * non-breaking spaces), normalizing ALL whitespace to single regular
   * spaces before comparing, and gathering every "Showing"-prefixed
   * candidate (both leaf-element text and input/textarea values) rather
   * than trying to pick one "correct" element in advance.
   */
  async currentListLabelText(page) {
    const candidates = await page.evaluate(() => {
      const normalize = (s) => (s || '').replace(/\s+/g, ' ').trim();

      const leafTextMatches = Array.from(document.querySelectorAll('body *'))
        .filter((el) => el.childElementCount === 0)
        .map((el) => normalize(el.textContent))
        .filter((t) => /^showing/i.test(t));

      const inputValueMatches = Array.from(document.querySelectorAll('input, textarea'))
        .map((el) => normalize(el.value))
        .filter((t) => /^showing/i.test(t));

      return [...leafTextMatches, ...inputValueMatches];
    }).catch(() => []);

    return candidates.join(' | ');
  },

  /**
   * Returns the total reference count from the reliable "Showing 100
   * items of <total>" pagination text (NOT the flaky group-name label
   * above — see currentListLabelText's comment). CONFIRMED across
   * multiple real runs to track the active filter correctly and
   * consistently, even when the group-name label itself failed to
   * populate. Returns null if it can't be found/parsed.
   */
  async totalReferenceCount(page) {
    const text = await page.evaluate(() => {
      const normalize = (s) => (s || '').replace(/\s+/g, ' ').trim();
      const match = Array.from(document.querySelectorAll('body *'))
        .filter((el) => el.childElementCount === 0)
        .map((el) => normalize(el.textContent))
        .find((t) => /^showing\s+\d+\s+items?\s+of\s+\d+/i.test(t));
      return match || '';
    }).catch(() => '');

    const parsed = text.match(/of\s+(\d+)/i);
    return parsed ? parseInt(parsed[1], 10) : null;
  },

  /**
   * Login screen: presence indicates the session is not authenticated
   * (either first run, or storage state expired).
   * ASSUMPTION: a username/email field is present on the login form.
   */
  loginFormPresent(page) {
    return page.getByLabel(/username|email/i);
  },

  /**
   * Something on the reference list / dashboard that only appears once
   * logged in, used to confirm a restored session is still valid, and to
   * detect completion of manual login. Matches the References screen
   * from your screenshot (a data table plus the top navigation tabs).
   */
  loggedInMarker(page) {
    return page.getByRole('table').first()
      .or(page.getByRole('link', { name: 'References', exact: true }));
  },
};

module.exports = selectors;
