import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { monitorEventLoopDelay, performance } from 'node:perf_hooks';
import app from '../src/server/app.js';
import { initDb, closeDb, getSnapshotsByRunId, approveSnapshot } from '../src/server/db.js';
import { importRuns, IMPORT_LIMITS } from '../src/server/importRuns.js';
import { readChangesFile } from '../src/cli/explain/snapshot.js';
import { STYLES_LIMITS, CHANGES_LIMITS } from '../src/shared/schemas.js';
import { writeZip, folderEntries } from './helpers/zip.js';
import { writeFakeRun, fakeStyles } from './helpers/fake-run.js';
import { serializeStyles } from '../src/cli/styles/sidecar.js';

// Since 1.1.0 an import also brings the "what changed" files of each snapshot: the styles
// sidecars (<name>.styles.json, of the screenshot and of the compared baseline copy) and
// <name>.changes.json of a DIFF. They are untrusted like everything else in an artifact:
// staged with a size cap, named by derivation (never by the manifest), hashed against
// run.json, parsed and validated, and a styles sidecar must describe its very PNG.
// Anything wrong rejects the whole input (422; 413 for a file over its size limit).

const sha = (data) => crypto.createHash('sha256').update(data).digest('hex');
const SIDECARS = ['index-desktop.styles.json', 'baselines/index-desktop.styles.json', 'index-desktop.changes.json'];

async function rejection(promise) {
  try {
    await promise;
  } catch (err) {
    return err;
  }
  throw new Error('expected the import to fail');
}

