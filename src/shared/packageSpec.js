/**
 * Where commands we print for others to copy (the PR comment's import snippet, CLI
 * hints) get visual-ci from. The npm name "visual-ci" is not ours yet (the package is
 * not published), so a bare `npx visual-ci` would run whatever is published under that
 * name: this fetches this repository instead.
 * TODO(A5): switch it to "visual-ci@<version>" once the package is on npm.
 *
 * No imports: src/shared is copied on its own into the action's scripts folder.
 */
export const IMPORT_PACKAGE_SPEC = 'github:abhishek-k-33/Visual_Regression_Testing';
