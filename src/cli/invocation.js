import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { IMPORT_PACKAGE_SPEC } from '../shared/packageSpec.js';
import { toDisplayPath } from './display.js';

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
 * from, so the hint never sends npx to the npm registry for a package that is not ours:
 *
 * - inside the GitHub Action's container (GITHUB_ACTIONS=true, visual-ci in /app): the
 *   reader is on their own machine, so `npx -y -p <spec> visual-ci`;
 * - installed in the current project (node_modules above or at cwd): `npx visual-ci`,
 *   which npx resolves to that local copy;
 * - from npx's cache (`npx -p <spec> visual-ci ...`): the same `npx -y -p <spec> visual-ci`
 *   (TODO(A5): once published, `npx -y visual-ci@<version>` would do too);
 * - any other node_modules (a global install): `visual-ci`;
 * - a checkout of this repository: `node <path to src/cli/index.js>`. (The Docker
 *   dashboard is such a checkout, in /app: its hints read `node src/cli/index.js`.)
 *
 * @param {object} [options]
 * @param {string} [options.file=CLI_FILE] - Absolute path of the running src/cli/index.js
 * @param {string} [options.cwd=process.cwd()]
 * @param {NodeJS.ProcessEnv} [options.env=process.env]
 * @returns {string}
 */
export function cliCommand({ file = CLI_FILE, cwd = process.cwd(), env = process.env } = {}) {
  const viaGithub = `npx -y -p ${IMPORT_PACKAGE_SPEC} visual-ci`;
  if (env.GITHUB_ACTIONS === 'true' && file.startsWith(`${IMAGE_APP_DIR}/`)) return viaGithub;
  const parts = file.split(path.sep);
  const nodeModules = parts.indexOf('node_modules');
  if (nodeModules === -1) {
    const shown = toDisplayPath(file, cwd);
    return `node ${SHELL_SAFE.test(shown) ? shown : shellQuote(file)}`;
  }
  if (parts.includes('_npx')) return viaGithub;
  const projectRoot = parts.slice(0, nodeModules).join(path.sep) || path.sep;
  const rel = path.relative(projectRoot, cwd);
  const cwdInProject = rel === '' || (rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel));
  return cwdInProject ? 'npx visual-ci' : 'visual-ci';
}
