import { describe, it, expect } from 'vitest';
import { diffMask, diffRegions } from '../src/cli/explain/regions.js';
import { matchElements } from '../src/cli/explain/match.js';
import {
  explainChanges, fitChanges, serializeChanges, unavailableChanges, ExplainTimeoutError, statusOf
} from '../src/cli/explain/explain.js';
import { headline, summaryLines, explanationSummary, shortSelector, propNames } from '../src/cli/explain/format.js';
import { validateChanges, CHANGES_LIMITS, SchemaError } from '../src/shared/schemas.js';
import { sidecar, maskWith, diffImageWith, IMAGE } from './helpers/explain-fixtures.js';
import { STYLE_PROPERTIES } from '../src/cli/styles/properties.js';

// "What changed" (B2): the pure modules. Synthetic sidecars and masks, no browser.

const regionsOf = (rects, opts) => diffRegions(maskWith(800, 600, rects), opts);
const explain = (rects, baseline, current, extra = {}) => {
  const doc = explainChanges({ regions: regionsOf(rects), baseline, current, image: IMAGE, ...extra });
  validateChanges(doc);
  return doc;
};
const body = (extra = {}) => ({ tag: 'body', sel: 'body', box: [0, 0, 800, 600], ...extra });

describe('diffRegions', () => {
  it('counts only exact red pixels, never the yellow anti-aliasing', () => {
    const image = diffImageWith(100, 100, [[10, 10, 5, 5]], [[50, 50, 20, 20]]);
    expect(diffMask(image).mask.reduce((a, b) => a + b, 0)).toBe(25);
    expect(diffRegions(image).regions).toEqual([{ id: 1, box: [10, 10, 5, 5], pixels: 25 }]);
    // Almost red is not red either.
    const near = diffImageWith(40, 40, []);
    near.data.set([254, 0, 0, 255], 0);
    expect(diffRegions(near).regions).toEqual([]);
  });

  it('gives tight pixel boxes (not cell boxes) and pixel counts', () => {
    const { regions } = regionsOf([[13, 21, 3, 2]]);
    expect(regions).toEqual([{ id: 1, box: [13, 21, 3, 2], pixels: 6 }]);
  });

  it('merges boxes closer than mergeGap and keeps farther ones apart', () => {
    expect(regionsOf([[0, 0, 10, 10], [30, 0, 10, 10]]).regions).toHaveLength(1); // gap 20 < 24
    expect(regionsOf([[0, 0, 10, 10], [40, 0, 10, 10]]).regions).toHaveLength(2); // gap 30
    expect(regionsOf([[0, 0, 10, 10], [40, 0, 10, 10]], { mergeGap: 31 }).regions).toHaveLength(1);
    // Merging is repeated: a chain of close boxes becomes one.
    const chain = regionsOf([[0, 0, 4, 4], [20, 0, 4, 4], [40, 0, 4, 4], [60, 0, 4, 4]]);
    expect(chain.regions).toEqual([{ id: 1, box: [0, 0, 64, 4], pixels: 64 }]);
  });

  it('joins diagonal neighbours (8-connected cells)', () => {
    const { regions } = regionsOf([[0, 0, 8, 8], [8, 8, 8, 8]], { mergeGap: 0 });
    expect(regions).toHaveLength(1);
  });

  it('keeps the 20 largest regions, numbered in reading order, and says it truncated', () => {
    const rects = [];
    for (let i = 0; i < 25; i++) rects.push([(i % 5) * 150, Math.floor(i / 5) * 110, 10 + i, 10]);
    const found = regionsOf(rects);
    expect(found.regions).toHaveLength(20);
    expect(found.regions_truncated).toBe(true);
    expect(Math.min(...found.regions.map((r) => r.pixels))).toBe(150); // the 5 smallest (100..140) are gone
    expect(found.regions.map((r) => r.id)).toEqual(Array.from({ length: 20 }, (_, i) => i + 1));
    const order = found.regions.map((r) => r.box[1] * 1000 + r.box[0]);
    expect(order).toEqual([...order].sort((a, b) => a - b));
    expect(regionsOf(rects.slice(0, 20)).regions_truncated).toBe(false);
  });

  it('reports a page height change instead of a region for the padded strip', () => {
    // 800 x 600 diff image of a 500 px tall baseline and a 600 px tall screenshot:
    // everything below 500 is padding and differs entirely.
    const found = diffRegions(maskWith(800, 600, [[0, 500, 800, 100], [10, 10, 20, 20]]), { baselineHeight: 500, currentHeight: 600 });
    expect(found.page_height_change).toEqual({ from: 500, to: 600 });
    expect(found.regions).toEqual([{ id: 1, box: [10, 10, 20, 20], pixels: 400 }]);
    expect(diffRegions(maskWith(10, 10, []), {}).page_height_change).toBeNull();
  });

  it('reports a page width change instead of a region for the padded strip on the right', () => {
    // 40 x 16 diff of a 30 px wide baseline and a 40 px wide screenshot: x >= 30 is padding.
    const found = diffRegions(maskWith(40, 16, [[30, 0, 10, 16], [2, 2, 4, 4]]), { baselineWidth: 30, currentWidth: 40, baselineHeight: 16, currentHeight: 16 });
    expect(found.page_width_change).toEqual({ from: 30, to: 40 });
    expect(found.page_height_change).toBeNull();
    expect(found.regions).toEqual([{ id: 1, box: [2, 2, 4, 4], pixels: 16 }]);
    expect(diffRegions(maskWith(10, 10, [])).page_width_change).toBeNull();
  });

  it('copes with thousands of specks (coarser grid first)', () => {
    const rects = [];
    for (let y = 0; y < 600; y += 9) for (let x = 0; x < 800; x += 9) rects.push([x, y, 1, 1]);
    const started = performance.now();
    const found = regionsOf(rects, { mergeGap: 0 });
    expect(performance.now() - started).toBeLessThan(2000);
    expect(found.regions.length).toBeLessThanOrEqual(20);
    expect(found.regions.reduce((n, r) => n + r.pixels, 0)).toBeLessThanOrEqual(rects.length);
  });
});

