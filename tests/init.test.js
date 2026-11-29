import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { PassThrough, Writable } from 'node:stream';
import { parse as parseYaml } from 'yaml';
import { loadConfig, validateConfig } from '../src/cli/config.js';
import {
  runInit, actionRef, writeAllNew, renderWorkflow, parseBaseUrl, parseRoutes, parseViewports,
  DEFAULTS, WORKFLOW_PATH, GITIGNORE_LINES, BASELINES_DOC_URL
} from '../src/cli/init.js';

const CLI = path.resolve('src/cli/index.js');
const PKG_VERSION = JSON.parse(fs.readFileSync('package.json', 'utf8')).version;
/** The ref the workflow should pin, worked out independently of actionRef(): the exact tag for a prerelease, else v<major>. */
function expectedRef(version) {
  const [, major, prerelease] = version.match(/^(\d+)\.\d+\.\d+(-.+)?$/);
  return prerelease ? `v${version}` : `v${major}`;
}
const EXPECTED_REF = expectedRef(PKG_VERSION);

let dir;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vrt-init-'));
});
afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

/** Runs the real CLI in `cwd` with a piped (non-TTY) stdin and storage in the temp dir. */
function cli(args, { cwd = dir, input } = {}) {
  return new Promise((resolve) => {
    const child = execFile(process.execPath, [CLI, ...args], {
      cwd,
      env: { ...process.env, VISUAL_STORAGE_DIR: path.join(cwd, 'storage-tmp'), NO_COLOR: '1' }
    }, (error, stdout, stderr) => {
      resolve({ code: error ? error.code : 0, stdout, stderr });
    });
    if (input !== undefined) child.stdin.end(input);
    else child.stdin.end();
  });
}

/** Every file below `root`, relative, sorted. */
function listFiles(root) {
  const out = [];
  const walk = (d) => {
    for (const entry of fs.readdirSync(d, { withFileTypes: true })) {
      const full = path.join(d, entry.name);
      if (entry.isDirectory()) walk(full);
      else out.push(path.relative(root, full).split(path.sep).join('/'));
    }
  };
  walk(root);
  return out.sort();
}

const readWorkflow = (cwd = dir) => parseYaml(fs.readFileSync(path.join(cwd, WORKFLOW_PATH), 'utf8'));
const steps = (workflow) => workflow.jobs.visual.steps;
const actionStep = (workflow) => steps(workflow).find((s) => typeof s.uses === 'string' && s.uses.startsWith('abhishek-k-33/'));
const startStep = (workflow) => steps(workflow).find((s) => s.name === 'Start the app');

/** A writable that collects what is written to it. */
function sink() {
  const chunks = [];
  const stream = new Writable({
    write(chunk, _enc, cb) {
      chunks.push(String(chunk));
      cb();
    }
  });
  stream.text = () => chunks.join('');
  return stream;
}

/** runInit in-process with a fake terminal: `lines` are typed ahead (the prompter queues them). */
async function interactive(lines, { options = {}, end = false, terminal = false, version, keys } = {}) {
  const input = new PassThrough();
  const output = sink();
  const errorOutput = sink();
  if (lines.length > 0) input.write(lines.map((l) => `${l}\n`).join(''));
  if (keys) setTimeout(() => input.write(keys), 20);
  if (end) input.end();
  const code = await runInit(options, { cwd: dir, input, output, errorOutput, isTTY: true, terminal, command: 'npx visual-ci', ...(version ? { version } : {}) });
  return { code, stdout: output.text(), stderr: errorOutput.text() };
}

