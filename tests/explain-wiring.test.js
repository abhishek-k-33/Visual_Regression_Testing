import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PNG } from 'pngjs';
import { compareSnapshot } from '../src/cli/compare.js';
import { explainSnapshot, readChangesFile } from '../src/cli/explain/snapshot.js';
import { buildRunManifest } from '../src/cli/manifest.js';
import { serializeStyles } from '../src/cli/styles/sidecar.js';
import { sidecar, diffImageWith } from './helpers/explain-fixtures.js';

// "What changed" wired into compareSnapshot: which sidecars are read, what is written
// next to the screenshot, and that nothing in it can change the test result.

const sha = (data) => crypto.createHash('sha256').update(data).digest('hex');

/** A white W x H PNG with one filled rectangle. */
function png(width, height, rect, rgb) {
  const img = new PNG({ width, height });
  for (let i = 0; i < img.data.length; i += 4) img.data.set([255, 255, 255, 255], i);
  if (rect) {
    const [x, y, w, h] = rect;
    for (let yy = y; yy < y + h; yy++) for (let xx = x; xx < x + w; xx++) img.data.set([...rgb, 255], (yy * width + xx) * 4);
  }
  return PNG.sync.write(img);
}

const BLUE_TITLE = png(100, 60, [10, 10, 60, 20], [0, 0, 255]);
const RED_TITLE = png(100, 60, [10, 10, 60, 20], [255, 0, 0]);
const elementsWith = (color) => [
  { tag: 'body', sel: 'body', box: [0, 0, 100, 60] },
  { tag: 'h1', sel: 'body > h1', box: [10, 10, 60, 20], t: 'Title', css: { color } }
];
const stylesFor = (pngBytes, color, extra) => serializeStyles(sidecar(elementsWith(color), { sha: sha(pngBytes), width: 100, height: 60, ...extra }));

