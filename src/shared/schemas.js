/**
 * Validators for the JSON files visual-ci writes next to its screenshots, shared by the
 * CLI (which checks its own output before writing it) and every reader (compare,
 * approval, later the dashboard), which must treat these files as untrusted: they
 * travel in CI artifacts and in the repository.
 *
 * Plain JavaScript; the only import is ./text.js, which has none.
 */

import { UNSAFE_CHARS } from './text.js';

export const STYLES_SCHEMA = 'visual-ci-styles';
export const STYLES_VERSION = 1;

/**
 * Bounds of a visual-ci-styles v1 sidecar. The collector stays well inside them
 * (explain.maxElements defaults to 2000, the file to 1 MB); readers refuse anything
 * outside them.
 */
export const STYLES_LIMITS = Object.freeze({
  maxBytes: 1024 * 1024, // what the collector writes at most
  maxReadBytes: 2 * 1024 * 1024, // what a reader is willing to parse
  maxCollectedChars: 8 * 1024 * 1024, // UTF-16 code units capture accepts from the page before fitting it to maxBytes
  maxElements: 10000, // hard cap; explain.maxElements may not exceed it
  maxStyles: 10000,
  maxProps: 64,
  maxValue: 200, // code units of one computed value (longer ones are cut with "…")
  maxSelector: 200,
  maxText: 80, // code points of an element's own text
  maxSrc: 120, // code points of an <img> file name
  maxCoordinate: 10_000_000, // px, either sign
  maxDocumentSize: 10_000_000
});

const HEX_SHA256 = /^[0-9a-f]{64}$/;
const PROP_NAME = /^[a-z][a-z-]{0,63}$/;
// localName as the DOM reports it: lower case for HTML, camelCase for some SVG
// elements (clipPath), dashes for custom elements.
const TAG_NAME = /^[A-Za-z][A-Za-z0-9_.:-]{0,63}$/;

export class SchemaError extends Error {
  constructor(message) {
    super(message);
    this.name = 'SchemaError';
  }
}

const fail = (message) => {
  throw new SchemaError(message);
};

const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const codePoints = (s) => [...s].length;

function checkInt(v, where, min, max) {
  if (!Number.isSafeInteger(v) || v < min || v > max) fail(`${where} must be an integer from ${min} to ${max}.`);
}

function checkNum(v, where, min, max) {
  if (typeof v !== 'number' || !Number.isFinite(v) || v < min || v > max) fail(`${where} must be a number from ${min} to ${max}.`);
}

/** A string of 0..max units (code points with `points`), with no unsafe characters. */
function checkText(v, where, max, { points = false, allowEmpty = true } = {}) {
  if (typeof v !== 'string') fail(`${where} must be a string.`);
  const length = points ? codePoints(v) : v.length;
  if ((!allowEmpty && length === 0) || length > max) fail(`${where} must be ${allowEmpty ? 0 : 1} to ${max} characters long.`);
  if (UNSAFE_CHARS.test(v)) fail(`${where} contains a control or invisible formatting character.`);
}

function checkSize(v, where, min, max) {
  if (!isPlainObject(v)) fail(`${where} must be an object.`);
  checkInt(v.width, `${where}.width`, min, max);
  checkInt(v.height, `${where}.height`, min, max);
}

/**
 * Validates a parsed visual-ci-styles v1 sidecar: every field the format defines must
 * have the right type and stay within STYLES_LIMITS, and every index (parent, style
 * row) must point at something that exists. Unknown keys are ignored, so a later v1
 * writer may add optional fields without breaking older readers.
 *
 * @param {unknown} doc - Parsed JSON
 * @returns {object} The same object, now known to be valid
 * @throws {SchemaError} Naming the first problem found
 */
