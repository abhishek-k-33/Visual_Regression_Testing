/**
 * Changed regions of a diff image: where the pixels differ, as a short list of boxes.
 *
 * compare.js draws every differing pixel of its diff image in exactly [255, 0, 0]
 * (pixelmatch's diffColor and diffColorAlt) and anti-aliased pixels in yellow; anything
 * else is a faded grey copy of the baseline. Only the exact red counts here.
 *
 * Steps: the mask is reduced to a grid of `cell` x `cell` px cells (a cell is on when
 * it holds a red pixel); 8-neighbour connected groups of cells become boxes (tight
 * pixel bounds, not cell bounds); boxes closer than `mergeGap` px are merged, repeatedly;
 * the `maxRegions` boxes with the most differing pixels are kept (regions_truncated says
 * whether any were left out) and numbered in reading order (top to bottom, then left to
 * right).
 *
 * When the two screenshots have different heights or widths, compare pads the smaller
 * one, and the padded strip differs entirely. That strip is not a region: it is reported
 * once as page_height_change / page_width_change { from, to }, and only the part both
 * images share is searched for regions.
 *
 * Pure: no file system, no imports.
 */

export const REGION_DEFAULTS = Object.freeze({ cell: 8, mergeGap: 24, maxRegions: 20 });

/** Connected groups beyond this are first re-grouped on a coarser grid (bounds the merge step). */
const MAX_GROUPS = 4000;

/**
 * The differing pixels of a diff image, as a 0/1 mask.
 *
 * @param {{ width: number, height: number, data: Uint8Array|Buffer }} png - RGBA pixels
 * @returns {{ width: number, height: number, mask: Uint8Array }}
 */
export function diffMask(png) {
  const { width, height, data } = png;
  const mask = new Uint8Array(width * height);
  for (let i = 0, p = 0; p < mask.length; i += 4, p++) {
    if (data[i] === 255 && data[i + 1] === 0 && data[i + 2] === 0) mask[p] = 1;
  }
  return { width, height, mask };
}

/** Gap in px between two boxes [x0, y0, x1, y1) (0 when they touch or overlap). */
function gap(a, b) {
  const dx = Math.max(0, b[0] - a[2], a[0] - b[2]);
  const dy = Math.max(0, b[1] - a[3], a[1] - b[3]);
  return Math.max(dx, dy);
}

/**
 * Groups the on-cells of a cell grid into 8-neighbour components.
 *
 * @returns {{ box: number[], pixels: number }[]} box as [x0, y0, x1, y1) in px
 */
function groupCells(cols, rows, cellPixels, cellBounds) {
  const label = new Int32Array(cols * rows).fill(-1);
  const groups = [];
  const stack = [];
  for (let start = 0; start < label.length; start++) {
    if (cellPixels[start] === 0 || label[start] !== -1) continue;
    const id = groups.length;
    const group = { box: [Infinity, Infinity, -Infinity, -Infinity], pixels: 0 };
    groups.push(group);
    label[start] = id;
    stack.push(start);
    while (stack.length) {
      const c = stack.pop();
      group.pixels += cellPixels[c];
      const b = c * 4;
      if (cellBounds[b] < group.box[0]) group.box[0] = cellBounds[b];
      if (cellBounds[b + 1] < group.box[1]) group.box[1] = cellBounds[b + 1];
      if (cellBounds[b + 2] > group.box[2]) group.box[2] = cellBounds[b + 2];
      if (cellBounds[b + 3] > group.box[3]) group.box[3] = cellBounds[b + 3];
      const cx = c % cols;
      const cy = (c - cx) / cols;
      for (let ny = Math.max(0, cy - 1); ny <= Math.min(rows - 1, cy + 1); ny++) {
        for (let nx = Math.max(0, cx - 1); nx <= Math.min(cols - 1, cx + 1); nx++) {
          const n = ny * cols + nx;
          if (cellPixels[n] !== 0 && label[n] === -1) {
            label[n] = id;
            stack.push(n);
          }
        }
      }
    }
  }
  return groups;
}

