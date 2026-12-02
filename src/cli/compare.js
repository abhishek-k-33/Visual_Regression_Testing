import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import pixelmatch from 'pixelmatch';
import { PNG } from 'pngjs';
import { snapshotFiles } from './naming.js';
import { promoteStylesSidecar, stylesPathFor, fitsFileName, removeIfExists } from './styles/sidecar.js';
import { explainSnapshot } from './explain/snapshot.js';

/** pixelmatch per-pixel colour sensitivity (0 = exact, 1 = lenient) used by default. */
export const DEFAULT_PIXELMATCH_THRESHOLD = 0.1;

/**
 * Pads a PNG image to target dimensions if it is smaller than maxWidth or maxHeight.
 * The padded canvas is transparent (RGBA: 0, 0, 0, 0).
 *
 * @param {PNG} png - Original decoded PNG instance
 * @param {number} targetWidth - Width to pad to
 * @param {number} targetHeight - Height to pad to
 * @returns {PNG} The padded PNG instance or original if already matching
 */
export function padImage(png, targetWidth, targetHeight) {
  if (png.width === targetWidth && png.height === targetHeight) {
    return png;
  }

  const padded = new PNG({ width: targetWidth, height: targetHeight });
  // PNG instances in pngjs default to all zeros (transparent RGBA: 0, 0, 0, 0)
  PNG.bitblt(png, padded, 0, 0, png.width, png.height, 0, 0);
  return padded;
}

/**
 * Compares two PNG buffers pixel-by-pixel, automatically normalizing canvas dimensions.
 *
 * @param {Buffer} baselineBuffer - Baseline PNG file buffer
 * @param {Buffer} currentBuffer - Current screenshot PNG file buffer
 * @param {object} [options={}] - Comparison options
 * @param {number} [options.threshold=0.1] - Pixelmatch color sensitivity threshold (0 to 1)
 * @returns {object} Comparison results and diff PNG
 */
export function compareImages(baselineBuffer, currentBuffer, options = {}) {
  const img1 = PNG.sync.read(baselineBuffer);
  const img2 = PNG.sync.read(currentBuffer);

  const maxWidth = Math.max(img1.width, img2.width);
  const maxHeight = Math.max(img1.height, img2.height);

  const padded1 = padImage(img1, maxWidth, maxHeight);
  const padded2 = padImage(img2, maxWidth, maxHeight);

  const diff = new PNG({ width: maxWidth, height: maxHeight });
  const pixelmatchThreshold = options.threshold !== undefined ? options.threshold : DEFAULT_PIXELMATCH_THRESHOLD;

  const mismatchedPixels = pixelmatch(
    padded1.data,
    padded2.data,
    diff.data,
    maxWidth,
    maxHeight,
    {
      threshold: pixelmatchThreshold,
      includeAA: false, // detect anti-aliasing to avoid false positive edge blur
      diffColor: [255, 0, 0], // highlight differences in bright red
      diffColorAlt: [255, 0, 0]
    }
  );

  const totalPixels = maxWidth * maxHeight;
  const mismatchPercentage = totalPixels > 0
    ? Number(((mismatchedPixels / totalPixels) * 100).toFixed(4))
    : 0;

  return {
    mismatchedPixels,
    totalPixels,
    mismatchPercentage,
    diffPng: diff,
    diffBuffer: PNG.sync.write(diff),
    dimensions: {
      baseline: { width: img1.width, height: img1.height },
      current: { width: img2.width, height: img2.height },
      diff: { width: maxWidth, height: maxHeight },
      padded: img1.width !== img2.width || img1.height !== img2.height
    }
  };
}

/**
 * Recorded as baseline_sha256 when a run found no baseline at all, so approval can
 * later require that there still is none (independent of the snapshot's status).
 */
export const NO_BASELINE = 'none';

/**
 * @param {Buffer} buffer
 * @returns {string} Hex SHA-256 digest
 */
export function sha256(buffer) {
  return crypto.createHash('sha256').update(buffer).digest('hex');
}