export function validateStyles(doc) {
  const L = STYLES_LIMITS;
  if (!isPlainObject(doc)) fail('a styles sidecar must be a JSON object.');
  if (doc.schema !== STYLES_SCHEMA) fail(`schema must be "${STYLES_SCHEMA}".`);
  if (doc.version !== STYLES_VERSION) fail(`unsupported version (this visual-ci understands version ${STYLES_VERSION}).`);
  if (typeof doc.png_sha256 !== 'string' || !HEX_SHA256.test(doc.png_sha256)) fail('png_sha256 must be a SHA-256 hex digest.');

  if (!isPlainObject(doc.page)) fail('page must be an object.');
  checkSize(doc.page.viewport, 'page.viewport', 1, 100000);
  checkSize(doc.page.document, 'page.document', 0, L.maxDocumentSize);

  const { props, styles, elements } = doc;
  if (!Array.isArray(props) || props.length === 0 || props.length > L.maxProps) {
    fail(`props must be an array of 1 to ${L.maxProps} property names.`);
  }
  const seen = new Set();
  props.forEach((p, i) => {
    if (typeof p !== 'string' || !PROP_NAME.test(p)) fail(`props[${i}] is not a CSS property name.`);
    if (seen.has(p)) fail(`props[${i}] is listed twice.`);
    seen.add(p);
  });

  if (!Array.isArray(styles) || styles.length > L.maxStyles) fail(`styles must be an array of at most ${L.maxStyles} rows.`);
  styles.forEach((row, i) => {
    if (!Array.isArray(row) || row.length !== props.length) fail(`styles[${i}] must have one value per property.`);
    row.forEach((value, j) => checkText(value, `styles[${i}][${j}]`, L.maxValue));
  });

  if (!Array.isArray(elements) || elements.length > L.maxElements) fail(`elements must be an array of at most ${L.maxElements} entries.`);
  elements.forEach((el, i) => {
    const at = `elements[${i}]`;
    if (!isPlainObject(el)) fail(`${at} must be an object.`);
    // Parents come first (document order), so a parent index is always smaller.
    checkInt(el.p, `${at}.p`, -1, i - 1);
    if (typeof el.tag !== 'string' || !TAG_NAME.test(el.tag)) fail(`${at}.tag is not an element name.`);
    checkText(el.sel, `${at}.sel`, L.maxSelector, { allowEmpty: false });
    if (!Array.isArray(el.box) || el.box.length !== 4) fail(`${at}.box must be [x, y, width, height].`);
    checkNum(el.box[0], `${at}.box[0]`, -L.maxCoordinate, L.maxCoordinate);
    checkNum(el.box[1], `${at}.box[1]`, -L.maxCoordinate, L.maxCoordinate);
    checkNum(el.box[2], `${at}.box[2]`, 0, L.maxCoordinate);
    checkNum(el.box[3], `${at}.box[3]`, 0, L.maxCoordinate);
    checkInt(el.s, `${at}.s`, 0, styles.length - 1);
    if (el.t !== undefined) checkText(el.t, `${at}.t`, L.maxText, { points: true });
    if (el.src !== undefined) checkText(el.src, `${at}.src`, L.maxSrc, { points: true });
  });

  if (typeof doc.truncated !== 'boolean') fail('truncated must be true or false.');
  return doc;
}

export const CHANGES_SCHEMA = 'visual-ci-changes';
export const CHANGES_VERSION = 1;

/** Bounds of a visual-ci-changes v1 document ("what changed", <name>.changes.json). */
export const CHANGES_LIMITS = Object.freeze({
  maxBytes: 256 * 1024,
  maxRegions: 20,
  maxChangesPerRegion: 10,
  maxProps: 15, // properties listed per entry
  maxString: 200, // UTF-16 units of any string
  maxCount: 1_000_000_000 // pixels, more, props_more
});

export const CHANGE_STATUSES = Object.freeze(['explained', 'partial', 'unexplained', 'unavailable']);
export const CHANGE_KINDS = Object.freeze(['style', 'text', 'resized', 'moved', 'added', 'removed', 'unexplained']);
export const CHANGE_HINTS = Object.freeze(['image', 'canvas', 'font-or-rendering', 'property-lists-differ']);
const CHANGE_REASONS = ['no-baseline-styles', 'no-current-styles', 'baseline-styles-mismatch'];
const CAUSE_KINDS = ['text', 'added'];

