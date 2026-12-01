/**
 * Collects the computed styles of a page's visible elements, for the styles sidecar
 * (visual-ci-styles v1, written by capture.js next to each screenshot).
 *
 * collectStylesInPage runs inside the page. It is self-contained (no imports, no outer
 * variables: everything arrives in `args`), so it can be handed to page.evaluate as is,
 * or serialised with toString() and run through CDP Runtime.evaluate later.
 *
 * Recorded: every element that is rendered and visible, in document order, with its
 * page box, the values of `args.props`, its own text and (for <img>) its file name.
 * Skipped:
 * - head, script, style, template and noscript, and display:none or opacity:0 elements,
 *   with everything inside them;
 * - masked elements (`args.maskSelectors` via closest(), and `args.maskedElements`,
 *   which capture.js resolves with Playwright's own locators) with everything inside
 *   them: their content never reaches the sidecar;
 * - visibility:hidden/collapse, zero-size elements and anything entirely outside the
 *   document (their children are still visited: they can be visible on their own).
 *
 * Known limitations: shadow DOM and iframe contents are not visited (only the host /
 * <iframe> element itself is recorded), and pseudo-elements (::before/::after) are not
 * recorded separately.
 */

/**
 * @param {object} args
 * @param {string[]} args.props - Computed properties to record (STYLE_PROPERTIES)
 * @param {string[]} [args.maskSelectors] - CSS selectors whose matches (and their
 *   content) are left out; entries that are not valid CSS are ignored here
 * @param {Element[]} [args.maskedElements] - Elements left out the same way
 * @param {number} args.maxElements - Stop (truncated: true) after this many elements
 * @param {number} args.maxValue - Max length of one computed value
 * @param {number} args.maxSelector - Max length of a selector
 * @param {number} args.maxText - Max code points of an element's own text
 * @param {number} args.maxSrc - Max code points of an <img> file name
 * @param {boolean} [args.json] - Return the result as a JSON string: far cheaper to
 *   transfer out of the page than a large object (Playwright serialises an object
 *   value by value, which costs seconds for 2000 elements)
 * @returns {{ document: { width: number, height: number }, props: string[],
 *   styles: string[][], elements: object[], truncated: boolean } | string}
 */
export function collectStylesInPage(args) {
  const props = args.props;
  const maxElements = args.maxElements;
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

  const skipTags = new Set(['head', 'script', 'style', 'template', 'noscript']);
  const cssMasks = [];
  for (const selector of args.maskSelectors || []) {
    try {
      document.querySelector(selector);
      cssMasks.push(selector);
    } catch {
      // A Playwright-only selector (text=, >>, :has-text...): covered by maskedElements.
    }
  }
  const maskedSet = new Set(args.maskedElements || []);
  // Ancestors of a masked element are never reached (their subtree is skipped), so
  // checking the element itself is the same as closest().
  const isMasked = (el) => maskedSet.has(el) || cssMasks.some((selector) => el.matches(selector));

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
    const siblings = Array.from(parent.children);
    const info = siblings.map((child) => {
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
    let text = '';
    for (const node of el.childNodes) if (node.nodeType === 3) text += node.nodeValue;
    return cut(text.replace(/\s+/g, ' ').trim(), args.maxText, true);
  };
  const imageName = (el) => {
    const raw = el.getAttribute('src') || '';
    if (raw.startsWith('data:')) return cut(raw.slice(0, Math.max(5, raw.search(/[;,]/))), args.maxSrc, true);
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
    return cut(name, args.maxSrc, true);
  };

  // ── Walk ───────────────────────────────────────────────────────────────────
  // Measure at the top of the page, where a full-page screenshot draws fixed elements,
  // then scroll back so the page is left exactly as it was.
  const scrollX = window.scrollX;
  const scrollY = window.scrollY;
  if (scrollX !== 0 || scrollY !== 0) window.scrollTo(0, 0);
  try {
    const root = document.documentElement;
    const body = document.body;
    const docWidth = Math.max(root.scrollWidth, body ? body.scrollWidth : 0, root.clientWidth);
    const docHeight = Math.max(root.scrollHeight, body ? body.scrollHeight : 0, root.clientHeight);
    const offsetX = window.scrollX;
    const offsetY = window.scrollY;

    const styles = [];
    const styleIndex = new Map();
    const elements = [];
    let truncated = false;
    const stack = [[root, -1]];
    while (stack.length > 0) {
      const [el, parent] = stack.pop();
      if (skipTags.has(el.localName) || isMasked(el)) continue;
      const cs = getComputedStyle(el);
      if (cs.display === 'none' || Number.parseFloat(cs.opacity) === 0) continue;

      let index = parent;
      const r = el.getBoundingClientRect();
      const x = r.left + offsetX;
      const y = r.top + offsetY;
      const visible = cs.visibility !== 'hidden' && cs.visibility !== 'collapse' &&
        r.width > 0 && r.height > 0 &&
        x + r.width > 0 && y + r.height > 0 && x < docWidth && y < docHeight;
      if (visible) {
        if (elements.length >= maxElements) {
          truncated = true;
          break;
        }
        const values = props.map((prop) => cut(cs.getPropertyValue(prop), args.maxValue, false));
        const key = values.join('\u0001'); // never inside a value: cut() removes controls
        let s = styleIndex.get(key);
        if (s === undefined) {
          s = styles.length;
          styles.push(values);
          styleIndex.set(key, s);
        }
        const entry = { p: parent, tag: tagOf(el), sel: selectorOf(el), box: [round(x), round(y), round(r.width), round(r.height)], s };
        const text = ownText(el);
        if (text) entry.t = text;
        if (el.localName === 'img') {
          const src = imageName(el);
          if (src) entry.src = src;
        }
        elements.push(entry);
        index = elements.length - 1;
      }
      const children = el.children;
      for (let i = children.length - 1; i >= 0; i--) stack.push([children[i], index]);
    }
    const result = { document: { width: docWidth, height: docHeight }, props, styles, elements, truncated };
    return args.json ? JSON.stringify(result) : result;
  } finally {
    if (scrollX !== 0 || scrollY !== 0) window.scrollTo(scrollX, scrollY);
  }
}

/**
 * Runs collectStylesInPage in a Playwright page. Masks are resolved with the same
 * locators page.screenshot uses for its mask option, so every selector syntax
 * Playwright accepts is honoured.
 *
 * @param {import('playwright').Page} page
 * @param {object} options
 * @param {string[]} options.props
 * @param {string[]} [options.maskSelectors]
 * @param {number} options.maxElements
 * @param {object} options.limits - STYLES_LIMITS (maxValue, maxSelector, maxText, maxSrc)
 * @returns {Promise<{ document: object, props: string[], styles: string[][], elements: object[], truncated: boolean }>}
 */
export async function collectStyles(page, { props, maskSelectors = [], maxElements, limits }) {
  const handles = [];
  try {
    for (const selector of maskSelectors) handles.push(...await page.locator(selector).elementHandles());
    const json = await page.evaluate(collectStylesInPage, {
      json: true,
      props: [...props],
      maskSelectors,
      maskedElements: handles,
      maxElements,
      maxValue: limits.maxValue,
      maxSelector: limits.maxSelector,
      maxText: limits.maxText,
      maxSrc: limits.maxSrc
    });
    return JSON.parse(json);
  } finally {
    await Promise.all(handles.map((h) => h.dispose().catch(() => {})));
  }
}
