/**
 * Pairs the elements of two styles sidecars (visual-ci-styles v1): which element of the
 * baseline page is which element of the current page.
 *
 * Three passes, each only over what is still unpaired, all linear (maps and a spatial
 * grid, no pairwise search):
 *   1. the same selector, k-th with k-th among duplicates (document order). Except when
 *      both have text, the texts differ, and the baseline's text still exists on an
 *      unpaired current element of the same tag: an element was inserted before it and
 *      shifted the :nth-of-type indexes, so pass 2 pairs it by its text instead;
 *   2. the same tag and the same (non-empty) own text, in document order;
 *   3. the same tag, nearest box centre within `maxDistance` px (greedy, document order),
 *      among at most `maxPerCell` candidates per grid cell (a pile of identical elements
 *      at one spot can't make it quadratic; the rest stay unpaired).
 *
 * `tick` (optional) is called every 256 steps of every pass: explain's deadline check,
 * which throws to stop. `stats` (optional) counts pass 3's distance computations.
 *
 * Pure: no imports.
 */

export const MATCH_DEFAULTS = Object.freeze({ maxDistance: 150, maxPerCell: 32 });

const centre = (box) => [box[0] + box[2] / 2, box[1] + box[3] / 2];

/** Appends value to the list at map[key]. */
function push(map, key, value) {
  const list = map.get(key);
  if (list) list.push(value);
  else map.set(key, [value]);
}

/**
 * @param {{ elements: object[] }} baseline - Parsed sidecar
 * @param {{ elements: object[] }} current - Parsed sidecar
 * @param {{ maxDistance?: number }} [options]
 * @returns {{ pairs: [number, number][], baseToCur: Int32Array, curToBase: Int32Array,
 *   baselineOnly: number[], currentOnly: number[] }} element indexes; -1 = unpaired
 */
export function matchElements(baseline, current, {
  maxDistance = MATCH_DEFAULTS.maxDistance, maxPerCell = MATCH_DEFAULTS.maxPerCell, tick = () => {}, stats = null
} = {}) {
  let steps = 0;
  const step = () => {
    if ((++steps & 255) === 0) tick();
  };
  const B = baseline.elements;
  const C = current.elements;
  const baseToCur = new Int32Array(B.length).fill(-1);
  const curToBase = new Int32Array(C.length).fill(-1);
  const pair = (b, c) => {
    baseToCur[b] = c;
    curToBase[c] = b;
  };
  const textKey = (el) => (el.t ? `${el.tag}\u0000${el.t}` : null);

  // Texts of current elements, to notice a shifted :nth-of-type (see pass 1).
  const currentTexts = new Map();
  C.forEach((el, i) => {
    const key = textKey(el);
    if (key) push(currentTexts, key, i);
  });

  // Pass 1: selector.
  const bySelector = new Map();
  C.forEach((el, i) => push(bySelector, el.sel, i));
  const used = new Map(); // selector -> how many current elements of it are taken
  B.forEach((el, b) => {
    step();
    const list = bySelector.get(el.sel);
    if (!list) return;
    const k = used.get(el.sel) || 0;
    if (k >= list.length) return;
    const c = list[k];
    const other = C[c];
    if (el.t && other.t && el.t !== other.t && other.tag === el.tag) {
      const sameText = currentTexts.get(textKey(el));
      if (sameText && sameText.some((i) => i !== c)) return; // leave it to pass 2 (k is not used up)
    }
    used.set(el.sel, k + 1);
    pair(b, c);
  });

  // Pass 2: tag + text.
  const byText = new Map();
  C.forEach((el, i) => {
    const key = textKey(el);
    if (key && curToBase[i] === -1) push(byText, key, i);
  });
  const textUsed = new Map();
  B.forEach((el, b) => {
    step();
    if (baseToCur[b] !== -1) return;
    const key = textKey(el);
    const list = key && byText.get(key);
    if (!list) return;
    let k = textUsed.get(key) || 0;
    while (k < list.length && curToBase[list[k]] !== -1) k++;
    if (k < list.length) {
      pair(b, list[k]);
      textUsed.set(key, k + 1);
    }
  });

  // Pass 3: same tag, nearest centre, through a grid of maxDistance-sized cells.
  if (maxDistance > 0) {
    const grid = new Map();
    const cellOf = (v) => Math.floor(v / maxDistance);
    C.forEach((el, i) => {
      if (curToBase[i] !== -1) return;
      const [x, y] = centre(el.box);
      const key = `${el.tag}\u0000${cellOf(x)}\u0000${cellOf(y)}`;
      const list = grid.get(key);
      if (!list) grid.set(key, [i]);
      else if (list.length < maxPerCell) list.push(i);
    });
    let comparisons = 0;
    B.forEach((el, b) => {
      step();
      if (baseToCur[b] !== -1) return;
      const [x, y] = centre(el.box);
      const gx = cellOf(x);
      const gy = cellOf(y);
      let best = -1;
      let bestDistance = maxDistance;
      for (let dx = -1; dx <= 1; dx++) {
        for (let dy = -1; dy <= 1; dy++) {
          const list = grid.get(`${el.tag}\u0000${gx + dx}\u0000${gy + dy}`);
          if (!list) continue;
          for (const c of list) {
            step();
            if (curToBase[c] !== -1) continue;
            comparisons++;
            const [cx, cy] = centre(C[c].box);
            const d = Math.hypot(cx - x, cy - y);
            if (d <= bestDistance && (best === -1 || d < bestDistance || c < best)) {
              best = c;
              bestDistance = d;
            }
          }
        }
      }
      if (best !== -1) pair(b, best);
    });
    if (stats) stats.pass3Comparisons = (stats.pass3Comparisons || 0) + comparisons;
  }

  const pairs = [];
  const baselineOnly = [];
  for (let b = 0; b < B.length; b++) {
    if (baseToCur[b] === -1) baselineOnly.push(b);
    else pairs.push([b, baseToCur[b]]);
  }
  const currentOnly = [];
  for (let c = 0; c < C.length; c++) if (curToBase[c] === -1) currentOnly.push(c);
  return { pairs, baseToCur, curToBase, baselineOnly, currentOnly };
}
