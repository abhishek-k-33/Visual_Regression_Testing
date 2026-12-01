/**
 * "What changed": turns the changed regions of a diff image and the styles sidecars of
 * both screenshots into a visual-ci-changes v1 document (see validateChanges in
 * src/shared/schemas.js for the exact format).
 *
 * For every region:
 *   1. every element whose box (baseline box for the baseline page, current box for the
 *      current page) intersects the region is a candidate; elements are paired across
 *      the two pages by matchElements (match.js);
 *   2. each candidate is classified: style (computed properties that differ, compared by
 *      name over the properties both sidecars recorded; an <img> file name counts as the
 *      pseudo-property "src"), text, resized, moved, added or removed. One entry per
 *      element; `kind` is the first that applies in that order, and the other details
 *      (text, box, move) are filled in too;
 *   3. consequences are dropped so the causes stand out: an element that only moved,
 *      together with its parent, is part of the parent's group; an element that only
 *      moved or resized while something inside it changed is explained by that; a style
 *      change made only of inherited properties that an ancestor changed identically is
 *      that ancestor's; inside an added or removed element only the outermost is kept;
 *   4. for a moved element, the cause is looked for: walking up from the element, at the
 *      first level where it moved relative to its parent, an earlier sibling (or the
 *      element itself, or the parent's padding/border) whose height, margin, padding,
 *      border or text changed by the same amount (+-1 px);
 *   5. a region with no change at all gets "unexplained" entries for the elements in it,
 *      with a hint: image (an <img>/<svg>/<video> with the same file name, or an
 *      unchanged url() background), canvas, property-lists-differ (the two sidecars
 *      record different properties, e.g. written by different visual-ci versions: the
 *      change may be in a property only one of them has), or font-or-rendering;
 *   6. at most 10 entries per region (style and text first, then added, removed,
 *      resized, moved, unexplained; smaller elements first), the rest counted in `more`.
 *
 * Status: explained (every region has an entry that is not unexplained), partial (some
 * have; or no region, but the page height or width changed), unexplained (none have, or
 * no region could be found), unavailable (with
 * unavailable_reason: the regions are still listed, without entries).
 *
 * Limits: 20 regions, 10 entries per region, 15 properties per entry, 200 characters per
 * string, 256 KB for the serialised document (fitChanges trims to that).
 *
 * Pure (no file system); the only imports are match.js and src/shared.
 */

import { matchElements } from './match.js';
import { CHANGES_LIMITS, CHANGES_SCHEMA, CHANGES_VERSION } from '../../shared/schemas.js';

// No "explain-disabled": with explain off nothing is written at all.
export const UNAVAILABLE_REASONS = Object.freeze(['no-baseline-styles', 'no-current-styles', 'baseline-styles-mismatch']);

/** Thrown when the deadline passes; the caller treats it like any other explain failure. */
export class ExplainTimeoutError extends Error {
  constructor(ms) {
    super(ms === undefined ? 'explaining the changes took too long' : `explaining the changes took longer than ${ms} ms`);
    this.name = 'ExplainTimeoutError';
  }
}

