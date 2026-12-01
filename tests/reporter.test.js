import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {
  formatStatusBadge,
  generateSummaryMarkdown,
  writeSummaryReport,
  BASELINES_DOCS_URL
} from '../src/cli/reporter.js';
import { cliCommand } from '../src/cli/invocation.js';

describe('Reporter Module (Phase 5)', () => {
  let tmpDir;
  let originalStepSummary;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'visual-ci-reporter-test-'));
    originalStepSummary = process.env.GITHUB_STEP_SUMMARY;
    // GitHub Actions sets this for every step; tests opt in explicitly
    delete process.env.GITHUB_STEP_SUMMARY;
  });

  afterEach(() => {
    if (originalStepSummary !== undefined) {
      process.env.GITHUB_STEP_SUMMARY = originalStepSummary;
    } else {
      delete process.env.GITHUB_STEP_SUMMARY;
    }
    if (fs.existsSync(tmpDir)) {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  describe('formatStatusBadge', () => {
    it('returns green badge for MATCH', () => {
      const badge = formatStatusBadge('MATCH');
      expect(badge).toContain('🟢');
      expect(badge).toContain('PASSED');
    });

    it('returns red badge for DIFF', () => {
      const badge = formatStatusBadge('DIFF');
      expect(badge).toContain('🔴');
      expect(badge).toContain('FAILED');
    });

    it('returns yellow badge for NEW_BASELINE', () => {
      const badge = formatStatusBadge('NEW_BASELINE');
      expect(badge).toContain('🟡');
      expect(badge).toContain('NEW BASELINE');
    });

    it('returns red badge for MISSING_BASELINE', () => {
      const badge = formatStatusBadge('MISSING_BASELINE');
      expect(badge).toContain('🔴');
      expect(badge).toContain('MISSING BASELINE');
    });

    it('returns raw string for unknown status', () => {
      expect(formatStatusBadge('UNKNOWN_STATUS')).toBe('UNKNOWN_STATUS');
    });
  });

  describe('generateSummaryMarkdown', () => {
    it('generates a clean markdown table for a passing test run', () => {
      const markdown = generateSummaryMarkdown({
        runId: 'run_test_123',
        gitInfo: { branch: 'main', commit_hash: 'abc1234' },
        threshold: 0.01,
        elapsed: '1.45',
        passedCount: 2,
        failedCount: 0,
        newBaselineCount: 0,
        results: [
          { route: '/', viewport: 'desktop', status: 'MATCH', mismatchPercentage: 0.0 },
          { route: '/', viewport: 'mobile', status: 'MATCH', mismatchPercentage: 0.005 }
        ]
      });

      expect(markdown).toContain('# 📸 Visual CI Test Report');
      expect(markdown).toContain('`run_test_123`');
      expect(markdown).toContain('`main`');
      expect(markdown).toContain('`abc1234`');
      expect(markdown).toContain('✅ **PASSED**');
      expect(markdown).toContain('| `desktop` | `0.00%` |');
      expect(markdown).toContain('| `mobile` | `0.01%` |');
      expect(markdown).toContain('✨ **All snapshots passed!**');
    });

    it('generates an actionable failure report when regressions occur', () => {
      const markdown = generateSummaryMarkdown({
        runId: 'run_fail_456',
        gitInfo: { branch: 'feat/new-ui', commit_hash: 'def5678' },
        threshold: 0.02,
        elapsed: '2.10',
        passedCount: 1,
        failedCount: 1,
        newBaselineCount: 0,
        results: [
          { route: '/home', viewport: 'desktop', status: 'MATCH', mismatchPercentage: 0.0 },
          { route: '/pricing', viewport: 'mobile', status: 'DIFF', mismatchPercentage: 3.85 }
        ]
      });

      expect(markdown).toContain('❌ **FAILED (1 regression)**');
      expect(markdown).toContain('| 🔴 **FAILED** | `/pricing` | `mobile` | `3.85%` |');
      expect(markdown).toContain('⚠️ **Action Required:** Visual differences were detected.');
      expect(markdown).toContain('visual-regression-diffs');
      expect(markdown).toContain('http://localhost:4000/runs/run_fail_456');
      expect(markdown).not.toContain('npm run'); // this repository's scripts: users don't have them
    });

    describe('how to update the baselines', () => {
      const failing = (extra) => generateSummaryMarkdown({
        runId: 'run_hint',
        passedCount: 0,
        failedCount: 1,
        results: [{ route: '/', viewport: 'desktop', status: 'DIFF', mismatchPercentage: 5 }],
        ...extra
      });

      it('in GitHub Actions: the action\'s update-baselines input and the README section, never a bare npx visual-ci', () => {
        const markdown = failing({ githubActions: true });
        expect(markdown).toContain("create new baselines with the action's `update-baselines: true` input");
        expect(markdown).toContain(`[Baselines in your repo](${BASELINES_DOCS_URL})`);
        expect(BASELINES_DOCS_URL).toBe('https://github.com/abhishek-k-33/Visual_Regression_Testing#baselines-in-your-repo');
        expect(markdown).not.toMatch(/npx (-y )?visual-ci/); // npx would fetch whatever owns the npm name
        expect(markdown).not.toContain('test --update-baselines');
      });

      it('GITHUB_ACTIONS=true is the default signal', () => {
        const previous = process.env.GITHUB_ACTIONS;
        try {
          process.env.GITHUB_ACTIONS = 'true';
          expect(failing()).toContain('`update-baselines: true` input');
          process.env.GITHUB_ACTIONS = 'false';
          expect(failing()).not.toContain('`update-baselines: true` input');
        } finally {
          if (previous === undefined) delete process.env.GITHUB_ACTIONS;
          else process.env.GITHUB_ACTIONS = previous;
        }
      });

      it('elsewhere: the command for how this copy of visual-ci runs (cliCommand)', () => {
        const fromCheckout = failing({ githubActions: false });
        expect(fromCheckout).toContain(`update the baselines with \`${cliCommand()} test --update-baselines\` and commit them`);
        expect(fromCheckout).toContain('`node src/cli/index.js test --update-baselines`'); // these tests run from a checkout
        expect(fromCheckout).not.toMatch(/npx (-y )?visual-ci/);
        expect(failing({ githubActions: false, cliCommand: 'npx visual-ci' })).toContain('`npx visual-ci test --update-baselines`');
      });
    });

    it('handles new baseline records gracefully', () => {
      const markdown = generateSummaryMarkdown({
        runId: 'run_new_789',
        gitInfo: {},
        threshold: 0.01,
        elapsed: '0.90',
        passedCount: 0,
        failedCount: 0,
        newBaselineCount: 1,
        results: [
          { route: '/docs', viewport: 'desktop', status: 'NEW_BASELINE', mismatchPercentage: 0.0 }
        ]
      });

      expect(markdown).toContain('🟡 **NEW BASELINE**');
      expect(markdown).toContain('New baseline master initialized');
      expect(markdown).toContain('_N/A_');
    });

    it('keeps a route or branch with backticks, | or markup inside its code span and its table cell', () => {
      const markdown = generateSummaryMarkdown({
        runId: 'run_odd',
        gitInfo: { branch: 'feat/`x`|y', commit_hash: 'abc123' },
        passedCount: 0,
        failedCount: 1,
        newBaselineCount: 0,
        results: [
          { route: '/a`b|c', viewport: 'm|``', status: 'DIFF', mismatchPercentage: 2 },
          { route: '/@user <img src=x onerror=y>\n| x |', viewport: 'desktop', status: 'MATCH', mismatchPercentage: 0 }
        ]
      });
      expect(markdown).toContain('| **Branch** | ``feat/`x`\\|y`` |');
      expect(markdown).toContain('| 🔴 **FAILED** | ``/a`b\\|c`` | ``` m\\|`` ``` | `2.00%` |');
      expect(markdown).toContain('| 🟢 **PASSED** | `/@user <img src=x onerror=y>\\u{A}\\| x \\|` | `desktop` |');
      // Every table row still has exactly its five cells (escaped pipes don't split cells).
      for (const row of markdown.split('\n').filter((l) => l.startsWith('| 🔴') || l.startsWith('| 🟢'))) {
        expect(row.replace(/\\\|/g, '').split('|')).toHaveLength(7);
      }
    });
  });

  describe('generateSummaryMarkdown: the "What changed" column (since 1.1.0)', () => {
    const base = { runId: 'r1', passedCount: 1, failedCount: 2, newBaselineCount: 0, githubActions: false, cliCommand: 'visual-ci' };
    const diff = (extra) => ({ route: '/', viewport: 'desktop', status: 'DIFF', mismatchPercentage: 2, ...extra });

    it('shows the headline as a code span, the reason when unavailable, — otherwise', () => {
      const markdown = generateSummaryMarkdown({
        ...base,
        results: [
          diff({ explanation: { status: 'partial', unavailable_reason: null, regions: 2, headline: 'h1: color | `x`' } }),
          diff({ route: '/b', explanation: { status: 'unavailable', unavailable_reason: 'no-baseline-styles', regions: 1, headline: null } }),
          { route: '/c', viewport: 'desktop', status: 'MATCH', mismatchPercentage: 0, explanation: null }
        ]
      });
      expect(markdown).toContain('| Status | Route | Viewport | Mismatch | Details | What changed |');
      expect(markdown).toContain('| :--- | :--- | :--- | :--- | :--- | :--- |');
      const rows = markdown.split('\n').filter((l) => l.startsWith('| 🔴') || l.startsWith('| 🟢'));
      expect(rows[0].endsWith('| `` h1: color \\| `x` `` |')).toBe(true);
      expect(rows[1].endsWith('| `not available (no-baseline-styles)` |')).toBe(true);
      expect(rows[2].endsWith('| Baseline matched | — |')).toBe(true);
    });

    it('is left out when nothing was explained (the table stays as before)', () => {
      const markdown = generateSummaryMarkdown({ ...base, results: [diff({})] });
      expect(markdown).toContain('| Status | Route | Viewport | Mismatch | Details |\n| :--- | :--- | :--- | :--- | :--- |');
      expect(markdown).not.toContain('What changed');
    });

    it('is left out when no row has a headline, e.g. baselines without sidecars after upgrading (review #6)', () => {
      const unavailable = (route) => diff({ route, explanation: { status: 'unavailable', unavailable_reason: 'no-baseline-styles', regions: 2, headline: null } });
      const markdown = generateSummaryMarkdown({ ...base, results: [unavailable('/'), unavailable('/b')] });
      expect(markdown).toContain('| Status | Route | Viewport | Mismatch | Details |\n| :--- | :--- | :--- | :--- | :--- |');
      expect(markdown).not.toMatch(/What changed|not available/);
    });
  });

  describe('writeSummaryReport', () => {
    it('writes summary.md into the specified runsDir', () => {
      const markdown = '# Test Report\nEverything looks good!';
      const runsDir = path.join(tmpDir, 'runs', 'run_test_write');

      const { runSummaryPath, stepSummaryWritten } = writeSummaryReport(markdown, { runsDir });

      expect(runSummaryPath).toBe(path.join(runsDir, 'summary.md'));
      expect(fs.existsSync(runSummaryPath)).toBe(true);
      expect(fs.readFileSync(runSummaryPath, 'utf8')).toBe(markdown);
      expect(stepSummaryWritten).toBe(false);
    });

    it('writes summary to custom nested path when summaryFileName includes subdirectories', () => {
      const markdown = '# Nested Summary';
      const runsDir = path.join(tmpDir, 'runs', 'nested_run');
      const { runSummaryPath } = writeSummaryReport(markdown, {
        runsDir,
        summaryFileName: 'nested/dir/custom-report.md'
      });

      expect(runSummaryPath).toBe(path.join(runsDir, 'nested/dir/custom-report.md'));
      expect(fs.existsSync(runSummaryPath)).toBe(true);
      expect(fs.readFileSync(runSummaryPath, 'utf8')).toBe(markdown);
    });

    it('returns no summary path when the summary could not be written', () => {
      const runsDir = path.join(tmpDir, 'runs', 'unwritable_run');
      fs.mkdirSync(path.join(runsDir, 'summary.md'), { recursive: true }); // a folder in the way
      const { runSummaryPath } = writeSummaryReport('# Report', { runsDir });
      expect(runSummaryPath).toBeNull();
    });

    it('appends to GITHUB_STEP_SUMMARY when the environment variable is set', () => {
      const stepSummaryFile = path.join(tmpDir, 'step_summary.md');
      fs.writeFileSync(stepSummaryFile, 'Existing CI text\n', 'utf8');
      process.env.GITHUB_STEP_SUMMARY = stepSummaryFile;

      const markdown = '## Visual CI Output';
      const runsDir = path.join(tmpDir, 'runs', 'run_ci');

      const { stepSummaryWritten } = writeSummaryReport(markdown, { runsDir });

      expect(stepSummaryWritten).toBe(true);
      const fileContent = fs.readFileSync(stepSummaryFile, 'utf8');
      expect(fileContent).toContain('Existing CI text');
      expect(fileContent).toContain('## Visual CI Output');
    });
  });
});
