import { describe, it, expect } from 'vitest';
import path from 'node:path';
import fs from 'node:fs';
import { CLI_FILE, cliCommand, shellQuote } from '../src/cli/invocation.js';
import { GITHUB_PACKAGE_SPEC, PACKAGE_NAME, RELEASE_VERSION, packageSpec, npxCommand } from '../src/shared/packageSpec.js';
import { IMPORT_PACKAGE_SPEC as PR_COMMENT_SPEC } from '../src/ci/prComment.js';

const PKG_VERSION = JSON.parse(fs.readFileSync('package.json', 'utf8')).version;
const PINNED = `npx -y visual-regression-ci@${PKG_VERSION}`;

// cliCommand() is what hints tell users to type ("Install it with: <command>
// install-browsers"). It must never be a bare, unpinned `npx visual-ci` unless npx will
// resolve it to a local install: npx would otherwise run whatever version is latest on
// npm. Where visual-ci is not installed it is `npx -y visual-regression-ci@<this version>`.
describe('cliCommand', () => {
  const at = (...parts) => path.join(path.sep, ...parts);

  it('CLI_FILE is this package\'s src/cli/index.js', () => {
    expect(CLI_FILE).toBe(path.resolve('src/cli/index.js'));
  });

  it('a checkout: node and the path of src/cli/index.js (relative to the working directory)', () => {
    expect(cliCommand({ file: at('work', 'vrt', 'src', 'cli', 'index.js'), cwd: at('work', 'vrt') })).toBe('node src/cli/index.js');
    expect(cliCommand()).toBe('node src/cli/index.js'); // these tests run from the checkout
  });

  it('a checkout elsewhere: the absolute path, quoted for the shell when it needs it', () => {
    expect(cliCommand({ file: at('opt', 'vrt', 'src', 'cli', 'index.js'), cwd: at('home', 'me', 'app') })).toBe('node /opt/vrt/src/cli/index.js');
    expect(cliCommand({ file: at('opt', 'my tools', "it's", 'src', 'cli', 'index.js'), cwd: at('home', 'me') }))
      .toBe("node '/opt/my tools/it'\\''s/src/cli/index.js'");
  });

  it('installed in the current project (or a parent of the working directory): npx visual-ci, which resolves locally', () => {
    const file = at('home', 'me', 'app', 'node_modules', 'visual-regression-ci', 'src', 'cli', 'index.js');
    expect(cliCommand({ file, cwd: at('home', 'me', 'app') })).toBe('npx visual-ci');
    expect(cliCommand({ file, cwd: at('home', 'me', 'app', 'packages', 'web') })).toBe('npx visual-ci');
  });

  it('run through npx (npx cache): npx -y visual-regression-ci@<this version>, never a bare npx visual-ci', () => {
    const file = at('home', 'me', '.npm', '_npx', '0123abcd', 'node_modules', 'visual-regression-ci', 'src', 'cli', 'index.js');
    expect(cliCommand({ file, cwd: at('home', 'me', 'app') })).toBe(PINNED);
    expect(cliCommand({ file, cwd: at('home', 'me', 'app'), version: '1.0.0-rc.1' })).toBe('npx -y visual-regression-ci@1.0.0-rc.1');
  });

  it('inside the GitHub Action\'s container (GITHUB_ACTIONS=true, visual-ci in /app): the pinned npx command the reader can run', () => {
    const file = '/app/src/cli/index.js';
    const cwd = '/github/workspace';
    expect(cliCommand({ file, cwd, env: { GITHUB_ACTIONS: 'true' } })).toBe(PINNED);
    // Not in Actions (e.g. the Docker dashboard): a checkout in /app, as before.
    expect(cliCommand({ file, cwd: '/app', env: {} })).toBe('node src/cli/index.js');
    // In Actions but from a checkout (this repository's own workflow): node <path>.
    expect(cliCommand({ file: '/home/runner/work/r/r/src/cli/index.js', cwd: '/home/runner/work/r/r', env: { GITHUB_ACTIONS: 'true' } }))
      .toBe('node src/cli/index.js');
  });

  it('without a readable version, the npx cases fetch visual-ci from this repository (never an unpinned npx visual-ci)', () => {
    const fromGithub = 'npx -y -p github:abhishek-k-33/Visual_Regression_Testing visual-ci';
    expect(GITHUB_PACKAGE_SPEC).toBe('github:abhishek-k-33/Visual_Regression_Testing');
    const npxCache = at('home', 'me', '.npm', '_npx', '0123abcd', 'node_modules', 'visual-regression-ci', 'src', 'cli', 'index.js');
    expect(cliCommand({ file: npxCache, cwd: at('home', 'me'), version: 'unknown' })).toBe(fromGithub);
    expect(cliCommand({ file: '/app/src/cli/index.js', cwd: '/github/workspace', env: { GITHUB_ACTIONS: 'true' }, version: 'unknown' })).toBe(fromGithub);
  });

  it('installed somewhere else (a global install): visual-ci, which is on the PATH', () => {
    const file = at('usr', 'lib', 'node_modules', 'visual-regression-ci', 'src', 'cli', 'index.js');
    expect(cliCommand({ file, cwd: at('home', 'me', 'app') })).toBe('visual-ci');
    // A sibling folder whose name starts like the project's is not inside it.
    const sibling = at('home', 'me', 'app', 'node_modules', 'visual-regression-ci', 'src', 'cli', 'index.js');
    expect(cliCommand({ file: sibling, cwd: at('home', 'me', 'app-2') })).toBe('visual-ci');
  });

  it('shellQuote leaves safe words alone and single-quotes the rest', () => {
    expect(shellQuote('visual.config.json')).toBe('visual.config.json');
    expect(shellQuote('cfg/review.json')).toBe('cfg/review.json');
    expect(shellQuote('my config.json')).toBe("'my config.json'");
    expect(shellQuote("it's;rm -rf ~")).toBe("'it'\\''s;rm -rf ~'");
  });
});

describe('packageSpec / npxCommand (src/shared/packageSpec.js)', () => {
  it('pin the npm package to an exact release version', () => {
    expect(PACKAGE_NAME).toBe('visual-regression-ci');
    expect(packageSpec('0.9.0')).toBe('visual-regression-ci@0.9.0');
    expect(packageSpec('1.0.0-rc.1')).toBe('visual-regression-ci@1.0.0-rc.1');
    expect(npxCommand('0.9.0')).toBe('npx -y visual-regression-ci@0.9.0');
    expect(npxCommand(PKG_VERSION)).toBe(PINNED);
    expect(PKG_VERSION).toMatch(RELEASE_VERSION);
  });

  it('return null for anything that is not a release version (no unpinned or range spec)', () => {
    for (const v of [undefined, null, '', 'unknown', 'latest', 'next', '^0.9.0', '0.9', '0.9.0 ', '01.0.0', '1.0.0+build', '1.0.0; rm -rf ~', 7]) {
      expect(packageSpec(v), String(v)).toBeNull();
      expect(npxCommand(v), String(v)).toBeNull();
    }
  });

  it('src/shared stays import-free (copied alone into the action\'s scripts folder); the CLI never loads the action\'s code', () => {
    expect(PR_COMMENT_SPEC).toBe(packageSpec(PKG_VERSION));
    expect(fs.readFileSync('src/shared/packageSpec.js', 'utf8')).not.toMatch(/^\s*import\b|\bimport\s*\(|\brequire\s*\(/m);
    expect(fs.readFileSync('src/cli/invocation.js', 'utf8')).not.toContain('../ci/');
  });
});
