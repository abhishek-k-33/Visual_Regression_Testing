# Visual Regression Tool & CI 📸

An open-source, self-hosted visual regression testing engine and interactive review dashboard. An automated, zero-cost alternative to Chromatic and Percy designed for developers, local staging environments, and continuous integration pipelines. Monitors, detects, and tracks pixel-level regressions across HTML, CSS, and responsive viewports.

> **[Live demo](https://abhishek-k-33.github.io/Visual_Regression_Testing/)**: try the review dashboard in your browser, nothing to install. Open the failing `demo-05-regression` run, compare the screenshots side by side, with the slider and as a diff, then approve or reject it (approvals are simulated and reset on reload).

---

## 🌟 Key Highlights

- 📸 **Deterministic Multi-Viewport Capture**: Playwright-powered headless Chromium capture with automatic CSS transition/animation freezing, caret hiding, and dynamic DOM element masking.
- 🔍 **Pixel-Level Diffing & Dimension Normalization**: Powered by `pixelmatch` and `pngjs` with automatic canvas dimension padding (`PNG.bitblt`) to handle layout shifts without crashes.
- 🗄️ **High-Performance SQLite Persistence**: Embedded SQLite storage (`better-sqlite3`) with Write-Ahead Logging (WAL) mode for fast, concurrent run tracking, Git commit/branch context, and snapshot history.
- 🖥️ **Linear/Vercel-Inspired Review Dashboard**: Full-width developer dashboard (dark and light themes, phone-friendly layout, WCAG AA contrast) featuring real-time search, status filtering, pagination, Side-by-Side comparison, Draggable Split Sliders, and Diff Highlight visualizers.
- 🔄 **One-Click Baseline Promotion**: Promote approved visual regressions to new golden baselines on disk directly from the web interface.
- 📥 **Review CI Runs Locally**: drop the `visual-regression-diffs.zip` artifact on the dashboard (or run `visual-ci import visual-regression-diffs.zip`) to recreate a failed CI run (screenshots, diffs and the baselines CI compared against) locally, after validating every file in the artifact.
- 🔒 **Security Basics**: Baseline promotion restricted to PNGs inside `storage/runs/` → `storage/baselines/` (symlink-aware), `/storage` serves only screenshot PNGs, localhost-only binding by default, and parameterized SQL queries.

---

## 🛠️ Architecture & Workflow

```text
 ┌──────────────────────┐      ┌─────────────────────────┐      ┌───────────────────────┐
 │                      │      │                         │      │                       │
 │  visual.config.json  ├─────►│ Playwright Capture     ├─────►│ Pixel Diffing Engine  │
 │  (routes, viewports) │      │ (Deterministic Freeze)  │      │ (Dimension Normalizer)│
 └──────────────────────┘      └─────────────────────────┘      └───────────┬───────────┘
                                                                            │
 ┌──────────────────────┐      ┌─────────────────────────┐                  │
 │                      │      │                         │                  ▼
 │  Promote Baseline    │◄─────┤ Web Review Dashboard    │◄───── SQLite Persistence
 │  (Overwrites Master) │      │ (Slider, Side-by-Side)  │       (storage/data.sqlite)
 └──────────────────────┘      └─────────────────────────┘
```

1. **Capture:** Playwright launches headless Chromium, injects deterministic CSS rules to halt animations, masks volatile elements (e.g., ads, timestamps), and takes full-page screenshots across all configured viewports.
2. **Compare:** The engine loads the approved baseline image from `storage/baselines/`. If dimensions differ, it transparently pads the smaller image to match the larger bounding box, runs anti-aliasing-aware pixel diffing, highlights differing pixels in neon red, and computes the mismatch percentage.
3. **Persist:** Test runs, Git metadata (branch name and commit hash), mismatch metrics, and filepaths are stored in `storage/data.sqlite`.
4. **Review & Approve:** Developers open the review dashboard (`http://localhost:4000`), inspect diffs via the interactive split slider, and approve intentional changes with a single click.

---

## 💻 Tech Stack

| Component | Technology | Description |
| :--- | :--- | :--- |
| **Runtime** | Node.js (v22+ LTS) | Native ES modules (`"type": "module"`) |
| **Browser Engine** | Playwright (Chromium) | Multi-viewport deterministic rendering |
| **Diff Engine** | Pixelmatch & PNGjs | Pixel comparison, dimension normalization |
| **Backend Framework** | Express.js (v4) | RESTful API & static asset serving |
| **View Engine** | EJS (Embedded JavaScript) | Server-rendered responsive templates |
| **Database** | SQLite (`better-sqlite3`) | Embedded database with WAL concurrency |
| **CLI Framework** | Commander.js (v13) | Command-line interface and flags |
| **Test Suite** | Vitest (v3) | Unit and integration testing |

---

## 📁 Directory Structure

```text
Visual Regression Testing Project/
├── package.json                   # The visual-ci npm package: bin, files allowlist (.js/.ejs/.css under src/), engines, scripts
├── LICENSE                        # MIT
├── CHANGELOG.md                   # Release notes per version, incl. limit changes (not in the npm package)
├── RELEASING.md                   # Release checklist: npm (trusted publishing), the GHCR image, the GitHub release (not in the npm package)
├── visual.config.json             # Visual regression test specifications
├── Dockerfile                     # Standardized Playwright + Ubuntu font container
├── docker-compose.yml             # Orchestration for dashboard & test runner
├── .dockerignore                  # Docker build context exclusions
├── action.yml                     # The GitHub Action (composite): runs visual-ci in the Docker image, uploads the run
├── .github/                       # GitHub automation
│   ├── dependabot.yml             # Weekly updates of the actions (and of release.yml's pinned SHAs)
│   └── workflows/
│       ├── visual-ci.yml          # GitHub Actions visual regression pipeline
│       ├── action-selftest.yml    # Proves the action's failure paths on a real runner (diff artifact imports; error uploads nothing)
│       ├── release.yml            # On a v* tag: tests, npm publish (trusted publishing), GHCR image, GitHub release, v0/v1 tag
│       └── pages.yml              # Builds the static demo and deploys it to GitHub Pages
├── docs/                          # Detailed engineering milestone records
│   ├── PHASE_1_EXECUTION.md       # Foundation & Playwright Capture Engine
│   ├── PHASE_2_EXECUTION.md       # Pixel Diffing & Dimension Normalizer
│   ├── PHASE_3_EXECUTION.md       # SQLite Storage & Interactive Dashboard
│   ├── PHASE_4_EXECUTION.md       # Cross-Platform Docker Containerization
│   └── PHASE_5_EXECUTION.md       # GitHub Actions CI & Markdown Reporting
├── src/
│   ├── cli/                       # CLI commands and screenshot engine
│   │   ├── index.js               # CLI entry point (`visual-ci init`, `capture`, `test`, `import`, `serve`, `install-browsers`)
│   │   ├── init.js                # `visual-ci init`: questions or flags -> visual.config.json + .github/workflows/visual.yml (never overwrites)
│   │   ├── serve.js               # `visual-ci serve` port/host options (flags > PORT/VISUAL_CI_HOST > 4000/127.0.0.1)
│   │   ├── installBrowsers.js     # `visual-ci install-browsers`: runs our own Playwright's `install chromium`
│   │   ├── invocation.js          # How to run visual-ci again, for hints (`npx -y visual-regression-ci@<version>` where it is not installed)
│   │   ├── database.js            # loadDatabase(): db.js + a better-sqlite3 check, one clear error with the fix
│   │   ├── capture.js             # Playwright multi-viewport capture engine
│   │   ├── compare.js             # Pixel comparison and canvas dimension normalizer
│   │   ├── manifest.js            # Writes run.json, the per-run record that travels with CI artifacts
│   │   ├── result.js              # `test --json` result (schema visual-ci-result), exit codes, error codes
│   │   ├── errors.js              # CliError: an error carrying a result error code
│   │   ├── display.js             # redactUrl (credentials/tokens), display paths, host path redaction
│   │   ├── jsonTarget.js          # --json target checks (never run.json/summary, even via links or case)
│   │   ├── logger.js              # Human output; moves to stderr with `--json -`
│   │   ├── naming.js              # Screenshot file names (snapshotFiles: png, diff, styles, changes); rejects colliding pairs
│   │   ├── styles/                # "What changed" data (1.1.0): computed-style sidecars next to each screenshot
│   │   │   ├── properties.js      # The computed CSS properties recorded per element
│   │   │   ├── collect.js         # Self-contained in-page collector (visible, unmasked elements; selectors; text)
│   │   │   └── sidecar.js         # visual-ci-styles v1: build, size cap, write, validated read, promote with a baseline
│   │   ├── explain/               # "What changed" (1.1.0): <name>.changes.json for every DIFF snapshot
│   │   │   ├── regions.js         # Changed regions of the diff image (exact-red mask, 8 px cells, merge, top 20)
│   │   │   ├── match.js           # Pairs baseline and current elements (selector, tag + text, nearest box)
│   │   │   ├── explain.js         # Classifies each region's elements, finds move causes, caps and fits the document
│   │   │   ├── format.js          # Headline (--json), terminal lines (sanitised)
│   │   │   └── snapshot.js        # Loads and checks both sidecars, runs it all, writes atomically, never throws
│   │   ├── config.js              # Config loader with comment-stripping parser
│   │   └── reporter.js            # Markdown report generator & GITHUB_STEP_SUMMARY
│   ├── ci/
│   │   ├── actionReport.js        # The action's result step: JSON result -> outputs, container -> runner paths, upload decision
│   │   └── prComment.js           # The action's pull request comment: render the result, update the bot's sticky comment
│   ├── shared/
│   │   ├── text.js                # No-dependency text helpers (sanitizeForDisplay, mdCode) for the CLI, the server and the action
│   │   ├── schemas.js             # validateStyles() / validateChanges(): checks for sidecars and changes.json (strict for writers)
│   │   └── packageSpec.js         # Printed npx commands pin the npm package: `visual-regression-ci@<version>`
│   └── server/                    # Web review dashboard & REST API
│       ├── app.js                 # Express server configuration; startServer({ port, host })
│       ├── db.js                  # SQLite schema and queries
│       ├── importRuns.js          # Imports CI runs (artifact zip or folder) safely: validation, limits, id collisions
│       ├── uploadImport.js        # POST /api/imports: capped streaming upload, one import at a time, disk guard
│       ├── paths.js               # Storage root and PNG path allowlist checks
│       ├── security.js            # Host allowlist + CSRF checks for the unauthenticated dashboard
│       ├── viewModels.js          # Shapes DB rows into what the templates render (incl. /storage URLs, changes.json)
│       ├── whatChanged.js         # The run page's What changed panel: wording, rgb() swatches, overlay boxes in %
│       ├── urls.js                # url()/pageLocals(): base-path handling so pages also work under a sub-path
│       ├── routes/                # Express routers (`/api`, `/`)
│       │   ├── api.js             # REST API for runs and snapshot approval
│       │   └── views.js           # HTML views: dashboard, run details, route history
│       ├── views/                 # EJS templates (Linear/Vercel style, dark + light themes)
│       │   ├── partials/          # Shared header (head, theme init script, navbar) and footer (scripts)
│       │   ├── index.ejs          # Main dashboard table with KPI cards
│       │   ├── run-detail.ejs     # Inspection studio (Slider, Side-by-Side, Diff)
│       │   ├── history.ejs        # One route + viewport across runs (sparkline, thumbnails)
│       │   └── layout.ejs         # Error page
│       └── public/                # Static assets (CSS, client JS as ES modules)
│           ├── css/styles.css     # Stylesheet: colour tokens on :root (dark) + :root[data-theme="light"]
│           └── js/
│               ├── common.js      # Base path, API URL and screen-reader announce helpers
│               ├── theme.js       # Light/dark toggle (every page), remembers the choice
│               ├── dashboard.js   # Real-time search, filtering, and pagination
│               ├── tabs.js        # Snapshot view tabs (WAI-ARIA tabs pattern)
│               ├── slider.js      # Split slider (ARIA slider: keyboard + pointer events)
│               ├── import-upload.js  # "Import CI run" button and drag-and-drop upload (live dashboard only)
│               ├── review-actions.js # Approve / Reject buttons and "Approve all pending"
│               ├── what-changed.js # What changed: Show on diff, region highlight, focus, Esc
│               └── shortcuts.js   # Run page keyboard shortcuts (j/k/a/r/1-3/w/[/]/?) and help dialog
├── scripts/
│   ├── check-package.js           # prepublishOnly: npm pack --dry-run must hold only the allowlist, nothing secret-looking
│   ├── image-source-hash.sh       # SHA-256 of the image's source files: the published image's label, checked by the action
│   ├── image-info.sh              # Digest + source-hash label of a published image, from the registry (no pull)
│   ├── sync-readme-version.js     # The "version" script: npm version also sets the versions README.md pins
│   ├── demo-app.js                # Static demo site (the visual CI target) with original/regressed/redesign variants
│   ├── serve-demo.js              # Serves the demo site on :4567 (npm run demo:serve; DEMO_VARIANT=regressed|redesign for a changed page)
│   ├── demo.js                    # Interactive regression demo (npm run demo)
│   ├── demo.config.json           # Demo-only config (route /__vrt_demo), never touches committed baselines
│   ├── build-static-demo.js       # Builds the read-only GitHub Pages demo (npm run demo:pages)
│   └── pages-demo.config.json     # Config for the Pages demo runs (temp storage only)
├── storage/                       # Local artifacts directory
│   ├── baselines/                 # Golden-master baselines (committed to git, reviewed in PRs)
│   ├── runs/                      # Per run: screenshots, diffs, compared-baseline copies and run.json (git-ignored)
│   └── data.sqlite                # SQLite database file (git-ignored)
└── tests/                         # Vitest unit and integration test suites
    ├── capture.test.js            # Capture engine unit tests
    ├── capture-integration.test.js# Deterministic capture integration tests
    ├── cli-strict.test.js         # CLI strict mode: missing baselines fail in CI
    ├── cli-json.test.js           # test --json and exit codes: errors, diffs, stdout mode, target guards, crashes
    ├── result.test.js             # Result builder, error classification, atomic JSON writer
    ├── shared-text.test.js        # src/shared/text.js: sanitiser, no imports, who imports it from where
    ├── display.test.js            # URL redaction, host path redaction, display paths
    ├── json-target.test.js        # --json target guard: symlinks, hard links, case folding, directories
    ├── capture-errors.test.js     # Fake Playwright: launch/navigation/mask/close errors are classified right
    ├── demo-app.test.js           # Demo site variants (original page stays byte-identical)
    ├── build-static-demo.test.js  # Static Pages build end to end: statuses, safety checks, links
    ├── per-run-baselines.test.js  # Per-run baseline copies, stale-approval conflicts, DB migration
    ├── approve-all.test.js        # Approve all pending: all-or-nothing batch, conflicts, rollback on failure
    ├── approve-all-api.test.js    # POST /api/runs/:id/approve-all, CSRF, and the run page button
    ├── approve-styles.test.js     # Approval moves the styles sidecar with its PNG: removal, rollback, symlinks, 409
    ├── styles-sidecar.test.js     # snapshotFiles, explain config, validateStyles, sidecar size cap/read/promote, git settings
    ├── styles-capture.test.js     # Chromium: what the collector records and skips, masks, byte-identical PNG, time budget
    ├── styles-baselines.test.js   # Sidecars follow new baselines, per-run copies and --update-baselines; run.json fields; reused run ids leave no stale copy
    ├── explain.test.js            # What changed, pure: regions, matching, every classification, causes, caps, validateChanges, format, 300 ms budget
    ├── explain-wiring.test.js     # compareSnapshot writes changes.json: which sidecars, unavailable reasons, explain off, failures, stale files, run.json
    ├── explain-perf.test.js       # Hostile shapes (10000 moved / piled-up elements): the deadline inside the work, bounded causes, pass 3 and fitting
    ├── explain-demo.test.js       # Chromium: the demo's regressed page is explained (h1 colour, button background, move cause), --json -
    ├── import-compat.test.js      # A 1.1.0 run (fixtures/run-1.1.0) still imports with the vendored 1.0.0 importer (fixtures/importer-1.0.0)
    ├── import-entries.test.js     # Import limits: staged files vs all entries; a 1000-snapshot failing artifact with every sidecar
    ├── import-sidecars.test.js    # Import of sidecars and changes.json: byte for byte, approval, hostile files (hashes, png_sha256, size, shape, bidi, traversal), unlisted ignored, budgets, a timed hostile zip
    ├── import-explain-e2e.test.js # Chromium: the demo's explained run zipped, imported by visual-ci import and POST /api/imports, files identical
    ├── styles-hardening.test.js   # Chromium: hostile pages, fixed boxes vs PNG pixels, shadow/partial masks, URL reduction, form text, clamping, size budget
    ├── styles-hardening-unit.test.js # explain shorthand/timeout/typos, the 8M-character guard, text dropping, short temp names
    ├── long-names.test.js         # 250-byte screenshot names: compare, approve and capture without sidecars
    ├── compare.test.js            # Pixel comparison and padding tests
    ├── config.test.js             # Config validation and path traversal tests
    ├── db.test.js                 # SQLite queries and path jail tests
    ├── manifest.test.js           # run.json written by the CLI for every test run
    ├── import.test.js             # visual-ci import: real CI run, malicious zips, manifest validation, approval, CLI
    ├── upload-import.test.js      # POST /api/imports: CSRF, 413/415/503/507, closing without a reset, aborts, sanitised errors, responsiveness
    ├── import-ui.test.js          # Chromium: import by file picker and drag-and-drop, progress, errors, axe, static mode
    ├── docker.test.js             # Docker image tag matches the pinned Playwright version
    ├── action.test.js             # action.yml + workflows: structure, no expressions in scripts, steps run by their real if:, fake docker, end to end
    ├── sync-readme-version.test.js # The version script: rewrites only pinned versions, covers every README pin
    ├── release.test.js            # release.yml: triggers, permissions, no tokens, dry run; guard/publish/tag steps run with fake npm and gh
    ├── action-report.test.js      # Action outputs from the JSON result: path mapping, upload modes, missing/invalid results
    ├── pr-comment.test.js         # PR comment: mdCode escaping, rendering and caps, sticky upsert (bot only), the step's run()
    ├── server.test.js             # Express REST API and dashboard view tests (incl. route history)
    ├── serve.test.js              # visual-ci serve / startServer: free port, -c storageDir, PORT, SIGINT/SIGTERM, exit 2 cases
    ├── install-browsers.test.js   # visual-ci install-browsers: our Playwright's CLI, exact argv (fake spawn), --dry-run, exit codes
    ├── init.test.js               # visual-ci init: flags and a fake terminal, config/workflow round-trip, no overwrite, rollback, lockfiles, YAML quoting, @v0/@v1
    ├── lazy-imports.test.js       # Loader hook breaks better-sqlite3 (package or binary) or Playwright: what still works, test warns once, import/serve exit 2
    ├── invocation.test.js         # cliCommand() and packageSpec: the command hints show (pinned npx visual-regression-ci@<version> where it is not installed)
    ├── package.test.js            # npm pack --dry-run: what ships, stray files left out, check-package.js refuses them; package.json, LICENSE
    ├── fixtures/broken-modules/   # node --import hook (VRT_BREAK): better-sqlite3 missing or without its binary, Playwright missing
    ├── storage-dir.test.js        # Custom storageDir honoured by CLI and dashboard
    ├── urls.test.js               # Base-path URL helpers
    ├── viewModels.test.js         # Template data shaping, /storage URL mapping, history model, snapshot counts
    ├── theme-contrast.test.js     # Parses styles.css: light theme covers every token, WCAG AA contrast per theme
    ├── responsive-theme.test.js   # Chromium: no sideways scroll at 360/375px in both themes, 44px tap targets, theme toggle
    ├── helpers/                   # Shared test helpers (CSS token/contrast math, seeded dashboard storage)
    ├── reporter.test.js           # Markdown reporter & CI step summary tests
    ├── a11y-axe.test.js           # axe-core scan of every page type in headless Chromium
    ├── keyboard-ui.test.js        # Keyboard & screen-reader behaviour: tabs, slider, shortcuts, skip link
    ├── what-changed.test.js       # What changed panel: finding/reading changes.json (Docker paths, symlinks, cache), wording, swatches, escaping
    ├── what-changed-ui.test.js    # Chromium: the panel, Show on diff, box positions on the scaled image, w/[/]/Esc, reduced motion, 375px
    ├── helpers/changes-fixture.js # visual-ci-changes documents that pass the strict validator, for the dashboard tests
    ├── helpers/ui-fixture.js      # Browser-test fixture: app on a free port, temp storage, generated PNGs
    ├── helpers/zip.js             # Tiny zip writer for tests (builds malicious archives on the fly)
    ├── helpers/gha-expr.js        # Evaluates the GitHub Actions expressions (if:, env:) the action uses, for step-by-step tests
    ├── helpers/fake-run.js        # Writes a valid CI run folder (images + run.json, optionally the 1.1.0 sidecars) without a browser
    ├── helpers/explain-fixtures.js # Synthetic styles sidecars, diff masks and diff images for the explain tests
    ├── verify-phase-1.js          # Phase 1 deliverable verification script
    ├── verify-phase-2.js          # Phase 2 deliverable verification script
    ├── verify-phase-3.js          # Phase 3 deliverable verification script
    ├── verify-phase-4.js          # Phase 4 deliverable verification script
    └── verify-phase-5.js          # Phase 5 deliverable verification script
```

---

## 🚀 Getting Started

### Prerequisites

- **Node.js**: `v22.x` LTS or higher
- **npm**: `10.x` or higher

### Quick start in your project

```bash
npm i -D visual-regression-ci && npx visual-ci init   # npx runs the copy just installed
```

`visual-ci init` asks for your app's URL, the routes and viewports to capture, and whether to add a GitHub Actions workflow. It writes `visual.config.json` and `.github/workflows/visual.yml` (it never overwrites an existing file) and prints what to do next with the installed copy: `npx visual-ci install-browsers`, then, with your app running, `npx visual-ci test --update-baselines` to create the first baselines. In a script, pass `--yes` and any flags instead of answering (see [Set Up a Project](#8-set-up-a-project-visual-ci-init)).

### Install as a package (in your own project)

visual-ci is a command-line tool you add to your project as a dev dependency. It needs **Node.js 22 or newer**. On npm the package is called **`visual-regression-ci`** (npm doesn't allow `visual-ci`: it is too close to an existing package); the command it installs is still `visual-ci`.

```bash
npm i -D visual-regression-ci
npx visual-ci install-browsers                            # the Chromium build visual-ci's Playwright needs
npx visual-ci test -u http://localhost:3000               # with a visual.config.json in the project
npx visual-ci serve                                       # review the results on http://localhost:4000
```

> **Versions:** visual-ci follows semantic versioning from 1.0.0: a 1.x release never removes or changes an option, an output or the `--json` schema in a breaking way. Pin the exact version (`npm i -D -E visual-regression-ci`) if you want no surprises at all.

`npx visual-ci ...` runs the copy installed in your project. In `package.json` scripts, plain `visual-ci ...` works too. Where visual-ci is **not** installed, use the exact version, e.g. `npx -y visual-regression-ci@1.0.0 import ...` (that is what the pull request comment and the CLI's hints print): a bare `npx visual-ci` there would download whatever version is the newest on npm.

**The run database needs better-sqlite3**, a native module with prebuilt binaries for Linux (glibc and musl), macOS and Windows on x64 and arm64. If it can't be loaded (another platform, or a broken install), `visual-ci test` still runs and keeps its exit code: it warns once that the run won't appear in the dashboard, and `run.json` and the `--json` result are written as usual. `serve` and `import` need the database and exit with `2`, saying how to fix it: reinstall on a supported platform, or build it from source with `npm run build-release` inside `node_modules/better-sqlite3` (needs Python, make and a C++ compiler). `capture`, `install-browsers`, `--help` and `--version` don't load it (nor Playwright, except `capture`).

**What the package contains:** only `.js`, `.ejs` and `.css` files under `src/`, plus `README.md` and `LICENSE` (the `files` allowlist). Before publishing, `prepublishOnly` runs `scripts/check-package.js`, which reads `npm pack --dry-run` and refuses anything else, anything that looks like a secret or a database (`.env*`, `*.sqlite*`, `*.pem`, `*.key`, `.npmrc`), and any file git does not track (`git ls-files`; `files` does not look at `.gitignore`). Run it yourself with `npm run check:package`.

### Installation (from a checkout of this repository)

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

---

## ⚙️ Configuration (`visual.config.json`)

Configure your target URL, routes, viewports, and masking rules in `visual.config.json`. The loader supports comments (`//` and `/* */`):

```json
{
  "baseUrl": "http://127.0.0.1:4567",
  "routes": [
    "/",
    "/pricing",
    "/about"
  ],
  "viewports": [
    {
      "name": "desktop",
      "width": 1440,
      "height": 900
    },
    {
      "name": "mobile",
      "width": 375,
      "height": 812
    }
  ],
  "maskSelectors": [
    ".advertisement",
    "[data-dynamic-timestamp]",
    "#live-chat-widget"
  ],
  "threshold": 0.01,
  "storageDir": "./storage"
}
```

### Configuration Options

| Option | Type | Default | Description |
| :--- | :--- | :--- | :--- |
| `baseUrl` | `string` | *(Required)* | The base URL of the web application being tested. |
| `routes` | `string[]` | `["/"]` | Array of relative routes to capture. Each route/viewport pair must map to its own file name (e.g. `/a/b` and `/a_b` both become `a_b-<viewport>.png`), or the config is rejected. |
| `viewports` | `object[]` | Desktop & Mobile | Viewport dimensions (`name`, `width`, `height`). |
| `maskSelectors` | `string[]` | `[]` | Selectors whose elements are painted over with solid black boxes (`#000000`) in the screenshot, using Playwright's screenshot `mask`. CSS selectors work (Playwright selector syntax is also accepted); pseudo-elements such as `::after` are not supported, and an invalid entry fails the capture with an error naming it. |
| `threshold` | `number` | `0.01` | Maximum allowable pixel mismatch ratio (0.01 = 1.0%). |
| `explain` | `object` or `boolean` | `{ "enabled": true, "maxElements": 2000, "timeoutMs": 5000 }` | **Since 1.1.0.** Records the computed styles of each page next to its screenshot and says what changed for every failing snapshot (see [What changed](#9-what-changed)). `enabled: false` (or just `"explain": false`) turns it all off: no sidecars and no `changes.json`, so the output is as before 1.1.0; `maxElements` (1 to 10000) caps how many elements one sidecar keeps; `timeoutMs` (100 to 60000) is the time limit for each of two steps: collecting one page's styles (skipped with a warning when it passes; the screenshot is still taken) and explaining one failing snapshot (no `changes.json`, with a warning; the result is unchanged). A misspelt `enabled` (`enable`, `disabled`, `Enabled`...) is an error, and so is any unknown key when `enabled` is not given; other unknown keys are ignored with a warning. |
| `storageDir` | `string` | `"./storage"` | Directory (inside the project) for baselines, runs and the SQLite DB. The CLI and the dashboard both use it; the dashboard reads it from `./visual.config.json`. `docker-compose.yml` mounts `./storage`, so update the volumes if you change it, and add `<storageDir>/runs/` to `.gitignore` (databases are already ignored). |

### Environment Variables
The app reads these from the environment (it does not load a `.env` file):

| Variable | Default | Used by | Description |
| :--- | :--- | :--- | :--- |
| `PORT` | `4000` | Dashboard | Port to listen on. |
| `HOST` | `127.0.0.1` | Dashboard (`npm start`, `node src/server/app.js`, Docker) | Interface to bind; `0.0.0.0` exposes it on your network (no authentication). `visual-ci serve` ignores it (tcsh and some other shells set `HOST` to the machine's name). |
| `VISUAL_CI_HOST` | `127.0.0.1` | `visual-ci serve` | Interface to bind when `--host` is not given. |
| `ALLOWED_HOSTS` | *(none)* | Dashboard | Comma-separated hostnames allowed in the `Host` header besides `localhost` and IP addresses. |
| `VISUAL_STORAGE_DIR` | *(unset)* | CLI & dashboard | Overrides `storageDir` for both (e.g. to point the dashboard at a config passed with `--config`). |
| `VISUAL_IMPORT_MAX_UPLOAD_BYTES` | `209715200` (200 MB) | Dashboard | Largest artifact zip the dashboard accepts for import (`POST /api/imports`). The CLI import has no upload cap. |
| `VISUAL_IMPORT_IDLE_TIMEOUT_MS` | `30000` (30 s) | Dashboard | An import upload that receives no data for this long is dropped (frees the one-import-at-a-time slot). |
| `DEMO_PORT` | `4567` | Demo site | Port for `npm run demo:serve` / `npm run demo`. |
| `CI` | *(unset)* | CLI | When `true`, `test` defaults to `--strict`. |

---

## 📟 CLI Commands

> **Changed in this version:** errors now exit with code **2** instead of 1. Exit code 1 means only "visual differences found" (or a missing baseline in strict mode), so CI scripts can tell a regression from a broken run. See [Exit codes](#exit-codes).

### 1. Run Automated Visual Regression Tests
Captures screenshots across all viewports, compares against golden baselines, records results in SQLite, and reports metrics. The repo is configured against the bundled demo site, so start it first (or point `baseUrl` at your own app):

```bash
npm run demo:serve      # in another terminal
npm run test:visual
```
*Or using the CLI directly:*
```bash
node src/cli/index.js test
```

#### CLI Flags
- `-c, --config <path>`: Specify a custom configuration file path.
- `-r, --run-id <id>`: Assign a custom identifier to the test run (defaults to `run_<timestamp>`).
- `-u, --base-url <url>`: Override the `baseUrl` (useful for staging/preview environments).
- `-s, --summary-file <path>`: Custom file name or path for the markdown test report.
- `--update-baselines`: Automatically promote all current screenshots to golden master baselines.
- `--strict` / `--no-strict`: In strict mode a route with no baseline **fails** (`MISSING_BASELINE`) instead of adopting the current screenshot as its baseline. Strict is the default when `CI=true`, so CI can never pass by comparing a page to itself.
- `--json <file>`: Also write a machine-readable result to `<file>` (relative to the working directory; parent folders are created). It is written atomically (temp file + rename), and also when the run fails with an error or crashes. `--json -` writes the JSON to **stdout** and sends all human output, warnings included, to stderr, so `node src/cli/index.js test --json - | jq .status` works. Details:
  - Through npm, use `npm run -s test:visual -- --json -`: without `-s` npm prints its own banner to stdout, ahead of the JSON.
  - Through Docker Compose, use `docker compose run -T runner node src/cli/index.js test --json -`: with a TTY (the default) stderr is merged into stdout.
  - The target must be a file name: a directory (`.`, `out/`) is refused, and so is the run's own `run.json` or markdown summary, however it is reached (a symlinked folder or `VISUAL_STORAGE_DIR`, a link to the file, or a different letter case on macOS/Windows).
  - Once the target is accepted, any file already at that path is removed before the run starts, so a reused path never shows an older run's result. A refused target is never touched. Usage errors (unknown flag, missing value) are rejected before the command runs and leave the path alone, so always check the exit code before reading the file.

#### Exit codes

| Code | Meaning |
| :--- | :--- |
| `0` | Every snapshot matched (or got a new baseline: first run, `--update-baselines`). |
| `1` | Visual differences: at least one `DIFF`, or a `MISSING_BASELINE` in strict mode. |
| `2` | Error: config not found or invalid, a page that could not load, Playwright's browser not installed, an invalid argument or usage error (unknown flag, missing value), or a crash. Also used by `capture` and `import` when they fail. |

`--help` and `--version` exit `0`. A usage error is rejected before the command runs, so it writes no JSON file (and leaves an existing one alone): treat "exit 2" with a missing or older-than-the-run JSON as a usage error.

#### JSON result (`--json`)

Schema `visual-ci-result`, version `1`. Future versions only add fields; existing ones keep their name, type and meaning.

```json
{
  "schema": "visual-ci-result",
  "version": 1,
  "tool": { "name": "visual-ci", "version": "1.0.0" },
  "command": "test",
  "status": "failed",
  "exit_code": 1,
  "error": null,
  "run": {
    "id": "run_1764000000000",
    "mode": "compare",
    "strict": true,
    "base_url": "http://127.0.0.1:4567",
    "branch": "main",
    "commit_sha": "3f2c…",
    "created_at": "2026-11-25T10:00:00.000Z",
    "duration_ms": 5321,
    "threshold_percentage": 1,
    "run_dir": "storage/runs/run_1764000000000",
    "manifest": "storage/runs/run_1764000000000/run.json",
    "summary": "storage/runs/run_1764000000000/summary.md"
  },
  "counts": { "total": 2, "passed": 1, "changed": 1, "missing_baseline": 0, "new_baseline": 0 },
  "snapshots": [
    {
      "route": "/",
      "viewport": "desktop",
      "status": "DIFF",
      "mismatch_percentage": 3.42,
      "current": "storage/runs/run_1764000000000/index-desktop.png",
      "baseline": "storage/baselines/index-desktop.png",
      "baseline_snapshot": "storage/runs/run_1764000000000/baselines/index-desktop.png",
      "diff": "storage/runs/run_1764000000000/index-desktop-diff.png",
      "explanation": {
        "status": "explained",
        "unavailable_reason": null,
        "regions": 5,
        "headline": "h1: color; p: margin-bottom; a.btn: background-color, margin-left, padding +1; div.card: size"
      }
    }
  ]
}
```

- `status` is `passed` (exit 0), `failed` (exit 1) or `error` (exit 2); `exit_code` is the process exit code.
- `error` is `null`, or `{ "code", "message" }` with `code` one of `CONFIG_NOT_FOUND`, `CONFIG_INVALID` (including an invalid `maskSelectors` entry), `NAVIGATION_FAILED` (a page that could not load), `BROWSER_MISSING` (Chromium or its system libraries not installed: run `visual-ci install-browsers --with-deps`; the message gives the exact command for how you run visual-ci), `INVALID_ARGUMENT`, `INTERNAL` (anything else, including crashes). Messages are sanitised: control and bidi characters are escaped, the working directory is shown as `.` and the home directory as `~`.
- **No secrets:** `base_url` and every message (JSON and terminal) have URL credentials (`user:pass@`) removed and the values of token-like query parameters (`token`, `access_token`, `auth`, `key`, `apikey`, `api_key`, `password`, `secret`, `sig`, `signature`, any case) replaced by `***`.
- `run` is `null` when the run never started (e.g. the config could not be loaded). On a later error it holds what is known; `manifest` and `summary` are `null` when those files were not written.
- `mode` is `compare` or `update-baselines`. `threshold_percentage` and `mismatch_percentage` are percentages (`1` = 1%), rounded to 6 decimals.
- Snapshot `status` is `MATCH`, `DIFF`, `NEW_BASELINE` or `MISSING_BASELINE`.
- `baseline` is the **shared** baseline file in `baselines/` (for `MISSING_BASELINE`, where it is expected; the file does not exist). Approvals change it later, so it can differ from what this run compared against.
- `baseline_snapshot` is the **run's own copy** of the baseline it was compared against, inside the run folder, so it travels with the CI artifact (`storage/runs/`): use it to show "before" for a run, e.g. in a PR comment. For a new baseline it is the run's screenshot; `null` when there was no baseline.
- `diff` is `null` when no comparison was made.
- `explanation` (**since 1.1.0**) is `null` except for a `DIFF` snapshot, where it summarises its [what changed](#9-what-changed) file: `status` (`explained`, `partial`, `unexplained` or `unavailable`), `unavailable_reason` (`null`, or why: `no-baseline-styles`, `no-current-styles`, `baseline-styles-mismatch`), `regions` (how many changed regions are listed) and `headline`, a one-line summary of at most 120 characters (`null` when there is nothing to tell), with control and invisible characters escaped. It is also `null` for a `DIFF` when explaining failed (a warning is printed) or `explain` is off. It quotes the page (selectors, CSS values), so escape it before putting it into Markdown or HTML.
- `counts`: `passed` = `MATCH`, `changed` = `DIFF`, `missing_baseline`, `new_baseline`, and `total`.
- **Paths** are relative to the working directory and use `/`, so they mean the same inside the Docker runner (workspace `/app`) and on the host checkout that mounts `storage/`. A path outside the working directory (e.g. `VISUAL_STORAGE_DIR=/tmp/vrt`) is given absolute.

### 2. Capture Screenshots Only
Capture deterministic full-page screenshots without diffing:

```bash
npm run capture
```

### 3. Start the Web Review Dashboard
Launches the Express dashboard and REST API server:

```bash
npx visual-ci serve            # where visual-ci is installed (from a checkout: npm start, or node src/cli/index.js serve)
```

*Access the dashboard at:* **[http://localhost:4000](http://localhost:4000)**

```text
visual-ci serve [options]

  -p, --port <n>         Port to listen on, 0 for any free port (default: $PORT, else 4000)
  --host <host>          Interface to listen on (default: $VISUAL_CI_HOST, else 127.0.0.1)
  -c, --config <path>    Config to read storageDir from (only storageDir is used), so the dashboard
                         shows the same storage as `test -c` / `import -c`; VISUAL_STORAGE_DIR still wins
```

It prints the URL once it is listening; **Ctrl+C** stops it cleanly (exit `0`). An invalid port, a port already in use or a missing `-c` file exits with `2`. `npm start` and `node src/server/app.js` still start the same server (with `PORT` and `HOST` from the environment). `visual-ci serve` reads `VISUAL_CI_HOST`, never the plain `HOST`: some shells (tcsh, for one) set `HOST` to the machine's name, which would quietly put the dashboard on the network. It warns whenever it listens on anything but loopback (`localhost`, `127.x.x.x`, `::1`).

The server listens on `127.0.0.1` only. To reach it from other machines, start it with `--host 0.0.0.0` (or `HOST=0.0.0.0 npm start` from a checkout). The dashboard has no authentication, so only do this on a trusted network. If you then open it through a hostname rather than an IP address, list that name in `ALLOWED_HOSTS` (see below).

#### Install the browser (`visual-ci install-browsers`)

```text
visual-ci install-browsers [--with-deps] [--dry-run]

  --with-deps            Also install the system libraries Chromium needs (Linux; runs the package
                         manager, with sudo when not root)
  --dry-run              Only print what would be installed, and where
```

It runs **visual-ci's own Playwright** (`install chromium`), so the browser is the build that the pinned Playwright version launches; `npx playwright install` could pick up a different Playwright (for example your project's own). Its output goes straight to the terminal; it exits `0` on success and `2` if the installer fails. When Chromium is missing, `test` and `capture` fail with `BROWSER_MISSING` and say which command to run.

**Cross-site protection.** Because the dashboard has no login, the server defends against other websites driving it through your browser:

- **CSRF:** `POST` requests to `/api` must carry an `X-Requested-With` header, and are refused if the browser reports a cross-site `Origin` or `Sec-Fetch-Site`. Scripts calling the API need to send the header, e.g. `curl -X POST -H 'X-Requested-With: cli' http://localhost:4000/api/snapshots/42/approve`.
- **DNS rebinding:** requests are only served when the `Host` header is `localhost` or an IP address. If you reach the dashboard through a hostname (e.g. `ci-box.internal` or a reverse proxy), list it: `ALLOWED_HOSTS=ci-box.internal npm start` (comma-separated).
- **Behind a reverse proxy:** the proxy must forward the browser's original `Host` header unchanged, including any port (e.g. nginx `proxy_set_header Host $http_host;`; Caddy and Traefik do this by default). Otherwise approve/reject is refused with *"Origin does not match Host"*, and rebinding protection for reads is weakened.

### 4. Run Inside Docker (Cross-OS Rendering Consistency)
To eliminate font and sub-pixel antialiasing differences across macOS, Windows, and Linux:

```bash
# Build the standardized Playwright container
npm run docker:build

# Run visual regression tests inside the container
npm run docker:test

# Start the review dashboard inside the container
npm run docker:dashboard
```

### 5. Managing Baselines
Approved baselines live in `storage/baselines/` and are **committed to git**. That keeps them in sync with the code on every branch, and GitHub shows the image diff when a PR changes one.

Create or update them **inside the Docker image**, the same environment CI uses, so fonts and anti-aliasing match pixel for pixel:

```bash
npm run demo:serve                 # or start your own app
npm run docker:update-baselines    # writes storage/baselines/*.png
git add storage/baselines && git commit -m "test: update visual baselines"   # PNGs and their .styles.json sidecars
```

Baselines captured outside the container (or approved in the dashboard after a non-Docker run) may differ slightly from CI's rendering. `npm run demo` and the `verify-phase-*` scripts use their own `__vrt_*.png` baselines, which are git-ignored.

With rootful Docker on Linux, files the container writes into `storage/` are owned by root. Hand them back with `sudo chown -R "$(id -u):$(id -g)" storage` (not needed with Docker Desktop or rootless Podman).

### 6. Review a CI Run Locally (dashboard upload or `visual-ci import`)
When the visual check fails in GitHub Actions, review it in your own dashboard instead of unpacking images by hand:

1. Open the failed workflow run on GitHub and download the **`visual-regression-diffs`** artifact (bottom of the run's *Summary* page). You get `visual-regression-diffs.zip`.
2. Import it, from your checkout of the branch, in either of two ways:
   - **In the dashboard** (`npx visual-ci serve` where visual-ci is installed, or `npm start` in a checkout, then [http://localhost:4000](http://localhost:4000)): click **Import CI run** and pick the zip, or drop the zip anywhere on the dashboard page. When it is done the dashboard opens the imported run (or lists them, if the artifact held several); errors are shown under the page heading.
   - **On the command line:**
     ```bash
     node src/cli/index.js import ~/Downloads/visual-regression-diffs.zip
     # or, without a checkout or an install (visual-ci from npm, at the version that ran in CI):
     npx -y visual-regression-ci@1.0.0 import ~/Downloads/visual-regression-diffs.zip
     ```
     `-y` skips npx's "Ok to proceed?" question; the exact version (`@0.9.0`) makes npx run that release rather than whatever is newest (the first run downloads it and its dependencies). The pull request comment prints this command with the version the action used.
     It prints each imported run with its dashboard link, e.g. `http://localhost:4000/runs/run_1732440000000` (using `PORT` if you set it), and the command that opens the dashboard, written for how you ran the import (`npx visual-ci serve` when visual-ci is installed in the project, the same `npx -y visual-regression-ci@<version>` command when run through npx, `node src/cli/index.js serve` in a checkout).
3. Imported runs carry an **Imported** badge on the dashboard and in the run header.

```text
visual-ci import <path> [options]

  <path>                 The artifact .zip, a folder holding <run-id>/run.json (e.g. an unpacked
                         artifact), a single run folder, or its run.json
  -c, --config <path>    Config to read storageDir from (only storageDir is used; no baseUrl needed)
  -r, --run-id <id>      Local id for the run (only when importing a single run)
```

- **Where it goes:** the same storage folder the dashboard uses (`VISUAL_STORAGE_DIR`, else `storageDir` from the config, else `./storage`). Screenshots, diffs and the per-run baseline copies go to `runs/<id>/`; your shared `baselines/` folder is never written by an import.
- **Ids:** a run keeps its CI id. If that id is already used by a different local run (compared ignoring case, as macOS and Windows file systems do), it is imported as `<id>-imp2` (then `-imp3`, ...). Importing the same artifact again changes nothing and says *already imported*. `--run-id` picks the id yourself (it must be free).
- **Approving an imported run:** approval copies the CI screenshot into your local `baselines/`, then you commit it as usual. It only works while your local baseline is **exactly the one CI compared against** (CI's hash is kept from `run.json`). If it differs (your branch is behind or ahead of the commit CI tested, or the baseline was changed or approved since), the run page says *"Your local baseline differs from the one CI compared against, so approving would be refused"* and disables **Approve** for that snapshot (and **Approve all pending**); the API answers `409 Conflict`. Check out the commit CI tested (or update your branch) or re-run the tests locally, then review that result. Reject still works.
- **Only artifacts with `run.json`:** artifacts from before `run.json` existed can't be imported (*"no run.json found"*); re-run CI.
- **What is checked:** the archive is untrusted. Only `run.json`, `*.png` files and (since 1.1.0) the "what changed" files `*.styles.json` and `*.changes.json` are extracted, into a private staging folder inside the storage root that is removed afterwards. Absolute paths, `..`, backslashes, control or invisible formatting characters in names (e.g. terminal escape sequences, bidi overrides), symlinks and duplicate entries are refused or skipped; anything quoted from the archive in a message is escaped. When importing a folder, symlinks are never followed below the folder you name, and a folder or file swapped for a symlink or a pipe while it is being read is skipped; at most 6001 extracted files (`run.json`, PNGs and sidecars: as many files as one run of 1000 failing snapshots has, six each plus `run.json`; other files don't count) and 20,000 entries in all; 50 MB per image, 4 MB per `run.json` and 500 MB for `run.json` and PNGs together (the same as before 1.1.0); 2 MB per styles sidecar, 256 KB per `changes.json` and 512 MB for all sidecars together, a budget of their own; counted while unpacking, not taken from the archive's headers. Every `run.json` is validated strictly (schema and version, run id, routes, viewports, statuses, numbers; no control or bidi characters in any string); file names are re-derived from each snapshot's route and viewport rather than trusted; every referenced image must be a real PNG (at most 16384 x 65536 pixels) whose SHA-256 matches the manifest, and the compared baseline's hash must be present. If any run in the input fails a check, nothing is imported.
- **Styles sidecars and `changes.json` (since 1.1.0):** they come along with the run, byte for byte, into `runs/<id>/` next to their screenshots (`<name>.styles.json` and `<name>.changes.json`; `baselines/<name>.styles.json` for the compared baseline copy). The dashboard finds them there by name, and approving an imported snapshot promotes its sidecar to your `baselines/` just like a local run. While unpacking they are only hashed. A sidecar is looked at only when its `run.json` lists it: its name is re-derived from the route and viewport (`run.json` can't point anywhere else), and its SHA-256 must match `styles_sha256`, `baseline_styles_sha256` or `changes_sha256`. Only then is it read, one file at a time: its raw JSON may be at most 64 levels deep, with at most 64 keys per object and 300,000 values in all (what visual-ci writes is far below that), so no file can be expensive to check; it must be UTF-8 JSON that its validator accepts (`changes.json` in reader mode, which ignores keys it does not know, so a later 1.x can add fields; such keys are kept in the file but never shown); no string or key anywhere in it may hold a control or bidi character; and a styles sidecar's `png_sha256` must be the hash of its own screenshot (or of the compared baseline). A listed sidecar over its size limit gives `413`; anything else wrong with a listed one gives `422`; either way nothing is imported. Sidecars that no `run.json` lists (for example left behind by an earlier run with the same run id, or outside every run folder) are ignored like stray PNGs, whatever their size or content: never read, never imported, and `visual-ci import` prints *"N sidecar files not listed in any run.json were ignored"* (the dashboard writes it to its log). Runs from 1.0.0 (no sidecar fields) and runs made with `explain` off (fields `null`, no files) import exactly as before.
- **Dashboard upload limits:** the zip may be at most **200 MB** (`VISUAL_IMPORT_MAX_UPLOAD_BYTES`; the page refuses a bigger file before sending it, and the server stops reading once the limit is passed). **One import at a time:** a second upload while one is running is refused with `503` and `Retry-After` (not queued); try again when the first has finished. **Idle timeout:** an upload that sends nothing for 30 s (`VISUAL_IMPORT_IDLE_TIMEOUT_MS`) is disconnected and its temp file removed, so a stalled client can't hold the one-import slot. **Disk guard:** an upload is refused with `507` when the storage folder's disk, or the disk of `runs/` (where the archive is unpacked, if it is a different one), has less than max(2 x the upload limit, 1 GB) free (skipped where the platform can't tell). Server-side failures answer `500` with only an error code; the details are in the dashboard's log. The command-line import has none of these limits besides the archive checks above.
- **Who can import:** anyone who can reach the dashboard can import runs, the same trust level as approving baselines (there is no login). Keep the default `HOST=127.0.0.1` unless you are on a trusted network; uploads get the same cross-site (CSRF) and DNS-rebinding protection as approvals (see *Cross-site protection* above).
- **The server stays responsive while importing:** each file's SHA-256 and PNG header are computed while it is unpacked, so validation never reads whole files synchronously, and the dashboard keeps answering other requests during an import. Listed sidecars are read back asynchronously and checked one at a time after every `run.json` has passed, with a pause for other requests after each (a file at the limits takes well under 100 ms); unlisted ones are never parsed, so a small archive full of hostile sidecars costs no more than unpacking it.
- **Same code for both:** the work is done by `importRuns(source, { storageRoot, db, runId })` in `src/server/importRuns.js`, which reports failures with an HTTP-style `status` (`400` unreadable or unsafe input, `409` id taken, `413` too large, `422` no valid run or an invalid file in it).
- **Interrupted imports:** an upload is streamed to a hidden `.upload-*` file and the archive unpacked into a hidden `.import-*` folder in the storage root; both are removed afterwards whatever happens (also when the browser cancels the upload), and leftovers of a crashed process are cleaned up by the next import once they are an hour old. Hidden (dot-named) paths are never served under `/storage`.

### 7. Build the Static Demo (GitHub Pages)
Builds the read-only dashboard behind the [live demo](https://abhishek-k-33.github.io/Visual_Regression_Testing/) into `_site/` (git-ignored):

```bash
npm run demo:pages
# = node scripts/build-static-demo.js --out _site --base /Visual_Regression_Testing
```

It serves the bundled demo site, runs the real CLI five times in a throwaway temp storage folder (baseline, pass, an intentional redesign that gets approved, pass, and a regression left for review), then renders the dashboard, run and history pages (`history/<slug>/<viewport>.html` for every route and viewport) with the same templates in *static* mode: a demo banner is shown and Approve/Reject only update the page. Only the screenshots the pages show are copied; the build fails if the output would contain a database, `run.json`, Markdown summaries or a broken link. `--base` is the sub-path the site is served under (`/` for a domain root); `--repo-url` sets the banner's GitHub link. Your own `storage/` is never read or changed.

### 8. Set Up a Project (`visual-ci init`)

**Since 1.0.0.** Creates `visual.config.json` and a GitHub Actions workflow for your project. Run it in your repository's root folder (GitHub only reads workflows from the root `.github/workflows/`).

```text
visual-ci init [options]

  -u, --base-url <url>     URL of your app, http(s) (default: http://localhost:3000)
  --routes <list>          Comma-separated routes, each starting with / (default: /)
  --viewports <list>       Comma-separated name:WIDTHxHEIGHT viewports (default: desktop:1440x900,mobile:375x812)
  --workflow               Also write .github/workflows/visual.yml (the default)
  --no-workflow            Write only the config
  --start-command <cmd>    How the workflow starts your app, in the background (default: npm start)
  -y, --yes                Ask nothing: use the defaults for every value not given
                           (needed when stdin is not a terminal)
  -c, --config <path>      Where to write the config, relative to the working directory
                           (default: visual.config.json)
```

- **Questions or flags.** On a terminal (stdin and stdout both) it asks for every value not given as a flag; Enter keeps the `[default]`, and an invalid answer is asked again with the reason. If the workflow file already exists, it says so before the first question and the workflow question defaults to no. Ctrl+C or the end of input (Ctrl+D) exits with `2` and writes nothing. Otherwise (a script, CI, output redirected) it needs `--yes`; without it, it exits with `2` and lists the flags. `--start-command` without the workflow (`--no-workflow`, or answering no) exits with `2`. For example, where visual-ci is installed: `npx visual-ci init --yes --base-url http://localhost:8080 --routes /,/about --no-workflow`.
- **Checked before writing.** The base URL must be `http://` or `https://`, without spaces, a username or password (both files are committed), `?` or `#` (each route is appended to it). Routes start with `/`; viewports look like `desktop:1440x900`. Newlines, other control characters, lone surrogates and noncharacters are refused in every value, and `${{` (which GitHub would evaluate) in every value written to the workflow (base URL, start command, config path), before any question is asked. The config then goes through the same validation `test` uses (e.g. two routes that would write the same screenshot file) before anything is written.
- **Never overwrites.** If the config or the workflow already exists, it exits with `2`, names the file and writes nothing at all (there is no `--force`; move the file away, or pick another `--config`). The same goes for a folder on the way that is a file or a symbolic link to nothing (e.g. `.github is a file, not a folder`). Paths must stay inside the working directory, also through symbolic links. Files are created with `O_EXCL`, and if a write fails (a full disk), the files and folders created so far are removed again.
- **The workflow** runs on pull requests and on pushes to the default branch (origin's `HEAD`, from `git symbolic-ref refs/remotes/origin/HEAD`; `main` when that is unknown), with `contents: read` and `pull-requests: write` (for the [pull request comment](#pull-request-comment)) and one concurrent run per pull request (a newer push cancels the older run). It checks out with `persist-credentials: false`, sets up Node.js 22, installs the dependencies to match the lockfile (`npm ci` for `package-lock.json`; `corepack enable` and then `pnpm install --frozen-lockfile` or `yarn install --frozen-lockfile` for `pnpm-lock.yaml` or `yarn.lock`; `npm install` with a warning when there is a `package.json` but no lockfile; no install step, also with a warning, when there is neither), starts your app in the background with the start command (passed to `bash -c` through an environment variable, so quotes or a `#` in it can't change the step) and runs the action with `base-url` and `wait-on` set to the base URL (and `config` when it is not `visual.config.json`). The action is pinned to the major version of the visual-ci you ran: `@v0` for 0.x, `@v1` from 1.0.0 (a prerelease pins its exact tag, which never moves `@v1`).
- **Baselines.** The workflow's check fails until baselines are committed. Create them with the same Docker image CI uses, or fonts and anti-aliasing differ: run the workflow once with `update-baselines: true` and `upload-artifact: always` and commit the PNGs from the artifact, or render them locally in the image (see [Baselines in your repo](#baselines-in-your-repo)). `visual-ci test --update-baselines` on your machine gives you baselines for local checks.
- **`.gitignore`.** It prints the lines to add (`storage/runs/`, `storage/*.sqlite*`, `storage/.upload-*`, and the approval temp files in `storage/baselines/`), but never changes `.gitignore` itself.

### 9. What changed

**Since 1.1.0.** A failing snapshot says *what* changed, not only *where* pixels differ: "the heading's `color` went from `rgb(56, 189, 248)` to `rgb(244, 63, 94)`", "the button moved 8px down because the paragraph's `margin-bottom` went from `32px` to `48px`". It is built from two things visual-ci records: the diff image, and a *styles sidecar* (the computed CSS of every visible element) next to each screenshot and baseline. You find it in the dashboard's [What changed panel](#what-changed-panel), `changes.json`, the `--json` result, the terminal, the step summary and the pull request comment.

```text
    [FAIL] / @ desktop (1.98% mismatch > 1% threshold)
           h1: color rgb(56, 189, 248) -> rgb(244, 63, 94); moved 0,-8px (after div.card height 284.63px -> 300.63px)
           p: margin-bottom 32px -> 48px; moved 0,-8px (after div.card height 284.63px -> 300.63px)
           a.btn: background-color rgb(41, 151, 255) -> rgb(139, 92, 246), margin-left 0px -> 60px, +3 more; moved +14,+8px (after p margin-bottom 32px -> 48px)
```

#### Explanations (`<name>.changes.json`)

- **When.** With `explain` on (the default), for every `DIFF` snapshot, `visual-ci test` writes `runs/<id>/<name>.changes.json` next to the screenshot (e.g. `index-desktop.changes.json`), schema `visual-ci-changes` version `1`. Other statuses get none (and an older one left by a run with the same id is removed). `run.json` lists it in the optional `changes` and `changes_sha256` fields (`null` otherwise; still `version: 1`), the `--json` result summarises it in `snapshots[].explanation`, the terminal prints up to 3 lines under the `[FAIL]` line (on stderr with `--json -`), and `summary.md` (the step summary) and the pull request comment get a **What changed** column with the headline (only when at least one snapshot has one, so runs against baselines without sidecars keep the old table).
- **How.**
  1. *Regions:* the diff image's changed pixels (exactly the red ones; yellow anti-aliasing is ignored) are grouped on an 8px grid, groups closer than 24px are merged, and the 20 largest are kept (`regions_truncated` says when there were more). When the page height or width changed, the padded strip at the bottom or on the right is not a region: it is reported once as `page_height_change` or `page_width_change`.
  2. *Matching:* elements of the baseline and current pages are paired by selector (in order among duplicates), then by tag and content (own text, else image file name), then by the nearest box of the same tag (within 150px, at most 32 candidates per spot). An element inserted earlier that shifts the `:nth-of-type` of a positional selector is caught by content: when another item of the same kind (the same selector without the `:nth-of-type` indexes) now has the old content and is not in its own old place, the pair is made by content instead.
  3. *Classification:* every element whose box (before or after) touches a region is compared. `style`: computed properties that differ (only properties both sidecars recorded; an `<img>` file name counts as the pseudo-property `src`; a border colour is ignored when there is no border), `text`, `resized`, `moved` (same size, `dx`/`dy`), `added`, `removed`. Consequences are dropped: what only moved with its parent, a container that only moved or grew because something inside it changed its style or text or was added or removed (a child that only moved never hides its container's resize), inherited properties an ancestor changed the same way, and anything inside an added or removed element.
  4. *Causes* (for the entries shown): at the first level where a moved element moved relative to its parent, in this order: a centred container that grew by twice the move (it moves back by half), the element's own margin, the parent's padding or border, then earlier siblings (from just before the run of siblings that moved the same way, at most 64 back; absolutely positioned or fixed ones push nothing and are skipped) whose margin, padding, border, line height, font size, height or text changed by the same amount (±1px), or an added one of that height, and finally a parent that grew by twice the move (the element is centred in it). The cause is `{ selector, prop, from, to }` or `{ selector, kind: "text" | "added" }`.
  5. *Unexplained:* a region where no style changed gets `unexplained` entries with a `hint`: `image` (an `<img>`, `<svg>` or `<video>` with the same file name, or an unchanged `url()` background: the image content changed), `canvas`, `property-lists-differ` (the two sidecars record different properties, e.g. written by different visual-ci versions: the change may be in a property only one of them has) or `font-or-rendering`.
- **Status.** `explained`: every region has at least one entry that is not `unexplained`. `partial`: some do (also: no region, but the page height or width changed). `unexplained`: none do. `unavailable` (with `unavailable_reason`): `no-baseline-styles` (the baseline has no sidecar, e.g. it was captured before 1.1.0), `baseline-styles-mismatch` (its sidecar is invalid or describes another PNG), `no-current-styles` (the screenshot has none: collection failed or timed out). An unavailable document still lists the regions, with no entries. With `explain` off nothing is written at all.
- **Limits.** 20 regions, 10 entries per region (style and text first, then added, removed, resized, moved, unexplained; smaller elements first; the rest is counted in `more`), 15 properties per entry (the rest in `props_more`), 200 characters per string, 256 KB per file (when it would be larger, entries keep 5 properties, then entries and finally regions are dropped). With a truncated sidecar (`styles_truncated: true`), elements that may simply not have been recorded are never reported as added or removed, and a dropped text is not a text change. Shadow DOM, iframe contents and pseudo-elements are not seen (see the sidecar limits below), so their changes are `unexplained`.
- **Never changes the result.** Explaining runs after the comparison and cannot turn a pass into a failure or the reverse. If it fails (a bug, an unwritable file, or `explain.timeoutMs` passing), visual-ci prints a warning, writes no `changes.json` and reports `explanation: null`. The time limit is checked inside the work (every 256 steps), so a huge page stops close to it. Measured on a laptop: 2000 elements and 20 regions about 40 ms, 10000 elements that all moved about 110 ms, 10000 elements piled up at one spot about 150 ms; finding the regions takes about 70 to 260 ms for a 1280 x 20000 px diff image (it grows with the image); fitting a 3.3 MB document into 256 KB about 45 ms.
- **Privacy.** `changes.json` contains nothing that is not already in the two sidecars (selectors, computed values, up to 80 characters of text, image file names). "Off" means off: with `"explain": false` there are no sidecars and no `changes.json`, `explanation` is `null`, and the terminal, step summary and pull request comment show nothing about it. No sidecar is copied into the run folder either (not even a valid one of the baseline, since the run folder is uploaded as a CI artifact), and a new baseline or `--update-baselines` removes the baseline's old sidecar instead of promoting one.
- **Untrusted input.** Sidecars travel in CI artifacts and in the repository, so both are read with the same checks as everywhere else (regular file, size, schema, the PNG hash), and the result is checked with a strict validator (`validateChanges` in `src/shared/schemas.js`: unknown keys, control and invisible characters, lengths and counts, an entry without what its kind needs, and a status the entries contradict are refused) before it is written atomically. Readers validate with `{ strict: false }`, which ignores unknown keys at every level, so a later version 1 can add optional fields. Terminal lines escape control characters, and the Markdown tables show the headline as a code span.

Example (from the demo's regressed page; 2 of its 5 regions):

```json
{
  "schema": "visual-ci-changes",
  "version": 1,
  "status": "explained",
  "unavailable_reason": null,
  "image": { "width": 1280, "height": 800, "baseline_height": 800, "current_height": 800 },
  "page_height_change": null,
  "page_width_change": null,
  "regions": [
    {
      "id": 2,
      "box": [420, 285, 439, 31],
      "pixels": 3928,
      "more": 0,
      "changes": [
        {
          "kind": "style",
          "selector": "body > div.card > h1",
          "tag": "h1",
          "props": [{ "name": "color", "from": "rgb(56, 189, 248)", "to": "rgb(244, 63, 94)" }],
          "props_more": 0,
          "text": null,
          "box": { "from": [340, 286.69, 600, 37], "to": [340, 278.69, 600, 37] },
          "move": { "dx": 0, "dy": -8 },
          "cause": { "selector": "body > div.card", "prop": "height", "from": "284.63px", "to": "300.63px" },
          "hint": null
        }
      ]
    },
    {
      "id": 4,
      "box": [536, 428, 254, 53],
      "pixels": 11555,
      "more": 0,
      "changes": [
        {
          "kind": "style",
          "selector": "body > div.card > a.btn",
          "tag": "a",
          "props": [
            { "name": "background-color", "from": "rgb(41, 151, 255)", "to": "rgb(139, 92, 246)" },
            { "name": "margin-left", "from": "0px", "to": "60px" },
            { "name": "padding-right", "from": "28px", "to": "44px" },
            { "name": "padding-left", "from": "28px", "to": "44px" },
            { "name": "border-radius", "from": "8px", "to": "20px" }
          ],
          "props_more": 0,
          "text": null,
          "box": { "from": [536.16, 428.31, 207.67, 45], "to": [550.16, 436.31, 239.67, 45] },
          "move": { "dx": 14, "dy": 8 },
          "cause": { "selector": "body > div.card > p", "prop": "margin-bottom", "from": "32px", "to": "48px" },
          "hint": null
        }
      ]
    }
  ],
  "regions_truncated": false,
  "styles_truncated": false
}
```

Every entry has the same keys: `kind`, `selector` and `tag` (`null` only for an unexplained region with no recorded element), `props`, `props_more`, `text` (`{ from, to }`, either `null` when there is no text on that side), `box` (`{ from, to }` as `[x, y, width, height]` page pixels; `from` is `null` when added, `to` when removed), `move` (`{ dx, dy }`), `cause` and `hint` (unexplained entries only).

#### What changed panel

On the run page, every `DIFF` snapshot with a `changes.json` gets a **What changed** section under its comparison views:

- **The regions, numbered,** each with its changes in plain words: a style property `from → to` (each side gets a small colour swatch when that value is a plain `rgb()`/`rgba()` colour, so a change from `transparent` to `rgb(...)` shows one swatch), a text change, *Moved 14 px right, 8 px down, because `p`'s `margin-bottom` changed from `32px` to `48px`*, a resize, an added or removed element, or for an unexplained area a hint (an image, a canvas, a font or rendering difference). "+N more" when a region or an entry was cut short, and a line when the page got taller or wider.
- **Show on diff** opens the **Diff Highlight** view and highlights that region. Numbered boxes are drawn over the diff image for every region; they are placed in percent of the image, so they stay on their pixels when the image is scaled (any window width) and scroll with it in a tall screenshot. The highlighted one is outlined in purple, the others fade.
- **When it can't say:** *Style details unavailable* with the reason (for example, the baseline was captured before 1.1.0: re-capture it); the numbered regions and their boxes are still shown, each with *No details for this region*, so you still see where it changed. Or *No style or text difference found — likely an image, font or canvas change*. Snapshots without a `changes.json` (older runs, `explain` off) show nothing extra.
- **Keyboard:** <kbd>w</kbd> goes to the current snapshot's panel, <kbd>[</kbd> / <kbd>]</kbd> highlight the previous / next region on its diff (also when your layout needs AltGr or Alt for them; <kbd>,</kbd> / <kbd>.</kbd> do the same on any layout). Showing a region moves focus to that snapshot's diff view. <kbd>Esc</kbd>, pressed while focus is in that diff view or in the snapshot's What changed section, clears the highlight; when focus was in the diff view, it goes back to the region's **Show on diff** button (the one you pressed, or the region's own button after <kbd>[</kbd> / <kbd>]</kbd>). Elsewhere on the page <kbd>Esc</kbd> is left alone. With reduced motion turned on in your system, nothing pulses or scrolls smoothly.
- **Safe with untrusted runs.** The file is read the same careful way as everywhere else (regular file, at most 256 KB, `validateChanges` with unknown keys ignored: they stay in the file but are never shown, as the dashboard copies only the fields it knows); one that is refused (e.g. it has control or bidi characters) shows *Style details unavailable*. Selectors, values and texts are printed as escaped text, and only a colour rebuilt from its numbers ever reaches a `style` attribute. The dashboard finds the file from the snapshot's route and viewport next to its screenshot under `runs/` (also for runs recorded in Docker under `/app/storage`), never from a name stored in the database. The static demo renders the panel into its HTML (no JSON is published).

#### Styles sidecars (`<name>.styles.json`)

- **What is written.** Next to every screenshot, `visual-ci test` and `capture` write `<name>.styles.json` (e.g. `index-desktop.styles.json` next to `index-desktop.png`): for every visible element, its tag, a short selector, its box in page pixels, 40 computed CSS properties (layout, box model, colours, fonts) and its own text. Elements are recorded in document order, at most `explain.maxElements` of them, and a sidecar stays under 1 MB (texts are dropped first, from the end of the page, then elements; the file then says `"truncated": true`). Each sidecar records the SHA-256 of its screenshot, so it can never be paired with the wrong image. A screenshot whose file name is so long (over 243 bytes) that `.styles.json` would not fit has no sidecar.
- **Where.** `runs/<id>/<name>.styles.json` for the screenshot, `runs/<id>/baselines/<name>.styles.json` for the baseline it was compared with, and `baselines/<name>.styles.json` next to each approved baseline. A new baseline, `--update-baselines` and approving in the dashboard all move the sidecar together with its PNG; when the new screenshot has no sidecar, the old baseline sidecar is removed. `run.json` lists them in the optional `styles`, `styles_sha256`, `baseline_styles` and `baseline_styles_sha256` fields (still `version: 1`). `visual-ci import` and the dashboard upload of 1.1.0 bring the sidecars along and verify them (see [Review a CI Run Locally](#6-review-a-ci-run-locally-dashboard-upload-or-visual-ci-import)); older dashboards import these runs and simply ignore the sidecars.
- **Commit them with your baselines.** `git add storage/baselines` picks them up. Add `*.styles.json -diff linguist-generated` to `.gitattributes` to keep them out of text diffs and GitHub's language stats (this repository does). Baselines captured before 1.1.0 have no sidecar: comparing against them works as before, and "what changed" is just unavailable until they are captured again.
- **Privacy.** A sidecar stores page text: up to 80 characters of each element's own text. It also stores ids and class names (in the selectors) and file names: of `<img>` sources and of `url(...)` images in `background-image`, without the rest of the URL (no host, path, query string, fragment or `;` parameters such as `;jsessionid=`, so signed-URL tokens are not kept; `data:` URLs only as their media type, and other non-web URLs such as `javascript:`, `mailto:` or `blob:` only as their scheme). The text of `textarea`, `select` and `option` is never stored (input values never are); `contenteditable` text is, as it is page text. Elements matched by `maskSelectors` are left out completely, with everything inside them, and so is anything else lying entirely inside a masked area; an element whose own text is even partly under a masked area keeps no text (this also covers page text shown through a shadow-DOM mask's `<slot>`). Set `"explain": false` if your pages show data that must not end up in CI artifacts or in git: then no sidecar is written, none is copied into a run folder (also not an existing baseline's), and promoting a screenshot to a baseline removes the old baseline sidecar.
- **Untrusted pages.** The page's own scripts cannot interfere: collection runs in a separate JavaScript world of the browser (an *isolated world*, which shares the page's elements but none of its code), so a page that replaces built-in functions cannot hang it, hide masked elements from it or inflate its result. It never scrolls the page and has a deadline (`explain.timeoutMs`); the page stops collecting near the size limit, and what comes back is checked (8,388,608 characters at most) before it is read.
- **Importing into an older dashboard.** A run with sidecars has up to five files per snapshot, six for a failing one (its `changes.json`). A 1.0.0 dashboard or `visual-ci import` counts every file against its 2000-entry limit, so it can't import runs of more than about 330 to 400 snapshots made with sidecars, and its 1 MB `run.json` limit is too small for the largest runs (about 1.2 to 1.5 MB for 1000 snapshots). Update the dashboard to 1.1.0: it imports the sidecars too, and accepts as many files as one run of 1000 failing snapshots has (6001), and a `run.json` of up to 4 MB.
- **Limits.** Shadow DOM and iframe contents are not recorded (only the host or `<iframe>` element), nor are `::before`/`::after`. CSS masks are matched exactly, in the document and in open shadow roots; XPath masks in the document; masks in Playwright-only syntax (`text=`, `>>`, `:has-text()`...) only by their masked areas. Boxes are page coordinates: for a page that has scrolled itself, `position: fixed` elements are recorded at their viewport position plus the scroll offset, which is where the full-page screenshot draws them (tested against the PNG's pixels); `position: sticky` elements are recorded where they are on the loaded page. Collection happens before the screenshot and does not change it (the PNG is byte-identical with `explain` on or off); it adds about 0.1 seconds per screenshot for a page of 2000 elements.

---

## 🖥️ Web Review Dashboard

The dashboard provides a **Linear/Vercel-inspired developer interface**:

### Main Dashboard (`GET /`)
- **Three KPI Statistics Cards**:
  - **Total Runs**: Displays overall test executions with blue gradient and play icon.
  - **Passed / Approved**: Shows successful runs with emerald green gradient and check icon.
  - **Visual Regressions**: Highlights failing runs with coral red gradient and alert icon.
- **Import CI run**: button (and drop target for the whole page) that uploads a CI artifact zip; see [Review a CI Run Locally](#6-review-a-ci-run-locally-dashboard-upload-or-visual-ci-import). Not shown in the read-only static demo.
- **Real-Time Toolbar**: Client-side filter toggle buttons (`All`, `Passed`, `Approved`, `Regressions`) and quick search input.
- **Test Runs Table**: Displays status pills, cyan monospace Run IDs, Git context badges (`🌿 branch`, `#commit`; long branch names are truncated, full name on hover), snapshot counts per status (only the ones present: diff, rejected, new baseline, approved, match), creation times (UTC), and prominent **Inspect** buttons.
- **Pagination**: Minimal footer with item range indicator and navigation controls.

### Run Detail Studio (`GET /runs/:id`)
An unknown run id returns the error page with status `404`. For every route and viewport, three interactive visual tabs are available:
1. **Side-by-Side View**: Compares the baseline *as it was when the run happened* with the current execution in aligned frames. Each run keeps a copy of the baseline it compared against in `runs/<id>/baselines/`, so later approvals don't change what an old run shows. (Runs recorded before this was added show the current baseline instead.)
2. **Interactive Overlay Slider**: Draggable vertical divider (mouse, pen and touch via Pointer Events) to wipe between before and after images in real time. It is also a keyboard slider (see below).
3. **Diff Highlight View**: Full-resolution image canvas with differing pixels painted in bright neon red alongside exact mismatch percentages.
4. **One-Click Baseline Promotion**: Clicking **"Approve & Update Baseline"** copies the current screenshot over the baseline file on disk and transitions the status to `APPROVED`. If the baseline has changed since the run (e.g. a newer run was approved first), approval is refused with `409 Conflict` rather than silently reverting the newer baseline; re-run the tests and review the fresh result. Approving is still allowed when the baseline already equals the run's screenshot. Runs recorded before this check existed are not protected.
5. **Imported runs** (`visual-ci import`): marked **Imported** (with the import time in the header). For each snapshot awaiting review, the page checks whether your local baseline is still the one CI compared against; if not, it shows a notice and disables Approve (and Approve all pending), since approval would be refused with `409`.
6. **Approve all pending**: when a run has snapshots awaiting review (`DIFF` or `MISSING_BASELINE`), the run header shows **"Approve all pending (N)"**. After a confirmation it approves them all at once, **all or nothing**: every snapshot is checked first, and if any baseline has changed since the run, nothing is approved and the conflicting route/viewport pairs are listed. If a baseline changes while the batch is running, or copying a file or saving to the database fails part-way, every baseline already replaced is put back (old baselines are kept as hidden backups until the batch succeeds; if one can't be restored, the error says which and where its backup is). Approved and rejected snapshots are left as they are. In the static demo it is simulated like the single buttons.

**REST API** (writes need the `X-Requested-With` header, see *Cross-site protection* above):

| Method & path | Does |
| :--- | :--- |
| `GET /api/runs` | Lists runs with snapshot counts |
| `GET /api/runs/:id` | One run and its snapshots |
| `POST /api/snapshots/:id/approve` | Promotes one screenshot to the baseline (`409` if the baseline changed since the run) |
| `POST /api/snapshots/:id/reject` | Marks one snapshot rejected |
| `POST /api/imports` | Imports a CI artifact: the raw zip as the body (`Content-Type: application/zip`, `application/x-zip-compressed` or `application/octet-stream`, no multipart). `201 { success, runs: [{ id, url, status, snapshots, renamedFrom?, alreadyImported? }] }`, or `200` when every run was already imported; errors `{ success: false, error }` with `400`/`422` (unreadable or invalid artifact), `413` (over the upload limit or an archive limit), `415` (wrong content type), `503` + `Retry-After` (another import is running), `507` (low disk space), `500` (server-side failure; generic message, details in the log). An error sent before the whole body has arrived comes with `Connection: close`; the server then reads and drops the rest of the body (at most 4 MB more on the wire, for at most 5 s and never longer than the idle timeout) before closing, so a client still uploading can read the error instead of getting a connection reset. Example: `curl -X POST -H 'X-Requested-With: cli' -H 'Content-Type: application/zip' --data-binary @visual-regression-diffs.zip http://localhost:4000/api/imports` |
| `POST /api/runs/:id/approve-all` | Approves every pending snapshot of the run, all or nothing: `200 { success, approved: [ids], runStatus, snapshots }` (`approved: []` when nothing is pending), `409 { success: false, error, conflicts: [{ id, route, viewport }] }`, `404` for an unknown run |

Each snapshot card links to the **History** of its route and viewport (see below), and has an `id="snapshot-<id>"` anchor that the history page links to.

### Themes (light / dark)
- **How the theme is picked**: an inline script in `<head>` (before the stylesheet, so there is no flash of the wrong theme) sets `<html data-theme="light|dark">`. A choice you made with the toggle wins; otherwise it follows the system setting (`prefers-color-scheme`), and keeps following live system changes until you pick one. Without JavaScript the dashboard stays dark.
- **Toggle**: the sun/moon button in the navbar (`aria-pressed="true"` means dark is on). It stores your choice in `localStorage` under the key **`vrt-theme`** (`"light"` or `"dark"`); clear that key to go back to following the system. Other open tabs follow the change. Works the same in the static GitHub Pages demo, under its sub-path.
- **Colours** are custom properties: `:root` holds the dark palette, `:root[data-theme="light"]` overrides every colour token. Screenshots and diff images are never recoloured. `tests/theme-contrast.test.js` checks that the key text/background pairs (text on every surface, links, status pills, buttons, KPI cards, demo banner) meet WCAG AA (4.5:1 text, 3:1 large text and control borders) in both themes.

### Phones (680px and narrower)
- The runs table and the history table become stacked cards with a label per field; long run ids and branch names are cut with an ellipsis.
- Filter tabs form a 2x2 grid and the search box takes the full width.
- On run pages, Approve / Reject (and Approve all pending) stack full width with tap targets at least 44px tall, baseline and current screenshots stack, and the slider handle is bigger (dragging it no longer scrolls the page).
- `tests/responsive-theme.test.js` checks in headless Chromium that the dashboard, a run with diffs, a history page and the error page never scroll sideways at 360px and 375px in either theme, including inside their tables (which become cards on phones). On tablets (681–1200px) wide tables may scroll inside their own box, but the page itself never does.

### Route History (`GET /history/:slug/:viewport`)
How one route has looked at one viewport over time, e.g. `/history/index/desktop` for `/` on desktop. The slug is the same one the route's baseline file uses (`index-desktop.png`), so route spellings that share a baseline (such as `/a/b` and `/a_b`) share a history. Viewport names must match `[A-Za-z0-9_-]{1,64}`; unknown or invalid ones return a `404` page.
- **Header**: route, viewport and a link to the current shared baseline image (when one exists).
- **Sparkline**: server-rendered inline SVG of the mismatch percentage, oldest to newest, with min / max / latest (also in its `aria-label`). No chart library.
- **One row per run** (latest 100, newest first; a card per run on phones, thumbnail on top): link to that run's snapshot card, time (UTC), branch and commit, status pill, mismatch %, and a lazy-loaded thumbnail of the screenshot.
- **Baseline changed marker**: shown on a run that was compared against a different baseline than the run before it (e.g. the first run after an approval), and as a dashed line on the sparkline. Runs recorded before baseline hashes existed are not marked.

### Accessibility & Keyboard Shortcuts
The dashboard can be used with the keyboard alone and with a screen reader:
- **Skip link**: the first <kbd>Tab</kbd> on every page shows *Skip to main content*, which jumps to the page's `<main id="main">` landmark. Every focusable element shows a visible focus ring (`:focus-visible`).
- **Comparison tabs** follow the WAI-ARIA tabs pattern: only the selected tab is in the Tab order; <kbd>←</kbd>/<kbd>→</kbd> move between tabs (wrapping), <kbd>Home</kbd>/<kbd>End</kbd> jump to the first/last, and the inactive panels are `hidden`.
- **Comparison slider** is a `role="slider"` named after the route and viewport, with values like *40% current, 60% baseline*: <kbd>←</kbd>/<kbd>→</kbd> (and <kbd>↓</kbd>/<kbd>↑</kbd>) ±5, <kbd>Page Down</kbd>/<kbd>Page Up</kbd> ±20, <kbd>Home</kbd> 0, <kbd>End</kbd> 100.
- **Screen readers**: screenshots have alt text naming the route, viewport and image (baseline, current or diff); decorative icons are hidden; dashboard filters are `aria-pressed` toggle buttons and the search box has a label. Approve/reject results are announced through a polite live region; errors appear next to the snapshot (or the run header) in a `role="alert"` region instead of a blocking `alert()`. Screenshot frames that scroll (tall pages) can be focused and scrolled from the keyboard.

**Run page shortcuts** (press <kbd>?</kbd> or the *Press ? for keyboard shortcuts* button in the run header for the help dialog):

| Key | Does |
| :--- | :--- |
| <kbd>j</kbd> / <kbd>k</kbd> | Next / previous snapshot card. The first <kbd>j</kbd> goes to the first card still awaiting review; after that every card in page order. The current card is outlined and focused. |
| <kbd>a</kbd> | Approve the current snapshot (same as its **Approve & Update Baseline** button) |
| <kbd>r</kbd> | Reject the current snapshot (same as its **Reject** button, including the confirmation) |
| <kbd>1</kbd> <kbd>2</kbd> <kbd>3</kbd> | Side-by-side, slider or diff view of the current snapshot |
| <kbd>w</kbd> | Go to the current snapshot's [What changed](#what-changed-panel) section |
| <kbd>[</kbd> / <kbd>]</kbd> | Previous / next changed region, highlighted on the current snapshot's diff (wraps around; also typed with AltGr or Alt) |
| <kbd>,</kbd> / <kbd>.</kbd> | The same as <kbd>[</kbd> / <kbd>]</kbd>, on any keyboard layout |
| <kbd>Esc</kbd> | Clear the highlighted region, when focus is in its diff view or What changed section; focus returns to its **Show on diff** button (works even with single-key shortcuts off) |
| <kbd>?</kbd> | Open the shortcuts help; <kbd>Esc</kbd> closes it |

Clicking or tabbing into a card also makes it the current one. Shortcuts are ignored while you type in a field, with <kbd>Ctrl</kbd>/<kbd>Alt</kbd>/<kbd>Cmd</kbd> held (except <kbd>[</kbd> and <kbd>]</kbd> typed with AltGr or Alt), on key repeat and while a dialog is open. There is deliberately no shortcut for *Approve all pending*. Single-key shortcuts can conflict with screen readers and speech input (WCAG 2.1.4), so the help dialog has a switch to turn them off; the choice is saved in the browser's `localStorage` (if storage is blocked, the switch still works until reload). They work the same in the static demo, where approvals are simulated.

`tests/a11y-axe.test.js` runs [axe-core](https://github.com/dequelabs/axe-core) on the dashboard, a run page (also with the slider and the help dialog open), an imported run with stale-baseline notices, a history page and the error page, and fails on any *serious* or *critical* violation, with every rule enabled (including `color-contrast`) in both the dark and light themes.

---

## 🧩 Use it in your repo (GitHub Action)

The repository is also a GitHub Action (`action.yml`). It runs `visual-ci test` against an app your job has already started, inside this project's Docker image (the same fonts and rendering as your committed baselines), writes the step summary, and uploads the run's screenshots and diffs as an artifact you can import into the dashboard. On pull requests it keeps one comment with the result up to date (see [Pull request comment](#pull-request-comment)).

```yaml
      - uses: actions/checkout@v7
      - run: npm ci
      - run: npm start &                           # start your app in the background
      - uses: abhishek-k-33/Visual_Regression_Testing@v1
        with:
          base-url: http://127.0.0.1:3000
          wait-on: http://127.0.0.1:3000/
```

> **Which version:** `@v1` is the newest 1.x release (it moves with each 1.x release: 1.0.0, 1.0.1, 1.1.0, ...), so you get fixes and new features but no breaking changes. (`@v0` still points at the last 0.x release, 0.9.1.) A full commit SHA (`@<40-character sha>`) pins the action's own code; an exact tag (`abhishek-k-33/Visual_Regression_Testing@v1.0.0`) pins it as long as nobody moves the tag. Neither pins the Docker image the action pulls: a tag in the registry can be pointed at another image. That is why the action checks the image before it runs it (see below), and why `image: build` exists, which always builds the image from the pinned code instead. `@main` runs the newest, unreleased code.
>
> **Faster from a release:** used as `@v1` (or an exact tag), the action pulls the published image `ghcr.io/abhishek-k-33/visual-ci:<version>` instead of building it, which saves about 45 s per job. It takes the image only if (1) it was built from exactly the same files as the action (a source hash in the image's label), so `@main` or a commit after a release builds its own image, as does `uses: ./` in this repository, and (2) its **build provenance attestation** verifies: `gh attestation verify` must show that this repository's `release.yml` built it from the tag `v<version>`. It then pulls and runs that exact digest (`ghcr.io/abhishek-k-33/visual-ci@sha256:...`), so the image checked is the image run. If any check fails (or `gh` is missing), it builds, and a notice says why. `image: build` always builds.
>
> **Built images can render slightly differently.** The Dockerfile pins the Playwright base image (`mcr.microsoft.com/playwright:v1.64.1-noble`), but its font packages (`fonts-noto-color-emoji`, `fonts-liberation`, ...) are whatever Ubuntu's archive has on the day of the build. Their versions are not pinned on purpose: Ubuntu removes superseded versions from its update archive, so a pinned version would make the build fail later. So an image built today (the fallback, `image: build`, `uses: ./`) can differ by a few anti-aliased pixels from the published image of the same version. Create your baselines with the same image your checks use: the published image when the action uses it, or the same build (see [Baselines](#baselines-in-your-repo)).

Your repository needs a `visual.config.json` (routes, viewports, threshold; see *Configuration* above) and committed baselines in `storage/baselines/` (see [Baselines](#baselines-in-your-repo) below). `visual-ci init` writes both the config and a workflow like this one (see [Set Up a Project](#8-set-up-a-project-visual-ci-init)). A complete workflow:

```yaml
name: Visual regression
on: [pull_request]
permissions:
  contents: read            # the artifact upload needs no token permission
  pull-requests: write      # the pull request comment (with comment: false, contents: read is enough)
jobs:
  visual:
    runs-on: ubuntu-latest  # Linux only
    steps:
      - uses: actions/checkout@v7
        with:
          persist-credentials: false  # the workspace is mounted into the browser container
      - uses: actions/setup-node@v4
        with:
          node-version: 22
      - run: npm ci && npm run build
      - run: npm start > app.log 2>&1 &
      - id: visual
        uses: abhishek-k-33/Visual_Regression_Testing@v1
        with:
          base-url: http://127.0.0.1:3000
          wait-on: http://127.0.0.1:3000/
      - if: always()
        run: echo "visual-ci: $STATUS, $CHANGED changed, artifact $URL"
        env:
          STATUS: ${{ steps.visual.outputs.status }}
          CHANGED: ${{ steps.visual.outputs.changed }}
          URL: ${{ steps.visual.outputs.artifact-url }}
```

### Inputs

| Input | Default | Description |
| :--- | :--- | :--- |
| `base-url` | *(required)* | URL of the app to test (`http://` or `https://`). Overrides `baseUrl` in the config. If it contains credentials or a token, pass it from a secret (`${{ secrets.PREVIEW_URL }}`): see below. |
| `config` | `visual.config.json` | Config file, relative to `working-directory` and inside it (no `..`). |
| `working-directory` | `.` | Folder (relative to the repository root, no `..`) to run in. Holds the config, and `storage/` unless the config sets `storageDir`. |
| `strict` | `true` | `true`: a route with no baseline fails the check (`MISSING_BASELINE`). `false`: it gets a new baseline from this run. |
| `update-baselines` | `false` | `true`: replace every baseline with this run's screenshots; the check passes. See [Baselines](#baselines-in-your-repo). |
| `run-id` | `gh-<run_id>-<run_attempt>` | Run id: letters, digits, `-` and `_`, at most 128. Set a different one for each use when the action runs more than once in a job. |
| `wait-on` | *(none)* | `http(s)` URL to poll (every second, 5 s per try) until it answers with a 2xx/3xx status, before testing. |
| `wait-timeout` | `60` | Seconds to wait for `wait-on` before failing (whole number). |
| `artifact-name` | `visual-regression-diffs` | Artifact name. Must be **unique within the workflow run**, or the upload (and the job) fails, even on a pass: in a matrix, or when the action runs more than once in a job, give each use its own name (e.g. `visual-diffs-${{ matrix.os }}`) and `run-id`. |
| `upload-artifact` | `on-failure` | When to upload the run folder: `on-failure`, `always` or `never` (see below). An empty folder is never uploaded. |
| `retention-days` | *(repository default)* | Days to keep the artifact, 1-90. |
| `image` | *(published or built)* | `build`: always build the action's own `Dockerfile`. An image reference: `docker pull` it and use it (it must contain this tool at `/app`, at the same version as the action; if it can't be pulled, the step fails). Empty: use the published `ghcr.io/abhishek-k-33/visual-ci:<version>` when it was built from the same files as the action and its attestation verifies, and otherwise (and always with `uses: ./`) build (see *What it does*). |
| `comment` | `true` | `true`: on `pull_request` events (only those), keep one comment with the result on the pull request (needs `pull-requests: write`, see [Pull request comment](#pull-request-comment)). `false`: never comment. |
| `comment-id` | `default` | Which comment this use of the action owns: letters, digits, `.`, `_` and `-`, at most 64. Give each use its own (e.g. `${{ matrix.browser }}`) for one comment per use; uses with the same id overwrite each other's comment. |
| `github-token` | `${{ github.token }}` | Token for the comment. Keep the default: the comment is then written by `github-actions[bot]`, and only comments by `github-actions[bot]` are ever updated. With a personal access token or a GitHub App token (another author) every run adds a new comment (see below). An empty or unavailable token makes the comment step fail before it starts: a warning, the result is unchanged. |

Inputs are validated before anything runs (booleans must be exactly `true` or `false`, the run id and `comment-id` must match their rules, numbers must be whole numbers); an invalid input fails the job with an error naming the input. The action's own messages don't repeat input values, and inputs reach its shell scripts only through environment variables, so a value can't inject commands. `github-token` only goes to the comment step (`actions/github-script`): never to a shell step or the browser container. The image step uses the job's own token (`github.token`) for one thing, `gh attestation verify` of the published image, before the browser container exists; the container never gets a token.

**Secrets in inputs:** the runner itself prints every step's `with:` and `env:` values in the job log (e.g. `INPUT_BASE_URL`). A `base-url` with a password or token in it is shown there in clear unless it comes from `secrets.` (GitHub masks secret values in logs), so put such a URL in a repository secret. The JSON result and the CLI output remove credentials themselves.

### Outputs

| Output | Description |
| :--- | :--- |
| `status` | `passed`, `failed` (visual differences, or a missing baseline in strict mode) or `error`. Always set, also when the runner check or the input validation failed (then `error`). |
| `exit-code` | `0` passed, `1` visual differences, `2` error. The action (and so the job) fails unless it is `0`. Always set, like `status`. |
| `total` | Snapshots (routes x viewports) checked. |
| `changed` | Snapshots with differences above the threshold. |
| `new-baselines` | Baselines created or replaced by this run. |
| `run-id` | The run id used. |
| `report-path` | The JSON result ([schema `visual-ci-result` v1](#json-result---json)) on the runner, in `$RUNNER_TEMP/visual-ci/`. Empty if none was written. |
| `summary-path` | The run's Markdown summary on the runner. Empty if none was written. |
| `run-dir` | The run folder (screenshots, diffs, `run.json`) on the runner. Empty if it does not exist. |
| `artifact-name` | Name of the uploaded artifact; empty unless the upload succeeded. |
| `artifact-id` | ID of the uploaded artifact; empty unless the upload succeeded. |
| `artifact-url` | Download URL of the uploaded artifact; empty unless the upload succeeded. |
| `comment-url` | URL of the pull request comment this run created or updated; empty otherwise. |
| `comment-action` | `created`, `updated`, `skipped` (a passing run with no earlier comment, a pull request from a fork, an invalid `comment-id`) or `failed` (a warning says why, e.g. a missing permission). Empty when the comment step did not run (`comment: false`, or not a `pull_request` event) or `actions/github-script` could not start it (e.g. an empty `github-token`). |

All paths are absolute paths on the runner. The outputs are set even when the job fails, so later steps with `if: always()` can use them: `status` and `exit-code` always; the others once the inputs were valid (they are empty when visual-ci never produced a result). A missing or unreadable JSON result is reported as `status: error` with an error annotation, never as a pass. The three `artifact-*` outputs come from the upload's own result, so they are empty whenever no artifact exists.

### What it does

1. Fails unless the runner is Linux, then validates the inputs.
2. Gets the image. With `image` set: pulls it. Used from the workspace (`uses: ./`, the action folder is inside `$GITHUB_WORKSPACE`): always builds it from the action's own `Dockerfile` (`docker build -t visual-ci-action:local "$GITHUB_ACTION_PATH"`), since that is the code under test and a published image of the same version would hold older code. With `image: build`: always builds. Used from GitHub (`uses: abhishek-k-33/Visual_Regression_Testing@v1`): looks up `ghcr.io/abhishek-k-33/visual-ci:<version from the action's package.json>` in the registry without pulling it (`scripts/image-info.sh`: `docker buildx imagetools inspect`, which gives its digest and then that digest's labels). It uses that digest only if its `io.github.abhishek-k-33.visual-ci.source-sha256` label equals the hash of the action's own image files (`scripts/image-source-hash.sh`) and `gh attestation verify oci://ghcr.io/abhishek-k-33/visual-ci@<digest> --repo abhishek-k-33/Visual_Regression_Testing --signer-workflow abhishek-k-33/Visual_Regression_Testing/.github/workflows/release.yml --source-ref refs/tags/v<version>` succeeds; then it pulls that digest (with a 10-minute timeout) and runs it by digest. Otherwise (no image for that version yet, a private package, another commit such as `@main`, a failed verification, no `gh`) it says why in a notice and builds. This comes first, so your app has the build time to start. Before that it copies the action's own scripts (`src/ci`, `src/shared`, `package.json`) read-only to `$RUNNER_TEMP/visual-ci-scripts`, which is never mounted into the container. The result and comment steps, which hold the token, load their code from that copy, so a page that compromised the browser can't change it even when the action folder is your workspace (`uses: ./`).
3. If `wait-on` is set, polls it with `curl` until it answers or `wait-timeout` passes.
4. Runs `node /app/src/cli/index.js test --json ... --strict|--no-strict` in it with `docker run --rm --network host --user "$(id -u):$(id -g)" -e HOME=/tmp -e CI=true`, the workspace mounted at `/github/workspace` (working directory `/github/workspace/<working-directory>`), the action's own folder `$RUNNER_TEMP/visual-ci` at `/visual-ci-temp` (for the JSON result) and the step summary file. Nothing else of `$RUNNER_TEMP` is mounted: it holds the runner's command files (`GITHUB_ENV`, `GITHUB_PATH`, ...) and the event payload, which a page compromising the browser could otherwise rewrite. `--network host` lets the container reach your app on `localhost`; `--user` keeps every file it writes owned by the runner user (no root-owned `storage/`). The branch and commit come from `GITHUB_HEAD_REF`/`GITHUB_REF_NAME` and `GITHUB_SHA`.
5. Reads the JSON result (`actions/github-script`, `src/ci/actionReport.js`) and sets the outputs. The CLI records paths relative to its working directory, so `storage/runs/<id>` becomes `$GITHUB_WORKSPACE/<working-directory>/storage/runs/<id>`; a container path under `/github/workspace` or `/visual-ci-temp` is mapped to `$GITHUB_WORKSPACE` or `$RUNNER_TEMP/visual-ci`, and anything else has no runner path (empty output). If the token can list the run's artifacts (`actions: read`), it also warns when `artifact-name` is already taken in this run.
6. Uploads the run folder with `actions/upload-artifact`.
7. Sets `status`, `exit-code` and `artifact-name` (also when an earlier step failed).
8. On a pull request, creates or updates the [pull request comment](#pull-request-comment) (`actions/github-script`, `src/ci/prComment.js`).
9. Ends with the CLI's exit code: the job passes on `0` and fails on `1` or `2` (or when no result was recorded, or the upload failed). The comment never changes this.

**Artifact upload (`upload-artifact`):**

- `on-failure` (default): uploaded when the exit code is `1` or `2`, i.e. visual differences, a missing baseline in strict mode, or an error after at least one screenshot was taken. Nothing is uploaded on a pass.
- `always`: uploaded whatever the result, including a pass.
- `never`: never uploaded.

In every mode only the folder of **this** run is uploaded (`<storage>/runs/<run-id>`), and only if the result names it, it really lies inside the workspace (also once symlinks are resolved), it contains no symlinks, and it holds at least one file. Never the whole `storage/`. When the run stopped before its first screenshot (invalid config, image build failed, the first page could not load) there is nothing to upload, and the `artifact-*` outputs stay empty.

**Which artifacts can be imported:** a run that finished comparing (exit `0` or `1`) has `run.json` at the root of the zip, so the downloaded artifact imports as is: `npx -y visual-regression-ci@1.0.0 import visual-regression-diffs.zip` (or `node src/cli/index.js import ...` from a checkout) or **Import CI run** in the dashboard (see [Review a CI Run Locally](#6-review-a-ci-run-locally-dashboard-upload-or-visual-ci-import)). An artifact from an **error run (exit `2`)** holds only the raw screenshots taken before the error, for debugging: it has no `run.json` and is **not importable** (the import refuses partial runs on purpose).

### Pull request comment

On `pull_request` events the action keeps **one comment** on the pull request with the latest result. It is created the first time a run does not pass, and every later run updates the same comment, also once everything passes again ("All N snapshots match the baselines"). A pull request that passes from the start gets no comment. For example:

> ### ❌ Visual CI found visual changes
>
> 4 snapshots: 1 changed, 1 missing baseline, 2 passed.
>
> | Status | Route | Viewport | Mismatch |
> | :--- | :--- | :--- | ---: |
> | 🔴 Changed | `/` | `mobile` | 7.04% |
> | 🟠 Missing baseline | `/docs` | `desktop` | — |
>
> **Details:** [Workflow run and step summary](#pull-request-comment) · [Artifact `visual-regression-diffs`](#pull-request-comment)
>
> Review it in your local dashboard:
>
> ```sh
> gh run download 4242 -R owner/repo -n 'visual-regression-diffs' -D vrt-4242 && npx -y visual-regression-ci@1.0.0 import vrt-4242
> ```
>
> <sub>visual-ci · commit `0637412` · updated 2026-11-26 10:41 UTC</sub>

- **What it shows:** the status with its counts (passed, changed, missing baseline, new baselines), or the error's code and message; a table of the changed snapshots only (`DIFF` and `MISSING_BASELINE`: route, viewport, mismatch rounded to 0.01%), at most 50 rows, then "…and N more"; links to the workflow run and the artifact; the pull request's head commit (not the merge commit `GITHUB_SHA`) and the time (UTC). The comment stays under 60,000 bytes of UTF-8 (GitHub's limit is 65,536 characters): table rows are dropped first, the headline always stays. If the artifact upload failed (which fails the job even when every snapshot matched), the comment says so instead of "passed".
- **Import snippet:** shown only when the artifact can be imported (exit `0` or `1`, and an artifact was uploaded). For an error run it says the artifact holds debugging screenshots only. It runs `npx -y visual-regression-ci@<version>` with the version of the action that made the run (read from the action's own `package.json`), so the import uses the same visual-ci that wrote the result, wherever it is installed or not.
- **Only `pull_request` events.** `pull_request_target` is not supported: the comment would name the pull request's head commit, while such a job usually tests the base branch.
- **Permissions:** the job needs `pull-requests: write` (and `contents: read` for the checkout):
  ```yaml
  jobs:
    visual:
      permissions:
        contents: read
        pull-requests: write
  ```
  Without it (or on Dependabot pull requests, whose token is read-only) the comment step warns with GitHub's answer and the probable fix (*"give the job permissions: pull-requests: write"*; a locked conversation also answers 403), and the job's result is unchanged. A comment problem of any kind is only ever a warning: it never changes `status`, `exit-code` or whether the job passes.
- **Pull requests from forks:** no comment. The token of a `pull_request` run from a fork is read-only, so the action skips the comment with a notice; the results are in the step summary and the artifact. Commenting on fork pull requests from a separate `workflow_run` workflow is a planned follow-up.
- **Safe with untrusted text:** routes, viewports and error messages are shown as code spans (`mdCode` in `src/shared/text.js`): control and bidi characters are escaped, the backtick fence is longer than any backtick run, and `|` is escaped in tables. So a route can't mention people, add links, images or HTML, or break the table. The step summary uses the same escaping.
- **Which comment is updated:** the oldest one whose first line is the hidden marker `<!-- visual-ci:sticky id=<comment-id> -->` **and** that was written by `github-actions[bot]` (a `Bot` account). A person who pastes the marker into their own comment never gets it overwritten. With a personal access token or a GitHub App token in `github-token` the comment has another author, so it is never recognised again and each run adds a new comment: keep the default token.
- **Duplicates:** two runs that overlap (two quick pushes, or matrix legs sharing a `comment-id`) can each create a comment. The next run keeps the oldest and edits the others to a short *"Superseded by the current visual-ci comment"* link, so no stale result lingers. To avoid overlaps, cancel older runs of the same pull request:
  ```yaml
  concurrency:
    group: visual-${{ github.workflow }}-${{ github.event.pull_request.number || github.ref }}
    cancel-in-progress: true
  ```
- **Matrix builds:** give each leg its own `comment-id` (and its own `artifact-name` and `run-id`), so each keeps a separate comment instead of overwriting the others:
  ```yaml
  strategy:
    matrix:
      app: [web, admin]
  steps:
    - uses: abhishek-k-33/Visual_Regression_Testing@v1
      with:
        base-url: http://127.0.0.1:3000
        working-directory: apps/${{ matrix.app }}
        comment-id: ${{ matrix.app }}
        artifact-name: visual-diffs-${{ matrix.app }}
        run-id: ${{ matrix.app }}-${{ github.run_id }}
  ```
- **Turn it off** with `comment: false` (then `contents: read` is all the job needs).

### Baselines in your repo

Baselines are PNGs in `<working-directory>/storage/baselines/` (or your `storageDir`), committed to git. They must be rendered by **the same Docker image** the action uses, or fonts and anti-aliasing will differ. Two ways to create or update them:

- **Locally, with the image:** pull the published image of the version your workflow uses (or build it from this repository: `docker build -t visual-ci https://github.com/abhishek-k-33/Visual_Regression_Testing.git#v1.0.0`) and run it against your app from your project folder:
  ```bash
  docker pull ghcr.io/abhishek-k-33/visual-ci:1.0.0
  docker run --rm --network host --user "$(id -u):$(id -g)" -e HOME=/tmp \
    -v "$PWD:/work" -w /work ghcr.io/abhishek-k-33/visual-ci:1.0.0 \
    node /app/src/cli/index.js test --update-baselines -u http://127.0.0.1:3000
  git add storage/baselines && git commit -m "test: update visual baselines"
  ```
  (With Docker Desktop on macOS or Windows, drop `--network host` and use `-u http://host.docker.internal:3000`.)
- **From CI:** run the action once with `update-baselines: true` and `upload-artifact: always` (for example from a `workflow_dispatch` workflow). Download the artifact: its `<route>-<viewport>.png` screenshots are the new baselines. Copy them into `storage/baselines/` and commit them, or `visual-ci import` the zip first to look at them in the dashboard. (A later step in the same job can also commit `storage/baselines/` itself, which needs `contents: write`.)

With the default `strict: true`, a route without a baseline fails the check instead of quietly creating one.

### Limitations

- **Linux runners only** (`ubuntu-*` or a self-hosted Linux runner with Docker): it needs `docker run --network host`, which macOS and Windows runners don't have. The Docker daemon must run containers as the `--user` it is given (rootful Docker, as on GitHub's runners).
- **Your app must already be running**, started in an earlier step and reachable from the runner (e.g. `http://127.0.0.1:<port>`; a `services:` container with a published port works too). Use `wait-on` so the check doesn't start before it is up.
- **No pull request comment for pull requests from forks** (their token is read-only); the step summary and the artifact still have the results. The action needs `contents: read`, plus `pull-requests: write` for the comment.
- The image is built in every job (a minute or two) unless you pass `image`.
- `VISUAL_STORAGE_DIR` from the job's environment is not passed into the container: set `storageDir` in the config instead.
- The container can read and write the whole workspace (it needs the config and `storage/`). Check out with `persist-credentials: false`, so no git token is left in `.git/config`.

The failure paths are proven on a real runner by `.github/workflows/action-selftest.yml` (on demand, and on pull requests that touch the action): a run against a changed page must fail with exit code `1`, upload an artifact that `visual-ci import` accepts, and a run against an unreachable app must fail with `2` and upload nothing; on pull requests from this repository a run against a changed page must also create or update its comment.

---

## 🚀 GitHub Actions CI Pipeline

The project includes pre-configured automation for GitHub Actions (`.github/workflows/visual-ci.yml`):

- **Automatic PR & Push Testing**: Runs the Vitest suite and the visual regression checks whenever a PR or commit is pushed to `main`.
- **Tests a real target**: Serves the bundled demo site and captures it, rather than an external website that can change underneath the tests.
- **Committed baselines**: Baselines come from the git checkout, so every commit is compared against the baselines approved for it.
- **Dogfoods the action**: the `visual-tests` job starts the demo site and runs this repository's own action (`uses: ./`, see [Use it in your repo](#-use-it-in-your-repo-github-action)), which builds the project's Docker image and runs the tests inside it, so the rendering matches the baselines. The job has `pull-requests: write` (and `contents: read`), so this repository's own pull requests get the result comment.
- **Strict mode**: A missing baseline fails the job instead of silently passing.
- **Action self-test** (`.github/workflows/action-selftest.yml`, on demand and on pull requests that touch the action, the CLI or the image): serves the demo site's `regressed` variant and requires the action to fail with exit code `1`, upload an artifact and have that artifact import with `visual-ci import` (downloaded with `gh run download`, retried with backoff because a just-uploaded artifact is not always found at once within the same run; the job has `actions: read` for that); then points the action at an unreachable port and requires exit code `2` and no artifact. Neither job can change the committed baselines or comment on the pull request (`comment: false`, and a read-only token). A third job, `comment` (pull requests from this repository only, with `pull-requests: write`), runs the `regressed` variant with `comment-id: selftest` and requires `comment-action` to be `created` or `updated` and `comment-url` to be an `https` link: live proof that the comment is written, so such pull requests carry one sticky comment headed *Visual CI found visual changes (`selftest`)*.
- **Rich Markdown Step Summaries**: Generates a formatted table of every tested route, viewport, mismatch percentage, and pass/fail badge directly in the GitHub Actions run summary (`GITHUB_STEP_SUMMARY`).
- **Diff Artifact Downloads**: On any visual regression failure (or error), the run's folder (`storage/runs/<run-id>/`) is uploaded as a workflow artifact (`visual-regression-diffs`, kept 7 days) for quick inspection. The run folder includes `run.json`, a machine-readable record of the run (status, git info, and per snapshot: route, viewport, status, mismatch, file names and the compared baseline's hash), so a CI run can be re-created without its database: `visual-ci import visual-regression-diffs.zip` loads it into your local dashboard (see [Review a CI Run Locally](#6-review-a-ci-run-locally-dashboard-upload-or-visual-ci-import)).

### Releases (`.github/workflows/release.yml`)

Pushing a version tag (`v0.9.1`, `v1.0.0-rc.1`) releases that version; [RELEASING.md](RELEASING.md) is the step-by-step checklist. The jobs:

```text
verify ──┬── npm ────┬── release
         └── image ──┘
```

- **verify** (`contents: read`): the tag must be exactly `v` + the `package.json` version (else it fails and says how to fix it) and its commit must be on `main`; it works out whether this is the newest release (of all, and of its major version) from the repository's `vX.Y.Z` tags; then `npm ci`, Playwright Chromium, the whole test suite and `scripts/check-package.js`.
- **npm** (`contents: read`, `id-token: write`): publishes `visual-regression-ci@<version>` with npm **trusted publishing**: npm accepts a short-lived OIDC token from this workflow, so no npm token exists anywhere (Node 24, npm 11.5.1 or newer, provenance added automatically). It installs no dependencies, skips a version that is already on npm (0.9.0 was published by hand), and publishes prereleases under the dist-tag `next`.
- **image** (`contents: read`, `packages: write`, `id-token: write`, `attestations: write`): builds the `Dockerfile` and pushes `ghcr.io/abhishek-k-33/visual-ci:<version>`, with OCI labels (`org.opencontainers.image.source` links the package to this repository) and the source-hash label the action checks. `:<major>` moves only to the newest full release of that major version and `:latest` only to the newest of all, so a re-run or a patch of an older line never moves them backwards. A version that is already published from the same files is not built again (a re-run); one published from other files is never overwritten (the job fails). It attests the pushed digest with `actions/attest-build-provenance` (build provenance signed for this run, also pushed to the registry), which the action verifies. Then it verifies that attestation itself, pulls the digest and checks its label and `--version`.
- **release** (`contents: write`): creates the GitHub release with generated notes (`--prerelease` for prereleases, `--latest=false` when a newer release exists; an existing release is left alone) and moves the major tag (`v0`, later `v1`) to the tag's commit through the REST API, again only for the newest full release of that major version.
- The npm and image jobs of a real release run in the GitHub environment `release`, which only `v*` tags may use; npm's trusted publisher names that environment (see [RELEASING.md](RELEASING.md)).

The concurrency group `release` runs one release at a time and never cancels one; dry runs queue in their own group (`release-dry-run`), so they can never push out a waiting real release. **Actions → Release → Run workflow** is a dry run by default (`dry-run: true`): every check and the image build run, but nothing is published, pushed or tagged. `tests/release.test.js` checks the workflow and runs its scripts against fake `npm` and `gh` commands.

### Live demo on GitHub Pages (`.github/workflows/pages.yml`)

- **Build**: on pushes and pull requests to `main` that touch `src/`, `scripts/`, the package files or the workflow, runs `scripts/build-static-demo.js` (see [Build the Static Demo](#7-build-the-static-demo-github-pages)) with the repository name as the base path, and uploads `_site` as the Pages artifact. On pull requests it only builds, so a change that breaks the demo fails the PR.
- **Deploy**: on `main` (or a manual run from `main`), deploys the artifact with `actions/deploy-pages` and smoke-tests that the dashboard and the `demo-05-regression` run page return `200`.
- **Setup**: the repository's Pages source must be set to *GitHub Actions* (Settings → Pages).

---

## 🧪 Testing & Verification

The project includes unit, integration, and deliverable verification suites:

```bash
# Run all 1541 Vitest unit, integration & browser tests
npm test

# Run Phase 1 Deliverable Verification (Capture & Masking)
node tests/verify-phase-1.js

# Run Phase 2 Deliverable Verification (Pixel Diffing & Layout Shifts)
node tests/verify-phase-2.js

# Run Phase 3 Deliverable Verification (Database, Dashboard & Approvals)
node tests/verify-phase-3.js

# Run Phase 4 Deliverable Verification (Docker & Cross-OS Environment)
node tests/verify-phase-4.js

# Run Phase 5 Deliverable Verification (GitHub Actions CI & Markdown Reports)
node tests/verify-phase-5.js
```

### Verification Results
```text
 ✓ tests/config.test.js (21 tests)
 ✓ tests/capture.test.js (8 tests)
 ✓ tests/compare.test.js (11 tests)
 ✓ tests/capture-integration.test.js (6 tests)
 ✓ tests/cli-strict.test.js (5 tests)
 ✓ tests/cli-json.test.js (26 tests)
 ✓ tests/result.test.js (26 tests)
 ✓ tests/shared-text.test.js (4 tests)
 ✓ tests/display.test.js (8 tests)
 ✓ tests/json-target.test.js (7 tests)
 ✓ tests/capture-errors.test.js (8 tests)
 ✓ tests/install-browsers.test.js (8 tests)
 ✓ tests/init.test.js (93 tests)
 ✓ tests/invocation.test.js (12 tests)
 ✓ tests/lazy-imports.test.js (14 tests)
 ✓ tests/package.test.js (19 tests)
 ✓ tests/demo-app.test.js (8 tests)
 ✓ tests/build-static-demo.test.js (16 tests)
 ✓ tests/db.test.js (19 tests)
 ✓ tests/docker.test.js (3 tests)
 ✓ tests/action.test.js (241 tests)
 ✓ tests/action-report.test.js (65 tests)
 ✓ tests/pr-comment.test.js (90 tests)
 ✓ tests/release.test.js (113 tests)
 ✓ tests/sync-readme-version.test.js (7 tests)
 ✓ tests/manifest.test.js (20 tests)
 ✓ tests/import.test.js (104 tests)
 ✓ tests/upload-import.test.js (35 tests)
 ✓ tests/import-ui.test.js (11 tests)
 ✓ tests/per-run-baselines.test.js (11 tests)
 ✓ tests/approve-all.test.js (21 tests)
 ✓ tests/approve-all-api.test.js (12 tests)
 ✓ tests/approve-styles.test.js (13 tests)
 ✓ tests/styles-sidecar.test.js (72 tests)
 ✓ tests/styles-capture.test.js (17 tests)
 ✓ tests/styles-baselines.test.js (18 tests)
 ✓ tests/explain.test.js (104 tests)
 ✓ tests/explain-wiring.test.js (22 tests)
 ✓ tests/explain-perf.test.js (11 tests)
 ✓ tests/explain-demo.test.js (4 tests)
 ✓ tests/styles-hardening.test.js (14 tests)
 ✓ tests/styles-hardening-unit.test.js (25 tests)
 ✓ tests/long-names.test.js (3 tests)
 ✓ tests/import-entries.test.js (8 tests)
 ✓ tests/import-compat.test.js (5 tests)
 ✓ tests/import-sidecars.test.js (73 tests)
 ✓ tests/import-explain-e2e.test.js (4 tests)
 ✓ tests/server.test.js (52 tests)
 ✓ tests/serve.test.js (21 tests)
 ✓ tests/storage-dir.test.js (3 tests)
 ✓ tests/urls.test.js (3 tests)
 ✓ tests/viewModels.test.js (32 tests)
 ✓ tests/theme-contrast.test.js (9 tests)
 ✓ tests/responsive-theme.test.js (9 tests)
 ✓ tests/reporter.test.js (19 tests)
 ✓ tests/a11y-axe.test.js (18 tests)
 ✓ tests/keyboard-ui.test.js (20 tests)
 ✓ tests/what-changed-ui.test.js (12 tests)
 ✓ tests/what-changed.test.js (48 tests)

 Test Files  59 passed (59)
      Tests  1691 passed (1691)
```

---

## 📚 Engineering Logs & Milestones

Detailed implementation specifications, security audits, and architectural records:
- **[Phase 1 Implementation Record](docs/PHASE_1_EXECUTION.md)**: Playwright engine, deterministic animation freezing, dynamic DOM masking.
- **[Phase 2 Implementation Record](docs/PHASE_2_EXECUTION.md)**: Pixel diffing engine, canvas dimension normalization, baseline promotion.
- **[Phase 3 Implementation Record](docs/PHASE_3_EXECUTION.md)**: SQLite storage, REST API, interactive review dashboard, and security hardening.
- **[Phase 4 Implementation Record](docs/PHASE_4_EXECUTION.md)**: Cross-platform Docker containerization, volume sharing, and font normalization.
- **[Phase 5 Implementation Record](docs/PHASE_5_EXECUTION.md)**: GitHub Actions CI workflow, PR gating, Markdown step summaries, and diff archiving.

---

## 🗺️ Roadmap

- [x] **Phase 1:** Multi-viewport capture engine & deterministic DOM freezing.
- [x] **Phase 2:** Pixel diffing engine, dimension normalizer & CLI test command.
- [x] **Phase 3:** Embedded SQLite storage, REST API & interactive review dashboard.
- [x] **Phase 4:** Cross-platform Docker containerization (`Dockerfile`, `docker-compose.yml`) for OS-independent rendering consistency.
- [x] **Phase 5:** GitHub Actions CI workflow with automated PR checks, Markdown step summaries, and diff artifact uploads.

---

## 📄 License

[MIT](LICENSE)
