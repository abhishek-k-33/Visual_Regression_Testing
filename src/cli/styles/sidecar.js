import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { STYLES_LIMITS, STYLES_SCHEMA, STYLES_VERSION, validateStyles } from '../../shared/schemas.js';

/**
 * Styles sidecars: <name>.styles.json next to <name>.png (screenshots in runs/<id>/,
 * the per-run baseline copy in runs/<id>/baselines/, approved baselines in baselines/).
 *
 * Format visual-ci-styles v1 (validated by validateStyles in src/shared/schemas.js):
 *
 *   { schema, version: 1, png_sha256,            hash of the PNG this describes
 *     page: { viewport: {width,height}, document: {width,height} },
 *     props: [...],                              column names of every styles row
 *     styles: [[...], ...],                      interned rows of computed values
 *     elements: [{ p, tag, sel, box: [x,y,w,h], s, t?, src? }, ...],
 *     truncated }                                true: not every element (or no text) kept
 *
 * Elements are in document order; p is the index of the nearest recorded ancestor
 * (-1 for none) and s the index of the element's styles row. Each styles row and each
 * element sits on its own line, so a diff of two sidecars stays readable.
 *
 * Nothing here loads Playwright: the dashboard and the importer can use it.
 */

const sha256 = (buffer) => crypto.createHash('sha256').update(buffer).digest('hex');

/** <dir>/<name>.styles.json for <dir>/<name>.png (any case of ".png"). */
export function stylesPathFor(pngPath) {
  if (!/\.png$/i.test(pngPath)) throw new Error(`Not a .png path: ${pngPath}`);
  return pngPath.replace(/\.png$/i, '.styles.json');
}

/** Most file systems allow 255 bytes per name. */
const MAX_NAME_BYTES = 255;

/**
 * Whether a file name is short enough to exist. A screenshot name of up to 255 bytes is
 * valid, but its sidecar name is 8 bytes longer: such a screenshot simply has no sidecar.
 */
export function fitsFileName(name) {
  return Buffer.byteLength(path.basename(name)) <= MAX_NAME_BYTES;
}

/** A hidden name for a temp file or backup in `dir`, short enough for any target name. */
export function hiddenSiblingName(dir, kind) {
  return path.join(dir, `.vrt-${crypto.randomBytes(6).toString('hex')}.${kind}`);
}

/** rm -f that also accepts a name too long to exist. */
export function removeIfExists(file) {
  try {
    fs.rmSync(file, { force: true });
  } catch (err) {
    if (err.code !== 'ENAMETOOLONG') throw err;
  }
}

/**
 * The sidecar document for a collected page.
 *
 * @param {ReturnType<import('./collect.js').collectStylesInPage>} collected
 * @param {{ pngSha256: string, viewport: { width: number, height: number } }} options
 */
const clampSize = (v) => Math.min(STYLES_LIMITS.maxDocumentSize, Math.max(0, Math.round(Number(v) || 0)));

export function buildStylesDocument(collected, { pngSha256, viewport }) {
  return {
    schema: STYLES_SCHEMA,
    version: STYLES_VERSION,
    png_sha256: pngSha256,
    page: {
      viewport: { width: viewport.width, height: viewport.height },
      document: { width: clampSize(collected.document.width), height: clampSize(collected.document.height) }
    },
    props: collected.props,
    styles: collected.styles,
    elements: collected.elements,
    truncated: collected.truncated
  };
}

/** JSON with one styles row and one element per line (and a final newline). */
export function serializeStyles(doc) {
  const head = { schema: doc.schema, version: doc.version, png_sha256: doc.png_sha256, page: doc.page };
  const rows = (list) => (list.length === 0 ? '[]' : `[\n${list.map((item) => JSON.stringify(item)).join(',\n')}\n]`);
  const extra = Object.keys(doc).filter((k) => !['schema', 'version', 'png_sha256', 'page', 'props', 'styles', 'elements', 'truncated'].includes(k));
  if (extra.length) throw new Error(`Unexpected styles sidecar keys: ${extra.join(', ')}`);
  return `${JSON.stringify(head).slice(0, -1)},\n` +
    `"props":${JSON.stringify(doc.props)},\n` +
    `"styles":${rows(doc.styles)},\n` +
    `"elements":${rows(doc.elements)},\n` +
    `"truncated":${JSON.stringify(doc.truncated)}}\n`;
}

/** Keeps the first `count` elements and only the styles rows they use (re-indexed). */
function keepElements(doc, count) {
  const elements = doc.elements.slice(0, count);
  const remap = new Map();
  const styles = [];
  const kept = elements.map((el) => {
    let s = remap.get(el.s);
    if (s === undefined) {
      s = styles.length;
      styles.push(doc.styles[el.s]);
      remap.set(el.s, s);
    }
    return { ...el, s };
  });
  return { ...doc, styles, elements: kept };
}

const lineBytes = (item) => Buffer.byteLength(JSON.stringify(item)) + 2; // + ",\n"

/**
 * Makes the serialised sidecar fit in maxBytes, losing as little as possible: first the
 * texts (t) of elements from the end of the document, one by one, as many as needed;
 * then elements from the end (document order, so parent indexes stay valid) with the
 * styles rows only they used. truncated is set whenever anything was dropped.
 *
 * @param {object} doc
 * @param {number} [maxBytes=STYLES_LIMITS.maxBytes]
 * @returns {{ doc: object, text: string }} The (possibly reduced) document and its JSON
 */
