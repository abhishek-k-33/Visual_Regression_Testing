import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { snapshotFiles, getSnapshotFilename, assertUniqueSnapshotFiles } from '../src/cli/naming.js';
import { validateConfig, validateExplain, EXPLAIN_DEFAULTS } from '../src/cli/config.js';
import { STYLE_PROPERTIES } from '../src/cli/styles/properties.js';
import { STYLES_LIMITS, STYLES_SCHEMA, validateStyles, SchemaError } from '../src/shared/schemas.js';
import {
  stylesPathFor,
  buildStylesDocument,
  serializeStyles,
  fitStylesToLimit,
  writeStylesFile,
  readStylesSidecar,
  promoteStylesSidecar
} from '../src/cli/styles/sidecar.js';

const sha = (data) => crypto.createHash('sha256').update(data).digest('hex');

/** A small valid sidecar document (two props, three elements). */
function sampleDoc(overrides = {}) {
  return {
    schema: STYLES_SCHEMA,
    version: 1,
    png_sha256: sha('PNG'),
    page: { viewport: { width: 800, height: 600 }, document: { width: 800, height: 1200 } },
    props: ['display', 'color'],
    styles: [['block', 'rgb(0, 0, 0)'], ['inline', 'rgb(255, 0, 0)']],
    elements: [
      { p: -1, tag: 'html', sel: 'html', box: [0, 0, 800, 1200], s: 0 },
      { p: 0, tag: 'h1', sel: 'body > h1', box: [8, 21.44, 784, 37], s: 0, t: 'Hello' },
      { p: 1, tag: 'img', sel: 'body > h1 > img', box: [8, 21.44, 32, 32], s: 1, src: 'logo.png' }
    ],
    truncated: false,
    ...overrides
  };
}

describe('snapshotFiles (naming)', () => {
  it('derives every file of a route/viewport pair from one base name', () => {
    expect(snapshotFiles('/', 'desktop')).toEqual({
      png: 'index-desktop.png',
      diff: 'index-desktop-diff.png',
      styles: 'index-desktop.styles.json',
      changes: 'index-desktop.changes.json'
    });
    expect(snapshotFiles('/blog/post-1/', 'mobile').styles).toBe('blog_post-1-mobile.styles.json');
    expect(getSnapshotFilename('/about', 'm')).toBe(snapshotFiles('/about', 'm').png);
  });

  it('never puts a "." in the base name, so sidecars cannot collide with screenshots', () => {
    const { png, styles } = snapshotFiles('/a.b/c.styles', 'm');
    expect(png).toBe('a_b_c_styles-m.png');
    expect(styles).toBe('a_b_c_styles-m.styles.json');
    // Viewport names with "." are refused by the config, so they never reach naming.
    expect(() => validateConfig({ baseUrl: 'http://127.0.0.1:1', routes: ['/'], viewports: [{ name: 'a.b', width: 1, height: 1 }] }))
      .toThrow('may only contain alphanumeric characters, hyphens, and underscores');
  });

  it('assertUniqueSnapshotFiles still reports colliding pairs', () => {
    expect(() => assertUniqueSnapshotFiles(['/a-b', '/a'], [{ name: 'c' }, { name: 'b-c' }])).toThrow('would both write "a-b-c.png"');
  });
});

describe('explain config', () => {
  const base = { baseUrl: 'http://127.0.0.1:1', routes: ['/'], viewports: [{ name: 'd', width: 10, height: 10 }] };

  it('defaults to enabled with 2000 elements', () => {
    expect(validateConfig(base).explain).toEqual({ enabled: true, maxElements: 2000, timeoutMs: 5000 });
    expect(EXPLAIN_DEFAULTS).toEqual({ enabled: true, maxElements: 2000, timeoutMs: 5000 });
  });

  it('accepts enabled: false and a custom maxElements', () => {
    expect(validateConfig({ ...base, explain: { enabled: false } }).explain).toEqual({ enabled: false, maxElements: 2000, timeoutMs: 5000 });
    expect(validateExplain({ maxElements: 50 })).toEqual({ enabled: true, maxElements: 50, timeoutMs: 5000 });
    expect(validateExplain({ maxElements: STYLES_LIMITS.maxElements }).maxElements).toBe(10000);
  });

  it.each([
    [null, 'must be true, false or an object'],
    [[], 'must be true, false or an object'],
    ['yes', 'must be true, false or an object'],
    [{ enabled: 'no' }, '"explain.enabled" must be true or false'],
    [{ maxElements: 0 }, 'from 1 to 10000'],
    [{ maxElements: 10001 }, 'from 1 to 10000'],
    [{ maxElements: 2.5 }, 'from 1 to 10000'],
    [{ maxElements: '100' }, 'from 1 to 10000']
  ])('refuses %j', (explain, message) => {
    expect(() => validateConfig({ ...base, explain })).toThrow(message);
  });
});

