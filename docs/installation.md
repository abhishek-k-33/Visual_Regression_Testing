# Installation

## Prerequisites

- **Node.js**: `v22.x` LTS or higher
- **npm**: `10.x` or higher

## Quick start in your project

```bash
npm i -D visual-regression-ci && npx visual-ci init   # npx runs the copy just installed
```

`visual-ci init` asks for your app's URL, the routes and viewports to capture, and whether to add a GitHub Actions workflow. It writes `visual.config.json` and `.github/workflows/visual.yml` (it never overwrites an existing file) and prints what to do next with the installed copy: `npx visual-ci install-browsers`, then, with your app running, `npx visual-ci test --update-baselines` to create the first baselines. In a script, pass `--yes` and any flags instead of answering (see [Set Up a Project](cli.md#set-up-a-project-visual-ci-init)).

## Install as a package (in your own project)

visual-ci is a command-line tool you add to your project as a dev dependency. It needs **Node.js 22 or newer**. On npm the package is called **`visual-regression-ci`** (npm doesn't allow `visual-ci`: it is too close to an existing package); the command it installs is still `visual-ci`.

```bash
npm i -D visual-regression-ci
npx visual-ci install-browsers                            # the Chromium build visual-ci's Playwright needs
npx visual-ci test -u http://localhost:3000               # with a visual.config.json in the project
npx visual-ci serve                                       # review the results on http://localhost:4000
```

> **Versions:** visual-ci follows semantic versioning from 1.0.0: a 1.x release never removes or changes an option, an output or the `--json` schema in a breaking way. Pin the exact version (`npm i -D -E visual-regression-ci`) if you want no surprises at all.

`npx visual-ci ...` runs the copy installed in your project. In `package.json` scripts, plain `visual-ci ...` works too. Where visual-ci is **not** installed, use the exact version, e.g. `npx -y visual-regression-ci@1.1.0 import ...` (that is what the pull request comment and the CLI's hints print): a bare `npx visual-ci` there would download whatever version is the newest on npm.

**The run database needs better-sqlite3**, a native module with prebuilt binaries for Linux (glibc and musl), macOS and Windows on x64 and arm64. If it can't be loaded (another platform, or a broken install), `visual-ci test` still runs and keeps its exit code: it warns once that the run won't appear in the dashboard, and `run.json` and the `--json` result are written as usual. `serve` and `import` need the database and exit with `2`, saying how to fix it: reinstall on a supported platform, or build it from source with `npm run build-release` inside `node_modules/better-sqlite3` (needs Python, make and a C++ compiler). `capture`, `install-browsers`, `--help` and `--version` don't load it (nor Playwright, except `capture`).

**What the package contains:** only `.js`, `.ejs` and `.css` files under `src/`, plus `README.md` and `LICENSE` (the `files` allowlist). Before publishing, `prepublishOnly` runs `scripts/check-package.js`, which reads `npm pack --dry-run` and refuses anything else, anything that looks like a secret or a database (`.env*`, `*.sqlite*`, `*.pem`, `*.key`, `.npmrc`), and any file git does not track (`git ls-files`; `files` does not look at `.gitignore`). Run it yourself with `npm run check:package`.

## Installation (from a checkout of this repository)

```bash
# Clone the repository
git clone https://github.com/abhishek-k-33/Visual_Regression_Testing.git
cd Visual_Regression_Testing

# Install dependencies
npm install

# Install the Chromium build that this Playwright version needs
# (add --with-deps on Linux to also install its system libraries)
node src/cli/index.js install-browsers
```