describe('matchElements', () => {
  it('pairs by selector, duplicates in order', () => {
    const a = sidecar([body(), { tag: 'li', sel: 'li', box: [0, 0, 10, 10] }, { tag: 'li', sel: 'li', box: [0, 10, 10, 10] }]);
    const b = sidecar([body(), { tag: 'li', sel: 'li', box: [0, 5, 10, 10] }, { tag: 'li', sel: 'li', box: [0, 15, 10, 10] }]);
    expect(matchElements(a, b).pairs).toEqual([[0, 0], [1, 1], [2, 2]]);
  });

  it('pairs by tag and text when an inserted element shifted :nth-of-type', () => {
    const a = sidecar([body(), { tag: 'p', sel: 'body > p:nth-of-type(1)', box: [0, 0, 100, 20], t: 'One' }, { tag: 'p', sel: 'body > p:nth-of-type(2)', box: [0, 20, 100, 20], t: 'Two' }]);
    const b = sidecar([
      body(),
      { tag: 'p', sel: 'body > p:nth-of-type(1)', box: [0, 0, 100, 20], t: 'New' },
      { tag: 'p', sel: 'body > p:nth-of-type(2)', box: [0, 20, 100, 20], t: 'One' },
      { tag: 'p', sel: 'body > p:nth-of-type(3)', box: [0, 40, 100, 20], t: 'Two' }
    ]);
    const m = matchElements(a, b);
    expect(m.pairs).toEqual([[0, 0], [1, 2], [2, 3]]);
    expect(m.currentOnly).toEqual([1]);
    expect(m.baselineOnly).toEqual([]);
  });

  it('a text change is reported even when another element now has the old text (review #4)', () => {
    // #buy1 went "Buy" -> "Sold out" and a new #buy2 says "Buy": ids can't shift, so #buy1 stays #buy1.
    const a = sidecar([body(), { tag: 'button', sel: '#buy1', box: [10, 10, 80, 30], t: 'Buy' }]);
    const b = sidecar([body(), { tag: 'button', sel: '#buy1', box: [10, 10, 80, 30], t: 'Sold out' }, { tag: 'button', sel: '#buy2', box: [500, 400, 80, 30], t: 'Buy' }]);
    expect(matchElements(a, b).pairs).toEqual([[0, 0], [1, 1]]);
    const doc = explain([[0, 0, 800, 600]], a, b);
    expect(doc.regions[0].changes.map((c) => `${c.kind} ${c.selector}`)).toEqual(['text #buy1', 'added #buy2']);
    expect(doc.regions[0].changes[0].text).toEqual({ from: 'Buy', to: 'Sold out' });
  });

  it('a shifted :nth-of-type only counts for the same kind of item, not one that kept its own place', () => {
    // p:nth-of-type(1) changed its text to "B"; p:nth-of-type(2) said "A" before and still does.
    const a = sidecar([body(), { tag: 'p', sel: 'body > p:nth-of-type(1)', box: [0, 0, 100, 20], t: 'A' }, { tag: 'p', sel: 'body > p:nth-of-type(2)', box: [0, 20, 100, 20], t: 'A' }]);
    const b = sidecar([body(), { tag: 'p', sel: 'body > p:nth-of-type(1)', box: [0, 0, 100, 20], t: 'B' }, { tag: 'p', sel: 'body > p:nth-of-type(2)', box: [0, 20, 100, 20], t: 'A' }]);
    expect(matchElements(a, b).pairs).toEqual([[0, 0], [1, 1], [2, 2]]);
    // ...and an element elsewhere with the old text is not a shift either.
    const c = sidecar([body(), { tag: 'p', sel: 'body > p:nth-of-type(1)', box: [0, 0, 100, 20], t: 'B' }, { tag: 'p', sel: 'body > p:nth-of-type(2)', box: [0, 20, 100, 20], t: 'A' }, { tag: 'p', sel: 'body > aside > p', box: [0, 40, 100, 20], t: 'A' }]);
    expect(matchElements(a, c).baseToCur[1]).toBe(1);
  });

  it('image-only lists with an insertion pair by file name (review #8)', () => {
    const items = (srcs) => srcs.flatMap((src, i) => [
      { tag: 'li', sel: `ul > li:nth-of-type(${i + 1})`, box: [0, i * 100, 200, 100], p: 1 },
      { tag: 'img', sel: `ul > li:nth-of-type(${i + 1}) > img`, box: [0, i * 100, 200, 100], p: 2 + i * 2, src }]);
    const a = sidecar([body(), { tag: 'ul', sel: 'ul', box: [0, 0, 200, 300] }, ...items(['a.png', 'b.png', 'c.png'])]);
    const b = sidecar([body(), { tag: 'ul', sel: 'ul', box: [0, 0, 200, 400] }, ...items(['new.png', 'a.png', 'b.png', 'c.png'])]);
    const m = matchElements(a, b);
    for (const name of ['a.png', 'b.png', 'c.png']) {
      const from = a.elements.findIndex((e) => e.src === name);
      expect(b.elements[m.baseToCur[from]].src).toBe(name);
    }
    const doc = explain([[0, 0, 200, 400]], a, b);
    const all = doc.regions[0].changes;
    expect(all.some((c) => c.kind === 'style')).toBe(false); // no "src a.png -> new.png"
    expect(all).toContainEqual(expect.objectContaining({ kind: 'added', selector: 'ul > li:nth-of-type(1) > img' }));
  });

  it('pairs by tag and text when the selector changed', () => {
    const a = sidecar([body(), { tag: 'h1', sel: 'h1.old', box: [0, 0, 100, 20], t: 'Hello' }]);
    const b = sidecar([body(), { tag: 'h1', sel: 'h1.new', box: [0, 300, 100, 20], t: 'Hello' }]);
    expect(matchElements(a, b).pairs).toEqual([[0, 0], [1, 1]]);
  });

  it('pairs the nearest box of the same tag, within the distance limit only', () => {
    const a = sidecar([body(), { tag: 'div', sel: 'div.a', box: [0, 0, 50, 50] }]);
    const near = sidecar([body(), { tag: 'div', sel: 'div.b', box: [100, 0, 50, 50] }, { tag: 'div', sel: 'div.c', box: [30, 0, 50, 50] }]);
    expect(matchElements(a, near).baseToCur[1]).toBe(2);
    const far = sidecar([body(), { tag: 'div', sel: 'div.b', box: [400, 0, 50, 50] }]);
    expect(matchElements(a, far).baselineOnly).toEqual([1]);
    const otherTag = sidecar([body(), { tag: 'span', sel: 'span', box: [0, 0, 50, 50] }]);
    expect(matchElements(a, otherTag).baselineOnly).toEqual([1]);
  });
});

