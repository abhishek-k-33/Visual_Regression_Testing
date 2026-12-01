/**
 * Collects the computed styles of a page's visible elements, for the styles sidecar
 * (visual-ci-styles v1, written by capture.js next to each screenshot).
 *
 * The page under test is not trusted. Its scripts can replace any built-in of its own
 * JavaScript world (Element.prototype.matches, Set, JSON...), so the collector never
 * runs there: collectStyles opens an isolated world through CDP (the DevTools
 * protocol) and evaluates collectStylesInPage in it. An isolated world shares the DOM
 * with the page but has its own, untouched globals, and the page cannot reach it. The
 * evaluation has a deadline (explain.timeoutMs), and the Node side checks the size and
 * shape of what comes back before using it.
 *
 * collectStylesInPage is self-contained (no imports, no outer variables: everything
 * arrives in `args`), because it is sent to the browser as source text.
 *
 * Recorded: every element that is rendered and visible, in document order, with its
 * page box, the values of `args.props`, its own text and (for <img>) its file name.
 * Skipped:
 * - head, script, style, template and noscript, and display:none or opacity:0 elements,
 *   with everything inside them;
 * - masked elements with everything inside them (their content never reaches the
 *   sidecar): CSS and XPath masks are resolved exactly to elements; masks written in
 *   Playwright-only syntax (text=, >>, :has-text()...) by the boxes the screenshot
 *   paints over, leaving out every element that lies entirely inside one;
 * - visibility:hidden/collapse, zero-size elements and anything entirely outside the
 *   document (their children are still visited: they can be visible on their own).
 * The text of form controls (textarea, select, option) is never recorded, and URLs
 * in computed values (background-image) are reduced to their file name.
 *
 * The page is never scrolled (a scroll can run page code and change the screenshot):
 * boxes are the viewport rectangle plus the current scroll offset, except for
 * position:fixed elements and their content, which a full-page screenshot draws at
 * their viewport position. position:sticky elements are measured where they are now.
 *
 * Known limitations: shadow DOM and iframe contents are not visited (only the host /
 * <iframe> element itself is recorded), and pseudo-elements (::before/::after) are not
 * recorded separately.
 */

import { STYLES_LIMITS } from '../../shared/schemas.js';

/**
 * @param {object} args
 * @param {string[]} args.props - Computed properties to record (STYLE_PROPERTIES)
 * @param {Element[]} [args.maskedElements] - Elements left out, with their content
 * @param {string[]} [args.maskXPaths] - XPath masks, resolved here
 * @param {number[][]} [args.maskRects] - [x, y, width, height] viewport boxes: elements
 *   entirely inside one are left out, with their content
 * @param {number} args.maxElements - Stop (truncated: true) after this many elements
 * @param {number} args.maxVisited - Stop (truncated: true) after visiting this many nodes
 * @param {number} args.maxValue - Max length of one computed value
 * @param {number} args.maxSelector - Max length of a selector
 * @param {number} args.maxText - Max code points of an element's own text
 * @param {number} args.maxSrc - Max code points of a file name
 * @param {number} args.maxCoordinate - Boxes are clamped to +-this
 * @param {number} args.maxDocumentSize - The document size is clamped to this
 * @param {boolean} [args.json] - Return the result as a JSON string (cheap to transfer)
 * @returns {{ document: { width: number, height: number }, props: string[],
 *   styles: string[][], elements: object[], truncated: boolean } | string}
 */
