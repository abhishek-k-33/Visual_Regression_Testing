import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { PNG } from 'pngjs';
import { compareSnapshot } from '../src/cli/compare.js';
import { serializeStyles } from '../src/cli/styles/sidecar.js';
import { validateStyles } from '../src/shared/schemas.js';

// The baseline lifecycle of styles sidecars: every place that promotes a screenshot
// (a new baseline, the per-run baseline copy, --update-baselines) copies a valid
// sidecar of that PNG along, or removes a stale one. A baseline without a sidecar (e.g.
// one committed before 1.1.0) is simply "unavailable".

const sha = (data) => crypto.createHash('sha256').update(data).digest('hex');
const CLI = path.resolve('src/cli/index.js');

function solidPng(r, g, b) {
  const png = new PNG({ width: 10, height: 10 });
  for (let i = 0; i < png.data.length; i += 4) {
    png.data.set([r, g, b, 255], i);
  }
  return PNG.sync.write(png);
}

const sidecarFor = (pngBytes, label = 'x') => serializeStyles({
  schema: 'visual-ci-styles',
  version: 1,
  png_sha256: sha(pngBytes),
  page: { viewport: { width: 10, height: 10 }, document: { width: 10, height: 10 } },
  props: ['color'],
  styles: [[label]],
  elements: [{ p: -1, tag: 'html', sel: 'html', box: [0, 0, 10, 10], s: 0 }],
  truncated: false
});

