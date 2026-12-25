# Releasing visual-ci

This is the checklist for publishing a new version. A release puts visual-ci in three places:

| Where | What people use it for |
| :--- | :--- |
| **npm** (`visual-regression-ci` on [npmjs.com](https://www.npmjs.com/package/visual-regression-ci)) | `npm i -D visual-regression-ci`, and the `npx -y visual-regression-ci@<version> import ...` command in the pull request comment |
| **GHCR** (`ghcr.io/abhishek-k-33/visual-ci`, GitHub's container registry) | The GitHub Action pulls this ready-made Docker image instead of building it (about 45 s saved per job) |
| **GitHub** (a release page, and the moving tag `v1`, `v0` for 0.x) | `uses: abhishek-k-33/Visual_Regression_Testing@v1` in other people's workflows |

The workflow `.github/workflows/release.yml` does all three when you push a version tag such as `v0.9.1`. It publishes to npm with **trusted publishing**: npm trusts this repository's `release.yml` workflow directly (through a short-lived OIDC token that GitHub gives the job), so no npm password or token is stored anywhere.

npm has one catch: a trusted publisher can only be set up for a package that **already exists**. So version **0.9.0 is published once by hand**, and from **0.9.1** on everything goes through the workflow.

> This file is not part of the npm package (`files` in `package.json` leaves it out).

---

## One-time setup (version 0.9.0)

### 1. Create an npm account with two-factor authentication

1. Sign up at [npmjs.com/signup](https://www.npmjs.com/signup) and confirm your email.
2. Turn on **two-factor authentication** (2FA): your avatar → **Account** → **Two-Factor Authentication** → *Enable 2FA*. Pick an **authenticator app** or a **security key** (a hardware key, or your phone or computer's passkey). From then on, npm asks you to confirm every publish: with an authenticator app it asks for a one-time code (an **OTP**, the 6-digit number in the app); with a security key it shows a link to open in the browser, where you touch the key.
3. Check that the name is still free: [npmjs.com/package/visual-regression-ci](https://www.npmjs.com/package/visual-regression-ci) should say *not found*.

### 2. Publish 0.9.0 by hand

In a terminal:

```bash
npm login
```

`npm login` opens the browser to sign you in to npm and stores a login on your computer (in `~/.npmrc`, outside the project). Check it with `npm whoami`, which prints your npm user name.

Then, from a **clean, up-to-date `main`** of this repository:

```bash
git switch main && git pull           # the newest main
git status                            # must say "nothing to commit, working tree clean"
npm pack --dry-run                    # lists every file that would be published: read it
npm ci && npm test && npm publish --access public
```

What each part does:

- `npm pack --dry-run` prints the files the package would contain, without publishing anything. Read the list: only `package.json`, `README.md`, `LICENSE` and `.js`, `.ejs` and `.css` files under `src/` belong there (about 50 files).
- `npm ci` installs exactly the dependency versions in `package-lock.json` (it deletes `node_modules` first, so nothing old is left over).
- `npm test` runs the whole test suite. If any test fails, the `&&` stops here and nothing is published.
- `npm publish --access public` uploads the package to npm. First it runs the `prepublishOnly` script, `node scripts/check-package.js`, which refuses to publish if the package would contain anything it shouldn't (only `src/` code, `README.md`, `LICENSE` and `package.json` are allowed; never `.env` files or databases), or any file that git does not track (a forgotten or git-ignored file under `src/` would otherwise be published, because npm's `files` list does not look at `.gitignore`). Then npm asks you to confirm: type the **OTP** from your authenticator app, or, with a security key, open the link it prints and touch the key.

Check that it worked: [npmjs.com/package/visual-regression-ci](https://www.npmjs.com/package/visual-regression-ci) shows version 0.9.0, and `npm view visual-regression-ci version` prints `0.9.0`.

> A published version can never be changed or reused, even after deleting it. If something is wrong, fix it and publish the next version (0.9.1).

### 3. Set up the trusted publisher on npmjs.com

On [npmjs.com](https://www.npmjs.com): open the package **visual-ci** → **Settings** → **Trusted publishing** → choose **GitHub Actions**, and fill in exactly:

| Field | Value |
| :--- | :--- |
| Organization or user | `abhishek-k-33` |
| Repository | `Visual_Regression_Testing` |
| Workflow filename | `release.yml` |
| Environment name | `release` |

Save it. The values must match exactly (upper and lower case too): npm compares them with the workflow run that asks to publish.

The environment matters: it is a GitHub setting (created in step 5) that only release tags (`v*`) may use. Without it, `release.yml` run from any branch or any tag (for example an edited copy on a branch) could publish. With it, npm only accepts the job that runs in the `release` environment, and GitHub only lets a `v*` tag run there.

> **Do step 9 within 2 days.** npm's documentation ([docs.npmjs.com/trusted-publishers](https://docs.npmjs.com/trusted-publishers)) says: *"A newly created trusted publisher configuration must complete its first successful publish within 2 days."* Otherwise it stops working and you have to add it again.

### 4. Lock down publishing

Still in the package **Settings** → **Publishing access**, choose **Require two-factor authentication and disallow tokens** and save. Now nobody can publish with a stolen npm token: only you by hand (with your OTP) and the trusted `release.yml` workflow.

### 5. Create the `release` environment on GitHub

An **environment** is a named set of rules that a workflow job must pass before it runs. The npm and image jobs of `release.yml` run in the environment `release`, and this step allows only tags that start with `v` to use it.

**By clicking:** the repository on GitHub → **Settings** → **Environments** → **New environment**, name it `release`, then **Configure environment**:

1. Under **Deployment branches and tags**, choose **Selected branches and tags**.
2. **Add deployment branch or tag rule** → *Ref type*: **Tag** → *Name pattern*: `v*` → **Add rule**.
3. Leave the rest as it is (no secrets are needed). Optional: tick **Required reviewers** and add yourself; then every release waits until you click *Approve* in the run.

**Or with the GitHub CLI** (same result: the first call creates the environment with "selected branches and tags", the second adds the tag rule):

```bash
gh api -X PUT repos/abhishek-k-33/Visual_Regression_Testing/environments/release --input - <<'JSON'
{"deployment_branch_policy": {"protected_branches": false, "custom_branch_policies": true}}
JSON
gh api -X POST repos/abhishek-k-33/Visual_Regression_Testing/environments/release/deployment-branch-policies -f name='v*' -f type=tag
```

Check it: `gh api repos/abhishek-k-33/Visual_Regression_Testing/environments/release/deployment-branch-policies --jq '.branch_policies[] | [.name, .type]'` prints `["v*","tag"]`.

**Recommended, a tag ruleset:** it stops anyone but a repository admin from creating, moving or deleting version tags such as `v1.2.3` (the moving tags `v0`/`v1` are not covered: the workflow moves those). Settings → **Rules** → **Rulesets** → **New ruleset** → **New tag ruleset**: name `release tags`, *Enforcement status* **Active**, *Bypass list* → **Add bypass** → **Repository admin**, *Target tags* → **Add target** → **Include by pattern** → `v*.*.*`, and under *Rules* tick **Restrict creations**, **Restrict updates** and **Restrict deletions**. Then **Create**. Or:

```bash
gh api -X POST repos/abhishek-k-33/Visual_Regression_Testing/rulesets --input - <<'JSON'
{
  "name": "release tags",
  "target": "tag",
  "enforcement": "active",
  "bypass_actors": [{"actor_id": 5, "actor_type": "RepositoryRole", "bypass_mode": "always"}],
  "conditions": {"ref_name": {"include": ["refs/tags/v*.*.*"], "exclude": []}},
  "rules": [{"type": "creation"}, {"type": "update"}, {"type": "deletion"}]
}
JSON
```

(`actor_id` 5 is the *Admin* repository role.) The release workflow also refuses a tag whose commit is not on `main`.

### 6. Dry run first

The very first run of the release workflow must not be a real one. After the pull request that adds `release.yml` is merged:

1. On GitHub, open **Actions → Release → Run workflow**.
2. Under *Use workflow from*, pick the branch `main`, and leave **dry-run** ticked (the default).
3. Click **Run workflow** and wait until every job is green.

A dry run does every check (tag guard, tests, package check, npm's view of the version) and builds the Docker image, but publishes nothing to npm, pushes nothing to GHCR and creates no release or tag. If a job is red, fix the cause in a pull request and run the dry run again before you push any tag.

### 7. Push the tag v0.9.0

This creates the Docker image, the GitHub release and the `v0` tag for 0.9.0. The npm step sees that 0.9.0 is already on npm and skips it (that is expected, not an error).

The tag must be on the same commit you published in step 2 (same code on npm and in the image). If you have not pulled anything since, that is simply `HEAD`:

```bash
git log -1 --oneline                  # the commit you published in step 2
git tag v0.9.0                        # (if main moved on since: git tag v0.9.0 <that commit's sha>)
git push origin v0.9.0
```

Then watch **Actions → Release** on GitHub. The jobs run in this order:

```
verify ──┬── npm ────┬── release
         └── image ──┘
```

- **verify** checks that the tag (`v0.9.0`) is exactly `v` + the version in `package.json`, then runs the tests and the package check.
- **npm** says *"visual-regression-ci@0.9.0 is already on npm: not publishing it again."*
- **image** builds the Docker image and pushes `ghcr.io/abhishek-k-33/visual-ci:0.9.0`, `:0` and `:latest`.
- **release** creates the GitHub release *v0.9.0* (with notes generated from the merged pull requests) and creates the tag `v0`.
  Add the matching section of [CHANGELOG.md](CHANGELOG.md) (behaviour and limit changes) to the release notes by hand, then rename its *Unreleased* heading to the version.

### 8. Make the image public

The first push creates the image as a **private** package, so other people's workflows can't pull it yet (the action then quietly builds the image itself instead, which still works, only slower).

On GitHub: your profile → **Packages** → **visual-ci** → **Package settings** (right side) → **Danger Zone** → **Change visibility** → **Public**, and type the package name to confirm. This is needed only once; later versions stay public.

Check it from any computer: `docker pull ghcr.io/abhishek-k-33/visual-ci:0.9.0` works without logging in.

### 9. Release 0.9.1 through the workflow

This proves that trusted publishing works end to end (and it uses the trusted publisher within its 2-day window).

1. On a new branch, bump the version:

   ```bash
   git switch main && git pull
   git switch -c release/0.9.1
   npm version 0.9.1 --no-git-tag-version
   git commit -am "chore: release 0.9.1"
   ```

   `npm version` changes the version in `package.json` and `package-lock.json`, then runs the `version` script (`scripts/sync-readme-version.js`), which sets every version `README.md` and `docs/*.md` pin (`visual-regression-ci@0.9.0`, `visual-ci:0.9.0`, `...Testing@v0.9.0`) to the new one. `--no-git-tag-version` stops npm from committing and tagging by itself: you commit here, and the tag comes after the merge. Push, open a pull request and merge it once CI is green.

2. Tag the merged commit and push the tag:

   ```bash
   git switch main && git pull
   git tag v0.9.1 && git push origin v0.9.1
   ```

3. In **Actions → Release**, the **npm** job now really publishes. Afterwards [npmjs.com/package/visual-regression-ci](https://www.npmjs.com/package/visual-regression-ci) shows 0.9.1 with a **provenance** badge ("Built and signed on GitHub Actions"): that proves it came from this workflow (provenance needs the repository to be public, which it is). The image `:0.9.1` is pushed, `v0` moves to the new commit, and the GitHub release *v0.9.1* appears.

---

## Every later release

1. Bump the version in a pull request (`npm version <x.y.z> --no-git-tag-version`, which also updates `README.md` and `docs/`, then commit), merge it.
2. `git switch main && git pull && git tag v<x.y.z> && git push origin v<x.y.z>`.

A **prerelease** such as `v1.0.0-rc.1` is published on npm under the dist-tag `next` (so `npm i visual-regression-ci` still installs the last full release), gets only the image tag `:1.0.0-rc.1`, is marked as a prerelease on GitHub, and does **not** move `v1`.

**If a release job fails:** fix the cause if it was in a setting (an environment rule, npm's trusted publisher, a private package), then open the failed run and click **Re-run failed jobs**. That is the simplest retry: it runs the same tag again, and the jobs that already succeeded keep their result. Every step is safe to repeat (a published npm version is skipped, a published image is not rebuilt, an existing release is kept). If the fix needed a code change, that is a new version: bump it and tag again.

**Try it first (dry run):** **Actions → Release → Run workflow** keeps *dry-run* ticked by default. It runs every check and builds the image, but publishes nothing to npm, pushes nothing to GHCR, and creates no release or tag. Only an unticked *dry-run* on a tag (pick the tag under *Use workflow from*) does a real release, for example to retry one that failed half-way: the steps that already worked are skipped (the npm version exists, the release exists).

`v1` (and `uses: ...@v1`) comes with version 1.0.0. `visual-ci init` derives the ref it writes into a new workflow from the `package.json` version: `@v<major>` for a full release (`@v0` for 0.x, `@v1` from 1.0.0, with no code change) and the exact tag for a prerelease (`1.0.0-rc.1` writes `@v1.0.0-rc.1`, because a prerelease never moves `v1`). `tests/init.test.js` works the expected ref out the same way, so it passes on any version. The README's examples use `@v1` since 1.0.0.

---

## Rolling back

A release can't be undone completely: npm never lets a version number be used twice. What you can do:

- **npm, the usual way: deprecate.** `npm deprecate visual-regression-ci@0.9.1 "Broken: use 0.9.2"` keeps the version installable but shows the message to everyone who installs it. Undo with `npm deprecate visual-regression-ci@0.9.1 ""`. Then release a fixed version.
- **npm, only if really needed: unpublish.** `npm unpublish visual-regression-ci@0.9.1` removes a version, but only within **72 hours** of publishing it and only if no other public package depends on it. The number `0.9.1` can **never** be published again, even after unpublishing. Unpublishing **every** version removes the package, and then nobody (you included) can publish under the name `visual-regression-ci` for **24 hours**.
- **The Docker image:** on GitHub, your profile → **Packages** → **visual-ci** → the list of versions, find the version, then **⋯** → **Delete version**. Once it is gone, actions of that version build their image instead (a notice says so). To point `:latest` or `:0` back at an older image without deleting anything: `docker buildx imagetools create --tag ghcr.io/abhishek-k-33/visual-ci:latest ghcr.io/abhishek-k-33/visual-ci:0.9.0` (needs `docker login ghcr.io` with a token that has `write:packages`). The action itself always pulls `:<its version>` and checks it, never `:latest` or `:0`, so those tags only matter to people who pull them by hand.
- **The GitHub release:** edit it and tick *Set as a pre-release*, or delete it (the tag stays).
- **The moving tag `v0`:** point it back at the previous release's commit by hand: `git fetch --tags && git tag -f v0 v0.9.0 && git push -f origin v0`. The workflow never moves it backwards by itself.
- **A wrong version tag** (only before its release ran, or after rolling the rest back): `git push origin :refs/tags/v0.9.1 && git tag -d v0.9.1`. With the tag ruleset of step 5, only a repository admin can do this.

## Troubleshooting

- **`npm error code ENEEDAUTH`** (or `E404`/`E403` on publish) in the npm job: npm did not accept the workflow as a trusted publisher. Almost always one of:
  - the workflow filename on npmjs.com is not exactly `release.yml`, or the user/repository name differs (`abhishek-k-33` / `Visual_Regression_Testing`);
  - the **environment** on npmjs.com is not exactly `release`, or the job ran without it (only a real release uses it, never a dry run);
  - the job lost `permissions: id-token: write` (`tests/release.test.js` checks it is there);
  - npm older than 11.5.1 (the job updates it; check the *Use npm 11.5.1 or Newer* step's log).

  The job publishes with `npm publish --access public --loglevel verbose`, because npm only explains a failed OIDC exchange in verbose logs: open the *Publish to npm* step and search for `oidc` (npm hides tokens in its logs).
- **No provenance badge on npm:** Provenance needs a **public** repository (and a public package). It is added automatically with trusted publishing; a hand publish (like 0.9.0) never has one.
- **"Tag v… is not allowed to deploy to release due to environment protection rules":** the environment's tag rule is missing or is not `v*` (step 5).
- **"the tagged commit … is not on main"** in verify: the tag points at a commit that was never merged. Delete the tag (as below), merge the pull request, and tag the merged commit.
- **"the tag v… does not match the package.json version …"** in verify: the tag points at a commit whose `package.json` has another version. Delete the wrong tag (`git push origin :refs/tags/v0.9.1` and `git tag -d v0.9.1`), bump the version in a pull request, merge, and tag the merged commit.
- **The trusted publisher stopped working after a few days:** it expired because no publish used it within 2 days of creating it (npm's rule, see step 3). Add it again on npmjs.com (step 3) and release the next version soon after.
- **`docker pull ghcr.io/abhishek-k-33/visual-ci:…` says "denied" or "unauthorized":** the package is still private (step 8).
- **"… is already on npm: not publishing it again"** when you did not expect it: that version exists, and npm never allows publishing the same version twice. Bump to the next version.
- **A job failed half-way:** fix the cause, then **Re-run failed jobs** in that run (or **Run workflow** on the same tag with *dry-run* unticked). Steps that are already done are skipped.
