import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { syncVersion } from '../scripts/sync-readme-version.js';

// scripts/sync-readme-version.js runs as the "version" script, so `npm version <x.y.z>`
// also rewrites the version the README pins (and README stays in step with package.json,
// which tests/action.test.js checks). Nothing else in the README may change.

const SCRIPT = path.resolve('scripts/sync-readme-version.js');
const pkg = JSON.parse(fs.readFileSync('package.json', 'utf8'));

function exec(file, args, options) {
  return new Promise((resolve) => {
    execFile(file, args, options, (err, stdout, stderr) => resolve({ code: err ? err.code : 0, out: stdout + stderr }));
  });
}

describe('syncVersion', () => {
  const before = [
    'npx -y visual-regression-ci@0.9.0 import vrt-1',
    'docker pull ghcr.io/abhishek-k-33/visual-ci:0.9.0',
    'uses: abhishek-k-33/Visual_Regression_Testing@v0.9.0',
    'docker build -t visual-ci https://github.com/abhishek-k-33/Visual_Regression_Testing.git#v0.9.0',
    '"tool": { "name": "visual-ci", "version": "0.9.0" },',
    'npx -y visual-regression-ci@1.0.0-rc.1 import x'
  ].join('\n');

  it('rewrites every pinned form to the new version', () => {
    const { text, count } = syncVersion(before, '0.9.1');
    expect(text).toBe([
      'npx -y visual-regression-ci@0.9.1 import vrt-1',
      'docker pull ghcr.io/abhishek-k-33/visual-ci:0.9.1',
      'uses: abhishek-k-33/Visual_Regression_Testing@v0.9.1',
      'docker build -t visual-ci https://github.com/abhishek-k-33/Visual_Regression_Testing.git#v0.9.1',
      '"tool": { "name": "visual-ci", "version": "0.9.1" },',
      'npx -y visual-regression-ci@0.9.1 import x'
    ].join('\n'));
    expect(count).toBe(6);
  });

  it('leaves everything else alone: moving tags, other actions, placeholders, other versions', () => {
    const others = [
      'uses: abhishek-k-33/Visual_Regression_Testing@v0',
      'uses: actions/checkout@v4',
      'uses: actions/setup-node@v6.1.0',
      'npx -y visual-regression-ci@<version> import',
      'ghcr.io/abhishek-k-33/visual-ci:<version>',
      'mcr.microsoft.com/playwright:v1.64.1-noble',
      '"playwright": "1.64.1"',
      'npx visual-ci serve'
    ].join('\n');
    expect(syncVersion(others, '0.9.1')).toEqual({ text: others, count: 0 });
  });

  it('refuses a version that is not a release version', () => {
    for (const v of ['', 'latest', '0.9', '^0.9.1']) expect(() => syncVersion(before, v), v).toThrow(/not a release version/);
  });
});

describe('the version script', () => {
  it('is what npm runs during `npm version`', () => {
    expect(pkg.scripts.version).toBe('node scripts/sync-readme-version.js');
  });

  it('rewrites README.md in the working directory to the package.json version, and says how many pins', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vrt-sync-readme-'));
    try {
      fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'visual-ci', version: '0.9.4' }));
      fs.writeFileSync(path.join(dir, 'README.md'), 'Run `npx -y visual-regression-ci@0.9.0 import x` or `Visual_Regression_Testing@v0.9.0`, see @v0.\n');
      const r = await exec(process.execPath, [SCRIPT], { cwd: dir });
      expect(r.code, r.out).toBe(0);
      expect(fs.readFileSync(path.join(dir, 'README.md'), 'utf8')).toBe('Run `npx -y visual-regression-ci@0.9.4 import x` or `Visual_Regression_Testing@v0.9.4`, see @v0.\n');
      expect(r.out).toContain('README.md: 2 pinned versions set to 0.9.4.');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('covers every pin the README test checks: after a sync to another version none of the old one is left', () => {
    const { text } = syncVersion(fs.readFileSync('README.md', 'utf8'), '9.8.7');
    const pins = [...text.matchAll(/visual-ci[@:](\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)\b/g), ...text.matchAll(/(?:@|#)v(\d+\.\d+\.\d+)\b/g)].map((m) => m[1]);
    expect(pins.length).toBeGreaterThanOrEqual(4);
    expect(pins.filter((v) => v !== '9.8.7')).toEqual([]);
  });

  it('the README is already in step with package.json (running it now changes nothing)', () => {
    const readme = fs.readFileSync('README.md', 'utf8');
    expect(syncVersion(readme, pkg.version).text).toBe(readme);
  });
});