export function collectStylesInPage(args) {
  const props = args.props;
  const maxElements = args.maxElements;
  const maxValue = args.maxValue;
  // Controls, invisible formatting characters, lone surrogates and line separators
  // (the UNSAFE_CHARS rule of src/shared/text.js, which readers enforce).
  const unsafe = /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/gu;
  const hasUnsafe = /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u;
  const cut = (text, max, points) => {
    if (text.length <= max && !hasUnsafe.test(text)) return text; // the usual case, kept cheap
    const clean = text.replace(unsafe, '');
    if (!points) return clean.length > max ? `${clean.slice(0, max - 1).replace(/[\uD800-\uDBFF]$/, '')}…` : clean;
    const chars = Array.from(clean);
    return chars.length > max ? `${chars.slice(0, max - 1).join('')}…` : clean;
  };
  const round = (v) => Math.round(v * 100) / 100 || 0; // || 0: no -0
  const clampPos = (v) => Math.max(-args.maxCoordinate, Math.min(args.maxCoordinate, round(v)));
  const clampSize = (v) => Math.min(args.maxCoordinate, round(v));

  // A URL reduced to its file name: no scheme, host, path, query or fragment (they can
  // carry tokens); data: URLs to their media type.
  const fileName = (raw) => {
    if (/^data:/i.test(raw)) {
      const type = /^data:([^;,]*)/i.exec(raw);
      return `data:${type ? type[1] : ''}`;
    }
    let name;
    try {
      name = new URL(raw, document.baseURI).pathname.split('/').pop() || '';
    } catch {
      name = raw.split(/[?#]/)[0].split('/').pop() || '';
    }
    try {
      name = decodeURIComponent(name);
    } catch {
      // keep it encoded
    }
    return name;
  };
  // Every url("...") in a computed value (Chromium always serialises them quoted).
  const urlsToFileNames = (value) => value.replace(/url\("((?:[^"\\]|\\.)*)"\)/g, (_, quoted) => {
    const name = fileName(quoted.replace(/\\(.)/g, '$1'));
    return `url("${name.replace(/["\\]/g, '\\$&')}")`;
  });
  const fixValue = (value) => cut(value.includes('url(') ? urlsToFileNames(value) : value, maxValue, false);

  const skipTags = new Set(['head', 'script', 'style', 'template', 'noscript']);
  const noTextTags = new Set(['textarea', 'select', 'option', 'optgroup', 'input', 'datalist']);
  const masked = new Set(args.maskedElements || []);
  for (const xpath of args.maskXPaths || []) {
    const found = document.evaluate(xpath, document, null, XPathResult.ORDERED_NODE_SNAPSHOT_TYPE, null);
    for (let i = 0; i < found.snapshotLength; i++) masked.add(found.snapshotItem(i));
  }
  const maskRects = args.maskRects || [];
  const insideMaskRect = (r) => maskRects.some(([x, y, w, h]) =>
    r.left >= x - 0.5 && r.top >= y - 0.5 && r.right <= x + w + 0.5 && r.bottom <= y + h + 0.5);

  // ── Selectors ──────────────────────────────────────────────────────────────
  const idCount = new Map();
  for (const el of document.querySelectorAll('[id]')) idCount.set(el.id, (idCount.get(el.id) || 0) + 1);
  const digits = (s) => (s.match(/[0-9]/g) || []).length;
  // A plain, unique id that does not look generated (3+ digits, e.g. "ember123").
  const anchorId = (el) => {
    const id = el.id;
    return id && /^[A-Za-z][A-Za-z0-9_-]{0,63}$/.test(id) && digits(id) < 3 && idCount.get(id) === 1 ? id : null;
  };
  // Up to two hand-written looking classes: no CSS-in-JS hashes (css-*, sc-*), no 3+ digits.
  const stableClasses = (el) => Array.from(el.classList)
    .filter((c) => /^-?[A-Za-z_][A-Za-z0-9_-]{0,63}$/.test(c) && !/^(css|sc)-/.test(c) && digits(c) < 3)
    .slice(0, 2);
  const tagOf = (el) => (/^[A-Za-z][A-Za-z0-9_.:-]{0,63}$/.test(el.localName) ? el.localName : 'unknown');
  const baseSegment = new Map(); // element -> "tag.class1.class2"
  const baseOf = (el) => {
    let seg = baseSegment.get(el);
    if (seg === undefined) {
      seg = tagOf(el) + stableClasses(el).map((c) => `.${c}`).join('');
      baseSegment.set(el, seg);
    }
    return seg;
  };
  const segment = new Map(); // element -> its selector segment, with :nth-of-type when needed
  const segmentOf = (el) => {
    let seg = segment.get(el);
    if (seg !== undefined) return seg;
    const parent = el.parentElement;
    if (!parent) {
      seg = baseOf(el);
      segment.set(el, seg);
      return seg;
    }
    // One pass over the siblings for all of them: same base segment -> :nth-of-type.
    const typeIndex = new Map();
    const baseCount = new Map();
    const info = Array.from(parent.children).map((child) => {
      const n = (typeIndex.get(child.localName) || 0) + 1;
      typeIndex.set(child.localName, n);
      const base = baseOf(child);
      baseCount.set(base, (baseCount.get(base) || 0) + 1);
      return [child, base, n];
    });
    for (const [child, base, n] of info) {
      segment.set(child, baseCount.get(base) > 1 ? `${base}:nth-of-type(${n})` : base);
    }
    return segment.get(el);
  };
  const selectorOf = (el) => {
    const own = anchorId(el);
    if (own) return `#${own}`;
    const parts = [];
    for (let node = el; node && parts.length < 5; node = node.parentElement) {
      const id = node === el ? null : anchorId(node);
      if (id) {
        parts.unshift(`#${id}`);
        break;
      }
      parts.unshift(segmentOf(node));
      if (node === document.body) break; // unique: "html > body" adds nothing
    }
    let selector = parts.join(' > ');
    while (selector.length > args.maxSelector && parts.length > 1) {
      parts.shift();
      selector = parts.join(' > ');
    }
    return cut(selector, args.maxSelector, false);
  };

  // ── Text and images ────────────────────────────────────────────────────────
  const ownText = (el) => {
    if (noTextTags.has(el.localName)) return ''; // form values and choices are not page text
    let text = '';
    for (const node of el.childNodes) if (node.nodeType === 3) text += node.nodeValue;
    return cut(text.replace(/\s+/g, ' ').trim(), args.maxText, true);
  };

  // ── Walk ───────────────────────────────────────────────────────────────────
  const root = document.documentElement;
  const body = document.body;
  const docWidth = Math.min(args.maxDocumentSize, Math.max(root.scrollWidth, body ? body.scrollWidth : 0, root.clientWidth));
  const docHeight = Math.min(args.maxDocumentSize, Math.max(root.scrollHeight, body ? body.scrollHeight : 0, root.clientHeight));
  const scrollX = window.scrollX;
  const scrollY = window.scrollY;

  const styles = [];
  const styleIndex = new Map();
  const elements = [];
  let truncated = false;
  let visited = 0;
  const stack = [[root, -1, false]]; // element, index of the nearest recorded ancestor, inside position:fixed
  while (stack.length > 0) {
    if (++visited > args.maxVisited) {
      truncated = true;
      break;
    }
    const [el, parent, parentFixed] = stack.pop();
    if (skipTags.has(el.localName) || masked.has(el)) continue;
    const cs = getComputedStyle(el);
    if (cs.display === 'none' || Number.parseFloat(cs.opacity) === 0) continue;
    const r = el.getBoundingClientRect();
    if (maskRects.length > 0 && r.width > 0 && r.height > 0 && insideMaskRect(r)) continue;

    // A full-page screenshot draws fixed elements at their viewport position.
    const fixed = parentFixed || cs.position === 'fixed';
    const x = r.left + (fixed ? 0 : scrollX);
    const y = r.top + (fixed ? 0 : scrollY);
    let index = parent;
    const visible = cs.visibility !== 'hidden' && cs.visibility !== 'collapse' &&
      r.width > 0 && r.height > 0 &&
      x + r.width > 0 && y + r.height > 0 && x < docWidth && y < docHeight;
    if (visible) {
      if (elements.length >= maxElements) {
        truncated = true;
        break;
      }
      let values = props.map((prop) => cs.getPropertyValue(prop));
      // One check per row; values that are long, unsafe or hold a URL are fixed one by one.
      const joined = values.join('');
      if (hasUnsafe.test(joined) || joined.includes('url(') || values.some((v) => v.length > maxValue)) values = values.map(fixValue);
      const key = values.join('\u0001'); // never inside a value: fixValue() removes controls
      let s = styleIndex.get(key);
      if (s === undefined) {
        s = styles.length;
        styles.push(values);
        styleIndex.set(key, s);
      }
      const entry = { p: parent, tag: tagOf(el), sel: selectorOf(el), box: [clampPos(x), clampPos(y), clampSize(r.width), clampSize(r.height)], s };
      const text = ownText(el);
      if (text) entry.t = text;
      if (el.localName === 'img') {
        const src = cut(fileName(el.getAttribute('src') || ''), args.maxSrc, true);
        if (src) entry.src = src;
      }
      elements.push(entry);
      index = elements.length - 1;
    }
    const children = el.children;
    for (let i = children.length - 1; i >= 0; i--) stack.push([children[i], index, fixed]);
  }
  const result = { document: { width: docWidth, height: docHeight }, props, styles, elements, truncated };
  return args.json ? JSON.stringify(result) : result;
}

