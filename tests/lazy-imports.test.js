import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { getToolVersion } from '../src/cli/manifest.js';

// better-sqlite3 is a native module: its binary can be missing (an unsupported platform,
// a failed build) or the package itself absent. The CLI loads it only in the commands
// that need the run database, and checks that it really works (the binary loads on the
// first `new Database()`, not on import). A loader hook breaks it on purpose
// (tests/fixtures/broken-modules), all in a temp folder with its own storage.
const CLI = path.resolve('src/cli/index.js');
const BREAK = path.resolve('tests/fixtures/broken-modules/register.mjs');

const CLEAR_ERROR = 'better-sqlite3, the SQLite driver of the run database, could not be loaded';
const NOT_IN_DASHBOARD = "[WARN] This run won't appear in the dashboard (run.json and any --json result are still written)";

let work;
let sqliteCopy;
let site;

function run(args, { modes, cwd = work, storage = path.join(work, 'storage') }) {
  const env = { ...process.env, VRT_BREAK: modes, VRT_SQLITE_COPY: sqliteCopy, VISUAL_STORAGE_DIR: storage };
  for (const key of ['CI', 'GITHUB_STEP_SUMMARY', 'GITHUB_ACTIONS', 'PORT', 'HOST', 'VISUAL_CI_HOST']) delete env[key];
  return new Promise((resolve) => {
    execFile(process.execPath, ['--import', BREAK, CLI, ...args], { cwd, env, timeout: 60000 }, (err, stdout, stderr) => {
      resolve({ code: err ? err.code : 0, stdout, out: stdout + stderr });
    });
  });
}

const count = (text, part) => text.split(part).length - 1;

beforeAll(async () => {
  work = fs.mkdtempSync(path.join(os.tmpdir(), 'vrt-lazy-imports-'));
  // better-sqlite3's JavaScript without its prebuilds/ and build/: like an install on a
  // platform it has no binary for, or one whose build failed.
  sqliteCopy = path.join(work, 'better-sqlite3-no-binary');
  fs.cpSync(path.resolve('node_modules/better-sqlite3/lib'), path.join(sqliteCopy, 'lib'), { recursive: true });
  fs.copyFileSync(path.resolve('node_modules/better-sqlite3/package.json'), path.join(sqliteCopy, 'package.json'));

  site = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html' });
    res.end('<!doctype html><body style="background:#fff"><h1>Lazy</h1></body>');
  });
  await new Promise((resolve) => site.listen(0, '127.0.0.1', resolve));
  fs.writeFileSync(path.join(work, 'visual.config.json'), JSON.stringify({
    baseUrl: `http://127.0.0.1:${site.address().port}`,
    routes: ['/'],
    viewports: [{ name: 'desktop', width: 320, height: 240 }]
  }));
  fs.mkdirSync(path.join(work, 'run-folder'));
});

afterAll(async () => {
  await new Promise((resolve) => site.close(resolve));
  fs.rmSync(work, { recursive: true, force: true });
});

describe('the loader hook', () => {
  it('better-sqlite3: the package cannot be resolved', async () => {
    const out = await new Promise((resolve) => {
      execFile(process.execPath, ['--import', BREAK, '-e', "import('better-sqlite3').then(() => console.log('loaded'), (e) => console.log(e.code))"],
        { env: { ...process.env, VRT_BREAK: 'better-sqlite3' } }, (err, stdout) => resolve(stdout));
    });
    expect(out.trim()).toBe('ERR_MODULE_NOT_FOUND');
  }, 30000);

  it('better-sqlite3-binary: it imports, and new Database() cannot find better_sqlite3.node', async () => {
    const script = "import('better-sqlite3').then((m) => { try { new m.default(':memory:'); console.log('opened'); } catch (e) { console.log(e.message.split('\\n')[0]); } })";
    const out = await new Promise((resolve) => {
      execFile(process.execPath, ['--import', BREAK, '-e', script],
        { env: { ...process.env, VRT_BREAK: 'better-sqlite3-binary', VRT_SQLITE_COPY: sqliteCopy } }, (err, stdout) => resolve(stdout));
    });
    expect(out.trim()).toMatch(/^Cannot find module '.*better_sqlite3\.node'$/);
  }, 30000);
});

