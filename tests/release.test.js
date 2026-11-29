import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import YAML from 'yaml';
import { interpolate, shouldRunStep } from './helpers/gha-expr.js';
import { RELEASE_VERSION } from '../src/shared/packageSpec.js';

/**
 * The release workflow (.github/workflows/release.yml). GitHub Actions can't run here,
 * so this checks the file statically and runs its bash steps with the env the workflow
 * gives them, against fake `npm` and `gh` commands on PATH (each logs its arguments).
 * Nothing here publishes, pushes or reaches the network.
 */

const REPO = path.resolve('.');
const readYaml = (file) => YAML.parse(fs.readFileSync(file, 'utf8'));
const release = readYaml('.github/workflows/release.yml');
const action = readYaml('action.yml');
const pkg = JSON.parse(fs.readFileSync('package.json', 'utf8'));
const lock = JSON.parse(fs.readFileSync('package-lock.json', 'utf8'));
const { verify, npm, image, release: releaseJob } = release.jobs;
const step = (job, name) => {
  const found = job.steps.find((s) => s.id === name || s.name === name);
  if (!found) throw new Error(`no step ${name}`);
  return found;
};
const EXPRESSION = /\$\{\{\s*([^}]*?)\s*\}\}/g;
const allExpressions = (value) => [...JSON.stringify(value).matchAll(EXPRESSION)].map((m) => m[1]);
const PINNED = /^[\w.-]+\/[\w.-]+(\/[\w./-]+)?@(v\d+|[0-9a-f]{40})$/;
const SOURCE_LABEL = 'io.github.abhishek-k-33.visual-ci.source-sha256';
const UPSTREAM = 'abhishek-k-33/Visual_Regression_Testing';

function exec(file, args, options) {
  return new Promise((resolve) => {
    execFile(file, args, { maxBuffer: 16 * 1024 * 1024, ...options }, (err, stdout, stderr) => {
      resolve({ code: err ? (typeof err.code === 'number' ? err.code : 1) : 0, stdout, stderr });
    });
  });
}

const readOutputs = (file) => {
  const text = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
  const out = {};
  const lines = text.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!line) continue;
    const heredoc = line.match(/^([\w-]+)<<(\w+)$/);
    if (heredoc) {
      const body = [];
      for (i++; lines[i] !== heredoc[2]; i++) body.push(lines[i]);
      out[heredoc[1]] = body.join('\n');
      continue;
    }
    const eq = line.indexOf('=');
    out[line.slice(0, eq)] = line.slice(eq + 1);
  }
  return out;
};

/** The context the workflow's expressions are evaluated against. */
function contextFor({ event = 'push', refType = 'tag', refName = `v${pkg.version}`, dryRunInput = null, verifyOutputs = {}, steps = {} } = {}) {
  return {
    github: { event_name: event, ref_type: refType, ref_name: refName, token: 'ghs_fake', actor: 'someone', sha: 'c0ffee' },
    inputs: { 'dry-run': dryRunInput },
    needs: { verify: { outputs: verifyOutputs, result: 'success' } },
    steps,
    runner: { os: 'Linux' }
  };
}

const FAKE_NPM = String.raw`#!/usr/bin/env bash
# Fake npm: logs "<args>" (and whether a token was in the env) to $FAKE_LOG.
echo "npm $* | NODE_AUTH_TOKEN=$NODE_AUTH_TOKEN NPM_TOKEN=$NPM_TOKEN" >> "$FAKE_LOG"
case "$1" in
  --version) cat "$FAKE_NPM_VERSION_FILE" ;;
  install|i)
    if [ -n "$FAKE_NPM_INSTALLS" ]; then echo "$FAKE_NPM_INSTALLS" > "$FAKE_NPM_VERSION_FILE"; fi ;;
  view)
    if [ -n "$FAKE_NPM_VIEW_ERR" ]; then echo "$FAKE_NPM_VIEW_ERR" >&2; exit 1; fi
    if [ -n "$FAKE_NPM_VIEW" ]; then echo "$FAKE_NPM_VIEW"; fi ;;
  publish|pack) ;;
  *) echo "fake npm: unexpected $1" >&2; exit 99 ;;
esac
`;

const FAKE_GH = String.raw`#!/usr/bin/env bash
# Fake gh: logs its arguments. "release view" and "api .../git/ref/..." exit as told;
# "api .../matching-refs/..." prints $FAKE_GH_TAGS (one ref per word); "api .../commits/<tag>"
# prints $FAKE_GH_TAG_COMMIT; writes (--method) succeed.
echo "gh $*" >> "$FAKE_LOG"
if [ "$1 $2" = "release view" ]; then exit "$FAKE_GH_RELEASE_EXISTS"; fi
if [ "$1 $2" = "attestation verify" ]; then exit "$FAKE_GH_ATTEST_EXIT"; fi
if [ "$1" = api ]; then
  case "$*" in
    *--method*) exit 0 ;;
    *matching-refs*) for ref in $FAKE_GH_TAGS; do echo "$ref"; done; exit 0 ;;
    *"/commits/"*) echo "$FAKE_GH_TAG_COMMIT"; exit 0 ;;
    *) exit "$FAKE_GH_REF_EXISTS" ;;
  esac
fi
exit 0
`;

const FAKE_DOCKER = String.raw`#!/usr/bin/env bash
# Fake docker: logs its arguments. "buildx imagetools inspect" fails with
# $FAKE_DOCKER_INSPECT_ERR if set, else prints a manifest with $FAKE_DOCKER_DIGEST
# ({{ json .Manifest }}) or $FAKE_DOCKER_IMAGE_JSON ({{ json .Image }}).
echo "docker $*" >> "$FAKE_LOG"
if [ "$1 $2 $3" = "buildx imagetools inspect" ]; then
  if [ -n "$FAKE_DOCKER_INSPECT_ERR" ]; then echo "$FAKE_DOCKER_INSPECT_ERR" >&2; exit 1; fi
  case "$*" in
    *.Manifest*) echo '{"mediaType":"application/vnd.oci.image.index.v1+json","digest":"'"$FAKE_DOCKER_DIGEST"'"}' ;;
    *.Image*) echo "$FAKE_DOCKER_IMAGE_JSON" ;;
  esac
fi
exit 0
`;

/** A temp folder with bin/ (fake npm, gh), the log, GITHUB_OUTPUT and a package.json. */
function createSandbox({ version = pkg.version } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vrt-release-'));
  const sb = {
    root,
    bin: path.join(root, 'bin'),
    work: path.join(root, 'work'),
    log: path.join(root, 'calls.log'),
    output: path.join(root, 'github-output'),
    npmVersion: path.join(root, 'npm-version'),
    calls: () => (fs.existsSync(sb.log) ? fs.readFileSync(sb.log, 'utf8').split('\n').filter(Boolean) : []),
    cleanup: () => fs.rmSync(root, { recursive: true, force: true })
  };
  fs.mkdirSync(sb.bin);
  fs.mkdirSync(sb.work);
  fs.writeFileSync(path.join(sb.bin, 'npm'), FAKE_NPM, { mode: 0o755 });
  fs.writeFileSync(path.join(sb.bin, 'gh'), FAKE_GH, { mode: 0o755 });
  fs.writeFileSync(path.join(sb.bin, 'docker'), FAKE_DOCKER, { mode: 0o755 });
  fs.writeFileSync(sb.npmVersion, '11.6.2\n');
  fs.writeFileSync(path.join(sb.work, 'package.json'), JSON.stringify({ name: 'visual-regression-ci', version }, null, 2));
  return sb;
}

