# CLI commands

> **Changed in this version:** errors now exit with code **2** instead of 1. Exit code 1 means only "visual differences found" (or a missing baseline in strict mode), so CI scripts can tell a regression from a broken run. See [Exit codes](#exit-codes).

## Run Automated Visual Regression Tests
Captures screenshots across all viewports, compares against golden baselines, records results in SQLite, and reports metrics. The repo is configured against the bundled demo site, so start it first (or point `baseUrl` at your own app):

```bash
npm run demo:serve      # in another terminal
npm run test:visual
```
*Or using the CLI directly:*
```bash
node src/cli/index.js test
```

### CLI Flags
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

### Exit codes

| Code | Meaning |
| :--- | :--- |
| `0` | Every snapshot matched (or got a new baseline: first run, `--update-baselines`). |
| `1` | Visual differences: at least one `DIFF`, or a `MISSING_BASELINE` in strict mode. |
| `2` | Error: config not found or invalid, a page that could not load, Playwright's browser not installed, an invalid argument or usage error (unknown flag, missing value), or a crash. Also used by `capture` and `import` when they fail. |

`--help` and `--version` exit `0`. A usage error is rejected before the command runs, so it writes no JSON file (and leaves an existing one alone): treat "exit 2" with a missing or older-than-the-run JSON as a usage error.

### JSON result (`--json`)

Schema `visual-ci-result`, version `1`. Future versions only add fields; existing ones keep their name, type and meaning.

```json
{
  "schema": "visual-ci-result",
  "version": 1,
  "tool": { "name": "visual-ci", "version": "1.1.0" },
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
- `explanation` (**since 1.1.0**) is `null` except for a `DIFF` snapshot, where it summarises its [what changed](#what-changed) file: `status` (`explained`, `partial`, `unexplained` or `unavailable`), `unavailable_reason` (`null`, or why: `no-baseline-styles`, `no-current-styles`, `baseline-styles-mismatch`), `regions` (how many changed regions are listed) and `headline`, a one-line summary of at most 120 characters (`null` when there is nothing to tell), with control and invisible characters escaped. It is also `null` for a `DIFF` when explaining failed (a warning is printed) or `explain` is off. It quotes the page (selectors, CSS values), so escape it before putting it into Markdown or HTML.
- `counts`: `passed` = `MATCH`, `changed` = `DIFF`, `missing_baseline`, `new_baseline`, and `total`.
- **Paths** are relative to the working directory and use `/`, so they mean the same inside the Docker runner (workspace `/app`) and on the host checkout that mounts `storage/`. A path outside the working directory (e.g. `VISUAL_STORAGE_DIR=/tmp/vrt`) is given absolute.

## Capture Screenshots Only
Capture deterministic full-page screenshots without diffing:

```bash
npm run capture
```

## Start the Web Review Dashboard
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

**Cross-site protection.** Because the dashboard has no login, the server defends against other websites driving it through your browser:

- **CSRF:** `POST` requests to `/api` must carry an `X-Requested-With` header, and are refused if the browser reports a cross-site `Origin` or `Sec-Fetch-Site`. Scripts calling the API need to send the header, e.g. `curl -X POST -H 'X-Requested-With: cli' http://localhost:4000/api/snapshots/42/approve`.
- **DNS rebinding:** requests are only served when the `Host` header is `localhost` or an IP address. If you reach the dashboard through a hostname (e.g. `ci-box.internal` or a reverse proxy), list it: `ALLOWED_HOSTS=ci-box.internal npm start` (comma-separated).
- **Behind a reverse proxy:** the proxy must forward the browser's original `Host` header unchanged, including any port (e.g. nginx `proxy_set_header Host $http_host;`; Caddy and Traefik do this by default). Otherwise approve/reject is refused with *"Origin does not match Host"*, and rebinding protection for reads is weakened.

### Install the browser (`visual-ci install-browsers`)

```text
visual-ci install-browsers [--with-deps] [--dry-run]

  --with-deps            Also install the system libraries Chromium needs (Linux; runs the package
                         manager, with sudo when not root)
  --dry-run              Only print what would be installed, and where
```

It runs **visual-ci's own Playwright** (`install chromium`), so the browser is the build that the pinned Playwright version launches; `npx playwright install` could pick up a different Playwright (for example your project's own). Its output goes straight to the terminal; it exits `0` on success and `2` if the installer fails. When Chromium is missing, `test` and `capture` fail with `BROWSER_MISSING` and say which command to run.

