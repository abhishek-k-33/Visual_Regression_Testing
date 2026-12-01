import fs from 'node:fs';
import path from 'node:path';
import { mdCode } from '../shared/text.js';
import { cliCommand as defaultCliCommand } from './invocation.js';

/** The README section on creating baselines (same Docker image as CI). */
export const BASELINES_DOCS_URL = 'https://github.com/abhishek-k-33/Visual_Regression_Testing#baselines-in-your-repo';

/**
 * Format a status string with an emoji badge for Markdown display.
 * @param {string} status
 * @returns {string}
 */
export function formatStatusBadge(status) {
  switch (status) {
    case 'MATCH':
      return '🟢 **PASSED**';
    case 'DIFF':
      return '🔴 **FAILED**';
    case 'NEW_BASELINE':
      return '🟡 **NEW BASELINE**';
    case 'MISSING_BASELINE':
      return '🔴 **MISSING BASELINE**';
    default:
      return status;
  }
}

/**
 * Generate a GitHub Flavored Markdown summary report for a visual regression test run.
 * @param {Object} options
 * @param {string} options.runId
 * @param {Object} [options.gitInfo]
 * @param {string} [options.gitInfo.branch]
 * @param {string} [options.gitInfo.commit_hash]
 * @param {number} [options.threshold=0.01]
 * @param {string|number} [options.elapsed='0']
 * @param {number} options.passedCount
 * @param {number} options.failedCount
 * @param {number} options.newBaselineCount
 * @param {Array<Object>} options.results
 * @param {boolean} [options.githubActions] - Running in GitHub Actions (default: GITHUB_ACTIONS=true)
 * @param {string} [options.cliCommand] - How to run visual-ci here (default: cliCommand())
 * @returns {string}
 */