describe('explainChanges: classifications', () => {
  const h1 = (css, extra = {}) => ({ tag: 'h1', sel: 'body > h1', box: [10, 10, 300, 40], t: 'Title', css, ...extra });

  it('a colour change is a style change of color, from -> to', () => {
    const doc = explain([[20, 15, 200, 30]], sidecar([body(), h1()]), sidecar([body(), h1({ color: 'rgb(255, 0, 0)' })]));
    expect(doc.status).toBe('explained');
    expect(doc.regions[0].changes).toEqual([{
      kind: 'style', selector: 'body > h1', tag: 'h1', props: [{ name: 'color', from: 'rgb(0, 0, 0)', to: 'rgb(255, 0, 0)' }],
      props_more: 0, text: null, box: null, move: null, cause: null, hint: null
    }]);
  });

  it('only compares the properties both sidecars recorded, and says so when nothing else explains it (review #12)', () => {
    const props = ['color', 'margin-top'];
    const a = sidecar([body(), h1({ color: 'red' })], { props: ['color', 'margin-top', 'opacity'] });
    const b = sidecar([body(), h1({ color: 'red', 'font-size': '99px' })], { props: ['font-size', ...props] });
    const doc = explain([[20, 15, 50, 10]], a, b);
    expect(doc.regions[0].changes[0]).toMatchObject({ kind: 'unexplained', hint: 'property-lists-differ' });
    expect(summaryLines(doc)[0]).toMatch(/record different properties/);
    // The reviewer's case: the baseline was recorded without `color`.
    const noColor = STYLE_PROPERTIES.filter((n) => n !== 'color');
    const c = explain([[0, 0, 300, 40]], sidecar([body(), h1()], { props: noColor }), sidecar([body(), h1({ color: 'rgb(255, 0, 0)' })]));
    expect(c.regions[0].changes[0]).toMatchObject({ kind: 'unexplained', hint: 'property-lists-differ' });
    // With the same lists, the plain hint.
    expect(explain([[20, 15, 50, 10]], sidecar([body(), h1()]), sidecar([body(), h1()])).regions[0].changes[0].hint).toBe('font-or-rendering');
  });

  it('a margin change moves what follows: moved, with the margin as cause', () => {
    const a = sidecar([body(), { tag: 'p', sel: 'body > p', box: [10, 10, 300, 20], t: 'P', css: { 'margin-bottom': '32px' } }, { tag: 'a', sel: 'body > a', box: [10, 62, 100, 30], t: 'Go' }]);
    const b = sidecar([body(), { tag: 'p', sel: 'body > p', box: [10, 10, 300, 20], t: 'P', css: { 'margin-bottom': '48px' } }, { tag: 'a', sel: 'body > a', box: [10, 78, 100, 30], t: 'Go' }]);
    const doc = explain([[10, 62, 100, 46]], a, b);
    const moved = doc.regions[0].changes.find((c) => c.kind === 'moved');
    expect(moved).toMatchObject({ selector: 'body > a', move: { dx: 0, dy: 16 }, cause: { selector: 'body > p', prop: 'margin-bottom', from: '32px', to: '48px' } });
  });

  it('a move relative to a parent that moved too still finds the cause (centred layouts)', () => {
    // The card grows by 16 and, centred, moves up 8: its button moves +8 overall, +16 relative to the card.
    const a = sidecar([body(), { tag: 'div', sel: 'div.card', box: [100, 100, 400, 200] }, { tag: 'p', sel: 'div.card > p', p: 1, box: [110, 110, 300, 20], t: 'P', css: { 'margin-bottom': '32px' } }, { tag: 'a', sel: 'div.card > a', p: 1, box: [110, 162, 100, 30], t: 'Go' }]);
    const b = sidecar([body(), { tag: 'div', sel: 'div.card', box: [100, 92, 400, 216] }, { tag: 'p', sel: 'div.card > p', p: 1, box: [110, 102, 300, 20], t: 'P', css: { 'margin-bottom': '48px' } }, { tag: 'a', sel: 'div.card > a', p: 1, box: [110, 170, 100, 30], t: 'Go' }]);
    const doc = explain([[110, 162, 100, 38]], a, b);
    expect(doc.regions[0].changes.find((c) => c.selector === 'div.card > a')).toMatchObject({ kind: 'moved', move: { dy: 8 }, cause: { selector: 'div.card > p', prop: 'margin-bottom' } });
  });

  it('a sibling whose text changed (and grew) is the cause of a move', () => {
    const a = sidecar([body(), { tag: 'p', sel: 'body > p', box: [0, 0, 300, 20], t: 'Short' }, { tag: 'a', sel: 'body > a', box: [0, 40, 100, 30], t: 'Go' }]);
    const b = sidecar([body(), { tag: 'p', sel: 'body > p', box: [0, 0, 300, 40], t: 'Much longer text' }, { tag: 'a', sel: 'body > a', box: [0, 60, 100, 30], t: 'Go' }]);
    const doc = explain([[0, 40, 100, 50]], a, b);
    expect(doc.regions[0].changes.find((c) => c.kind === 'moved').cause).toEqual({ selector: 'body > p', kind: 'text' });
  });

  it('an added element is the cause of what it pushed down', () => {
    const a = sidecar([body(), { tag: 'a', sel: 'body > a', box: [0, 0, 100, 30], t: 'Go' }]);
    const b = sidecar([body(), { tag: 'div', sel: 'body > div.banner', box: [0, 0, 800, 50] }, { tag: 'a', sel: 'body > a', box: [0, 50, 100, 30], t: 'Go' }]);
    const doc = explain([[0, 0, 800, 80]], a, b);
    const kinds = doc.regions[0].changes.map((c) => c.kind);
    expect(kinds).toEqual(['added', 'moved']);
    expect(doc.regions[0].changes[1].cause).toEqual({ selector: 'body > div.banner', kind: 'added' });
  });

  it('the parent\'s padding comes before an added sibling, and out-of-flow siblings are never a cause (review #7)', () => {
    const section = (pad) => ({ tag: 'section', sel: 'body > section', box: [0, 0, 800, 300], css: { 'padding-top': pad } });
    const p = (y) => ({ tag: 'p', sel: 'body > section > p', p: 1, box: [0, y, 800, 40] });
    const a = sidecar([body(), section('16px'), p(16)]);
    const b = sidecar([body(), section('36px'), { tag: 'span', sel: 'body > section > span.badge', p: 1, box: [700, 0, 60, 20], css: { position: 'absolute' } }, p(36)]);
    const doc = explain([[0, 0, 800, 100]], a, b);
    const moved = doc.regions[0].changes.find((c) => c.selector === 'body > section > p');
    expect(moved.cause).toEqual({ selector: 'body > section', prop: 'padding-top', from: '16px', to: '36px' });
    // Without the padding change, the absolutely positioned badge still isn't the cause.
    const c = sidecar([body(), section('16px'), { tag: 'span', sel: 'body > section > span.badge', p: 1, box: [700, 0, 60, 20], css: { position: 'absolute' } }, p(36)]);
    expect(explain([[0, 0, 800, 100]], a, c).regions[0].changes.find((x) => x.selector === 'body > section > p').cause).toBeNull();
    const fixed = sidecar([body(), section('16px'), { tag: 'div', sel: 'body > section > div', p: 1, box: [0, 0, 800, 20], css: { position: 'fixed' } }, p(36)]);
    expect(explain([[0, 0, 800, 100]], a, fixed).regions[0].changes.find((x) => x.selector === 'body > section > p').cause).toBeNull();
  });

  it('no cause when nothing before it changed by that amount', () => {
    const a = sidecar([body(), { tag: 'a', sel: 'body > a', box: [0, 40, 100, 30], t: 'Go' }]);
    const b = sidecar([body(), { tag: 'a', sel: 'body > a', box: [0, 90, 100, 30], t: 'Go' }]);
    const doc = explain([[0, 40, 100, 80]], a, b);
    expect(doc.regions[0].changes[0]).toMatchObject({ kind: 'moved', cause: null, move: { dx: 0, dy: 50 } });
  });

  it('a text change: from -> to', () => {
    const doc = explain([[20, 15, 50, 10]], sidecar([body(), h1()]), sidecar([body(), h1(undefined, { t: 'Titel' })]));
    expect(doc.regions[0].changes[0]).toMatchObject({ kind: 'text', text: { from: 'Title', to: 'Titel' } });
  });

  it('a text dropped from a truncated sidecar is not a text change', () => {
    const doc = explain([[20, 15, 50, 10]], sidecar([body(), h1()]), sidecar([body(), h1(undefined, { t: undefined })], { truncated: true }));
    expect(doc.regions[0].changes[0].kind).toBe('unexplained');
    expect(doc.styles_truncated).toBe(true);
  });

  it('added and removed elements, only the outermost of a group', () => {
    const a = sidecar([body(), { tag: 'aside', sel: 'aside', box: [500, 0, 200, 200] }, { tag: 'p', sel: 'aside > p', p: 1, box: [510, 10, 100, 20], t: 'Gone' }]);
    const b = sidecar([body(), { tag: 'nav', sel: 'nav', box: [0, 0, 200, 200] }, { tag: 'a', sel: 'nav > a', p: 1, box: [10, 10, 100, 20], t: 'New' }]);
    const doc = explain([[0, 0, 200, 200], [500, 0, 200, 200]], a, b);
    expect(doc.regions.map((r) => r.changes.map((c) => `${c.kind} ${c.selector}`))).toEqual([['added nav'], ['removed aside']]);
    expect(doc.regions[0].changes[0].box).toEqual({ from: null, to: [0, 0, 200, 200] });
    expect(doc.regions[1].changes[0].box).toEqual({ from: [500, 0, 200, 200], to: null });
  });

  it('no added / removed against a truncated sidecar (the element may just not be recorded)', () => {
    const a = sidecar([body()], { truncated: true });
    const b = sidecar([body(), { tag: 'nav', sel: 'nav', box: [0, 0, 200, 200] }]);
    expect(explain([[0, 0, 200, 200]], a, b).regions[0].changes.map((c) => c.kind)).toEqual(['unexplained']);
  });

  it('resized: from -> to box', () => {
    const a = sidecar([body(), { tag: 'img', sel: 'img', box: [0, 0, 100, 100], src: 'a.png' }]);
    const b = sidecar([body(), { tag: 'img', sel: 'img', box: [0, 0, 120, 100], src: 'a.png' }]);
    expect(explain([[0, 0, 120, 100]], a, b).regions[0].changes[0]).toMatchObject({ kind: 'resized', box: { from: [0, 0, 100, 100], to: [0, 0, 120, 100] }, move: null });
  });

  it('a different image file is a change of "src"', () => {
    const a = sidecar([body(), { tag: 'img', sel: 'img', box: [0, 0, 100, 100], src: 'a.png' }]);
    const b = sidecar([body(), { tag: 'img', sel: 'img', box: [0, 0, 100, 100], src: 'b.png' }]);
    expect(explain([[0, 0, 100, 100]], a, b).regions[0].changes[0]).toMatchObject({ kind: 'style', props: [{ name: 'src', from: 'a.png', to: 'b.png' }] });
  });

  it.each([
    ['the same <img> file (its content changed)', { tag: 'img', sel: 'img', src: 'a.png' }, 'image'],
    ['an <svg>', { tag: 'svg', sel: 'svg' }, 'image'],
    ['an unchanged url() background', { tag: 'div', sel: 'div.hero', css: { 'background-image': 'url("hero.png")' } }, 'image'],
    ['a <canvas>', { tag: 'canvas', sel: 'canvas' }, 'canvas'],
    ['plain text', { tag: 'span', sel: 'span', t: 'Hi' }, 'font-or-rendering']
  ])('pixels changed but no style: unexplained, hint for %s', (_label, el, hint) => {
    const a = sidecar([body(), { ...el, box: [0, 0, 100, 100] }]);
    const b = sidecar([body(), { ...el, box: [0, 0, 100, 100] }]);
    const doc = explain([[10, 10, 50, 50]], a, b);
    expect(doc.status).toBe('unexplained');
    expect(doc.regions[0].changes).toEqual([expect.objectContaining({ kind: 'unexplained', selector: el.sel, hint })]);
  });

  it('a region over no recorded element: unexplained without a selector', () => {
    const a = sidecar([{ tag: 'html', sel: 'html', box: [0, 0, 100, 100] }]);
    const doc = explain([[300, 300, 10, 10]], a, a);
    expect(doc.regions[0].changes).toEqual([expect.objectContaining({ kind: 'unexplained', selector: null, tag: null, hint: 'font-or-rendering' })]);
  });
});

