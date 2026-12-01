/**
 * Short human summaries of a visual-ci-changes document: the one-line headline of the
 * --json result and the few lines the CLI prints under a failing snapshot.
 *
 * Every string in the document comes from the page under test (selectors, computed
 * values, text). It already passed validateChanges (no control or invisible formatting
 * characters), and everything returned here also goes through sanitizeForDisplay, so it
 * is safe on a terminal; Markdown output must still escape it (mdCode).
 */

import { sanitizeForDisplay, truncate } from '../../shared/text.js';

export const HEADLINE_MAX = 120;
export const LINE_MAX = 160;
export const MAX_LINES = 3;

const KIND_ORDER = { style: 0, text: 1, added: 2, removed: 3, resized: 4, moved: 5, unexplained: 6 };

/** The last step of a selector ("body > div.card > a.btn" -> "a.btn"). */
export function shortSelector(selector) {
  if (!selector) return '(no element)';
  const parts = selector.split(' > ');
  return parts[parts.length - 1];
}

const num = (v) => (Number.isInteger(v) ? String(v) : String(Math.round(v * 100) / 100));
const signed = (v) => (v > 0 ? `+${num(v)}` : num(v));

/** The entries worth telling first, across all regions, one per element. */
function topChanges(doc) {
  const all = [];
  doc.regions.forEach((region, r) => region.changes.forEach((change, i) => all.push({ change, r, i })));
  all.sort((a, b) => KIND_ORDER[a.change.kind] - KIND_ORDER[b.change.kind] || a.r - b.r || a.i - b.i);
  const seen = new Set();
  const out = [];
  for (const { change } of all) {
    const key = `${change.kind === 'unexplained' ? 'u' : 'c'}${change.selector}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(change);
  }
  return out;
}

const family = (name) => name.replace(/^(margin|padding)-(top|right|bottom|left)$/, '$1').replace(/^border-(top|right|bottom|left)-width$/, 'border-width');

/**
 * Property names for a headline, at most 3: two or more sides of one box property are
 * grouped (padding-left, padding-right -> padding), a single side keeps its name.
 */
export function propNames(change) {
  const count = new Map();
  for (const p of change.props) count.set(family(p.name), (count.get(family(p.name)) || 0) + 1);
  const names = [];
  for (const p of change.props) {
    const name = count.get(family(p.name)) > 1 ? family(p.name) : p.name;
    if (!names.includes(name)) names.push(name);
  }
  const more = names.length - 3 + (change.props_more ? 1 : 0);
  return names.slice(0, 3).join(', ') + (more > 0 ? ` +${more}` : '');
}

function shortWhat(change) {
  switch (change.kind) {
    case 'style': return propNames(change);
    case 'text': return 'text';
    case 'resized': return 'size';
    case 'moved': return change.move ? `moved ${signed(change.move.dx)},${signed(change.move.dy)}px` : 'moved';
    case 'added': return 'added';
    case 'removed': return 'removed';
    default: return `unexplained (${change.hint})`;
  }
}

/**
 * One line such as "a.btn: background-color, padding-left; h1: color" (at most 120
 * characters), or null when there is nothing to tell.
 *
 * @param {object|null} doc - visual-ci-changes document
 * @returns {string|null}
 */
export function headline(doc) {
  if (!doc || doc.status === 'unavailable') return null;
  let changes = topChanges(doc);
  const explained = changes.filter((c) => c.kind !== 'unexplained');
  if (explained.length) changes = explained;
  const parts = changes.slice(0, 4).map((c) => `${shortSelector(c.selector)}: ${shortWhat(c)}`);
  if (parts.length === 0) return pageSize(doc);
  return truncate(sanitizeForDisplay(parts.join('; ')), HEADLINE_MAX);
}

/** "page height 500 -> 600px; page width ..." for a page that changed size, else null. */
function pageSize(doc) {
  const parts = [];
  if (doc.page_height_change) parts.push(`page height ${num(doc.page_height_change.from)} -> ${num(doc.page_height_change.to)}px`);
  if (doc.page_width_change) parts.push(`page width ${num(doc.page_width_change.from)} -> ${num(doc.page_width_change.to)}px`);
  return parts.length ? parts.join('; ') : null;
}

function causeText(cause) {
  if (!cause) return '';
  const who = shortSelector(cause.selector);
  if (cause.kind === 'text') return ` (after ${who}'s text changed)`;
  if (cause.kind === 'added') return ` (after ${who} was added)`;
  return ` (after ${who} ${cause.prop} ${cause.from} -> ${cause.to})`;
}

const boxSize = (box) => `${num(box[2])}x${num(box[3])}`;
const quote = (text) => (text === null ? '(none)' : `"${text}"`);

function longWhat(change) {
  switch (change.kind) {
    case 'style': {
      const props = change.props.slice(0, 2).map((p) => `${p.name} ${p.from} -> ${p.to}`);
      const more = change.props.length - 2 + change.props_more;
      return props.join(', ') + (more > 0 ? `, +${more} more` : '') + (change.move ? `; moved ${signed(change.move.dx)},${signed(change.move.dy)}px${causeText(change.cause)}` : '');
    }
    case 'text': return `text ${quote(change.text.from)} -> ${quote(change.text.to)}`;
    case 'resized': return `resized ${boxSize(change.box.from)} -> ${boxSize(change.box.to)}`;
    case 'moved': return `moved ${signed(change.move.dx)},${signed(change.move.dy)}px${causeText(change.cause)}`;
    case 'added': return 'added';
    case 'removed': return 'removed';
    default: return {
      image: 'pixels changed but no style did (an image\'s content?)',
      canvas: 'pixels changed but no style did (canvas drawing)',
      'font-or-rendering': 'pixels changed but no style did (font or rendering)',
      'property-lists-differ': 'pixels changed but no compared style did (the sidecars record different properties)'
    }[change.hint];
  }
}

/**
 * Up to 3 short lines for the terminal (without indentation), safe to print.
 *
 * @param {object|null} doc
 * @returns {string[]}
 */
export function summaryLines(doc) {
  if (!doc) return [];
  if (doc.status === 'unavailable') return [`what changed: not available (${doc.unavailable_reason})`];
  const changes = topChanges(doc);
  const lines = changes.slice(0, MAX_LINES).map((c) => `${shortSelector(c.selector)}: ${longWhat(c)}`);
  if (lines.length === 0 && pageSize(doc)) lines.push(pageSize(doc));
  return lines.map((line) => truncate(sanitizeForDisplay(line), LINE_MAX));
}

/**
 * What the --json result says about a snapshot's explanation.
 *
 * @param {object|null} doc
 * @returns {{ status: string, unavailable_reason: string|null, regions: number, headline: string|null } | null}
 */
export function explanationSummary(doc) {
  if (!doc) return null;
  return { status: doc.status, unavailable_reason: doc.unavailable_reason, regions: doc.regions.length, headline: headline(doc) };
}
