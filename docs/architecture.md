# Architecture

## Feature details

- **Deterministic Multi-Viewport Capture**: Playwright-powered headless Chromium capture with automatic CSS transition/animation freezing, caret hiding, and dynamic DOM element masking.
- **Pixel-Level Diffing & Dimension Normalization**: Powered by `pixelmatch` and `pngjs` with automatic canvas dimension padding (`PNG.bitblt`) to handle layout shifts without crashes.
- **SQLite Persistence**: Embedded SQLite storage (`better-sqlite3`) with Write-Ahead Logging (WAL) mode for concurrent run tracking, Git commit/branch context, and snapshot history.
- **Review Dashboard**: Full-width developer dashboard (dark and light themes, phone-friendly layout, WCAG AA contrast) featuring real-time search, status filtering, pagination, Side-by-Side comparison, Draggable Split Sliders, and Diff Highlight visualizers.
- **One-Click Baseline Promotion**: Promote approved visual regressions to new golden baselines on disk directly from the web interface.
- **Review CI Runs Locally**: drop the `visual-regression-diffs.zip` artifact on the dashboard (or run `visual-ci import visual-regression-diffs.zip`) to recreate a failed CI run (screenshots, diffs and the baselines CI compared against) locally, after validating every file in the artifact.
- **Security Basics**: Baseline promotion restricted to PNGs inside `storage/runs/` → `storage/baselines/` (symlink-aware), `/storage` serves only screenshot PNGs, localhost-only binding by default, and parameterized SQL queries.

## Architecture & Workflow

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

## Tech Stack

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

## Directory Structure

```text
Visual Regression Testing Project/
├── package.json                   # The visual-ci npm package: bin, files allowlist (.js/.ejs/.css under src/), engines, scripts
├── LICENSE                        # MIT
├── CHANGELOG.md                   # Release notes per version, incl. limit changes (not in the npm package)
├── CONTRIBUTING.md                # How to set up, test and send a change (not in the npm package)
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
├── docs/                          # Detailed documentation
│   ├── installation.md            # Install from npm or from a checkout
│   ├── configuration.md           # visual.config.json and environment variables
│   ├── cli.md                     # Every command, exit codes, --json, import, init, What changed
│   ├── dashboard.md               # Dashboard pages, REST API, themes, keyboard shortcuts
│   ├── github-action.md           # The action: inputs, outputs, pull request comment, baselines
│   ├── architecture.md            # This file
│   ├── images/                    # Screenshots used in the README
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
│       ├── views/                 # EJS templates (dark + light themes)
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
│   ├── sync-readme-version.js     # The "version" script: npm version also sets the versions README.md and docs/*.md pin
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

## GitHub Actions CI Pipeline

The project includes pre-configured automation for GitHub Actions (`.github/workflows/visual-ci.yml`):

- **Automatic PR & Push Testing**: Runs the Vitest suite and the visual regression checks whenever a PR or commit is pushed to `main`.
- **Tests a real target**: Serves the bundled demo site and captures it, rather than an external website that can change underneath the tests.
- **Committed baselines**: Baselines come from the git checkout, so every commit is compared against the baselines approved for it.
- **Dogfoods the action**: the `visual-tests` job starts the demo site and runs this repository's own action (`uses: ./`, see [Use it in your repo](github-action.md#use-it-in-your-repo-github-action)), which builds the project's Docker image and runs the tests inside it, so the rendering matches the baselines. The job has `pull-requests: write` (and `contents: read`), so this repository's own pull requests get the result comment.
- **Strict mode**: A missing baseline fails the job instead of silently passing.
- **Action self-test** (`.github/workflows/action-selftest.yml`, on demand and on pull requests that touch the action, the CLI or the image): serves the demo site's `regressed` variant and requires the action to fail with exit code `1`, upload an artifact and have that artifact import with `visual-ci import` (downloaded with `gh run download`, retried with backoff because a just-uploaded artifact is not always found at once within the same run; the job has `actions: read` for that); then points the action at an unreachable port and requires exit code `2` and no artifact. Neither job can change the committed baselines or comment on the pull request (`comment: false`, and a read-only token). A third job, `comment` (pull requests from this repository only, with `pull-requests: write`), runs the `regressed` variant with `comment-id: selftest` and requires `comment-action` to be `created` or `updated` and `comment-url` to be an `https` link: live proof that the comment is written, so such pull requests carry one sticky comment headed *Visual CI found visual changes (`selftest`)*.
- **Rich Markdown Step Summaries**: Generates a formatted table of every tested route, viewport, mismatch percentage, and pass/fail badge directly in the GitHub Actions run summary (`GITHUB_STEP_SUMMARY`).
- **Diff Artifact Downloads**: On any visual regression failure (or error), the run's folder (`storage/runs/<run-id>/`) is uploaded as a workflow artifact (`visual-regression-diffs`, kept 7 days) for quick inspection. The run folder includes `run.json`, a machine-readable record of the run (status, git info, and per snapshot: route, viewport, status, mismatch, file names and the compared baseline's hash), so a CI run can be re-created without its database: `visual-ci import visual-regression-diffs.zip` loads it into your local dashboard (see [Review a CI Run Locally](cli.md#review-a-ci-run-locally-dashboard-upload-or-visual-ci-import)).

### Releases (`.github/workflows/release.yml`)

Pushing a version tag (`v0.9.1`, `v1.0.0-rc.1`) releases that version; [RELEASING.md](../RELEASING.md) is the step-by-step checklist. The jobs:

```text
verify ──┬── npm ────┬── release
         └── image ──┘