const EPS = 0.5; // px: smaller box differences are rounding
const CAUSE_TOLERANCE = 1; // px
const MAX_SIBLING_SCAN = 64; // earlier siblings looked at for a cause, from where the moved group starts
const MAX_ANCESTOR_WALK = 64; // ancestors looked at for an inherited style change
const MEDIA_TAGS = new Set(['img', 'svg', 'video', 'picture']);
const INHERITED = new Set([
  'color', 'font-family', 'font-size', 'font-weight', 'font-style', 'line-height',
  'letter-spacing', 'text-align', 'text-transform', 'visibility'
]);
const KIND_ORDER = { style: 0, text: 1, added: 2, removed: 3, resized: 4, moved: 5, unexplained: 6 };
// Properties of the moved element itself, of an earlier sibling, or of the parent, that
// can push an element by the amount they changed.
const SELF_PROPS = { y: ['margin-top'], x: ['margin-left'] };
const SIBLING_PROPS = {
  y: ['margin-bottom', 'margin-top', 'padding-top', 'padding-bottom', 'border-top-width', 'border-bottom-width', 'line-height', 'font-size'],
  x: ['margin-right', 'margin-left', 'padding-left', 'padding-right', 'border-left-width', 'border-right-width']
};
const PARENT_PROPS = { y: ['padding-top', 'border-top-width'], x: ['padding-left', 'border-left-width'] };
// Listed first in an entry (what a reviewer notices first), the rest in sidecar order.
const PROP_PRIORITY = ['src', 'color', 'background-color', 'background-image', 'opacity', 'visibility', 'display'];
const priorityOf = (name) => {
  const i = PROP_PRIORITY.indexOf(name);
  return i === -1 ? PROP_PRIORITY.length : i;
};

/** At most max UTF-16 units, never ending in half a surrogate pair, with … when cut. */
export function clip(text, max = CHANGES_LIMITS.maxString) {
  const s = String(text);
  if (s.length <= max) return s;
  return `${s.slice(0, max - 1).replace(/[\uD800-\uDBFF]$/, '')}…`;
}

const round2 = (v) => Math.round(v * 100) / 100 || 0;
const px = (value) => {
  const n = Number.parseFloat(value);
  return Number.isFinite(n) && /px$/.test(String(value).trim()) ? n : null;
};
const area = (box) => box[2] * box[3];
const intersects = (box, r) => box[0] < r[0] + r[2] && box[0] + box[2] > r[0] && box[1] < r[1] + r[3] && box[1] + box[3] > r[1];

/** Lookups for one sidecar: property columns and children lists. */
function indexSide(doc) {
  const col = new Map(doc.props.map((name, i) => [name, i]));
  const children = new Map();
  const siblingIndex = new Int32Array(doc.elements.length); // position in its parent's children
  doc.elements.forEach((el, i) => {
    const list = children.get(el.p);
    if (list) {
      siblingIndex[i] = list.length;
      list.push(i);
    } else {
      children.set(el.p, [i]);
    }
  });
  const value = (i, name) => {
    const j = col.get(name);
    return j === undefined ? undefined : doc.styles[doc.elements[i].s][j];
  };
  return { doc, el: doc.elements, col, children, siblingIndex, value };
}

/** Empty document for a status without regions' entries. */
function baseDocument({ status, reason = null, image, found, stylesTruncated = false }) {
  return {
    schema: CHANGES_SCHEMA,
    version: CHANGES_VERSION,
    status,
    unavailable_reason: reason,
    image: { ...image },
    page_height_change: found.page_height_change ? { ...found.page_height_change } : null,
    page_width_change: found.page_width_change ? { ...found.page_width_change } : null,
    regions: found.regions.slice(0, CHANGES_LIMITS.maxRegions).map((r) => ({ id: r.id, box: r.box.slice(), pixels: r.pixels, more: 0, changes: [] })),
    regions_truncated: Boolean(found.regions_truncated) || found.regions.length > CHANGES_LIMITS.maxRegions,
    styles_truncated: stylesTruncated
  };
}

/**
 * The document for a snapshot whose changes can't be explained (no sidecar, a stale
 * one, explain disabled): its regions, without entries.
 *
 * @param {object} found - diffRegions() output
 * @param {object} image - { width, height, baseline_height, current_height }
 * @param {string} reason - One of UNAVAILABLE_REASONS
 */
export function unavailableChanges(found, image, reason) {
  if (!UNAVAILABLE_REASONS.includes(reason)) throw new RangeError(`unknown reason ${reason}`);
  return baseDocument({ status: 'unavailable', reason, image, found });
}

