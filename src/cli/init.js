import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import readline from 'node:readline/promises';
import { validateConfig } from './config.js';
import { CliError } from './errors.js';
import { getToolVersion } from './manifest.js';
import { cliCommand, shellQuote } from './invocation.js';
import { realpathLoose } from './jsonTarget.js';
import { EXIT, sanitizeMessage } from './result.js';
import { RELEASE_VERSION } from '../shared/packageSpec.js';

/**
 * `visual-ci init`: writes a visual.config.json and (optionally) a GitHub Actions
 * workflow that runs this repository's action. It asks for the values on a terminal,
 * or takes them from flags (--yes accepts the defaults for the rest). Nothing is
 * written until every value is valid and the config passes validateConfig, and an
 * existing file is never overwritten: if either target exists, nothing is written.
 */

export const DEFAULTS = Object.freeze({
  baseUrl: 'http://localhost:3000',
  routes: '/',
  viewports: 'desktop:1440x900,mobile:375x812',
  workflow: true,
  startCommand: 'npm start',
  config: 'visual.config.json'
});

export const WORKFLOW_PATH = '.github/workflows/visual.yml';
export const ACTION_REPO = 'abhishek-k-33/Visual_Regression_Testing';
export const BASELINES_DOC_URL = `https://github.com/${ACTION_REPO}#baselines-in-your-repo`;
const DOCS_URL = `https://github.com/${ACTION_REPO}#readme`;

/** What the project's .gitignore should hold for the default storage folder (printed, never written). */
export const GITIGNORE_LINES = Object.freeze([
  'storage/runs/',
  'storage/*.sqlite*',
  'storage/.upload-*',
  'storage/baselines/.*.tmp',
  'storage/baselines/.*.bak'
]);

// Newlines and other control characters, invisible format characters (bidi controls,
// zero-width), lone surrogates, noncharacters and Unicode line/paragraph separators:
// never part of a value we write.
const FORBIDDEN_CHARS = /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}\uFDD0-\uFDEF\uFFFE\uFFFF]/u;
const FALLBACK_BRANCH = 'main';
const SAFE_BRANCH = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,199}$/;
// GitHub evaluates ${{ ... }} anywhere in a workflow, also inside quoted strings.
const GITHUB_EXPRESSION = '${{';
const VIEWPORT_ENTRY = /^([A-Za-z0-9_-]+)\s*:\s*([1-9]\d{0,4})\s*[xX]\s*([1-9]\d{0,4})$/;

const invalid = (message) => new CliError('INVALID_ARGUMENT', message);

/** Thrown when the user ends the questions (Ctrl+C or end of input). */
export class InitCancelled extends Error {
  constructor(reason) {
    super(reason === 'sigint' ? 'Cancelled (Ctrl+C).' : 'Cancelled: the input ended before every question was answered.');
    this.name = 'InitCancelled';
  }
}

function assertPlainText(label, text) {
  if (FORBIDDEN_CHARS.test(text)) {
    throw invalid(`${label} must not contain newlines or other control characters.`);
  }
}

function assertNoExpression(label, text) {
  if (text.includes(GITHUB_EXPRESSION)) {
    throw invalid(`${label} must not contain "\${{": GitHub Actions would evaluate it in the workflow.`);
  }
}

/** Splits a comma-separated list, trimming each entry and leaving out empty ones. */
function splitList(text) {
  return text.split(',').map((entry) => entry.trim()).filter((entry) => entry !== '');
}

/**
 * The base URL, checked and without trailing slashes. It must be a plain http(s) URL
 * (lowercase scheme, as the action checks it): no spaces, no credentials (the config
 * and the workflow are committed), and no ?query or #fragment (routes are appended).
 *
 * @param {string} text
 * @returns {string}
 */