describe('explainChanges: noise and order', () => {
  it('a border colour that only followed `color` is left out when there is no border', () => {
    const red = { color: 'rgb(255, 0, 0)', 'border-top-color': 'rgb(255, 0, 0)' };
    const plain = explain([[0, 0, 10, 10]], sidecar([body(), { tag: 'h1', sel: 'h1', box: [0, 0, 50, 50] }]), sidecar([body(), { tag: 'h1', sel: 'h1', box: [0, 0, 50, 50], css: red }]));
    expect(plain.regions[0].changes[0].props.map((p) => p.name)).toEqual(['color']);
    const border = { 'border-style': 'solid', 'border-top-width': '2px' };
    const bordered = explain([[0, 0, 10, 10]],
      sidecar([body(), { tag: 'h1', sel: 'h1', box: [0, 0, 50, 50], css: border }]),
      sidecar([body(), { tag: 'h1', sel: 'h1', box: [0, 0, 50, 50], css: { ...border, ...red } }]));
    expect(bordered.regions[0].changes[0].props.map((p) => p.name)).toEqual(['color', 'border-top-color']);
  });

  it('colours come first in an entry, the rest in sidecar order', () => {
    const css = { 'margin-left': '60px', 'padding-left': '44px', 'background-color': 'rgb(1, 1, 1)', color: 'rgb(2, 2, 2)' };
    const doc = explain([[0, 0, 10, 10]], sidecar([body(), { tag: 'a', sel: 'a', box: [0, 0, 50, 50] }]), sidecar([body(), { tag: 'a', sel: 'a', box: [0, 0, 50, 50], css }]));
    expect(doc.regions[0].changes[0].props.map((p) => p.name)).toEqual(['color', 'background-color', 'margin-left', 'padding-left']);
  });

  it('a centred container that grew moves back by half: the cause of what moved with it', () => {
    const a = sidecar([body(), { tag: 'div', sel: 'div.card', box: [100, 100, 400, 200] }, { tag: 'h1', sel: 'div.card > h1', p: 1, box: [110, 110, 300, 30], t: 'T' }]);
    const b = sidecar([body(), { tag: 'div', sel: 'div.card', box: [100, 92, 400, 216] }, { tag: 'h1', sel: 'div.card > h1', p: 1, box: [110, 102, 300, 30], t: 'T', css: { color: 'red' } }]);
    const doc = explain([[110, 100, 300, 40]], a, b);
    expect(doc.regions[0].changes).toEqual([expect.objectContaining({
      kind: 'style', selector: 'div.card > h1', move: { dx: 0, dy: -8 },
      cause: { selector: 'div.card', prop: 'height', from: '200px', to: '216px' }
    })]);
    // The container itself is listed as resized, without itself as its cause.
    const edge = explain([[100, 92, 400, 10]], a, b);
    expect(edge.regions[0].changes).toEqual([expect.objectContaining({ kind: 'resized', selector: 'div.card', cause: null })]);
  });
});

