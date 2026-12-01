import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { captureScreenshots } from '../src/cli/capture.js';
import { collectStyles } from '../src/cli/styles/collect.js';
import { STYLE_PROPERTIES } from '../src/cli/styles/properties.js';
import { STYLES_LIMITS, validateStyles } from '../src/shared/schemas.js';
import { rowsWithColour } from './helpers/png-rows.js';

// The styles sidecar written by capture, against a real Chromium.

const sha = (data) => crypto.createHash('sha256').update(data).digest('hex');
const html = (body, head = '') => `<!doctype html><html><head><meta charset="utf-8">${head}</head><body style="margin:0;font-family:sans-serif">${body}</body></html>`;

const PAGES = {
  '/rules': html(`
    <div id="main" class="layout css-1x2y3z sc-abcdef item12345 wide">
      <h1 class="title">  Hello
        <b>bold</b>   world  </h1>
      <ul class="list"><li class="item">one</li><li class="item">two</li><li class="other">three</li></ul>
      <p class="long">${'word '.repeat(40)}</p>
      <img src="/assets/logo%20mark.png?v=123#x" width="20" height="10" alt="">
      <img src="data:image/gif;base64,R0lGODlhAQABAAAAACw=" width="10" height="10" alt="">
      <span class="dup" id="twice">a</span><span class="dup" id="twice">b</span>
    </div>
    <div style="display:none"><p>NOT_DISPLAYED</p></div>
    <div style="visibility:hidden;height:20px"><p style="visibility:visible">VISIBLE_IN_HIDDEN</p><p>HIDDEN_CHILD</p></div>
    <div style="opacity:0"><p>TRANSPARENT</p></div>
    <div style="height:0;overflow:visible;margin-bottom:60px"><p>OVERFLOWS_ZERO_HEIGHT</p></div>
    <div style="position:absolute;left:-500px;top:0;width:100px;height:20px">OUTSIDE</div>
    <div class="secret">SECRET_CSS<span>SECRET_CHILD</span></div>
    <div class="note">SECRET_PLAYWRIGHT_ONLY</div>
    <script>window.SCRIPT_TEXT = 'NOT_RECORDED';</script>
    <style>.title{color:rgb(1, 2, 3)}</style>`),
  // Scrolls itself on load and has a fixed header: collection must measure at the top
  // and leave the page exactly where it was.
  '/scrolled': html(`
    <header style="position:fixed;top:0;left:0;right:0;height:40px;background:#036;color:#fff">FIXED</header>
    <div style="height:1500px;padding-top:60px;background:linear-gradient(#fff,#ccc)">
      <p class="masked-clock">12:00:00</p>
      <p id="far" style="position:absolute;top:1200px;margin:0">FAR</p>
    </div>
    <script>window.scrollTo(0, 700); window.addEventListener('load', () => window.scrollTo(0, 700));</script>`),
  // A page script that breaks the collector (it replaces getComputedStyle).
  '/hostile': html('<p>hi</p><script>window.getComputedStyle = () => { throw new Error("nope"); };</script>'),
  '/many': html(`<div id="grid" style="display:flex;flex-wrap:wrap">${Array.from({ length: 2000 }, (_, i) =>
    `<span class="cell c${i % 7}" style="width:${10 + (i % 5)}px;height:10px;color:rgb(${i % 256},0,0)">${i % 3 ? '' : `t${i}`}</span>`).join('')}</div>`)
};

