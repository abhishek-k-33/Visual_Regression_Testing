import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  initDb,
  closeDb,
  createTestRun,
  createSnapshot,
  getSnapshotById,
  getTestRunById,
  planApproval,
  approveSnapshot,
  approveAllPending
} from '../src/server/db.js';
import { serializeStyles } from '../src/cli/styles/sidecar.js';

// Approving a snapshot promotes its styles sidecar (<name>.styles.json) together with
// the PNG, with the same backup/rename/rollback machinery; a run without a usable
// sidecar removes the baseline's (it would describe the old image).

const sha = (data) => crypto.createHash('sha256').update(data).digest('hex');

/** A valid sidecar describing a PNG with the given bytes. */
const sidecarFor = (pngBytes, label = 'x') => serializeStyles({
  schema: 'visual-ci-styles',
  version: 1,
  png_sha256: sha(pngBytes),
  page: { viewport: { width: 100, height: 100 }, document: { width: 100, height: 100 } },
  props: ['color'],
  styles: [[label]],
  elements: [{ p: -1, tag: 'html', sel: 'html', box: [0, 0, 100, 100], s: 0 }],
  truncated: false
});

describe('approval moves the styles sidecar with the baseline', () => {
  let tmp;
  let storageRoot;
  let baselinesDir;
  let opts;
  let db;

  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vrt-approve-styles-'));
    storageRoot = path.join(tmp, 'storage');
    baselinesDir = path.join(storageRoot, 'baselines');
    opts = { storageRoot };
    fs.mkdirSync(baselinesDir, { recursive: true });
    db = initDb(path.join(tmp, 'test.sqlite'));
  });

  afterEach(() => {
    vi.restoreAllMocks();
    closeDb();
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  /**
   * baseline: PNG contents or null; baselineStyles / currentStyles: sidecar text, or
   * true for a valid sidecar of that PNG, or undefined for none.
   */
  function seed(runId, name, { baseline = `OLD_${name}`, baselineStyles, currentStyles } = {}) {
    if (!getTestRunById(runId, db)) createTestRun({ id: runId, status: 'FAILED' }, db);
    const runDir = path.join(storageRoot, 'runs', runId);
    fs.mkdirSync(runDir, { recursive: true });
    const current = `${runId}:${name}:NEW`;
    const currentPath = path.join(runDir, `${name}.png`);
    const baselinePath = path.join(baselinesDir, `${name}.png`);
    fs.writeFileSync(currentPath, current);
    if (currentStyles !== undefined) {
      fs.writeFileSync(path.join(runDir, `${name}.styles.json`), currentStyles === true ? sidecarFor(current, `${runId}:${name}`) : currentStyles);
    }
    if (baseline != null) fs.writeFileSync(baselinePath, baseline);
    if (baselineStyles !== undefined) {
      fs.writeFileSync(path.join(baselinesDir, `${name}.styles.json`), baselineStyles === true ? sidecarFor(baseline, 'old') : baselineStyles);
    }
    return createSnapshot({
      run_id: runId,
      route: `/${name}`,
      viewport: 'desktop',
      baseline_path: baselinePath,
      current_path: currentPath,
      baseline_sha256: baseline == null ? 'none' : sha(baseline),
      status: baseline == null ? 'MISSING_BASELINE' : 'DIFF',
      mismatch_percentage: 1
    }, db);
  }

  const styles = (name) => path.join(baselinesDir, `${name}.styles.json`);
  const readStyles = (name) => fs.readFileSync(styles(name), 'utf8');
  const readPng = (name) => fs.readFileSync(path.join(baselinesDir, `${name}.png`), 'utf8');
  const leftovers = () => fs.readdirSync(baselinesDir).filter((f) => f.startsWith('.'));

  it('approve copies the run\'s sidecar over the baseline\'s, with the PNG', () => {
    const a = seed('run-1', 'home', { baselineStyles: true, currentStyles: true });
    approveSnapshot(a.id, db, opts);
    expect(readPng('home')).toBe('run-1:home:NEW');
    expect(readStyles('home')).toBe(sidecarFor('run-1:home:NEW', 'run-1:home'));
    expect(leftovers()).toEqual([]);
  });

  it('approving a MISSING_BASELINE snapshot creates both files', () => {
    const a = seed('run-1', 'fresh', { baseline: null, currentStyles: true });
    approveSnapshot(a.id, db, opts);
    expect(readPng('fresh')).toBe('run-1:fresh:NEW');
    expect(readStyles('fresh')).toBe(sidecarFor('run-1:fresh:NEW', 'run-1:fresh'));
  });

  it('approve-all copies every sidecar', () => {
    seed('run-1', 'a', { baselineStyles: true, currentStyles: true });
    seed('run-1', 'b', { currentStyles: true });
    seed('run-1', 'c', { baseline: null, currentStyles: true });
    const result = approveAllPending('run-1', db, opts);
    expect(result.approved).toHaveLength(3);
    for (const name of ['a', 'b', 'c']) expect(readStyles(name)).toBe(sidecarFor(`run-1:${name}:NEW`, `run-1:${name}`));
    expect(leftovers()).toEqual([]);
  });

  it('approving a run without a sidecar removes the stale baseline sidecar', () => {
    const a = seed('run-1', 'home', { baselineStyles: true });
    approveSnapshot(a.id, db, opts);
    expect(readPng('home')).toBe('run-1:home:NEW');
    expect(fs.existsSync(styles('home'))).toBe(false);
    expect(leftovers()).toEqual([]);
  });

  it('a run without a sidecar (e.g. imported) keeps a baseline sidecar that already describes its screenshot', () => {
    // The baseline sidecar was promoted earlier (e.g. by the CI run's own NEW_BASELINE)
    // and matches the screenshot being approved: removing it would only lose data.
    const a = seed('run-1', 'home', { baselineStyles: sidecarFor('run-1:home:NEW', 'kept') });
    approveSnapshot(a.id, db, opts);
    expect(readPng('home')).toBe('run-1:home:NEW');
    expect(readStyles('home')).toBe(sidecarFor('run-1:home:NEW', 'kept'));
    expect(leftovers()).toEqual([]);
  });

  it('a kept baseline sidecar that changes before writing is a conflict (409), and nothing changes', () => {
    const a = seed('run-1', 'home', { baselineStyles: sidecarFor('run-1:home:NEW', 'kept') });
    const realCopy = fs.copyFileSync;
    vi.spyOn(fs, 'copyFileSync').mockImplementation((from, to, mode) => {
      const result = realCopy(from, to, mode);
      fs.writeFileSync(styles('home'), 'CHANGED ELSEWHERE'); // e.g. --update-baselines, right after planning
      return result;
    });
    const err = (() => {
      try {
        approveSnapshot(a.id, db, opts);
      } catch (e) {
        return e;
      }
      return null;
    })();
    expect(err?.status).toBe(409);
    expect(readPng('home')).toBe('OLD_home');
    expect(readStyles('home')).toBe('CHANGED ELSEWHERE');
    expect(getSnapshotById(a.id, db).status).toBe('DIFF');
    expect(leftovers()).toEqual([]);
  });

  it('a run sidecar that is invalid or describes another PNG is not promoted: the old one is removed', () => {
    const a = seed('run-1', 'bad', { baselineStyles: true, currentStyles: '{"schema":"nope"}' });
    const b = seed('run-1', 'other', { baselineStyles: true, currentStyles: sidecarFor('SOME OTHER PNG') });
    approveAllPending('run-1', db, opts);
    expect(fs.existsSync(styles('bad'))).toBe(false);
    expect(fs.existsSync(styles('other'))).toBe(false);
    for (const s of [a, b]) expect(getSnapshotById(s.id, db).status).toBe('APPROVED');
  });

  it('a failure part-way restores both files of every snapshot already written', () => {
    const a = seed('run-1', 'a-first', { baselineStyles: true, currentStyles: true });
    const b = seed('run-1', 'b-second', { baselineStyles: true });
    const oldA = readStyles('a-first');
    const oldB = readStyles('b-second');
    // The last step of the batch (b's sidecar removal) fails.
    const realRm = fs.rmSync;
    vi.spyOn(fs, 'rmSync').mockImplementation((p, o) => {
      if (p === styles('b-second') && o === undefined) throw new Error('EIO: simulated');
      return realRm(p, o);
    });
    expect(() => approveAllPending('run-1', db, opts)).toThrow('EIO: simulated');
    expect(readPng('a-first')).toBe('OLD_a-first');
    expect(readStyles('a-first')).toBe(oldA);
    expect(readPng('b-second')).toBe('OLD_b-second');
    expect(readStyles('b-second')).toBe(oldB);
    expect(leftovers()).toEqual([]);
    for (const s of [a, b]) expect(getSnapshotById(s.id, db).status).toBe('DIFF');
  });

  it('a failing sidecar write restores the PNG that was already replaced', () => {
    seed('run-1', 'home', { baselineStyles: true, currentStyles: true });
    const old = readStyles('home');
    const realWrite = fs.writeFileSync;
    vi.spyOn(fs, 'writeFileSync').mockImplementation((file, data, options) => {
      // The sidecar's temp file: written from the bytes validated while planning
      if (/\.vrt-[0-9a-f]+\.tmp$/.test(String(file))) throw new Error('ENOSPC: simulated');
      return realWrite(file, data, options);
    });
    expect(() => approveAllPending('run-1', db, opts)).toThrow('ENOSPC: simulated');
    expect(readPng('home')).toBe('OLD_home');
    expect(readStyles('home')).toBe(old);
    expect(leftovers()).toEqual([]);
  });

  it('a database failure after the file moves restores PNGs and sidecars, and removes new ones', () => {
    seed('run-1', 'home', { baselineStyles: true });
    const b = seed('run-1', 'fresh', { baseline: null, currentStyles: true });
    const old = readStyles('home');
    db.exec(`
      CREATE TRIGGER fail_approval BEFORE UPDATE OF status ON snapshots
      WHEN NEW.id = ${b.id} BEGIN SELECT RAISE(ABORT, 'simulated database failure'); END;
    `);
    expect(() => approveAllPending('run-1', db, opts)).toThrow('simulated database failure');
    expect(readStyles('home')).toBe(old); // its removal was undone
    expect(fs.existsSync(path.join(baselinesDir, 'fresh.png'))).toBe(false);
    expect(fs.existsSync(styles('fresh'))).toBe(false);
    expect(leftovers()).toEqual([]);

    // Once the database works again, the same batch promotes and removes as it should.
    db.exec('DROP TRIGGER fail_approval');
    approveAllPending('run-1', db, opts);
    expect(fs.existsSync(styles('home'))).toBe(false);
    expect(readStyles('fresh')).toBe(sidecarFor('run-1:fresh:NEW', 'run-1:fresh'));
  });

  it('refuses (409) when the baseline sidecar changes between planning and writing', () => {
    const a = seed('run-1', 'a-first', { currentStyles: true });
    seed('run-1', 'b-second', { baselineStyles: true, currentStyles: true });
    const realCopy = fs.copyFileSync;
    let swapped = false;
    vi.spyOn(fs, 'copyFileSync').mockImplementation((from, to, mode) => {
      const out = realCopy(from, to, mode);
      if (!swapped && String(to).endsWith('.tmp')) {
        swapped = true;
        fs.writeFileSync(styles('b-second'), 'NEWER');
      }
      return out;
    });
    const err = (() => {
      try {
        approveAllPending('run-1', db, opts);
      } catch (e) {
        return e;
      }
      return null;
    })();
    expect(err?.status).toBe(409);
    expect(readPng('a-first')).toBe('OLD_a-first');
    expect(fs.existsSync(styles('a-first'))).toBe(false);
    expect(readStyles('b-second')).toBe('NEWER');
    expect(getSnapshotById(a.id, db).status).toBe('DIFF');
  });

  it('refuses a symlinked sidecar in the run or in baselines/, changing nothing', () => {
    const a = seed('run-1', 'home', { baselineStyles: true });
    const outside = path.join(tmp, 'outside.json');
    fs.writeFileSync(outside, sidecarFor('run-1:home:NEW'));
    fs.symlinkSync(outside, path.join(storageRoot, 'runs', 'run-1', 'home.styles.json'));
    expect(() => planApproval(a, storageRoot)).toThrow(/Access denied: the styles sidecar .* is a symlink/);

    const b = seed('run-2', 'about');
    fs.symlinkSync(outside, styles('about'));
    expect(() => approveSnapshot(b.id, db, opts)).toThrow(/Access denied/);
    expect(fs.lstatSync(styles('about')).isSymbolicLink()).toBe(true);
    expect(readPng('about')).toBe('OLD_about');
    expect(getSnapshotById(b.id, db).status).toBe('DIFF');
  });

  it('derives the sidecar paths from the resolved PNG paths', () => {
    const a = seed('run-1', 'home', { currentStyles: true });
    const plan = planApproval(a, storageRoot);
    expect(plan.files.map((f) => f.target)).toEqual([fs.realpathSync(a.baseline_path), path.join(fs.realpathSync(baselinesDir), 'home.styles.json')]);
    // The sidecar is carried as the bytes that were validated, not re-read when writing.
    expect(plan.files[1].data).toBe(fs.readFileSync(path.join(fs.realpathSync(path.join(storageRoot, 'runs', 'run-1')), 'home.styles.json'), 'utf8'));
  });
});