describe('explainChanges: consequences are dropped, causes stay', () => {
  it('children that only moved with their parent belong to the parent\'s group', () => {
    const a = sidecar([body(), { tag: 'section', sel: 'section', box: [0, 100, 400, 200] }, { tag: 'p', sel: 'section > p', p: 1, box: [0, 100, 400, 20], t: 'A' }, { tag: 'p', sel: 'section > p:nth-of-type(2)', p: 1, box: [0, 120, 400, 20], t: 'B' }]);
    const b = sidecar([body(), { tag: 'section', sel: 'section', box: [0, 150, 400, 200] }, { tag: 'p', sel: 'section > p', p: 1, box: [0, 150, 400, 20], t: 'A' }, { tag: 'p', sel: 'section > p:nth-of-type(2)', p: 1, box: [0, 170, 400, 20], t: 'B' }]);
    const doc = explain([[0, 100, 400, 250]], a, b);
    expect(doc.regions[0].changes.map((c) => `${c.kind} ${c.selector}`)).toEqual(['moved section']);
  });

  it('a container that only grew because something inside changed is not listed', () => {
    const a = sidecar([body(), { tag: 'div', sel: 'div.card', box: [0, 0, 400, 100] }, { tag: 'p', sel: 'div.card > p', p: 1, box: [0, 0, 400, 20], t: 'A', css: { 'padding-top': '0px' } }]);
    const b = sidecar([body(), { tag: 'div', sel: 'div.card', box: [0, 0, 400, 120] }, { tag: 'p', sel: 'div.card > p', p: 1, box: [0, 0, 400, 40], t: 'A', css: { 'padding-top': '20px' } }]);
    const doc = explain([[0, 0, 400, 120]], a, b);
    expect(doc.regions[0].changes.map((c) => `${c.kind} ${c.selector}`)).toEqual(['style div.card > p']);
  });

  it('a container that grew stays listed when what is inside only moved; a centred child gets it as cause (review #3)', () => {
    // The card widened 300 -> 400 px (width is not a recorded property) and its centred
    // button moved 50 px right: the resize is the change, the move its consequence.
    const a = sidecar([body(), { tag: 'div', sel: 'body > div.card', box: [100, 100, 300, 200] }, { tag: 'a', sel: 'body > div.card > a.btn', p: 1, box: [200, 150, 100, 40] }]);
    const b = sidecar([body(), { tag: 'div', sel: 'body > div.card', box: [100, 100, 400, 200] }, { tag: 'a', sel: 'body > div.card > a.btn', p: 1, box: [250, 150, 100, 40] }]);
    const doc = explain([[100, 100, 400, 200]], a, b);
    const changes = doc.regions[0].changes;
    expect(changes.map((c) => `${c.kind} ${c.selector}`)).toEqual(['resized body > div.card', 'moved body > div.card > a.btn']);
    expect(changes[0].box).toEqual({ from: [100, 100, 300, 200], to: [100, 100, 400, 200] });
    expect(changes[1]).toMatchObject({ move: { dx: 50, dy: 0 }, cause: { selector: 'body > div.card', prop: 'width', from: '300px', to: '400px' } });
    expect(headline(doc)).toBe('div.card: size; a.btn: moved +50,0px');
  });

  it('inherited properties changed identically by an ancestor are the ancestor\'s', () => {
    const red = { color: 'rgb(255, 0, 0)' };
    const a = sidecar([body(), { tag: 'div', sel: 'div', box: [0, 0, 400, 100] }, { tag: 'p', sel: 'div > p', p: 1, box: [0, 0, 400, 20], t: 'A' }, { tag: 'b', sel: 'div > b', p: 1, box: [0, 20, 40, 20], t: 'B' }]);
    const b = sidecar([body(), { tag: 'div', sel: 'div', box: [0, 0, 400, 100], css: red }, { tag: 'p', sel: 'div > p', p: 1, box: [0, 0, 400, 20], t: 'A', css: red }, { tag: 'b', sel: 'div > b', p: 1, box: [0, 20, 40, 20], t: 'B', css: { color: 'rgb(0, 0, 255)' } }]);
    const doc = explain([[0, 0, 400, 100]], a, b);
    expect(doc.regions[0].changes.map((c) => c.selector)).toEqual(['div > b', 'div']); // smaller first; the <p> only inherited
  });

  it('style and text come before boxes; at most 10 entries per region, the rest in more', () => {
    const elements = [body()];
    const changed = [body()];
    for (let i = 0; i < 14; i++) {
      elements.push({ tag: 'span', sel: `span.s${i}`, box: [i * 50, 0, 40, 20], t: `S${i}` });
      changed.push({ tag: 'span', sel: `span.s${i}`, box: [i * 50, 0, 40, 20], t: `S${i}`, css: { color: 'rgb(1, 2, 3)' } });
    }
    const doc = explain([[0, 0, 700, 20]], sidecar(elements), sidecar(changed));
    expect(doc.regions[0].changes).toHaveLength(10);
    expect(doc.regions[0].more).toBe(4);
  });

  it('at most 15 properties per entry, the rest counted in props_more', () => {
    const many = Object.fromEntries(['margin-top', 'margin-right', 'margin-bottom', 'margin-left', 'padding-top', 'padding-right',
      'padding-bottom', 'padding-left', 'border-top-width', 'border-right-width', 'border-bottom-width', 'border-left-width',
      'color', 'background-color', 'opacity', 'z-index', 'letter-spacing', 'font-weight'].map((n) => [n, n === 'opacity' ? '0.5' : '7px']));
    const doc = explain([[0, 0, 10, 10]], sidecar([body(), { tag: 'i', sel: 'i', box: [0, 0, 50, 50] }]), sidecar([body(), { tag: 'i', sel: 'i', box: [0, 0, 50, 50], css: many }]));
    expect(doc.regions[0].changes[0].props).toHaveLength(15);
    expect(doc.regions[0].changes[0].props_more).toBe(3);
  });
});