describe('styles sidecar capture (real Chromium)', { timeout: 60000 }, () => {
  let server;
  let baseUrl;
  let out;

  beforeAll(async () => {
    out = fs.mkdtempSync(path.join(os.tmpdir(), 'vrt-styles-capture-'));
    server = http.createServer((req, res) => {
      const page = PAGES[req.url.split('?')[0]];
      if (page === undefined) {
        res.writeHead(req.url.startsWith('/assets/') ? 200 : 404, { 'Content-Type': 'image/png' }).end();
        return;
      }
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(page);
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    baseUrl = `http://127.0.0.1:${server.address().port}`;
  });

  afterAll(async () => {
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(out, { recursive: true, force: true });
  });

  const config = (route, overrides = {}) => ({
    baseUrl,
    routes: [route],
    viewports: [{ name: 'desktop', width: 800, height: 600 }],
    maskSelectors: [],
    threshold: 0.01,
    ...overrides
  });
  const capture = (route, runId, overrides, options = {}) => captureScreenshots(config(route, overrides), { runId, outputDir: out, ...options });
  const readSidecar = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));

  describe('a page with every skip and selector rule', () => {
    let snap;
    let doc;
    let texts;
    const bySel = (sel) => doc.elements.find((e) => e.sel === sel);

    beforeAll(async () => {
      [snap] = await capture('/rules', 'rules', { maskSelectors: ['.secret', 'text=SECRET_PLAYWRIGHT_ONLY'] });
      doc = readSidecar(snap.stylesPath);
      texts = doc.elements.map((e) => e.t).filter(Boolean).join(' | ');
    }, 60000);

    it('writes <name>.styles.json next to the PNG, valid and tied to its hash', () => {
      expect(snap.stylesPath).toBe(path.join(out, 'rules', 'rules-desktop.styles.json'));
      expect(() => validateStyles(doc)).not.toThrow();
      expect(doc.png_sha256).toBe(sha(fs.readFileSync(snap.filepath)));
      expect(doc.props).toEqual([...STYLE_PROPERTIES]);
      expect(doc.page.viewport).toEqual({ width: 800, height: 600 });
      expect(doc.truncated).toBe(false);
      expect(doc.elements[0]).toMatchObject({ p: -1, tag: 'html', sel: 'html' });
      expect(doc.elements[1]).toMatchObject({ p: 0, tag: 'body', sel: 'body' });
    });

    it('keeps one element per line and interns identical style rows', () => {
      const text = fs.readFileSync(snap.stylesPath, 'utf8');
      const elementLines = text.split('\n').filter((l) => l.startsWith('{"p":'));
      expect(elementLines).toHaveLength(doc.elements.length);
      expect(doc.styles.length).toBeLessThan(doc.elements.length);
      const [li1, li2] = [bySel('#main > ul.list > li.item:nth-of-type(1)'), bySel('#main > ul.list > li.item:nth-of-type(2)')];
      expect(li1.s).toBe(li2.s);
    });

    it('records computed values', () => {
      const h1 = bySel('#main > h1.title');
      const value = (el, prop) => doc.styles[el.s][doc.props.indexOf(prop)];
      expect(value(h1, 'color')).toBe('rgb(1, 2, 3)');
      expect(value(h1, 'display')).toBe('block');
    });

    it('builds short, stable selectors', () => {
      // Hashed (css-*, sc-*) and 3+ digit classes dropped, at most two kept
      expect(bySel('#main')).toBeDefined();
      expect(doc.elements.some((e) => e.sel === 'body > div.layout.wide')).toBe(false); // #main is a clean unique id
      expect(bySel('#main > ul.list > li.other')).toBeDefined(); // unique among siblings: no :nth-of-type
      // A duplicated id is not an anchor
      expect(bySel('#main > span.dup:nth-of-type(1)')).toBeDefined();
      expect(doc.elements.every((e) => e.sel.length <= 200 && !/css-|sc-|item12345/.test(e.sel))).toBe(true);
    });

    it('records the element\'s own text, collapsed and cut to 80 characters', () => {
      expect(bySel('#main > h1.title').t).toBe('Hello world');
      expect(bySel('#main > h1.title > b').t).toBe('bold');
      const long = bySel('#main > p.long').t;
      expect([...long]).toHaveLength(80);
      expect(long.endsWith('…')).toBe(true);
    });

    it('records the file name of images, without the query', () => {
      const imgs = doc.elements.filter((e) => e.tag === 'img');
      expect(imgs.map((e) => e.src)).toEqual(['logo mark.png', 'data:image/gif']);
    });

    it('skips hidden, transparent, zero-size, outside, script and style elements', () => {
      for (const hidden of ['NOT_DISPLAYED', 'HIDDEN_CHILD', 'TRANSPARENT', 'OUTSIDE', 'NOT_RECORDED']) expect(texts).not.toContain(hidden);
      expect(texts).toContain('VISIBLE_IN_HIDDEN'); // visible child of a visibility:hidden parent
      expect(texts).toContain('OVERFLOWS_ZERO_HEIGHT'); // child of a zero-height parent
      expect(doc.elements.some((e) => ['script', 'style', 'head', 'meta'].includes(e.tag))).toBe(false);
    });

    it('leaves out masked elements and their content (CSS and Playwright-only selectors)', () => {
      for (const secret of ['SECRET_CSS', 'SECRET_CHILD', 'SECRET_PLAYWRIGHT_ONLY']) expect(texts).not.toContain(secret);
      expect(doc.elements.some((e) => e.sel.includes('secret') || e.sel.includes('note'))).toBe(false);
    });

    it('records parents as the nearest recorded ancestor', () => {
      doc.elements.forEach((e, i) => expect(e.p).toBeLessThan(i));
      const b = doc.elements.findIndex((e) => e.sel === '#main > h1.title > b');
      expect(doc.elements[doc.elements[b].p].sel).toBe('#main > h1.title');
    });
  });

  it('measures in page coordinates where the screenshot draws, and leaves the page scrolled where it was', async () => {
    let scrollAfter;
    const [snap] = await capture('/scrolled', 'scrolled', { maskSelectors: ['.masked-clock'] }, {
      onPage: async (page) => {
        scrollAfter = await page.evaluate(() => window.scrollY);
      }
    });
    expect(scrollAfter).toBe(700);
    const doc = readSidecar(snap.stylesPath);
    expect(doc.elements.find((e) => e.sel === '#far').box[1]).toBe(1200);
    // A full-page screenshot of a scrolled page draws a fixed header at its viewport
    // position plus the scroll offset: the sidecar must say the same as the pixels.
    const header = doc.elements.find((e) => e.t === 'FIXED');
    expect(header.box[1]).toBe(700);
    const rows = rowsWithColour(snap.filepath, 390, [0x00, 0x33, 0x66]);
    expect(rows).toEqual({ first: header.box[1], last: header.box[1] + header.box[3] - 1, count: header.box[3] });
    expect(doc.page.document.height).toBeGreaterThanOrEqual(1500);
  });

  it('the screenshot PNG is byte-identical with and without collection', async () => {
    for (const route of ['/scrolled', '/rules']) {
      const masks = { maskSelectors: ['.masked-clock', '.secret', 'text=SECRET_PLAYWRIGHT_ONLY'] };
      const [withStyles] = await capture(route, 'identical_on', { ...masks, explain: { enabled: true, maxElements: 2000 } });
      const [without] = await capture(route, 'identical_off', { ...masks, explain: { enabled: false, maxElements: 2000 } });
      expect(withStyles.stylesPath).not.toBeNull();
      expect(without.stylesPath).toBeNull();
      expect(sha(fs.readFileSync(withStyles.filepath))).toBe(sha(fs.readFileSync(without.filepath)));
    }
  });

  it('explain.enabled false writes nothing, and removes a sidecar left by a reused run id', async () => {
    const [first] = await capture('/rules', 'reused');
    expect(fs.existsSync(first.stylesPath)).toBe(true);
    const [second] = await capture('/rules', 'reused', { explain: { enabled: false, maxElements: 2000 } });
    expect(second.stylesPath).toBeNull();
    expect(fs.readdirSync(path.join(out, 'reused'))).toEqual(['rules-desktop.png']);
  });

  it('stops at explain.maxElements and marks the sidecar truncated', async () => {
    const [snap] = await capture('/rules', 'capped', { explain: { enabled: true, maxElements: 5 } });
    const doc = readSidecar(snap.stylesPath);
    expect(doc.elements).toHaveLength(5);
    expect(doc.truncated).toBe(true);
    expect(() => validateStyles(doc)).not.toThrow();
  });

  it('calls onPage with the page and the snapshot before the screenshot', async () => {
    const seen = [];
    await capture('/rules', 'hooked', {}, {
      onPage: (page, snap) => {
        seen.push({ ...snap, pngExists: fs.existsSync(snap.filepath), hasPage: typeof page.evaluate === 'function' });
      }
    });
    expect(seen).toEqual([expect.objectContaining({
      runId: 'hooked', route: '/rules', viewport: 'desktop', width: 800, height: 600,
      filename: 'rules-desktop.png', pngExists: false, hasPage: true,
      files: { png: 'rules-desktop.png', diff: 'rules-desktop-diff.png', styles: 'rules-desktop.styles.json', changes: 'rules-desktop.changes.json' }
    })]);
  });

  it('a page that replaces getComputedStyle cannot break collection (it runs in its own world)', async () => {
    const [snap] = await capture('/hostile', 'hostile');
    expect(snap.stylesPath).not.toBeNull();
    expect(readSidecar(snap.stylesPath).elements.some((e) => e.t === 'hi')).toBe(true);
  });

  it('honours mask selectors only Playwright understands (xpath=)', async () => {
    const [snap] = await capture('/rules', 'xpath', { maskSelectors: ['xpath=//div[@class="secret"]'] });
    const doc = readSidecar(snap.stylesPath);
    expect(doc.elements.some((e) => e.t === 'SECRET_CSS' || e.t === 'SECRET_CHILD')).toBe(false);
    expect(doc.elements.some((e) => e.t === 'SECRET_PLAYWRIGHT_ONLY')).toBe(true); // not masked here
  });

  // A regression guard, not a benchmark: the bound is loose so shared CI runners pass.
  // Measured on a developer machine: ~90 ms (median of 5) for this page.
  it('collects 2000 elements in under 1.5 s (loose CI bound; target ~150 ms)', async () => {
    let elapsed;
    let collected;
    await capture('/many', 'budget', {}, {
      onPage: async (page) => {
        await collectStyles(page, { props: STYLE_PROPERTIES, maxElements: 2000, limits: STYLES_LIMITS }); // warm-up
        const start = performance.now();
        collected = await collectStyles(page, { props: STYLE_PROPERTIES, maxElements: 2000, limits: STYLES_LIMITS });
        elapsed = performance.now() - start;
      }
    });
    console.log(`[budget] collected ${collected.elements.length} elements in ${elapsed.toFixed(1)} ms`);
    expect(collected.elements).toHaveLength(2000);
    expect(collected.truncated).toBe(true); // html, body, #grid and 2000 cells: more than the cap
    expect(elapsed).toBeLessThan(1500);
  });
});
