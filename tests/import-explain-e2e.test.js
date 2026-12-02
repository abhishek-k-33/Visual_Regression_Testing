import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { createDemoServer } from '../scripts/demo-app.js';
import app from '../src/server/app.js';
import { initDb, closeDb, getSnapshotsByRunId } from '../src/server/db.js';
import { readChangesFile } from '../src/cli/explain/snapshot.js';
import { writeZip, folderEntries } from './helpers/zip.js';

// "What changed" survives the trip through a CI artifact, end to end with real Chromium:
// `visual-ci test` on the demo (original baselines, then the regressed page) in storage
// A, the run folder zipped as the Action's artifact is (run.json at the root), then
// imported into storage B with `visual-ci import` and into storage C through the
// dashboard's POST /api/imports. The sidecars and changes.json must arrive byte for byte.

const CLI = path.resolve('src/cli/index.js');
const sha = (data) => crypto.createHash('sha256').update(data).digest('hex');
const WHAT_CHANGED = ['index-desktop.styles.json', 'baselines/index-desktop.styles.json', 'index-desktop.changes.json'];

function cleanEnv(storage) {
  const env = { ...process.env, VISUAL_STORAGE_DIR: storage };
  for (const key of ['CI', 'GITHUB_STEP_SUMMARY', 'GITHUB_ACTIONS', 'GITHUB_SHA', 'GITHUB_REF_NAME', 'GITHUB_HEAD_REF']) delete env[key];
  return env;
}

function runCli(args, { cwd, storage }) {
  return new Promise((resolve) => {
    execFile('node', [CLI, ...args], { cwd, env: cleanEnv(storage) }, (err, stdout, stderr) => {
      resolve({ code: err ? err.code : 0, out: stdout + stderr });
    });
  });
}

/** Relative path -> sha of every file below dir. */
function tree(dir) {
  const out = {};
  const walk = (abs, rel) => {
    for (const d of fs.readdirSync(abs, { withFileTypes: true })) {
      const r = rel ? `${rel}/${d.name}` : d.name;
      if (d.isDirectory()) walk(path.join(abs, d.name), r);
      else out[r] = sha(fs.readFileSync(path.join(abs, d.name)));
    }
  };
  walk(dir, '');
  return out;
}