/**
 * @param {object} input
 * @param {{ regions: object[], regions_truncated: boolean, page_height_change: object|null }} input.regions -
 *   diffRegions() output
 * @param {object|null} input.baseline - Parsed, validated sidecar of the baseline (null: none)
 * @param {object|null} input.current - Parsed, validated sidecar of the current screenshot
 * @param {{ width: number, height: number, baseline_height: number, current_height: number }} input.image
 * @param {string|null} [input.unavailableReason] - Set by the caller when a sidecar was refused
 * @param {number} [input.deadline=Infinity] - Date.now() value after which ExplainTimeoutError is thrown
 * @param {number} [input.timeoutMs] - Only for the error message
 * @param {() => number} [input.now=Date.now] - Read every 256 steps of every loop
 * @param {object} [input.stats] - When given, counts causeCalls and siblingSteps (and
 *   matchElements' pass3Comparisons): for tests of the work's complexity
 * @returns {object} A visual-ci-changes v1 document (not yet size-fitted: see fitChanges)
 */
export function explainChanges({ regions: found, baseline, current, image, unavailableReason = null, deadline = Infinity, timeoutMs, now = Date.now, stats = null }) {
  if (unavailableReason) return unavailableChanges(found, image, unavailableReason);
  if (!baseline) return unavailableChanges(found, image, 'no-baseline-styles');
  if (!current) return unavailableChanges(found, image, 'no-current-styles');
  const timeout = () => {
    if (now() > deadline) throw new ExplainTimeoutError(timeoutMs);
  };
  // Every loop over elements calls step(): the deadline is checked every 256 steps, so a
  // huge or hostile page stops in time instead of finishing late.
  let steps = 0;
  const step = () => {
    if ((++steps & 255) === 0) timeout();
  };
  const count = (name, n = 1) => {
    if (stats) stats[name] = (stats[name] || 0) + n;
  };

  timeout();
  const B = indexSide(baseline);
  const C = indexSide(current);
  const match = matchElements(baseline, current, { tick: timeout, stats });
  const { baseToCur, curToBase } = match;
  timeout();

  const commonProps = baseline.props.filter((name) => C.col.has(name));
  const propsDiffer = commonProps.length !== baseline.props.length || commonProps.length !== current.props.length;
  const pairCache = new Map();

  /** Box delta of a paired current element, or null when unpaired. */
  const delta = (c) => {
    if (c === -1) return { dx: 0, dy: 0 };
    const b = curToBase[c];
    if (b === -1) return null;
    const bb = B.el[b].box;
    const cb = C.el[c].box;
    return { dx: cb[0] - bb[0], dy: cb[1] - bb[1], dw: cb[2] - bb[2], dh: cb[3] - bb[3] };
  };

  /** What changed between paired elements b and c (null: nothing). */
  function pairChange(b, c) {
    const key = `${b}:${c}`;
    if (pairCache.has(key)) return pairCache.get(key);
    const be = B.el[b];
    const ce = C.el[c];
    const props = [];
    // The border colour follows `color` when unset: only worth telling when there is a border.
    const noBorder = (side, i) => side.value(i, 'border-style') === 'none' || side.value(i, 'border-top-width') === '0px';
    const borderless = noBorder(B, b) && noBorder(C, c);
    for (const name of commonProps) {
      if (name === 'border-top-color' && borderless) continue;
      const from = B.value(b, name);
      const to = C.value(c, name);
      if (from !== to) props.push({ name, from: clip(from), to: clip(to) });
    }
    if ((be.src !== undefined || ce.src !== undefined) && be.src !== ce.src) {
      props.push({ name: 'src', from: clip(be.src ?? ''), to: clip(ce.src ?? '') });
    }
    props.sort((x, y) => priorityOf(x.name) - priorityOf(y.name)); // stable: sidecar order otherwise
    // A missing text in a truncated sidecar may just have been dropped to fit.
    const textKnown = !(be.t === undefined && baseline.truncated) && !(ce.t === undefined && current.truncated);
    const textChanged = textKnown && (be.t ?? null) !== (ce.t ?? null);
    const d = delta(c);
    const resized = Math.abs(d.dw) >= EPS || Math.abs(d.dh) >= EPS;
    const moved = Math.abs(d.dx) >= EPS || Math.abs(d.dy) >= EPS;
    let kind = null;
    if (props.length) kind = 'style';
    else if (textChanged) kind = 'text';
    else if (resized) kind = 'resized';
    else if (moved) kind = 'moved';
    const change = kind && {
      kind,
      selector: clip(ce.sel),
      tag: ce.tag,
      props: props.slice(0, CHANGES_LIMITS.maxProps),
      props_more: Math.max(0, props.length - CHANGES_LIMITS.maxProps),
      text: textChanged ? { from: be.t === undefined ? null : clip(be.t), to: ce.t === undefined ? null : clip(ce.t) } : null,
      box: resized || moved ? { from: be.box.slice(), to: ce.box.slice() } : null,
      move: moved ? { dx: round2(d.dx), dy: round2(d.dy) } : null,
      cause: null,
      hint: null
    };
    const result = change ? { change, b, c, allProps: props } : null;
    pairCache.set(key, result);
    return result;
  }

  /** The px change of a property of paired element c, or null. */
  const propDelta = (c, name) => {
    const b = curToBase[c];
    if (b === -1) return null;
    const from = B.value(b, name);
    const to = C.value(c, name);
    if (from === undefined || to === undefined || from === to) return null;
    const f = px(from);
    const t = px(to);
    return f === null || t === null ? null : { delta: t - f, from, to };
  };
  const near = (a, b) => Math.abs(a - b) <= CAUSE_TOLERANCE;

  /**
   * The children of `parent` grouped by how they moved relative to it (along `axis`):
   * groupStart[k] is the position of the first sibling of the run of consecutive siblings
   * that moved like sibling k. Built once per parent and axis (linear), so finding where
   * a pushed group starts costs nothing per element.
   */
  const groupCache = new Map();
  function groupStarts(parent, axis) {
    const key = `${parent}:${axis}`;
    let starts = groupCache.get(key);
    if (starts) return starts;
    const siblings = C.children.get(parent) || [];
    starts = new Int32Array(siblings.length);
    const up = delta(parent);
    let previous = null;
    siblings.forEach((s, k) => {
      step();
      const d = delta(s);
      const rel = d && up ? (axis === 'y' ? d.dy - up.dy : d.dx - up.dx) : null;
      starts[k] = k > 0 && rel !== null && previous !== null && Math.abs(rel - previous) < EPS ? starts[k - 1] : k;
      previous = rel;
    });
    count('siblingSteps', siblings.length);
    groupCache.set(key, starts);
    return starts;
  }

  const outOfFlow = (c) => {
    const position = C.value(c, 'position');
    return position === 'absolute' || position === 'fixed';
  };

  /** A cause among the earlier siblings of the group starting at position `start`. */
  const siblingCauseCache = new Map();
  function siblingCause(parent, axis, start, target) {
    const key = `${parent}:${axis}:${start}`;
    if (siblingCauseCache.has(key)) return siblingCauseCache.get(key);
    const siblings = C.children.get(parent) || [];
    let found = null;
    for (let k = start - 1; k >= 0 && k >= start - MAX_SIBLING_SCAN && !found; k--) {
      step();
      count('siblingSteps');
      const s = siblings[k];
      if (outOfFlow(s)) continue; // absolutely positioned or fixed: pushes nothing
      const sel = clip(C.el[s].sel);
      const sb = curToBase[s];
      if (sb === -1) {
        const size = C.el[s].box[axis === 'y' ? 3 : 2];
        if (near(size, target)) found = { selector: sel, kind: 'added' };
        continue;
      }
      for (const name of SIBLING_PROPS[axis]) {
        const p = propDelta(s, name);
        if (p && near(p.delta, target)) {
          found = { selector: sel, prop: name, from: clip(p.from), to: clip(p.to) };
          break;
        }
      }
      if (found) break;
      const sd = delta(s);
      const grow = axis === 'y' ? sd.dh : sd.dw;
      if (Math.abs(grow) >= EPS && near(grow, target)) {
        const be = B.el[sb];
        const ce = C.el[s];
        const textKnown = be.t !== undefined && ce.t !== undefined;
        if (textKnown && be.t !== ce.t) {
          found = { selector: sel, kind: 'text' };
        } else {
          const i = axis === 'y' ? 3 : 2;
          found = { selector: sel, prop: axis === 'y' ? 'height' : 'width', from: `${round2(be.box[i])}px`, to: `${round2(ce.box[i])}px` };
        }
      }
    }
    siblingCauseCache.set(key, found);
    return found;
  }

  /** Why paired element c moved, or null. */
  const causeCache = new Map();
  function findCause(c) {
    if (causeCache.has(c)) return causeCache.get(c);
    count('causeCalls');
    let result = null;
    let node = c;
    for (let depth = 0; node !== -1 && depth < 64; depth++) {
      step();
      const own = delta(node);
      if (!own) break;
      const parent = C.el[node].p;
      const up = delta(parent);
      if (!up) break;
      const rel = { y: own.dy - up.dy, x: own.dx - up.dx };
      const axis = Math.abs(rel.y) >= EPS ? 'y' : Math.abs(rel.x) >= EPS ? 'x' : null;
      if (!axis) {
        node = parent;
        continue;
      }
      const target = rel[axis];
      // Centred in its parent: a container that grew by 2d moves back by d, and what is
      // inside it with it (the container itself gets no cause: its entry says it resized).
      const grew = axis === 'y' ? own.dh : own.dw;
      if (node !== c && Math.abs(grew) >= EPS && near(-grew / 2, target)) {
        const i = axis === 'y' ? 3 : 2;
        const b = curToBase[node];
        result = { selector: clip(C.el[node].sel), prop: axis === 'y' ? 'height' : 'width', from: `${round2(B.el[b].box[i])}px`, to: `${round2(C.el[node].box[i])}px` };
        break;
      }
      for (const name of SELF_PROPS[axis]) {
        const p = propDelta(node, name);
        if (p && near(p.delta, target)) {
          result = { selector: clip(C.el[node].sel), prop: name, from: clip(p.from), to: clip(p.to) };
          break;
        }
      }
      if (result) break;
      // The parent's padding or border first (it pushes all of its content), then
      // earlier siblings: those that moved the same way were pushed too, so the search
      // starts before their group.
      if (parent !== -1) {
        for (const name of PARENT_PROPS[axis]) {
          const p = propDelta(parent, name);
          if (p && near(p.delta, target)) {
            result = { selector: clip(C.el[parent].sel), prop: name, from: clip(p.from), to: clip(p.to) };
            break;
          }
        }
      }
      if (result) break;
      const start = groupStarts(parent, axis)[C.siblingIndex[node]];
      result = siblingCause(parent, axis, start, target);
      if (result) break;
      if (parent !== -1) {
        // Centred in a parent that grew by g: the child moves by g/2.
        const pb = curToBase[parent];
        const pg = up.dw === undefined ? 0 : axis === 'y' ? up.dh : up.dw;
        if (!result && pb !== -1 && Math.abs(pg) >= EPS && near(pg / 2, target)) {
          const i = axis === 'y' ? 3 : 2;
          result = { selector: clip(C.el[parent].sel), prop: axis === 'y' ? 'height' : 'width', from: `${round2(B.el[pb].box[i])}px`, to: `${round2(C.el[parent].box[i])}px` };
        }
      }
      break;
    }
    causeCache.set(c, result);
    return result;
  }

  /** The unexplained hint for a current element (or a baseline one when c is -1). */
  function hintFor(c, b) {
    const side = c !== -1 ? C : B;
    const i = c !== -1 ? c : b;
    const el = side.el[i];
    if (el.tag === 'canvas') return 'canvas';
    if (MEDIA_TAGS.has(el.tag)) return 'image';
    const bg = side.value(i, 'background-image');
    if (bg && bg.includes('url(')) return 'image';
    return propsDiffer ? 'property-lists-differ' : 'font-or-rendering';
  }

  const isMedia = (c) => {
    const el = C.el[c];
    if (el.tag === 'canvas' || MEDIA_TAGS.has(el.tag)) return true;
    const bg = C.value(c, 'background-image');
    return Boolean(bg && bg.includes('url('));
  };

  /** Nearest ancestor (current side) of a change's element, as a current index chain start. */
  const currentAnchor = (entry) => {
    if (entry.c !== -1) return entry.c;
    // removed: the nearest baseline ancestor that still exists
    for (let p = B.el[entry.b].p; p !== -1; p = B.el[p].p) {
      step();
      if (baseToCur[p] !== -1) return baseToCur[p];
    }
    return -1;
  };

  const doc = baseDocument({ status: 'unexplained', image, found, stylesTruncated: Boolean(baseline.truncated || current.truncated) });

  doc.regions.forEach((region) => {
    timeout();
    const r = region.box;
    const entries = new Map(); // key -> { change, b, c, allProps? }
    const touchedC = [];
    C.el.forEach((el, c) => {
      step();
      if (!intersects(el.box, r)) return;
      touchedC.push(c);
      const b = curToBase[c];
      if (b !== -1) {
        const pc = pairChange(b, c);
        if (pc) entries.set(`p${b}`, pc);
      } else if (!baseline.truncated) {
        // Only the outermost added element.
        const parent = el.p;
        if (parent !== -1 && curToBase[parent] === -1) return;
        entries.set(`c${c}`, { b: -1, c, change: { kind: 'added', selector: clip(el.sel), tag: el.tag, props: [], props_more: 0, text: null, box: { from: null, to: el.box.slice() }, move: null, cause: null, hint: null } });
      }
    });
    B.el.forEach((el, b) => {
      step();
      if (!intersects(el.box, r)) return;
      const c = baseToCur[b];
      if (c !== -1) {
        if (!entries.has(`p${b}`)) {
          const pc = pairChange(b, c);
          if (pc) entries.set(`p${b}`, pc);
        }
      } else if (!current.truncated) {
        const parent = el.p;
        if (parent !== -1 && baseToCur[parent] === -1) return;
        entries.set(`b${b}`, { b, c: -1, change: { kind: 'removed', selector: clip(el.sel), tag: el.tag, props: [], props_more: 0, text: null, box: { from: el.box.slice(), to: null }, move: null, cause: null, hint: null } });
      }
    });

    let list = [...entries.values()];
    // An element that only moved along with its parent belongs to the parent's group.
    list = list.filter(({ change, c }) => {
      if (change.kind !== 'moved') return true;
      const parent = C.el[c].p;
      if (parent === -1) return true;
      const own = delta(c);
      const up = delta(parent);
      return !up || Math.abs(own.dx - up.dx) >= EPS || Math.abs(own.dy - up.dy) >= EPS;
    });
    // Moved/resized only, while something inside changed (its style, text, or an element
    // added or removed): a consequence. A child that only moved or resized changes
    // nothing by itself, so it never hides its container (which may be its cause).
    const hasChangedInside = new Set();
    for (const entry of list) {
      if (entry.change.kind === 'moved' || entry.change.kind === 'resized') continue;
      // Every ancestor of the entry's element (for a removed one: from its nearest
      // ancestor that still exists, inclusive). Ancestors above a marked one are marked.
      let a = entry.c !== -1 ? C.el[entry.c].p : currentAnchor(entry);
      while (a !== -1 && !hasChangedInside.has(a)) {
        step();
        hasChangedInside.add(a);
        a = C.el[a].p;
      }
    }
    list = list.filter(({ change, c }) => !((change.kind === 'moved' || change.kind === 'resized') && c !== -1 && hasChangedInside.has(c)));
    // Inherited style changes an ancestor made identically are the ancestor's.
    const byCurrent = new Map(list.filter((e) => e.c !== -1).map((e) => [e.c, e]));
    list = list.filter(({ change, c, allProps }) => {
      step();
      if (change.kind !== 'style' || c === -1 || !allProps.every((p) => INHERITED.has(p.name))) return true;
      for (let a = C.el[c].p, depth = 0; a !== -1 && depth < MAX_ANCESTOR_WALK; a = C.el[a].p, depth++) {
        step();
        const anc = byCurrent.get(a);
        if (!anc || anc.change.kind !== 'style') continue;
        const same = allProps.every((p) => anc.allProps.some((q) => q.name === p.name && q.from === p.from && q.to === p.to));
        if (same) return false;
      }
      return true;
    });

    if (list.length === 0) {
      // Nothing changed in the styles: say which elements are there, and why that may be.
      const touched = new Set(touchedC);
      const leaves = touchedC.filter((c) => {
        step();
        return !(C.children.get(c) || []).some((k) => touched.has(k));
      });
      const media = leaves.filter(isMedia);
      const picks = media.length ? media : leaves.sort((x, y) => area(C.el[x].box) - area(C.el[y].box)).slice(0, 1);
      for (const c of picks) {
        const el = C.el[c];
        list.push({ b: curToBase[c], c, change: { kind: 'unexplained', selector: clip(el.sel), tag: el.tag, props: [], props_more: 0, text: null, box: null, move: null, cause: null, hint: hintFor(c, -1) } });
      }
      if (list.length === 0) {
        list.push({ b: -1, c: -1, change: { kind: 'unexplained', selector: null, tag: null, props: [], props_more: 0, text: null, box: null, move: null, cause: null, hint: propsDiffer ? 'property-lists-differ' : 'font-or-rendering' } });
      }
    }

    const sizeOf = (e) => (e.c !== -1 ? area(C.el[e.c].box) : e.b !== -1 ? area(B.el[e.b].box) : Infinity);
    list.sort((x, y) => KIND_ORDER[x.change.kind] - KIND_ORDER[y.change.kind] || sizeOf(x) - sizeOf(y) || x.c - y.c || x.b - y.b);
    const kept = list.slice(0, CHANGES_LIMITS.maxChangesPerRegion);
    // Causes only for what is shown (findCause is cached per element).
    for (const { change, c } of kept) {
      if (change.move && c !== -1) change.cause = findCause(c);
    }
    region.changes = kept.map((e) => e.change);
    region.more = Math.max(0, list.length - CHANGES_LIMITS.maxChangesPerRegion);
  });

  doc.status = statusOf(doc);
  return doc;
}