describe('explainChanges: status and availability', () => {
  const a = sidecar([body(), { tag: 'h1', sel: 'h1', box: [0, 0, 100, 40], t: 'T' }, { tag: 'canvas', sel: 'canvas', box: [0, 300, 100, 100] }]);
  const b = sidecar([body(), { tag: 'h1', sel: 'h1', box: [0, 0, 100, 40], t: 'T', css: { color: 'red' } }, { tag: 'canvas', sel: 'canvas', box: [0, 300, 100, 100] }]);

  it('partial when some regions are explained and others are not', () => {
    const doc = explain([[0, 0, 100, 40], [0, 300, 100, 100]], a, b);
    expect(doc.status).toBe('partial');
    expect(doc.regions.map((r) => r.changes[0].kind)).toEqual(['style', 'unexplained']);
  });

  it('a page height change with no region of its own is partial', () => {
    const found = diffRegions(maskWith(800, 600, [[0, 500, 800, 100]]), { baselineHeight: 500, currentHeight: 600 });
    const doc = explainChanges({ regions: found, baseline: a, current: a, image: { ...IMAGE, baseline_height: 500 } });
    validateChanges(doc);
    expect(doc).toMatchObject({ status: 'partial', page_height_change: { from: 500, to: 600 }, regions: [] });
    expect(headline(doc)).toBe('page height 500 -> 600px');
  });

  it('a page width change with no region of its own is partial, and the headline says so', () => {
    const found = diffRegions(maskWith(800, 600, [[700, 0, 100, 600]]), { baselineWidth: 700, currentWidth: 800 });
    const doc = explainChanges({ regions: found, baseline: a, current: a, image: IMAGE });
    validateChanges(doc);
    expect(doc).toMatchObject({ status: 'partial', page_width_change: { from: 700, to: 800 }, page_height_change: null, regions: [] });
    expect(headline(doc)).toBe('page width 700 -> 800px');
    expect(summaryLines(doc)).toEqual(['page width 700 -> 800px']);
    const both = { ...doc, page_height_change: { from: 500, to: 600 } };
    expect(headline(both)).toBe('page height 500 -> 600px; page width 700 -> 800px');
  });

  it('page_width_change is written (null when the width did not change)', () => {
    const doc = explain([[0, 0, 100, 40]], a, b);
    expect(doc.page_width_change).toBeNull();
    expect(Object.keys(doc)).toContain('page_width_change');
  });

  it.each([
    ['no baseline sidecar', { baseline: null, current: b }, 'no-baseline-styles'],
    ['no current sidecar', { baseline: a, current: null }, 'no-current-styles'],
    ['a baseline sidecar of another PNG', { baseline: null, current: b, unavailableReason: 'baseline-styles-mismatch' }, 'baseline-styles-mismatch']
  ])('%s: unavailable, regions still listed without entries', (_label, input, reason) => {
    const doc = explainChanges({ regions: regionsOf([[0, 0, 100, 40]]), image: IMAGE, ...input });
    validateChanges(doc);
    expect(doc).toMatchObject({ status: 'unavailable', unavailable_reason: reason, regions: [{ id: 1, box: [0, 0, 100, 40], changes: [], more: 0 }] });
    expect(headline(doc)).toBeNull();
    expect(summaryLines(doc)).toEqual([`what changed: not available (${reason})`]);
  });

  it('unavailableChanges refuses an unknown reason (explain-disabled is not one: "off" writes nothing)', () => {
    expect(() => unavailableChanges(regionsOf([]), IMAGE, 'nope')).toThrow(/unknown reason/);
    expect(() => unavailableChanges(regionsOf([]), IMAGE, 'explain-disabled')).toThrow(/unknown reason/);
  });

  it('more than 20 regions: regions_truncated', () => {
    const rects = [];
    for (let i = 0; i < 24; i++) rects.push([(i % 6) * 130, Math.floor(i / 6) * 130, 10, 10]);
    const doc = explain(rects, a, b);
    expect(doc.regions).toHaveLength(20);
    expect(doc.regions_truncated).toBe(true);
  });

  it('throws ExplainTimeoutError once the deadline has passed', () => {
    let t = 0;
    const now = () => (t += 100);
    expect(() => explainChanges({ regions: regionsOf([[0, 0, 10, 10]]), baseline: a, current: b, image: IMAGE, deadline: 150, timeoutMs: 50, now }))
      .toThrow(ExplainTimeoutError);
  });

  it('statusOf: no regions and no height change is unexplained', () => {
    expect(statusOf({ status: 'x', regions: [], page_height_change: null })).toBe('unexplained');
  });
});

describe('caps and serialisation', () => {
  it('strings are cut to 200 characters (never half a surrogate pair)', () => {
    const long = `${'x'.repeat(198)}\u{1F600}\u{1F600}`; // 202 units
    const a = sidecar([body(), { tag: 'i', sel: 'i', box: [0, 0, 50, 50], css: { 'font-family': 'a' } }]);
    const b = sidecar([body(), { tag: 'i', sel: 'i', box: [0, 0, 50, 50], css: { 'font-family': long.slice(0, 200) } }]);
    const to = explain([[0, 0, 10, 10]], a, b).regions[0].changes[0].props[0].to;
    expect(to.length).toBeLessThanOrEqual(200);
    expect(to).not.toMatch(/[\uD800-\uDBFF]$/);
  });

  it('fitChanges keeps the written file under 256 KB, trimming props, then entries, then regions', () => {
    const value = 'v'.repeat(200);
    const change = (i) => ({
      kind: 'style', selector: `s${i}${'x'.repeat(190)}`, tag: 'div',
      props: Array.from({ length: 15 }, (_, k) => ({ name: `margin-top${'-x'.repeat(k)}`.slice(0, 60), from: value, to: value })),
      props_more: 0, text: null, box: null, move: null, cause: null, hint: null
    });
    const doc = {
      schema: 'visual-ci-changes', version: 1, status: 'explained', unavailable_reason: null, image: { ...IMAGE }, page_height_change: null,
      regions: Array.from({ length: 20 }, (_, r) => ({ id: r + 1, box: [0, r * 10, 10, 10], pixels: 1, more: 0, changes: Array.from({ length: 10 }, (_, i) => change(i)) })),
      regions_truncated: false, styles_truncated: false
    };
    validateChanges(doc);
    expect(Buffer.byteLength(serializeChanges(doc))).toBeGreaterThan(CHANGES_LIMITS.maxBytes);
    const { doc: fitted, text } = fitChanges(doc);
    expect(Buffer.byteLength(text)).toBeLessThanOrEqual(CHANGES_LIMITS.maxBytes);
    validateChanges(fitted);
    expect(fitted.regions.every((r) => r.changes.every((c) => c.props.length <= 5))).toBe(true);
    const kept = fitted.regions.reduce((n, r) => n + r.changes.length, 0);
    const counted = fitted.regions.reduce((n, r) => n + r.more, 0);
    expect(kept + counted).toBe(200);
    expect(JSON.parse(text)).toEqual(fitted);
    expect(doc.regions[0].changes[0].props).toHaveLength(15); // the input is not changed
  });

  it('serializeChanges keeps boxes on one line and is plain JSON', () => {
    const doc = unavailableChanges(regionsOf([[1, 2, 3, 4]]), IMAGE, 'no-baseline-styles');
    const text = serializeChanges(doc);
    expect(text).toContain('"box": [1, 2, 3, 4]');
    expect(JSON.parse(text)).toEqual(doc);
    expect(text.endsWith('}\n')).toBe(true);
  });
});

describe('validateChanges', () => {
  const good = () => explain([[20, 15, 50, 10]], sidecar([body(), { tag: 'h1', sel: 'h1', box: [10, 10, 300, 40] }]), sidecar([body(), { tag: 'h1', sel: 'h1', box: [10, 10, 300, 40], css: { color: 'red' } }]));

  it.each([
    ['an unknown top-level key', (d) => { d.extra = 1; }, /unknown key "extra"/],
    ['an unknown key in a change', (d) => { d.regions[0].changes[0].note = 'x'; }, /unknown key "note"/],
    ['a missing key', (d) => { delete d.styles_truncated; }, /styles_truncated is missing/],
    ['another schema', (d) => { d.schema = 'x'; }, /schema/],
    ['another version', (d) => { d.version = 2; }, /version/],
    ['an unknown status', (d) => { d.status = 'fine'; }, /status/],
    ['a reason without unavailable', (d) => { d.unavailable_reason = 'no-baseline-styles'; }, /unavailable_reason/],
    ['an unknown kind', (d) => { d.regions[0].changes[0].kind = 'magic'; }, /kind/],
    ['a bidi override in a value', (d) => { d.regions[0].changes[0].props[0].to = 'red‮evil'; }, /control or invisible/],
    ['a newline in a selector', (d) => { d.regions[0].changes[0].selector = 'h1\nx'; }, /control or invisible/],
    ['a 201-character string', (d) => { d.regions[0].changes[0].props[0].from = 'x'.repeat(201); }, /200 characters/],
    ['16 properties', (d) => { d.regions[0].changes[0].props = Array(16).fill({ name: 'color', from: 'a', to: 'b' }); }, /at most 15/],
    ['11 changes', (d) => { d.regions[0].changes = Array(11).fill(d.regions[0].changes[0]); }, /at most 10/],
    ['21 regions', (d) => { d.regions = Array.from({ length: 21 }, (_, i) => ({ ...d.regions[0], id: i + 1 })); }, /at most 20/],
    ['a duplicate region id', (d) => { d.regions.push({ ...d.regions[0] }); }, /used twice/],
    ['a hint on a style entry', (d) => { d.regions[0].changes[0].hint = 'image'; }, /hint/],
    ['a cause without a move', (d) => { d.regions[0].changes[0].cause = { selector: 'p', kind: 'text' }; }, /move must be set/],
    ['entries while unavailable', (d) => { d.status = 'unavailable'; d.unavailable_reason = 'no-current-styles'; }, /must be empty/],
    ['the reason explain-disabled (never written)', (d) => { d.status = 'unavailable'; d.unavailable_reason = 'explain-disabled'; d.regions[0].changes = []; }, /unavailable_reason/],
    ['a negative pixel count', (d) => { d.regions[0].pixels = -1; }, /pixels/],
    ['a page_width_change that is not { from, to }', (d) => { d.page_width_change = { from: 1 }; }, /page_width_change/],
    ['a non-object', () => 'x', /must be an object/]
  ])('refuses %s', (_label, mutate, message) => {
    const doc = good();
    const replaced = mutate(doc);
    expect(() => validateChanges(replaced ?? doc)).toThrow(SchemaError);
    expect(() => validateChanges(replaced ?? doc)).toThrow(message);
  });
});

