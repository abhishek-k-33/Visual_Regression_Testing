import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { validateConfig, validateExplain, EXPLAIN_DEFAULTS } from '../src/cli/config.js';
import { parseCollected } from '../src/cli/styles/collect.js';
import { STYLES_LIMITS, STYLES_SCHEMA } from '../src/shared/schemas.js';
import {
  buildStylesDocument,
  serializeStyles,
  fitStylesToLimit,
  writeStylesFile,
  promoteStylesSidecar
} from '../src/cli/styles/sidecar.js';

const sha = (data) => crypto.createHash('sha256').update(data).digest('hex');

describe('explain config (review fixes)', () => {
  const base = { baseUrl: 'http://127.0.0.1:1', routes: ['/'], viewports: [{ name: 'd', width: 10, height: 10 }] };
  afterEach(() => vi.restoreAllMocks());

  it('defaults include a 5 s collection deadline', () => {
    expect(EXPLAIN_DEFAULTS).toEqual({ enabled: true, maxElements: 2000, timeoutMs: 5000 });
    expect(validateConfig(base).explain).toEqual({ enabled: true, maxElements: 2000, timeoutMs: 5000 });
  });

  it('accepts true/false as shorthand', () => {
    expect(validateConfig({ ...base, explain: false }).explain).toEqual({ enabled: false, maxElements: 2000, timeoutMs: 5000 });
    expect(validateConfig({ ...base, explain: true }).explain).toEqual(EXPLAIN_DEFAULTS);
  });

  it('warns about an unknown key next to "enabled" instead of failing', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(validateExplain({ enabled: true, colour: 'red', maxElements: 10 })).toEqual({ enabled: true, maxElements: 10, timeoutMs: 5000 });
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('unknown key "explain.colour" is ignored'));
  });

  // Turning collection off is a privacy choice: a typo must not silently leave it on.
  it.each([['enable'], ['disabled'], ['disable'], ['Enabled'], ['ENABLED'], ['enabeld'], ['enabld'], ['isEnabled']])(
    'refuses "%s", a near-miss of "enabled"', (key) => {
      expect(() => validateExplain({ [key]: false })).toThrow(`unknown key "explain.${key}": did you mean "enabled"?`);
      expect(() => validateExplain({ enabled: false, [key]: false })).toThrow('did you mean "enabled"?');
    });

  it('refuses any unknown key when "enabled" is not given', () => {
    expect(() => validateExplain({ maxElements: 10, off: true })).toThrow('unknown key "explain.off"');
  });

  it.each([[0], [99], [60001], [1.5], ['5000']])('refuses timeoutMs %j', (timeoutMs) => {
    expect(() => validateExplain({ timeoutMs })).toThrow('"explain.timeoutMs" must be an integer from 100 to 60000');
  });

  it('accepts timeoutMs in range', () => {
    expect(validateExplain({ timeoutMs: 100 }).timeoutMs).toBe(100);
  });
});

describe('parseCollected: the Node side never trusts the page\'s answer', () => {
  const ok = (elements = []) => JSON.stringify({ document: { width: 1, height: 1 }, props: ['color'], styles: [], elements, truncated: false });

  it('parses a normal result', () => {
    expect(parseCollected(ok(), { maxElements: 5 }).elements).toEqual([]);
  });

  it('refuses more than 8M characters before parsing them', () => {
    const parse = vi.spyOn(JSON, 'parse');
    try {
      // A JavaScript string's length counts UTF-16 code units, so the limit does too.
      expect(STYLES_LIMITS.maxCollectedChars).toBe(8 * 1024 * 1024);
      expect(() => parseCollected('x'.repeat(STYLES_LIMITS.maxCollectedChars + 1), { maxElements: 5 }))
        .toThrow('longer than 8388608 characters');
      expect(parse).not.toHaveBeenCalled();
    } finally {
      parse.mockRestore();
    }
  });

  it('refuses more elements than asked for, or anything that is not the expected shape', () => {
    expect(() => parseCollected(ok([{}, {}, {}]), { maxElements: 2 })).toThrow('3 elements; at most 2');
    expect(() => parseCollected(42, { maxElements: 2 })).toThrow('not a JSON string');
    expect(() => parseCollected('{"elements":"x"}', { maxElements: 2 })).toThrow('unexpected result');
  });
});

describe('sidecar helpers (review fixes)', () => {
  let dir;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vrt-styles-fix-'));
  });
  afterEach(() => {
    vi.restoreAllMocks();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  function docWithTexts(n) {
    return {
      schema: STYLES_SCHEMA, version: 1, png_sha256: sha('x'),
      page: { viewport: { width: 10, height: 10 }, document: { width: 10, height: 10 } },
      props: ['color'], styles: [['red']],
      elements: Array.from({ length: n }, (_, i) => ({ p: i - 1, tag: 'p', sel: `p:nth-of-type(${i + 1})`, box: [0, i, 10, 1], s: 0, t: 'y'.repeat(80) })),
      truncated: false
    };
  }

  it('fitStylesToLimit drops texts from the end first, only as many as needed', () => {
    const doc = docWithTexts(100);
    const full = Buffer.byteLength(serializeStyles(doc));
    const perText = Buffer.byteLength(',"t":"' + 'y'.repeat(80) + '"');
    const { doc: fitted, text } = fitStylesToLimit(doc, full - perText * 30);
    expect(Buffer.byteLength(text)).toBeLessThanOrEqual(full - perText * 30);
    expect(fitted.elements).toHaveLength(100);
    const withText = fitted.elements.map((e) => e.t !== undefined);
    expect(withText.slice(0, 69).every(Boolean)).toBe(true); // the first ones keep their text
    expect(withText.slice(71).some(Boolean)).toBe(false); // the last ones lost it
    expect(fitted.truncated).toBe(true);
  });

  it('buildStylesDocument clamps the document size to the format\'s bounds', () => {
    const doc = buildStylesDocument({ document: { width: 3e7, height: -5 }, props: ['color'], styles: [], elements: [], truncated: false },
      { pngSha256: sha('x'), viewport: { width: 10, height: 10 } });
    expect(doc.page.document).toEqual({ width: STYLES_LIMITS.maxDocumentSize, height: 0 });
  });

  it('writeStylesFile uses a short temp name, so long file names still fit', () => {
    const write = vi.spyOn(fs, 'writeFileSync');
    const file = path.join(dir, `${'n'.repeat(240)}.styles.json`);
    writeStylesFile(file, '{}\n');
    expect(path.basename(write.mock.calls[0][0])).toMatch(/^\.vrt-[0-9a-f]{12}\.tmp$/);
    expect(fs.readFileSync(file, 'utf8')).toBe('{}\n');
  });

  it('promoteStylesSidecar treats a sidecar name over 255 bytes as "no sidecar"', () => {
    const name = `${'r'.repeat(242)}-desktop.png`; // 254 bytes: fine as a PNG, too long as .styles.json
    fs.mkdirSync(path.join(dir, 'a'));
    fs.mkdirSync(path.join(dir, 'b'));
    fs.writeFileSync(path.join(dir, 'a', name), 'PNG');
    fs.writeFileSync(path.join(dir, 'b', name), 'PNG');
    expect(promoteStylesSidecar(path.join(dir, 'a', name), path.join(dir, 'b', name))).toBeNull();
  });
});
