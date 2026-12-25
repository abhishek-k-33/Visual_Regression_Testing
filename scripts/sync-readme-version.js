#!/usr/bin/env node
// Sets every version that README.md and docs/*.md pin to the package.json version. It runs as the
// "version" script, so `npm version 0.9.1 --no-git-tag-version` bumps package.json,
// package-lock.json, README.md and the docs together. Only pinned forms change:
//
//   visual-regression-ci@X.Y.Z                         npx -y visual-regression-ci@0.9.0 import ...
//   visual-ci:X.Y.Z                                  ghcr.io/abhishek-k-33/visual-ci:0.9.0
//   Visual_Regression_Testing@vX.Y.Z                 uses: abhishek-k-33/Visual_Regression_Testing@v0.9.0
//   Visual_Regression_Testing.git#vX.Y.Z             docker build ... .git#v0.9.0
//   "name": "visual-ci", "version": "X.Y.Z"          the JSON result example
//
// Never the moving tags (@v0), other packages or actions, or <version> placeholders.
// tests/action.test.js checks that every pin equals the package.json version.
//
//   node scripts/sync-readme-version.js [file]   (default: README.md and docs/*.md in the working directory)
//
// This script is not shipped (scripts/ is not in "files").
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { RELEASE_VERSION } from '../src/shared/packageSpec.js';

const VERSION = String.raw`\d+\.\d+\.\d+(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?`;
// Two groups each: what comes before the version, and after it (often nothing).
const PINS = [
  new RegExp(String.raw`(\b(?:visual-regression-ci@|visual-ci:))${VERSION}()(?![\w.-])`, 'g'),
  new RegExp(String.raw`(\bVisual_Regression_Testing(?:\.git#|@)v)${VERSION}()(?![\w.-])`, 'g'),
  new RegExp(String.raw`("name": "visual-ci", "version": ")${VERSION}(")`, 'g')
];

/**
 * The text with every pinned version set to `version`, and how many pins there were.
 *
 * @param {string} text
 * @param {string} version
 * @returns {{ text: string, count: number }}
 */
export function syncVersion(text, version) {
  if (typeof version !== 'string' || !RELEASE_VERSION.test(version)) {
    throw new TypeError(`"${version}" is not a release version (X.Y.Z or X.Y.Z-prerelease).`);
  }
  let count = 0;
  let out = text;
  for (const re of PINS) {
    out = out.replace(re, (_, before, after) => {
      count++;
      return `${before}${version}${after}`;
    });
  }
  return { text: out, count };
}

/** The Markdown files directly in docs/ (none when there is no docs folder). */
function docsFiles() {
  if (!fs.existsSync('docs')) return [];
  return fs.readdirSync('docs').filter((f) => f.endsWith('.md')).sort().map((f) => `docs/${f}`);
}

function main() {
  const files = process.argv[2] ? [process.argv[2]] : ['README.md', ...docsFiles()];
  const { version } = JSON.parse(fs.readFileSync(path.resolve('package.json'), 'utf8'));
  for (const file of files) {
    const { text, count } = syncVersion(fs.readFileSync(file, 'utf8'), version);
    if (count === 0 && file.startsWith('docs/')) continue;
    fs.writeFileSync(file, text);
    console.log(`${file}: ${count} pinned versions set to ${version}.`);
  }
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) main();
