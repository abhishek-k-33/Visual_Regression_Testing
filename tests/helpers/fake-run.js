/**
 * Writes a valid CI run folder (images + run.json, as `visual-ci test` would) without a
 * browser, for import/upload tests:
 *
 *   writeFakeRun(dir, { runId: 'ci_1', padBytes: 0 })
 *     -> dir/<runId>/{index-desktop.png, index-desktop-diff.png, baselines/index-desktop.png, run.json}
 *
 * padBytes > 0 appends that many zero bytes to each image (still a valid PNG header,
 * which is all the importer inspects) to make a large but cheap artifact.
 *
 * sidecars: true also writes what visual-ci 1.1.0 adds with explain on: valid styles
 * sidecars of the screenshot and of the baseline copy, and index-desktop.changes.json,
 * all listed in run.json. `edit` gets the parsed sidecars before they are written
 * ({ styles, baselineStyles, changes }: objects, or replace them with a string).
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { PNG } from 'pngjs';
import { buildRunManifest, writeRunManifest } from '../../src/cli/manifest.js';
import { serializeStyles } from '../../src/cli/styles/sidecar.js';
import { validateChanges, validateStyles } from '../../src/shared/schemas.js';

const sha = (data) => crypto.createHash('sha256').update(data).digest('hex');

/** A valid visual-ci-styles v1 sidecar of the PNG with hash `pngSha256`. */
export function fakeStyles(pngSha256, background) {
  return validateStyles({
    schema: 'visual-ci-styles',
    version: 1,
    png_sha256: pngSha256,
    page: { viewport: { width: 64, height: 48 }, document: { width: 64, height: 48 } },
    props: ['display', 'background-color', 'color'],
    styles: [['block', background, 'rgb(0, 0, 0)'], ['block', 'rgba(0, 0, 0, 0)', 'rgb(0, 0, 0)']],
    elements: [
      { p: -1, tag: 'html', sel: 'html', box: [0, 0, 64, 48], s: 1 },
      { p: 0, tag: 'body', sel: 'body', box: [0, 0, 64, 48], s: 0 },
      { p: 1, tag: 'h1', sel: 'body > h1', box: [0, 0, 64, 20], s: 1, t: 'Hello' }
    ],
    truncated: false
  });
}

/** A valid visual-ci-changes v1 document: the body's background changed. */
export function fakeChanges() {
  return validateChanges({
    schema: 'visual-ci-changes',
    version: 1,
    status: 'explained',
    unavailable_reason: null,
    image: { width: 64, height: 48, baseline_height: 48, current_height: 48 },
    page_height_change: null,
    regions: [{
      id: 1,
      box: [0, 0, 64, 48],
      pixels: 3072,
      more: 0,
      changes: [{
        kind: 'style', selector: 'body', tag: 'body',
        props: [{ name: 'background-color', from: 'rgb(30, 30, 200)', to: 'rgb(200, 30, 30)' }],
        props_more: 0, text: null, box: null, move: null, cause: null, hint: null
      }]
    }],
    regions_truncated: false,
    styles_truncated: false
  });
}

function png(rgb, padBytes) {
  const img = new PNG({ width: 64, height: 48 });
  for (let i = 0; i < img.data.length; i += 4) {
    img.data[i] = rgb[0];
    img.data[i + 1] = rgb[1];
    img.data[i + 2] = rgb[2];
    img.data[i + 3] = 255;
  }
  const buf = PNG.sync.write(img);
  return padBytes > 0 ? Buffer.concat([buf, Buffer.alloc(padBytes)]) : buf;
}

/**
 * @returns {{ runDir: string, manifest: object }}
 */
export function writeFakeRun(dir, {
  runId = 'ci_fake', padBytes = 0, branch = 'main', createdAt = new Date('2026-11-24T08:00:00Z'), sidecars = false, edit
} = {}) {
  const runDir = path.join(dir, runId);
  const baselinesDir = path.join(dir, '.shared-baselines'); // only for the relative "baseline" name
  const file = 'index-desktop.png';
  const current = path.join(runDir, file);
  const diff = path.join(runDir, 'index-desktop-diff.png');
  const baselineCopy = path.join(runDir, 'baselines', file);
  fs.mkdirSync(path.dirname(baselineCopy), { recursive: true });
  fs.writeFileSync(current, png([200, 30, 30], padBytes));
  fs.writeFileSync(diff, png([255, 0, 0], padBytes));
  const baselineBytes = png([30, 30, 200], padBytes);
  fs.writeFileSync(baselineCopy, baselineBytes);

  const extra = {};
  if (sidecars) {
    const docs = {
      styles: fakeStyles(sha(fs.readFileSync(current)), 'rgb(200, 30, 30)'),
      baselineStyles: fakeStyles(sha(baselineBytes), 'rgb(30, 30, 200)'),
      changes: fakeChanges()
    };
    edit?.(docs);
    const text = (doc, styles) => (typeof doc === 'string' ? doc : styles ? serializeStyles(doc) : `${JSON.stringify(doc, null, 2)}\n`);
    extra.stylesPath = path.join(runDir, 'index-desktop.styles.json');
    extra.baselineStylesPath = path.join(runDir, 'baselines', 'index-desktop.styles.json');
    extra.changesPath = path.join(runDir, 'index-desktop.changes.json');
    fs.writeFileSync(extra.stylesPath, text(docs.styles, true));
    fs.writeFileSync(extra.baselineStylesPath, text(docs.baselineStyles, true));
    fs.writeFileSync(extra.changesPath, text(docs.changes, false));
  }

  const manifest = buildRunManifest({
    runId,
    createdAt,
    gitInfo: { branch, commit_sha: 'abcdef0123456789abcdef0123456789abcdef01', commit_hash: 'abcdef0' },
    status: 'FAILED',
    threshold: 0.01,
    pixelmatchThreshold: 0.1,
    strict: true,
    mode: 'compare',
    runDir,
    baselinesDir,
    results: [{
      route: '/', viewport: 'desktop', width: 64, height: 48, status: 'DIFF',
      mismatchPercentage: 100, mismatchedPixels: 3072, totalPixels: 3072,
      currentPath: current, diffPath: diff, baselineSnapshotPath: baselineCopy,
      baselinePath: path.join(baselinesDir, file),
      baselineSha256: sha(baselineBytes),
      ...extra
    }]
  });
  writeRunManifest(manifest, runDir);
  return { runDir, manifest };
}
