import crypto from 'node:crypto';
import fs from 'node:fs'; // import node file system
import path from 'node:path';// import node path
// Playwright (chromium: the engine Google Chrome is built on, driven headless) is loaded
// in captureScreenshots, not here: it is most of the CLI's start-up time, and --help,
// --version, serve and install-browsers never need it.

export { getRouteSlug, getSnapshotFilename } from './naming.js';
import { snapshotFiles } from './naming.js';
import { EXPLAIN_DEFAULTS } from './config.js';
import { STYLE_PROPERTIES } from './styles/properties.js';
import { collectStyles } from './styles/collect.js';
import { buildStylesDocument, fitStylesToLimit, writeStylesFile, fitsFileName, removeIfExists } from './styles/sidecar.js';
import { STYLES_LIMITS, validateStyles } from '../shared/schemas.js';
import { CliError } from './errors.js';
import { redactUrl, redactUrlsInText } from './display.js';
import { sanitizeMessage } from './result.js';
import { cliCommand } from './invocation.js';

const firstLine = (err) => String(err?.message ?? err).split('\n')[0];

/**
 * The error to throw when Chromium fails to launch: BROWSER_MISSING (with the command
 * that fixes it) when the browser or its system libraries are not installed,
 * otherwise the original error.
 *
 * @param {unknown} err
 * @returns {unknown}
 */
export function toLaunchError(err) {
  const message = String(err?.message ?? err);
  if (message.includes("Executable doesn't exist")) {
    return new CliError('BROWSER_MISSING',
      `Playwright's Chromium is not installed (${firstLine(err)}). Install it with: ${cliCommand()} install-browsers`, { cause: err });
  }
  if (message.includes('Host system is missing dependencies')) {
    return new CliError('BROWSER_MISSING',
      `Chromium cannot start: the host system is missing libraries it needs. Install them with: ${cliCommand()} install-browsers --with-deps`, { cause: err });
  }
  return err;
}

/**
 * The error to throw when page.goto fails: NAVIGATION_FAILED naming the (redacted)
 * URL, except when the browser itself went away, which is not the site's fault and
 * stays an internal error.
 *
 * @param {unknown} err
 * @param {string} url
 * @returns {unknown}
 */
export function toNavigationError(err, url) {
  const message = String(err?.message ?? err);
  if (/Target page, context or browser has been closed|Target closed|Browser has been closed/i.test(message)) {
    return new CliError('INTERNAL', `The browser closed while loading ${redactUrl(url)}: ${redactUrlsInText(firstLine(err))}`, { cause: err });
  }
  // First line only: the rest is Playwright's call log. Redacted: the URL can carry
  // credentials, and this message ends up in logs and the JSON result.
  return new CliError('NAVIGATION_FAILED', `Could not load ${redactUrl(url)}: ${redactUrlsInText(firstLine(err))}`, { cause: err });
}

/** Closes a page context or the browser; a failure is a warning, never the run's error. */
async function closeQuietly(target, what) {
  try {
    await target.close();
  } catch (err) {
    console.warn(`  [WARN] Could not close the ${what}: ${sanitizeMessage(firstLine(err))}`);
  }
}

/**
 * Throws (INVALID_ARGUMENT) unless the run id is safe to use as a folder name.
 *
 * @param {string} runId
 */
export function assertValidRunId(runId) {
  if (typeof runId !== 'string' || !/^[a-zA-Z0-9_-]+$/.test(runId)) {
    throw new CliError('INVALID_ARGUMENT', `Invalid runId "${runId}": must contain only alphanumeric characters, dashes, and underscores.`);
  }
}

/**
 * CSS injected into every page to ensure deterministic captures:
 * - Freezes all CSS animations and transitions
 * - Hides the typing caret
 * (maskSelectors are not handled here: they are painted as black boxes by
 * page.screenshot's `mask` option, see MASK_COLOR.)
 *
 * @returns {string} Injected CSS string
 */
export const MASK_COLOR = '#000000';

