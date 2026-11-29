import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { GITHUB_PACKAGE_SPEC, npxCommand } from '../shared/packageSpec.js';
import { toDisplayPath } from './display.js';
import { getToolVersion } from './manifest.js';

/** This package's CLI entry point (src/cli/index.js). */
export const CLI_FILE = fileURLToPath(new URL('./index.js', import.meta.url));

/** Where the Docker image (and so the GitHub Action's container) keeps visual-ci. */
const IMAGE_APP_DIR = '/app';

const SHELL_SAFE = /^[\w@%+=:,./-]+$/;

/**
 * Text as one shell word: unchanged when it only has safe characters, otherwise in
 * single quotes (a ' inside becomes '\'').
 *
 * @param {string} text
 * @returns {string}
 */
export function shellQuote(text) {
  const value = String(text);
  return SHELL_SAFE.test(value) ? value : `'${value.replace(/'/g, "'\\''")}'`;
}

/**
 * The command a user should type to run visual-ci again, for hints such as
 * "Install it with: <command> install-browsers". It depends on where this copy runs
 * from, and never is a bare, unpinned `npx visual-ci` where visual-ci is not installed
 * (npx would then run whatever version is latest on npm):
 *
 * - inside the GitHub Action's container (GITHUB_ACTIONS=true, visual-ci in /app): the
 *   reader is on their own machine, so `npx -y visual-regression-ci@<this version>`;
 * - installed in the current project (node_modules above or at cwd): `npx visual-ci`,
 *   which npx resolves to that local copy;
 * - from npx's cache (`npx visual-regression-ci@<version> ...`): the same `npx -y visual-regression-ci@<this version>`;
 * - any other node_modules (a global install): `visual-ci`;
 * - a checkout of this repository: `node <path to src/cli/index.js>`. (The Docker
 *   dashboard is such a checkout, in /app: its hints read `node src/cli/index.js`.)
 *
 * The version is this copy's own (package.json). If that can't be read, the npx cases
 * fetch visual-ci from this repository instead: `npx -y -p github:... visual-ci`.
 *
 * @param {object} [options]
 * @param {string} [options.file=CLI_FILE] - Absolute path of the running src/cli/index.js
 * @param {string} [options.cwd=process.cwd()]
 * @param {NodeJS.ProcessEnv} [options.env=process.env]
 * @param {string} [options.version=getToolVersion()] - This copy's version
 * @returns {string}
 */
export function cliCommand({ file = CLI_FILE, cwd = process.cwd(), env = process.env, version = getToolVersion() } = {}) {
  const viaNpm = npxCommand(version) ?? `npx -y -p ${GITHUB_PACKAGE_SPEC} visual-ci`;
  if (env.GITHUB_ACTIONS === 'true' && file.startsWith(`${IMAGE_APP_DIR}/`)) return viaNpm;
  const parts = file.split(path.sep);
  const nodeModules = parts.indexOf('node_modules');
  if (nodeModules === -1) {
    const shown = toDisplayPath(file, cwd);
    return `node ${SHELL_SAFE.test(shown) ? shown : shellQuote(file)}`;
  }
  if (parts.includes('_npx')) return viaNpm;
  const projectRoot = parts.slice(0, nodeModules).join(path.sep) || path.sep;
  const rel = path.relative(projectRoot, cwd);
  const cwdInProject = rel === '' || (rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel));
  return cwdInProject ? 'npx visual-ci' : 'visual-ci';
}