export function fitStylesToLimit(doc, maxBytes = STYLES_LIMITS.maxBytes) {
  let text = serializeStyles(doc);
  let size = Buffer.byteLength(text);
  if (size <= maxBytes) return { doc, text };

  const elements = doc.elements.map((el) => ({ ...el }));
  for (let i = elements.length - 1; i >= 0 && size > maxBytes; i--) {
    if (elements[i].t === undefined) continue;
    const before = lineBytes(elements[i]);
    delete elements[i].t;
    size -= before - lineBytes(elements[i]);
  }
  let fitted = { ...doc, truncated: true, elements };
  text = serializeStyles(fitted);
  size = Buffer.byteLength(text);

  // Elements from the end; a styles row goes too once no kept element uses it.
  const uses = new Map();
  for (const el of elements) uses.set(el.s, (uses.get(el.s) || 0) + 1);
  let count = elements.length;
  while (size > maxBytes && count > 0) {
    let estimate = size;
    while (estimate > maxBytes && count > 0) {
      const el = elements[--count];
      estimate -= lineBytes(el);
      const left = uses.get(el.s) - 1;
      uses.set(el.s, left);
      if (left === 0) estimate -= lineBytes(doc.styles[el.s]);
    }
    fitted = keepElements({ ...doc, truncated: true, elements }, count);
    text = serializeStyles(fitted);
    size = Buffer.byteLength(text);
  }
  if (size > maxBytes) throw new Error('The styles sidecar cannot be made small enough.');
  return { doc: fitted, text };
}

/** Writes via a temp file + rename, so a reader never sees half a sidecar. */
export function writeStylesFile(file, text) {
  const temp = hiddenSiblingName(path.dirname(file), 'tmp');
  try {
    fs.writeFileSync(temp, text, { encoding: 'utf8', flag: 'wx' });
    fs.renameSync(temp, file);
  } catch (err) {
    fs.rmSync(temp, { force: true });
    throw err;
  }
}

/**
 * Reads and validates a sidecar. Untrusted input: refused (as unavailable, never an
 * exception) when it is missing, a symlink or not a regular file, too large, not JSON,
 * not a valid visual-ci-styles v1 document, or (with pngSha256) describes another PNG.
 *
 * @param {string} file
 * @param {{ pngSha256?: string }} [options]
 * @returns {{ available: true, styles: object, text: string } | { available: false, reason: string }}
 *   text: the exact bytes that were validated, for copying them on
 */
export function readStylesSidecar(file, { pngSha256 } = {}) {
  let st;
  try {
    st = fs.lstatSync(file);
  } catch (err) {
    if (['ENOENT', 'ENOTDIR', 'ENAMETOOLONG'].includes(err.code)) return { available: false, reason: 'missing' };
    return { available: false, reason: `unreadable (${err.code || err.message})` };
  }
  if (!st.isFile()) return { available: false, reason: st.isSymbolicLink() ? 'is a symlink' : 'not a regular file' };
  if (st.size > STYLES_LIMITS.maxReadBytes) return { available: false, reason: 'too large' };
  let doc;
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
    doc = JSON.parse(text);
  } catch (err) {
    return { available: false, reason: err instanceof SyntaxError ? 'not valid JSON' : `unreadable (${err.code || err.message})` };
  }
  try {
    validateStyles(doc);
  } catch (err) {
    return { available: false, reason: `invalid: ${err.message}` };
  }
  if (pngSha256 && doc.png_sha256 !== pngSha256) return { available: false, reason: 'stale: it describes a different screenshot' };
  return { available: true, styles: doc, text };
}

/**
 * The one rule for every "promote a screenshot" step (a new baseline, the per-run
 * baseline copy, --update-baselines): the PNG at fromPng has just been copied to toPng,
 * and the sidecar follows it. A valid sidecar of exactly that PNG is copied next to
 * toPng; otherwise any sidecar already at the destination is removed, since it would
 * describe the old image.
 *
 * With explain off (enabled: false) nothing is copied, even a valid sidecar: it holds page
 * text, and the run folder travels as a CI artifact. The destination's sidecar is removed
 * all the same (it would describe the old image, or carry data the user turned off).
 *
 * @param {string} fromPng - The PNG that was promoted
 * @param {string} toPng - Where it was copied to
 * @param {{ pngSha256?: string, enabled?: boolean }} [options] - Hash of that PNG (computed
 *   when omitted); enabled: explain.enabled (default true)
 * @returns {string|null} The destination sidecar, or null when there is none now
 */
export function promoteStylesSidecar(fromPng, toPng, { pngSha256, enabled = true } = {}) {
  const source = stylesPathFor(fromPng);
  const target = stylesPathFor(toPng);
  if (!fitsFileName(target)) return null; // can't exist: nothing to copy or remove
  if (!enabled) {
    removeIfExists(target);
    return null;
  }
  const expected = pngSha256 || sha256(fs.readFileSync(toPng));
  const read = readStylesSidecar(source, { pngSha256: expected });
  if (!read.available) {
    removeIfExists(target);
    return null;
  }
  writeStylesFile(target, read.text); // the bytes that were validated, not a second read
  return target;
}