/** These keys (`optional` ones may be missing), and (when strict) no others. */
function checkKeysStrictly(v, where, keys, optional = [], strict = true) {
  if (!isPlainObject(v)) fail(`${where} must be an object.`);
  if (strict) for (const key of Object.keys(v)) if (!keys.includes(key) && !optional.includes(key)) fail(`${where} has an unknown key "${key}".`);
  for (const key of keys) if (!Object.hasOwn(v, key)) fail(`${where}.${key} is missing.`);
}

function checkBox(v, where) {
  const L = STYLES_LIMITS;
  if (!Array.isArray(v) || v.length !== 4) fail(`${where} must be [x, y, width, height].`);
  checkNum(v[0], `${where}[0]`, -L.maxCoordinate, L.maxCoordinate);
  checkNum(v[1], `${where}[1]`, -L.maxCoordinate, L.maxCoordinate);
  checkNum(v[2], `${where}[2]`, 0, L.maxCoordinate);
  checkNum(v[3], `${where}[3]`, 0, L.maxCoordinate);
}

const checkNullableText = (v, where) => {
  if (v !== null) checkText(v, where, CHANGES_LIMITS.maxString);
};

function checkChange(ch, at, keysOf) {
  const M = CHANGES_LIMITS;
  keysOf(ch, at, ['kind', 'selector', 'tag', 'props', 'props_more', 'text', 'box', 'move', 'cause', 'hint']);
  if (!CHANGE_KINDS.includes(ch.kind)) fail(`${at}.kind must be one of ${CHANGE_KINDS.join(', ')}.`);
  if (ch.selector === null || ch.tag === null) {
    // Only an unexplained region with no element in it has no selector.
    if (ch.kind !== 'unexplained' || ch.selector !== null || ch.tag !== null) fail(`${at}: only an unexplained entry may have no selector and tag.`);
  } else {
    checkText(ch.selector, `${at}.selector`, M.maxString, { allowEmpty: false });
    if (typeof ch.tag !== 'string' || !TAG_NAME.test(ch.tag)) fail(`${at}.tag is not an element name.`);
  }
  if (!Array.isArray(ch.props) || ch.props.length > M.maxProps) fail(`${at}.props must be an array of at most ${M.maxProps} entries.`);
  ch.props.forEach((p, j) => {
    keysOf(p, `${at}.props[${j}]`, ['name', 'from', 'to']);
    if (typeof p.name !== 'string' || !PROP_NAME.test(p.name)) fail(`${at}.props[${j}].name is not a CSS property name.`);
    checkText(p.from, `${at}.props[${j}].from`, M.maxString);
    checkText(p.to, `${at}.props[${j}].to`, M.maxString);
  });
  if ((ch.kind === 'style') !== (ch.props.length > 0)) fail(`${at}: props are listed exactly for a style entry.`);
  checkInt(ch.props_more, `${at}.props_more`, 0, M.maxCount);
  if (ch.text !== null) {
    keysOf(ch.text, `${at}.text`, ['from', 'to']);
    checkNullableText(ch.text.from, `${at}.text.from`);
    checkNullableText(ch.text.to, `${at}.text.to`);
  }
  if (ch.box !== null) {
    keysOf(ch.box, `${at}.box`, ['from', 'to']);
    if (ch.box.from === null && ch.box.to === null) fail(`${at}.box needs from or to.`);
    if (ch.box.from !== null) checkBox(ch.box.from, `${at}.box.from`);
    if (ch.box.to !== null) checkBox(ch.box.to, `${at}.box.to`);
  }
  if (ch.move !== null) {
    keysOf(ch.move, `${at}.move`, ['dx', 'dy']);
    checkNum(ch.move.dx, `${at}.move.dx`, -2 * STYLES_LIMITS.maxCoordinate, 2 * STYLES_LIMITS.maxCoordinate);
    checkNum(ch.move.dy, `${at}.move.dy`, -2 * STYLES_LIMITS.maxCoordinate, 2 * STYLES_LIMITS.maxCoordinate);
  }
  if (ch.cause !== null) {
    if (!isPlainObject(ch.cause)) fail(`${at}.cause must be an object or null.`);
    if (Object.hasOwn(ch.cause, 'kind')) {
      keysOf(ch.cause, `${at}.cause`, ['selector', 'kind']);
      if (!CAUSE_KINDS.includes(ch.cause.kind)) fail(`${at}.cause.kind must be one of ${CAUSE_KINDS.join(', ')}.`);
    } else {
      keysOf(ch.cause, `${at}.cause`, ['selector', 'prop', 'from', 'to']);
      if (typeof ch.cause.prop !== 'string' || !PROP_NAME.test(ch.cause.prop)) fail(`${at}.cause.prop is not a CSS property name.`);
      checkText(ch.cause.from, `${at}.cause.from`, M.maxString);
      checkText(ch.cause.to, `${at}.cause.to`, M.maxString);
    }
    checkText(ch.cause.selector, `${at}.cause.selector`, M.maxString, { allowEmpty: false });
    if (ch.move === null) fail(`${at}: a cause explains a move, so move must be set.`);
  }
  // What each kind needs to be told (format.js relies on these).
  const box = ch.box;
  if (ch.kind === 'text' && ch.text === null) fail(`${at}: a text entry needs text.`);
  if (ch.kind === 'moved' && ch.move === null) fail(`${at}: a moved entry needs move.`);
  if (ch.kind === 'resized' && (box === null || box.from === null || box.to === null)) fail(`${at}: a resized entry needs box.from and box.to.`);
  if (ch.kind === 'added' && (box === null || box.from !== null || box.to === null)) fail(`${at}: an added entry needs box.to (and no box.from).`);
  if (ch.kind === 'removed' && (box === null || box.from === null || box.to !== null)) fail(`${at}: a removed entry needs box.from (and no box.to).`);
  if (ch.kind === 'unexplained') {
    if (!CHANGE_HINTS.includes(ch.hint)) fail(`${at}.hint must be one of ${CHANGE_HINTS.join(', ')}.`);
  } else if (ch.hint !== null) {
    fail(`${at}.hint is only set on unexplained entries.`);
  }
}

