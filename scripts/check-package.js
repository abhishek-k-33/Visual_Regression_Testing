#!/usr/bin/env node
// Checks what `npm publish` would upload, before it does (the prepublishOnly script):
// a published version can't be taken back. Runs `npm pack --dry-run --json` and fails
// on any file outside the allowlist (package.json, README.md, LICENSE, and .js, .ejs
// and .css files under src/, tests excluded) and on anything that looks like a secret
// or a database, wherever it is. It also fails if a bin target is missing.
//
//   node scripts/check-package.js [package folder]   (default: the working directory)
//
// This script is not shipped (scripts/ is not in "files"); it runs from the repository.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ALLOWED = [
  /^package\.json$/,
  /^README\.md$/,
  /^LICENSE$/,
  /^src\/(?:[^/]+\/)*[^/]+\.(?:js|ejs|css)$/
];

export const SECRET_LOOKING = [
  [/(^|\/)\.env/i, 'an environment file (.env*)'],
  [/\.(sqlite|sqlite3|db)(-wal|-shm|-journal)?$/i, 'a database'],
  [/\.sqlite/i, 'a database'],
  [/\.(pem|key|p12|pfx|crt|cer)$/i, 'a key or certificate'],
  [/(^|\/)\.npmrc$/i, 'npm settings (may hold a token)'],
  [/(^|\/)\.netrc$/i, 'login settings'],
  [/(^|\/)id_(rsa|dsa|ecdsa|ed25519)/i, 'an SSH key']
];

/**
 * What is wrong with a list of packed paths (empty when nothing is).
 *
 * @param {string[]} files - Paths as npm pack lists them ("src/cli/index.js")
 * @param {{ bins?: string[] }} [options] - Files that must be in the package
 * @returns {string[]}
 */
export function packageProblems(files, { bins = [] } = {}) {
  const problems = [];
  for (const file of files) {
    const secret = SECRET_LOOKING.find(([re]) => re.test(file));
    if (secret) problems.push(`${file}: looks like ${secret[1]}`);
    else if (/\.test\.js$/.test(file)) problems.push(`${file}: a test file`);
    else if (!ALLOWED.some((re) => re.test(file))) problems.push(`${file}: not in the allowlist (.js, .ejs, .css under src/; package.json, README.md, LICENSE)`);
  }
  const listed = new Set(files);
  for (const bin of bins) {
    const file = path.posix.normalize(bin.replace(/^\.\//, ''));
    if (!listed.has(file)) problems.push(`${file}: the bin target is not in the package`);
  }
  return problems;
}

/**
 * The files `npm pack` would put in the package in `dir`.
 *
 * @param {string} dir
 * @returns {string[]}
 */
export function packedFiles(dir) {
  const out = execFileSync('npm', ['pack', '--dry-run', '--json', '--ignore-scripts'], {
    cwd: dir,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    maxBuffer: 16 * 1024 * 1024
  });
  return JSON.parse(out)[0].files.map((f) => f.path);
}

function main() {
  const dir = path.resolve(process.argv[2] || process.cwd());
  const pkg = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
  const bins = typeof pkg.bin === 'string' ? [pkg.bin] : Object.values(pkg.bin || {});
  const files = packedFiles(dir);
  const problems = packageProblems(files, { bins });
  if (problems.length) {
    console.error(`[ERROR] Not publishing ${pkg.name}@${pkg.version}: the package would contain files it must not.`);
    for (const problem of problems) console.error(`  - ${problem}`);
    console.error('Fix "files" in package.json (or remove the files), then try again.');
    process.exit(1);
  }
  console.log(`Package contents OK: ${files.length} files in ${pkg.name}@${pkg.version}.`);
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) main();