export function parseBaseUrl(text) {
  assertPlainText('The base URL', String(text)); // before trim(): a trailing \n or \r is refused too
  const value = String(text).trim();
  if (value === '') throw invalid('The base URL must not be empty.');
  if (/\s/.test(value)) throw invalid('The base URL must not contain spaces.');
  if (!/^https?:\/\//.test(value)) throw invalid('The base URL must start with http:// or https://, e.g. http://localhost:3000.');
  let url;
  try {
    url = new URL(value);
  } catch {
    throw invalid('The base URL is not a valid URL, e.g. http://localhost:3000.');
  }
  if (url.username || url.password) {
    throw invalid('The base URL must not contain a username or password: the config and the workflow are committed.');
  }
  if (/[?#]/.test(value)) {
    throw invalid('The base URL must not contain "?" or "#": each route is appended to it.');
  }
  assertNoExpression('The base URL', value);
  return value.replace(/\/+$/, '');
}

/**
 * Comma-separated routes, e.g. "/, /about". Each must start with "/" and have no spaces.
 *
 * @param {string} text
 * @returns {string[]}
 */
export function parseRoutes(text) {
  const value = String(text);
  assertPlainText('Routes', value);
  const routes = splitList(value);
  if (routes.length === 0) throw invalid('Give at least one route, e.g. "/".');
  const seen = new Set();
  for (const route of routes) {
    if (!route.startsWith('/')) throw invalid(`The route "${route}" must start with "/", e.g. "/${route}".`);
    if (/\s/.test(route)) throw invalid(`The route "${route}" must not contain spaces (write them as %20).`);
    if (seen.has(route)) throw invalid(`The route "${route}" is listed twice.`);
    seen.add(route);
  }
  return routes;
}

/**
 * Comma-separated viewports as name:WIDTHxHEIGHT, e.g. "desktop:1440x900,mobile:375x812".
 *
 * @param {string} text
 * @returns {{ name: string, width: number, height: number }[]}
 */
export function parseViewports(text) {
  const value = String(text);
  assertPlainText('Viewports', value);
  const entries = splitList(value);
  if (entries.length === 0) throw invalid('Give at least one viewport, e.g. "desktop:1440x900".');
  const seen = new Set();
  return entries.map((entry) => {
    const match = entry.match(VIEWPORT_ENTRY);
    if (!match) {
      throw invalid(`The viewport "${entry}" must look like name:WIDTHxHEIGHT, e.g. desktop:1440x900 (name: letters, digits, - and _; sizes: 1 to 99999).`);
    }
    const [, name, width, height] = match;
    if (seen.has(name)) throw invalid(`The viewport name "${name}" is used twice.`);
    seen.add(name);
    return { name, width: Number(width), height: Number(height) };
  });
}

/**
 * The command that starts the app in the workflow (it reaches the shell through an
 * environment variable, so it is data in the YAML, never part of the step's script).
 *
 * @param {string} text
 * @returns {string}
 */
export function parseStartCommand(text) {
  assertPlainText('The start command', String(text));
  const value = String(text).trim();
  if (value === '') throw invalid('The start command must not be empty.');
  assertNoExpression('The start command', value);
  return value;
}

/**
 * Yes/no answers: y, yes, n, no (any case); empty means the default.
 *
 * @param {string} text
 * @param {boolean} fallback
 * @returns {boolean}
 */
export function parseYesNo(text, fallback) {
  const value = String(text).trim().toLowerCase();
  if (value === '') return fallback;
  if (value === 'y' || value === 'yes') return true;
  if (value === 'n' || value === 'no') return false;
  throw invalid('Answer y or n.');
}

/**
 * A path for a file init writes: relative, inside the working directory (also once
 * symlinks resolve), no ".." segment (the action refuses one in its config input).
 *
 * @param {string} label
 * @param {string} text
 * @param {string} cwd
 * @returns {{ abs: string, rel: string }} rel uses "/" (as the workflow writes it)
 */
export function resolveTarget(label, text, cwd) {
  assertPlainText(label, String(text));
  const value = String(text).trim();
  if (value === '') throw invalid(`${label} must not be empty.`);
  if (path.isAbsolute(value) || /^[A-Za-z]:/.test(value)) throw invalid(`${label} must be a relative path inside the working directory.`);
  if (value.split(/[\\/]/).includes('..')) throw invalid(`${label} must not contain "..".`);
  if (/[\\/]$/.test(value)) throw invalid(`${label} must be a file name, not a folder.`);
  const abs = path.resolve(cwd, value);
  const rel = path.relative(cwd, abs);
  if (rel === '') throw invalid(`${label} must be a file name, not a folder.`);
  const realCwd = realpathLoose(cwd);
  const realRel = path.relative(realCwd, realpathLoose(abs));
  if (realRel === '' || realRel === '..' || realRel.startsWith(`..${path.sep}`) || path.isAbsolute(realRel)) {
    throw invalid(`${label} leads outside the working directory (through a symbolic link).`);
  }
  return { abs, rel: rel.split(path.sep).join('/'), root: cwd };
}

/**
 * Whether init may ask questions: stdin and stdout must both be terminals (with either
 * one redirected, the questions would go unseen or be answered by a file).
 *
 * @param {{ isTTY?: boolean }} [stdin]
 * @param {{ isTTY?: boolean }} [stdout]
 * @returns {boolean}
 */
export function isInteractiveTerminal(stdin, stdout) {
  return Boolean(stdin?.isTTY && stdout?.isTTY);
}

/**
 * How the workflow installs the project's dependencies, from the lockfile in `cwd`
 * (the repository root): npm ci, or pnpm / yarn through corepack (part of Node.js 22)
 * with a frozen lockfile. Without a lockfile: npm install if there is a package.json,
 * else no install step; both with a warning.
 *
 * @param {string} cwd
 * @returns {{ commands: string[], lockfile: string|null, warning: string|null }}
 */
export function detectInstall(cwd) {
  const has = (name) => fs.existsSync(path.join(cwd, name));
  for (const [lockfile, commands] of [
    ['package-lock.json', ['npm ci']],
    ['npm-shrinkwrap.json', ['npm ci']],
    ['pnpm-lock.yaml', ['corepack enable', 'pnpm install --frozen-lockfile']],
    ['yarn.lock', ['corepack enable', 'yarn install --frozen-lockfile']]
  ]) {
    if (has(lockfile)) return { commands, lockfile, warning: null };
  }
  if (has('package.json')) {
    return {
      commands: ['npm install'],
      lockfile: null,
      warning: 'No lockfile (package-lock.json, pnpm-lock.yaml or yarn.lock), so the workflow runs `npm install`. Commit a lockfile for repeatable installs, and change the step to `npm ci` (or your package manager\'s frozen install).'
    };
  }
  return {
    commands: [],
    lockfile: null,
    warning: 'No package.json or lockfile here, so the workflow has no install step. Add one before "Start the app" if your app needs it.'
  };
}

/**
 * The repository's default branch: origin's HEAD (`git symbolic-ref --short
 * refs/remotes/origin/HEAD`, without "origin/"), or "main" when git, the remote HEAD or
 * a plain branch name is missing.
 *
 * @param {string} cwd
 * @param {{ run?: typeof execFileSync }} [options]
 * @returns {string}
 */
export function detectDefaultBranch(cwd, { run = execFileSync } = {}) {
  try {
    const out = String(run('git', ['symbolic-ref', '--short', 'refs/remotes/origin/HEAD'], {
      cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 5000
    })).trim();
    const branch = out.replace(/^origin\//, '');
    if (SAFE_BRANCH.test(branch) && branch !== 'HEAD' && !branch.includes('..')) return branch;
  } catch {
    // not a git repository, no remote HEAD, no git: the fallback
  }
  return FALLBACK_BRANCH;
}

/**
 * The ref of the action the workflow uses: the moving major tag (v0, v1, ...) for a
 * full release, the exact tag for a prerelease (which never moves the major tag), or
 * null when the version is not a release version.
 *
 * @param {unknown} version
 * @returns {string|null}
 */
export function actionRef(version) {
  const match = typeof version === 'string' ? version.match(RELEASE_VERSION) : null;
  if (!match) return null;
  return match[4] ? `v${version}` : `v${match[1]}`;
}

/** A YAML double-quoted scalar. JSON strings are valid ones; the guards keep them single-line and expression-free. */
export function yamlString(value) {
  const text = String(value);
  if (FORBIDDEN_CHARS.test(text) || text.includes(GITHUB_EXPRESSION)) {
    throw new CliError('INTERNAL', 'Refusing to write a value with control characters or "${{" into the workflow.');
  }
  return JSON.stringify(text);
}

/**
 * The workflow file's text.
 *
 * @param {object} options
 * @param {string} options.baseUrl - Validated base URL (also the wait-on URL)
 * @param {string} options.startCommand - Validated start command
 * @param {string} options.ref - Action ref, e.g. "v0" (see actionRef)
 * @param {string|null} [options.configPath] - Config path relative to the repository root, when not the default
 * @param {string[]} [options.install] - Install commands from detectInstall (constants), each its own step
 * @param {string} [options.branch] - The default branch, for the push trigger
 * @returns {string}
 */
export function renderWorkflow({ baseUrl, startCommand, ref, configPath = null, install = ['npm ci'], branch = FALLBACK_BRANCH }) {
  const configLine = configPath ? `\n          config: ${yamlString(configPath)}` : '';
  const yarnNote = install.some((command) => command.startsWith('yarn ')) ? '      # Yarn 2 or newer: yarn install --immutable\n' : '';
  // Fixed commands from detectInstall (never user input), so written plain like the rest of the template.
  const installLines = install.map((command) => `      - run: ${command}\n`).join('');
  return `# Visual regression checks with visual-ci, created by \`visual-ci init\`.
# Docs: ${DOCS_URL}
#
# Baselines: every page is compared with a committed PNG in storage/baselines/, and a
# route without one fails the check. Create them with the same Docker image this action
# uses (screenshots from your own machine differ in fonts and anti-aliasing):
#   - in CI: run this workflow once with \`update-baselines: true\` and
#     \`upload-artifact: always\` on the action below, download the artifact and commit
#     its PNGs to storage/baselines/ (then remove both lines again);
#   - or locally, in the same Docker image.
# See ${BASELINES_DOC_URL}
name: Visual regression

on:
  pull_request:
  push:
    branches: [${yamlString(branch)}]

permissions:
  contents: read
  pull-requests: write # the action keeps one comment with the result on the pull request

# One run per pull request (or branch): a newer push cancels the older run.
concurrency:
  group: \${{ github.workflow }}-\${{ github.event.pull_request.number || github.ref }}
  cancel-in-progress: true

jobs:
  visual:
    runs-on: ubuntu-latest # the action needs a Linux runner
    steps:
      - uses: actions/checkout@v7
        with:
          persist-credentials: false # the workspace is mounted into the browser container
      - uses: actions/setup-node@v4
        with:
          node-version: 22
${yarnNote}${installLines}      # The command is passed as data (START_COMMAND), so quotes or a # in it can't
      # change this step. It runs in the background; the action waits for the app.
      - name: Start the app
        env:
          START_COMMAND: ${yamlString(startCommand)}
        run: bash -c "$START_COMMAND" > "$RUNNER_TEMP/app.log" 2>&1 &
      - name: Visual regression check
        uses: ${ACTION_REPO}@${ref}
        with:
          base-url: ${yamlString(baseUrl)}
          wait-on: ${yamlString(baseUrl)}${configLine}
      - name: Show the app log
        if: failure()
        run: cat "$RUNNER_TEMP/app.log" || true
`;
}

/** The config file's text: the validated config, without the default storageDir. */
export function renderConfig(config) {
  const { baseUrl, routes, viewports, maskSelectors, threshold } = config;
  return `${JSON.stringify({ baseUrl, routes, viewports, maskSelectors, threshold }, null, 2)}\n`;
}

/**
 * Why init can't create this file, as a short clause, or null: a folder on the way
 * that is a file or a symlink to nothing, or an entry at the path itself (also a
 * dangling symlink). Folders that don't exist yet are fine (they are created).
 *
 * @param {{ abs: string, rel: string, root?: string }} target
 * @returns {string|null}
 */
export function targetProblem(target) {
  const root = target.root ?? path.dirname(target.abs);
  const shown = (p) => path.relative(root, p).split(path.sep).join('/');
  let current = root;
  for (const part of path.relative(root, path.dirname(target.abs)).split(path.sep).filter(Boolean)) {
    current = path.join(current, part);
    let entry;
    try {
      entry = fs.lstatSync(current, { throwIfNoEntry: false });
      if (!entry) break; // this folder and the rest are created
      if (entry.isSymbolicLink()) {
        const resolved = fs.statSync(current, { throwIfNoEntry: false });
        if (!resolved) return `${shown(current)} is a symbolic link to nothing, not a folder`;
        if (!resolved.isDirectory()) return `${shown(current)} is a file, not a folder`;
      } else if (!entry.isDirectory()) {
        return `${shown(current)} is a file, not a folder`;
      }
    } catch (err) {
      return `${shown(current)} can't be used as a folder (${err?.code ?? err})`;
    }
  }
  try {
    if (fs.lstatSync(target.abs, { throwIfNoEntry: false })) return `${target.rel} already exists`;
  } catch (err) {
    return `${target.rel} can't be checked (${err?.code ?? err})`;
  }
  return null;
}

function refuseExisting(targets) {
  for (const target of targets) {
    const problem = targetProblem(target);
    if (problem) {
      throw invalid(`${problem}. init never overwrites or replaces anything, so nothing was written: move it away first${target.isConfig ? ', or pick another path with --config' : ''}.`);
    }
  }
}

/** Removes the folders mkdirSync({ recursive: true }) created (from `dir` up to `first`), if still empty. */
function removeCreatedDirs(dir, first) {
  let current = dir;
  for (;;) {
    try {
      fs.rmdirSync(current);
    } catch {
      return;
    }
    if (current === first) return;
    const parent = path.dirname(current);
    if (parent === current) return;
    current = parent;
  }
}

/**
 * Writes every file, opened with flag wx (never replacing one). All or nothing: if a
 * step fails, the files created so far (also one only partly written) and the folders
 * created for them are removed again; a file whose open failed is never touched.
 *
 * @param {{ abs: string, rel: string, root?: string, content: string }[]} files
 */
export function writeAllNew(files) {
  refuseExisting(files);
  const createdFiles = [];
  const createdDirs = [];
  let current = null;
  let step = null;
  try {
    for (const file of files) {
      current = file;
      const dir = path.dirname(file.abs);
      step = 'mkdir';
      const first = fs.mkdirSync(dir, { recursive: true });
      if (first) createdDirs.push({ dir, first });
      step = 'open';
      const fd = fs.openSync(file.abs, 'wx');
      createdFiles.push(file.abs); // ours from here on, even if a write fails
      step = 'write';
      try {
        const buffer = Buffer.from(file.content, 'utf8');
        let offset = 0;
        while (offset < buffer.length) offset += fs.writeSync(fd, buffer, offset, buffer.length - offset);
      } finally {
        fs.closeSync(fd);
      }
    }
  } catch (err) {
    for (const abs of createdFiles.reverse()) fs.rmSync(abs, { force: true });
    for (const { dir, first } of createdDirs.reverse()) removeCreatedDirs(dir, first);
    const name = current?.rel ?? 'the files';
    if (step === 'open' && err?.code === 'EEXIST') {
      throw invalid(`${name} already exists. init never overwrites a file, so nothing was written.`);
    }
    if (err?.code === 'ENOTDIR' || (step === 'mkdir' && err?.code === 'EEXIST')) {
      throw invalid(`A folder on the way to ${name} is a file. Nothing was written.`);
    }
    throw new CliError('INTERNAL', `Could not write ${name}: ${err?.message ?? err}. Nothing was written.`, { cause: err });
  }
}

/**
 * Asks questions on a readline interface. Lines are queued as they arrive, so answers
 * typed (or piped) ahead of their question are not lost; Ctrl+C and the end of the
 * input reject the pending (and every later) question with InitCancelled.
 */
function createPrompter({ input, output, terminal }) {
  const rl = readline.createInterface({ input, output, terminal });
  const lines = [];
  let waiting = null;
  let ended = null;
  const end = (reason) => {
    if (ended) return;
    ended = reason;
    if (waiting) {
      waiting.reject(new InitCancelled(reason));
      waiting = null;
    }
  };
  rl.on('line', (line) => {
    if (waiting) {
      waiting.resolve(line);
      waiting = null;
    } else {
      lines.push(line);
    }
  });
  rl.on('close', () => end('eof'));
  rl.on('SIGINT', () => {
    end('sigint');
    rl.close();
  });
  return {
    ask(question) {
      if (lines.length > 0) {
        output.write(question);
        return Promise.resolve(lines.shift());
      }
      if (ended) return Promise.reject(new InitCancelled(ended));
      rl.setPrompt(question);
      rl.prompt();
      return new Promise((resolve, reject) => {
        waiting = { resolve, reject };
      });
    },
    close() {
      rl.close();
    }
  };
}

/** Asks until the answer parses; an empty answer is the default. */
async function askUntilValid(prompter, output, question, fallback, parse) {
  for (;;) {
    const answer = await prompter.ask(question);
    try {
      return parse(answer.trim() === '' ? fallback : answer);
    } catch (err) {
      if (!(err instanceof CliError)) throw err;
      output.write(`  ${sanitizeMessage(err.message)} Try again.\n`);
    }
  }
}

function usageForNonInteractive(command) {
  return [
    'init asks its questions only on a terminal (stdin and stdout), and this is not one. Pass --yes, plus any of these flags (the rest keep their defaults):',
    `  -u, --base-url <url>        default ${DEFAULTS.baseUrl}`,
    `  --routes <list>             default ${DEFAULTS.routes} (comma-separated, each starting with /)`,
    `  --viewports <list>          default ${DEFAULTS.viewports}`,
    `  --workflow, --no-workflow   default: create ${WORKFLOW_PATH}`,
    `  --start-command <cmd>       default ${DEFAULTS.startCommand} (how the workflow starts the app)`,
    `  -c, --config <path>         default ${DEFAULTS.config}`,
    `For example: ${command} init --yes --base-url http://localhost:8080 --routes /,/about`
  ].join('\n');
}

/**
 * Runs `visual-ci init`.
 *
 * @param {object} options - From the command line
 * @param {string} [options.baseUrl]
 * @param {string} [options.routes]
 * @param {string} [options.viewports]
 * @param {boolean} [options.workflow] - undefined: ask (default yes)
 * @param {string} [options.startCommand]
 * @param {boolean} [options.yes]
 * @param {string} [options.config]
 * @param {object} [env] - Injectable for tests
 * @param {string} [env.cwd=process.cwd()]
 * @param {NodeJS.ReadableStream} [env.input=process.stdin]
 * @param {NodeJS.WritableStream} [env.output=process.stdout]
 * @param {NodeJS.WritableStream} [env.errorOutput=process.stderr]
 * @param {boolean} [env.isTTY] - Whether questions may be asked (default: stdin and stdout are terminals)
 * @param {boolean} [env.terminal=isTTY] - readline terminal mode (Ctrl+C arrives as input)
 * @param {string} [env.version=getToolVersion()] - Picks the action ref (see actionRef)
 * @param {string} [env.command] - How to run visual-ci, for the hints (default cliCommand())
 * @param {string} [env.defaultBranch] - The push trigger's branch (default detectDefaultBranch())
 * @returns {Promise<number>} The exit code: 0, or 2 for any error or a cancel
 */
export async function runInit(options = {}, env = {}) {
  const {
    cwd = process.cwd(),
    input = process.stdin,
    output = process.stdout,
    errorOutput = process.stderr,
    isTTY = isInteractiveTerminal(process.stdin, process.stdout),
    version = getToolVersion()
  } = env;
  const terminal = env.terminal ?? isTTY;
  const command = env.command ?? cliCommand({ cwd });
  const say = (text = '') => output.write(`${text}\n`);
  let prompter = null;

  try {
    // Every flag first, so a bad one fails before any question.
    const configTarget = { ...resolveTarget('The config path', options.config ?? DEFAULTS.config, cwd), isConfig: true };
    const workflowTarget = { ...resolveTarget('The workflow path', WORKFLOW_PATH, cwd), isConfig: false };
    if (configTarget.abs === workflowTarget.abs) throw invalid(`The config path can't be ${WORKFLOW_PATH}.`);
    const given = {
      baseUrl: options.baseUrl !== undefined ? parseBaseUrl(options.baseUrl) : undefined,
      routes: options.routes !== undefined ? parseRoutes(options.routes) : undefined,
      viewports: options.viewports !== undefined ? parseViewports(options.viewports) : undefined,
      startCommand: options.startCommand !== undefined ? parseStartCommand(options.startCommand) : undefined
    };
    if (options.workflow === false && given.startCommand !== undefined) {
      throw invalid('--start-command is only used by the workflow: leave it out with --no-workflow.');
    }
    // The config path goes into the workflow (the action's config input).
    if (options.workflow !== false && configTarget.rel.includes(GITHUB_EXPRESSION)) {
      throw invalid('The config path must not contain "${{": GitHub Actions would evaluate it in the workflow. Pick another path, or pass --no-workflow.');
    }

    const interactive = !options.yes;
    if (interactive && !isTTY) throw invalid(usageForNonInteractive(command));

    // Before the questions, so nobody answers them all for nothing. On a terminal, a
    // workflow that can't be written only turns the workflow question's default to no.
    const workflowDecided = options.workflow ?? (interactive ? undefined : DEFAULTS.workflow);
    refuseExisting(workflowDecided === true ? [configTarget, workflowTarget] : [configTarget]);
    const workflowBlocked = workflowDecided === undefined ? targetProblem(workflowTarget) : null;

    const answers = { ...given };
    if (interactive) {
      prompter = createPrompter({ input, output, terminal });
      say(`visual-ci init: writes ${configTarget.rel} and, if you like, ${WORKFLOW_PATH}.`);
      say('Press Enter to keep the [default]; Ctrl+C cancels without writing anything.');
      if (workflowBlocked) {
        say(`Note: ${workflowBlocked}, so the workflow question defaults to no (init never overwrites anything).`);
      }
      say();
      answers.baseUrl ??= await askUntilValid(prompter, output, `Base URL of your app (http or https) [${DEFAULTS.baseUrl}]: `, DEFAULTS.baseUrl, parseBaseUrl);
      answers.routes ??= await askUntilValid(prompter, output, `Routes to capture, comma-separated, each starting with / [${DEFAULTS.routes}]: `, DEFAULTS.routes, parseRoutes);
      answers.viewports ??= await askUntilValid(prompter, output, `Viewports as name:WIDTHxHEIGHT, comma-separated [${DEFAULTS.viewports}]: `, DEFAULTS.viewports, parseViewports);
      const workflowDefault = !workflowBlocked;
      answers.workflow = options.workflow ?? await askUntilValid(prompter, output, `Create the GitHub Actions workflow ${WORKFLOW_PATH}? ${workflowDefault ? '[Y/n]' : '[y/N]'}: `, workflowDefault ? 'y' : 'n', (text) => parseYesNo(text, workflowDefault));
      if (!answers.workflow && given.startCommand !== undefined) {
        throw invalid('--start-command is only used by the workflow: leave it out, or answer y to create the workflow.');
      }
      if (answers.workflow) {
        answers.startCommand ??= await askUntilValid(prompter, output, `Command that starts your app in CI, run in the background, e.g. npm run build && npm start (it must serve ${answers.baseUrl}) [${DEFAULTS.startCommand}]: `, DEFAULTS.startCommand, parseStartCommand);
      }
      prompter.close();
      prompter = null;
      say();
    } else {
      answers.baseUrl ??= parseBaseUrl(DEFAULTS.baseUrl);
      answers.routes ??= parseRoutes(DEFAULTS.routes);
      answers.viewports ??= parseViewports(DEFAULTS.viewports);
      answers.workflow = options.workflow ?? DEFAULTS.workflow;
      if (answers.workflow) answers.startCommand ??= parseStartCommand(DEFAULTS.startCommand);
    }

    let config;
    try {
      config = validateConfig({ baseUrl: answers.baseUrl, routes: answers.routes, viewports: answers.viewports, maskSelectors: [], threshold: 0.01 });
    } catch (err) {
      throw new CliError('CONFIG_INVALID', err.message, { cause: err });
    }

    const files = [{ ...configTarget, content: renderConfig(config) }];
    const install = answers.workflow ? detectInstall(cwd) : null;
    if (answers.workflow) {
      const ref = actionRef(version);
      if (!ref) {
        throw new CliError('INTERNAL', `visual-ci's version could not be read ("${version}"), so the workflow can't pin the action. Use --no-workflow, or reinstall visual-regression-ci.`);
      }
      files.push({
        ...workflowTarget,
        content: renderWorkflow({
          baseUrl: config.baseUrl,
          startCommand: answers.startCommand,
          ref,
          configPath: configTarget.rel === DEFAULTS.config ? null : configTarget.rel,
          install: install.commands,
          branch: env.defaultBranch ?? detectDefaultBranch(cwd)
        })
      });
    }
    writeAllNew(files);

    const configArgs = configTarget.rel === DEFAULTS.config ? '' : ` -c ${shellQuote(configTarget.rel)}`;
    say('Created:');
    for (const file of files) say(`  ${file.rel}`);
    if (answers.workflow) {
      say();
      say(`The workflow starts your app with \`${sanitizeMessage(answers.startCommand)}\` and tests ${sanitizeMessage(config.baseUrl)}: the app must listen there in CI.`);
      if (install.lockfile) say(`It installs the dependencies with \`${install.commands.join(' && ')}\` (from ${install.lockfile}).`);
    }
    say();
    say('Next steps:');
    say(`  1. Install the browser visual-ci uses:  ${command} install-browsers`);
    say(`  2. Start your app, then create the first baselines:  ${command} test --update-baselines${configArgs}`);
    say(`     Review the screenshots in the dashboard:  ${command} serve${configArgs}`);
    if (answers.workflow) {
      say("  3. For CI, create the baselines with the action itself, so they match CI's rendering");
      say('     (fonts and anti-aliasing on your machine differ): run the workflow once with');
      say('     `update-baselines: true` and `upload-artifact: always`, then commit the PNGs from');
      say('     its artifact to storage/baselines/. Or render them locally in the same Docker image:');
      say(`     ${BASELINES_DOC_URL}`);
    }
    say();
    say('Add these lines to your .gitignore (init does not change it):');
    for (const line of GITIGNORE_LINES) say(`  ${line}`);
    if (install?.warning) errorOutput.write(`\n[WARN] init: ${install.warning}\n`);
    return EXIT.PASS;
  } catch (err) {
    prompter?.close();
    if (err instanceof InitCancelled) {
      errorOutput.write(`\n[ERROR] init: ${err.message} Nothing was written.\n`);
    } else {
      errorOutput.write(`\n[ERROR] init: ${sanitizeMessage(String(err?.message ?? err))}\n`);
    }
    return EXIT.ERROR;
  }
}