export function generateSummaryMarkdown(options) {
  const {
    runId,
    gitInfo = {},
    threshold = 0.01,
    elapsed = '0',
    passedCount = 0,
    failedCount = 0,
    newBaselineCount = 0,
    results = [],
    githubActions = process.env.GITHUB_ACTIONS === 'true'
  } = options;

  const totalSnapshots = results.length;
  const isPassed = failedCount === 0;
  const overallBadge = isPassed
    ? '✅ **PASSED**'
    : `❌ **FAILED (${failedCount} regression${failedCount === 1 ? '' : 's'})**`;

  const thresholdPercent = (threshold * 100).toFixed(2);
  const branchName = gitInfo.branch ? mdCode(gitInfo.branch) : '_N/A_';
  const commitHash = gitInfo.commit_hash ? mdCode(gitInfo.commit_hash) : '_N/A_';

  const lines = [
    '# 📸 Visual CI Test Report',
    '',
    '| Metric | Value |',
    '| :--- | :--- |',
    `| **Run ID** | ${mdCode(runId)} |`,
    `| **Branch** | ${branchName} |`,
    `| **Commit** | ${commitHash} |`,
    `| **Overall Status** | ${overallBadge} |`,
    `| **Total Snapshots** | ${totalSnapshots} |`,
    `| **Passed (Match)** | ${passedCount} |`,
    `| **Failed (Diff)** | ${failedCount} |`,
    `| **New Baselines** | ${newBaselineCount} |`,
    `| **Execution Time** | ${elapsed}s |`,
    `| **Allowed Threshold** | ${thresholdPercent}% |`,
    '',
    '### Snapshot Breakdown',
    ''
  ];
  // "What changed" (since 1.1.0): a column only when some snapshot has a headline (the
  // PR comment's rule), so runs against baselines without sidecars keep the old table.
  const withExplanation = results.some((r) => typeof r.explanation?.headline === 'string' && r.explanation.headline !== '');
  lines.push(withExplanation
    ? '| Status | Route | Viewport | Mismatch | Details | What changed |'
    : '| Status | Route | Viewport | Mismatch | Details |');
  lines.push(withExplanation ? '| :--- | :--- | :--- | :--- | :--- | :--- |' : '| :--- | :--- | :--- | :--- | :--- |');

  for (const r of results) {
    const statusCol = formatStatusBadge(r.status);
    // Routes and viewports come from the config: a backtick or | must not break the table.
    const routeCol = mdCode(r.route);
    const viewportCol = mdCode(r.viewport);
    const mismatchCol = r.mismatchPercentage !== undefined
      ? `\`${r.mismatchPercentage.toFixed(2)}%\``
      : '`0.00%`';

    let detailsCol = 'Baseline matched';
    if (r.status === 'DIFF') {
      detailsCol = `Exceeded threshold (${thresholdPercent}%)`;
    } else if (r.status === 'NEW_BASELINE') {
      detailsCol = 'New baseline master initialized';
    } else if (r.status === 'MISSING_BASELINE') {
      detailsCol = 'No committed baseline (run with --update-baselines and commit it)';
    }

    let whatCol = '';
    if (withExplanation) {
      // The headline quotes the page (selectors, values): a code span, like the routes.
      const e = r.explanation;
      const what = !e ? null : e.headline || (e.status === 'unavailable' ? `not available (${e.unavailable_reason})` : e.status);
      whatCol = ` ${what ? mdCode(what) : '—'} |`;
    }
    lines.push(`| ${statusCol} | ${routeCol} | ${viewportCol} | ${mismatchCol} | ${detailsCol} |${whatCol}`);
  }

  lines.push('');

  if (!isPassed) {
    lines.push('> ⚠️ **Action Required:** Visual differences were detected.');
    lines.push('> - Review diff screenshots uploaded in the **`visual-regression-diffs`** workflow artifact.');
    lines.push('> - Or inspect interactively on the local dashboard: `http://localhost:4000/runs/' + runId + '`.');
    if (githubActions) {
      // Most readers don't have visual-ci installed, and baselines must come from the same
      // Docker image CI uses: point at the action's input, never at a bare `npx visual-ci`.
      lines.push(`> - If changes are intended, create new baselines with the action's \`update-baselines: true\` input (they are rendered in the same Docker image as this check) and commit them: see [Baselines in your repo](${BASELINES_DOCS_URL}).`);
    } else {
      const command = `${options.cliCommand ?? defaultCliCommand()} test --update-baselines`;
      lines.push(`> - If changes are intended, update the baselines with ${mdCode(command, { table: false })} and commit them.`);
    }
    lines.push('');
  } else {
    lines.push('> ✨ **All snapshots passed!** No unexpected visual regressions detected.');
    lines.push('');
  }

  return lines.join('\n');
}

/**
 * Write summary markdown to disk and append to GITHUB_STEP_SUMMARY if available.
 * @param {string} markdown
 * @param {Object} options
 * @param {string} options.runsDir
 * @param {string} [options.summaryFileName='summary.md']
 * @returns {{ runSummaryPath: string|null, stepSummaryWritten: boolean }} runSummaryPath is
 *   null when the summary could not be written
 */
export function writeSummaryReport(markdown, options = {}) {
  const { runsDir, summaryFileName = 'summary.md' } = options;
  let runSummaryPath = null;
  let stepSummaryWritten = false;

  if (runsDir) {
    const target = path.join(runsDir, summaryFileName);
    try {
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, markdown, 'utf8');
      runSummaryPath = target; // only once it exists
    } catch (err) {
      console.warn(`  [WARN] Failed to write summary to ${target}: ${err.message}`);
    }
  }

  // Also write to GitHub Actions step summary if running in CI
  const githubStepSummary = process.env.GITHUB_STEP_SUMMARY;
  if (githubStepSummary) {
    try {
      fs.appendFileSync(githubStepSummary, `\n${markdown}\n`, 'utf8');
      stepSummaryWritten = true;
    } catch (err) {
      console.warn(`  [WARN] Failed to write to GITHUB_STEP_SUMMARY: ${err.message}`);
    }
  }

  return { runSummaryPath, stepSummaryWritten };
}
