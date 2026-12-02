/**
 * The run page's "What changed" panel in headless Chromium (1.1.0): the panel per DIFF
 * snapshot, "Show on diff" (Diff tab + highlighted box), the boxes' position over the
 * scaled diff image, keyboard use (Tab/Enter, w, [ and ], Esc), reduced motion and the
 * phone layout. Real app, temp storage, changes.json files that pass the strict validator.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { chromium } from 'playwright';
import { startUiServer } from './helpers/ui-fixture.js';
import { explainReviewRun } from './helpers/changes-fixture.js';

const RUN = '/runs/ui-explained';

describe('"What changed" panel (headless Chromium)', () => {
  let ui;
  let browser;
  const contexts = [];

  beforeAll(async () => {
    ui = await startUiServer();
    ui.createReviewRun('ui-explained', { createdAt: '2026-11-25 10:00:00' });
    explainReviewRun(ui.storageRoot, 'ui-explained');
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
    expect(await card(page, 2).locator('.region-box').count()).toBe(0);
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

    // A card without regions says so instead of doing nothing silently.
    await page.keyboard.press('j'); // card 2: unavailable
    await page.keyboard.press(']');
    await expect.poll(() => page.locator('#live-region').textContent()).toMatch(/No changed regions to show/);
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
