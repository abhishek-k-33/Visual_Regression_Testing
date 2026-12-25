# visual-ci

visual-ci takes screenshots of your web pages, compares them with approved ones, and shows you what changed.

**[Try the live demo](https://abhishek-k-33.github.io/Visual_Regression_Testing/)**: the review dashboard in your browser, nothing to install. Open the failing run `demo-05-regression` to see a comparison like this one:

![A failing snapshot in the dashboard: the changed areas are marked on the diff image, and the CSS changes are listed below it](https://raw.githubusercontent.com/abhishek-k-33/Visual_Regression_Testing/main/docs/images/dashboard.png)

## Quick start

You need Node.js 22 or newer.

### Install as a package

Run these in your own project. On npm the package is called `visual-regression-ci`; the command is `visual-ci`.

```bash
npm i -D visual-regression-ci
npx visual-ci init                      # asks for your URL and routes, writes visual.config.json
npx visual-ci install-browsers          # downloads the Chromium build visual-ci uses
```

Start your app, then create the first baselines (the approved screenshots):

```bash
npx visual-ci test --update-baselines
```

After you change something, compare against them and review the result on <http://localhost:4000>:

```bash
npx visual-ci test
npx visual-ci serve
```

`test` exits with `0` when everything matches, `1` when something changed, and `2` on an error.

visual-ci follows semantic versioning from 1.0.0. More on installing: [Installation](https://github.com/abhishek-k-33/Visual_Regression_Testing/blob/main/docs/installation.md).

### Installation (from a checkout of this repository)

To work on visual-ci itself, see [CONTRIBUTING.md](https://github.com/abhishek-k-33/Visual_Regression_Testing/blob/main/CONTRIBUTING.md).

## Features

- **Repeatable screenshots:** full pages at every screen size you list, with animations stopped and changing parts (such as dates or ads) masked.
- **Pixel comparison:** a page fails when more than a set share of its pixels changed (1% by default).
- **What changed:** for a failing page, lists the CSS properties, text and positions that differ, not only the pixels.
- **Review dashboard:** compare side by side, with a slider or as a diff, then approve or reject. It runs on your computer.
- **GitHub Action:** checks each pull request and keeps one comment with the result.
- **CI runs on your computer:** import the files of a failed CI run into your dashboard and review them there.

## GitHub Action

Your repository needs a `visual.config.json` and committed baselines. Then add this workflow, or let `visual-ci init` write one for you:

```yaml
name: Visual regression
on: [pull_request]
permissions:
  contents: read
  pull-requests: write      # for the pull request comment
jobs:
  visual:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v7
        with:
          persist-credentials: false
      - run: npm ci
      - run: npm start &    # start your app in the background
      - uses: abhishek-k-33/Visual_Regression_Testing@v1
        with:
          base-url: http://127.0.0.1:3000
          wait-on: http://127.0.0.1:3000/
```

`@v1` is the newest 1.x release. To stay on one release, use its tag: `abhishek-k-33/Visual_Regression_Testing@v1.1.0`.

When the check fails, download the `visual-regression-diffs` artifact from the workflow run and open it in your dashboard. This works without visual-ci in your project:

```bash
npx -y visual-regression-ci@1.1.0 import visual-regression-diffs.zip
npx -y visual-regression-ci@1.1.0 serve
```

Where visual-ci is installed, `npx visual-ci import` and `npx visual-ci serve` do the same.

All inputs, outputs and limits: [GitHub Action](https://github.com/abhishek-k-33/Visual_Regression_Testing/blob/main/docs/github-action.md).

### Baselines in your repo

Baselines are PNG files in `storage/baselines/`, committed to git. Fonts look slightly different on each system, so create the baselines for CI in the same Docker image that the action uses. With your app running on port 3000 (Linux):

```bash
docker pull ghcr.io/abhishek-k-33/visual-ci:1.1.0
docker run --rm --network host --user "$(id -u):$(id -g)" -e HOME=/tmp \
  -v "$PWD:/work" -w /work ghcr.io/abhishek-k-33/visual-ci:1.1.0 \
  node /app/src/cli/index.js test --update-baselines -u http://127.0.0.1:3000
git add storage/baselines
```

To build that image yourself, use `docker build -t visual-ci https://github.com/abhishek-k-33/Visual_Regression_Testing.git#v1.1.0`. For macOS and Windows, or to create the baselines in CI, see [Baselines in your repo](https://github.com/abhishek-k-33/Visual_Regression_Testing/blob/main/docs/github-action.md#baselines-in-your-repo).

## How it works

1. **Capture:** Playwright opens each route in headless Chromium and takes a full-page screenshot at each screen size.
2. **Compare:** pixelmatch compares each screenshot with its baseline in `storage/baselines/`.
3. **Record:** the screenshots, diffs and a `run.json` go to `storage/runs/`, and the run is added to a local SQLite database.
4. **Review:** you approve or reject each change in the dashboard. Approving makes the new screenshot the baseline.

The dashboard has no login. It only listens on your own computer unless you tell it otherwise.

## Documentation

- [Installation](https://github.com/abhishek-k-33/Visual_Regression_Testing/blob/main/docs/installation.md)
- [Configuration](https://github.com/abhishek-k-33/Visual_Regression_Testing/blob/main/docs/configuration.md): `visual.config.json` and environment variables
- [CLI commands](https://github.com/abhishek-k-33/Visual_Regression_Testing/blob/main/docs/cli.md): every command, exit codes, JSON output, "What changed"
- [Dashboard](https://github.com/abhishek-k-33/Visual_Regression_Testing/blob/main/docs/dashboard.md): pages, REST API, keyboard shortcuts
- [GitHub Action](https://github.com/abhishek-k-33/Visual_Regression_Testing/blob/main/docs/github-action.md): inputs, outputs, pull request comment, baselines
- [Architecture](https://github.com/abhishek-k-33/Visual_Regression_Testing/blob/main/docs/architecture.md): how the parts fit together, directory structure, this repository's CI
- [Changelog](https://github.com/abhishek-k-33/Visual_Regression_Testing/blob/main/CHANGELOG.md)

## Contributing

Bug reports and pull requests are welcome. Start with [CONTRIBUTING.md](https://github.com/abhishek-k-33/Visual_Regression_Testing/blob/main/CONTRIBUTING.md).

## License

[MIT](https://github.com/abhishek-k-33/Visual_Regression_Testing/blob/main/LICENSE)