## Run Inside Docker (Cross-OS Rendering Consistency)
To eliminate font and sub-pixel antialiasing differences across macOS, Windows, and Linux:

```bash
# Build the standardized Playwright container
npm run docker:build

# Run visual regression tests inside the container
npm run docker:test

# Start the review dashboard inside the container
npm run docker:dashboard
```

## Managing Baselines
Approved baselines live in `storage/baselines/` and are **committed to git**. That keeps them in sync with the code on every branch, and GitHub shows the image diff when a PR changes one.

Create or update them **inside the Docker image**, the same environment CI uses, so fonts and anti-aliasing match pixel for pixel:

```bash
npm run demo:serve                 # or start your own app
npm run docker:update-baselines    # writes storage/baselines/*.png
git add storage/baselines && git commit -m "test: update visual baselines"   # PNGs and their .styles.json sidecars
```

Baselines captured outside the container (or approved in the dashboard after a non-Docker run) may differ slightly from CI's rendering. `npm run demo` and the `verify-phase-*` scripts use their own `__vrt_*.png` baselines, which are git-ignored.

With rootful Docker on Linux, files the container writes into `storage/` are owned by root. Hand them back with `sudo chown -R "$(id -u):$(id -g)" storage` (not needed with Docker Desktop or rootless Podman).

## Review a CI Run Locally (dashboard upload or `visual-ci import`)
When the visual check fails in GitHub Actions, review it in your own dashboard instead of unpacking images by hand:

