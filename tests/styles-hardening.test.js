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

// The page under test is not trusted by the styles collector: its scripts can replace
// any built-in in the page's own JavaScript world, scroll the page, react to scrolling,
// and build absurd layouts. None of that may hang the capture, leak masked text, blow
// up memory, or change the screenshot. (Based on the B1 review's experiment scripts.)

const sha = (data) => crypto.createHash('sha256').update(data).digest('hex');
const page = (body) => `<!doctype html><html><head><meta charset="utf-8"></head><body style="margin:0;font-family:sans-serif">${body}</body></html>`;

const PAGES = {
  // Every element's geometry call would never return in the page's own world.
  '/hang': page('<p>hello</p><script>Element.prototype.getBoundingClientRect = function(){ for(;;){} };</script>'),
  // Mask checks that always say "not masked".
  '/mask-bypass': page(`<div class="secret">MASKED_TEXT<span>MASKED_CHILD</span></div><div class="note">MASKED_BY_XPATH</div><p>visible</p>
    <script>Element.prototype.matches = function(){ return false; }; Element.prototype.closest = function(){ return null; };
    Set.prototype.has = function(){ return false; }; Array.prototype.includes = function(){ return false; };</script>`),
  // A JSON.stringify that inflates the result to ~45 MB.
  '/huge-json': page(`<p>x</p><script>const s = JSON.stringify; JSON.stringify = function(v){ if (v && v.elements) {
    const els = []; for (let i = 0; i < 400000; i++) els.push({p:-1,tag:'div',sel:'div',box:[0,0,1,1],s:0,t:'x'.repeat(80)}); v.elements = els; } return s(v); };</script>`),
  // Scrolled on load, then scrollTo is replaced by something that fails if called.
  '/no-scroll': page(`<div style="height:1500px">tall</div><p id="end" style="margin:0">END</p>
    <script>const real = window.scrollTo.bind(window); addEventListener('load', () => real(0, 300));
    window.scrollTo = function(){ document.title = 'SCROLLED'; throw new Error('do not scroll me'); }; window.scroll = window.scrollTo;</script>`),
  // Scrolls itself on load, then repaints when it sees any scroll: collection must not scroll.
  '/scroll-hook': `<!doctype html><body style="margin:0"><div style="height:2000px;background:linear-gradient(#fff,#ccd)">top</div><div id="b"></div>
    <header style="position:fixed;top:0;left:0;right:0;height:30px;background:#036;color:#fff">FIXED<span>INNER</span></header>
    <div style="position:sticky;top:0;height:20px">STICKY</div>
    <script>addEventListener('load', () => { scrollTo(0, 500); setTimeout(() => {
      addEventListener('scroll', () => { document.getElementById('b').textContent = 'SCROLLED'; document.body.style.background = 'red'; });
    }, 50); });</script></body>`,
  // Signed URLs, form text and editable text.
  '/privacy': page(`<textarea>DEFAULT_TEXTAREA_SECRET</textarea><input value="INPUT_VAL"><input type=password value="PW">
    <select><option>OPT_A</option><option selected>OPT_B</option></select>
    <div contenteditable>EDITABLE</div>
    <div class="bg" style="width:50px;height:50px;background-image:url('https://cdn.example.com/u/42/avatar.png?X-Amz-Signature=SECRET_TOKEN&session=abc#frag'),
      linear-gradient(red, blue), url('data:image/svg+xml;utf8,<svg xmlns=%22http://www.w3.org/2000/svg%22/>')"></div>`),
  // One element far larger than any real page.
  '/giant': page(`<div style="overflow:hidden;width:300px;height:50px"><div id="giant" style="width:200px;height:20px;background:#eee;
    transform:scale(100000);transform-origin:0 0">giant</div></div><p>after</p>`),
  // A mask inside a shadow root hides slotted page text (Playwright's CSS pierces shadow roots).
  '/shadow': page(`<my-card>SLOTTED_SECRET</my-card><p>ok</p><script>
    customElements.define('my-card', class extends HTMLElement { constructor() { super();
      this.attachShadow({ mode: 'open' }).innerHTML = '<div class="secret" style="padding:4px"><slot></slot></div>'; } });</script>`),
  // A masked box that covers only part of a paragraph's text.
  '/overlap': page(`<p id="para" style="margin:0;font-size:20px;width:380px">PARTIAL_SECRET then more words here</p>
    <div class="cover" style="position:absolute;left:0;top:0;width:60px;height:30px;background:#000"></div><p>clean</p>`),
  // URLs in every awkward shape.
  '/urls': page(`
    <div id="a" style="width:9px;height:9px;background-image:image-set('https://h.example/a.png?tok=IMGSET1' 1x)"></div>
    <div id="i" style="width:9px;height:9px;background-image:url('https://h.example/SECRETPATH10/a%2F..%2Fb.png')"></div>
    <div id="j" style="width:9px;height:9px;background-image:url('javascript:alert(SECRET11)')"></div>
    <div id="k" style="width:9px;height:9px;background-image:url('about:blank#SECRET12'),url('mailto:x@y?SECRET13')"></div>
    <div id="h" style="width:9px;height:9px;background-image:url('blob:https://h.example/TOKEN9-uuid')"></div>
    <div id="s" style="width:9px;height:9px;background-image:url('https://h.example/p.png;jsessionid=SESS15')"></div>
    <img id="m" src="https://h.example/img/p.png;jsessionid=SESS14?x=1" width=10 height=10>
    <img id="n" src="https://h.example/img/x%2Fy.png" width=10 height=10>`),
  '/many': page(`<div id="grid" style="display:flex;flex-wrap:wrap">${Array.from({ length: 3000 }, (_, i) =>
    `<span class="cell c${i % 7}" style="width:${10 + (i % 5)}px;height:10px;color:rgb(${i % 256},0,0)">${i % 3 ? '' : `t${i}`}</span>`).join('')}</div>`)
};

