# Contributing

Thanks for helping. This guide covers setting up the project, testing a change and sending it.

## Set up

You need Git, Node.js 22 or newer, and npm.

```bash
git clone https://github.com/abhishek-k-33/Visual_Regression_Testing.git
cd Visual_Regression_Testing
npm ci
node src/cli/index.js install-browsers
```

The last command downloads the Chromium build that the tests and the tool use. To send a pull request, fork the repository on GitHub first and clone your fork instead.

## Run the tests

```bash
npm test                                # everything
npx vitest run tests/config.test.js     # one file
npm run check:package                   # checks which files would go into the npm package
```

Many tests open a headless browser, so the full run needs some free memory. If one fails with a timeout while your computer is busy, run that file again by itself.

Some tests read the documentation. For example, `tests/action.test.js` checks that `docs/github-action.md` lists every input and output of the action.

## Run the demo

`npm run demo` takes baselines of a small built-in site, changes the site, and compares again. The second run fails on purpose. Then start the dashboard to look at it:

```bash
npm run demo
npm start
```

Open <http://localhost:4000>. Press Ctrl+C to stop the dashboard.

To run the same visual check that this repository uses for itself, serve the demo site in one terminal:

```bash
npm run demo:serve
```

and run the check in another:

```bash
npm run test:visual
```

The committed baselines were made in Docker. On your system, fonts can look slightly different, so a small mismatch here does not have to mean a bug. Runs are saved in `storage/`; git ignores everything there except the baselines.

## Project layout

| Folder | What is in it |
| :--- | :--- |
| `src/cli/` | The `visual-ci` commands: capture, compare, import, init, "What changed" |
| `src/server/` | The dashboard: Express server, database, pages, browser scripts |
| `src/ci/` | The GitHub Action's result and pull request comment |
| `src/shared/` | Helpers used by all of the above |
| `tests/` | Vitest tests, with helpers and fixtures |
| `scripts/` | Demo site, package check and release helpers |
| `storage/baselines/` | The approved screenshots of the demo site |
| `docs/` | Detailed documentation |
| `action.yml` | The GitHub Action |

Every file is described in [Directory Structure](docs/architecture.md#directory-structure).

## Send a change

1. Create a branch from `main`, for example `fix/slider-keyboard` or `docs/config-example`.
2. Keep the change to one topic. Add or update tests when behaviour changes, and update the docs if users will notice it.
3. Run `npm test`.
4. Write commit messages like the existing ones: `fix: ...`, `feat: ...`, `docs: ...`, `test: ...`.
5. Push the branch and open a pull request against `main`. Say what changed and why. For dashboard changes, add a screenshot.

GitHub then runs the tests and the visual check on your pull request. Please don't change the version number; that happens in a release ([RELEASING.md](RELEASING.md)).

## Report a bug

Open an [issue](https://github.com/abhishek-k-33/Visual_Regression_Testing/issues) and include:

- what you did, what you expected, and what happened instead;
- the command you ran and its output;
- your visual-ci version (`npx visual-ci --version` where it is installed, or `node src/cli/index.js --version` in a clone), Node.js version (`node -v`) and operating system;
- your `visual.config.json`, if it matters.

Remove passwords, tokens and private URLs first. Screenshots and run folders can show private page content too.