describe('format', () => {
  it('headline: short selectors and property names, at most 120 characters, style first', () => {
    const doc = {
      status: 'explained', unavailable_reason: null, page_height_change: null,
      regions: [
        { changes: [{ kind: 'moved', selector: 'body > a.btn', move: { dx: 0, dy: 16 }, cause: null }] },
        { changes: [{ kind: 'style', selector: 'body > div.card > button.btn-primary', props: [{ name: 'padding-left' }, { name: 'background-color' }], props_more: 0 }] }
      ]
    };
    expect(headline(doc)).toBe('button.btn-primary: padding-left, background-color; a.btn: moved 0,+16px');
    doc.regions[1].changes[0].props = Array.from({ length: 15 }, (_, i) => ({ name: `property-number-${i}` }));
    expect(Array.from(headline(doc)).length).toBeLessThanOrEqual(120);
  });

  it('propNames groups two or more sides of a box property, keeps a single side, shows at most 3', () => {
    const names = (...list) => propNames({ props: list.map((name) => ({ name })), props_more: 0 });
    expect(names('padding-left', 'padding-right', 'background-color')).toBe('padding, background-color');
    expect(names('margin-bottom')).toBe('margin-bottom');
    expect(names('border-top-width', 'border-left-width')).toBe('border-width');
    expect(names('color', 'opacity', 'display', 'z-index', 'gap')).toBe('color, opacity, display +2');
    expect(propNames({ props: [{ name: 'color' }], props_more: 4 })).toBe('color');
    expect(propNames({ props: [{ name: 'a' }, { name: 'b' }, { name: 'c' }], props_more: 4 })).toBe('a, b, c +1');
  });

  it('every line is sanitised (a hostile string that got this far is still escaped)', () => {
    const doc = { status: 'explained', unavailable_reason: null, page_height_change: null, regions: [{ changes: [{ kind: 'text', selector: 'p', text: { from: 'a\u001b[2J', to: 'b' } }] }] };
    for (const line of summaryLines(doc)) expect(line).not.toMatch(/\u001b/);
    expect(summaryLines(doc)[0]).toContain('\\u{1B}');
  });

  it('summaryLines: at most 3 lines, with the cause of a move', () => {
    const changes = [
      { kind: 'style', selector: 'h1', props: [{ name: 'color', from: 'blue', to: 'red' }], props_more: 0, move: null },
      { kind: 'moved', selector: 'a', move: { dx: 0, dy: 16 }, cause: { selector: 'body > p', prop: 'margin-bottom', from: '32px', to: '48px' } },
      { kind: 'resized', selector: 'div', box: { from: [0, 0, 10, 10], to: [0, 0, 10, 26] } },
      { kind: 'added', selector: 'nav' }
    ];
    const lines = summaryLines({ status: 'explained', unavailable_reason: null, page_height_change: null, regions: [{ changes }] });
    expect(lines).toEqual(['h1: color blue -> red', 'nav: added', 'div: resized 10x10 -> 10x26']);
    const moved = summaryLines({ status: 'explained', unavailable_reason: null, page_height_change: null, regions: [{ changes: [changes[1]] }] });
    expect(moved).toEqual(['a: moved 0,+16px (after p margin-bottom 32px -> 48px)']);
  });

  it('explanationSummary: status, reason, region count and headline; null for no document', () => {
    expect(explanationSummary(null)).toBeNull();
    const doc = unavailableChanges(regionsOf([[0, 0, 5, 5], [100, 100, 5, 5]]), IMAGE, 'no-baseline-styles');
    expect(explanationSummary(doc)).toEqual({ status: 'unavailable', unavailable_reason: 'no-baseline-styles', regions: 2, headline: null });
    expect(shortSelector(null)).toBe('(no element)');
  });
});

describe('performance budget', () => {
  // 2000 elements per page (explain.maxElements' default) and 20 regions: regions, matching,
  // classification, causes, fitting and validation together stay under 300 ms on CI.
  function pages() {
    const base = [{ tag: 'body', sel: 'body', box: [0, 0, 1280, 8000] }];
    const cur = [{ tag: 'body', sel: 'body', box: [0, 0, 1280, 8000] }];
    for (let s = 0; s < 100; s++) {
      const section = base.length;
      base.push({ tag: 'section', sel: `section:nth-of-type(${s + 1})`, box: [0, s * 80, 1280, 80] });
      cur.push({ tag: 'section', sel: `section:nth-of-type(${s + 1})`, box: [0, s * 80 + (s >= 50 ? 16 : 0), 1280, 80] });
      for (let k = 0; k < 19; k++) {
        const shift = s >= 50 ? 16 : 0;
        const el = { tag: k % 3 ? 'span' : 'p', sel: `section:nth-of-type(${s + 1}) > ${k % 3 ? 'span' : 'p'}:nth-of-type(${k + 1})`, p: section, t: `Text ${s}-${k}` };
        base.push({ ...el, box: [k * 64, s * 80 + 10, 60, 20] });
        cur.push({ ...el, box: [k * 64, s * 80 + 10 + shift, 60, 20], css: (s * 19 + k) % 7 === 0 ? { color: 'rgb(255, 0, 0)' } : undefined });
      }
    }
    return { baseline: sidecar(base, { width: 1280, height: 8000 }), current: sidecar(cur, { width: 1280, height: 8000 }) };
  }

  it('2000 elements and 20 regions in under 300 ms', () => {
    const { baseline, current } = pages();
    expect(baseline.elements).toHaveLength(2001);
    const rects = Array.from({ length: 20 }, (_, i) => [(i % 4) * 300, Math.floor(i / 4) * 1500 + 15, 200, 60]);
    const mask = maskWith(1280, 8000, rects);
    const image = { width: 1280, height: 8000, baseline_height: 8000, current_height: 8000 };
    const once = (stats) => {
      const found = diffRegions(mask);
      const { doc } = fitChanges(explainChanges({ regions: found, baseline, current, image, stats }), undefined, { stats });
      return validateChanges(doc);
    };
    once(); // warm-up (JIT)
    const stats = {};
    const started = performance.now();
    const doc = once(stats);
    const elapsed = performance.now() - started;
    expect(doc.regions).toHaveLength(20);
    expect(doc.regions.every((r) => r.changes.length > 0)).toBe(true);
    // The shape of the work, independent of the machine: causes only for shown entries,
    // each parent's siblings grouped once, one serialisation when it already fits.
    expect(stats.causeCalls).toBeLessThanOrEqual(20 * 10);
    expect(stats.siblingSteps ?? 0).toBeLessThanOrEqual(2 * 2001 + 200 * 64);
    expect(stats.pass3Comparisons ?? 0).toBeLessThanOrEqual(2001 * 9 * 32);
    expect(stats.serializations).toBe(1);
    expect(elapsed).toBeLessThan(300); // measured: about 40 ms
  });
});

