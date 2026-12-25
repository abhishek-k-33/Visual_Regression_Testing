# GitHub Action

## Use it in your repo (GitHub Action)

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

> **Which version:** `@v1` is the newest 1.x release (it moves with each 1.x release: 1.0.0, 1.0.1, 1.1.0, ...), so you get fixes and new features but no breaking changes. (`@v0` still points at the last 0.x release, 0.9.1.) A full commit SHA (`@<40-character sha>`) pins the action's own code; an exact tag (`abhishek-k-33/Visual_Regression_Testing@v1.1.0`) pins it as long as nobody moves the tag. Neither pins the Docker image the action pulls: a tag in the registry can be pointed at another image. That is why the action checks the image before it runs it (see below), and why `image: build` exists, which always builds the image from the pinned code instead. `@main` runs the newest, unreleased code.
>
> **Faster from a release:** used as `@v1` (or an exact tag), the action pulls the published image `ghcr.io/abhishek-k-33/visual-ci:<version>` instead of building it, which saves about 45 s per job. It takes the image only if (1) it was built from exactly the same files as the action (a source hash in the image's label), so `@main` or a commit after a release builds its own image, as does `uses: ./` in this repository, and (2) its **build provenance attestation** verifies: `gh attestation verify` must show that this repository's `release.yml` built it from the tag `v<version>`. It then pulls and runs that exact digest (`ghcr.io/abhishek-k-33/visual-ci@sha256:...`), so the image checked is the image run. If any check fails (or `gh` is missing), it builds, and a notice says why. `image: build` always builds.
>
> **Built images can render slightly differently.** The Dockerfile pins the Playwright base image (`mcr.microsoft.com/playwright:v1.64.1-noble`), but its font packages (`fonts-noto-color-emoji`, `fonts-liberation`, ...) are whatever Ubuntu's archive has on the day of the build. Their versions are not pinned on purpose: Ubuntu removes superseded versions from its update archive, so a pinned version would make the build fail later. So an image built today (the fallback, `image: build`, `uses: ./`) can differ by a few anti-aliased pixels from the published image of the same version. Create your baselines with the same image your checks use: the published image when the action uses it, or the same build (see [Baselines](#baselines-in-your-repo)).

Your repository needs a `visual.config.json` (routes, viewports, threshold; see [Configuration](configuration.md)) and committed baselines in `storage/baselines/` (see [Baselines](#baselines-in-your-repo) below). `visual-ci init` writes both the config and a workflow like this one (see [Set Up a Project](cli.md#set-up-a-project-visual-ci-init)). A complete workflow:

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
| `report-path` | The JSON result ([schema `visual-ci-result` v1](cli.md#json-result---json)) on the runner, in `$RUNNER_TEMP/visual-ci/`. Empty if none was written. |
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

**Which artifacts can be imported:** a run that finished comparing (exit `0` or `1`) has `run.json` at the root of the zip, so the downloaded artifact imports as is: `npx -y visual-regression-ci@1.1.0 import visual-regression-diffs.zip` (or `node src/cli/index.js import ...` from a checkout) or **Import CI run** in the dashboard (see [Review a CI Run Locally](cli.md#review-a-ci-run-locally-dashboard-upload-or-visual-ci-import)). An artifact from an **error run (exit `2`)** holds only the raw screenshots taken before the error, for debugging: it has no `run.json` and is **not importable** (the import refuses partial runs on purpose).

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
> gh run download 4242 -R owner/repo -n 'visual-regression-diffs' -D vrt-4242 && npx -y visual-regression-ci@1.1.0 import vrt-4242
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

- **Locally, with the image:** pull the published image of the version your workflow uses (or build it from this repository: `docker build -t visual-ci https://github.com/abhishek-k-33/Visual_Regression_Testing.git#v1.1.0`) and run it against your app from your project folder:
  ```bash
  docker pull ghcr.io/abhishek-k-33/visual-ci:1.1.0
  docker run --rm --network host --user "$(id -u):$(id -g)" -e HOME=/tmp \
    -v "$PWD:/work" -w /work ghcr.io/abhishek-k-33/visual-ci:1.1.0 \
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
- When the action can't use the published image (for example with `@main`, `uses: ./` or `image: build`), it builds the image in every job, which takes a minute or two.
- `VISUAL_STORAGE_DIR` from the job's environment is not passed into the container: set `storageDir` in the config instead.
- The container can read and write the whole workspace (it needs the config and `storage/`). Check out with `persist-credentials: false`, so no git token is left in `.git/config`.

The failure paths are proven on a real runner by `.github/workflows/action-selftest.yml` (on demand, and on pull requests that touch the action): a run against a changed page must fail with exit code `1`, upload an artifact that `visual-ci import` accepts, and a run against an unreachable app must fail with `2` and upload nothing; on pull requests from this repository a run against a changed page must also create or update its comment.