export function buildDeterministicStyle() {// this function mutes the css
  const css = `
    *, *::before, *::after {
      -webkit-transition: none !important;
      -moz-transition: none !important;
      -o-transition: none !important;
      -ms-transition: none !important;
      transition: none !important;
      -webkit-animation: none !important;
      -moz-animation: none !important;
      -o-animation: none !important;
      -ms-animation: none !important;
      animation: none !important;
      caret-color: transparent !important;
      scroll-behavior: auto !important;
    }
  `;// this is a custome block of css which is designed to block all the animations on a website .
  // this first line applies the css to each element of the webpage. * in css means all 

  return css;
}

/**
 * Fails fast, naming the offending entry, if a maskSelectors entry isn't a valid
 * Playwright selector (pseudo-elements such as ::after are not supported).
 *
 * @param {import('playwright').Page} page
 * @param {string[]} [maskSelectors]
 */
async function assertValidMaskSelectors(page, maskSelectors = []) {
  for (const [i, selector] of maskSelectors.entries()) {
    try {
      await page.locator(selector).count();
    } catch (err) {
      throw new CliError('CONFIG_INVALID', `maskSelectors[${i}] "${selector}" is not a valid selector: ${firstLine(err)}`, { cause: err });
    }
  }
}

/**
 * Collects the page's computed styles (see styles/collect.js). The sidecar is extra
 * data: a failure is a warning and the snapshot simply has no sidecar.
 *
 * @returns {Promise<object|null>}
 */
async function collectStylesSafely(page, maskSelectors, explain, label) {
  try {
    return await collectStyles(page, {
      props: STYLE_PROPERTIES,
      maskSelectors,
      maxElements: explain.maxElements,
      timeoutMs: explain.timeoutMs ?? EXPLAIN_DEFAULTS.timeoutMs,
      limits: STYLES_LIMITS
    });
  } catch (err) {
    console.warn(`  [WARN] No styles sidecar for ${label}: could not read the page's styles (${sanitizeMessage(firstLine(err))})`);
    return null;
  }
}

/**
 * Writes <name>.styles.json for the screenshot just taken (png: its bytes), checked
 * against the same validator every reader uses. A failure is a warning.
 *
 * @returns {string|null} The sidecar's path, or null when none was written
 */
function writeStylesSidecar(stylesPath, collected, { png, viewport }, label) {
  try {
    const pngSha256 = crypto.createHash('sha256').update(png).digest('hex');
    const doc = buildStylesDocument(collected, { pngSha256, viewport });
    const { doc: fitted, text } = fitStylesToLimit(doc);
    validateStyles(fitted);
    writeStylesFile(stylesPath, text);
    return stylesPath;
  } catch (err) {
    console.warn(`  [WARN] No styles sidecar for ${label}: ${sanitizeMessage(firstLine(err))}`);
    return null;
  }
}

/**
 * Captures screenshots for all configured routes and viewports.
 *
 * @param {object} config - Validated configuration object
 * @param {object} [options={}] - Execution options
 * @param {string} [options.runId] - Run ID folder name (defaults to "run_<timestamp>")
 * @param {string} [options.outputDir] - Base output directory (defaults to config.storageDir/runs)
 * @param {Function} [options.onProgress] - Callback invoked after each screenshot
 * @param {number} [options.navigationTimeout=30000] - Max ms for the page's load event (failing this aborts the capture)
 * @param {number} [options.networkIdleTimeout=10000] - Max ms to additionally wait for network idle (best effort)
 * @param {(page: import('playwright').Page, snap: object) => Promise<void>|void} [options.onPage] - Called for
 *   every route/viewport once the page is ready (deterministic CSS applied, styles collected), right before
 *   the screenshot. snap: { runId, route, viewport, width, height, url, filename, filepath, files }.
 *   It must not change the page; an error from it fails the capture.
 * @returns {Promise<Array<object>>} Array of captured snapshot results. stylesPath is the snapshot's
 *   styles sidecar (<name>.styles.json next to the PNG), or null when explain is off or collection failed.
 */
