import { STYLE_PROPERTIES } from '../../src/cli/styles/properties.js';
import { validateStyles } from '../../src/shared/schemas.js';

// Synthetic styles sidecars and diff masks for the "what changed" unit tests.

/** Computed values of a plain block element; override per element with `css`. */
export const DEFAULT_CSS = Object.freeze(Object.fromEntries(STYLE_PROPERTIES.map((name) => [name, {
  display: 'block', position: 'static', float: 'none', 'z-index': 'auto', opacity: '1', visibility: 'visible',
  transform: 'none', 'border-style': 'none', 'border-radius': '0px', color: 'rgb(0, 0, 0)',
  'background-color': 'rgba(0, 0, 0, 0)', 'background-image': 'none', 'border-top-color': 'rgb(0, 0, 0)',
  'font-family': 'sans-serif', 'font-size': '16px', 'font-weight': '400', 'font-style': 'normal',
  'line-height': 'normal', 'letter-spacing': 'normal', 'text-align': 'start', 'text-decoration-line': 'none',
  'text-transform': 'none', 'box-shadow': 'none', 'flex-direction': 'row', 'justify-content': 'normal',
  'align-items': 'normal', gap: 'normal', overflow: 'visible'
}[name] ?? '0px'])));

/**
 * A valid sidecar from a list of elements.
 *
 * @param {{ tag: string, sel?: string, box: number[], p?: number, t?: string, src?: string, css?: object }[]} elements
 * @param {{ truncated?: boolean, props?: string[], width?: number, height?: number, sha?: string }} [options]
 */
export function sidecar(elements, { truncated = false, props = STYLE_PROPERTIES, width = 800, height = 600, sha = 'a'.repeat(64) } = {}) {
  const styles = [];
  const index = new Map();
  const els = elements.map((e, i) => {
    const row = props.map((name) => (e.css && e.css[name] !== undefined ? e.css[name] : DEFAULT_CSS[name] ?? '0px'));
    const key = JSON.stringify(row);
    let s = index.get(key);
    if (s === undefined) {
      s = styles.length;
      styles.push(row);
      index.set(key, s);
    }
    const out = { p: e.p ?? (i === 0 ? -1 : 0), tag: e.tag, sel: e.sel ?? e.tag, box: e.box, s };
    if (e.t !== undefined) out.t = e.t;
    if (e.src !== undefined) out.src = e.src;
    return out;
  });
  return validateStyles({
    schema: 'visual-ci-styles',
    version: 1,
    png_sha256: sha,
    page: { viewport: { width, height }, document: { width, height } },
    props: [...props],
    styles,
    elements: els,
    truncated
  });
}

/** A diff mask with the given [x, y, w, h] rectangles set. */
export function maskWith(width, height, rects) {
  const mask = new Uint8Array(width * height);
  for (const [x, y, w, h] of rects) {
    for (let yy = y; yy < y + h; yy++) for (let xx = x; xx < x + w; xx++) mask[yy * width + xx] = 1;
  }
  return { width, height, mask };
}

/** A decoded RGBA image (as compare.js's diff PNG) with red rectangles, plus yellow ones. */
export function diffImageWith(width, height, red, yellow = []) {
  const data = new Uint8Array(width * height * 4);
  for (let i = 0; i < data.length; i += 4) data.set([200, 200, 200, 255], i);
  const paint = (rects, rgb) => {
    for (const [x, y, w, h] of rects) {
      for (let yy = y; yy < y + h; yy++) for (let xx = x; xx < x + w; xx++) data.set([...rgb, 255], (yy * width + xx) * 4);
    }
  };
  paint(yellow, [255, 255, 0]);
  paint(red, [255, 0, 0]);
  return { width, height, data };
}

export const IMAGE = Object.freeze({ width: 800, height: 600, baseline_height: 600, current_height: 600 });