1. Open the failed workflow run on GitHub and download the **`visual-regression-diffs`** artifact (bottom of the run's *Summary* page). You get `visual-regression-diffs.zip`.
2. Import it, from your checkout of the branch, in either of two ways:
   - **In the dashboard** (`npx visual-ci serve` where visual-ci is installed, or `npm start` in a checkout, then [http://localhost:4000](http://localhost:4000)): click **Import CI run** and pick the zip, or drop the zip anywhere on the dashboard page. When it is done the dashboard opens the imported run (or lists them, if the artifact held several); errors are shown under the page heading.
   - **On the command line:**
     ```bash
     node src/cli/index.js import ~/Downloads/visual-regression-diffs.zip
     # or, without a checkout or an install (visual-ci from npm, at the version that ran in CI):
     npx -y visual-regression-ci@1.1.0 import ~/Downloads/visual-regression-diffs.zip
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

## Build the Static Demo (GitHub Pages)
Builds the read-only dashboard behind the [live demo](https://abhishek-k-33.github.io/Visual_Regression_Testing/) into `_site/` (git-ignored):

```bash
npm run demo:pages
# = node scripts/build-static-demo.js --out _site --base /Visual_Regression_Testing
```

It serves the bundled demo site, runs the real CLI five times in a throwaway temp storage folder (baseline, pass, an intentional redesign that gets approved, pass, and a regression left for review), then renders the dashboard, run and history pages (`history/<slug>/<viewport>.html` for every route and viewport) with the same templates in *static* mode: a demo banner is shown and Approve/Reject only update the page. Only the screenshots the pages show are copied; the build fails if the output would contain a database, `run.json`, Markdown summaries or a broken link. `--base` is the sub-path the site is served under (`/` for a domain root); `--repo-url` sets the banner's GitHub link. Your own `storage/` is never read or changed.

## Set Up a Project (`visual-ci init`)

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
- **The workflow** runs on pull requests and on pushes to the default branch (origin's `HEAD`, from `git symbolic-ref refs/remotes/origin/HEAD`; `main` when that is unknown), with `contents: read` and `pull-requests: write` (for the [pull request comment](github-action.md#pull-request-comment)) and one concurrent run per pull request (a newer push cancels the older run). It checks out with `persist-credentials: false`, sets up Node.js 22, installs the dependencies to match the lockfile (`npm ci` for `package-lock.json`; `corepack enable` and then `pnpm install --frozen-lockfile` or `yarn install --frozen-lockfile` for `pnpm-lock.yaml` or `yarn.lock`; `npm install` with a warning when there is a `package.json` but no lockfile; no install step, also with a warning, when there is neither), starts your app in the background with the start command (passed to `bash -c` through an environment variable, so quotes or a `#` in it can't change the step) and runs the action with `base-url` and `wait-on` set to the base URL (and `config` when it is not `visual.config.json`). The action is pinned to the major version of the visual-ci you ran: `@v0` for 0.x, `@v1` from 1.0.0 (a prerelease pins its exact tag, which never moves `@v1`).
- **Baselines.** The workflow's check fails until baselines are committed. Create them with the same Docker image CI uses, or fonts and anti-aliasing differ: run the workflow once with `update-baselines: true` and `upload-artifact: always` and commit the PNGs from the artifact, or render them locally in the image (see [Baselines in your repo](github-action.md#baselines-in-your-repo)). `visual-ci test --update-baselines` on your machine gives you baselines for local checks.
- **`.gitignore`.** It prints the lines to add (`storage/runs/`, `storage/*.sqlite*`, `storage/.upload-*`, and the approval temp files in `storage/baselines/`), but never changes `.gitignore` itself.

## What changed

**Since 1.1.0.** A failing snapshot says *what* changed, not only *where* pixels differ: "the heading's `color` went from `rgb(56, 189, 248)` to `rgb(244, 63, 94)`", "the button moved 8px down because the paragraph's `margin-bottom` went from `32px` to `48px`". It is built from two things visual-ci records: the diff image, and a *styles sidecar* (the computed CSS of every visible element) next to each screenshot and baseline. You find it in the dashboard's [What changed panel](#what-changed-panel), `changes.json`, the `--json` result, the terminal, the step summary and the pull request comment.

```text
    [FAIL] / @ desktop (1.98% mismatch > 1% threshold)
           h1: color rgb(56, 189, 248) -> rgb(244, 63, 94); moved 0,-8px (after div.card height 284.63px -> 300.63px)
           p: margin-bottom 32px -> 48px; moved 0,-8px (after div.card height 284.63px -> 300.63px)
           a.btn: background-color rgb(41, 151, 255) -> rgb(139, 92, 246), margin-left 0px -> 60px, +3 more; moved +14,+8px (after p margin-bottom 32px -> 48px)
```

### Explanations (`<name>.changes.json`)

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

### What changed panel

On the run page, every `DIFF` snapshot with a `changes.json` gets a **What changed** section under its comparison views:

- **The regions, numbered,** each with its changes in plain words: a style property `from → to` (each side gets a small colour swatch when that value is a plain `rgb()`/`rgba()` colour, so a change from `transparent` to `rgb(...)` shows one swatch), a text change, *Moved 14 px right, 8 px down, because `p`'s `margin-bottom` changed from `32px` to `48px`*, a resize, an added or removed element, or for an unexplained area a hint (an image, a canvas, a font or rendering difference). "+N more" when a region or an entry was cut short, and a line when the page got taller or wider.
- **Show on diff** opens the **Diff Highlight** view and highlights that region. Numbered boxes are drawn over the diff image for every region; they are placed in percent of the image, so they stay on their pixels when the image is scaled (any window width) and scroll with it in a tall screenshot. The highlighted one is outlined in purple, the others fade.
- **When it can't say:** *Style details unavailable* with the reason (for example, the baseline was captured before 1.1.0: re-capture it); the numbered regions and their boxes are still shown, each with *No details for this region*, so you still see where it changed. Or *No style or text difference found — likely an image, font or canvas change*. Snapshots without a `changes.json` (older runs, `explain` off) show nothing extra.
- **Keyboard:** <kbd>w</kbd> goes to the current snapshot's panel, <kbd>[</kbd> / <kbd>]</kbd> highlight the previous / next region on its diff (also when your layout needs AltGr or Alt for them; <kbd>,</kbd> / <kbd>.</kbd> do the same on any layout). Showing a region moves focus to that snapshot's diff view. <kbd>Esc</kbd>, pressed while focus is in that diff view or in the snapshot's What changed section, clears the highlight; when focus was in the diff view, it goes back to the region's **Show on diff** button (the one you pressed, or the region's own button after <kbd>[</kbd> / <kbd>]</kbd>). Elsewhere on the page <kbd>Esc</kbd> is left alone. With reduced motion turned on in your system, nothing pulses or scrolls smoothly.
- **Safe with untrusted runs.** The file is read the same careful way as everywhere else (regular file, at most 256 KB, `validateChanges` with unknown keys ignored: they stay in the file but are never shown, as the dashboard copies only the fields it knows); one that is refused (e.g. it has control or bidi characters) shows *Style details unavailable*. Selectors, values and texts are printed as escaped text, and only a colour rebuilt from its numbers ever reaches a `style` attribute. The dashboard finds the file from the snapshot's route and viewport next to its screenshot under `runs/` (also for runs recorded in Docker under `/app/storage`), never from a name stored in the database. The static demo renders the panel into its HTML (no JSON is published).

### Styles sidecars (`<name>.styles.json`)

- **What is written.** Next to every screenshot, `visual-ci test` and `capture` write `<name>.styles.json` (e.g. `index-desktop.styles.json` next to `index-desktop.png`): for every visible element, its tag, a short selector, its box in page pixels, 40 computed CSS properties (layout, box model, colours, fonts) and its own text. Elements are recorded in document order, at most `explain.maxElements` of them, and a sidecar stays under 1 MB (texts are dropped first, from the end of the page, then elements; the file then says `"truncated": true`). Each sidecar records the SHA-256 of its screenshot, so it can never be paired with the wrong image. A screenshot whose file name is so long (over 243 bytes) that `.styles.json` would not fit has no sidecar.
- **Where.** `runs/<id>/<name>.styles.json` for the screenshot, `runs/<id>/baselines/<name>.styles.json` for the baseline it was compared with, and `baselines/<name>.styles.json` next to each approved baseline. A new baseline, `--update-baselines` and approving in the dashboard all move the sidecar together with its PNG; when the new screenshot has no sidecar, the old baseline sidecar is removed. `run.json` lists them in the optional `styles`, `styles_sha256`, `baseline_styles` and `baseline_styles_sha256` fields (still `version: 1`). `visual-ci import` and the dashboard upload of 1.1.0 bring the sidecars along and verify them (see [Review a CI Run Locally](#review-a-ci-run-locally-dashboard-upload-or-visual-ci-import)); older dashboards import these runs and simply ignore the sidecars.
- **Commit them with your baselines.** `git add storage/baselines` picks them up. Add `*.styles.json -diff linguist-generated` to `.gitattributes` to keep them out of text diffs and GitHub's language stats (this repository does). Baselines captured before 1.1.0 have no sidecar: comparing against them works as before, and "what changed" is just unavailable until they are captured again.
- **Privacy.** A sidecar stores page text: up to 80 characters of each element's own text. It also stores ids and class names (in the selectors) and file names: of `<img>` sources and of `url(...)` images in `background-image`, without the rest of the URL (no host, path, query string, fragment or `;` parameters such as `;jsessionid=`, so signed-URL tokens are not kept; `data:` URLs only as their media type, and other non-web URLs such as `javascript:`, `mailto:` or `blob:` only as their scheme). The text of `textarea`, `select` and `option` is never stored (input values never are); `contenteditable` text is, as it is page text. Elements matched by `maskSelectors` are left out completely, with everything inside them, and so is anything else lying entirely inside a masked area; an element whose own text is even partly under a masked area keeps no text (this also covers page text shown through a shadow-DOM mask's `<slot>`). Set `"explain": false` if your pages show data that must not end up in CI artifacts or in git: then no sidecar is written, none is copied into a run folder (also not an existing baseline's), and promoting a screenshot to a baseline removes the old baseline sidecar.
- **Untrusted pages.** The page's own scripts cannot interfere: collection runs in a separate JavaScript world of the browser (an *isolated world*, which shares the page's elements but none of its code), so a page that replaces built-in functions cannot hang it, hide masked elements from it or inflate its result. It never scrolls the page and has a deadline (`explain.timeoutMs`); the page stops collecting near the size limit, and what comes back is checked (8,388,608 characters at most) before it is read.
- **Importing into an older dashboard.** A run with sidecars has up to five files per snapshot, six for a failing one (its `changes.json`). A 1.0.0 dashboard or `visual-ci import` counts every file against its 2000-entry limit, so it can't import runs of more than about 330 to 400 snapshots made with sidecars, and its 1 MB `run.json` limit is too small for the largest runs (about 1.2 to 1.5 MB for 1000 snapshots). Update the dashboard to 1.1.0: it imports the sidecars too, and accepts as many files as one run of 1000 failing snapshots has (6001), and a `run.json` of up to 4 MB.
- **Limits.** Shadow DOM and iframe contents are not recorded (only the host or `<iframe>` element), nor are `::before`/`::after`. CSS masks are matched exactly, in the document and in open shadow roots; XPath masks in the document; masks in Playwright-only syntax (`text=`, `>>`, `:has-text()`...) only by their masked areas. Boxes are page coordinates: for a page that has scrolled itself, `position: fixed` elements are recorded at their viewport position plus the scroll offset, which is where the full-page screenshot draws them (tested against the PNG's pixels); `position: sticky` elements are recorded where they are on the loaded page. Collection happens before the screenshot and does not change it (the PNG is byte-identical with `explain` on or off); it adds about 0.1 seconds per screenshot for a page of 2000 elements.