/**
 * Validates a parsed visual-ci-changes v1 document: every known key has the right type,
 * every string is short and free of unsafe characters (the same rule as the sidecars it
 * is made from), every count and list is within CHANGES_LIMITS, each entry has what its
 * kind needs (text for text, move for moved, both boxes for resized...), and the status
 * agrees with the entries. Not checked here: the 256 KB size of the file (its writer fits
 * it, a reader checks the file size before parsing).
 *
 * strict (the default, for the writer's check of its own output) also refuses unknown
 * keys. Readers pass { strict: false }: unknown keys are ignored at every level, so a later
 * v1 writer can add optional fields.
 *
 * {
 *   schema: 'visual-ci-changes', version: 1,
 *   status: 'explained' | 'partial' | 'unexplained' | 'unavailable',
 *   unavailable_reason: null | 'no-baseline-styles' | 'no-current-styles' |
 *                       'baseline-styles-mismatch',
 *   image: { width, height, baseline_height, current_height },
 *   page_height_change: null | { from, to },
 *   page_width_change: null | { from, to },     optional (missing = null)
 *   regions: [{ id, box: [x, y, w, h], pixels, more, changes: [{
 *     kind: 'style' | 'text' | 'resized' | 'moved' | 'added' | 'removed' | 'unexplained',
 *     selector, tag,                     null only for an unexplained region without elements
 *     props: [{ name, from, to }],       style only; props_more: how many more differ
 *     text: null | { from, to },         from/to null: no text on that side
 *     box: null | { from, to },          [x, y, w, h]; from null when added, to null when removed
 *     move: null | { dx, dy },
 *     cause: null | { selector, prop, from, to } | { selector, kind: 'text' | 'added' },
 *     hint: null | 'image' | 'canvas' | 'font-or-rendering' |
 *           'property-lists-differ'      unexplained only
 *   }] }],
 *   regions_truncated, styles_truncated
 * }
 *
 * @param {unknown} doc
 * @param {{ strict?: boolean }} [options]
 * @returns {object} The same object
 * @throws {SchemaError}
 */