/** Merges boxes closer than mergeGap until none are (sweep over x, repeated). */
function mergeClose(groups, mergeGap) {
  let list = groups.slice();
  let merged = true;
  while (merged && list.length > 1) {
    merged = false;
    list.sort((a, b) => a.box[0] - b.box[0]);
    const out = [];
    const alive = new Array(list.length).fill(true);
    for (let i = 0; i < list.length; i++) {
      if (!alive[i]) continue;
      const a = list[i];
      for (let j = i + 1; j < list.length && list[j].box[0] < a.box[2] + mergeGap; j++) {
        if (!alive[j]) continue;
        const b = list[j];
        if (gap(a.box, b.box) < mergeGap) {
          a.box = [Math.min(a.box[0], b.box[0]), Math.min(a.box[1], b.box[1]), Math.max(a.box[2], b.box[2]), Math.max(a.box[3], b.box[3])];
          a.pixels += b.pixels;
          alive[j] = false;
          merged = true;
        }
      }
      out.push(a);
    }
    list = out;
  }
  return list;
}

/**
 * @param {{ width: number, height: number, data?: Uint8Array|Buffer, mask?: Uint8Array }} image -
 *   The diff PNG (decoded, RGBA) or a mask from diffMask()
 * @param {object} [options]
 * @param {number} [options.cell=8]
 * @param {number} [options.mergeGap=24]
 * @param {number} [options.maxRegions=20]
 * @param {number} [options.baselineHeight] - Height of the baseline screenshot (default: image height)
 * @param {number} [options.currentHeight] - Height of the current screenshot
 * @param {number} [options.baselineWidth]
 * @param {number} [options.currentWidth]
 * @returns {{ regions: { id: number, box: number[], pixels: number }[], regions_truncated: boolean,
 *   page_height_change: { from: number, to: number } | null,
 *   page_width_change: { from: number, to: number } | null }} box is [x, y, width, height]
 */
export function diffRegions(image, options = {}) {
  const { cell = REGION_DEFAULTS.cell, mergeGap = REGION_DEFAULTS.mergeGap, maxRegions = REGION_DEFAULTS.maxRegions } = options;
  if (!Number.isInteger(cell) || cell < 1) throw new RangeError('cell must be a positive integer');
  const { width, height } = image;
  const mask = image.mask || diffMask(image).mask;
  const baselineHeight = options.baselineHeight ?? height;
  const currentHeight = options.currentHeight ?? height;
  // Only the area both screenshots cover: the padding of the smaller one is not a region.
  const w = Math.min(width, options.baselineWidth ?? width, options.currentWidth ?? width);
  const h = Math.min(height, baselineHeight, currentHeight);
  const page_height_change = baselineHeight !== currentHeight ? { from: baselineHeight, to: currentHeight } : null;
  const baselineWidth = options.baselineWidth ?? width;
  const currentWidth = options.currentWidth ?? width;
  const page_width_change = baselineWidth !== currentWidth ? { from: baselineWidth, to: currentWidth } : null;

  let size = cell;
  let groups;
  for (;;) {
    const cols = Math.ceil(w / size);
    const rows = Math.ceil(h / size);
    const cellPixels = new Uint32Array(cols * rows);
    const cellBounds = new Int32Array(cols * rows * 4); // x0, y0, x1, y1 (exclusive) per cell
    for (let y = 0; y < h; y++) {
      const row = y * width;
      const cy = (y / size) | 0;
      for (let x = 0; x < w; x++) {
        if (mask[row + x] !== 1) continue;
        const c = cy * cols + ((x / size) | 0);
        const b = c * 4;
        if (cellPixels[c]++ === 0) {
          cellBounds[b] = x;
          cellBounds[b + 1] = y;
          cellBounds[b + 2] = x + 1;
          cellBounds[b + 3] = y + 1;
        } else {
          if (x < cellBounds[b]) cellBounds[b] = x;
          if (x + 1 > cellBounds[b + 2]) cellBounds[b + 2] = x + 1;
          cellBounds[b + 3] = y + 1; // rows are visited in order
        }
      }
    }
    groups = groupCells(cols, rows, cellPixels, cellBounds);
    // Thousands of scattered specks: group them on a coarser grid first.
    if (groups.length <= MAX_GROUPS || size >= Math.max(w, h)) break;
    size *= 2;
  }

  const merged = mergeClose(groups, mergeGap);
  merged.sort((a, b) => b.pixels - a.pixels || a.box[1] - b.box[1] || a.box[0] - b.box[0]);
  const kept = merged.slice(0, maxRegions);
  kept.sort((a, b) => a.box[1] - b.box[1] || a.box[0] - b.box[0]);
  return {
    regions: kept.map((g, i) => ({
      id: i + 1,
      box: [g.box[0], g.box[1], g.box[2] - g.box[0], g.box[3] - g.box[1]],
      pixels: g.pixels
    })),
    regions_truncated: merged.length > maxRegions,
    page_height_change,
    page_width_change
  };
}