```

- **verify** (`contents: read`): the tag must be exactly `v` + the `package.json` version (else it fails and says how to fix it) and its commit must be on `main`; it works out whether this is the newest release (of all, and of its major version) from the repository's `vX.Y.Z` tags; then `npm ci`, Playwright Chromium, the whole test suite and `scripts/check-package.js`.
- **npm** (`contents: read`, `id-token: write`): publishes `visual-regression-ci@<version>` with npm **trusted publishing**: npm accepts a short-lived OIDC token from this workflow, so no npm token exists anywhere (Node 24, npm 11.5.1 or newer, provenance added automatically). It installs no dependencies, skips a version that is already on npm (0.9.0 was published by hand), and publishes prereleases under the dist-tag `next`.
- **image** (`contents: read`, `packages: write`, `id-token: write`, `attestations: write`): builds the `Dockerfile` and pushes `ghcr.io/abhishek-k-33/visual-ci:<version>`, with OCI labels (`org.opencontainers.image.source` links the package to this repository) and the source-hash label the action checks. `:<major>` moves only to the newest full release of that major version and `:latest` only to the newest of all, so a re-run or a patch of an older line never moves them backwards. A version that is already published from the same files is not built again (a re-run); one published from other files is never overwritten (the job fails). It attests the pushed digest with `actions/attest-build-provenance` (build provenance signed for this run, also pushed to the registry), which the action verifies. Then it verifies that attestation itself, pulls the digest and checks its label and `--version`.
- **release** (`contents: write`): creates the GitHub release with generated notes (`--prerelease` for prereleases, `--latest=false` when a newer release exists; an existing release is left alone) and moves the major tag (`v0`, later `v1`) to the tag's commit through the REST API, again only for the newest full release of that major version.
- The npm and image jobs of a real release run in the GitHub environment `release`, which only `v*` tags may use; npm's trusted publisher names that environment (see [RELEASING.md](../RELEASING.md)).

The concurrency group `release` runs one release at a time and never cancels one; dry runs queue in their own group (`release-dry-run`), so they can never push out a waiting real release. **Actions → Release → Run workflow** is a dry run by default (`dry-run: true`): every check and the image build run, but nothing is published, pushed or tagged. `tests/release.test.js` checks the workflow and runs its scripts against fake `npm` and `gh` commands.

### Live demo on GitHub Pages (`.github/workflows/pages.yml`)

- **Build**: on pushes and pull requests to `main` that touch `src/`, `scripts/`, the package files or the workflow, runs `scripts/build-static-demo.js` (see [Build the Static Demo](cli.md#build-the-static-demo-github-pages)) with the repository name as the base path, and uploads `_site` as the Pages artifact. On pull requests it only builds, so a change that breaks the demo fails the PR.
- **Deploy**: on `main` (or a manual run from `main`), deploys the artifact with `actions/deploy-pages` and smoke-tests that the dashboard and the `demo-05-regression` run page return `200`.
- **Setup**: the repository's Pages source must be set to *GitHub Actions* (Settings → Pages).

## Testing & Verification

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

## Engineering Logs & Milestones

Detailed implementation specifications, security audits, and architectural records:
- **[Phase 1 Implementation Record](PHASE_1_EXECUTION.md)**: Playwright engine, deterministic animation freezing, dynamic DOM masking.
- **[Phase 2 Implementation Record](PHASE_2_EXECUTION.md)**: Pixel diffing engine, canvas dimension normalization, baseline promotion.
- **[Phase 3 Implementation Record](PHASE_3_EXECUTION.md)**: SQLite storage, REST API, interactive review dashboard, and security hardening.
- **[Phase 4 Implementation Record](PHASE_4_EXECUTION.md)**: Cross-platform Docker containerization, volume sharing, and font normalization.
- **[Phase 5 Implementation Record](PHASE_5_EXECUTION.md)**: GitHub Actions CI workflow, PR gating, Markdown step summaries, and diff archiving.

## Roadmap

- [x] **Phase 1:** Multi-viewport capture engine & deterministic DOM freezing.
- [x] **Phase 2:** Pixel diffing engine, dimension normalizer & CLI test command.
- [x] **Phase 3:** Embedded SQLite storage, REST API & interactive review dashboard.
- [x] **Phase 4:** Cross-platform Docker containerization (`Dockerfile`, `docker-compose.yml`) for OS-independent rendering consistency.
- [x] **Phase 5:** GitHub Actions CI workflow with automated PR checks, Markdown step summaries, and diff artifact uploads.
