import fs from 'node:fs';
import { diffRegions } from './regions.js';
import { explainChanges, fitChanges } from './explain.js';
import { explanationSummary, summaryLines } from './format.js';
import { readStylesSidecar, fitsFileName, removeIfExists, writeStylesFile } from '../styles/sidecar.js';
import { CHANGES_LIMITS, validateChanges } from '../../shared/schemas.js';

/**
 * "What changed" for one DIFF snapshot, as compare.js runs it: regions of the diff
 * image, the two styles sidecars (loaded and checked here), explainChanges, and
 * <name>.changes.json written atomically next to the current screenshot.
 *
 * It never throws and never changes the test result. When something goes wrong inside
 * (a bug, or explain.timeoutMs passing), no changes.json is written (an older one at
 * that path is removed), the result has explanation: null, and `warning` says why; the
 * CLI prints it. A missing, stale or invalid sidecar is not a failure: the document is
 * written with status "unavailable" and its reason, and still lists the regions.
 *
 * With explain.enabled false it does nothing at all (not even the regions): "off" means
 * no file and no explanation, exactly as before 1.1.0. (compare.js does not even call it.)
 *
 * @param {object} input
 * @param {{ width: number, height: number, data: Uint8Array }} input.diffImage - Decoded diff PNG
 * @param {{ baseline: { width, height }, current: { width, height } }} input.dimensions
 * @param {string} input.changesPath - Where to write <name>.changes.json
 * @param {string|null} input.stylesPath - The current screenshot's sidecar
 * @param {string} input.currentSha256 - Hash of the current screenshot
 * @param {string[]} input.baselineStylesPaths - Baseline sidecars to try, in order (the
 *   run's copy, then the shared baseline's)
 * @param {string} input.baselineSha256 - Hash of the compared baseline
 * @param {{ enabled: boolean, timeoutMs?: number }} input.explain
 * @param {() => number} [input.now]
 * @returns {{ changesPath: string|null, explanation: object|null, lines: string[], doc: object|null, warning: string|null }}
 *   lines: up to 3 short lines for the terminal (summaryLines)
 */
export function explainSnapshot({
  diffImage, dimensions, changesPath, stylesPath, currentSha256, baselineStylesPaths, baselineSha256, explain,
  now = Date.now
}) {
  const nothing = { changesPath: null, explanation: null, lines: [], doc: null, warning: null };
  if (!explain || !explain.enabled) return nothing;
  const started = now();
  const timeoutMs = explain.timeoutMs ?? 5000;
  const canWrite = Boolean(changesPath) && fitsFileName(changesPath);
  try {
    if (canWrite) removeIfExists(changesPath); // never leave an older run's file behind
    const found = diffRegions(diffImage, {
      baselineHeight: dimensions.baseline.height,
      currentHeight: dimensions.current.height,
      baselineWidth: dimensions.baseline.width,
      currentWidth: dimensions.current.width
    });
    const image = {
      width: diffImage.width,
      height: diffImage.height,
      baseline_height: dimensions.baseline.height,
      current_height: dimensions.current.height
    };

    let reason = null;
    let baseline = null;
    let current = null;
    let refused = false;
    for (const file of baselineStylesPaths.filter(Boolean)) {
      const read = readStylesSidecar(file, { pngSha256: baselineSha256 });
      if (read.available) {
        baseline = read.styles;
        break;
      }
      if (read.reason !== 'missing') refused = true;
    }
    if (!baseline) {
      reason = refused ? 'baseline-styles-mismatch' : 'no-baseline-styles';
    } else {
      const read = stylesPath ? readStylesSidecar(stylesPath, { pngSha256: currentSha256 }) : { available: false };
      if (read.available) current = read.styles;
      else reason = 'no-current-styles';
    }

    const doc = explainChanges({
      regions: found, baseline, current, image, unavailableReason: reason,
      deadline: started + timeoutMs, timeoutMs, now
    });
    const { doc: fitted, text } = fitChanges(doc, undefined, { deadline: started + timeoutMs, now, timeoutMs });
    validateChanges(fitted); // our own output, checked before it is written
    let written = null;
    if (canWrite) {
      writeStylesFile(changesPath, text); // temp file + rename (any text, not only sidecars)
      written = changesPath;
    }
    return { changesPath: written, explanation: explanationSummary(fitted), lines: summaryLines(fitted), doc: fitted, warning: null };
  } catch (err) {
    try {
      if (canWrite) removeIfExists(changesPath);
    } catch {
      // nothing more to do
    }
    const message = String(err?.message ?? err).split('\n')[0];
    return { changesPath: null, explanation: null, lines: [], doc: null, warning: `could not explain what changed: ${message}` };
  }
}

/**
 * The parsed, validated changes.json at `file`, for readers (the dashboard later): unknown
 * keys are ignored (validateChanges with strict: false), so a later v1 can add fields.
 * Untrusted input: opened with O_NOFOLLOW (a symlink is refused), checked to be a regular
 * file of at most CHANGES_LIMITS.maxBytes on the open descriptor, and read only that far.
 *
 * @throws {Error} When it is refused, unreadable, not JSON or not valid
 */
export function readChangesFile(file) {
  let fd;
  try {
    fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
  } catch (err) {
    if (err.code === 'ELOOP' || err.code === 'EMLINK') throw new Error('not a regular file (a symlink)');
    throw err;
  }
  try {
    const st = fs.fstatSync(fd);
    if (!st.isFile()) throw new Error('not a regular file');
    if (st.size > CHANGES_LIMITS.maxBytes) throw new Error('too large');
    const buffer = Buffer.alloc(CHANGES_LIMITS.maxBytes + 1);
    let length = 0;
    for (let n; length < buffer.length && (n = fs.readSync(fd, buffer, length, buffer.length - length, null)) > 0;) length += n;
    if (length > CHANGES_LIMITS.maxBytes) throw new Error('too large'); // it grew while being read
    return validateChanges(JSON.parse(buffer.toString('utf8', 0, length)), { strict: false });
  } finally {
    fs.closeSync(fd);
  }
}