/** Runs a step's bash like the runner (bash --noprofile --norc -eo pipefail), env: evaluated against `ctx`. */
async function runStep(sb, st, ctx, env = {}) {
  const script = path.join(sb.root, `step-${Math.random().toString(36).slice(2)}.sh`);
  fs.writeFileSync(script, st.run);
  fs.rmSync(sb.output, { force: true });
  const stepEnv = {
    PATH: `${sb.bin}${path.delimiter}${process.env.PATH}`,
    HOME: sb.root,
    RUNNER_TEMP: sb.root,
    GITHUB_OUTPUT: sb.output,
    GITHUB_REPOSITORY: UPSTREAM,
    GITHUB_SHA: 'c0ffee0000000000000000000000000000000000',
    FAKE_LOG: sb.log,
    FAKE_NPM_VERSION_FILE: sb.npmVersion,
    ...env
  };
  for (const [key, value] of Object.entries(st.env || {})) stepEnv[key] = interpolate(value, ctx);
  const r = await exec('bash', ['--noprofile', '--norc', '-eo', 'pipefail', script], { cwd: sb.work, env: stepEnv });
  return { ...r, out: r.stdout + r.stderr, outputs: readOutputs(sb.output) };
}

/** What verify outputs for a version (as its guard and newest steps would): the newest release unless told otherwise. */
const verified = (version, dryRun = 'false', { newest = !version.includes('-'), newestInMajor = newest } = {}) => ({
  version,
  tag: `v${version}`,
  major: version.split('.')[0],
  prerelease: String(version.includes('-')),
  'dry-run': dryRun,
  newest: String(newest),
  'newest-in-major': String(newestInMajor)
});

/** Copies the files the image is built from (and the hash script) into `dest`. */
function copyImageSources(dest) {
  for (const f of ['Dockerfile', '.dockerignore', 'package.json', 'package-lock.json', 'visual.config.json']) {
    fs.copyFileSync(path.join(REPO, f), path.join(dest, f));
  }
  fs.cpSync(path.join(REPO, 'src'), path.join(dest, 'src'), { recursive: true });
  fs.mkdirSync(path.join(dest, 'scripts'), { recursive: true });
  fs.copyFileSync(path.join(REPO, 'scripts/image-source-hash.sh'), path.join(dest, 'scripts/image-source-hash.sh'));
}

// ─── Static checks ───────────────────────────────────────────────────────────