describe('compareSnapshot: what changed', () => {
  let tmp;
  let baselinesDir;
  let runDir;
  const current = () => path.join(runDir, 'index-desktop.png');
  const currentStyles = () => path.join(runDir, 'index-desktop.styles.json');
  const changes = () => path.join(runDir, 'index-desktop.changes.json');
  const baselineStyles = () => path.join(baselinesDir, 'index-desktop.styles.json');
  const ON = { enabled: true, timeoutMs: 5000 };

  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vrt-explain-wiring-'));
    baselinesDir = path.join(tmp, 'baselines');
    runDir = path.join(tmp, 'runs', 'run_1');
    fs.mkdirSync(runDir, { recursive: true });
    fs.mkdirSync(baselinesDir, { recursive: true });
  });
  afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

  /** Baseline (blue title) + current screenshot, then compare. */
  function run({ currentPng = RED_TITLE, currentStylesText, baselineStylesText = stylesFor(BLUE_TITLE, 'rgb(0, 0, 255)'), explain = ON, baselinePng = BLUE_TITLE } = {}) {
    fs.writeFileSync(path.join(baselinesDir, 'index-desktop.png'), baselinePng);
    if (baselineStylesText !== null) fs.writeFileSync(baselineStyles(), baselineStylesText);
    fs.writeFileSync(current(), currentPng);
    const text = currentStylesText === undefined ? stylesFor(currentPng, 'rgb(255, 0, 0)') : currentStylesText;
    if (text !== null) fs.writeFileSync(currentStyles(), text);
    return compareSnapshot(
      { route: '/', viewport: 'desktop', filepath: current(), stylesPath: text === null ? null : currentStyles() },
      { baselinesDir, diffDir: runDir, explain }
    );
  }

  it('a DIFF with both sidecars writes <name>.changes.json next to the screenshot', () => {
    const r = run();
    expect(r.status).toBe('DIFF');
    expect(r.changesPath).toBe(changes());
    const doc = readChangesFile(changes());
    expect(doc.status).toBe('explained');
    expect(doc.regions).toHaveLength(1);
    expect(doc.regions[0].box).toEqual([10, 10, 60, 20]);
    expect(doc.regions[0].changes[0]).toMatchObject({ kind: 'style', selector: 'body > h1', props: [{ name: 'color', from: 'rgb(0, 0, 255)', to: 'rgb(255, 0, 0)' }] });
    expect(r.explanation).toEqual({ status: 'explained', unavailable_reason: null, regions: 1, headline: 'h1: color' });
    expect(r.explainLines).toEqual(['h1: color rgb(0, 0, 255) -> rgb(255, 0, 0)']);
    expect(r.explainWarning).toBeNull();
    // No temp file left behind.
    expect(fs.readdirSync(runDir).filter((f) => f.startsWith('.'))).toEqual([]);
  });

  it('run.json records changes and changes_sha256 (null for other snapshots)', () => {
    const r = run();
    const manifest = buildRunManifest({
      runId: 'run_1', createdAt: new Date(), status: 'FAILED', threshold: 0.01, pixelmatchThreshold: 0.1, strict: false, mode: 'compare',
      runDir, baselinesDir, results: [r, { ...r, route: '/b', viewport: 'x', currentPath: null, filepath: null, diffPath: null, baselinePath: null, baselineSnapshotPath: null, stylesPath: null, baselineStylesPath: null, changesPath: null }]
    });
    expect(manifest.version).toBe(1);
    expect(manifest.snapshots[0]).toMatchObject({ changes: 'index-desktop.changes.json', changes_sha256: sha(fs.readFileSync(changes())) });
    expect(manifest.snapshots[1]).toMatchObject({ changes: null, changes_sha256: null });
  });

  it('run.json refuses two snapshots that share one changes file (a backstop like the other files)', () => {
    const r = run();
    const other = { ...r, route: '/b', viewport: 'x', currentPath: path.join(runDir, 'b-x.png'), diffPath: null, baselinePath: path.join(baselinesDir, 'b-x.png'), baselineSnapshotPath: null, stylesPath: null, baselineStylesPath: null };
    fs.writeFileSync(other.currentPath, 'x');
    expect(() => buildRunManifest({
      runId: 'run_1', createdAt: new Date(), status: 'FAILED', threshold: 0.01, pixelmatchThreshold: 0.1, strict: false, mode: 'compare',
      runDir, baselinesDir, results: [r, other]
    })).toThrow(/share the changes file "index-desktop.changes.json"/);
  });

  it('reads the run\'s copy of the baseline sidecar (made from the shared one)', () => {
    run();
    expect(fs.existsSync(path.join(runDir, 'baselines', 'index-desktop.styles.json'))).toBe(true);
    expect(readChangesFile(changes()).status).toBe('explained');
  });

  it.each([
    ['no baseline sidecar (captured before 1.1.0)', { baselineStylesText: null }, 'no-baseline-styles'],
    ['a baseline sidecar of another PNG', { baselineStylesText: stylesFor(RED_TITLE, 'x') }, 'baseline-styles-mismatch'],
    ['an invalid baseline sidecar', { baselineStylesText: '{"schema":"visual-ci-styles"}' }, 'baseline-styles-mismatch'],
    ['no current sidecar', { currentStylesText: null }, 'no-current-styles'],
    ['a current sidecar of another PNG', { currentStylesText: stylesFor(BLUE_TITLE, 'x') }, 'no-current-styles']
  ])('%s: changes.json says unavailable, with the regions', (_label, setup, reason) => {
    const r = run(setup);
    expect(r.status).toBe('DIFF');
    const doc = readChangesFile(changes());
    expect(doc).toMatchObject({ status: 'unavailable', unavailable_reason: reason });
    expect(doc.regions).toEqual([{ id: 1, box: [10, 10, 60, 20], pixels: 1200, more: 0, changes: [] }]);
    expect(r.explanation).toEqual({ status: 'unavailable', unavailable_reason: reason, regions: 1, headline: null });
    expect(r.explainLines).toEqual([`what changed: not available (${reason})`]);
  });

  it('explain disabled: nothing is explained or written, an older file is removed, the rest is as without explain', () => {
    fs.writeFileSync(changes(), 'LEFT OVER');
    const off = run({ explain: { enabled: false, timeoutMs: 5000 } });
    expect(off.status).toBe('DIFF');
    expect(off).toMatchObject({ changesPath: null, explanation: null, explainLines: [], explainWarning: null, baselineStylesPath: null });
    expect(fs.existsSync(changes())).toBe(false);
    expect(fs.existsSync(path.join(runDir, 'baselines', 'index-desktop.styles.json'))).toBe(false); // no page text in the run
    const diffBytes = fs.readFileSync(off.diffPath);
    fs.rmSync(changes(), { force: true });
    const plain = compareSnapshot({ route: '/', viewport: 'desktop', filepath: current(), stylesPath: currentStyles() }, { baselinesDir, diffDir: runDir });
    // The same comparison, except that without the explain option (an older caller) the
    // baseline's sidecar is still copied into the run.
    expect(off).toEqual({ ...plain, baselineStylesPath: null });
    expect(plain.baselineStylesPath).toBe(path.join(runDir, 'baselines', 'index-desktop.styles.json'));
    expect(fs.readFileSync(plain.diffPath)).toEqual(diffBytes);
  });

  it('explainSnapshot with explain disabled does nothing, not even the regions', () => {
    let reads = 0;
    const diffImage = { width: 10, height: 10, get data() { reads++; return new Uint8Array(400); } };
    const out = explainSnapshot({
      diffImage, dimensions: { baseline: { width: 10, height: 10 }, current: { width: 10, height: 10 } },
      changesPath: path.join(runDir, 'x.changes.json'), stylesPath: null, currentSha256: 'b'.repeat(64),
      baselineStylesPaths: [], baselineSha256: 'a'.repeat(64), explain: { enabled: false }
    });
    expect(out).toEqual({ changesPath: null, explanation: null, lines: [], doc: null, warning: null });
    expect(reads).toBe(0);
  });

  it('without the explain option (older callers) nothing is explained or written', () => {
    fs.writeFileSync(path.join(baselinesDir, 'index-desktop.png'), BLUE_TITLE);
    fs.writeFileSync(current(), RED_TITLE);
    const r = compareSnapshot({ route: '/', viewport: 'desktop', filepath: current() }, { baselinesDir, diffDir: runDir });
    expect(r.status).toBe('DIFF');
    expect(r).toMatchObject({ changesPath: null, explanation: null, explainLines: [], explainWarning: null });
    expect(fs.existsSync(changes())).toBe(false);
  });

  it.each([
    ['MATCH', () => run({ currentPng: BLUE_TITLE, currentStylesText: stylesFor(BLUE_TITLE, 'rgb(0, 0, 255)') })],
    ['NEW_BASELINE', () => {
      fs.writeFileSync(current(), RED_TITLE);
      return compareSnapshot({ route: '/', viewport: 'desktop', filepath: current() }, { baselinesDir, diffDir: runDir, explain: ON });
    }]
  ])('%s: no changes.json, and one left by an earlier run with the same id is removed', (status, act) => {
    fs.writeFileSync(changes(), 'LEFT OVER');
    const r = act();
    expect(r.status).toBe(status);
    expect(fs.existsSync(changes())).toBe(false);
    expect(r.changesPath).toBeNull();
    expect(r.explanation).toBeNull();
  });

  it('a failure inside explain never changes the result: a warning, no changes.json', () => {
    fs.mkdirSync(changes()); // something in the way that can't simply be removed
    fs.writeFileSync(path.join(changes(), 'x'), 'x');
    const r = run();
    expect(r.status).toBe('DIFF');
    expect(r.mismatchPercentage).toBeGreaterThan(0);
    expect(r.changesPath).toBeNull();
    expect(r.explanation).toBeNull();
    expect(r.explainLines).toEqual([]);
    expect(r.explainWarning).toMatch(/^could not explain what changed: /);
  });

  it('a page that got wider: page_width_change, and no region for the padded strip', () => {
    const wider = png(130, 60, [10, 10, 60, 20], [255, 0, 0]);
    const widerStyles = serializeStyles(sidecar(elementsWith('rgb(255, 0, 0)'), { sha: sha(wider), width: 130, height: 60 }));
    run({ currentPng: wider, currentStylesText: widerStyles });
    const doc = readChangesFile(changes());
    expect(doc.page_width_change).toEqual({ from: 100, to: 130 });
    expect(doc.page_height_change).toBeNull();
    expect(doc.regions.map((r) => r.box)).toEqual([[10, 10, 60, 20]]);
  });

  it('a page that got taller: page_height_change, and no region for the padded strip', () => {
    const taller = png(100, 80, [10, 10, 60, 20], [255, 0, 0]);
    const tallerStyles = serializeStyles(sidecar(elementsWith('rgb(255, 0, 0)'), { sha: sha(taller), width: 100, height: 80 }));
    run({ currentPng: taller, currentStylesText: tallerStyles });
    const doc = readChangesFile(changes());
    expect(doc.page_height_change).toEqual({ from: 60, to: 80 });
    expect(doc.image).toEqual({ width: 100, height: 80, baseline_height: 60, current_height: 80 });
    expect(doc.regions.map((r) => r.box)).toEqual([[10, 10, 60, 20]]);
  });
});