/** explained / partial / unexplained, from the regions' entries. */
export function statusOf(doc) {
  if (doc.status === 'unavailable') return 'unavailable';
  // Only the page size changed (the padded strip is not a region): known what, not why.
  if (doc.regions.length === 0) return doc.page_height_change || doc.page_width_change ? 'partial' : 'unexplained';
  const explained = doc.regions.filter((r) => r.changes.some((c) => c.kind !== 'unexplained')).length;
  if (explained === doc.regions.length) return 'explained';
  return explained > 0 ? 'partial' : 'unexplained';
}

// A number array as JSON.stringify(..., 2) spreads it over lines. Only structural JSON
// has raw line breaks (inside strings they are escaped), so this never touches a string.
const SPREAD_NUMBERS = /\[\n\s*(-?\d[\d.eE+-]*(?:,\n\s*-?\d[\d.eE+-]*)*)\n\s*\]/g;

/** The document as written to <name>.changes.json: indented, with boxes on one line. */
export function serializeChanges(doc) {
  const text = JSON.stringify(doc, null, 2).replace(SPREAD_NUMBERS, (_, list) => `[${list.replace(/\n\s*/g, ' ')}]`);
  return `${text}\n`;
}

/** Bytes an entry adds inside its region's `changes` array (as serializeChanges indents it). */
function entryBytes(change) {
  const text = JSON.stringify(change, null, 2).replace(SPREAD_NUMBERS, (_, list) => `[${list.replace(/\n\s*/g, ' ')}]`);
  const lines = text.split('\n').length;
  return Buffer.byteLength(text) + lines * 8 + 2; // 8 spaces of indentation per line, ",\n"
}