describe('compareSnapshot and styles sidecars', () => {
  const RED = solidPng(255, 0, 0);
  const BLUE = solidPng(0, 0, 255);
  let tmp;
  let baselinesDir;
  let runDir;
  const baselinePng = () => path.join(baselinesDir, 'index-desktop.png');
  const baselineStyles = () => path.join(baselinesDir, 'index-desktop.styles.json');
  const perRunStyles = () => path.join(runDir, 'baselines', 'index-desktop.styles.json');

  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vrt-styles-compare-'));
    baselinesDir = path.join(tmp, 'baselines');
    runDir = path.join(tmp, 'runs', 'run_1');
    fs.mkdirSync(runDir, { recursive: true });
  });
  afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

  /** Writes the current screenshot (and optionally its sidecar), then compares it. */
  function compare(png, { styles = true, strict = false, explain } = {}) {
    const current = path.join(runDir, 'index-desktop.png');
    fs.writeFileSync(current, png);
    let stylesPath = null;
    if (styles) {
      stylesPath = path.join(runDir, 'index-desktop.styles.json');
      fs.writeFileSync(stylesPath, sidecarFor(png, 'current'));
    }
    return compareSnapshot({ route: '/', viewport: 'desktop', filepath: current, stylesPath }, { baselinesDir, diffDir: runDir, createMissingBaselines: !strict, explain });
  }

  it('NEW_BASELINE promotes the screenshot\'s sidecar with it', () => {
    const r = compare(RED);
    expect(r.status).toBe('NEW_BASELINE');
    expect(fs.readFileSync(baselineStyles(), 'utf8')).toBe(sidecarFor(RED, 'current'));
    expect(r.stylesPath).toBe(path.join(runDir, 'index-desktop.styles.json'));
    expect(r.baselineStylesPath).toBe(r.stylesPath); // like baselineSnapshotPath: the baseline is this screenshot
  });

  it('NEW_BASELINE without a sidecar removes a stale baseline sidecar', () => {
    fs.mkdirSync(baselinesDir, { recursive: true });
    fs.writeFileSync(baselineStyles(), sidecarFor(BLUE)); // left behind, e.g. the PNG was deleted by hand
    const r = compare(RED, { styles: false });
    expect(r.status).toBe('NEW_BASELINE');
    expect(fs.existsSync(baselineStyles())).toBe(false);
    expect(r).toMatchObject({ stylesPath: null, baselineStylesPath: null });
  });

  it('strict MISSING_BASELINE writes no baseline sidecar', () => {
    const r = compare(RED, { strict: true });
    expect(r.status).toBe('MISSING_BASELINE');
    expect(fs.existsSync(baselineStyles())).toBe(false);
    expect(r.baselineStylesPath).toBeNull();
    expect(r.stylesPath).not.toBeNull();
  });

  it.each([
    ['NEW_BASELINE', false],
    ['MISSING_BASELINE', true]
  ])('a reused run id: %s removes the per-run baseline sidecar and changes.json an earlier run left', (status, strict) => {
    // An earlier run with this id compared against a baseline that has since been deleted.
    fs.mkdirSync(path.dirname(perRunStyles()), { recursive: true });
    fs.writeFileSync(perRunStyles(), sidecarFor(BLUE, 'old'));
    fs.writeFileSync(path.join(runDir, 'index-desktop.changes.json'), '{"old":true}');
    const r = compare(RED, { strict, explain: { enabled: true } });
    expect(r.status).toBe(status);
    expect(fs.existsSync(perRunStyles())).toBe(false);
    expect(fs.existsSync(path.join(runDir, 'index-desktop.changes.json'))).toBe(false);
    expect(r.stylesPath).not.toBeNull(); // the screenshot's own sidecar stays
  });

  it('explain off: a valid baseline sidecar is not copied into the run (it carries page text), and an older copy goes', () => {
    fs.mkdirSync(baselinesDir, { recursive: true });
    fs.writeFileSync(baselinePng(), BLUE);
    fs.writeFileSync(baselineStyles(), sidecarFor(BLUE, 'baseline'));
    fs.mkdirSync(path.dirname(perRunStyles()), { recursive: true });
    fs.writeFileSync(perRunStyles(), 'LEFT OVER');
    const r = compare(RED, { styles: false, explain: { enabled: false } });
    expect(r.status).toBe('DIFF');
    expect(r.baselineStylesPath).toBeNull();
    expect(fs.existsSync(perRunStyles())).toBe(false);
    expect(fs.readdirSync(path.join(runDir, 'baselines'))).toEqual(['index-desktop.png']);
    expect(fs.readFileSync(baselineStyles(), 'utf8')).toBe(sidecarFor(BLUE, 'baseline')); // compare never changes the baseline
  });

  it('explain off: NEW_BASELINE promotes no sidecar, even one lying next to the screenshot, and removes a stale one', () => {
    fs.mkdirSync(baselinesDir, { recursive: true });
    fs.writeFileSync(baselineStyles(), sidecarFor(BLUE)); // left behind
    const r = compare(RED, { explain: { enabled: false } }); // a valid sidecar of RED next to it
    expect(r.status).toBe('NEW_BASELINE');
    expect(fs.existsSync(baselineStyles())).toBe(false);
    expect(r.baselineStylesPath).toBeNull();
  });

  it('copies a valid baseline sidecar next to the per-run baseline copy', () => {
    fs.mkdirSync(baselinesDir, { recursive: true });
    fs.writeFileSync(baselinePng(), BLUE);
    fs.writeFileSync(baselineStyles(), sidecarFor(BLUE, 'baseline'));
    const r = compare(RED);
    expect(r.status).toBe('DIFF');
    expect(r.baselineStylesPath).toBe(perRunStyles());
    expect(fs.readFileSync(perRunStyles(), 'utf8')).toBe(sidecarFor(BLUE, 'baseline'));
    expect(fs.readFileSync(baselineStyles(), 'utf8')).toBe(sidecarFor(BLUE, 'baseline')); // compare never changes it
  });

  it.each([
    ['missing (a baseline captured before sidecars existed)', () => {}],
    ['stale (it describes another PNG)', () => fs.writeFileSync(baselineStyles(), sidecarFor(RED))],
    ['not valid JSON', () => fs.writeFileSync(baselineStyles(), '{')],
    ['invalid', () => fs.writeFileSync(baselineStyles(), JSON.stringify({ schema: 'visual-ci-styles', version: 1 }))]
  ])('a baseline sidecar that is %s is unavailable: no copy, and the comparison still works', (_label, setup) => {
    fs.mkdirSync(baselinesDir, { recursive: true });
    fs.writeFileSync(baselinePng(), BLUE);
    setup();
    // A copy left in the run folder by an earlier run with the same id must go too.
    fs.mkdirSync(path.dirname(perRunStyles()), { recursive: true });
    fs.writeFileSync(perRunStyles(), 'LEFT OVER');
    const r = compare(RED);
    expect(r.status).toBe('DIFF');
    expect(r.baselineStylesPath).toBeNull();
    expect(fs.existsSync(perRunStyles())).toBe(false);
    expect(r.stylesPath).not.toBeNull();
  });
});