/**
 * Compares a single captured snapshot against its baseline master.
 * Handles initial baseline promotion if no baseline exists yet.
 *
 * @param {object} snapshot - Captured snapshot metadata
 * @param {string} snapshot.route - Page route
 * @param {string} snapshot.viewport - Viewport name
 * @param {string} snapshot.filepath - Current screenshot filepath
 * @param {object} options - Execution options
 * @param {string} options.baselinesDir - Directory where approved baselines live
 * @param {string} options.diffDir - Directory where diff images should be saved
 * @param {number} [options.allowedThreshold=0.01] - Max allowed mismatch percentage ratio (0.01 = 1%)
 * @param {number} [options.pixelmatchThreshold=0.1] - Color sensitivity for pixelmatch
 * @param {boolean} [options.createMissingBaselines=true] - When false (strict/CI mode), a missing
 *   baseline is reported as MISSING_BASELINE instead of being created from the current screenshot
 * @param {string|null} [snapshot.stylesPath] - The screenshot's styles sidecar, if capture wrote one
 * @param {{ enabled: boolean, timeoutMs?: number }} [options.explain] - "What changed": when given,
 *   a DIFF gets <name>.changes.json next to the screenshot (see explain/snapshot.js), and the
 *   result changesPath, explanation (the --json summary), explainLines (for the terminal) and
 *   explainWarning (set when explaining failed). Never changes the status. With enabled false, no
 *   styles sidecar is copied into the run or promoted to a baseline (stale ones are removed).
 * @returns {object} Snapshot comparison record. baselineSnapshotPath is a per-run copy of the
 *   compared baseline; baselineSha256 lets approval detect that the shared baseline moved on.
 *   stylesPath / baselineStylesPath are the sidecars of the screenshot and of that baseline copy
 *   (null when there is none). Promoting a screenshot (NEW_BASELINE) promotes its sidecar too, or
 *   removes a stale one (see promoteStylesSidecar).
 */