describe('explainSnapshot', () => {
  let tmp;
  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vrt-explain-snapshot-'));
  });
  afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

  const input = (extra) => ({
    diffImage: diffImageWith(100, 60, [[10, 10, 60, 20]]),
    dimensions: { baseline: { width: 100, height: 60 }, current: { width: 100, height: 60 } },
    changesPath: path.join(tmp, 'index-desktop.changes.json'),
    stylesPath: null,
    currentSha256: 'b'.repeat(64),
    baselineStylesPaths: [],
    baselineSha256: 'a'.repeat(64),
    explain: { enabled: true, timeoutMs: 50 },
    ...extra
  });

  it('past explain.timeoutMs: a warning, no file, and an older file is removed', () => {
    const baselineFile = path.join(tmp, 'b.styles.json');
    const currentFile = path.join(tmp, 'c.styles.json');
    fs.writeFileSync(baselineFile, serializeStyles(sidecar(elementsWith('blue'), { sha: 'a'.repeat(64) })));
    fs.writeFileSync(currentFile, serializeStyles(sidecar(elementsWith('red'), { sha: 'b'.repeat(64) })));
    fs.writeFileSync(path.join(tmp, 'index-desktop.changes.json'), 'old');
    let t = 0;
    const out = explainSnapshot(input({ baselineStylesPaths: [baselineFile], stylesPath: currentFile, now: () => (t += 40) }));
    expect(out).toMatchObject({ changesPath: null, explanation: null, lines: [], doc: null });
    expect(out.warning).toBe('could not explain what changed: explaining the changes took longer than 50 ms');
    expect(fs.existsSync(path.join(tmp, 'index-desktop.changes.json'))).toBe(false);
  });

  it('tries the baseline sidecars in order: a missing first one falls back to the next', () => {
    const second = path.join(tmp, 'shared.styles.json');
    const currentFile = path.join(tmp, 'c.styles.json');
    fs.writeFileSync(second, serializeStyles(sidecar(elementsWith('blue'), { sha: 'a'.repeat(64) })));
    fs.writeFileSync(currentFile, serializeStyles(sidecar(elementsWith('red'), { sha: 'b'.repeat(64) })));
    const out = explainSnapshot(input({ baselineStylesPaths: [path.join(tmp, 'missing.styles.json'), second], stylesPath: currentFile }));
    expect(out.doc.status).toBe('explained');
  });

  it('a file name too long for .changes.json: explained, nothing written', () => {
    const out = explainSnapshot(input({ changesPath: path.join(tmp, `${'n'.repeat(250)}.changes.json`) }));
    expect(out.changesPath).toBeNull();
    expect(out.explanation.unavailable_reason).toBe('no-baseline-styles');
    expect(out.warning).toBeNull();
  });

  it('readChangesFile ignores unknown keys (a later v1 may add fields) but not invalid known ones', () => {
    const file = path.join(tmp, 'future.changes.json');
    const doc = {
      schema: 'visual-ci-changes', version: 1, status: 'unexplained', unavailable_reason: null, future_field: [1],
      image: { width: 1, height: 1, baseline_height: 1, current_height: 1 }, page_height_change: null,
      regions: [], regions_truncated: false, styles_truncated: false
    };
    fs.writeFileSync(file, JSON.stringify(doc));
    expect(readChangesFile(file)).toEqual(doc);
    fs.writeFileSync(file, JSON.stringify({ ...doc, status: 'explained' }));
    expect(() => readChangesFile(file)).toThrow(/status/);
  });

  it('readChangesFile refuses symlinks and oversized files', () => {
    const big = path.join(tmp, 'big.json');
    fs.writeFileSync(big, ' '.repeat(256 * 1024 + 1));
    expect(() => readChangesFile(big)).toThrow(/too large/);
    const link = path.join(tmp, 'link.json');
    fs.symlinkSync(big, link);
    expect(() => readChangesFile(link)).toThrow(/regular file/);
  });
});