describe('an explained CI run imported elsewhere keeps its sidecars and changes.json (real Chromium)', () => {
  let server;
  let variant = 'original';
  let work;
  const storageA = () => path.join(work, 'ci', 'storage');
  const runA = (id) => path.join(storageA(), 'runs', id);

  function writeConfig(extra = {}) {
    fs.writeFileSync(path.join(work, 'ci', 'visual.config.json'), JSON.stringify({
      baseUrl: `http://127.0.0.1:${server.address().port}`,
      routes: ['/'],
      viewports: [{ name: 'desktop', width: 1280, height: 800 }],
      ...extra
    }));
  }

  /** The run folder zipped with run.json at the root of the archive. */
  const artifactOf = (id) => writeZip(path.join(work, `${id}.zip`), folderEntries(runA(id), ''));

  beforeAll(async () => {
    server = createDemoServer(() => variant);
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    work = fs.mkdtempSync(path.join(os.tmpdir(), 'vrt-import-explain-'));
    fs.mkdirSync(path.join(work, 'ci'));
    writeConfig();
    const base = await runCli(['test', '--update-baselines', '-r', 'baseline'], { cwd: path.join(work, 'ci'), storage: storageA() });
    expect(base.code, base.out).toBe(0);
    variant = 'regressed';
    const regressed = await runCli(['test', '-r', 'regressed'], { cwd: path.join(work, 'ci'), storage: storageA() });
    expect(regressed.code, regressed.out).toBe(1);
    writeConfig({ explain: false });
    const off = await runCli(['test', '-r', 'regressed_off'], { cwd: path.join(work, 'ci'), storage: storageA() });
    expect(off.code, off.out).toBe(1);
  }, 90000);

  afterAll(async () => {
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(work, { recursive: true, force: true });
  });

  /** The imported run folder holds exactly the CI run's files (minus run.json and summary.md), byte for byte. */
  function expectSameFiles(importedDir, id) {
    const ci = tree(runA(id));
    delete ci['run.json'];
    delete ci['summary.md'];
    expect(tree(importedDir)).toEqual(ci);
  }

  it('the CI run really has an explanation to carry', () => {
    const manifest = JSON.parse(fs.readFileSync(path.join(runA('regressed'), 'run.json'), 'utf8'));
    const [s] = manifest.snapshots;
    expect(s).toMatchObject({ status: 'DIFF', styles: WHAT_CHANGED[0], baseline_styles: WHAT_CHANGED[1], changes: WHAT_CHANGED[2] });
    expect(['explained', 'partial']).toContain(readChangesFile(path.join(runA('regressed'), s.changes)).status);
  });

  it('visual-ci import (storage B): sidecars and changes.json arrive byte for byte and read back', async () => {
    const storageB = path.join(work, 'b', 'storage');
    fs.mkdirSync(path.dirname(storageB), { recursive: true });
    const res = await runCli(['import', artifactOf('regressed')], { cwd: path.dirname(storageB), storage: storageB });
    expect(res.code, res.out).toBe(0);
    expect(res.out).toContain('Imported 1 run');

    const imported = path.join(storageB, 'runs', 'regressed');
    expectSameFiles(imported, 'regressed');
    for (const rel of WHAT_CHANGED) {
      expect(fs.readFileSync(path.join(imported, rel)), rel).toEqual(fs.readFileSync(path.join(runA('regressed'), rel)));
    }
    expect(readChangesFile(path.join(imported, 'index-desktop.changes.json')))
      .toEqual(readChangesFile(path.join(runA('regressed'), 'index-desktop.changes.json')));
  }, 30000);

  it('a run made with explain off imports too, with nothing extra', async () => {
    const storageB = path.join(work, 'b-off', 'storage');
    fs.mkdirSync(path.dirname(storageB), { recursive: true });
    const res = await runCli(['import', artifactOf('regressed_off')], { cwd: path.dirname(storageB), storage: storageB });
    expect(res.code, res.out).toBe(0);
    const imported = path.join(storageB, 'runs', 'regressed_off');
    expectSameFiles(imported, 'regressed_off');
    expect(Object.keys(tree(imported)).filter((f) => f.endsWith('.json'))).toEqual([]);
  }, 30000);

  it('POST /api/imports (storage C): the same, through the dashboard', async () => {
    const storageC = path.join(work, 'c', 'storage');
    fs.mkdirSync(path.join(storageC, 'baselines'), { recursive: true });
    const previous = process.env.VISUAL_STORAGE_DIR;
    process.env.VISUAL_STORAGE_DIR = storageC;
    const db = initDb(path.join(storageC, 'data.sqlite'));
    const dashboard = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
    try {
      const res = await fetch(`http://127.0.0.1:${dashboard.address().port}/api/imports`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/zip', 'X-Requested-With': 'test' },
        body: fs.readFileSync(artifactOf('regressed'))
      });
      const body = await res.json();
      expect(res.status, JSON.stringify(body)).toBe(201);
      expect(body.runs).toEqual([expect.objectContaining({ id: 'regressed', status: 'FAILED', snapshots: 1 })]);

      const imported = path.join(storageC, 'runs', 'regressed');
      expectSameFiles(imported, 'regressed');
      // Found by derived name next to the imported screenshot, as the dashboard does.
      const [row] = getSnapshotsByRunId('regressed', db);
      const changes = readChangesFile(path.join(path.dirname(row.current_path), 'index-desktop.changes.json'));
      expect(changes.regions.length).toBeGreaterThan(0);
    } finally {
      await new Promise((resolve) => dashboard.close(resolve));
      closeDb();
      if (previous === undefined) delete process.env.VISUAL_STORAGE_DIR;
      else process.env.VISUAL_STORAGE_DIR = previous;
    }
  }, 30000);
});