export function compareSnapshot(snapshot, options) {
  const { route, viewport, filepath: currentPath } = snapshot;
  const baselinesDir = options.baselinesDir;
  const diffDir = options.diffDir;
  const allowedThresholdRatio = options.allowedThreshold !== undefined ? options.allowedThreshold : 0.01;
  const allowedPercentage = allowedThresholdRatio * 100;

  fs.mkdirSync(baselinesDir, { recursive: true });
  fs.mkdirSync(diffDir, { recursive: true });

  const files = snapshotFiles(route, viewport);
  const filename = files.png;
  const baselinePath = path.join(baselinesDir, filename);
  const diffPath = path.join(diffDir, files.diff);
  // The snapshot's own styles sidecar (capture.js), if it wrote one.
  const stylesPath = snapshot.stylesPath && fs.existsSync(snapshot.stylesPath) ? snapshot.stylesPath : null;
  // Copy of the exact baseline this run compared against. storage/baselines/ keeps
  // changing as later runs are approved; the run's own record must not.
  // Kept in a subfolder so it can't collide with another viewport's screenshot.
  const baselineSnapshotPath = path.join(diffDir, 'baselines', filename);
  // "What changed" of a DIFF, next to the screenshot. Any older one (a reused run id) goes
  // first: only this comparison may leave one.
  const changesPath = path.join(path.dirname(currentPath), files.changes);
  // Best effort: "what changed" must never fail a comparison (explainSnapshot reports it).
  try {
    if (fitsFileName(changesPath)) removeIfExists(changesPath);
  } catch {
    // e.g. a directory in the way: explaining a DIFF then fails with a warning
  }
  const noExplanation = { changesPath: null, explanation: null, explainLines: [], explainWarning: null };
  // explain off: no sidecar is copied into the run or promoted to a baseline (page text
  // must not travel in the CI artifact). Without the option (older callers): as before.
  const stylesEnabled = options.explain?.enabled !== false;

  // No baseline yet: either adopt the current screenshot (local first run) or,
  // in strict mode, fail so CI can never "pass" by comparing a page to itself.
  if (!fs.existsSync(baselinePath)) {
    // Nothing is compared, so there is no per-run baseline copy: a sidecar of one left by
    // an earlier run with the same id would describe a baseline this run never saw.
    try {
      const staleCopyStyles = stylesPathFor(baselineSnapshotPath);
      if (fitsFileName(staleCopyStyles)) removeIfExists(staleCopyStyles);
    } catch {
      // best effort, like changes.json above; the importer ignores unlisted sidecars anyway
    }
    const createBaseline = options.createMissingBaselines !== false;
    const currentSha256 = createBaseline ? sha256(fs.readFileSync(currentPath)) : null;
    let promotedStyles = null;
    if (createBaseline) {
      fs.copyFileSync(currentPath, baselinePath);
      promotedStyles = promoteStylesSidecar(currentPath, baselinePath, { pngSha256: currentSha256, enabled: stylesEnabled });
    }
    return {
      // NEW_BASELINE: the baseline *is* this run's screenshot. MISSING: there is none.
      baselineSnapshotPath: createBaseline ? currentPath : null,
      baselineSha256: createBaseline ? currentSha256 : NO_BASELINE,
      baselineStylesPath: promotedStyles ? stylesPath : null,
      route,
      viewport,
      baselinePath,
      currentPath,
      stylesPath,
      diffPath: null,
      mismatchedPixels: 0,
      totalPixels: 0,
      mismatchPercentage: 0,
      status: createBaseline ? 'NEW_BASELINE' : 'MISSING_BASELINE',
      dimensions: null,
      ...noExplanation
    };
  }

  // Baseline exists: execute pixel-by-pixel comparison
  const baselineBuffer = fs.readFileSync(baselinePath);
  const baselineSha256 = sha256(baselineBuffer);
  fs.mkdirSync(path.dirname(baselineSnapshotPath), { recursive: true });
  fs.writeFileSync(baselineSnapshotPath, baselineBuffer);
  // The baseline's sidecar goes with the copy, only when it is valid and describes
  // exactly this baseline (an older baseline, or one captured before sidecars existed,
  // has none: "what changed" is then unavailable for this snapshot).
  const baselineStylesPath = promoteStylesSidecar(baselinePath, baselineSnapshotPath, { pngSha256: baselineSha256, enabled: stylesEnabled });
  const currentBuffer = fs.readFileSync(currentPath);

  const comparison = compareImages(baselineBuffer, currentBuffer, {
    threshold: options.pixelmatchThreshold
  });

  // Write diff image to disk
  fs.writeFileSync(diffPath, comparison.diffBuffer);

  const isMatch = comparison.mismatchedPixels === 0 || comparison.mismatchPercentage <= allowedPercentage;
  const status = isMatch ? 'MATCH' : 'DIFF';

  let explained = noExplanation;
  // explain.enabled false: nothing at all, the result is exactly as without explain.
  if (status === 'DIFF' && options.explain?.enabled) {
    // The decoded diff image is used here and dropped: it is not part of the result.
    const out = explainSnapshot({
      diffImage: comparison.diffPng,
      dimensions: comparison.dimensions,
      changesPath,
      stylesPath,
      currentSha256: sha256(currentBuffer),
      // The run's copy (checked against this baseline when it was made), else the shared one.
      baselineStylesPaths: [baselineStylesPath, fitsFileName(stylesPathFor(baselinePath)) ? stylesPathFor(baselinePath) : null],
      baselineSha256,
      explain: options.explain
    });
    explained = { changesPath: out.changesPath, explanation: out.explanation, explainLines: out.lines, explainWarning: out.warning };
  }

  return {
    route,
    viewport,
    baselinePath,
    baselineSnapshotPath,
    baselineSha256,
    baselineStylesPath,
    currentPath,
    stylesPath,
    diffPath,
    mismatchedPixels: comparison.mismatchedPixels,
    totalPixels: comparison.totalPixels,
    mismatchPercentage: comparison.mismatchPercentage,
    status,
    dimensions: comparison.dimensions,
    ...explained
  };
}