for (const [label, modes] of [['the package is missing', 'better-sqlite3'], ['its native binary is missing', 'better-sqlite3-binary']]) {
  describe(`better-sqlite3 cannot be loaded: ${label}`, () => {
    it('--version and --help work', async () => {
      const version = await run(['--version'], { modes });
      expect(version.code, version.out).toBe(0);
      expect(version.stdout.trim()).toBe(getToolVersion());
      const help = await run(['--help'], { modes });
      expect(help.code, help.out).toBe(0);
      expect(help.out).toContain('serve [options]');
    }, 30000);

    it('test still runs and keeps its exit code, with ONE warning that the dashboard will not have the run', async () => {
      const runId = `lazy_test_${modes.replace(/\W/g, '_')}`;
      const { code, out } = await run(['test', '-r', runId, '--json', `${runId}.json`], { modes });
      expect(code, out).toBe(0); // the first run creates its baselines (not strict)
      expect(count(out, NOT_IN_DASHBOARD)).toBe(1);
      expect(out).toContain(CLEAR_ERROR);
      expect(out).not.toContain('Failed to record run in database'); // no second warning
      expect(fs.existsSync(path.join(work, 'storage', 'runs', runId, 'run.json'))).toBe(true);
      const result = JSON.parse(fs.readFileSync(path.join(work, `${runId}.json`), 'utf8'));
      expect(result).toMatchObject({ status: 'passed', exit_code: 0, error: null });
    }, 60000);

    it('test -c missing.json is still CONFIG_NOT_FOUND (the config is read before the database)', async () => {
      const { code, out } = await run(['test', '-c', 'missing.json', '--json', 'missing.json.result'], { modes });
      expect(code, out).toBe(2);
      const result = JSON.parse(fs.readFileSync(path.join(work, 'missing.json.result'), 'utf8'));
      expect(result.error.code).toBe('CONFIG_NOT_FOUND');
      expect(out).not.toContain(CLEAR_ERROR);
    }, 30000);

    it('import and serve need the database: exit 2 with the clear error and how to fix it', async () => {
      for (const args of [['import', 'run-folder'], ['serve', '-p', '0']]) {
        const { code, out } = await run(args, { modes });
        expect(code, `${args[0]}: ${out}`).toBe(2);
        expect(out).toContain(CLEAR_ERROR);
        expect(out).toContain('prebuilt binaries for Linux (glibc and musl), macOS and Windows on x64 and arm64');
        expect(out).toContain('npm run build-release');
        expect(out).not.toContain('npm rebuild'); // it builds nothing for better-sqlite3 13
        expect(out).not.toMatch(/^\s+at /m); // a message, not a stack trace
      }
      expect(fs.existsSync(path.join(work, 'storage', 'data.sqlite'))).toBe(false);
    }, 30000);
  });
}

describe('commands that never need the database', () => {
  it('--help of every command, and capture, work with better-sqlite3 missing', async () => {
    for (const command of ['capture', 'test', 'import', 'serve', 'install-browsers']) {
      const { code, out } = await run([command, '--help'], { modes: 'better-sqlite3' });
      expect(code, `${command}: ${out}`).toBe(0);
      expect(out).toContain(`Usage: visual-ci ${command}`);
    }
    const { code, out } = await run(['capture', '-r', 'lazy_capture'], { modes: 'better-sqlite3' });
    expect(code, out).toBe(0);
    expect(fs.existsSync(path.join(work, 'storage', 'runs', 'lazy_capture', 'index-desktop.png'))).toBe(true);
  }, 60000);

  it('install-browsers runs the installer (--dry-run)', async () => {
    const { code, out } = await run(['install-browsers', '--dry-run'], { modes: 'better-sqlite3' });
    expect(code, out).toBe(0);
    expect(out).toContain('Install location:');
  }, 30000);
});

// Playwright is most of the CLI's start-up time, so only capture/test load it.
describe('commands that never need Playwright', () => {
  it('--version, --help, serve and install-browsers work with playwright unloadable; capture says why it cannot run', async () => {
    const version = await run(['--version'], { modes: 'playwright' });
    expect(version.code, version.out).toBe(0);
    expect(version.stdout.trim()).toBe(getToolVersion());
    for (const command of ['capture', 'test', 'serve', 'install-browsers']) {
      const { code, out } = await run([command, '--help'], { modes: 'playwright' });
      expect(code, `${command}: ${out}`).toBe(0);
    }
    // install-browsers finds Playwright's CLI through its package.json, without importing it.
    const install = await run(['install-browsers', '--dry-run'], { modes: 'playwright' });
    expect(install.code, install.out).toBe(0);

    const capture = await run(['capture', '-r', 'no_playwright'], { modes: 'playwright' });
    expect(capture.code).toBe(2);
    expect(capture.out).toContain("Cannot find package 'playwright'");
  }, 60000);

  it('serve starts and answers without Playwright', async () => {
    const { spawn } = await import('node:child_process');
    const env = { ...process.env, VRT_BREAK: 'playwright', VISUAL_STORAGE_DIR: path.join(work, 'pw-storage') };
    for (const key of ['PORT', 'HOST', 'VISUAL_CI_HOST']) delete env[key];
    const child = spawn(process.execPath, ['--import', BREAK, CLI, 'serve', '-p', '0'], { cwd: work, env });
    let out = '';
    const exited = new Promise((resolve) => child.on('exit', (code) => resolve(code)));
    const port = await new Promise((resolve, reject) => {
      const onData = (chunk) => {
        out += chunk;
        const m = out.match(/\(listening on .+:(\d+)\)/);
        if (m) resolve(Number(m[1]));
      };
      child.stdout.on('data', onData);
      child.stderr.on('data', onData);
      exited.then((code) => reject(new Error(`exited ${code}: ${out}`)));
    });
    expect((await fetch(`http://127.0.0.1:${port}/`)).status).toBe(200);
    child.kill('SIGINT');
    expect(await exited).toBe(0);
  }, 30000);
});