describe('validateChanges: per-kind rules and status consistency (review #11)', () => {
  const doc = (changes, status = 'explained', extra = {}) => ({
    schema: 'visual-ci-changes', version: 1, status, unavailable_reason: null,
    image: { width: 1, height: 1, baseline_height: 1, current_height: 1 }, page_height_change: null, page_width_change: null,
    regions: [{ id: 1, box: [0, 0, 1, 1], pixels: 1, more: 0, changes }], regions_truncated: false, styles_truncated: false, ...extra
  });
  const entry = (kind, extra = {}) => ({ kind, selector: 'a', tag: 'a', props: [], props_more: 0, text: null, box: null, move: null, cause: null, hint: null, ...extra });

  it.each([
    ['moved without move', entry('moved'), /move/],
    ['text without text', entry('text'), /text/],
    ['resized without box', entry('resized'), /box/],
    ['resized with only one box', entry('resized', { box: { from: null, to: [0, 0, 1, 1] } }), /box/],
    ['added without its new box', entry('added'), /box/],
    ['removed with a new box', entry('removed', { box: { from: null, to: [0, 0, 1, 1] } }), /box/]
  ])('refuses %s (formatting it would fail)', (_label, change, message) => {
    expect(() => validateChanges(doc([change]))).toThrow(message);
    expect(() => validateChanges(doc([change]), { strict: false })).toThrow(message);
  });

  it.each([
    ['explained with only unexplained entries', [entry('unexplained', { hint: 'canvas' })], 'explained'],
    ['unexplained with an explained entry', [entry('text', { text: { from: 'a', to: 'b' } })], 'unexplained'],
    ['partial with every region explained', [entry('text', { text: { from: 'a', to: 'b' } })], 'partial'],
    ['a region without entries', [], 'explained']
  ])('refuses a status that contradicts the entries: %s', (_label, changes, status) => {
    expect(() => validateChanges(doc(changes, status))).toThrow(/status|entries/);
  });

  it('accepts the consistent statuses, including partial for a page size change without regions', () => {
    expect(() => validateChanges(doc([entry('unexplained', { hint: 'canvas' })], 'unexplained'))).not.toThrow();
    expect(() => validateChanges({ ...doc([], 'partial'), regions: [], page_width_change: { from: 1, to: 2 } })).not.toThrow();
    expect(() => validateChanges({ ...doc([], 'unexplained'), regions: [] })).not.toThrow();
    expect(() => validateChanges({ ...doc([], 'partial'), regions: [] })).toThrow(/status/);
  });
});

describe('validateChanges: strict for the writer, lenient for readers (review #10)', () => {
  const real = () => explain([[20, 15, 50, 10]], sidecar([body(), { tag: 'h1', sel: 'h1', box: [10, 10, 300, 40] }]), sidecar([body(), { tag: 'h1', sel: 'h1', box: [10, 10, 300, 40], css: { color: 'red' } }]));
  it.each([
    ['the top level', (d) => { d.future = { x: 1 }; }],
    ['image', (d) => { d.image.dpr = 2; }],
    ['a region', (d) => { d.regions[0].label = 'x'; }],
    ['an entry', (d) => { d.regions[0].changes[0].confidence = 0.5; }],
    ['a property', (d) => { d.regions[0].changes[0].props[0].important = true; }]
  ])('an unknown key in %s: refused by default (strict), ignored with { strict: false }', (_label, mutate) => {
    const d = real();
    mutate(d);
    expect(() => validateChanges(d)).toThrow(/unknown key/);
    expect(validateChanges(d, { strict: false })).toBe(d);
  });

  it('lenient still refuses what it knows to be wrong', () => {
    const d = real();
    d.regions[0].changes[0].selector = 'h1‮';
    expect(() => validateChanges(d, { strict: false })).toThrow(/control or invisible/);
    const e = real();
    e.version = 2;
    expect(() => validateChanges(e, { strict: false })).toThrow(/version/);
  });
});

describe('format never throws on a document validateChanges accepts', () => {
  const kinds = ['style', 'text', 'resized', 'moved', 'added', 'removed', 'unexplained'];
  const boxes = [null, { from: [0, 0, 1, 1], to: [0, 0, 2, 2] }, { from: null, to: [0, 0, 1, 1] }, { from: [0, 0, 1, 1], to: null }];
  const texts = [null, { from: 'a', to: 'b' }, { from: null, to: 'b' }, { from: 'a', to: null }];
  const moves = [null, { dx: 1.5, dy: -2 }];
  const causes = [null, { selector: 'p', prop: 'margin-top', from: '1px', to: '2px' }, { selector: 'p', kind: 'text' }, { selector: 'p', kind: 'added' }];
  const hints = [null, 'image', 'canvas', 'font-or-rendering', 'property-lists-differ'];
  const selectors = [['a', 'a'], [null, null]];
  const propsList = [[], [{ name: 'color', from: 'x', to: 'y' }]];

  it('every combination of entry fields (and page size changes)', () => {
    let accepted = 0;
    for (const kind of kinds) for (const box of boxes) for (const text of texts) for (const move of moves) for (const cause of causes)
      for (const hint of hints) for (const [selector, tag] of selectors) for (const props of propsList) for (const more of [0, 3]) {
        const change = { kind, selector, tag, props, props_more: more, text, box, move, cause, hint };
        const status = kind === 'unexplained' ? 'unexplained' : 'explained';
        for (const page of [null, { from: 1, to: 2 }]) {
          const d = {
            schema: 'visual-ci-changes', version: 1, status, unavailable_reason: null,
            image: { width: 1, height: 1, baseline_height: 1, current_height: 1 }, page_height_change: page, page_width_change: page,
            regions: [{ id: 1, box: [0, 0, 1, 1], pixels: 1, more: 0, changes: [change, { ...change, extra: 1 }] }],
            regions_truncated: false, styles_truncated: false
          };
          try {
            validateChanges(d, { strict: false });
          } catch {
            continue;
          }
          accepted++;
          expect(() => [headline(d), summaryLines(d), explanationSummary(d)]).not.toThrow();
        }
      }
    expect(accepted).toBeGreaterThan(50);
  }, 60000); // ~3 s alone; the full parallel suite can push it past the 5 s default
});