/**
 * How a mask selector can be resolved inside the isolated world: { css } for selectors
 * CDP's DOM.querySelectorAll may accept, { xpath } for XPath, null for Playwright-only
 * syntax (resolved by the boxes the screenshot masks instead).
 *
 * @param {string} selector
 * @returns {{ css: string } | { xpath: string } | null}
 */
export function maskQuery(selector) {
  if (selector.includes('>>')) return null; // a Playwright chain
  if (/^xpath=/.test(selector)) return { xpath: selector.slice('xpath='.length) };
  if (selector.startsWith('//') || selector.startsWith('..')) return { xpath: selector };
  if (/^css=/.test(selector)) return { css: selector.slice('css='.length) };
  if (/^[A-Za-z_][\w-]*(:[\w-]+)?=/.test(selector) || /^["']/.test(selector)) return null; // text=, id=, internal:..., "text"
  return { css: selector };
}

/**
 * Parses what the page returned, without trusting it: refuses more than
 * STYLES_LIMITS.maxCollectedBytes before parsing, anything not shaped like a
 * collection, and more elements than were asked for.
 *
 * @param {unknown} json
 * @param {{ maxElements: number, maxBytes?: number }} options
 */
export function parseCollected(json, { maxElements, maxBytes = STYLES_LIMITS.maxCollectedBytes }) {
  if (typeof json !== 'string') throw new Error('the page returned something that is not a JSON string');
  if (json.length > maxBytes) throw new Error(`the page's styles are larger than ${Math.round(maxBytes / (1024 * 1024))} MB`);
  const value = JSON.parse(json);
  const shaped = value && typeof value === 'object' && Array.isArray(value.elements) && Array.isArray(value.styles) &&
    Array.isArray(value.props) && value.document && typeof value.document === 'object';
  if (!shaped) throw new Error('the page returned an unexpected result');
  if (value.elements.length > maxElements) {
    throw new Error(`the page returned ${value.elements.length} elements; at most ${maxElements} were asked for`);
  }
  return value;
}

const WORLD_NAME = 'visual-ci-styles';

/**
 * Runs collectStylesInPage for a Playwright (Chromium) page in an isolated world.
 *
 * Masks are resolved without running anything in the page's world: CSS selectors with
 * CDP's DOM.querySelectorAll (then DOM.resolveNode into the isolated world), XPath with
 * document.evaluate inside the isolated world, and Playwright-only selectors through
 * Playwright's locators (its own isolated world) as the boxes the screenshot masks.
 *
 * The whole collection has a deadline: Runtime.evaluate gets the time left as its own
 * timeout, and if the deadline still passes (e.g. a CDP call never answers) the CDP
 * session is detached and an error thrown, so the capture goes on to the screenshot.
 * (Not Runtime.terminateExecution: when nothing is running it terminates the *next*
 * script, which could be the screenshot's own.)
 *
 * @param {import('playwright').Page} page
 * @param {object} options
 * @param {string[]} options.props
 * @param {string[]} [options.maskSelectors]
 * @param {number} options.maxElements
 * @param {object} options.limits - STYLES_LIMITS
 * @param {number} [options.timeoutMs=5000]
 * @param {number} [options.maxVisited=50000]
 * @returns {Promise<{ document: object, props: string[], styles: string[][], elements: object[], truncated: boolean }>}
 */
export async function collectStyles(page, { props, maskSelectors = [], maxElements, limits, timeoutMs = 5000, maxVisited = 50000 }) {
  const started = Date.now();
  const cdp = await page.context().newCDPSession(page);
  let timer;
  const deadline = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`timed out after ${timeoutMs} ms`)), timeoutMs);
  });

  const collect = async () => {
    const { frameTree } = await cdp.send('Page.getFrameTree');
    const { executionContextId } = await cdp.send('Page.createIsolatedWorld', { frameId: frameTree.frame.id, worldName: WORLD_NAME });

    const nodeIds = [];
    const maskXPaths = [];
    const maskRects = [];
    let documentNode = null;
    for (const selector of maskSelectors) {
      const query = maskQuery(selector);
      if (query?.xpath) {
        maskXPaths.push(query.xpath);
        continue;
      }
      if (query?.css) {
        documentNode ??= (await cdp.send('DOM.getDocument', { depth: 0 })).root;
        try {
          nodeIds.push(...(await cdp.send('DOM.querySelectorAll', { nodeId: documentNode.nodeId, selector: query.css })).nodeIds);
          continue;
        } catch {
          // Not plain CSS (e.g. :has-text()): fall back to the masked boxes.
        }
      }
      for (const handle of await page.locator(selector).elementHandles()) {
        try {
          const box = await handle.boundingBox();
          if (box) maskRects.push([box.x, box.y, box.width, box.height]);
        } finally {
          await handle.dispose().catch(() => {});
        }
      }
    }
    const maskArgs = [];
    for (const nodeId of nodeIds) {
      const { object } = await cdp.send('DOM.resolveNode', { nodeId, executionContextId });
      maskArgs.push({ objectId: object.objectId });
    }
    // Always set, so a value from an earlier capture of this page never lingers.
    await cdp.send('Runtime.callFunctionOn', {
      executionContextId,
      functionDeclaration: 'function () { globalThis.__visualCiMasked = Array.prototype.slice.call(arguments); }',
      arguments: maskArgs
    });

    const args = {
      json: true,
      props: [...props],
      maskXPaths,
      maskRects,
      maxElements,
      maxVisited,
      maxValue: limits.maxValue,
      maxSelector: limits.maxSelector,
      maxText: limits.maxText,
      maxSrc: limits.maxSrc,
      maxCoordinate: limits.maxCoordinate,
      maxDocumentSize: limits.maxDocumentSize
    };
    const expression = `(${collectStylesInPage.toString()})(Object.assign(${JSON.stringify(args)}, { maskedElements: globalThis.__visualCiMasked }))`;
    const { result, exceptionDetails } = await cdp.send('Runtime.evaluate', {
      expression,
      contextId: executionContextId,
      returnByValue: true,
      timeout: Math.max(1, timeoutMs - (Date.now() - started))
    });
    if (exceptionDetails) {
      const description = exceptionDetails.exception?.description || exceptionDetails.text || 'unknown error';
      throw new Error(/terminated/i.test(description) ? `timed out after ${timeoutMs} ms` : String(description).split('\n')[0]);
    }
    return parseCollected(result.value, { maxElements });
  };

  const work = collect();
  work.catch(() => {}); // if the deadline wins, a later failure must not be an unhandled rejection
  try {
    return await Promise.race([work, deadline]);
  } finally {
    clearTimeout(timer);
    await cdp.detach().catch(() => {});
  }
}