export async function captureScreenshots(config, options = {}) {
  const runId = options.runId || `run_${Date.now()}`;
  assertValidRunId(runId);
  const navigationTimeout = options.navigationTimeout ?? 30000;
  const networkIdleTimeout = options.networkIdleTimeout ?? 10000;
  const baseStorage = options.outputDir || path.resolve(process.cwd(), config.storageDir || 'storage', 'runs');
  const targetDir = path.resolve(baseStorage, runId);

  fs.mkdirSync(targetDir, { recursive: true });

  const deterministicCss = buildDeterministicStyle();
  const explain = config.explain ?? EXPLAIN_DEFAULTS;
  const { chromium, errors: playwrightErrors } = await import('playwright');
  let browser;
  try {
    browser = await chromium.launch({ headless: true });
  } catch (err) {
    throw toLaunchError(err);
  }
  const results = [];
  let masksChecked = false;

  try {
    for (const route of config.routes) {
      const fullUrl = `${config.baseUrl}${route}`;

      for (const viewport of config.viewports) {
        const context = await browser.newContext({
          viewport: {
            width: viewport.width,
            height: viewport.height
          },
          deviceScaleFactor: 1
        });

        const page = await context.newPage();

        try {
          // The load event is required: a page that can't load is a real failure.
          try {
            await page.goto(fullUrl, { waitUntil: 'load', timeout: navigationTimeout });
          } catch (navErr) {
            throw toNavigationError(navErr, fullUrl);
          }

          // Network idle is best effort. Pages with analytics beacons, long-polling or
          // websockets never go idle; for those, capture the already-loaded page.
          let networkIdle = true;
          try {
            await page.waitForLoadState('networkidle', { timeout: networkIdleTimeout });
          } catch (idleErr) {
            if (!(idleErr instanceof playwrightErrors.TimeoutError)) throw idleErr;
            networkIdle = false;
          }

          if (!masksChecked) {
            await assertValidMaskSelectors(page, config.maskSelectors);
            masksChecked = true;
          }

          // Inject deterministic styles to freeze animations and hide the caret
          await page.addStyleTag({ content: deterministicCss });

          // Brief pause to allow any synchronous style recalculation
          await page.waitForTimeout(200);

          const files = snapshotFiles(route, viewport.name);
          const filename = files.png;
          const filepath = path.join(targetDir, filename);
          // A screenshot name close to 255 bytes leaves no room for ".styles.json": no sidecar.
          const stylesPath = fitsFileName(files.styles) ? path.join(targetDir, files.styles) : null;

          // Computed styles for "what changed", read BEFORE the screenshot: page.screenshot
          // adds its own overlay elements to paint the masks, which must not be recorded.
          const collected = explain.enabled && stylesPath
            ? await collectStylesSafely(page, config.maskSelectors, explain, `${route} @ ${viewport.name}`)
            : null;

          if (typeof options.onPage === 'function') {
            await options.onPage(page, {
              runId, route, viewport: viewport.name, width: viewport.width, height: viewport.height,
              url: fullUrl, filename, filepath, files
            });
          }

          // Full page capture. Masked elements are painted over with solid black boxes;
          // unlike hiding them with CSS this also covers canvases, iframes and elements
          // whose inline styles would override an injected rule.
          const png = await page.screenshot({
            path: filepath,
            fullPage: true,
            mask: (config.maskSelectors || []).map((selector) => page.locator(selector)),
            maskColor: MASK_COLOR
          });

          const writtenStyles = collected
            ? writeStylesSidecar(stylesPath, collected, { png, viewport }, `${route} @ ${viewport.name}`)
            : null;
          // A reused run id must not leave an older run's sidecar next to this screenshot.
          if (!writtenStyles && stylesPath) removeIfExists(stylesPath);

          const snapshotResult = {
            runId,
            route,
            viewport: viewport.name,
            width: viewport.width,
            height: viewport.height,
            filepath,
            filename,
            stylesPath: writtenStyles,
            url: fullUrl,
            networkIdle
          };

          results.push(snapshotResult);

          if (typeof options.onProgress === 'function') {
            options.onProgress(snapshotResult);
          }
        } finally {
          await closeQuietly(context, 'browser context');
        }
      }
    }
  } finally {
    await closeQuietly(browser, 'browser');
  }

  return results;
}