export function validateChanges(doc, { strict = true } = {}) {
  const M = CHANGES_LIMITS;
  const L = STYLES_LIMITS;
  const checkKeys = (v, where, keys, optional = []) => checkKeysStrictly(v, where, keys, optional, strict);
  checkKeys(doc, 'the changes document', ['schema', 'version', 'status', 'unavailable_reason', 'image', 'page_height_change', 'regions', 'regions_truncated', 'styles_truncated'], ['page_width_change']);
  if (doc.schema !== CHANGES_SCHEMA) fail(`schema must be "${CHANGES_SCHEMA}".`);
  if (doc.version !== CHANGES_VERSION) fail(`unsupported version (this visual-ci understands version ${CHANGES_VERSION}).`);
  if (!CHANGE_STATUSES.includes(doc.status)) fail(`status must be one of ${CHANGE_STATUSES.join(', ')}.`);
  if (doc.status === 'unavailable') {
    if (!CHANGE_REASONS.includes(doc.unavailable_reason)) fail(`unavailable_reason must be one of ${CHANGE_REASONS.join(', ')}.`);
  } else if (doc.unavailable_reason !== null) {
    fail('unavailable_reason must be null unless the status is unavailable.');
  }
  checkKeys(doc.image, 'image', ['width', 'height', 'baseline_height', 'current_height']);
  for (const key of ['width', 'height', 'baseline_height', 'current_height']) checkInt(doc.image[key], `image.${key}`, 0, L.maxDocumentSize);
  for (const key of ['page_height_change', 'page_width_change']) {
    const change = doc[key];
    if (change === null || (change === undefined && key === 'page_width_change')) continue;
    checkKeys(change, key, ['from', 'to']);
    checkInt(change.from, `${key}.from`, 0, L.maxDocumentSize);
    checkInt(change.to, `${key}.to`, 0, L.maxDocumentSize);
  }
  if (!Array.isArray(doc.regions) || doc.regions.length > M.maxRegions) fail(`regions must be an array of at most ${M.maxRegions} entries.`);
  const ids = new Set();
  doc.regions.forEach((region, i) => {
    const at = `regions[${i}]`;
    checkKeys(region, at, ['id', 'box', 'pixels', 'more', 'changes']);
    checkInt(region.id, `${at}.id`, 1, M.maxRegions);
    if (ids.has(region.id)) fail(`${at}.id is used twice.`);
    ids.add(region.id);
    checkBox(region.box, `${at}.box`);
    checkInt(region.pixels, `${at}.pixels`, 0, Number.MAX_SAFE_INTEGER);
    checkInt(region.more, `${at}.more`, 0, M.maxCount);
    if (!Array.isArray(region.changes) || region.changes.length > M.maxChangesPerRegion) {
      fail(`${at}.changes must be an array of at most ${M.maxChangesPerRegion} entries.`);
    }
    if (doc.status === 'unavailable' && region.changes.length > 0) fail(`${at}.changes must be empty when the status is unavailable.`);
    region.changes.forEach((ch, j) => checkChange(ch, `${at}.changes[${j}]`, checkKeys));
    if (doc.status !== 'unavailable' && region.changes.length === 0) fail(`${at}.changes: every region has entries unless the status is unavailable.`);
  });
  if (doc.status !== 'unavailable') {
    // The status the entries give (see statusOf in src/cli/explain/explain.js).
    const explained = doc.regions.filter((r) => r.changes.some((c) => c.kind !== 'unexplained')).length;
    let expected;
    if (doc.regions.length === 0) expected = doc.page_height_change || doc.page_width_change ? 'partial' : 'unexplained';
    else if (explained === doc.regions.length) expected = 'explained';
    else expected = explained > 0 ? 'partial' : 'unexplained';
    if (doc.status !== expected) fail(`status is "${doc.status}", but the entries make it "${expected}".`);
  }
  if (typeof doc.regions_truncated !== 'boolean') fail('regions_truncated must be true or false.');
  if (typeof doc.styles_truncated !== 'boolean') fail('styles_truncated must be true or false.');
  return doc;
}
