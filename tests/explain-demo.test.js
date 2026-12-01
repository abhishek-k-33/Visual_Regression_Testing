import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { createDemoServer } from '../scripts/demo-app.js';
import { readChangesFile } from '../src/cli/explain/snapshot.js';

// "What changed" end to end, real Chromium: baselines from the demo's original page,
// then the regressed page (DEMO_VARIANT=regressed: red heading, more space under the
// paragraph, a purple, wider, shifted, rounder button). The explanation must name those.

const CLI = path.resolve('src/cli/index.js');
const sha = (data) => crypto.createHash('sha256').update(data).digest('hex');

describe('visual-ci test explains the demo regression (real Chromium)', () => {
  let server;
  let variant = 'original';
  let workDir;
  const storage = () => path.join(workDir, 'storage');
  const runDir = (id) => path.join(storage(), 'runs', id);
  const changesOf = (id) => path.join(runDir(id), 'index-desktop.changes.json');

  function writeConfig(extra = {}) {
    fs.writeFileSync(path.join(workDir, 'visual.config.json'), JSON.stringify({
      baseUrl: `http://127.0.0.1:${server.address().port}`,
      routes: ['/'],
      viewports: [{ name: 'desktop', width: 1280, height: 800 }],
      ...extra
    }));
  }

  function runCli(args) {
    const env = { ...process.env, VISUAL_STORAGE_DIR: storage() };
    for (const key of ['CI', 'GITHUB_STEP_SUMMARY', 'GITHUB_ACTIONS']) delete env[key];
    return new Promise((resolve) => {
      execFile('node', [CLI, 'test', ...args], { cwd: workDir, env }, (err, stdout, stderr) => {
        resolve({ code: err ? err.code : 0, stdout, stderr });
      });
    });
  }

  beforeAll(async () => {
    server = createDemoServer(() => variant);
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vrt-explain-demo-'));
    writeConfig();
    const { code } = await runCli(['--update-baselines', '-r', 'baseline']);
    expect(code).toBe(0);
    variant = 'regressed';
  }, 60000);

  afterAll(async () => {
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(workDir, { recursive: true, force: true });
  });

  it('changes.json names the heading colour, the button background and the cause of the button\'s move', async () => {
    const { code, stdout } = await runCli(['-r', 'regressed']);
    expect(code).toBe(1);
    const doc = readChangesFile(changesOf('regressed'));
    expect(['explained', 'partial']).toContain(doc.status);
    const all = doc.regions.flatMap((r) => r.changes);
    const prop = (selectorEnd, name) => all.find((c) => c.kind === 'style' && c.selector.endsWith(selectorEnd))?.props.find((p) => p.name === name);

    expect(prop('h1', 'color')).toEqual({ name: 'color', from: 'rgb(56, 189, 248)', to: 'rgb(244, 63, 94)' });
    expect(prop('a.btn', 'background-color')).toEqual({ name: 'background-color', from: 'rgb(41, 151, 255)', to: 'rgb(139, 92, 246)' });
    expect(prop('p', 'margin-bottom')).toEqual({ name: 'margin-bottom', from: '32px', to: '48px' });
    expect(prop('a.btn', 'padding-left')).toMatchObject({ from: '28px', to: '44px' });

    // The button moved down by the paragraph's extra margin, relative to its card.
    const button = all.find((c) => c.selector.endsWith('a.btn'));
    expect(button.move.dy).not.toBe(0);
    expect(button.cause).toEqual({ selector: expect.stringMatching(/> p$/), prop: 'margin-bottom', from: '32px', to: '48px' });
    // Everything that moved has a cause, except the card itself (it says it resized).
    for (const c of all.filter((x) => x.move && !x.selector.endsWith('div.card'))) expect(c.cause).not.toBeNull();

    // The terminal shows it under the [FAIL] line.
    expect(stdout).toMatch(/\[FAIL\] \/ @ desktop[^\n]*\n {11}h1: color rgb\(56, 189, 248\) -> rgb\(244, 63, 94\)/);
    expect(stdout).toMatch(/a\.btn: background-color rgb\(41, 151, 255\) -> rgb\(139, 92, 246\)/);

    // run.json records the file and its hash.
    const manifest = JSON.parse(fs.readFileSync(path.join(runDir('regressed'), 'run.json'), 'utf8'));
    expect(manifest.version).toBe(1);
    expect(manifest.snapshots[0]).toMatchObject({ changes: 'index-desktop.changes.json', changes_sha256: sha(fs.readFileSync(changesOf('regressed'))) });
  }, 60000);

  it('--json - puts the explanation in the JSON on stdout and the summary lines on stderr', async () => {
    const { code, stdout, stderr } = await runCli(['-r', 'regressed_json', '--json', '-']);
    expect(code).toBe(1);
    const result = JSON.parse(stdout);
    expect(result.version).toBe(1);
    const { explanation } = result.snapshots[0];
    expect(explanation).toMatchObject({ status: expect.stringMatching(/^(explained|partial)$/), unavailable_reason: null });
    expect(explanation.regions).toBeGreaterThan(0);
    expect(explanation.headline).toMatch(/^h1: color; /);
    expect(explanation.headline).toContain('a.btn: background-color');
    expect(Array.from(explanation.headline).length).toBeLessThanOrEqual(120);
    expect(stderr).toContain('h1: color rgb(56, 189, 248) -> rgb(244, 63, 94)');
  }, 60000);

  it('explain disabled ("off" means off): no changes.json, no explanation, no line, no column', async () => {
    writeConfig({ explain: false });
    try {
      // An older file at that path (a reused run id) goes too.
      fs.mkdirSync(runDir('regressed_off'), { recursive: true });
      fs.writeFileSync(changesOf('regressed_off'), 'LEFT OVER');
      const { code, stdout } = await runCli(['-r', 'regressed_off', '--json', 'off.json']);
      expect(code).toBe(1);
      expect(fs.existsSync(changesOf('regressed_off'))).toBe(false);
      expect(fs.readdirSync(runDir('regressed_off')).filter((f) => f.endsWith('.json')).sort()).toEqual(['run.json']);
      expect(stdout).not.toMatch(/what changed|h1: color/);
      expect(stdout).toMatch(/\[FAIL\] \/ @ desktop[^\n]*\n\n/); // nothing under the [FAIL] line
      const result = JSON.parse(fs.readFileSync(path.join(workDir, 'off.json'), 'utf8'));
      expect(result.snapshots[0]).toMatchObject({ status: 'DIFF', explanation: null });
      const manifest = JSON.parse(fs.readFileSync(path.join(runDir('regressed_off'), 'run.json'), 'utf8'));
      expect(manifest.snapshots[0]).toMatchObject({ changes: null, changes_sha256: null, styles: null, baseline_styles: null, baseline_styles_sha256: null });
      expect(fs.existsSync(path.join(runDir('regressed_off'), 'baselines', 'index-desktop.styles.json'))).toBe(false);
      expect(fs.readFileSync(path.join(runDir('regressed_off'), 'summary.md'), 'utf8')).not.toContain('What changed');
    } finally {
      writeConfig();
    }
  }, 60000);

  it('a matching run writes no changes.json', async () => {
    variant = 'original';
    try {
      const { code } = await runCli(['-r', 'matching']);
      expect(code).toBe(0);
      expect(fs.existsSync(changesOf('matching'))).toBe(false);
      const manifest = JSON.parse(fs.readFileSync(path.join(runDir('matching'), 'run.json'), 'utf8'));
      expect(manifest.snapshots[0]).toMatchObject({ status: 'MATCH', changes: null, changes_sha256: null });
    } finally {
      variant = 'regressed';
    }
  }, 60000);
});