// Each test starts the CLI as a process: slow on a busy machine (the full suite runs in parallel).
describe('visual-ci init (non-interactive, the real CLI)', { timeout: 30000 }, () => {
  it('writes a config that loads and validates, and a workflow with the expected permissions, steps and pinned action', async () => {
    const result = await cli(['init', '--yes', '--base-url', 'http://localhost:8080/', '--routes', '/, /about,/pricing', '--viewports', 'desktop:1280x800,phone:390x844', '--start-command', 'npm run serve']);
    expect(result.stderr).toBe('');
    expect(result.code).toBe(0);
    expect(listFiles(dir)).toEqual(['.github/workflows/visual.yml', 'visual.config.json']);

    const config = loadConfig(path.join(dir, 'visual.config.json'));
    expect(config).toEqual(validateConfig(JSON.parse(fs.readFileSync(path.join(dir, 'visual.config.json'), 'utf8'))));
    expect(config).toMatchObject({
      baseUrl: 'http://localhost:8080',
      routes: ['/', '/about', '/pricing'],
      viewports: [{ name: 'desktop', width: 1280, height: 800 }, { name: 'phone', width: 390, height: 844 }],
      maskSelectors: [],
      threshold: 0.01
    });

    const wf = readWorkflow();
    expect(Object.keys(wf.on).sort()).toEqual(['pull_request', 'push']);
    expect(wf.on.push.branches).toEqual(['main']);
    expect(wf.permissions).toEqual({ contents: 'read', 'pull-requests': 'write' });
    expect(wf.concurrency['cancel-in-progress']).toBe(true);
    expect(wf.concurrency.group).toContain('github.event.pull_request.number');
    expect(wf.jobs.visual['runs-on']).toBe('ubuntu-latest');

    const s = steps(wf);
    expect(s[0]).toEqual({ uses: 'actions/checkout@v4', with: { 'persist-credentials': false } });
    expect(s[1]).toEqual({ uses: 'actions/setup-node@v4', with: { 'node-version': 22 } });
    expect(s[2]).toEqual({ run: 'npm ci' });
    expect(startStep(wf).env).toEqual({ START_COMMAND: 'npm run serve' });
    expect(startStep(wf).run).toMatch(/^bash -c "\$START_COMMAND" .*&$/);
    expect(s.indexOf(startStep(wf))).toBeLessThan(s.indexOf(actionStep(wf)));

    const action = actionStep(wf);
    expect(action.uses).toBe(`abhishek-k-33/Visual_Regression_Testing@${EXPECTED_REF}`);
    expect(action.with['base-url']).toBe(config.baseUrl);
    expect(action.with['wait-on']).toBe(action.with['base-url']);
    expect(action.with).not.toHaveProperty('config'); // the default path
  });

  it('prints the files written, the next steps with the CLI command, CI baseline advice and the .gitignore lines', async () => {
    const result = await cli(['init', '-y']);
    expect(result.code).toBe(0);
    expect(result.stdout).toContain('Created:\n  visual.config.json\n  .github/workflows/visual.yml\n');
    expect(result.stdout).toMatch(/node .*src\/cli\/index\.js'? install-browsers/);
    expect(result.stdout).toMatch(/node .*src\/cli\/index\.js'? test --update-baselines\n/);
    expect(result.stdout).toContain('`update-baselines: true`');
    expect(result.stdout).toContain(BASELINES_DOC_URL);
    expect(result.stdout).toContain(`Add these lines to your .gitignore (init does not change it):\n${GITIGNORE_LINES.map((l) => `  ${l}`).join('\n')}\n`);
    expect(GITIGNORE_LINES).toEqual(expect.arrayContaining(['storage/runs/', 'storage/*.sqlite*', 'storage/.upload-*']));
    expect(fs.existsSync(path.join(dir, '.gitignore'))).toBe(false);
  });

  it('--yes alone writes the defaults', async () => {
    expect((await cli(['init', '--yes'])).code).toBe(0);
    const config = JSON.parse(fs.readFileSync(path.join(dir, 'visual.config.json'), 'utf8'));
    expect(config).toEqual({
      baseUrl: DEFAULTS.baseUrl,
      routes: ['/'],
      viewports: [{ name: 'desktop', width: 1440, height: 900 }, { name: 'mobile', width: 375, height: 812 }],
      maskSelectors: [],
      threshold: 0.01
    });
    expect(startStep(readWorkflow()).env.START_COMMAND).toBe('npm start');
  });

  it('--no-workflow writes only the config (no .github folder) and leaves CI advice out', async () => {
    const result = await cli(['init', '--yes', '--no-workflow']);
    expect(result.code).toBe(0);
    expect(listFiles(dir)).toEqual(['visual.config.json']);
    expect(fs.existsSync(path.join(dir, '.github'))).toBe(false);
    expect(result.stdout).not.toContain('.github/workflows');
    expect(result.stdout).not.toContain('update-baselines: true');
  });

  it('--start-command with --no-workflow is an error (exit 2), nothing written', async () => {
    const result = await cli(['init', '--yes', '--no-workflow', '--start-command', 'npm start']);
    expect(result.code).toBe(2);
    expect(result.stderr).toContain('--start-command is only used by the workflow');
    expect(listFiles(dir)).toEqual([]);
  });

  it('a non-default --config is created (with its folder) and passed to the action; the hints add -c', async () => {
    const result = await cli(['init', '--yes', '--config', 'visual/my config.json']);
    expect(result.code).toBe(0);
    expect(listFiles(dir)).toEqual(['.github/workflows/visual.yml', 'visual/my config.json']);
    expect(loadConfig(path.join(dir, 'visual/my config.json')).baseUrl).toBe(DEFAULTS.baseUrl);
    expect(actionStep(readWorkflow()).with.config).toBe('visual/my config.json');
    expect(result.stdout).toContain("test --update-baselines -c 'visual/my config.json'");
  });

  it('an existing config: exit 2 naming it, nothing written, the file byte-identical', async () => {
    const original = Buffer.from('{ "keep": "me" }\n');
    fs.writeFileSync(path.join(dir, 'visual.config.json'), original);
    const result = await cli(['init', '--yes']);
    expect(result.code).toBe(2);
    expect(result.stderr).toContain('visual.config.json already exists');
    expect(result.stderr).toContain('nothing was written');
    expect(listFiles(dir)).toEqual(['visual.config.json']);
    expect(fs.readFileSync(path.join(dir, 'visual.config.json')).equals(original)).toBe(true);
    expect(fs.existsSync(path.join(dir, '.github'))).toBe(false);
  });

  it('an existing workflow only: exit 2 naming it, no config written, the workflow byte-identical', async () => {
    fs.mkdirSync(path.join(dir, '.github/workflows'), { recursive: true });
    const original = Buffer.from('name: mine\n');
    fs.writeFileSync(path.join(dir, WORKFLOW_PATH), original);
    const result = await cli(['init', '--yes']);
    expect(result.code).toBe(2);
    expect(result.stderr).toContain(`${WORKFLOW_PATH} already exists`);
    expect(listFiles(dir)).toEqual([WORKFLOW_PATH]);
    expect(fs.readFileSync(path.join(dir, WORKFLOW_PATH)).equals(original)).toBe(true);
  });

  it('an existing workflow is fine with --no-workflow (only the config is written)', async () => {
    fs.mkdirSync(path.join(dir, '.github/workflows'), { recursive: true });
    fs.writeFileSync(path.join(dir, WORKFLOW_PATH), 'name: mine\n');
    expect((await cli(['init', '--yes', '--no-workflow'])).code).toBe(0);
    expect(fs.readFileSync(path.join(dir, WORKFLOW_PATH), 'utf8')).toBe('name: mine\n');
    expect(listFiles(dir)).toEqual([WORKFLOW_PATH, 'visual.config.json']);
  });

  it('a dangling symlink at the config path counts as existing (never written through)', async () => {
    const outside = path.join(os.tmpdir(), `vrt-init-target-${process.pid}-${Date.now()}.json`);
    fs.symlinkSync(outside, path.join(dir, 'visual.config.json'));
    const result = await cli(['init', '--yes']);
    expect(result.code).toBe(2);
    expect(result.stderr).toContain('visual.config.json already exists');
    expect(fs.existsSync(outside)).toBe(false);
  });

  it('a stdin that is not a terminal, without --yes: exit 2 listing the flags, nothing written', async () => {
    const result = await cli(['init', '--base-url', 'http://localhost:3000'], { input: '\n\n\n\n\n' });
    expect(result.code).toBe(2);
    expect(result.stderr).toContain('stdin is not a terminal');
    for (const flag of ['--yes', '--base-url', '--routes', '--viewports', '--workflow', '--no-workflow', '--start-command', '--config']) {
      expect(result.stderr).toContain(flag);
    }
    expect(listFiles(dir)).toEqual([]);
  });

  it.each([
    ['--base-url', 'ftp://example.com', 'must start with http:// or https://'],
    ['--base-url', 'localhost:3000', 'must start with http:// or https://'],
    ['--base-url', 'http://', 'is not a valid URL'],
    ['--base-url', 'http://user:secret@localhost:3000', 'must not contain a username or password'],
    ['--base-url', 'http://localhost:3000/?x=1', 'must not contain "?" or "#"'],
    ['--base-url', 'http://localhost:3000/#x', 'must not contain "?" or "#"'],
    ['--base-url', 'http://local host', 'must not contain spaces'],
    ['--routes', 'about', 'must start with "/"'],
    ['--routes', '/a,/a', 'listed twice'],
    ['--routes', ',', 'at least one route'],
    ['--routes', '/a b', 'must not contain spaces'],
    ['--routes', '/a/b,/a_b', 'would both write'],
    ['--viewports', 'desktop:1440', 'name:WIDTHxHEIGHT'],
    ['--viewports', 'desktop:0x900', 'name:WIDTHxHEIGHT'],
    ['--viewports', 'my phone:375x812', 'name:WIDTHxHEIGHT'],
    ['--viewports', 'a:1x1,a:2x2', 'used twice'],
    ['--config', '../outside.json', 'must not contain ".."'],
    ['--config', '/tmp/visual.config.json', 'relative path'],
    ['--config', 'configs/', 'not a folder'],
    ['--config', WORKFLOW_PATH, "can't be"]
  ])('%s %j: exit 2 with a message, nothing written', async (flag, value, message) => {
    const result = await cli(['init', '--yes', flag, value]);
    expect(result.code).toBe(2);
    expect(result.stderr).toContain(message);
    expect(listFiles(dir)).toEqual([]);
  });

  it('refuses a --config that leads outside the working directory through a symlinked folder', async () => {
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'vrt-init-outside-'));
    try {
      fs.symlinkSync(outside, path.join(dir, 'linked'));
      const result = await cli(['init', '--yes', '--config', 'linked/visual.config.json']);
      expect(result.code).toBe(2);
      expect(result.stderr).toContain('leads outside the working directory');
      expect(fs.readdirSync(outside)).toEqual([]);
    } finally {
      fs.rmSync(outside, { recursive: true, force: true });
    }
  });

  it.each([
    ['--start-command', 'npm start\nrm -rf /'],
    ['--start-command', 'npm start\r'],
    ['--start-command', 'npm\tstart'],
    ['--routes', '/a\u0007'],
    ['--viewports', 'desktop:1x1\u202e'],
    ['--config', 'a\nb.json'],
    ['--start-command', 'npm start\u2028x'],
    ['--base-url', 'http://localhost:3000\n'],
    ['--config', 'visual.config.json\r']
  ])('refuses newlines and control characters: %s %j (exit 2, nothing written)', async (flag, value) => {
    const result = await cli(['init', '--yes', flag, value]);
    expect(result.code).toBe(2);
    expect(result.stderr).toMatch(/must not contain newlines or other control characters/);
    expect(listFiles(dir)).toEqual([]);
  });

  it('refuses ${{ in the start command (GitHub would evaluate it)', async () => {
    const result = await cli(['init', '--yes', '--start-command', 'echo ${{ secrets.TOKEN }}']);
    expect(result.code).toBe(2);
    expect(result.stderr).toContain('must not contain "${{"');
    expect(listFiles(dir)).toEqual([]);
  });

  it.each([
    'npm start # x',
    'echo "hi" && npm start',
    "echo 'hi'; npm start",
    'PORT=3000 node server.js: --flag',
    'npm start -- --title "a: b" # c \' "',
    '&anchor *alias !tag | > npm start',
    '- npm start',
    'npm start &'
  ])('YAML special characters in the start command are quoted: %j round-trips, the workflow keeps its shape', async (command) => {
    const result = await cli(['init', '--yes', '--start-command', command]);
    expect(result.code).toBe(0);
    const wf = readWorkflow();
    expect(startStep(wf).env).toEqual({ START_COMMAND: command });
    expect(startStep(wf).run).toBe('bash -c "$START_COMMAND" > "$RUNNER_TEMP/app.log" 2>&1 &');
    expect(steps(wf)).toHaveLength(6);
    expect(Object.keys(wf).sort()).toEqual(['concurrency', 'jobs', 'name', 'on', 'permissions']);
    expect(actionStep(wf).with['base-url']).toBe(DEFAULTS.baseUrl);
  });

  it('a config path with YAML special characters round-trips into the action input', async () => {
    const config = "conf/a: b #c 'd\" [e].json";
    const result = await cli(['init', '--yes', '--config', config]);
    expect(result.code).toBe(0);
    expect(actionStep(readWorkflow()).with.config).toBe(config);
  });

  it('routes with #, : and quotes round-trip through the config (they never go into the workflow)', async () => {
    const result = await cli(['init', '--yes', '--routes', '/search?q=a:b,/docs#intro,/say"hi"']);
    expect(result.code).toBe(0);
    expect(loadConfig(path.join(dir, 'visual.config.json')).routes).toEqual(['/search?q=a:b', '/docs#intro', '/say"hi"']);
    expect(fs.readFileSync(path.join(dir, WORKFLOW_PATH), 'utf8')).not.toContain('/docs#intro');
  });

  it('is listed in --help with its flags', async () => {
    const result = await cli(['init', '--help']);
    expect(result.code).toBe(0);
    for (const flag of ['--base-url', '--routes', '--viewports', '--workflow', '--no-workflow', '--start-command', '--yes', '--config']) {
      expect(result.stdout).toContain(flag);
    }
    expect(result.stdout).not.toContain('--force');
    expect((await cli(['--help'])).stdout).toMatch(/\binit\b/);
  });
});