describe('STYLE_PROPERTIES', () => {
  it('is the frozen list of visual computed properties, each once', () => {
    expect(Object.isFrozen(STYLE_PROPERTIES)).toBe(true);
    expect(new Set(STYLE_PROPERTIES).size).toBe(STYLE_PROPERTIES.length);
    for (const p of ['display', 'margin-left', 'border-top-color', 'border-style', 'background-image', 'font-family', 'text-decoration-line', 'gap', 'overflow']) {
      expect(STYLE_PROPERTIES).toContain(p);
    }
    expect(() => validateStyles(sampleDoc({ props: [...STYLE_PROPERTIES], styles: [STYLE_PROPERTIES.map(() => 'x'), STYLE_PROPERTIES.map(() => 'y')] }))).not.toThrow();
  });
});

describe('validateStyles', () => {
  it('accepts a valid sidecar and ignores unknown keys', () => {
    const doc = sampleDoc({ future_field: { anything: 1 } });
    expect(validateStyles(doc)).toBe(doc);
    doc.elements[0].later = 'ok';
    expect(() => validateStyles(doc)).not.toThrow();
  });

  const broken = (mutate) => {
    const doc = sampleDoc();
    mutate(doc);
    return doc;
  };

  it.each([
    ['not an object', () => [], 'must be a JSON object'],
    ['another schema', (d) => { d.schema = 'visual-ci-run'; }, 'schema must be'],
    ['another version', (d) => { d.version = 2; }, 'unsupported version'],
    ['a bad png hash', (d) => { d.png_sha256 = 'ABC'; }, 'png_sha256'],
    ['no page', (d) => { delete d.page; }, 'page must be an object'],
    ['a zero viewport', (d) => { d.page.viewport.width = 0; }, 'page.viewport.width'],
    ['a fractional document size', (d) => { d.page.document.height = 1.5; }, 'page.document.height'],
    ['empty props', (d) => { d.props = []; d.styles = []; d.elements = []; }, 'props must be'],
    ['a prop that is not a property name', (d) => { d.props[1] = 'Color;'; }, 'props[1]'],
    ['a duplicate prop', (d) => { d.props[1] = 'display'; }, 'listed twice'],
    ['a short styles row', (d) => { d.styles[1] = ['inline']; }, 'styles[1] must have one value per property'],
    ['a non-string value', (d) => { d.styles[0][1] = 0; }, 'styles[0][1] must be a string'],
    ['a value that is too long', (d) => { d.styles[0][1] = 'x'.repeat(201); }, 'styles[0][1] must be 0 to 200'],
    ['a value with a control character', (d) => { d.styles[0][1] = 'red\u0007'; }, 'control or invisible'],
    ['too many elements', (d) => { d.elements = Array(10001).fill(d.elements[0]); }, 'at most 10000'],
    ['an element that is not an object', (d) => { d.elements[1] = 'h1'; }, 'elements[1] must be an object'],
    ['a parent after the child', (d) => { d.elements[1].p = 1; }, 'elements[1].p'],
    ['a parent below -1', (d) => { d.elements[0].p = -2; }, 'elements[0].p'],
    ['a fractional parent', (d) => { d.elements[2].p = 0.5; }, 'elements[2].p'],
    ['a bad tag', (d) => { d.elements[1].tag = 'h1 onclick'; }, 'elements[1].tag'],
    ['an empty selector', (d) => { d.elements[1].sel = ''; }, 'elements[1].sel'],
    ['a selector that is too long', (d) => { d.elements[1].sel = 'a'.repeat(201); }, 'elements[1].sel'],
    ['a bidi override in a selector', (d) => { d.elements[1].sel = 'h1‮'; }, 'control or invisible'],
    ['a short box', (d) => { d.elements[1].box = [1, 2, 3]; }, 'box must be'],
    ['a NaN in the box', (d) => { d.elements[1].box[0] = Number.NaN; }, 'box[0]'],
    ['a negative width', (d) => { d.elements[1].box[2] = -1; }, 'box[2]'],
    ['a huge coordinate', (d) => { d.elements[1].box[1] = 1e8; }, 'box[1]'],
    ['a style index out of range', (d) => { d.elements[1].s = 2; }, 'elements[1].s'],
    ['a text that is too long', (d) => { d.elements[1].t = 'x'.repeat(81); }, 'elements[1].t'],
    ['a text with a zero-width space', (d) => { d.elements[1].t = 'a​b'; }, 'control or invisible'],
    ['a non-string text', (d) => { d.elements[1].t = 5; }, 'elements[1].t must be a string'],
    ['an src that is too long', (d) => { d.elements[2].src = 'x'.repeat(121); }, 'elements[2].src'],
    ['a missing truncated flag', (d) => { delete d.truncated; }, 'truncated must be']
  ])('refuses %s', (_label, mutate, message) => {
    const doc = typeof mutate === 'function' && mutate.length === 0 ? mutate() : broken(mutate);
    expect(() => validateStyles(doc)).toThrow(SchemaError);
    expect(() => validateStyles(doc)).toThrow(message);
  });

  it('counts text in code points: 80 emoji fit, 81 do not', () => {
    expect(() => validateStyles(broken((d) => { d.elements[1].t = '\u{1F600}'.repeat(80); }))).not.toThrow();
    expect(() => validateStyles(broken((d) => { d.elements[1].t = '\u{1F600}'.repeat(81); }))).toThrow('elements[1].t');
  });
});

