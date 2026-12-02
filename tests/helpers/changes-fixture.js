/**
 * visual-ci-changes v1 documents for the dashboard tests ("What changed" panel). Every
 * document built here passes validateChanges in strict mode (the writer's check), so the
 * dashboard is tested against what the CLI could really write.
 */
import fs from 'node:fs';
import path from 'node:path';
import { validateChanges } from '../../src/shared/schemas.js';

const entry = (fields) => ({
  kind: 'style', selector: 'body', tag: 'body', props: [], props_more: 0, text: null, box: null, move: null, cause: null, hint: null,
  ...fields
});

/** A style change with props [[name, from, to], ...]. */
export const styleChange = (selector, props, extra = {}) => entry({
  kind: 'style', selector, tag: selector.split(' > ').pop().split(/[.#:[]/)[0] || 'div',
  props: props.map(([name, from, to]) => ({ name, from, to })), ...extra
});

export const textChange = (selector, from, to) => entry({ kind: 'text', selector, tag: 'p', text: { from, to } });
export const movedChange = (selector, dx, dy, cause = null) => entry({
  kind: 'moved', selector, tag: 'a', move: { dx, dy }, cause, box: { from: [10, 10, 100, 20], to: [10 + dx, 10 + dy, 100, 20] }
});
export const resizedChange = (selector, from, to) => entry({ kind: 'resized', selector, tag: 'div', box: { from, to } });
export const addedChange = (selector, to = [20, 200, 80, 40]) => entry({ kind: 'added', selector, tag: 'section', box: { from: null, to } });
export const removedChange = (selector, from = [20, 200, 80, 40]) => entry({ kind: 'removed', selector, tag: 'aside', box: { from, to: null } });
export const unexplainedChange = (hint, selector = null) => entry({ kind: 'unexplained', selector, tag: selector ? 'img' : null, hint });

/**
 * A full document. The status is derived from the entries (as the CLI does), unless given.
 *
 * @param {{ regions?: { box: number[], changes: object[], more?: number }[], width?: number, height?: number,
 *   status?: string, reason?: string|null, pageHeight?: {from,to}|null, pageWidth?: {from,to}|null,
 *   regionsTruncated?: boolean, stylesTruncated?: boolean }} [spec]
 */
export function changesDoc({
  regions = [], width = 480, height = 320, status, reason = null, pageHeight = null, pageWidth = null,
  regionsTruncated = false, stylesTruncated = false
} = {}) {
  let derived = status;
  if (!derived) {
    const explained = regions.filter((r) => r.changes.some((c) => c.kind !== 'unexplained')).length;
    if (regions.length === 0) derived = pageHeight || pageWidth ? 'partial' : 'unexplained';
    else if (explained === regions.length) derived = 'explained';
    else derived = explained > 0 ? 'partial' : 'unexplained';
  }
  const doc = {
    schema: 'visual-ci-changes',
    version: 1,
    status: derived,
    unavailable_reason: derived === 'unavailable' ? reason : null,
    image: { width, height, baseline_height: height, current_height: height },
    page_height_change: pageHeight,
    page_width_change: pageWidth,
    regions: regions.map((r, i) => ({
      id: i + 1,
      box: r.box,
      pixels: Math.max(1, Math.round((r.box[2] * r.box[3]) / 2)),
      more: r.more ?? 0,
      changes: derived === 'unavailable' ? [] : r.changes
    })),
    regions_truncated: regionsTruncated,
    styles_truncated: stylesTruncated
  };
  return validateChanges(doc);
}

/** The explained document the UI tests use (480 x 320 desktop diff image of ui-fixture). */
export function explainedDoc() {
  return changesDoc({
    regions: [
      {
        box: [0, 40, 240, 50],
        changes: [
          styleChange('body > div.card > h1', [['color', 'rgb(56, 189, 248)', 'rgb(244, 63, 94)'], ['font-size', '32px', '36px']], {
            move: { dx: 0, dy: -8 },
            box: { from: [0, 48, 240, 37], to: [0, 40, 240, 37] },
            cause: { selector: 'body > div.card', prop: 'height', from: '284.63px', to: '300.63px' }
          })
        ]
      },
      {
        box: [240, 40, 240, 50],
        changes: [
          textChange('body > div.card > p', 'Hello world', 'Hello there'),
          movedChange('body > div.card > a.btn', 14, 8, { selector: 'body > div.card > p', prop: 'margin-bottom', from: '32px', to: '48px' })
        ],
        more: 2
      },
      {
        box: [100, 200, 80, 40],
        changes: [addedChange('body > section.promo'), resizedChange('body > div.card', [0, 0, 480, 284.63], [0, 0, 480, 300.63])]
      }
    ],
    pageHeight: { from: 320, to: 340 }
  });
}

/** Writes `doc` (an object, or a raw string) as <name>.changes.json next to a current PNG. */
export function writeChangesNextTo(currentPng, doc) {
  const file = currentPng.replace(/\.png$/, '.changes.json');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, typeof doc === 'string' ? doc : JSON.stringify(doc));
  return file;
}

/**
 * Gives a run made by ui-fixture's createReviewRun "What changed" files, like the CLI
 * would: card 1 ("/" desktop, DIFF) explainedDoc(), card 2 ("/about" desktop, DIFF)
 * unavailable because the baseline has no styles. Cards 0 and 3 are not DIFF.
 */
export function explainReviewRun(storageRoot, runId) {
  writeChangesNextTo(path.join(storageRoot, 'runs', runId, 'index-desktop.png'), explainedDoc());
  writeChangesNextTo(path.join(storageRoot, 'runs', runId, 'about-desktop.png'), changesDoc({
    status: 'unavailable', reason: 'no-baseline-styles', regions: [{ box: [0, 40, 480, 50], changes: [] }]
  }));
}