describe('visual-ci init (interactive, fake terminal)', () => {
  it('accepting every default (Enter) writes the defaults, with the prompts shown', async () => {
    const result = await interactive(['', '', '', '', '']);
    expect(result.stderr).toBe('');
    expect(result.code).toBe(0);
    for (const prompt of [
      'Base URL of your app (http or https) [http://localhost:3000]: ',
      'Routes to capture, comma-separated, each starting with / [/]: ',
      'Viewports as name:WIDTHxHEIGHT, comma-separated [desktop:1440x900,mobile:375x812]: ',
      'Create the GitHub Actions workflow .github/workflows/visual.yml? [Y/n]: ',
      'Command that starts your app in CI, run in the background (it must serve http://localhost:3000) [npm start]: '
    ]) {
      expect(result.stdout).toContain(prompt);
    }
    expect(listFiles(dir)).toEqual(['.github/workflows/visual.yml', 'visual.config.json']);
    expect(loadConfig(path.join(dir, 'visual.config.json'))).toMatchObject({ baseUrl: DEFAULTS.baseUrl, routes: ['/'] });
    expect(startStep(readWorkflow()).env.START_COMMAND).toBe('npm start');
    expect(result.stdout).toContain('npx visual-ci install-browsers');
    expect(result.stdout).toContain('npx visual-ci test --update-baselines');
  });

  it('re-asks after an invalid answer, with the reason, and uses the corrected one', async () => {
    const result = await interactive([
      'ftp://nope', 'http://127.0.0.1:5173/',
      'about', '/,/about',
      'desktop', 'wide:1920x1080',
      'maybe', 'y',
      'npm run dev # vite'
    ]);
    expect(result.code).toBe(0);
    expect(result.stdout).toContain('The base URL must start with http:// or https://, e.g. http://localhost:3000. Try again.');
    expect(result.stdout).toContain('The route "about" must start with "/", e.g. "/about". Try again.');
    expect(result.stdout).toContain('The viewport "desktop" must look like name:WIDTHxHEIGHT');
    expect(result.stdout).toContain('Answer y or n. Try again.');
    expect(result.stdout.match(/Base URL of your app/g)).toHaveLength(2);
    const config = loadConfig(path.join(dir, 'visual.config.json'));
    expect(config).toMatchObject({ baseUrl: 'http://127.0.0.1:5173', routes: ['/', '/about'], viewports: [{ name: 'wide', width: 1920, height: 1080 }] });
    const wf = readWorkflow();
    expect(startStep(wf).env.START_COMMAND).toBe('npm run dev # vite');
    expect(actionStep(wf).with).toMatchObject({ 'base-url': 'http://127.0.0.1:5173', 'wait-on': 'http://127.0.0.1:5173' });
  });

  it('answering n to the workflow skips the start-command question and writes only the config', async () => {
    const result = await interactive(['', '', '', 'n']);
    expect(result.code).toBe(0);
    expect(result.stdout).not.toContain('Command that starts your app');
    expect(listFiles(dir)).toEqual(['visual.config.json']);
  });

  it('values given as flags are not asked again', async () => {
    const result = await interactive(['', ''], { options: { baseUrl: 'http://localhost:9000', routes: '/x', workflow: true } });
    expect(result.code).toBe(0);
    expect(result.stdout).not.toContain('Base URL of your app');
    expect(result.stdout).not.toContain('Routes to capture');
    expect(result.stdout).not.toContain('Create the GitHub Actions workflow');
    expect(result.stdout).toContain('Viewports as');
    expect(loadConfig(path.join(dir, 'visual.config.json'))).toMatchObject({ baseUrl: 'http://localhost:9000', routes: ['/x'] });
  });

  it('end of input (Ctrl+D) before the last answer: exit 2, nothing written', async () => {
    const result = await interactive(['http://localhost:3000', '/'], { end: true });
    expect(result.code).toBe(2);
    expect(result.stderr).toContain('Cancelled');
    expect(result.stderr).toContain('Nothing was written.');
    expect(listFiles(dir)).toEqual([]);
  });

  it('Ctrl+C on the terminal: exit 2, nothing written', async () => {
    const result = await interactive([], { terminal: true, keys: 'http://local\x03' });
    expect(result.code).toBe(2);
    expect(result.stderr).toContain('Cancelled (Ctrl+C).');
    expect(listFiles(dir)).toEqual([]);
  });

  it('an existing config fails before any question is asked', async () => {
    fs.writeFileSync(path.join(dir, 'visual.config.json'), '{}');
    const result = await interactive(['', '', '', '', '']);
    expect(result.code).toBe(2);
    expect(result.stdout).not.toContain('Base URL of your app');
    expect(result.stderr).toContain('visual.config.json already exists');
  });

  it('an existing workflow (found after the answers) still writes nothing', async () => {
    fs.mkdirSync(path.join(dir, '.github/workflows'), { recursive: true });
    fs.writeFileSync(path.join(dir, WORKFLOW_PATH), 'x');
    const result = await interactive(['', '', '', 'y', '']);
    expect(result.code).toBe(2);
    expect(result.stderr).toContain(`${WORKFLOW_PATH} already exists`);
    expect(listFiles(dir)).toEqual([WORKFLOW_PATH]);
  });
});

