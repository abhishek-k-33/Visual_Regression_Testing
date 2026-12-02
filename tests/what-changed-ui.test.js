/**
 * The run page's "What changed" panel in headless Chromium (1.1.0): the panel per DIFF
 * snapshot, "Show on diff" (Diff tab + highlighted box), the boxes' position over the
 * scaled diff image, keyboard use (Tab/Enter, w, [ and ], Esc), reduced motion and the
 * phone layout. Real app, temp storage, changes.json files that pass the strict validator.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { chromium } from 'playwright';
import path from 'node:path';
import { startUiServer, writePng } from './helpers/ui-fixture.js';
import { explainReviewRun, changesDoc, textChange, writeChangesNextTo } from './helpers/changes-fixture.js';
import { createTestRun, createSnapshot } from '../src/server/db.js';

const RUN = '/runs/ui-explained';

describe('"What changed" panel (headless Chromium)', () => {
  let ui;
  let browser;
  const contexts = [];

  beforeAll(async () => {
    ui = await startUiServer();
    ui.createReviewRun('ui-explained', { createdAt: '2026-11-25 10:00:00' });
    explainReviewRun(ui.storageRoot, 'ui-explained');

    // A tall page (480 x 2400 px): its diff is much taller than the 800px frame, so a region
    // near the bottom starts below the frame's fold.
    const dir = path.join(ui.storageRoot, 'runs', 'ui-tall');
    const file = (name) => path.join(dir, name);
    writePng(path.join(ui.storageRoot, 'baselines', 'tall-desktop.png'), { width: 480, height: 2400, color: [230, 236, 245] });
    writePng(file('tall-desktop.png'), { width: 480, height: 2400, color: [230, 236, 245], band: { from: 2200, to: 2260, color: [40, 90, 200] } });
    writePng(file('tall-desktop-diff.png'), { width: 480, height: 2400, color: [250, 250, 250], band: { from: 2200, to: 2260, color: [255, 0, 60] } });
    createTestRun({ id: 'ui-tall', status: 'FAILED', created_at: '2026-11-26 10:00:00' }, ui.db);
    createSnapshot({
      run_id: 'ui-tall', route: '/tall', viewport: 'desktop', status: 'DIFF', mismatch_percentage: 2.5,
      baseline_path: path.join(ui.storageRoot, 'baselines', 'tall-desktop.png'),
      current_path: file('tall-desktop.png'), diff_path: file('tall-desktop-diff.png')
    }, ui.db);
    writeChangesNextTo(file('tall-desktop.png'), changesDoc({
      width: 480, height: 2400,
      regions: [{ box: [0, 10, 480, 30], changes: [textChange('h1', 'A', 'B')] }, { box: [40, 2200, 400, 60], changes: [textChange('footer > p', 'Old', 'New')] }]
    }));
    browser = await chromium.launch();
  }, 60000);

  afterAll(async () => {
    await Promise.all(contexts.map((c) => c.close().catch(() => {})));
    await browser?.close();
    await ui?.close();
  });

  async function open(path = RUN, contextOptions = {}) {
    const context = await browser.newContext(contextOptions);
    contexts.push(context);
    const page = await context.newPage();
    const errors = [];
    page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
    page.on('pageerror', (e) => errors.push(e.message));
    await page.goto(`${ui.baseUrl}${path}`);
    await page.waitForLoadState('load');
    return { page, errors };
  }

  const card = (page, i) => page.locator('.snapshot-card').nth(i);

  /** Rects of the diff image and of each region box, relative to the image. */
  const geometry = (page, i) => card(page, i).evaluate((c) => {
    const img = c.querySelector('[data-panel="diff"] img').getBoundingClientRect();
    return {
      img: { width: img.width, height: img.height },
      boxes: [...c.querySelectorAll('.region-box')].map((b) => {
        const r = b.getBoundingClientRect();
        return { n: Number(b.dataset.region), x: r.x - img.x, y: r.y - img.y, width: r.width, height: r.height, active: b.classList.contains('is-active') };
      })
    };
  });

  const activeRegions = (page, i) => card(page, i).evaluate((c) => ({
    boxes: [...c.querySelectorAll('.region-box.is-active')].map((b) => Number(b.dataset.region)),
    items: [...c.querySelectorAll('.wc-region[aria-current="true"]')].map((li) => Number(li.dataset.region))
  }));

  const focusedDescription = (page) => page.evaluate(() => {
    const el = document.activeElement;
    return el?.id || `${el?.tagName}.${el?.className}:${el?.dataset?.region ?? ''}`;
  });

  it('renders one panel per DIFF snapshot: regions for an explained one, a message for an unavailable one', async () => {
    const { page, errors } = await open();
    expect(await card(page, 0).locator('.what-changed').count()).toBe(0); // MATCH
    expect(await card(page, 3).locator('.what-changed').count()).toBe(0); // MISSING_BASELINE

    const panel = card(page, 1).getByRole('region', { name: 'What changed' });
    await expect.poll(() => panel.isVisible()).toBe(true);
    expect(await panel.locator('.wc-region').count()).toBe(3);
    expect(await panel.getByRole('heading', { level: 4 }).allTextContents()).toEqual([
      expect.stringMatching(/^Region 1 /), expect.stringMatching(/^Region 2 /), expect.stringMatching(/^Region 3 /)
    ]);
    const text = await panel.textContent();
    expect(text).toContain('color');
    expect(text).toContain('Moved 8 px up, because div.card\'s height changed from 284.63px to 300.63px');
    expect(text).toContain('Moved 14 px right, 8 px down');
    expect(text).toContain('+2 more changes in this region');
    expect(text).toContain('Page height changed from 320 px to 340 px.');
    expect(await panel.locator('.wc-swatch').count()).toBe(2);
    // The swatch shows the colour itself
    expect(await panel.locator('.wc-swatch').first().evaluate((s) => getComputedStyle(s).backgroundColor)).toBe('rgb(56, 189, 248)');

    const unavailable = card(page, 2).getByRole('region', { name: 'What changed' });
    expect(await unavailable.textContent()).toMatch(/Style details unavailable: the baseline was captured before this feature/);
    // Still where it changed: the numbered region, its box and a "no details" line
    expect(await unavailable.locator('.wc-region').count()).toBe(1);
    expect(await unavailable.locator('.wc-no-details').textContent()).toBe('No details for this region.');
    expect(await card(page, 2).locator('.region-box').count()).toBe(1);
    await unavailable.getByRole('button', { name: 'Show on diff (region 1)' }).click();
    expect(await activeRegions(page, 2)).toEqual({ boxes: [1], items: [1] });
    expect(errors).toEqual([]);
  }, 30000);

  it('"Show on diff" selects the Diff tab and highlights that region\'s box (and only it)', async () => {
    const { page, errors } = await open();
    const c = card(page, 1);
    expect(await c.getByRole('tab', { name: 'Diff Highlight' }).getAttribute('aria-selected')).toBe('false');
    await c.getByRole('button', { name: 'Show on diff (region 2)' }).click();

    expect(await c.getByRole('tab', { name: 'Diff Highlight' }).getAttribute('aria-selected')).toBe('true');
    expect(await c.locator('[data-panel="diff"]').isVisible()).toBe(true);
    expect(await activeRegions(page, 1)).toEqual({ boxes: [2], items: [2] });
    expect(await focusedDescription(page)).toMatch(/-panel-diff$/);
    expect(await c.locator('.region-overlay').getAttribute('aria-hidden')).toBe('true');

    await c.getByRole('button', { name: 'Show on diff (region 3)' }).click();
    expect(await activeRegions(page, 1)).toEqual({ boxes: [3], items: [3] });
    expect(errors).toEqual([]);
  }, 30000);

  it('places every box over its region of the scaled image, inside the image, and keeps it there on resize', async () => {
    const { page } = await open(RUN, { viewport: { width: 1280, height: 900 } });
    await card(page, 1).getByRole('tab', { name: 'Diff Highlight' }).click();
    // Regions of explainedDoc() in a 480 x 320 image: [x, y, w, h]
    const regions = { 1: [0, 40, 240, 50], 2: [240, 40, 240, 50], 3: [100, 200, 80, 40] };
    const check = async () => {
      const { img, boxes } = await geometry(page, 1);
      expect(img.width).toBeGreaterThan(480); // scaled up from the PNG's 480px
      expect(boxes.map((b) => b.n)).toEqual([1, 2, 3]);
      const sx = img.width / 480;
      const sy = img.height / 320;
      for (const b of boxes) {
        const [x, y, w, h] = regions[b.n];
        expect(b.x).toBeCloseTo(x * sx, 0);
        expect(b.y).toBeCloseTo(y * sy, 0);
        expect(b.width).toBeCloseTo(w * sx, 0);
        expect(b.height).toBeCloseTo(h * sy, 0);
        expect(b.x).toBeGreaterThanOrEqual(-0.5);
        expect(b.y).toBeGreaterThanOrEqual(-0.5);
        expect(b.x + b.width).toBeLessThanOrEqual(img.width + 0.5);
        expect(b.y + b.height).toBeLessThanOrEqual(img.height + 0.5);
      }
    };
    await check();
    await page.setViewportSize({ width: 820, height: 900 });
    await check();
  }, 30000);

  it('keyboard: Tab to "Show on diff", Enter highlights, Esc clears and returns focus to the button', async () => {
    const { page, errors } = await open();
    const button = card(page, 1).getByRole('button', { name: 'Show on diff (region 1)' });
    await button.focus();
    await page.keyboard.press('Shift+Tab');
    await page.keyboard.press('Tab');
    expect(await button.evaluate((b) => b === document.activeElement)).toBe(true);
    await page.keyboard.press('Enter');
    expect(await activeRegions(page, 1)).toEqual({ boxes: [1], items: [1] });
    expect(await focusedDescription(page)).toMatch(/-panel-diff$/);

    await page.keyboard.press('Escape');
    expect(await activeRegions(page, 1)).toEqual({ boxes: [], items: [] });
    expect(await button.evaluate((b) => b === document.activeElement)).toBe(true);
    expect(errors).toEqual([]);
  }, 30000);

  it('shortcuts: ] and [ step through the regions (wrapping), w goes to the panel, Esc clears', async () => {
    const { page, errors } = await open();
    await page.keyboard.press('j'); // first pending card: "/" desktop (card 1)
    await page.keyboard.press(']');
    expect(await activeRegions(page, 1)).toEqual({ boxes: [1], items: [1] });
    expect(await card(page, 1).getByRole('tab', { name: 'Diff Highlight' }).getAttribute('aria-selected')).toBe('true');
    await page.keyboard.press(']');
    expect((await activeRegions(page, 1)).boxes).toEqual([2]);
    await page.keyboard.press('[');
    await page.keyboard.press('[');
    expect((await activeRegions(page, 1)).boxes).toEqual([3]); // wrapped from 1 to the last

    await page.keyboard.press('Escape');
    expect((await activeRegions(page, 1)).boxes).toEqual([]);
    // Back on the button of the region that was shown
    expect(await focusedDescription(page)).toBe('BUTTON.btn-show-region:3');

    await page.keyboard.press('w');
    expect(await focusedDescription(page)).toMatch(/^snapshot-\d+-what-changed$/);
    await expect.poll(() => page.locator('#live-region').textContent()).toMatch(/^What changed for \/ at desktop\.$/);

    // Unavailable details still have regions to step through (card 2)...
    await page.keyboard.press('j');
    await page.keyboard.press(']');
    expect((await activeRegions(page, 2)).boxes).toEqual([1]);
    // ...and a card without a panel says so instead of doing nothing silently (card 3).
    await page.keyboard.press('j');
    await page.keyboard.press(']');
    await expect.poll(() => page.locator('#live-region').textContent()).toMatch(/No "What changed" details for \/new at desktop/);
    expect(errors).toEqual([]);
  }, 30000);

  it('the help dialog lists the new keys; with single-key shortcuts off, ] does nothing but Esc still clears', async () => {
    const { page } = await open();
    await page.keyboard.press('?');
    const help = page.locator('#shortcuts-dialog');
    await expect.poll(() => help.evaluate((d) => d.open)).toBe(true);
    const keys = await help.locator('dt').allTextContents();
    expect(keys.map((k) => k.replace(/\s+/g, ' ').trim())).toEqual(expect.arrayContaining(['w', '[ ]']));
    await page.locator('#shortcuts-enabled').uncheck();
    await page.keyboard.press('Escape');

    await card(page, 1).click({ position: { x: 5, y: 5 } });
    await page.keyboard.press(']');
    expect((await activeRegions(page, 1)).boxes).toEqual([]);
    await card(page, 1).getByRole('button', { name: 'Show on diff (region 2)' }).click();
    await page.keyboard.press('Escape');
    expect((await activeRegions(page, 1)).boxes).toEqual([]);
  }, 30000);

  it('[ and ] also work typed with AltGr (Ctrl+Alt) or Alt, not with Meta; , and . are layout-neutral alternatives', async () => {
    const { page, errors } = await open();
    await page.keyboard.press('j'); // card 1
    const send = (key, mods = {}) => page.evaluate(([k, m]) => {
      document.body.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...m }));
    }, [key, mods]);
    await send(']', { altKey: true, ctrlKey: true }); // AltGr+9 on a German layout
    expect((await activeRegions(page, 1)).boxes).toEqual([1]);
    await send(']', { altKey: true }); // Option+6 on a French Mac layout
    expect((await activeRegions(page, 1)).boxes).toEqual([2]);
    await send('[', { altKey: true, ctrlKey: true });
    expect((await activeRegions(page, 1)).boxes).toEqual([1]);
    await send(']', { metaKey: true }); // Cmd+] is the browser's
    expect((await activeRegions(page, 1)).boxes).toEqual([1]);
    await send('j', { altKey: true, ctrlKey: true }); // other keys still need no modifier
    expect(await page.evaluate(() => [...document.querySelectorAll('.snapshot-card')].findIndex((c) => c.classList.contains('is-current')))).toBe(1);

    await page.keyboard.press('.');
    expect((await activeRegions(page, 1)).boxes).toEqual([2]);
    await page.keyboard.press('.');
    await page.keyboard.press('.');
    expect((await activeRegions(page, 1)).boxes).toEqual([1]); // wrapped
    await page.keyboard.press(',');
    expect((await activeRegions(page, 1)).boxes).toEqual([3]);
    expect(errors).toEqual([]);
  }, 30000);

  it('Esc only clears the highlight when focus is in that card\'s panel or diff view', async () => {
    const { page } = await open();
    await card(page, 1).getByRole('button', { name: 'Show on diff (region 2)' }).click();
    // Focus elsewhere (another card's tab): Esc is left alone
    await card(page, 0).getByRole('tab', { name: 'Side-by-Side' }).focus();
    const notPrevented = await page.evaluate(() => {
      const e = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
      return document.activeElement.dispatchEvent(e);
    });
    expect(notPrevented).toBe(true);
    expect((await activeRegions(page, 1)).boxes).toEqual([2]);
    // Focus in the card's What changed panel: Esc clears
    await card(page, 1).getByRole('button', { name: 'Show on diff (region 1)' }).focus();
    await page.keyboard.press('Escape');
    expect((await activeRegions(page, 1)).boxes).toEqual([]);
  }, 30000);

  it('a tall diff: showing a region below the fold scrolls it into view inside the frame', async () => {
    const { page, errors } = await open('/runs/ui-tall', { viewport: { width: 1280, height: 900 }, reducedMotion: 'reduce' });
    const c = card(page, 0);
    await c.getByRole('tab', { name: 'Diff Highlight' }).click();
    const frame = c.locator('[data-panel="diff"] .image-frame');
    const visibleInFrame = (n) => c.evaluate((el, region) => {
      const f = el.querySelector('[data-panel="diff"] .image-frame').getBoundingClientRect();
      const b = el.querySelector(`.region-box[data-region="${region}"]`).getBoundingClientRect();
      return b.top >= f.top - 1 && b.bottom <= f.bottom + 1;
    }, n);
    expect(await frame.evaluate((f) => f.scrollHeight > f.clientHeight + 100)).toBe(true);
    expect(await visibleInFrame(2)).toBe(false); // below the fold

    await c.getByRole('button', { name: 'Show on diff (region 2)' }).click();
    await expect.poll(() => visibleInFrame(2)).toBe(true);
    expect(await frame.evaluate((f) => f.scrollTop)).toBeGreaterThan(0);
    // The frame scrolled, the box is still over its pixels: 2200 / 2400 of the image height
    const { img, boxes } = await geometry(page, 0);
    expect(boxes[1].y).toBeCloseTo((2200 / 2400) * img.height, 0);

    await c.getByRole('button', { name: 'Show on diff (region 1)' }).click();
    await expect.poll(() => visibleInFrame(1)).toBe(true);
    expect(errors).toEqual([]);
  }, 30000);

  it('respects prefers-reduced-motion (no pulse animation)', async () => {
    const { page } = await open(RUN, { reducedMotion: 'reduce' });
    await card(page, 1).getByRole('button', { name: 'Show on diff (region 1)' }).click();
    const box = card(page, 1).locator('.region-box.is-active');
    expect(await box.evaluate((b) => getComputedStyle(b).animationName)).toBe('none');

    const { page: moving } = await open(RUN, { reducedMotion: 'no-preference' });
    await card(moving, 1).getByRole('button', { name: 'Show on diff (region 1)' }).click();
    expect(await card(moving, 1).locator('.region-box.is-active').evaluate((b) => getComputedStyle(b).animationName)).toBe('region-pulse');
  }, 30000);

  for (const theme of ['dark', 'light']) {
    it(`phone (375px, ${theme}): no horizontal overflow, 44px "Show on diff" targets, boxes inside the image`, async () => {
      const { page, errors } = await open(RUN, { viewport: { width: 375, height: 800 }, colorScheme: theme });
      const overflow = () => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      expect(await overflow()).toBeLessThanOrEqual(0);
      for (const b of await card(page, 1).locator('.btn-show-region').all()) {
        const box = await b.boundingBox();
        expect(box.height).toBeGreaterThanOrEqual(44);
        expect(box.x).toBeGreaterThanOrEqual(0);
        expect(box.x + box.width).toBeLessThanOrEqual(375);
      }
      await card(page, 1).getByRole('button', { name: 'Show on diff (region 3)' }).click();
      const { img, boxes } = await geometry(page, 1);
      for (const b of boxes) {
        expect(b.x + b.width).toBeLessThanOrEqual(img.width + 0.5);
        expect(b.y + b.height).toBeLessThanOrEqual(img.height + 0.5);
      }
      expect(await overflow()).toBeLessThanOrEqual(0);
      expect(errors).toEqual([]);
    }, 30000);
  }
});