describe('styles collection against hostile pages (real Chromium)', { timeout: 60000 }, () => {
  let server;
  let baseUrl;
  let out;

  beforeAll(async () => {
    out = fs.mkdtempSync(path.join(os.tmpdir(), 'vrt-styles-hostile-'));
    server = http.createServer((req, res) => {
      const body = PAGES[req.url];
      res.writeHead(body ? 200 : 404, { 'Content-Type': 'text/html; charset=utf-8' }).end(body || '');
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    baseUrl = `http://127.0.0.1:${server.address().port}`;
  });

  afterAll(async () => {
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(out, { recursive: true, force: true });
  });

  const capture = (route, runId, overrides = {}) => captureScreenshots({
    baseUrl, routes: [route], viewports: [{ name: 'd', width: 400, height: 300 }], maskSelectors: [], threshold: 0.01, ...overrides
  }, { runId, outputDir: out, networkIdleTimeout: 500 });
  const sidecarText = (snap) => fs.readFileSync(snap.stylesPath, 'utf8');

  it('a page that makes geometry calls loop forever cannot hang the capture', async () => {
    const start = Date.now();
    const [snap] = await capture('/hang', 'hang');
    expect(Date.now() - start).toBeLessThan(15000);
    expect(fs.existsSync(snap.filepath)).toBe(true);
    // The collector runs in its own JavaScript world: the page's override never runs.
    expect(snap.stylesPath).not.toBeNull();
    expect(JSON.parse(sidecarText(snap)).elements.some((e) => e.t === 'hello')).toBe(true);
  });

  it('a collection that exceeds explain.timeoutMs is abandoned: warning, no sidecar, the PNG is still taken', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const start = Date.now();
      const [snap] = await capture('/many', 'deadline', { explain: { enabled: true, maxElements: 2000, timeoutMs: 1 } });
      expect(Date.now() - start).toBeLessThan(15000);
      expect(snap.stylesPath).toBeNull();
      expect(fs.readdirSync(path.join(out, 'deadline'))).toEqual(['many-d.png']);
      expect(warn).toHaveBeenCalledWith(expect.stringMatching(/No styles sidecar for \/many @ d: .*timed out after 1 ms/));
    } finally {
      warn.mockRestore();
    }
  });

  it('overriding matches, closest, Set and Array in the page cannot leak masked text', async () => {
    const [snap] = await capture('/mask-bypass', 'bypass', { maskSelectors: ['.secret', 'xpath=//div[@class="note"]'] });
    const text = sidecarText(snap);
    for (const secret of ['MASKED_TEXT', 'MASKED_CHILD', 'MASKED_BY_XPATH']) expect(text).not.toContain(secret);
    expect(text).toContain('visible');
  });

  it('a fake JSON.stringify cannot inflate the result', async () => {
    const before = process.memoryUsage().rss;
    const [snap] = await capture('/huge-json', 'huge');
    const doc = JSON.parse(sidecarText(snap));
    expect(doc.elements.length).toBeLessThan(10);
    expect(process.memoryUsage().rss - before).toBeLessThan(200 * 1024 * 1024);
  });

  it('never scrolls: a replaced scrollTo is not called', async () => {
    const [snap] = await capture('/no-scroll', 'noscroll');
    const doc = JSON.parse(sidecarText(snap));
    expect(doc.elements.find((e) => e.sel === '#end').box[1]).toBe(1500);
  });

  it('the PNG is identical with explain on and off, even for a page that reacts to scrolling', async () => {
    const [on] = await capture('/scroll-hook', 'hook_on', { explain: { enabled: true, maxElements: 2000 } });
    const [off] = await capture('/scroll-hook', 'hook_off', { explain: { enabled: false, maxElements: 2000 } });
    expect(sha(fs.readFileSync(on.filepath))).toBe(sha(fs.readFileSync(off.filepath)));
    const doc = JSON.parse(sidecarText(on));
    expect(doc.elements.some((e) => e.t === 'SCROLLED')).toBe(false);
    // Fixed elements (and what is inside them) are where the full-page screenshot draws
    // them: their viewport position plus the scroll offset (500). The pixels agree.
    const header = doc.elements.find((e) => e.t === 'FIXED');
    expect(header.box[1]).toBe(500);
    expect(doc.elements.find((e) => e.t === 'INNER').box[1]).toBe(500);
    expect(rowsWithColour(on.filepath, 390, [0x00, 0x33, 0x66])).toEqual({ first: 500, last: 529, count: 30 });
    expect(header.box[3]).toBe(30);
    expect(doc.elements.find((e) => e.t === 'top').box[1]).toBe(0); // in-flow: page coordinates
  });

  it('stores only the file name of background-image URLs: no query, fragment or data', async () => {
    const [snap] = await capture('/privacy', 'privacy');
    const text = sidecarText(snap);
    for (const secret of ['X-Amz-Signature', 'SECRET_TOKEN', 'session=abc', 'cdn.example.com', '#frag', '<svg']) expect(text).not.toContain(secret);
    const doc = JSON.parse(text);
    const bg = doc.elements.find((e) => e.sel.includes('div.bg'));
    expect(doc.styles[bg.s][doc.props.indexOf('background-image')])
      .toBe('url("avatar.png"), linear-gradient(rgb(255, 0, 0), rgb(0, 0, 255)), url("data:image/svg+xml")');
  });

  it('does not record the text of textarea, select and option (contenteditable text is page text)', async () => {
    const [snap] = await capture('/privacy', 'privacy_text');
    const text = sidecarText(snap);
    for (const secret of ['DEFAULT_TEXTAREA_SECRET', 'INPUT_VAL', 'OPT_A', 'OPT_B']) expect(text).not.toContain(secret);
    expect(text).toContain('EDITABLE');
  });

  it('a mask inside a shadow root hides slotted text from the sidecar too', async () => {
    const [snap] = await capture('/shadow', 'shadow', { maskSelectors: ['.secret'] });
    const text = sidecarText(snap);
    expect(text).not.toContain('SLOTTED_SECRET');
    expect(text).toContain('"t":"ok"');
  });

  it('drops an element\'s text when any of it lies under a mask, even if the element is not inside', async () => {
    const [snap] = await capture('/overlap', 'overlap', { maskSelectors: ['.cover'] });
    const doc = JSON.parse(sidecarText(snap));
    const para = doc.elements.find((e) => e.sel === '#para');
    expect(para).toBeDefined(); // the element itself stays
    expect(para.t).toBeUndefined();
    expect(sidecarText(snap)).not.toContain('PARTIAL_SECRET');
    expect(doc.elements.some((e) => e.t === 'clean')).toBe(true);
  });

  it('reduces every URL to a file name, cut at ";", and other schemes to the scheme alone', async () => {
    const [snap] = await capture('/urls', 'urls');
    const text = sidecarText(snap);
    for (const secret of ['IMGSET1', 'SECRETPATH10', 'SECRET11', 'alert', 'SECRET12', 'SECRET13', 'x@y', 'TOKEN9', 'SESS14', 'SESS15', 'jsessionid', 'h.example']) {
      expect(text).not.toContain(secret);
    }
    const doc = JSON.parse(text);
    const bg = (id) => doc.styles[doc.elements.find((e) => e.sel === `#${id}`).s][doc.props.indexOf('background-image')];
    expect(bg('a')).toBe('image-set(url("a.png") 1dppx)');
    expect(bg('i')).toBe('url("b.png")'); // %2F decodes to "/": only what follows the last one
    expect(bg('j')).toBe('url("javascript:")');
    expect(bg('k')).toBe('url("about:"), url("mailto:")');
    expect(bg('h')).toBe('url("blob:")');
    expect(bg('s')).toBe('url("p.png")');
    expect(doc.elements.find((e) => e.sel === '#m').src).toBe('p.png');
    expect(doc.elements.find((e) => e.sel === '#n').src).toBe('y.png');
  });

  it('stops near the size limit inside the page, marking the result truncated', async () => {
    let collected;
    await captureScreenshots({ baseUrl, routes: ['/many'], viewports: [{ name: 'd', width: 400, height: 300 }], explain: false }, {
      runId: 'chars', outputDir: out, networkIdleTimeout: 500,
      onPage: async (p) => {
        collected = await collectStyles(p, { props: STYLE_PROPERTIES, maxElements: 2000, limits: STYLES_LIMITS, maxChars: 20000 });
      }
    });
    expect(collected.truncated).toBe(true);
    expect(JSON.stringify(collected).length).toBeLessThanOrEqual(20000);
    expect(collected.elements.length).toBeGreaterThan(10);
  });

  it('clamps a giant element to the format\'s bounds instead of dropping the whole sidecar', async () => {
    const [snap] = await capture('/giant', 'giant');
    expect(snap.stylesPath).not.toBeNull();
    const doc = JSON.parse(sidecarText(snap));
    expect(() => validateStyles(doc)).not.toThrow();
    expect(doc.elements.find((e) => e.sel === '#giant').box[2]).toBe(STYLES_LIMITS.maxCoordinate);
    expect(doc.elements.some((e) => e.t === 'after')).toBe(true);
  });

  it('stops walking after maxVisited nodes and marks the result truncated', async () => {
    let collected;
    await captureScreenshots({ baseUrl, routes: ['/many'], viewports: [{ name: 'd', width: 400, height: 300 }], explain: { enabled: false } }, {
      runId: 'visited', outputDir: out, networkIdleTimeout: 500,
      onPage: async (p) => {
        collected = await collectStyles(p, { props: STYLE_PROPERTIES, maxElements: 2000, limits: STYLES_LIMITS, maxVisited: 50 });
      }
    });
    expect(collected.truncated).toBe(true);
    expect(collected.elements.length).toBeLessThanOrEqual(50);
  });
});