describe('the action ref follows the package version', () => {
  it('actionRef: the major tag for a full release, the exact tag for a prerelease, null otherwise', () => {
    expect(actionRef('0.9.1')).toBe('v0');
    expect(actionRef('0.10.0')).toBe('v0');
    expect(actionRef('1.0.0')).toBe('v1');
    expect(actionRef('1.4.2')).toBe('v1');
    expect(actionRef('12.0.3')).toBe('v12');
    expect(actionRef('1.0.0-rc.1')).toBe('v1.0.0-rc.1'); // a prerelease never moves v1
    expect(actionRef('unknown')).toBeNull();
    expect(actionRef(undefined)).toBeNull();
    expect(actionRef('1.0')).toBeNull();
  });

  it('this package version gives the ref the workflow uses', () => {
    expect(actionRef(PKG_VERSION)).toBe(EXPECTED_REF);
  });

  // The suite must keep passing when the release bumps the version (0.9.1 -> 1.0.0-rc.1 -> 1.0.0).
  it.each([
    ['0.9.1', 'v0'],
    ['1.0.0-rc.1', 'v1.0.0-rc.1'],
    ['1.0.0', 'v1']
  ])('with the version injected as %s the workflow pins @%s (and the test helper agrees)', async (version, ref) => {
    expect(expectedRef(version)).toBe(ref);
    expect(actionRef(version)).toBe(ref);
    const result = await interactive([], { options: { yes: true }, version });
    expect(result.code).toBe(0);
    expect(actionStep(readWorkflow()).uses).toBe(`abhishek-k-33/Visual_Regression_Testing@${ref}`);
  });

  it('with version 1.x the workflow uses @v1', async () => {
    const result = await interactive([], { options: { yes: true }, version: '1.0.0' });
    expect(result.code).toBe(0);
    expect(actionStep(readWorkflow()).uses).toBe('abhishek-k-33/Visual_Regression_Testing@v1');
  });

  it('an unreadable version fails the workflow (exit 2, nothing written) but not --no-workflow', async () => {
    const failed = await interactive([], { options: { yes: true }, version: 'unknown' });
    expect(failed.code).toBe(2);
    expect(failed.stderr).toContain("can't pin the action");
    expect(listFiles(dir)).toEqual([]);
    const configOnly = await interactive([], { options: { yes: true, workflow: false }, version: 'unknown' });
    expect(configOnly.code).toBe(0);
    expect(listFiles(dir)).toEqual(['visual.config.json']);
  });
});

