import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { initDb, closeDb, getTestRunById, getSnapshotsByRunId } from '../src/server/db.js';
// The 1.0.0 importer itself, vendored: the current one has changed since.
import { importRuns, validateManifest } from './fixtures/importer-1.0.0/importRuns.js';
import { writeZip, folderEntries } from './helpers/zip.js';

// A run folder exactly as visual-ci 1.1.0 writes it (tests/fixtures/run-1.1.0, committed:
// run.json with the optional styles fields, and the .styles.json sidecars next to the
// PNGs) must still import with the 1.0.0 importer: run.json stays version 1, the
// manifest validator ignores keys it does not know, and only run.json and *.png files
// are staged. The importer under test is 1.0.0's (tests/fixtures/importer-1.0.0).

const FIXTURE = path.resolve('tests/fixtures/run-1.1.0');
const RUN_DIR = path.join(FIXTURE, 'ci_styles');

describe('a 1.1.0 run (styles sidecars) imports with the 1.0.0 importer', () => {
  let tmp;
  let storageRoot;
  let db;

  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vrt-import-compat-'));
    storageRoot = path.join(tmp, 'storage');
    fs.mkdirSync(storageRoot, { recursive: true });
    db = initDb(path.join(storageRoot, 'data.sqlite'));
  });

  afterEach(() => {
    closeDb();
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it('the vendored 1.0.0 importer uses current code only for the database rows (and config, unused)', () => {
    const dir = path.resolve('tests/fixtures/importer-1.0.0');
    const fromSrc = fs.readdirSync(dir).flatMap((file) => fs.readFileSync(path.join(dir, file), 'utf8')
      .split('\n').filter((line) => /^import .* from '\.\.\//.test(line)).map((line) => `${file}: ${line.replace(/^import .* from /, '')}`));
    expect(fromSrc.sort()).toEqual([
      "importRuns.js: '../../../src/server/db.js';",
      "paths.js: '../../../src/cli/config.js';"
    ]);
  });

  it('the fixture really carries the 1.1.0 additions', () => {
    const manifest = JSON.parse(fs.readFileSync(path.join(RUN_DIR, 'run.json'), 'utf8'));
    expect(manifest.version).toBe(1);
    expect(manifest.snapshots[0]).toMatchObject({
      styles: 'index-desktop.styles.json',
      baseline_styles: 'baselines/index-desktop.styles.json',
      styles_sha256: expect.stringMatching(/^[0-9a-f]{64}$/),
      baseline_styles_sha256: expect.stringMatching(/^[0-9a-f]{64}$/)
    });
    for (const rel of [manifest.snapshots[0].styles, manifest.snapshots[0].baseline_styles]) {
      expect(fs.existsSync(path.join(RUN_DIR, rel))).toBe(true);
    }
  });

  it('validateManifest accepts the manifest and ignores the new keys', () => {
    const manifest = JSON.parse(fs.readFileSync(path.join(RUN_DIR, 'run.json'), 'utf8'));
    const staged = (rel) => {
      const file = path.join(RUN_DIR, rel);
      if (!fs.existsSync(file)) return undefined;
      const data = fs.readFileSync(file);
      return { sha256: crypto.createHash('sha256').update(data).digest('hex'), header: data.subarray(0, 24) };
    };
    const result = validateManifest(manifest, staged, 'run.json');
    expect(result.snapshots).toHaveLength(1);
    expect(Object.keys(result.snapshots[0])).not.toContain('styles');
  });

  async function expectImported(source) {
    const result = await importRuns(source, { storageRoot, db });
    expect(result.runs).toEqual([expect.objectContaining({ id: 'ci_styles', status: 'FAILED', snapshots: 1 })]);
    expect(getTestRunById('ci_styles', db)).toMatchObject({ status: 'FAILED' });
    expect(getSnapshotsByRunId('ci_styles', db).map((s) => s.status)).toEqual(['DIFF']);
    const imported = path.join(storageRoot, 'runs', 'ci_styles');
    const files = [];
    const walk = (dir, rel) => {
      for (const d of fs.readdirSync(dir, { withFileTypes: true })) {
        if (d.isDirectory()) walk(path.join(dir, d.name), `${rel}${d.name}/`);
        else files.push(`${rel}${d.name}`);
      }
    };
    walk(imported, '');
    // The sidecars are not staged by this importer: only the referenced PNGs arrive.
    expect(files.sort()).toEqual(['baselines/index-desktop.png', 'index-desktop-diff.png', 'index-desktop.png']);
  }

  it('imports the run folder', async () => {
    await expectImported({ kind: 'dir', path: RUN_DIR });
  });

  it('imports it as the artifact zip', async () => {
    const zip = writeZip(path.join(tmp, 'artifact.zip'), folderEntries(RUN_DIR, 'ci_styles'));
    await expectImported({ kind: 'zip', file: zip });
  });
});
