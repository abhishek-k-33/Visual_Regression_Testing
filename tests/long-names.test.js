import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { PNG } from 'pngjs';
import { captureScreenshots } from '../src/cli/capture.js';
import { compareSnapshot } from '../src/cli/compare.js';
import { initDb, closeDb, createTestRun, createSnapshot, getSnapshotById, approveSnapshot } from '../src/server/db.js';

// File names close to the 255-byte limit of most file systems. A 250-byte screenshot
// name is valid (and worked in 1.0.0); its "<base>.styles.json" sidecar (258 bytes) is
// not, and neither are temp or backup names derived from it. Everything must behave as
// before: the sidecar is simply absent.

const SLUG = 'r'.repeat(238); // "<slug>-desktop.png" is 250 bytes
const ROUTE = `/${SLUG}`;
const PNG_NAME = `${SLUG}-desktop.png`;

function solidPng(r, g, b) {
  const png = new PNG({ width: 4, height: 4 });
  for (let i = 0; i < png.data.length; i += 4) png.data.set([r, g, b, 255], i);
  return PNG.sync.write(png);
}

describe('250-byte screenshot names', () => {
  let tmp;
  let storageRoot;
  let baselinesDir;

  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vrt-long-names-'));
    storageRoot = path.join(tmp, 'storage');
    baselinesDir = path.join(storageRoot, 'baselines');
  });
  afterEach(() => {
    closeDb();
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  function compareRun(runId, png) {
    const runDir = path.join(storageRoot, 'runs', runId);
    fs.mkdirSync(runDir, { recursive: true });
    const current = path.join(runDir, PNG_NAME);
    fs.writeFileSync(current, png);
    return compareSnapshot({ route: ROUTE, viewport: 'desktop', filepath: current, stylesPath: null }, { baselinesDir, diffDir: runDir });
  }

  it('NEW_BASELINE, then MATCH, then a DIFF that can be approved', () => {
    expect(PNG_NAME).toHaveLength(250);
    expect(compareRun('r1', solidPng(255, 0, 0))).toMatchObject({ status: 'NEW_BASELINE', baselineStylesPath: null });
    expect(compareRun('r2', solidPng(255, 0, 0))).toMatchObject({ status: 'MATCH', baselineStylesPath: null });
    const diff = compareRun('r3', solidPng(0, 0, 255));
    expect(diff.status).toBe('DIFF');

    const db = initDb(path.join(tmp, 'test.sqlite'));
    createTestRun({ id: 'r3', status: 'FAILED' }, db);
    const row = createSnapshot({
      run_id: 'r3', route: ROUTE, viewport: 'desktop', baseline_path: diff.baselinePath, baseline_snapshot_path: diff.baselineSnapshotPath,
      baseline_sha256: diff.baselineSha256, current_path: diff.currentPath, diff_path: diff.diffPath, mismatch_percentage: diff.mismatchPercentage, status: 'DIFF'
    }, db);
    approveSnapshot(row.id, db, { storageRoot });
    expect(getSnapshotById(row.id, db).status).toBe('APPROVED');
    expect(fs.readFileSync(path.join(baselinesDir, PNG_NAME))).toEqual(solidPng(0, 0, 255));
    expect(fs.readdirSync(baselinesDir)).toEqual([PNG_NAME]); // no temp or backup files left
  });
});

describe('capturing a route with a 250-byte screenshot name (real Chromium)', { timeout: 60000 }, () => {
  let server;
  let out;
  beforeAll(async () => {
    out = fs.mkdtempSync(path.join(os.tmpdir(), 'vrt-long-capture-'));
    server = http.createServer((req, res) => res.writeHead(200, { 'Content-Type': 'text/html' }).end('<!doctype html><h1>long</h1>'));
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  });
  afterAll(async () => {
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(out, { recursive: true, force: true });
  });

  it.each([[true], [false]])('explain enabled: %s -> the PNG, and no sidecar', async (enabled) => {
    const [snap] = await captureScreenshots({
      baseUrl: `http://127.0.0.1:${server.address().port}`, routes: [ROUTE], viewports: [{ name: 'desktop', width: 300, height: 200 }],
      explain: { enabled, maxElements: 2000 }
    }, { runId: `long_${enabled}`, outputDir: out, networkIdleTimeout: 500 });
    expect(snap.filename).toBe(PNG_NAME);
    expect(fs.existsSync(snap.filepath)).toBe(true);
    expect(snap.stylesPath).toBeNull();
    expect(fs.readdirSync(path.join(out, `long_${enabled}`))).toEqual([PNG_NAME]);
  });
});