/** Bytes a region adds to `regions` (indented 4). */
function regionBytes(region) {
  const text = JSON.stringify(region, null, 2).replace(SPREAD_NUMBERS, (_, list) => `[${list.replace(/\n\s*/g, ' ')}]`);
  return Buffer.byteLength(text) + text.split('\n').length * 4 + 2;
}

/**
 * Makes the serialised document fit in maxBytes, losing as little as possible: first every
 * entry keeps at most 5 properties, then entries are dropped from the end of the fullest
 * region (counted in its `more`), then whole regions from the end (regions_truncated).
 * The status is recomputed from what is left.
 *
 * Bounded: the bytes of each entry are computed once and the removals are planned from
 * them; a final serialisation confirms the size (only an estimate that came out short
 * costs another round). The deadline is checked as it goes.
 *
 * @param {object} doc
 * @param {number} [maxBytes]
 * @param {{ deadline?: number, now?: () => number, timeoutMs?: number, stats?: object }} [options]
 * @returns {{ doc: object, text: string }}
 */
export function fitChanges(doc, maxBytes = CHANGES_LIMITS.maxBytes, { deadline = Infinity, now = Date.now, timeoutMs, stats = null } = {}) {
  const serialize = (d) => {
    if (stats) stats.serializations = (stats.serializations || 0) + 1;
    if (now() > deadline) throw new ExplainTimeoutError(timeoutMs);
    return serializeChanges(d);
  };
  let text = serialize(doc);
  let size = Buffer.byteLength(text);
  if (size <= maxBytes) return { doc, text };
  const fitted = structuredClone(doc);
  for (const region of fitted.regions) {
    for (const change of region.changes) {
      if (change.props.length > 5) {
        change.props_more += change.props.length - 5;
        change.props = change.props.slice(0, 5);
      }
    }
  }
  text = serialize(fitted);
  size = Buffer.byteLength(text);

  while (size > maxBytes) {
    const costs = fitted.regions.map((r) => r.changes.map(entryBytes));
    let estimate = size;
    while (estimate > maxBytes) {
      let fullest = -1;
      fitted.regions.forEach((r, i) => {
        if (r.changes.length > 1 && (fullest === -1 || r.changes.length > fitted.regions[fullest].changes.length)) fullest = i;
      });
      if (fullest !== -1) {
        const region = fitted.regions[fullest];
        region.changes.pop();
        estimate -= costs[fullest].pop();
        region.more += 1;
      } else if (fitted.regions.length > 0) {
        estimate -= regionBytes(fitted.regions.pop());
        costs.pop();
        fitted.regions_truncated = true;
      } else {
        throw new Error('the changes document cannot be made small enough');
      }
    }
    // The status follows what is left (and is part of the size).
    if (fitted.status !== 'unavailable') fitted.status = statusOf(fitted);
    // The estimate is close but not exact (the separators around the last entry): when it
    // came out short, the next round removes more, from the exact size.
    text = serialize(fitted);
    size = Buffer.byteLength(text);
  }
  return { doc: fitted, text };
}