describe('init helpers', () => {
  it('writeAllNew is all or nothing: a failed second write removes the first file and the folders it created', () => {
    const files = [
      { abs: path.join(dir, 'visual.config.json'), rel: 'visual.config.json', content: '{}' },
      { abs: path.join(dir, '.github/workflows/visual.yml'), rel: WORKFLOW_PATH, content: 'x' }
    ];
    let calls = 0;
    const writeFile = (...args) => {
      calls++;
      if (calls === 2) throw Object.assign(new Error('disk full'), { code: 'ENOSPC' });
      return fs.writeFileSync(...args);
    };
    expect(() => writeAllNew(files, { writeFile })).toThrow(/Could not write \.github\/workflows\/visual\.yml: disk full\. Nothing was written\./);
    expect(fs.readdirSync(dir)).toEqual([]);
  });

  it('writeAllNew turns a file created meanwhile (EEXIST from flag wx) into "already exists", and rolls back', () => {
    const files = [
      { abs: path.join(dir, 'a.json'), rel: 'a.json', content: '{}' },
      { abs: path.join(dir, 'b.yml'), rel: 'b.yml', content: 'x' }
    ];
    const writeFile = (file, content, opts) => {
      expect(opts.flag).toBe('wx');
      if (file.endsWith('b.yml')) fs.writeFileSync(file, 'theirs');
      return fs.writeFileSync(file, content, opts);
    };
    expect(() => writeAllNew(files, { writeFile })).toThrow(/b\.yml already exists/);
    expect(fs.readdirSync(dir)).toEqual(['b.yml']);
    expect(fs.readFileSync(path.join(dir, 'b.yml'), 'utf8')).toBe('theirs');
  });

  it('renderWorkflow output parses for any accepted value', () => {
    const text = renderWorkflow({ baseUrl: 'http://localhost:3000', startCommand: '"; echo pwned #', ref: 'v0', configPath: 'x: y.json' });
    const wf = parseYaml(text);
    expect(startStep(wf).env.START_COMMAND).toBe('"; echo pwned #');
    expect(actionStep(wf).with.config).toBe('x: y.json');
    expect(() => renderWorkflow({ baseUrl: 'http://x', startCommand: 'a\nb', ref: 'v0' })).toThrow(/control characters/);
    expect(() => renderWorkflow({ baseUrl: 'http://x', startCommand: '${{ github.token }}', ref: 'v0' })).toThrow(/\$\{\{/);
  });

  it('parsers normalise: trailing slashes, spaces around entries, X in sizes', () => {
    expect(parseBaseUrl('  https://example.com/app// ')).toBe('https://example.com/app');
    expect(parseRoutes(' / , /a ,')).toEqual(['/', '/a']);
    expect(parseViewports('d : 10 X 20')).toEqual([{ name: 'd', width: 10, height: 20 }]);
  });
});
