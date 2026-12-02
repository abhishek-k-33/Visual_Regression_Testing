/**
 * The run page's "What changed" panel, as data for run-detail.ejs: plain-language wording
 * for each entry of a visual-ci-changes document, colour swatches, and the overlay boxes
 * drawn over the diff image (percentages of the image, computed here from validated numbers).
 *
 * Every string in the document comes from the page under test (selectors, computed values,
 * text) and stays untrusted: the template prints it with <%= %> (escaped), and nothing from
 * it ever reaches a style attribute except a colour rebuilt from three or four numbers
 * (colorSwatch) and the box percentages computed below.
 */
import { shortSelector } from '../cli/explain/format.js';

const KIND_LABELS = {
  style: 'Style',
  text: 'Text',
  moved: 'Moved',
  resized: 'Resized',
  added: 'Added',
  removed: 'Removed',
  unexplained: 'Unexplained'
};

const HINTS = {
  image: 'Pixels changed but no style did: probably the content of an image.',
  canvas: 'Pixels changed but no style did: probably a canvas drawing.',
  'font-or-rendering': 'Pixels changed but no style did: probably a font or rendering difference.',
  'property-lists-differ': 'Pixels changed but no compared style did: the baseline and the screenshot record different style properties (different visual-ci versions?). Re-capture the baseline to compare them all.'
};

const UNAVAILABLE = {
  'no-baseline-styles': 'Style details unavailable: the baseline was captured before this feature, so it has no style record. Re-capture the baseline to see what changed next time.',
  'no-current-styles': 'Style details unavailable: the styles of this screenshot could not be recorded (collecting them failed or took too long).',
  'baseline-styles-mismatch': 'Style details unavailable: the baseline\'s style record is invalid or belongs to another screenshot. Re-capture the baseline.',
  unreadable: 'Style details unavailable: the explanation file of this snapshot could not be read (it is invalid, too large or not a regular file).'
};

export const UNEXPLAINED_MESSAGE = 'No style or text difference found — likely an image, font or canvas change.';

// Chromium's serialisation of a computed colour, and nothing else: three 0-255 channels,
// plus an alpha from 0 to 1 for rgba().
const RGB = /^rgb\((\d{1,3}), (\d{1,3}), (\d{1,3})\)$/;
const RGBA = /^rgba\((\d{1,3}), (\d{1,3}), (\d{1,3}), (0|1|0?\.\d{1,6})\)$/;

/**
 * The CSS colour for a swatch of `value`, rebuilt from its numbers, or null when the value
 * is not exactly an rgb()/rgba() colour (keywords, hex, color(), oklch(), anything else).
 *
 * @param {string} value
 * @returns {string|null}
 */
export function colorSwatch(value) {
  if (typeof value !== 'string') return null;
  const m = RGB.exec(value) || RGBA.exec(value);
  if (!m) return null;
  const channels = m.slice(1, 4).map(Number);
  if (channels.some((c) => c > 255)) return null;
  if (m[4] === undefined) return `rgb(${channels.join(', ')})`;
  const alpha = Number(m[4]);
  return alpha <= 1 ? `rgba(${channels.join(', ')}, ${alpha})` : null;
}

const num = (v) => (Number.isInteger(v) ? String(v) : String(Math.round(v * 100) / 100));
const round4 = (v) => Math.round(v * 1e4) / 1e4;
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const boxSize = (box) => `${num(box[2])} × ${num(box[3])}`;

/** "14 px right, 8 px down" (zero parts left out), or "0 px" for no move at all. */
export function describeMove(dx, dy) {
  const parts = [];
  if (dx) parts.push(`${num(Math.abs(dx))} px ${dx > 0 ? 'right' : 'left'}`);
  if (dy) parts.push(`${num(Math.abs(dy))} px ${dy > 0 ? 'down' : 'up'}`);
  return parts.length ? parts.join(', ') : '0 px';
}

function causeOf(cause) {
  if (!cause) return null;
  return {
    element: shortSelector(cause.selector),
    selector: cause.selector,
    prop: cause.prop ?? null,
    from: cause.from ?? null,
    to: cause.to ?? null,
    kind: cause.kind ?? null
  };
}

