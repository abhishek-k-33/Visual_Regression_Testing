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

/**
 * The sidecar document for a collected page.
 *
 * @param {ReturnType<import('./collect.js').collectStylesInPage>} collected
 * @param {{ pngSha256: string, viewport: { width: number, height: number } }} options
 */
export function buildStylesDocument(collected, { pngSha256, viewport }) {
  return {
    schema: STYLES_SCHEMA,
    version: STYLES_VERSION,
    png_sha256: pngSha256,
    page: {
      viewport: { width: viewport.width, height: viewport.height },
      document: { width: Math.round(collected.document.width), height: Math.round(collected.document.height) }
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

/**
 * Makes the serialised sidecar fit in maxBytes: first drops every element's text
 * (t), then elements from the end (document order, so parent indexes stay valid),
 * setting truncated whenever anything was dropped.
 *
 * @param {object} doc
 * @param {number} [maxBytes=STYLES_LIMITS.maxBytes]
 * @returns {{ doc: object, text: string }} The (possibly reduced) document and its JSON
 */
export function fitStylesToLimit(doc, maxBytes = STYLES_LIMITS.maxBytes) {
  let text = serializeStyles(doc);
  if (Buffer.byteLength(text) <= maxBytes) return { doc, text };

  const withoutText = doc.elements.map((el) => {
    const copy = { ...el };
    delete copy.t;
    return copy;
  });
  let fitted = { ...doc, truncated: true, elements: withoutText };
  text = serializeStyles(fitted);
  let count = fitted.elements.length;
  while (Buffer.byteLength(text) > maxBytes && count > 0) {
    const size = Buffer.byteLength(text);
    count = Math.min(count - 1, Math.floor(count * (maxBytes / size) * 0.98));
    const candidate = keepElements(fitted, Math.max(0, count));
    text = serializeStyles(candidate);
    if (Buffer.byteLength(text) <= maxBytes || count <= 0) fitted = candidate;
  }
  if (Buffer.byteLength(text) > maxBytes) throw new Error('The styles sidecar cannot be made small enough.');
  return { doc: fitted, text };
}

/** Writes via a temp file + rename, so a reader never sees half a sidecar. */
export function writeStylesFile(file, text) {
  const temp = path.join(path.dirname(file), `.${path.basename(file)}.${crypto.randomBytes(6).toString('hex')}.tmp`);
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
 * @returns {{ available: true, styles: object } | { available: false, reason: string }}
 */
export function readStylesSidecar(file, { pngSha256 } = {}) {
  let st;
  try {
    st = fs.lstatSync(file);
  } catch (err) {
    if (err.code === 'ENOENT' || err.code === 'ENOTDIR') return { available: false, reason: 'missing' };
    return { available: false, reason: `unreadable (${err.code || err.message})` };
  }
  if (!st.isFile()) return { available: false, reason: st.isSymbolicLink() ? 'is a symlink' : 'not a regular file' };
  if (st.size > STYLES_LIMITS.maxReadBytes) return { available: false, reason: 'too large' };
  let doc;
  try {
    doc = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (err) {
    return { available: false, reason: err instanceof SyntaxError ? 'not valid JSON' : `unreadable (${err.code || err.message})` };
  }
  try {
    validateStyles(doc);
  } catch (err) {
    return { available: false, reason: `invalid: ${err.message}` };
  }
  if (pngSha256 && doc.png_sha256 !== pngSha256) return { available: false, reason: 'stale: it describes a different screenshot' };
  return { available: true, styles: doc };
}

/**
 * The one rule for every "promote a screenshot" step (a new baseline, the per-run
 * baseline copy, --update-baselines): the PNG at fromPng has just been copied to toPng,
 * and the sidecar follows it. A valid sidecar of exactly that PNG is copied next to
 * toPng; otherwise any sidecar already at the destination is removed, since it would
 * describe the old image.
 *
 * @param {string} fromPng - The PNG that was promoted
 * @param {string} toPng - Where it was copied to
 * @param {{ pngSha256?: string }} [options] - Hash of that PNG (computed when omitted)
 * @returns {string|null} The destination sidecar, or null when there is none now
 */
export function promoteStylesSidecar(fromPng, toPng, { pngSha256 } = {}) {
  const source = stylesPathFor(fromPng);
  const target = stylesPathFor(toPng);
  if (path.resolve(source) === path.resolve(target)) return fs.existsSync(target) ? target : null;
  const expected = pngSha256 || sha256(fs.readFileSync(toPng));
  const read = readStylesSidecar(source, { pngSha256: expected });
  if (!read.available) {
    fs.rmSync(target, { force: true });
    return null;
  }
  writeStylesFile(target, fs.readFileSync(source, 'utf8'));
  return target;
}