describe('release.yml: triggers, jobs and permissions', () => {
  it('runs on version tags, and by hand with a dry-run input that defaults to true', () => {
    expect(release.on.push).toEqual({ tags: ['v*.*.*'] });
    expect(Object.keys(release.on).sort()).toEqual(['push', 'workflow_dispatch']);
    expect(release.on.workflow_dispatch.inputs).toEqual({
      'dry-run': expect.objectContaining({ type: 'boolean', default: true, required: false })
    });
  });

  it('never runs two releases at once, and never cancels one half-way; dry runs queue separately', () => {
    expect(release.concurrency['cancel-in-progress']).toBe(false);
    const group = (event, dryRun) => interpolate(release.concurrency.group, { github: { event_name: event }, inputs: { 'dry-run': dryRun } });
    expect(group('push', null)).toBe('release');
    expect(group('workflow_dispatch', false)).toBe('release'); // a manual real release
    expect(group('workflow_dispatch', true)).toBe('release-dry-run'); // can't push out a pending real release
  });

  it('has the job graph verify -> (npm, image) -> release', () => {
    expect(Object.keys(release.jobs)).toEqual(['verify', 'npm', 'image', 'release']);
    expect(verify.needs).toBeUndefined();
    expect(npm.needs).toBe('verify');
    expect(image.needs).toBe('verify');
    expect(releaseJob.needs).toEqual(['verify', 'npm', 'image']);
    for (const job of Object.values(release.jobs)) expect(job['timeout-minutes']).toBeGreaterThan(0);
  });

  it('gives each job exactly the permissions it needs (read-only by default)', () => {
    expect(release.permissions).toEqual({ contents: 'read' });
    expect(verify.permissions).toEqual({ contents: 'read' });
    expect(npm.permissions).toEqual({ contents: 'read', 'id-token': 'write' });
    expect(image.permissions).toEqual({ contents: 'read', packages: 'write', 'id-token': 'write', attestations: 'write' });
    expect(releaseJob.permissions).toEqual({ contents: 'write' });
  });

  it('uses no secrets and no npm token anywhere (trusted publishing only)', () => {
    const text = fs.readFileSync('.github/workflows/release.yml', 'utf8');
    expect(allExpressions(release).join('\n')).not.toMatch(/secrets\./);
    expect(text).not.toMatch(/NODE_AUTH_TOKEN|NPM_TOKEN|_authToken|npm login|npm adduser/i);
    for (const st of npm.steps) {
      expect(st.env || {}, st.name).not.toHaveProperty('NODE_AUTH_TOKEN');
      expect(st.with || {}, st.name).not.toHaveProperty('token');
    }
    // The only token is the job's own GITHUB_TOKEN, for GHCR and the GitHub release.
    expect(allExpressions(release).filter((e) => /token/.test(e))).toEqual(Array(6).fill('github.token'));
  });

  it('pins every action to a full commit SHA, with a comment naming its version (Node 24 majors)', () => {
    const uses = Object.values(release.jobs).flatMap((j) => j.steps.filter((s) => s.uses).map((s) => s.uses));
    for (const ref of uses) {
      expect(ref).toMatch(PINNED);
      expect(ref, ref).toMatch(/^[\w.-]+\/[\w.-]+@[0-9a-f]{40}$/);
    }
    const lines = fs.readFileSync('.github/workflows/release.yml', 'utf8').split('\n').filter((l) => /^\s+(- )?uses: /.test(l));
    expect(lines).toHaveLength(uses.length);
    const pinned = lines.map((l) => l.match(/uses: ([\w.-]+\/[\w.-]+)@[0-9a-f]{40} # (v\d+)\.\d+\.\d+$/)).map((m, i) => (m ? `${m[1]}@${m[2]}` : lines[i]));
    expect([...new Set(pinned)].sort()).toEqual([
      'actions/attest-build-provenance@v4',
      'actions/checkout@v6',
      'actions/setup-node@v6',
      'docker/build-push-action@v7',
      'docker/login-action@v4',
      'docker/setup-buildx-action@v4'
    ]);
  });

  it('Dependabot proposes weekly updates of the pinned actions', () => {
    const config = YAML.parse(fs.readFileSync('.github/dependabot.yml', 'utf8'));
    expect(config.version).toBe(2);
    expect(config.updates).toContainEqual(expect.objectContaining({ 'package-ecosystem': 'github-actions', directory: '/', schedule: { interval: 'weekly' } }));
  });

  it('never puts an expression inside a script: values reach run: only through env:', () => {
    for (const job of Object.values(release.jobs)) {
      for (const st of job.steps) {
        if (st.run) expect(st.run, st.name).not.toMatch(/\$\{\{/);
        const rest = Object.fromEntries(Object.entries(st).filter(([key]) => !['env', 'with', 'if'].includes(key)));
        expect(allExpressions(rest), st.name).toEqual([]);
        if (st.run) expect(st.shell ?? 'bash', st.name).toBe('bash'); // ubuntu-latest's default
      }
    }
  });

  it('checks out without persisted credentials (verify with the full history, for the main check), and the release job not at all', () => {
    for (const job of [npm, image]) {
      expect(job.steps[0]).toMatchObject({ name: 'Checkout Repository', with: { 'persist-credentials': false } });
      expect(job.steps[0].uses).toMatch(/^actions\/checkout@/);
    }
    expect(verify.steps[0]).toMatchObject({ name: 'Checkout Repository', with: { 'persist-credentials': false, 'fetch-depth': 0 } });
    expect(releaseJob.steps.some((s) => s.uses?.startsWith('actions/checkout'))).toBe(false);
  });

  it('never uses a dependency cache in a release (setup-node package-manager-cache: false)', () => {
    for (const job of [verify, npm]) {
      const node = job.steps.find((s) => s.uses?.startsWith('actions/setup-node@'));
      expect(node.with['package-manager-cache']).toBe(false);
      expect(node.with).not.toHaveProperty('cache');
    }
    expect(JSON.stringify(image)).not.toMatch(/cache-from|cache-to/);
  });
});

describe('release.yml: the release environment', () => {
  const ENV = "${{ needs.verify.outputs.dry-run == 'false' && 'release' || '' }}";

  it('runs the npm and image jobs in the environment "release" (only v* tags may deploy to it), except in a dry run', () => {
    expect(npm.environment).toBe(ENV);
    expect(image.environment).toBe(ENV);
    expect(interpolate(ENV, contextFor({ verifyOutputs: verified(pkg.version) }))).toBe('release');
    for (const dryRun of ['true', '', 'yes']) {
      expect(interpolate(ENV, contextFor({ verifyOutputs: { ...verified(pkg.version), 'dry-run': dryRun } }))).toBe('');
    }
  });

  it('verify and release need no environment', () => {
    expect(verify.environment).toBeUndefined();
    expect(releaseJob.environment).toBeUndefined();
  });
});

describe('release.yml: the verify job', () => {
  it('checks the tag first, then installs, runs the whole test suite and checks the package', () => {
    expect(verify.steps.map((s) => s.id || s.name)).toEqual([
      'Checkout Repository', 'Setup Node.js 24', 'version', 'The Tagged Commit Is on main', 'newest', 'Install Node Dependencies',
      'Install Playwright Chromium', 'Run Test Suite', 'Check the Package Contents'
    ]);
    expect(step(verify, 'Install Node Dependencies').run).toBe('npm ci');
    expect(step(verify, 'Install Playwright Chromium').run).toBe('npx playwright install --with-deps chromium');
    expect(step(verify, 'Run Test Suite').run).toBe('npm test');
    expect(step(verify, 'Check the Package Contents').run).toBe('node scripts/check-package.js');
  });

  it('the guard step gets the event, the ref and the dry-run input through env', () => {
    expect(step(verify, 'version').env).toEqual({
      EVENT_NAME: '${{ github.event_name }}',
      REF_TYPE: '${{ github.ref_type }}',
      REF_NAME: '${{ github.ref_name }}',
      INPUT_DRY_RUN: '${{ inputs.dry-run }}',
      UPSTREAM
    });
  });

  it('passes the guard\'s results on as job outputs', () => {
    expect(verify.outputs).toEqual(Object.fromEntries(
      [...['version', 'tag', 'major', 'prerelease', 'dry-run'].map((k) => [k, `\${{ steps.version.outputs.${k} }}`]),
        ...['newest', 'newest-in-major'].map((k) => [k, `\${{ steps.newest.outputs.${k} }}`])]
    ));
  });
});

describe('release.yml: the npm job', () => {
  it('sets up Node >= 22.14 with the npm registry', () => {
    const node = step(npm, 'Setup Node.js 24');
    expect(node.uses).toMatch(/^actions\/setup-node@[0-9a-f]{40}$/);
    expect(node.with['registry-url']).toBe('https://registry.npmjs.org');
    expect(Number(node.with['node-version'])).toBeGreaterThanOrEqual(24);
  });

  it('installs no dependencies in the job that can publish', () => {
    for (const st of npm.steps.filter((s) => s.run)) expect(st.run, st.name).not.toMatch(/npm (ci|install)(?! -g npm@)/);
  });

  it('makes sure of npm 11.5.1 before publishing', () => {
    expect(npm.steps.map((s) => s.name)).toEqual(['Checkout Repository', 'Setup Node.js 24', 'Use npm 11.5.1 or Newer', 'Publish to npm']);
    expect(step(npm, 'Use npm 11.5.1 or Newer').run).toContain('npm install -g npm@^11.5.1');
    expect(step(npm, 'Publish to npm').env).toEqual({
      VERSION: '${{ needs.verify.outputs.version }}',
      PRERELEASE: '${{ needs.verify.outputs.prerelease }}',
      DRY_RUN: '${{ needs.verify.outputs.dry-run }}'
    });
  });
});

describe('release.yml: the image job', () => {
  it('logs in to GHCR with the job token and pushes only outside a dry run', () => {
    const login = step(image, 'Log in to GHCR');
    expect(login.uses).toMatch(/^docker\/login-action@[0-9a-f]{40}$/);
    expect(login.with).toEqual({ registry: 'ghcr.io', username: '${{ github.actor }}', password: '${{ github.token }}' });
    const build = step(image, 'Build and Push');
    expect(build.uses).toMatch(/^docker\/build-push-action@[0-9a-f]{40}$/);
    expect(build.with).toMatchObject({
      context: '.',
      push: "${{ needs.verify.outputs.dry-run == 'false' }}",
      tags: '${{ steps.meta.outputs.tags }}',
      labels: '${{ steps.meta.outputs.labels }}',
      annotations: '${{ steps.meta.outputs.annotations }}'
    });
    expect(step(image, 'Image Tags and Labels').env.IMAGE).toBe('ghcr.io/abhishek-k-33/visual-ci');
  });
});

describe('release.yml: a dry run publishes and pushes nothing', () => {
  const PUBLISHING = [[image, 'Log in to GHCR'], [image, 'Point the Moving Tags at the Published Image'], [image, 'Is the Published Image Attested'], [image, 'Attest the Image'], [image, 'Check the Published Image']];

  it.each([
    ['a manual run with the default (dry-run: true)', 'true'],
    ['any value other than exactly false', ''],
    ['an unexpected value', 'yes']
  ])('%s: GHCR login and the published-image check are skipped, the build does not push', (_, dryRun) => {
    const ctx = contextFor({
      event: 'workflow_dispatch',
      verifyOutputs: { ...verified(pkg.version), 'dry-run': dryRun },
      steps: { build: { outputs: { digest: 'sha256:x' } }, existing: { outputs: { exists: 'true' } }, attested: { outputs: { attested: 'false' } }, meta: { outputs: { 'extra-tags': 'ghcr.io/abhishek-k-33/visual-ci:0' } } }
    });
    for (const [job, name] of PUBLISHING) expect(shouldRunStep(step(job, name).if, ctx), name).toBe(false);
    expect(interpolate(step(image, 'Build and Push').with.push, ctx)).toBe('false');
  });

  it('a real release (dry-run: false) logs in and pushes', () => {
    const ctx = contextFor({
      verifyOutputs: verified(pkg.version),
      steps: { existing: { outputs: { exists: 'true' } }, attested: { outputs: { attested: 'false' } }, meta: { outputs: { 'extra-tags': 'ghcr.io/abhishek-k-33/visual-ci:0' } } }
    });
    for (const [job, name] of PUBLISHING) expect(shouldRunStep(step(job, name).if, ctx), name).toBe(true);
    expect(interpolate(step(image, 'Build and Push').with.push, ctx)).toBe('true');
  });
});

// ─── Running the steps ───────────────────────────────────────────────────────

describe('the tag guard (verify job)', { timeout: 30000 }, () => {
  let sb;
  afterEach(() => sb?.cleanup());
  const guard = step(verify, 'version');
  const run = (version, ctxOptions, env) => {
    sb = createSandbox({ version });
    return runStep(sb, guard, contextFor(ctxOptions), env);
  };

  it('a tag push of v + the package.json version: a real release, with the version, major and prerelease flag', async () => {
    const r = await run('0.9.0', { refName: 'v0.9.0' });
    expect(r.code, r.out).toBe(0);
    expect(r.outputs).toEqual({ version: '0.9.0', tag: 'v0.9.0', major: '0', prerelease: 'false', 'dry-run': 'false' });
  });

  it('a prerelease tag (v1.0.0-rc.1) is a prerelease of major 1', async () => {
    const r = await run('1.0.0-rc.1', { refName: 'v1.0.0-rc.1' });
    expect(r.code, r.out).toBe(0);
    expect(r.outputs).toEqual({ version: '1.0.0-rc.1', tag: 'v1.0.0-rc.1', major: '1', prerelease: 'true', 'dry-run': 'false' });
  });

  it('fails when the tag is not the package.json version, and says how to fix it', async () => {
    const r = await run('0.9.0', { refName: 'v0.9.1' });
    expect(r.code).toBe(1);
    expect(r.stdout).toContain('::error title=release::the tag v0.9.1 does not match the package.json version 0.9.0');
    expect(r.outputs).toEqual({});
  });

  it.each(['v0.9', '0.9.0', 'v0.9.0+build.1', 'v01.2.3', 'v1.2.3-', 'v1.2.3-rc..1', 'version-1'])('fails for a tag that is not v + a version: %s', async (tag) => {
    const r = await run(tag.replace(/^v/, ''), { refName: tag });
    expect(r.code).toBe(1);
    expect(r.stdout).toContain('::error title=release::the tag must be v followed by a version');
    expect(r.outputs).toEqual({});
  });

  it('fails for a push that is not a tag', async () => {
    const r = await run('0.9.0', { refType: 'branch', refName: 'main' });
    expect(r.code).toBe(1);
    expect(r.stdout).toContain('a release runs on a tag push');
  });

  it('a manual run on a branch is a dry run of the tag this version would get', async () => {
    for (const dryRunInput of ['true', '']) {
      const r = await run('0.9.1', { event: 'workflow_dispatch', refType: 'branch', refName: 'main', dryRunInput });
      expect(r.code, r.out).toBe(0);
      expect(r.outputs).toMatchObject({ tag: 'v0.9.1', version: '0.9.1', 'dry-run': 'true' });
    }
  });

  it('a manual dry run on a tag still checks the tag against the version', async () => {
    const ok = await run('0.9.1', { event: 'workflow_dispatch', refName: 'v0.9.1', dryRunInput: 'true' });
    expect(ok.outputs).toMatchObject({ tag: 'v0.9.1', 'dry-run': 'true' });
    const bad = await run('0.9.1', { event: 'workflow_dispatch', refName: 'v0.9.0', dryRunInput: 'true' });
    expect(bad.code).toBe(1);
  });

  it('a manual real release (dry-run: false) needs a tag', async () => {
    const branch = await run('0.9.1', { event: 'workflow_dispatch', refType: 'branch', refName: 'main', dryRunInput: 'false' });
    expect(branch.code).toBe(1);
    expect(branch.stdout).toContain('a real release (dry-run unticked) must run on a tag');
    const tag = await run('0.9.1', { event: 'workflow_dispatch', refName: 'v0.9.1', dryRunInput: 'false' });
    expect(tag.code, tag.out).toBe(0);
    expect(tag.outputs['dry-run']).toBe('false');
  });

  it('a real release only from the upstream repository (a fork can dry-run)', async () => {
    const fork = await run('0.9.0', { refName: 'v0.9.0' }, { GITHUB_REPOSITORY: 'someone/fork' });
    expect(fork.code).toBe(1);
    expect(fork.stdout).toContain(`releases are published from ${UPSTREAM} only`);
    const dry = await run('0.9.0', { event: 'workflow_dispatch', refName: 'v0.9.0', dryRunInput: 'true' }, { GITHUB_REPOSITORY: 'someone/fork' });
    expect(dry.code, dry.out).toBe(0);
  });

  it('treats the tag as data: shell syntax in it is never executed', async () => {
    const r = await run('0.9.0', { refName: 'v0.9.0$(touch pwned)' });
    expect(r.code).toBe(1);
    expect(fs.existsSync(path.join(sb.work, 'pwned'))).toBe(false);
  });
});

describe('the tagged commit must be on main (verify job)', { timeout: 30000 }, () => {
  let sb;
  let origin;
  let shas;
  const git = (cwd, ...args) => exec('git', args, { cwd, env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.com' } });
  const ancestry = step(verify, 'The Tagged Commit Is on main');

  beforeEach(async () => {
    sb = createSandbox();
    // "origin": main with two commits, and a branch with one more that was never merged.
    origin = path.join(sb.root, 'origin');
    fs.mkdirSync(origin);
    await git(origin, 'init', '-q', '-b', 'main');
    shas = {};
    for (const name of ['first', 'second']) {
      fs.writeFileSync(path.join(origin, name), name);
      await git(origin, 'add', name);
      await git(origin, 'commit', '-q', '-m', name);
      shas[name] = (await git(origin, 'rev-parse', 'HEAD')).stdout.trim();
    }
    await git(origin, 'switch', '-q', '-c', 'feature');
    fs.writeFileSync(path.join(origin, 'unmerged'), 'x');
    await git(origin, 'add', 'unmerged');
    await git(origin, 'commit', '-q', '-m', 'unmerged');
    shas.unmerged = (await git(origin, 'rev-parse', 'HEAD')).stdout.trim();
    await git(origin, 'switch', '-q', 'main');
    // The job's checkout: a clone at the tagged commit.
    fs.rmSync(sb.work, { recursive: true });
    await git(sb.root, 'clone', '-q', '--no-checkout', origin, sb.work);
    await git(sb.work, 'fetch', '-q', 'origin', 'feature');
  });
  afterEach(() => sb.cleanup());

  const run = (sha, dryRun = 'false') => runStep(sb, ancestry, contextFor({ steps: { version: { outputs: { 'dry-run': dryRun } } } }), {
    GITHUB_SHA: sha,
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_CONFIG_NOSYSTEM: '1'
  });

  it('passes for a commit on main (also an older one)', async () => {
    for (const sha of [shas.second, shas.first]) {
      const r = await run(sha);
      expect(r.code, r.out).toBe(0);
      expect(r.stdout).toContain('is on main');
    }
  });

  it('fails for a tag on a commit that is not on main', async () => {
    const r = await run(shas.unmerged);
    expect(r.code).toBe(1);
    expect(r.stdout).toContain(`::error title=release::the tagged commit ${shas.unmerged} is not on main`);
  });

  it('a dry run skips the check with a notice', async () => {
    const r = await run(shas.unmerged, 'true');
    expect(r.code, r.out).toBe(0);
    expect(r.stdout).toContain('::notice title=release::Dry run: not checking that');
  });

  it('gets the dry-run flag from the guard step', () => {
    expect(ancestry.env).toEqual({ DRY_RUN: '${{ steps.version.outputs.dry-run }}' });
  });
});

describe('npm 11.5.1 or newer (npm job)', { timeout: 30000 }, () => {
  let sb;
  beforeEach(() => { sb = createSandbox(); });
  afterEach(() => sb.cleanup());
  const ensure = step(npm, 'Use npm 11.5.1 or Newer');
  const run = (current, installs) => {
    fs.writeFileSync(sb.npmVersion, `${current}\n`);
    return runStep(sb, ensure, contextFor(), installs ? { FAKE_NPM_INSTALLS: installs } : {});
  };
  const installed = () => sb.calls().filter((c) => c.startsWith('npm install'));

  it.each(['11.5.1', '11.6.2', '11.10.0', '12.0.0'])('keeps npm %s', async (current) => {
    const r = await run(current);
    expect(r.code, r.out).toBe(0);
    expect(installed()).toEqual([]);
  });

  it.each(['10.9.2', '11.5.0', '11.4.9', '9.99.99'])('updates npm %s to ^11.5.1', async (current) => {
    const r = await run(current, '11.6.2');
    expect(r.code, r.out).toBe(0);
    expect(installed()).toEqual(['npm install -g npm@^11.5.1 | NODE_AUTH_TOKEN= NPM_TOKEN=']);
    expect(r.stdout).toContain('Now npm 11.6.2.');
  });

  it('fails when the update did not help', async () => {
    const r = await run('10.9.2');
    expect(r.code).toBe(1);
    expect(r.stdout).toContain('::error title=release::npm is still 10.9.2 after the update.');
  });
});

describe('publishing to npm (npm job)', { timeout: 30000 }, () => {
  let sb;
  afterEach(() => sb?.cleanup());
  const publish = step(npm, 'Publish to npm');
  const run = async (version, { dryRun = 'false', view = {} } = {}) => {
    sb = createSandbox({ version });
    const env = {};
    if (view.found !== undefined) env.FAKE_NPM_VIEW = view.found;
    if (view.error) env.FAKE_NPM_VIEW_ERR = view.error;
    const r = await runStep(sb, publish, contextFor({ verifyOutputs: verified(version, dryRun) }), env);
    const calls = sb.calls().map((c) => c.replace(/ \| .*$/, ''));
    return { ...r, calls, published: calls.filter((c) => c.startsWith('npm publish')) };
  };
  const E404 = 'npm error code E404\nnpm error 404 Not Found - GET https://registry.npmjs.org/visual-ci - Not found';

  it('skips a version that is already on npm (0.9.0, published by hand), and the job still succeeds', async () => {
    const r = await run('0.9.0', { view: { found: '0.9.0' } });
    expect(r.code, r.out).toBe(0);
    expect(r.calls).toEqual(['npm view visual-regression-ci@0.9.0 version']);
    expect(r.stdout).toContain('::notice title=release::visual-regression-ci@0.9.0 is already on npm: not publishing it again.');
  });

  // What npm 10 and 11 really answer for a version that does not exist (of a package that does).
  const NO_MATCH = 'npm error code E404\nnpm error 404 No match found for version 0.9.1\nnpm error 404\nnpm error 404  \'visual-regression-ci@0.9.1\' is not in this registry.';

  it('publishes a new version of a package that exists (npm view: E404 No match found for version): --access public, verbose', async () => {
    const r = await run('0.9.1', { view: { error: NO_MATCH } });
    expect(r.code, r.out).toBe(0);
    expect(r.published).toEqual(['npm publish --access public --loglevel verbose']);
  });

  it('also publishes when npm view prints nothing and exits 0 (older npm behaviour, kept as a safe case)', async () => {
    const r = await run('0.9.1', { view: { found: '' } });
    expect(r.code, r.out).toBe(0);
    expect(r.published).toEqual(['npm publish --access public --loglevel verbose']);
  });

  it('publishes when the package is not on npm at all (E404)', async () => {
    const r = await run('0.9.1', { view: { error: E404 } });
    expect(r.code, r.out).toBe(0);
    expect(r.published).toEqual(['npm publish --access public --loglevel verbose']);
  });

  it('publishes a prerelease under the dist-tag next, so latest stays on the last full release', async () => {
    const r = await run('1.0.0-rc.1', { view: { error: NO_MATCH.replaceAll('0.9.1', '1.0.0-rc.1') } });
    expect(r.code, r.out).toBe(0);
    expect(r.published).toEqual(['npm publish --access public --loglevel verbose --tag next']);
  });

  it('fails (and publishes nothing) when it cannot tell whether the version exists', async () => {
    const r = await run('0.9.1', { view: { error: 'npm error code ETIMEDOUT\nnpm error network request failed' } });
    expect(r.code).toBe(1);
    expect(r.stdout).toContain('::error title=release::could not check whether visual-regression-ci@0.9.1 is on npm');
    expect(r.published).toEqual([]);
  });

  it.each(['true', '', 'yes'])('a dry run (dry-run %j) never publishes: it only packs', async (dryRun) => {
    const r = await run('0.9.1', { dryRun, view: { error: NO_MATCH } });
    expect(r.code, r.out).toBe(0);
    expect(r.published).toEqual([]);
    expect(r.calls).toEqual(['npm view visual-regression-ci@0.9.1 version', 'npm pack --dry-run']);
    expect(r.stdout).toContain('Dry run: would run npm publish --access public --loglevel verbose for visual-regression-ci@0.9.1.');
  });

  it('never has a token in its environment', async () => {
    await run('0.9.1', { view: { error: NO_MATCH } });
    for (const line of sb.calls()) expect(line).toMatch(/\| NODE_AUTH_TOKEN= NPM_TOKEN=$/);
  });
});

describe('image tags and labels (image job)', { timeout: 30000 }, () => {
  let sb;
  afterEach(() => sb?.cleanup());
  const meta = step(image, 'Image Tags and Labels');
  const run = async (version, newest) => {
    sb = createSandbox();
    copyImageSources(sb.work);
    return runStep(sb, meta, contextFor({ verifyOutputs: verified(version, 'false', newest) }));
  };
  const hashOf = async (dir) => (await exec('bash', [path.join(dir, 'scripts/image-source-hash.sh'), dir])).stdout.trim();

  it('the newest full release: :<version>, :<major> and :latest', async () => {
    const r = await run('0.9.1');
    expect(r.code, r.out).toBe(0);
    expect(r.outputs.tags.split('\n')).toEqual([
      'ghcr.io/abhishek-k-33/visual-ci:0.9.1',
      'ghcr.io/abhishek-k-33/visual-ci:0',
      'ghcr.io/abhishek-k-33/visual-ci:latest'
    ]);
    expect(r.outputs['extra-tags'].split('\n')).toEqual(['ghcr.io/abhishek-k-33/visual-ci:0', 'ghcr.io/abhishek-k-33/visual-ci:latest']);
  });

  it('a prerelease: only :<version> (never :<major> or :latest)', async () => {
    const r = await run('1.0.0-rc.1');
    expect(r.code, r.out).toBe(0);
    expect(r.outputs.tags).toBe('ghcr.io/abhishek-k-33/visual-ci:1.0.0-rc.1');
    expect(r.outputs['extra-tags']).toBe('');
  });

  it('an older line (0.9.5 after 1.0.0 exists): :0 moves, :latest stays', async () => {
    const r = await run('0.9.5', { newest: false, newestInMajor: true });
    expect(r.outputs.tags.split('\n')).toEqual(['ghcr.io/abhishek-k-33/visual-ci:0.9.5', 'ghcr.io/abhishek-k-33/visual-ci:0']);
    expect(r.outputs['extra-tags']).toBe('ghcr.io/abhishek-k-33/visual-ci:0');
  });

  it('a re-run of an old release (0.9.1 after 0.9.2): neither :0 nor :latest moves back', async () => {
    const r = await run('0.9.1', { newest: false, newestInMajor: false });
    expect(r.outputs.tags).toBe('ghcr.io/abhishek-k-33/visual-ci:0.9.1');
    expect(r.outputs['extra-tags']).toBe('');
  });

  it('OCI labels link the package to this repository; the source-hash label is what the action compares', async () => {
    const r = await run('0.9.1');
    const labels = r.outputs.labels.split('\n');
    expect(labels).toContain('org.opencontainers.image.source=https://github.com/abhishek-k-33/Visual_Regression_Testing');
    expect(labels).toContain('org.opencontainers.image.version=0.9.1');
    expect(labels).toContain('org.opencontainers.image.revision=c0ffee0000000000000000000000000000000000');
    expect(labels).toContain('org.opencontainers.image.licenses=MIT');
    const hash = await hashOf(sb.work);
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    expect(labels).toContain(`${SOURCE_LABEL}=${hash}`);
    expect(r.outputs['source-hash']).toBe(hash);
    expect(r.outputs.annotations.split('\n')).toContain('index:org.opencontainers.image.source=https://github.com/abhishek-k-33/Visual_Regression_Testing');
    expect(r.outputs.image).toBe('ghcr.io/abhishek-k-33/visual-ci');
  });

  it('the published-image check compares the same label and the CLI version', () => {
    const check = step(image, 'Check the Published Image');
    expect(check.env.SOURCE_LABEL).toBe(SOURCE_LABEL);
    expect(check.run).toContain('node /app/src/cli/index.js --version');
  });
});

describe('is this the newest release (verify job)', { timeout: 30000 }, () => {
  let sb;
  beforeEach(() => { sb = createSandbox(); });
  afterEach(() => sb.cleanup());
  const newestStep = step(verify, 'newest');
  const TAGS = 'refs/tags/v0 refs/tags/v0.9.0 refs/tags/v0.9.1 refs/tags/v0.9.2 refs/tags/v0.10.0-rc.1 refs/tags/v1.0.0 refs/tags/v1.2.0 refs/tags/v2.0.0-rc.1 refs/tags/vnext refs/tags/v1.10';
  const run = (version, tags = TAGS) => runStep(sb, newestStep, contextFor({
    steps: { version: { outputs: { version, prerelease: String(version.includes('-')) } } }
  }), { FAKE_GH_TAGS: tags });

  it('lists the v tags of the repository through the API', async () => {
    await run('1.3.0');
    expect(sb.calls()).toEqual([`gh api --paginate repos/${UPSTREAM}/git/matching-refs/tags/v --jq .[].ref`]);
    expect(newestStep.env.GH_TOKEN).toBe('${{ github.token }}');
  });

  it.each([
    ['1.3.0', 'newer than every tag', 'true', 'true'],
    ['1.2.0', 'the newest tag itself (its own tag is listed)', 'true', 'true'],
    ['1.1.5', 'an older 1.x', 'false', 'false'],
    ['0.9.2', 'the newest 0.x, older than 1.x', 'false', 'true'],
    ['0.9.1', 'a re-run of an old 0.x', 'false', 'false'],
    ['1.10.0', 'numbers, not text (1.10 > 1.2)', 'true', 'true'],
    ['2.0.0', 'newer than a 2.0.0 prerelease', 'true', 'true']
  ])('%s (%s): newest %s, newest in its major %s', async (version, _, newest, inMajor) => {
    const r = await run(version);
    expect(r.code, r.out).toBe(0);
    expect(r.outputs).toEqual({ newest, 'newest-in-major': inMajor });
  });

  it('a prerelease is never the newest, and needs no lookup', async () => {
    const r = await run('2.0.0-rc.2');
    expect(r.outputs).toEqual({ newest: 'false', 'newest-in-major': 'false' });
    expect(sb.calls()).toEqual([]);
  });

  it('the first release (no tags yet) is the newest', async () => {
    const r = await run('0.9.0', '');
    expect(r.outputs).toEqual({ newest: 'true', 'newest-in-major': 'true' });
  });
});

describe('a version that is already published (image job)', { timeout: 30000 }, () => {
  let sb;
  afterEach(() => sb?.cleanup());
  const existing = step(image, 'Is This Version Already Published');
  const retag = step(image, 'Point the Moving Tags at the Published Image');
  const HASH = 'a'.repeat(64);
  const DIGEST = `sha256:${'d'.repeat(64)}`;
  const ctx = (dryRun = 'false', steps = {}) => contextFor({
    verifyOutputs: verified('0.9.1', dryRun),
    steps: { meta: { outputs: { image: 'ghcr.io/abhishek-k-33/visual-ci', 'source-hash': HASH, 'extra-tags': 'ghcr.io/abhishek-k-33/visual-ci:0\nghcr.io/abhishek-k-33/visual-ci:latest' } }, ...steps }
  });
  const labelled = (value) => JSON.stringify({ architecture: 'amd64', config: { Labels: { [SOURCE_LABEL]: value } } });
  const run = (env, dryRun) => {
    sb = createSandbox();
    copyImageSources(sb.work);
    fs.copyFileSync(path.join(REPO, 'scripts/image-info.sh'), path.join(sb.work, 'scripts/image-info.sh'));
    return runStep(sb, existing, ctx(dryRun), { FAKE_DOCKER_DIGEST: DIGEST, ...env });
  };

  it('not published yet: exists=false, so it is built', async () => {
    const r = await run({ FAKE_DOCKER_INSPECT_ERR: 'ERROR: ghcr.io/abhishek-k-33/visual-ci:0.9.1: not found' });
    expect(r.code, r.out).toBe(0);
    expect(r.outputs).toEqual({ exists: 'false' });
    expect(shouldRunStep(step(image, 'Build and Push').if, ctx('false', { existing: { outputs: r.outputs } }))).toBe(true);
  });

  it('published from the same files (a re-run): exists=true with its digest, looked up without pulling, so nothing is built or pushed', async () => {
    const r = await run({ FAKE_DOCKER_IMAGE_JSON: labelled(HASH) });
    expect(r.code, r.out).toBe(0);
    expect(r.outputs).toEqual({ exists: 'true', digest: DIGEST });
    expect(r.stdout).toContain('is already published from the same files');
    expect(sb.calls()).toEqual([
      'docker buildx imagetools inspect ghcr.io/abhishek-k-33/visual-ci:0.9.1 --format {{ json .Manifest }}',
      `docker buildx imagetools inspect ghcr.io/abhishek-k-33/visual-ci@${DIGEST} --format {{ json .Image }}`
    ]);
    expect(shouldRunStep(step(image, 'Build and Push').if, ctx('false', { existing: { outputs: r.outputs } }))).toBe(false);
  });

  it('reads the label from a multi-platform index too', async () => {
    const index = JSON.stringify({ 'linux/amd64': JSON.parse(labelled(HASH)), 'linux/arm64': JSON.parse(labelled('x')) });
    const r = await run({ FAKE_DOCKER_IMAGE_JSON: index });
    expect(r.outputs).toEqual({ exists: 'true', digest: DIGEST });
  });

  it('published from other files: fails, never overwrites a published version', async () => {
    const r = await run({ FAKE_DOCKER_IMAGE_JSON: labelled('b'.repeat(64)) });
    expect(r.code).toBe(1);
    expect(r.stdout).toContain('is already published, built from other files');
    expect(r.outputs).toEqual({});
  });

  it('a lookup error fails a real release, and is only a notice in a dry run', async () => {
    const real = await run({ FAKE_DOCKER_INSPECT_ERR: 'ERROR: unauthorized: authentication required' });
    expect(real.code).toBe(1);
    expect(real.stdout).toContain('could not look up ghcr.io/abhishek-k-33/visual-ci:0.9.1');
    sb.cleanup();
    const dry = await run({ FAKE_DOCKER_INSPECT_ERR: 'ERROR: unauthorized: authentication required' }, 'true');
    expect(dry.code, dry.out).toBe(0);
    expect(dry.outputs).toEqual({ exists: 'false' });
  });

  it('a re-run points only the moving tags this release may move at the published digest (registry to registry)', async () => {
    sb = createSandbox();
    const c = ctx('false', { existing: { outputs: { exists: 'true', digest: DIGEST } } });
    expect(shouldRunStep(retag.if, c)).toBe(true);
    const r = await runStep(sb, retag, c);
    expect(r.code, r.out).toBe(0);
    expect(sb.calls()).toEqual([
      `docker buildx imagetools create --tag ghcr.io/abhishek-k-33/visual-ci:0 --tag ghcr.io/abhishek-k-33/visual-ci:latest ghcr.io/abhishek-k-33/visual-ci@${DIGEST}`
    ]);
    // Nothing to move (an older release): the step does not run.
    const none = contextFor({ verifyOutputs: verified('0.9.1'), steps: { existing: { outputs: { exists: 'true' } }, meta: { outputs: { 'extra-tags': '' } } } });
    expect(shouldRunStep(retag.if, none)).toBe(false);
  });

  it('attests what it pushed (or a re-run\'s published image that has no attestation yet), pushed to the registry too', () => {
    const attest = step(image, 'Attest the Image');
    expect(attest.uses).toMatch(/^actions\/attest-build-provenance@[0-9a-f]{40}$/);
    expect(attest.with).toEqual({
      'subject-name': '${{ steps.meta.outputs.image }}',
      'subject-digest': '${{ steps.build.outputs.digest || steps.existing.outputs.digest }}',
      'push-to-registry': true,
      'create-storage-record': false
    });
    const c = (steps) => contextFor({ verifyOutputs: verified('0.9.1'), steps });
    expect(shouldRunStep(attest.if, c({ build: { outputs: { digest: DIGEST } } }))).toBe(true);
    expect(shouldRunStep(attest.if, c({ build: { outputs: {} }, attested: { outputs: { attested: 'true' } } }))).toBe(false);
    expect(shouldRunStep(attest.if, c({ build: { outputs: {} }, attested: { outputs: { attested: 'false' } } }))).toBe(true);
  });

  it.each([['0', 'true'], ['1', 'false']])('a re-run checks whether the published digest is attested by this workflow on this tag (gh exits %s: attested=%s)', async (exit, attested) => {
    sb = createSandbox();
    const st = step(image, 'Is the Published Image Attested');
    const r = await runStep(sb, st, ctx('false', { existing: { outputs: { exists: 'true', digest: DIGEST } } }), { FAKE_GH_ATTEST_EXIT: exit });
    expect(r.code, r.out).toBe(0);
    expect(r.outputs).toEqual({ attested });
    expect(sb.calls()).toEqual([
      `gh attestation verify oci://ghcr.io/abhishek-k-33/visual-ci@${DIGEST} --repo ${UPSTREAM} --signer-workflow ${UPSTREAM}/.github/workflows/release.yml --source-ref refs/tags/v0.9.1`
    ]);
  });

  it('the published-image check pulls and runs the digest that was built or found, with a timeout', () => {
    const check = step(image, 'Check the Published Image');
    expect(check.env.DIGEST).toBe('${{ steps.build.outputs.digest || steps.existing.outputs.digest }}');
    expect(check.run).toContain('ref="$IMAGE@$DIGEST"');
    expect(check.run).toContain('timeout 600 docker pull --quiet "$ref"');
    expect(check.run).toContain('gh attestation verify "oci://$ref" --repo "$GITHUB_REPOSITORY"');
  });
});

describe('the GitHub release and the major tag (release job)', { timeout: 30000 }, () => {
  let sb;
  beforeEach(() => { sb = createSandbox(); });
  afterEach(() => sb.cleanup());
  const create = step(releaseJob, 'Create the GitHub Release');
  const move = step(releaseJob, 'Move the Major Tag');
  const COMMIT = 'abcdef0123456789abcdef0123456789abcdef01';
  const run = (st, version, { dryRun = 'false', releaseExists = false, refExists = false, newest, tagCommit = COMMIT } = {}) => runStep(sb, st, contextFor({ verifyOutputs: verified(version, dryRun, newest) }), {
    FAKE_GH_RELEASE_EXISTS: releaseExists ? '0' : '1',
    FAKE_GH_REF_EXISTS: refExists ? '0' : '1',
    FAKE_GH_TAG_COMMIT: tagCommit
  });

  it('gets the job token through env', () => {
    for (const st of [create, move]) expect(st.env.GH_TOKEN).toBe('${{ github.token }}');
  });

  it('creates the release with generated notes, for the existing tag only', async () => {
    const r = await run(create, '0.9.1');
    expect(r.code, r.out).toBe(0);
    expect(sb.calls()).toEqual([
      `gh release view v0.9.1 --repo ${UPSTREAM}`,
      `gh release create v0.9.1 --repo ${UPSTREAM} --verify-tag --generate-notes --title v0.9.1`
    ]);
  });

  it('marks a prerelease as one', async () => {
    const r = await run(create, '1.0.0-rc.1');
    expect(r.code, r.out).toBe(0);
    expect(sb.calls().at(-1)).toBe(`gh release create v1.0.0-rc.1 --repo ${UPSTREAM} --verify-tag --generate-notes --title v1.0.0-rc.1 --prerelease`);
  });

  it('is idempotent: an existing release is left alone', async () => {
    const r = await run(create, '0.9.1', { releaseExists: true });
    expect(r.code, r.out).toBe(0);
    expect(sb.calls()).toEqual([`gh release view v0.9.1 --repo ${UPSTREAM}`]);
    expect(r.stdout).toContain('already exists');
  });

  it('moves an existing major tag (force) to the commit the tag names, peeled through the API (annotated tags)', async () => {
    const r = await run(move, '0.9.1', { refExists: true });
    expect(r.code, r.out).toBe(0);
    expect(sb.calls()).toEqual([
      `gh api repos/${UPSTREAM}/commits/v0.9.1 --jq .sha`,
      `gh api repos/${UPSTREAM}/git/ref/tags/v0`,
      `gh api --method PATCH repos/${UPSTREAM}/git/refs/tags/v0 -f sha=${COMMIT} -F force=true`
    ]);
  });

  it('creates the major tag the first time (v0 with 0.9.0, v1 with 1.0.0)', async () => {
    const r = await run(move, '1.0.0');
    expect(r.code, r.out).toBe(0);
    expect(sb.calls()).toEqual([
      `gh api repos/${UPSTREAM}/commits/v1.0.0 --jq .sha`,
      `gh api repos/${UPSTREAM}/git/ref/tags/v1`,
      `gh api --method POST repos/${UPSTREAM}/git/refs -f ref=refs/tags/v1 -f sha=${COMMIT}`
    ]);
  });

  it('fails without moving anything when the tag does not resolve to a commit', async () => {
    const r = await run(move, '0.9.1', { refExists: true, tagCommit: '' });
    expect(r.code).toBe(1);
    expect(r.stdout).toContain('could not resolve v0.9.1 to a commit');
    expect(sb.calls().some((c) => c.includes('--method'))).toBe(false);
  });

  it('never moves the major tag backwards (a newer release of that major exists)', async () => {
    const r = await run(move, '0.9.1', { refExists: true, newest: { newest: false, newestInMajor: false } });
    expect(r.code, r.out).toBe(0);
    expect(sb.calls()).toEqual([]);
    expect(r.stdout).toContain('A newer 0.x release exists: v0 stays where it is.');
  });

  it('an older line that is still the newest of its major (0.9.5 after 1.0.0): v0 moves, the release is not "Latest"', async () => {
    const opts = { refExists: true, newest: { newest: false, newestInMajor: true } };
    expect((await run(move, '0.9.5', opts)).code).toBe(0);
    expect(sb.calls().at(-1)).toBe(`gh api --method PATCH repos/${UPSTREAM}/git/refs/tags/v0 -f sha=${COMMIT} -F force=true`);
    expect((await run(create, '0.9.5', opts)).code).toBe(0);
    expect(sb.calls().at(-1)).toBe(`gh release create v0.9.5 --repo ${UPSTREAM} --verify-tag --generate-notes --title v0.9.5 --latest=false`);
  });

  it('never moves the major tag for a prerelease', async () => {
    const r = await run(move, '1.0.0-rc.1', { refExists: true });
    expect(r.code, r.out).toBe(0);
    expect(sb.calls()).toEqual([]);
  });

  it.each(['true', '', 'yes'])('a dry run (dry-run %j) calls gh for nothing at all', async (dryRun) => {
    expect((await run(create, '0.9.1', { dryRun })).code).toBe(0);
    expect((await run(move, '0.9.1', { dryRun })).code).toBe(0);
    expect(sb.calls()).toEqual([]);
  });
});

// ─── The version and the image source hash ───────────────────────────────────

describe('the version', () => {
  it('is a release version (0.9.x until 1.0.0), the same in package.json and package-lock.json', () => {
    expect(pkg.version).toMatch(RELEASE_VERSION);
    expect(pkg.version.startsWith('0.9.')).toBe(true); // TODO(A6): 1.0.0
    expect(lock.version).toBe(pkg.version);
    expect(lock.packages[''].version).toBe(pkg.version);
  });

  it('package.json repository.url is this repository (npm trusted publishing checks it)', () => {
    expect(pkg.repository).toEqual({ type: 'git', url: `git+https://github.com/${UPSTREAM}.git` });
  });
});

describe('scripts/image-source-hash.sh', { timeout: 30000 }, () => {
  let dir;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vrt-hash-'));
    copyImageSources(dir);
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));
  const hash = () => exec('bash', [path.join(dir, 'scripts/image-source-hash.sh'), dir]);

  it('covers the Dockerfile, .dockerignore and every source a COPY line brings in', () => {
    const script = fs.readFileSync('scripts/image-source-hash.sh', 'utf8');
    const listed = script.match(/printf '%s\\0' (.+)$/m)[1].split(' ');
    const copied = [...fs.readFileSync('Dockerfile', 'utf8').matchAll(/^COPY\s+(.+)\s+\S+$/gm)].flatMap((m) => m[1].trim().split(/\s+/));
    expect(copied.length).toBeGreaterThan(0);
    for (const source of copied) {
      const name = source.replace(/\/$/, '');
      if (name === 'src') expect(script).toContain('find src -type f');
      else expect(listed, source).toContain(name);
    }
    expect(listed).toEqual(expect.arrayContaining(['Dockerfile', '.dockerignore']));
  });

  it('is stable, and changes with any image source file', async () => {
    const first = (await hash()).stdout.trim();
    expect(first).toMatch(/^[0-9a-f]{64}$/);
    expect((await hash()).stdout.trim()).toBe(first);
    fs.appendFileSync(path.join(dir, 'src/cli/index.js'), '\n// changed\n');
    const second = (await hash()).stdout.trim();
    expect(second).not.toBe(first);
    fs.writeFileSync(path.join(dir, 'src/new file.js'), 'x');
    expect((await hash()).stdout.trim()).not.toBe(second);
  });

  it('does not depend on files outside the image (tests, docs, scripts)', async () => {
    const first = (await hash()).stdout.trim();
    fs.writeFileSync(path.join(dir, 'README.md'), 'docs');
    fs.writeFileSync(path.join(dir, 'scripts/other.js'), 'x');
    expect((await hash()).stdout.trim()).toBe(first);
  });

  it('fails with nothing on stdout when a source file is missing', async () => {
    fs.rmSync(path.join(dir, 'package-lock.json'));
    const r = await hash();
    expect(r.code).not.toBe(0);
    expect(r.stdout).toBe('');
  });

  it('the action and the release workflow use the same image name and label', () => {
    const imageStep = action.runs.steps.find((s) => s.id === 'image');
    expect(imageStep.env.PUBLISHED_IMAGE).toBe(step(image, 'Image Tags and Labels').env.IMAGE);
    expect(imageStep.env.SOURCE_LABEL).toBe(SOURCE_LABEL);
    expect(step(image, 'Image Tags and Labels').env.SOURCE_LABEL).toBe(SOURCE_LABEL);
    expect(fs.readFileSync('scripts/image-source-hash.sh', 'utf8')).toContain(SOURCE_LABEL);
  });
});

describe('RELEASING.md', () => {
  const doc = fs.existsSync('RELEASING.md') ? fs.readFileSync('RELEASING.md', 'utf8') : '';

  it('walks through the first release by hand, trusted publishing, the image and 0.9.1', () => {
    expect(doc).toMatch(/two-factor/i);
    expect(doc).toContain('npm login');
    expect(doc).toContain('npm ci && npm test && npm publish --access public');
    expect(doc).toMatch(/^npm pack --dry-run +# lists every file that would be published: read it$/m);
    expect(doc).toMatch(/any file that git does not track/);
    expect(doc).toMatch(/Trusted publish/i);
    expect(doc).toContain('abhishek-k-33');
    expect(doc).toContain('Visual_Regression_Testing');
    expect(doc).toContain('release.yml');
    expect(doc).toMatch(/2 days|two days/);
    expect(doc).toMatch(/Require two-factor authentication and disallow tokens/);
    expect(doc).toContain('git tag v0.9.0');
    expect(doc).toContain('git tag v0.9.1 && git push origin v0.9.1');
    expect(doc).toMatch(/Change visibility/);
    expect(doc).toContain('ENEEDAUTH');
    expect(doc).toMatch(/--loglevel verbose/);
    expect(doc).toMatch(/Provenance needs a \*\*public\*\* repository/);
  });

  it('the trusted publisher names the environment "release", which the user creates (clicks or gh api), plus a tag ruleset', () => {
    expect(doc).toMatch(/\| Environment name \| `release` \|/);
    expect(doc).not.toMatch(/leave it empty/i);
    expect(doc).toMatch(/^### \d+\. Create the `release` environment/m);
    expect(doc).toContain('Settings** → **Environments** → **New environment**');
    expect(doc).toContain('gh api -X PUT repos/abhishek-k-33/Visual_Regression_Testing/environments/release --input -');
    expect(doc).toContain('{"deployment_branch_policy": {"protected_branches": false, "custom_branch_policies": true}}');
    expect(doc).toContain("gh api -X POST repos/abhishek-k-33/Visual_Regression_Testing/environments/release/deployment-branch-policies -f name='v*' -f type=tag");
    expect(doc).toContain('gh api -X POST repos/abhishek-k-33/Visual_Regression_Testing/rulesets --input -');
    expect(doc).toContain('"include": ["refs/tags/v*.*.*"]');
    expect(doc).toMatch(/Rulesets\*\* → \*\*New ruleset\*\* → \*\*New tag ruleset/);
    expect(doc).toMatch(/is not on main/);
  });

  it('the first ever run of the workflow is a dry run on main, before any real tag', () => {
    const dry = doc.search(/^### \d+\. Dry run first/m);
    expect(dry).toBeGreaterThan(-1);
    const section = doc.slice(dry, doc.indexOf('\n### ', dry + 4));
    expect(section).toMatch(/Actions → Release → Run workflow/);
    expect(section).toMatch(/`main`/);
    expect(section).toMatch(/dry-run.*ticked/);
    expect(section).toMatch(/green/);
    expect(dry).toBeLessThan(doc.indexOf('git push origin v0.9.0'));
  });

  it('cites npm for the 2-day rule, bumps the version with npm version (README included), and explains retries, rollback and security keys', () => {
    expect(doc).toContain('https://docs.npmjs.com/trusted-publishers');
    expect(doc).toContain('"A newly created trusted publisher configuration must complete its first successful publish within 2 days."');
    expect(doc).toMatch(/npm version 0\.9\.1 --no-git-tag-version\n\s+git commit -am "chore: release 0\.9\.1"/);
    expect(doc).toContain('scripts/sync-readme-version.js');
    expect(doc).not.toMatch(/replace `0\.9\.0` with `0\.9\.1`/);
    expect(doc).toMatch(/\*\*Re-run failed jobs\*\*/);
    expect(doc).toMatch(/^## Rolling back$/m);
    expect(doc).toContain('npm deprecate visual-regression-ci@0.9.1');
    expect(doc).toMatch(/within \*\*72 hours\*\*/);
    expect(doc).toMatch(/can \*\*never\*\* be published again/);
    expect(doc).toMatch(/for \*\*24 hours\*\*/);
    expect(doc).toContain('git tag -f v0 v0.9.0 && git push -f origin v0');
    expect(doc).toMatch(/security key/);
  });

  it('is not shipped in the npm package', () => {
    expect(pkg.files).not.toContain('RELEASING.md');
  });
});
