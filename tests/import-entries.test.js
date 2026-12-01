import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PNG } from 'pngjs';
import { initDb, closeDb, getSnapshotsByRunId } from '../src/server/db.js';
import { importRuns, IMPORT_LIMITS } from '../src/server/importRuns.js';
import { buildRunManifest, writeRunManifest } from '../src/cli/manifest.js';
import { writeZip, folderEntries } from './helpers/zip.js';

// Since 1.1.0 every snapshot can bring up to five files (screenshot, diff, baseline
// copy and two styles sidecars). The import limits count what is actually staged
// (run.json and PNGs) against maxEntries; everything else in an archive only counts
// against the much looser maxArchiveEntries, which keeps the zip-bomb protection.

const sha = (data) => crypto.createHash('sha256').update(data).digest('hex');

function solidPng(r, g, b) {
  const png = new PNG({ width: 2, height: 2 });
  for (let i = 0; i < png.data.length; i += 4) png.data.set([r, g, b, 255], i);
  return PNG.sync.write(png);
}

async function rejection(promise) {
  try {
    await promise;
  } catch (err) {
    return err;
  }
  throw new Error('expected the import to fail');
}

/** A DIFF run of n snapshots, each with both styles sidecars, as visual-ci 1.1.0 writes it. */
function writeBigRun(root, runId, n) {
  const runDir = path.join(root, runId);
  fs.mkdirSync(path.join(runDir, 'baselines'), { recursive: true });
  const [cur, diff, base] = [solidPng(200, 0, 0), solidPng(255, 0, 0), solidPng(0, 0, 200)];
  const results = [];
  for (let i = 0; i < n; i++) {
    const name = `p${i}-desktop`;
    const file = (rel, data) => {
      fs.writeFileSync(path.join(runDir, rel), data);
      return path.join(runDir, rel);
    };
    results.push({
      route: `/p${i}`, viewport: 'desktop', width: 2, height: 2, status: 'DIFF', mismatchPercentage: 100, mismatchedPixels: 4, totalPixels: 4,
      currentPath: file(`${name}.png`, cur),
      diffPath: file(`${name}-diff.png`, diff),
      baselineSnapshotPath: file(`baselines/${name}.png`, base),
      baselinePath: path.join(root, '.shared', `${name}.png`),
      baselineSha256: sha(base),
      stylesPath: file(`${name}.styles.json`, `{"n":${i}}\n`),
      baselineStylesPath: file(`baselines/${name}.styles.json`, `{"b":${i}}\n`)
    });
  }
  writeRunManifest(buildRunManifest({
    runId, createdAt: new Date('2026-12-01T08:00:00Z'), gitInfo: { branch: 'main' }, status: 'FAILED', threshold: 0.01,
    pixelmatchThreshold: 0.1, strict: true, mode: 'compare', runDir, baselinesDir: path.join(root, '.shared'), results
  }), runDir);
  return runDir;
}

describe('import entry limits with styles sidecars', { timeout: 120000 }, () => {
  let work;
  let bigRunDir;
  let tmp;
  let storageRoot;
  let db;
  const opts = (extra = {}) => ({ storageRoot, db, ...extra });

  beforeAll(() => {
    work = fs.mkdtempSync(path.join(os.tmpdir(), 'vrt-import-entries-'));
    bigRunDir = writeBigRun(work, 'ci_big', 500);
  });
  afterAll(() => fs.rmSync(work, { recursive: true, force: true }));

  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vrt-import-entries-store-'));
    storageRoot = path.join(tmp, 'storage');
    fs.mkdirSync(storageRoot, { recursive: true });
    db = initDb(path.join(storageRoot, 'data.sqlite'));
  });
  afterEach(() => {
    closeDb();
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it('has a staged-file cap and a looser archive cap', () => {
    expect(IMPORT_LIMITS.maxEntries).toBe(2000);
    expect(IMPORT_LIMITS.maxArchiveEntries).toBe(20000);
  });

  it('imports a 500-snapshot artifact with sidecars (2,500+ archive entries)', async () => {
    const entries = folderEntries(bigRunDir, 'ci_big');
    expect(entries.length).toBeGreaterThan(IMPORT_LIMITS.maxEntries);
    const zip = writeZip(path.join(work, 'big.zip'), entries);
    const result = await importRuns({ kind: 'zip', file: zip }, opts());
    expect(result.runs).toEqual([expect.objectContaining({ id: 'ci_big', snapshots: 500 })]);
    expect(getSnapshotsByRunId('ci_big', db)).toHaveLength(500);
  });

  it('imports the same run from its folder', async () => {
    const result = await importRuns({ kind: 'dir', path: bigRunDir }, opts());
    expect(result.runs[0].snapshots).toBe(500);
  });

  it('413 when an archive has more entries than maxArchiveEntries, whatever they are', async () => {
    const entries = Array.from({ length: IMPORT_LIMITS.maxArchiveEntries + 1 }, (_, i) => ({ name: `f${i}.txt`, data: '', deflate: false }));
    const err = await rejection(importRuns({ kind: 'zip', file: writeZip(path.join(work, 'many.zip'), entries) }, opts()));
    expect(err.status).toBe(413);
    expect(err.message).toContain(`the limit is ${IMPORT_LIMITS.maxArchiveEntries}`);
  });

  it('413 when more than maxEntries files would be staged (zip and folder)', async () => {
    const png = solidPng(1, 2, 3);
    const entries = Array.from({ length: 6 }, (_, i) => ({ name: `run/f${i}.png`, data: png }));
    const zipErr = await rejection(importRuns({ kind: 'zip', file: writeZip(path.join(work, 'pngs.zip'), entries) }, opts({ limits: { maxEntries: 5 } })));
    expect(zipErr.status).toBe(413);
    expect(zipErr.message).toContain('more than 5 run.json and PNG files');

    const dir = path.join(work, 'pngs');
    fs.mkdirSync(dir, { recursive: true });
    for (let i = 0; i < 6; i++) fs.writeFileSync(path.join(dir, `f${i}.png`), png);
    const dirErr = await rejection(importRuns({ kind: 'dir', path: dir }, opts({ limits: { maxEntries: 5 } })));
    expect(dirErr.status).toBe(413);
  });

  it('files that are not staged do not count against maxEntries', async () => {
    const dir = path.join(work, 'texts');
    fs.mkdirSync(dir, { recursive: true });
    for (let i = 0; i < 6; i++) fs.writeFileSync(path.join(dir, `f${i}.styles.json`), '{}');
    const err = await rejection(importRuns({ kind: 'dir', path: dir }, opts({ limits: { maxEntries: 5 } })));
    expect(err.status).toBe(422); // no run.json: not "too many files"
  });
});