describe('the CLI and styles sidecars (real Chromium)', () => {
  let site;
  let color = 'white';
  let workDir;
  const storage = () => path.join(workDir, 'storage');
  const runDir = (id) => path.join(storage(), 'runs', id);
  const manifestOf = (id) => JSON.parse(fs.readFileSync(path.join(runDir(id), 'run.json'), 'utf8'));
  const baselineStyles = () => path.join(storage(), 'baselines', 'index-desk.styles.json');
  const baselinePng = () => path.join(storage(), 'baselines', 'index-desk.png');

  function writeConfig(extra = {}) {
    fs.writeFileSync(path.join(workDir, 'visual.config.json'), JSON.stringify({
      baseUrl: `http://127.0.0.1:${site.address().port}`,
      routes: ['/'],
      viewports: [{ name: 'desk', width: 400, height: 300 }],
      threshold: 0.01,
      ...extra
    }));
  }

  function runCli(args) {
    const env = { ...process.env, VISUAL_STORAGE_DIR: storage() };
    for (const key of ['CI', 'GITHUB_STEP_SUMMARY']) delete env[key];
    return new Promise((resolve) => {
      execFile('node', [CLI, 'test', ...args], { cwd: workDir, env }, (err, stdout, stderr) => {
        resolve({ code: err ? err.code : 0, out: stdout + stderr });
      });
    });
  }

  beforeAll(async () => {
    site = http.createServer((req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.end(`<!doctype html><body style="margin:0;background:${color}"><h1>Styles</h1></body>`);
    });
    await new Promise((resolve) => site.listen(0, '127.0.0.1', resolve));
    workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vrt-cli-styles-'));
    writeConfig();
  });

  afterAll(async () => {
    await new Promise((resolve) => site.close(resolve));
    fs.rmSync(workDir, { recursive: true, force: true });
  });

  it('--update-baselines with a reused run id removes the per-run baseline sidecar an earlier run left', async () => {
    const stale = path.join(runDir('run_reused'), 'baselines', 'index-desk.styles.json');
    fs.mkdirSync(path.dirname(stale), { recursive: true });
    fs.writeFileSync(stale, '{"old":true}');
    const { code } = await runCli(['--update-baselines', '-r', 'run_reused']);
    expect(code).toBe(0);
    expect(fs.existsSync(stale)).toBe(false);
    expect(manifestOf('run_reused').snapshots[0].baseline_styles).toBe('index-desk.styles.json');
  }, 60000);

  it('--update-baselines promotes the sidecar and records it in run.json', async () => {
    const { code } = await runCli(['--update-baselines', '-r', 'run_update']);
    expect(code).toBe(0);
    const s = manifestOf('run_update').snapshots[0];
    expect(s).toMatchObject({ status: 'NEW_BASELINE', styles: 'index-desk.styles.json', baseline_styles: 'index-desk.styles.json' });
    expect(s.styles_sha256).toBe(sha(fs.readFileSync(path.join(runDir('run_update'), s.styles))));
    expect(s.baseline_styles_sha256).toBe(s.styles_sha256);
    const sidecar = JSON.parse(fs.readFileSync(baselineStyles(), 'utf8'));
    expect(() => validateStyles(sidecar)).not.toThrow();
    expect(sidecar.png_sha256).toBe(sha(fs.readFileSync(baselinePng())));
    expect(sidecar.elements.find((e) => e.tag === 'h1').t).toBe('Styles');
  }, 60000);

  it('a regression records both sidecars: the screenshot\'s and the compared baseline\'s copy', async () => {
    color = 'red';
    const { code } = await runCli(['-r', 'run_diff']);
    expect(code).toBe(1);
    const s = manifestOf('run_diff').snapshots[0];
    expect(s).toMatchObject({ status: 'DIFF', styles: 'index-desk.styles.json', baseline_styles: 'baselines/index-desk.styles.json' });
    expect(s.baseline_styles_sha256).toBe(sha(fs.readFileSync(baselineStyles())));
    const current = JSON.parse(fs.readFileSync(path.join(runDir('run_diff'), s.styles), 'utf8'));
    const body = current.elements.find((e) => e.tag === 'body');
    expect(current.styles[body.s][current.props.indexOf('background-color')]).toBe('rgb(255, 0, 0)');
  }, 60000);

  it('explain off against a baseline with a valid sidecar: no styles in the run folder, baseline_styles null', async () => {
    expect(fs.existsSync(baselineStyles())).toBe(true); // from the --update-baselines test above
    writeConfig({ explain: false });
    try {
      const { code } = await runCli(['-r', 'run_off_compare']);
      expect(code).toBe(1);
      const s = manifestOf('run_off_compare').snapshots[0];
      expect(s).toMatchObject({ status: 'DIFF', styles: null, baseline_styles: null, baseline_styles_sha256: null, changes: null });
      const all = fs.readdirSync(runDir('run_off_compare'), { recursive: true });
      expect(all.filter((f) => String(f).endsWith('.json')).sort()).toEqual(['run.json']);
      expect(fs.existsSync(baselineStyles())).toBe(true); // compare never changes the baseline
    } finally {
      writeConfig();
    }
  }, 60000);

  it('--update-baselines with explain disabled removes the now stale baseline sidecar', async () => {
    writeConfig({ explain: { enabled: false } });
    const { code } = await runCli(['--update-baselines', '-r', 'run_update_off']);
    expect(code).toBe(0);
    expect(fs.existsSync(baselinePng())).toBe(true);
    expect(fs.existsSync(baselineStyles())).toBe(false);
    const s = manifestOf('run_update_off').snapshots[0];
    expect(s).toMatchObject({ styles: null, styles_sha256: null, baseline_styles: null, baseline_styles_sha256: null });
    expect(fs.readdirSync(runDir('run_update_off')).filter((f) => f.endsWith('.json')).sort()).toEqual(['run.json']);
  }, 60000);

  it('comparing against a baseline without a sidecar works and records baseline_styles: null', async () => {
    writeConfig();
    color = 'white';
    const { code } = await runCli(['-r', 'run_no_baseline_styles']);
    expect([0, 1]).toContain(code);
    const s = manifestOf('run_no_baseline_styles').snapshots[0];
    expect(s.styles).toBe('index-desk.styles.json');
    expect(s).toMatchObject({ baseline_styles: null, baseline_styles_sha256: null });
  }, 60000);
});
