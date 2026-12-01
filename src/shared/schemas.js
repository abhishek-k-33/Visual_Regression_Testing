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
