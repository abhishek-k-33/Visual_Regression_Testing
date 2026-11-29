/**
 * Where commands we print for others to copy (the PR comment's import snippet, CLI
 * hints) get visual-ci from: the npm package, pinned to an exact version, e.g.
 * `npx -y visual-regression-ci@0.9.0 import ...`. Pinned so the reader runs the same visual-ci
 * that wrote the run (a bare `npx visual-ci` would run whatever is latest on npm, or a
 * different copy that happens to be installed).
 *
 * The version is passed in by the caller, which reads it from its own package.json
 * (src/cli/manifest.js getToolVersion() for the CLI, src/ci/prComment.js for the
 * action's scripts copy, which has package.json next to src/).
 *
 * No imports: src/shared is copied on its own into the action's scripts folder.
 */

/** The npm package name. */
export const PACKAGE_NAME = 'visual-regression-ci';

/**
 * This repository as an npm spec (`npx -y -p <it> visual-ci`): the fallback when the
 * version can't be read, so a hint never becomes an unpinned `npx visual-ci`.
 */
export const GITHUB_PACKAGE_SPEC = 'github:abhishek-k-33/Visual_Regression_Testing';

/** A version npm can publish and a release tag can name: X.Y.Z, optionally -prerelease (no build metadata). */
export const RELEASE_VERSION = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(-[0-9A-Za-z-]+(\.[0-9A-Za-z-]+)*)?$/;

/**
 * `visual-regression-ci@<version>`, or null when `version` is not a release version (e.g. the
 * 'unknown' getToolVersion() returns when package.json can't be read): never an
 * unpinned spec.
 *
 * @param {unknown} version
 * @returns {string|null}
 */
export function packageSpec(version) {
  return typeof version === 'string' && RELEASE_VERSION.test(version) ? `${PACKAGE_NAME}@${version}` : null;
}

/**
 * The command that runs this exact version from npm without installing it:
 * `npx -y visual-regression-ci@<version>` (-y: no "Ok to proceed?" prompt). Null like packageSpec().
 *
 * @param {unknown} version
 * @returns {string|null}
 */
export function npxCommand(version) {
  const spec = packageSpec(version);
  return spec ? `npx -y ${spec}` : null;
}