describe('sidecar files', () => {
  let dir;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vrt-styles-'));
  });
  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('stylesPathFor puts the sidecar next to its PNG', () => {
    expect(stylesPathFor('/x/runs/r1/index-desktop.png')).toBe('/x/runs/r1/index-desktop.styles.json');
    expect(stylesPathFor('/x/a.PNG')).toBe('/x/a.styles.json');
    expect(() => stylesPathFor('/x/a.json')).toThrow('Not a .png path');
  });

  it('buildStylesDocument wraps collected data in a valid v1 document', () => {
    const collected = { document: { width: 800.4, height: 1199.6 }, props: ['display'], styles: [['block']], elements: [{ p: -1, tag: 'html', sel: 'html', box: [0, 0, 800, 1200], s: 0 }], truncated: false };
    const doc = buildStylesDocument(collected, { pngSha256: sha('x'), viewport: { width: 800, height: 600, name: 'ignored' } });
    expect(doc).toMatchObject({ schema: 'visual-ci-styles', version: 1, png_sha256: sha('x'), page: { viewport: { width: 800, height: 600 }, document: { width: 800, height: 1200 } } });
    expect(() => validateStyles(doc)).not.toThrow();
  });

  it('serializes one styles row and one element per line, as valid JSON', () => {
    const doc = sampleDoc();
    const text = serializeStyles(doc);
    expect(JSON.parse(text)).toEqual(doc);
    const lines = text.trimEnd().split('\n');
    expect(lines).toContain('{"p":0,"tag":"h1","sel":"body > h1","box":[8,21.44,784,37],"s":0,"t":"Hello"},');
    expect(lines).toContain('["inline","rgb(255, 0, 0)"]');
    expect(lines.at(-1)).toBe('"truncated":false}');
    expect(text.endsWith('\n')).toBe(true);
    expect(JSON.parse(serializeStyles({ ...doc, styles: [], elements: [] })).elements).toEqual([]);
    expect(() => serializeStyles({ ...doc, extra: 1 })).toThrow('Unexpected styles sidecar keys: extra');
  });

  /** n elements, each with its own style row and a long text. */
  function bigDoc(n) {
    const styles = [];
    const elements = [];
    for (let i = 0; i < n; i++) {
      styles.push(['block', `rgb(${i % 256}, ${Math.floor(i / 256) % 256}, 0)`]);
      elements.push({ p: i - 1, tag: 'div', sel: `div.item:nth-of-type(${i + 1})`, box: [i, i, 100, 20], s: i, t: 'x'.repeat(80) });
    }
    return sampleDoc({ styles, elements });
  }

  it('fitStylesToLimit keeps a small document as it is', () => {
    const doc = sampleDoc();
    const { doc: fitted, text } = fitStylesToLimit(doc);
    expect(fitted).toBe(doc);
    expect(text).toBe(serializeStyles(doc));
  });

  it('fitStylesToLimit drops texts first, marking the sidecar truncated', () => {
    const doc = bigDoc(100);
    const withoutText = Buffer.byteLength(serializeStyles({ ...doc, elements: doc.elements.map((e) => ({ ...e, t: undefined })) }));
    const { doc: fitted, text } = fitStylesToLimit(doc, withoutText + 10);
    expect(fitted.elements).toHaveLength(100);
    expect(fitted.elements.every((e) => e.t === undefined)).toBe(true);
    expect(fitted.truncated).toBe(true);
    expect(Buffer.byteLength(text)).toBeLessThanOrEqual(withoutText + 10);
    expect(doc.elements[0].t).toBe('x'.repeat(80)); // the input is not modified
  });

  it('fitStylesToLimit then drops elements from the end and the styles only they used', () => {
    const doc = bigDoc(3000);
    const { doc: fitted, text } = fitStylesToLimit(doc, 64 * 1024);
    expect(Buffer.byteLength(text)).toBeLessThanOrEqual(64 * 1024);
    expect(fitted.truncated).toBe(true);
    expect(fitted.elements.length).toBeGreaterThan(100);
    expect(fitted.elements.length).toBeLessThan(3000);
    expect(fitted.styles).toHaveLength(fitted.elements.length); // one row each, re-indexed
    expect(fitted.elements.map((e) => e.sel)).toEqual(doc.elements.slice(0, fitted.elements.length).map((e) => e.sel));
    expect(() => validateStyles(JSON.parse(text))).not.toThrow();
  });

  it('a 2000-element sidecar with full texts fits in 1 MB without dropping anything', () => {
    const doc = bigDoc(2000);
    const { doc: fitted } = fitStylesToLimit(doc);
    expect(fitted).toBe(doc);
  });

  it('writeStylesFile writes atomically and leaves no temp file', () => {
    const file = path.join(dir, 'a.styles.json');
    writeStylesFile(file, '{"x":1}\n');
    writeStylesFile(file, '{"x":2}\n');
    expect(fs.readFileSync(file, 'utf8')).toBe('{"x":2}\n');
    expect(fs.readdirSync(dir)).toEqual(['a.styles.json']);
  });

  describe('readStylesSidecar', () => {
    const file = () => path.join(dir, 'a.styles.json');

    it('returns a valid sidecar', () => {
      fs.writeFileSync(file(), serializeStyles(sampleDoc()));
      expect(readStylesSidecar(file())).toEqual({ available: true, styles: sampleDoc(), text: serializeStyles(sampleDoc()) });
      expect(readStylesSidecar(file(), { pngSha256: sha('PNG') }).available).toBe(true);
    });

    it.each([
      ['missing', () => {}, 'missing'],
      ['not JSON', () => fs.writeFileSync(file(), '{nope'), 'not valid JSON'],
      ['invalid', () => fs.writeFileSync(file(), JSON.stringify({ ...sampleDoc(), version: 9 })), 'invalid: unsupported version'],
      ['a folder', () => fs.mkdirSync(file()), 'not a regular file'],
      ['a symlink', () => {
        fs.writeFileSync(path.join(dir, 'real.json'), serializeStyles(sampleDoc()));
        fs.symlinkSync(path.join(dir, 'real.json'), file());
      }, 'is a symlink'],
      ['too large', () => fs.writeFileSync(file(), ' '.repeat(STYLES_LIMITS.maxReadBytes + 1)), 'too large']
    ])('treats a sidecar that is %s as unavailable', (_label, setup, reason) => {
      setup();
      expect(readStylesSidecar(file())).toEqual({ available: false, reason: expect.stringContaining(reason) });
    });

    it('treats a sidecar of another PNG as unavailable (stale)', () => {
      fs.writeFileSync(file(), serializeStyles(sampleDoc()));
      expect(readStylesSidecar(file(), { pngSha256: sha('OTHER') })).toEqual({ available: false, reason: expect.stringContaining('stale') });
    });
  });

  describe('promoteStylesSidecar (the one rule for promoting a screenshot)', () => {
    const from = () => path.join(dir, 'runs', 'r1', 'index-d.png');
    const to = () => path.join(dir, 'baselines', 'index-d.png');
    beforeEach(() => {
      fs.mkdirSync(path.dirname(from()), { recursive: true });
      fs.mkdirSync(path.dirname(to()), { recursive: true });
      fs.writeFileSync(from(), 'PNG');
      fs.copyFileSync(from(), to());
    });

    it('copies a valid sidecar of the promoted PNG', () => {
      fs.writeFileSync(stylesPathFor(from()), serializeStyles(sampleDoc()));
      expect(promoteStylesSidecar(from(), to())).toBe(stylesPathFor(to()));
      expect(fs.readFileSync(stylesPathFor(to()), 'utf8')).toBe(serializeStyles(sampleDoc()));
    });

    it('removes a stale destination sidecar when the source has none', () => {
      fs.writeFileSync(stylesPathFor(to()), 'OLD');
      expect(promoteStylesSidecar(from(), to(), { pngSha256: sha('PNG') })).toBeNull();
      expect(fs.existsSync(stylesPathFor(to()))).toBe(false);
    });

    it('does not copy (and removes the old one) when the source sidecar is invalid or of another PNG', () => {
      fs.writeFileSync(stylesPathFor(to()), 'OLD');
      fs.writeFileSync(stylesPathFor(from()), serializeStyles(sampleDoc({ png_sha256: sha('SOMETHING ELSE') })));
      expect(promoteStylesSidecar(from(), to())).toBeNull();
      expect(fs.existsSync(stylesPathFor(to()))).toBe(false);
    });

    it('with explain off ({ enabled: false }) copies nothing, even a valid sidecar, and removes the destination\'s', () => {
      fs.writeFileSync(stylesPathFor(from()), serializeStyles(sampleDoc()));
      fs.writeFileSync(stylesPathFor(to()), 'OLD');
      expect(promoteStylesSidecar(from(), to(), { enabled: false })).toBeNull();
      expect(fs.existsSync(stylesPathFor(to()))).toBe(false);
      expect(fs.existsSync(stylesPathFor(from()))).toBe(true); // the source is not touched
    });

    it('works when there is nothing on either side', () => {
      expect(promoteStylesSidecar(from(), to())).toBeNull();
      expect(fs.readdirSync(path.dirname(to()))).toEqual(['index-d.png']);
    });
  });
});

describe('git settings for sidecars', () => {
  const git = (...args) => execFileSync('git', args, { encoding: 'utf8' });

  it('marks *.styles.json as generated and not text-diffed', () => {
    const out = git('check-attr', 'diff', 'linguist-generated', '--', 'storage/baselines/index-desktop.styles.json');
    expect(out).toContain('diff: unset');
    expect(out).toContain('linguist-generated: set');
  });

  it('ignores the demo\'s sidecars and the .vrt-<hex> temp and backup files in storage/baselines', () => {
    const ignored = (file) => {
      try {
        git('check-ignore', '-q', file);
        return true;
      } catch {
        return false;
      }
    };
    expect(ignored('storage/baselines/__vrt_demo-desktop.styles.json')).toBe(true);
    // Temp and backup files of writes and approvals: .vrt-<hex>.tmp / .vrt-<hex>.bak
    expect(ignored('storage/baselines/.vrt-0123456789ab.tmp')).toBe(true);
    expect(ignored('storage/baselines/.vrt-0123456789ab.bak')).toBe(true);
    expect(ignored('storage/baselines/index-desktop.styles.json')).toBe(false); // committed with its baseline
  });
});