function changeView(change) {
  const view = {
    kind: change.kind,
    kindLabel: KIND_LABELS[change.kind] || change.kind,
    element: change.selector ? shortSelector(change.selector) : null,
    selector: change.selector,
    props: [],
    propsMore: change.props_more || 0,
    text: null,
    move: null,
    resize: null,
    hint: null
  };
  if (change.kind === 'style') {
    view.props = change.props.map((p) => ({ name: p.name, from: p.from, to: p.to, fromSwatch: colorSwatch(p.from), toSwatch: colorSwatch(p.to) }));
  }
  if (change.kind === 'text' && change.text) view.text = { from: change.text.from, to: change.text.to };
  if (change.move && (change.kind === 'style' || change.kind === 'moved')) {
    view.move = { text: describeMove(change.move.dx, change.move.dy), cause: causeOf(change.cause) };
  }
  if (change.kind === 'resized' && change.box?.from && change.box?.to) {
    view.resize = { from: boxSize(change.box.from), to: boxSize(change.box.to) };
  }
  if (change.kind === 'unexplained') view.hint = HINTS[change.hint] || 'Pixels changed but no style or text did.';
  return view;
}

/** The region as a box in percent of the image, clamped to it; null when it can't be drawn. */
function overlayBox(box, image) {
  const { width, height } = image;
  if (!(width > 0 && height > 0)) return null;
  const x0 = clamp(box[0], 0, width);
  const y0 = clamp(box[1], 0, height);
  const x1 = clamp(box[0] + box[2], 0, width);
  const y1 = clamp(box[1] + box[3], 0, height);
  if (x1 <= x0 || y1 <= y0) return null;
  return {
    left: round4((x0 / width) * 100),
    top: round4((y0 / height) * 100),
    width: round4(((x1 - x0) / width) * 100),
    height: round4(((y1 - y0) / height) * 100)
  };
}

function notesOf(doc) {
  const notes = [];
  if (doc.page_height_change) notes.push(`Page height changed from ${num(doc.page_height_change.from)} px to ${num(doc.page_height_change.to)} px.`);
  if (doc.page_width_change) notes.push(`Page width changed from ${num(doc.page_width_change.from)} px to ${num(doc.page_width_change.to)} px.`);
  if (doc.regions_truncated) notes.push('Only the 20 largest changed regions are listed.');
  if (doc.styles_truncated) notes.push('The page has more elements than were recorded, so some changes may be missing.');
  return notes;
}

/**
 * The panel for one snapshot, or null when there is nothing to show (status "none").
 *
 * @param {{ status: string, reason: string|null, doc: object|null } | null} whatChanged
 *   snap.whatChanged from runDetailModel
 * @returns {null | {
 *   status: 'explained' | 'partial' | 'unexplained' | 'unavailable',
 *   message: string|null,
 *   summary: string|null,
 *   regions: { n: number, box: {left, top, width, height}|null, area: string, more: number, changes: object[] }[],
 *   notes: string[]
 * }}
 */
export function whatChangedPanel(whatChanged) {
  if (!whatChanged || whatChanged.status === 'none') return null;
  const { doc } = whatChanged;
  // An unavailable document still says where things changed (its regions, no entries); an
  // unreadable file (no doc) says nothing more.
  const regions = (doc ? doc.regions : []).map((region, i) => ({
    n: i + 1,
    box: overlayBox(region.box, doc.image),
    area: `${boxSize(region.box)} px at ${num(region.box[0])}, ${num(region.box[1])}`,
    more: region.more,
    changes: region.changes.map(changeView)
  }));
  if (whatChanged.status === 'unavailable') {
    return { status: 'unavailable', message: UNAVAILABLE[whatChanged.reason] || UNAVAILABLE.unreadable, summary: null, regions, notes: [] };
  }
  const count = regions.length;
  let summary = null;
  if (count > 0) {
    const unexplained = doc.regions.filter((r) => r.changes.every((c) => c.kind === 'unexplained')).length;
    summary = `${count} changed region${count === 1 ? '' : 's'}`;
    if (doc.status === 'partial' && unexplained > 0) summary += `, ${unexplained} not explained`;
    summary += '.';
  }
  return {
    status: doc.status,
    message: doc.status === 'unexplained' ? UNEXPLAINED_MESSAGE : null,
    summary,
    regions,
    notes: notesOf(doc)
  };
}