/** Relative path -> sha of every file below dir. */
function tree(dir) {
  const out = {};
  if (!fs.existsSync(dir)) return out;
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

describe('importing the styles sidecars and changes.json', () => {
  let work;
  let storageRoot;
  let db;

  beforeEach(() => {
    work = fs.mkdtempSync(path.join(os.tmpdir(), 'vrt-import-sidecars-'));
    storageRoot = path.join(work, 'storage');
    fs.mkdirSync(storageRoot, { recursive: true });
    db = initDb(path.join(storageRoot, 'data.sqlite'));
  });

  afterEach(() => {
    closeDb();
    fs.rmSync(work, { recursive: true, force: true });
  });

  const opts = (extra = {}) => ({ storageRoot, db, ...extra });
  const runsDir = () => path.join(storageRoot, 'runs');
  const leftovers = () => [
    ...fs.readdirSync(storageRoot).filter((f) => f.startsWith('.import-')),
    ...(fs.existsSync(runsDir()) ? fs.readdirSync(runsDir()).filter((f) => f.startsWith('.import-')) : [])
  ];
  const runCount = () => db.prepare('SELECT COUNT(*) AS n FROM test_runs').get().n;

  /** A fake 1.1.0 run with sidecars in its own folder: { runDir, manifest }. */
  function fakeRun(options = {}) {
    const dir = fs.mkdtempSync(path.join(work, 'ci-'));
    return writeFakeRun(dir, { runId: 'ci_side', sidecars: true, ...options });
  }

  /** Edits run.json of a run folder in place. */
  function editManifest(runDir, edit) {
    const file = path.join(runDir, 'run.json');
    const m = JSON.parse(fs.readFileSync(file, 'utf8'));
    edit(m, m.snapshots[0]);
    fs.writeFileSync(file, JSON.stringify(m, null, 2));
  }

  /** Rewrites a sidecar and refreshes its hash in run.json, so only the content is wrong. */
  function replaceSidecar(runDir, rel, text) {
    fs.writeFileSync(path.join(runDir, rel), text);
    const key = { 'index-desktop.styles.json': 'styles_sha256', 'baselines/index-desktop.styles.json': 'baseline_styles_sha256', 'index-desktop.changes.json': 'changes_sha256' }[rel];
    editManifest(runDir, (_m, s) => { s[key] = sha(Buffer.from(text)); });
  }

  const zipOf = (runDir, prefix = path.basename(runDir)) => writeZip(path.join(work, `a-${crypto.randomUUID()}.zip`), folderEntries(runDir, prefix));

  /** Both input kinds must give the same verdict. */
  async function expectRejected(runDir, status, pattern) {
    for (const source of [{ kind: 'dir', path: runDir }, { kind: 'zip', file: zipOf(runDir) }]) {
      const err = await rejection(importRuns(source, opts()));
      expect(err.status, `${source.kind}: ${err.message}`).toBe(status);
      if (pattern) expect(err.message, source.kind).toMatch(pattern);
      expect(runCount(), source.kind).toBe(0);
      expect(fs.existsSync(runsDir()) ? fs.readdirSync(runsDir()) : [], source.kind).toEqual([]);
      expect(leftovers(), source.kind).toEqual([]);
    }
  }

  describe('happy path', () => {
    it.each(['dir', 'zip'])('imports the sidecars and changes.json byte for byte (%s)', async (kind) => {
      const { runDir } = fakeRun();
      const source = kind === 'dir' ? { kind, path: runDir } : { kind, file: zipOf(runDir) };
      const result = await importRuns(source, opts());
      expect(result.runs).toEqual([expect.objectContaining({ id: 'ci_side', status: 'FAILED', snapshots: 1 })]);
      const imported = tree(path.join(runsDir(), 'ci_side'));
      expect(Object.keys(imported).sort()).toEqual([
        'baselines/index-desktop.png', 'baselines/index-desktop.styles.json',
        'index-desktop-diff.png', 'index-desktop.changes.json', 'index-desktop.png', 'index-desktop.styles.json'
      ]);
      const original = tree(runDir);
      for (const rel of SIDECARS) expect(imported[rel], rel).toBe(original[rel]);
      // The dashboard finds them by derived name next to the screenshot, and can read them.
      const [row] = getSnapshotsByRunId('ci_side', db);
      const changes = readChangesFile(path.join(path.dirname(row.current_path), 'index-desktop.changes.json'));
      expect(changes.status).toBe('explained');
      expect(leftovers()).toEqual([]);
    });

    it('imports a run zipped with run.json at the root of the archive', async () => {
      const { runDir } = fakeRun();
      await importRuns({ kind: 'zip', file: zipOf(runDir, '') }, opts());
      const imported = tree(path.join(runsDir(), 'ci_side'));
      for (const rel of SIDECARS) expect(imported[rel], rel).toBe(sha(fs.readFileSync(path.join(runDir, rel))));
    });

    it('a 1.0.0 run (no sidecar fields at all) imports exactly as before', async () => {
      const { runDir } = writeFakeRun(fs.mkdtempSync(path.join(work, 'old-')), { runId: 'ci_old' });
      editManifest(runDir, (m) => {
        m.tool.version = '1.0.0';
        for (const s of m.snapshots) {
          for (const key of ['styles', 'styles_sha256', 'baseline_styles', 'baseline_styles_sha256', 'changes', 'changes_sha256']) delete s[key];
        }
      });
      const result = await importRuns({ kind: 'zip', file: zipOf(runDir) }, opts());
      expect(result.runs[0]).toMatchObject({ id: 'ci_old', snapshots: 1 });
      expect(Object.keys(tree(path.join(runsDir(), 'ci_old'))).sort()).toEqual(['baselines/index-desktop.png', 'index-desktop-diff.png', 'index-desktop.png']);
    });

    it('a 1.1.0 run made with explain off (all fields null, no files) imports', async () => {
      const { runDir, manifest } = writeFakeRun(fs.mkdtempSync(path.join(work, 'off-')), { runId: 'ci_off' });
      expect(manifest.snapshots[0]).toMatchObject({ styles: null, styles_sha256: null, baseline_styles: null, changes: null, changes_sha256: null });
      await importRuns({ kind: 'dir', path: runDir }, opts());
      expect(Object.keys(tree(path.join(runsDir(), 'ci_off'))).sort()).toEqual(['baselines/index-desktop.png', 'index-desktop-diff.png', 'index-desktop.png']);
    });

    it('a run with only some sidecars (a baseline captured before 1.1.0) imports what it lists', async () => {
      const { runDir } = fakeRun();
      fs.rmSync(path.join(runDir, 'baselines', 'index-desktop.styles.json'));
      editManifest(runDir, (_m, s) => { s.baseline_styles = null; s.baseline_styles_sha256 = null; });
      await importRuns({ kind: 'dir', path: runDir }, opts());
      expect(Object.keys(tree(path.join(runsDir(), 'ci_side')))).toEqual(expect.arrayContaining(['index-desktop.styles.json', 'index-desktop.changes.json']));
      expect(fs.existsSync(path.join(runsDir(), 'ci_side', 'baselines', 'index-desktop.styles.json'))).toBe(false);
    });

    it('the committed 1.1.0 fixture (tests/fixtures/run-1.1.0) imports with its sidecars and changes.json', async () => {
      const fixture = path.resolve('tests/fixtures/run-1.1.0/ci_styles');
      await importRuns({ kind: 'dir', path: fixture }, opts());
      const imported = tree(path.join(runsDir(), 'ci_styles'));
      const original = tree(fixture);
      delete original['run.json'];
      expect(imported).toEqual(original);
      expect(Object.keys(imported)).toContain('index-desktop.changes.json');
    });

    it('approving an imported snapshot promotes its imported sidecar to the baseline', async () => {
      const { runDir } = fakeRun();
      // The local checkout has the same baseline CI compared against (and its sidecar).
      fs.mkdirSync(path.join(storageRoot, 'baselines'), { recursive: true });
      for (const name of ['index-desktop.png', 'index-desktop.styles.json']) {
        fs.copyFileSync(path.join(runDir, 'baselines', name), path.join(storageRoot, 'baselines', name));
      }
      await importRuns({ kind: 'zip', file: zipOf(runDir) }, opts());
      const [row] = getSnapshotsByRunId('ci_side', db);
      approveSnapshot(row.id, db, { storageRoot });
      const baselines = path.join(storageRoot, 'baselines');
      expect(sha(fs.readFileSync(path.join(baselines, 'index-desktop.png')))).toBe(sha(fs.readFileSync(path.join(runDir, 'index-desktop.png'))));
      expect(fs.readFileSync(path.join(baselines, 'index-desktop.styles.json'))).toEqual(fs.readFileSync(path.join(runDir, 'index-desktop.styles.json')));
    });

    it('sidecars count against maxEntries like PNGs', async () => {
      const { runDir } = fakeRun();
      // run.json + 3 PNGs fit in 4; the sidecars make it 7.
      const err = await rejection(importRuns({ kind: 'dir', path: runDir }, opts({ limits: { maxEntries: 4 } })));
      expect(err.status).toBe(413);
      expect(err.message).toMatch(/more than 4 run\.json, PNG and sidecar files/);
      await importRuns({ kind: 'dir', path: runDir }, opts({ limits: { maxEntries: 7 } }));
    });

    it('a sidecar outside every run folder is ignored, like a stray PNG', async () => {
      const { runDir } = fakeRun();
      const entries = [
        ...folderEntries(runDir, 'ci_side'),
        { name: 'stray/index-desktop.styles.json', data: 'not even JSON' },
        { name: 'stray/index-desktop.png', data: 'not a PNG' }
      ];
      const result = await importRuns({ kind: 'zip', file: writeZip(path.join(work, 'stray.zip'), entries) }, opts());
      expect(fs.existsSync(path.join(runsDir(), 'stray'))).toBe(false);
      expect(result.warnings).toEqual(['1 sidecar file not listed in any run.json was ignored.']);
    });

    it('an oversized sidecar outside every run folder is ignored, not a 413', async () => {
      const { runDir } = fakeRun();
      const big = `"${'x'.repeat(STYLES_LIMITS.maxReadBytes)}"`;
      const entries = [
        ...folderEntries(runDir, 'ci_side'),
        { name: 'stray/a-desktop.styles.json', data: big } // its zip header says it is too large
      ];
      const result = await importRuns({ kind: 'zip', file: writeZip(path.join(work, 'big-stray.zip'), entries) }, opts());
      expect(result.runs).toEqual([expect.objectContaining({ id: 'ci_side' })]);
      expect(result.warnings).toEqual(['1 sidecar file not listed in any run.json was ignored.']);

      const dir = path.join(work, 'big-stray-dir');
      fs.cpSync(runDir, path.join(dir, 'ci_side'), { recursive: true });
      fs.mkdirSync(path.join(dir, 'stray'));
      fs.writeFileSync(path.join(dir, 'stray', 'a-desktop.changes.json'), big); // counted while copying
      const fromDir = await importRuns({ kind: 'dir', path: dir }, opts({ runId: 'from_dir' }));
      expect(fromDir.runs).toEqual([expect.objectContaining({ id: 'from_dir' })]);
      expect(leftovers()).toEqual([]);
    });

    it('a run without sidecars imports with no warnings key', async () => {
      const { runDir } = writeFakeRun(fs.mkdtempSync(path.join(work, 'plain-')), { runId: 'ci_plain' });
      expect(await importRuns({ kind: 'dir', path: runDir }, opts())).toEqual({
        runs: [expect.objectContaining({ id: 'ci_plain' })]
      });
    });

    it('unknown keys in changes.json are accepted (a later v1 may add fields) but never shown', async () => {
      const marker = 'UNKNOWN_KEY_MARKER_7f3a';
      const { runDir } = fakeRun({
        edit: (docs) => {
          docs.changes.future_field = { note: marker };
          docs.changes.regions[0].future_region_field = marker;
          docs.changes.regions[0].changes[0].future_change_field = marker;
        }
      });
      await importRuns({ kind: 'zip', file: zipOf(runDir) }, opts());
      const file = path.join(runsDir(), 'ci_side', 'index-desktop.changes.json');
      expect(fs.readFileSync(file)).toEqual(fs.readFileSync(path.join(runDir, 'index-desktop.changes.json')));
      expect(readChangesFile(file).status).toBe('explained');

      const previous = process.env.VISUAL_STORAGE_DIR;
      process.env.VISUAL_STORAGE_DIR = storageRoot;
      const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
      try {
        const base = `http://127.0.0.1:${server.address().port}`;
        for (const url of ['/', '/runs/ci_side', '/api/runs', '/api/runs/ci_side']) {
          const res = await fetch(`${base}${url}`);
          expect(res.status, url).toBe(200);
          expect(await res.text(), url).not.toContain(marker);
        }
      } finally {
        await new Promise((resolve) => server.close(resolve));
        if (previous === undefined) delete process.env.VISUAL_STORAGE_DIR;
        else process.env.VISUAL_STORAGE_DIR = previous;
      }
    });
  });

  describe('hostile input', () => {
    it.each([
      ['styles_sha256', 'index-desktop.styles.json'],
      ['baseline_styles_sha256', 'baselines/index-desktop.styles.json'],
      ['changes_sha256', 'index-desktop.changes.json']
    ])('422 when %s does not match the file', async (key, rel) => {
      const { runDir } = fakeRun();
      editManifest(runDir, (_m, s) => { s[key] = 'f'.repeat(64); });
      await expectRejected(runDir, 422, new RegExp(`${rel.replace(/[./]/g, '\\$&')}" does not match ${key}`));
    });

    it.each([
      ['styles_sha256', 'Z'.repeat(64)], ['styles_sha256', null], ['changes_sha256', 'abc'], ['baseline_styles_sha256', 42]
    ])('422 when %s is not a SHA-256 digest (%j)', async (key, value) => {
      const { runDir } = fakeRun();
      editManifest(runDir, (_m, s) => { s[key] = value; });
      await expectRejected(runDir, 422, new RegExp(key));
    });

    it('422 when a hash is given for a file that is not listed', async () => {
      const { runDir } = fakeRun();
      fs.rmSync(path.join(runDir, 'index-desktop.changes.json'));
      editManifest(runDir, (_m, s) => { s.changes = null; });
      await expectRejected(runDir, 422, /changes_sha256/);
    });

    it('422 when the screenshot\'s sidecar describes another PNG (png_sha256)', async () => {
      const { runDir } = fakeRun();
      // The baseline's sidecar (valid, but of the baseline PNG) put in the screenshot's place.
      replaceSidecar(runDir, 'index-desktop.styles.json', fs.readFileSync(path.join(runDir, 'baselines', 'index-desktop.styles.json'), 'utf8'));
      await expectRejected(runDir, 422, /index-desktop\.styles\.json" describes a different screenshot/);
    });

    it('422 when the baseline copy\'s sidecar describes another PNG (png_sha256)', async () => {
      const { runDir } = fakeRun();
      replaceSidecar(runDir, 'baselines/index-desktop.styles.json', fs.readFileSync(path.join(runDir, 'index-desktop.styles.json'), 'utf8'));
      await expectRejected(runDir, 422, /baselines\/index-desktop\.styles\.json" describes a different screenshot/);
    });

    it('413 for a changes.json over 256 KB, before it is parsed', async () => {
      const { runDir } = fakeRun();
      // Valid JSON, but too large: the size is what refuses it.
      const doc = JSON.parse(fs.readFileSync(path.join(runDir, 'index-desktop.changes.json'), 'utf8'));
      const text = JSON.stringify(doc).replace(/}$/, `,"pad":"${'x'.repeat(CHANGES_LIMITS.maxBytes)}"}`);
      replaceSidecar(runDir, 'index-desktop.changes.json', text);
      await expectRejected(runDir, 413, /index-desktop\.changes\.json" is larger than the 256 KB limit/);
    });

    it('413 for a styles sidecar over 2 MB', async () => {
      const { runDir } = fakeRun();
      const text = fs.readFileSync(path.join(runDir, 'index-desktop.styles.json'), 'utf8')
        .replace(/}\n$/, `,"pad":"${'x'.repeat(STYLES_LIMITS.maxReadBytes)}"}\n`);
      replaceSidecar(runDir, 'index-desktop.styles.json', text);
      await expectRejected(runDir, 413, /index-desktop\.styles\.json" is larger than the 2 MB limit/);
    });

    it('the zip header of an oversized sidecar is refused before it is unpacked', async () => {
      const { runDir } = fakeRun();
      const entries = folderEntries(runDir, 'ci_side').map((e) => (
        e.name.endsWith('.changes.json') ? { ...e, declaredSize: CHANGES_LIMITS.maxBytes + 1 } : e));
      const err = await rejection(importRuns({ kind: 'zip', file: writeZip(path.join(work, 'h.zip'), entries) }, opts()));
      expect(err.status).toBe(413);
      expect(err.message).toMatch(/index-desktop\.changes\.json" is larger than the 256 KB limit/);
    });

    it.each([
      ['not JSON', 'index-desktop.changes.json', '{"schema": '],
      ['a JSON array', 'index-desktop.changes.json', '[]'],
      ['the wrong schema', 'index-desktop.changes.json', '{"schema":"visual-ci-styles","version":1}'],
      ['a styles file in the changes place', 'index-desktop.changes.json', null],
      ['an invalid styles sidecar', 'index-desktop.styles.json', '{"schema":"visual-ci-styles","version":1,"png_sha256":"x"}'],
      ['a styles sidecar of version 2', 'baselines/index-desktop.styles.json', 'v2'],
      ['invalid UTF-8', 'index-desktop.changes.json', Buffer.from([0x7b, 0x22, 0xff, 0xfe, 0x22, 0x7d])],
      ['a byte order mark', 'index-desktop.changes.json', 'bom']
    ])('422 for %s', async (_label, rel, content) => {
      const { runDir } = fakeRun();
      let data = content;
      if (content === null) data = fs.readFileSync(path.join(runDir, 'index-desktop.styles.json'));
      if (content === 'v2') data = fs.readFileSync(path.join(runDir, rel), 'utf8').replace('"version":1', '"version":2');
      if (content === 'bom') data = `\uFEFF${fs.readFileSync(path.join(runDir, rel), 'utf8')}`;
      fs.writeFileSync(path.join(runDir, rel), data);
      const key = { 'index-desktop.styles.json': 'styles_sha256', 'baselines/index-desktop.styles.json': 'baseline_styles_sha256', 'index-desktop.changes.json': 'changes_sha256' }[rel];
      editManifest(runDir, (_m, s) => { s[key] = sha(Buffer.from(data)); });
      await expectRejected(runDir, 422, /is not a valid (styles sidecar|changes file)/);
    });

    describe('bidi and control characters', () => {
      const RLO = '\u202E';
      it.each([
        ['a selector in changes.json', 'changes', (d) => { d.changes.regions[0].changes[0].selector = `body${RLO}evil`; }],
        ['an element text in a styles sidecar', 'styles', (d) => { d.styles.elements[2].t = `Hel${RLO}lo`; }],
        ['a C0 control in a computed value', 'baselineStyles', (d) => { d.baselineStyles.styles[0][1] = 'red\u001b[31m'; }],
        ['an unknown key\'s value in changes.json', 'changes', (d) => { d.changes.extra = { note: `x${RLO}y` }; }],
        ['an unknown key\'s name in changes.json', 'changes', (d) => { d.changes[`ex${RLO}tra`] = 1; }],
        ['a zero-width character deep inside an unknown key', 'changes', (d) => { d.changes.regions[0].extra = [[[{ a: 'b\u200Bc' }]]]; }],
        ['a line separator in a styles selector', 'styles', (d) => { d.styles.elements[1].sel = 'body\u2028x'; }]
      ])('422 for one in %s', async (_label, which, edit) => {
        const { runDir } = fakeRun({
          edit: (docs) => {
            edit(docs);
            // serializeStyles refuses unknown keys: styles edits are written as plain JSON.
            if (which !== 'changes') docs[which] = JSON.stringify(docs[which]);
          }
        });
        await expectRejected(runDir, 422, /control or invisible formatting character/);
      });

      it('422 when the character is written as a JSON escape (\\u202e)', async () => {
        const { runDir } = fakeRun();
        const text = fs.readFileSync(path.join(runDir, 'index-desktop.changes.json'), 'utf8').replace('"body"', '"bo\\u202edy"');
        replaceSidecar(runDir, 'index-desktop.changes.json', text);
        await expectRejected(runDir, 422, /control or invisible formatting character/);
      });

      it('a deeply nested unknown value is refused before it is parsed', async () => {
        const { runDir } = fakeRun();
        const doc = JSON.parse(fs.readFileSync(path.join(runDir, 'index-desktop.changes.json'), 'utf8'));
        const deep = `${'['.repeat(50000)}"\u202E"${']'.repeat(50000)}`;
        replaceSidecar(runDir, 'index-desktop.changes.json', JSON.stringify(doc).replace(/}$/, `,"deep":${deep}}`));
        await expectRejected(runDir, 422, /nested more than 64 levels deep/);
      });
    });

    describe('the shape of a listed sidecar is bounded before it is parsed', () => {
      const styles = (runDir) => JSON.parse(fs.readFileSync(path.join(runDir, 'index-desktop.styles.json'), 'utf8'));
      it.each([
        ['65 levels deep', (d) => { d.extra = JSON.parse(`${'['.repeat(64)}${']'.repeat(64)}`); }, /nested more than 64 levels deep/],
        ['an object of 65 keys', (d) => { d.extra = Object.fromEntries(Array.from({ length: 65 }, (_, i) => [`k${i}`, 0])); }, /an object with more than 64 keys/],
        ['more than 300,000 values', (d) => { d.extra = new Array(300001).fill(0); }, /more than 300000 values/]
      ])('422 for %s (hidden under an unknown key)', async (_label, edit, message) => {
        const { runDir } = fakeRun();
        const doc = styles(runDir);
        edit(doc);
        replaceSidecar(runDir, 'index-desktop.styles.json', JSON.stringify(doc));
        await expectRejected(runDir, 422, message);
      });

      it('64 levels and 64 keys are fine (strings and escaped quotes do not count)', async () => {
        const { runDir } = fakeRun();
        const doc = styles(runDir);
        // The document itself is level 1, so 63 more; brackets and colons inside strings are text.
        doc.extra = JSON.parse(`${'['.repeat(63)}"[[{:,\\"}]"${']'.repeat(63)}`);
        doc.wide = Object.fromEntries(Array.from({ length: 64 }, (_, i) => [`k${i}`, '{"a":[1,2]}']));
        replaceSidecar(runDir, 'index-desktop.styles.json', JSON.stringify(doc));
        await importRuns({ kind: 'dir', path: runDir }, opts());
        expect(fs.readFileSync(path.join(runsDir(), 'ci_side', 'index-desktop.styles.json'), 'utf8')).toBe(JSON.stringify(doc));
      });
    });

    describe('sidecars not listed in run.json are ignored, like unlisted PNGs', () => {
      it('a sidecar file the manifest does not list (field null) is not imported', async () => {
        const { runDir } = fakeRun();
        editManifest(runDir, (_m, s) => { s.changes = null; s.changes_sha256 = null; });
        const result = await importRuns({ kind: 'zip', file: zipOf(runDir) }, opts());
        expect(result.warnings).toEqual(['1 sidecar file not listed in any run.json was ignored.']);
        expect(fs.existsSync(path.join(runsDir(), 'ci_side', 'index-desktop.changes.json'))).toBe(false);
        expect(fs.existsSync(path.join(runsDir(), 'ci_side', 'index-desktop.styles.json'))).toBe(true);
      });

      it.each([
        ['another snapshot\'s name', 'about-desktop.styles.json'],
        ['in baselines/', 'baselines/about-desktop.changes.json'],
        ['in another subfolder', 'extra/index-desktop.styles.json']
      ])('an extra sidecar (%s) is not imported, and not even parsed', async (_label, rel) => {
        const { runDir } = fakeRun();
        fs.mkdirSync(path.dirname(path.join(runDir, rel)), { recursive: true });
        fs.writeFileSync(path.join(runDir, rel), `${'['.repeat(100000)}`); // would be refused if it were parsed
        for (const source of [{ kind: 'dir', path: runDir }, { kind: 'zip', file: zipOf(runDir) }]) {
          const result = await importRuns(source, opts({ runId: `r_${source.kind}` }));
          expect(result.warnings, source.kind).toEqual(['1 sidecar file not listed in any run.json was ignored.']);
          expect(fs.existsSync(path.join(runsDir(), `r_${source.kind}`, rel)), source.kind).toBe(false);
        }
      });

      it('an oversized unlisted sidecar is ignored too; a listed one is a 413', async () => {
        const { runDir } = fakeRun();
        fs.writeFileSync(path.join(runDir, 'other-desktop.changes.json'), 'x'.repeat(CHANGES_LIMITS.maxBytes + 1));
        const result = await importRuns({ kind: 'zip', file: zipOf(runDir) }, opts());
        expect(result.warnings).toEqual(['1 sidecar file not listed in any run.json was ignored.']);
      });

      it('visual-ci import prints the warning', async () => {
        const { runDir } = fakeRun();
        fs.copyFileSync(path.join(runDir, 'index-desktop.styles.json'), path.join(runDir, 'about-desktop.styles.json'));
        const env = { ...process.env, VISUAL_STORAGE_DIR: path.join(work, 'cli-storage') };
        for (const key of ['CI', 'GITHUB_STEP_SUMMARY']) delete env[key];
        const out = await new Promise((resolve) => {
          execFile('node', [path.resolve('src/cli/index.js'), 'import', runDir], { cwd: work, env }, (err, stdout, stderr) => {
            resolve({ code: err ? err.code : 0, stdout, stderr });
          });
        });
        expect(out.code, out.stderr).toBe(0);
        expect(out.stderr).toContain('[WARN] 1 sidecar file not listed in any run.json was ignored.');
        expect(out.stdout).toContain('Imported 1 run');
      });
    });

    it('422 when a listed sidecar is missing', async () => {
      const { runDir } = fakeRun();
      fs.rmSync(path.join(runDir, 'baselines', 'index-desktop.styles.json'));
      await expectRejected(runDir, 422, /baselines\/index-desktop\.styles\.json" is missing from the input/);
    });

    it('a symlinked sidecar in a folder is not followed: the listed file is then missing', async () => {
      const { runDir } = fakeRun();
      const secret = path.join(work, 'secret.changes.json');
      fs.renameSync(path.join(runDir, 'index-desktop.changes.json'), secret);
      fs.symlinkSync(secret, path.join(runDir, 'index-desktop.changes.json'));
      const err = await rejection(importRuns({ kind: 'dir', path: runDir }, opts()));
      expect(err.status).toBe(422);
      expect(err.message).toMatch(/index-desktop\.changes\.json" is missing from the input/);
    });

    it('a symlink entry in a zip is not extracted: the listed file is then missing', async () => {
      const { runDir } = fakeRun();
      const entries = folderEntries(runDir, 'ci_side').map((e) => (
        e.name.endsWith('.changes.json') ? { name: e.name, data: '/etc/passwd', mode: 0o120777 } : e));
      const err = await rejection(importRuns({ kind: 'zip', file: writeZip(path.join(work, 'link.zip'), entries) }, opts()));
      expect(err.status).toBe(422);
      expect(err.message).toMatch(/is missing from the input/);
    });

    describe('names come from the route and viewport, never from run.json', () => {
      it.each([
        ['styles', '../../../evil.styles.json'],
        ['styles', '/etc/passwd'],
        ['styles', 'baselines/index-desktop.styles.json'],
        ['styles', 'about-desktop.styles.json'],
        ['baseline_styles', 'baselines/../../evil.styles.json'],
        ['baseline_styles', 'index-desktop.styles.json'],
        ['changes', '../index-desktop.changes.json'],
        ['changes', 'index-desktop.changes.json/'],
        ['changes', 'C:\\evil.changes.json'],
        ['changes', 42]
      ])('422 for %s = %j', async (key, value) => {
        const { runDir } = fakeRun();
        editManifest(runDir, (_m, s) => { s[key] = value; });
        await expectRejected(runDir, 422, new RegExp(`\\.${key} must be`));
        expect(fs.existsSync(path.join(work, 'evil.styles.json'))).toBe(false);
      });

      it('422 for a changes file on a snapshot that is not a DIFF', async () => {
        const { runDir } = fakeRun();
        editManifest(runDir, (m, s) => {
          s.status = 'MATCH';
          s.mismatch_percentage = 0;
          m.run.status = 'PASSED';
        });
        await expectRejected(runDir, 422, /\.changes must be null/);
      });
    });
  });

  it('IMPORT_LIMITS has a size cap per sidecar kind, matching the validators', () => {
    expect(IMPORT_LIMITS.maxStylesBytes).toBe(STYLES_LIMITS.maxReadBytes);
    expect(IMPORT_LIMITS.maxChangesBytes).toBe(CHANGES_LIMITS.maxBytes);
  });

  describe('sidecars have their own size budget; the PNG total is as before 1.1.0', () => {
    it('IMPORT_LIMITS: 500 MB for run.json and PNGs, 512 MB for sidecars', () => {
      expect(IMPORT_LIMITS.maxTotalBytes).toBe(500 * 1024 * 1024);
      expect(IMPORT_LIMITS.maxSidecarTotalBytes).toBe(512 * 1024 * 1024);
    });

    it('a run whose PNGs and run.json fill maxTotalBytes exactly still imports with realistic sidecars', async () => {
      // A realistic, large styles sidecar: 4000 elements, about 300 KB.
      const elements = Array.from({ length: 4000 }, (_, i) => ({
        p: i === 0 ? -1 : 0, tag: i === 0 ? 'html' : 'div', sel: i === 0 ? 'html' : `div.card:nth-child(${i})`,
        box: [i % 64, i, 120, 24], s: i % 2, ...(i % 3 ? { t: `Item number ${i}` } : {})
      }));
      const { runDir } = fakeRun({
        edit: (docs) => {
          docs.styles = { ...docs.styles, elements };
          docs.baselineStyles = { ...docs.baselineStyles, elements };
        }
      });
      const size = (rel) => fs.statSync(path.join(runDir, rel)).size;
      expect(size('index-desktop.styles.json')).toBeGreaterThan(250 * 1024);
      const pngAndManifest = ['run.json', 'index-desktop.png', 'index-desktop-diff.png', 'baselines/index-desktop.png'].reduce((n, rel) => n + size(rel), 0);
      const result = await importRuns({ kind: 'zip', file: zipOf(runDir) }, opts({ limits: { maxTotalBytes: pngAndManifest } }));
      expect(result.runs).toEqual([expect.objectContaining({ id: 'ci_side' })]);
      expect(size('index-desktop.styles.json')).toBe(fs.statSync(path.join(runsDir(), 'ci_side', 'index-desktop.styles.json')).size);
      // One byte less for the PNGs is still a 413, as before.
      const err = await rejection(importRuns({ kind: 'zip', file: zipOf(runDir) }, opts({ runId: 'again', limits: { maxTotalBytes: pngAndManifest - 1 } })));
      expect(err.status).toBe(413);
    });

    it('413 when the sidecars together pass maxSidecarTotalBytes', async () => {
      const { runDir } = fakeRun();
      const err = await rejection(importRuns({ kind: 'dir', path: runDir }, opts({ limits: { maxSidecarTotalBytes: 1000 } })));
      expect(err.status).toBe(413);
      expect(err.message).toContain('sidecar files in the import are larger than');
    });
  });

  describe('a hostile archive cannot keep the importer busy', () => {
    const MAX = STYLES_LIMITS.maxReadBytes - 64;
    // What used to cost 250-570 ms each: deep nesting, and ~200k keys in one object.
    // (256 KB deep ones keep the test's disk use down; nothing about them is parsed now.)
    const deep = () => { const d = Math.floor((MAX / 8 - 20) / 2); return `{"u":${'['.repeat(d)}${']'.repeat(d)}}`; };
    const manyKeys = () => {
      const parts = [];
      let length = 10;
      for (let i = 0; length < MAX - 20; i++) {
        const part = `"k${i}":0`;
        parts.push(part);
        length += part.length + 1;
      }
      return `{"u":{${parts.join(',')}}}`;
    };

    async function timedImport(source) {
      const loop = monitorEventLoopDelay({ resolution: 10 });
      loop.enable();
      const started = performance.now();
      try {
        return { result: await importRuns(source, opts()), ms: performance.now() - started, maxBlockMs: loop.max / 1e6 };
      } catch (err) {
        return { err, ms: performance.now() - started, maxBlockMs: loop.max / 1e6 };
      } finally {
        loop.disable();
      }
    }

    it('240 hostile sidecars (up to 2 MB) nobody lists are never parsed: quick, and the event loop never stalls', async () => {
      const { runDir } = fakeRun();
      const [d, k] = [deep(), manyKeys()];
      const entries = [...folderEntries(runDir, 'ci_side')];
      for (let i = 0; i < 240; i++) entries.push({ name: `ci_side/h${i}-desktop.styles.json`, data: i % 16 === 0 ? k : d });
      entries.push({ name: 'no-run/x-desktop.styles.json', data: k });
      const { result, err, ms, maxBlockMs } = await timedImport({ kind: 'zip', file: writeZip(path.join(work, 'dos.zip'), entries) });
      expect(err).toBeUndefined();
      expect(result.warnings).toEqual(['241 sidecar files not listed in any run.json were ignored.']);
      expect(ms).toBeLessThan(15000); // about 2 s on a laptop (was 76 s)
      expect(maxBlockMs).toBeLessThan(100);
    }, 60000);

    it('a listed hostile sidecar is refused, and the worst shape within the limits is cheap', async () => {
      const { runDir } = fakeRun();
      replaceSidecar(runDir, 'index-desktop.styles.json', manyKeys());
      const refused = await timedImport({ kind: 'dir', path: runDir });
      expect(refused.err.status).toBe(422);
      expect(refused.err.message).toMatch(/an object with more than 64 keys/);
      expect(refused.maxBlockMs).toBeLessThan(100);

      // Just inside every limit: ~100k small objects under an unknown key of a valid sidecar.
      const doc = JSON.parse(fs.readFileSync(path.join(runDir, 'baselines', 'index-desktop.styles.json'), 'utf8'));
      doc.extra = new Array(99000).fill({ a: 0 });
      replaceSidecar(runDir, 'baselines/index-desktop.styles.json', JSON.stringify(doc));
      replaceSidecar(runDir, 'index-desktop.styles.json', serializeStyles(fakeStyles(sha(fs.readFileSync(path.join(runDir, 'index-desktop.png'))), 'rgb(200, 30, 30)')));
      const heavy = await timedImport({ kind: 'dir', path: runDir });
      expect(heavy.err).toBeUndefined();
      expect(heavy.maxBlockMs).toBeLessThan(150);
    }, 60000);
  });
});
