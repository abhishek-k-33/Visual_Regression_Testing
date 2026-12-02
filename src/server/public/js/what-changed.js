/**
 * "What changed" panel of the run page (1.1.0): each changed region has a "Show on diff"
 * button that selects the card's Diff tab (tabs.js) and highlights that region's numbered
 * box over the diff image. The boxes are server-rendered, aria-hidden and positioned in
 * percent of the image, so they scale and scroll with it; this script only toggles classes.
 *
 * Focus: showing a region moves focus to the diff panel (where the highlight is) and
 * remembers the button it came from; Esc clears the highlight and returns focus there.
 * shortcuts.js adds w (go to the panel) and [ / ] (previous / next region), using the
 * functions exported here. Smooth scrolling only without prefers-reduced-motion.
 *
 * Nothing here reads the document's text, and nothing calls the API, so it works the same
 * in the static demo. Loaded as a module (deferred): the DOM is already parsed.
 */
import { announce } from './common.js';
import { selectView } from './tabs.js';

// card -> { n, returnTo } of its highlighted region
const active = new Map();

const reduceMotion = () => Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)').matches);
const scrollBehavior = () => (reduceMotion() ? 'auto' : 'smooth');

/** Region numbers of a card that can be shown on its diff (they have a button), in order. */
function shownRegions(card) {
  return [...card.querySelectorAll('.btn-show-region[data-region]')]
    .map((btn) => Number(btn.dataset.region))
    .filter((n) => Number.isInteger(n) && n > 0);
}

const regionItem = (card, n) => card.querySelector(`.wc-region[data-region="${n}"]`);
const regionButton = (card, n) => card.querySelector(`.btn-show-region[data-region="${n}"]`);

function unmark(card) {
  for (const el of card.querySelectorAll('.region-box.is-active, .wc-region.is-active')) el.classList.remove('is-active');
  for (const el of card.querySelectorAll('.wc-region[aria-current]')) el.removeAttribute('aria-current');
  card.querySelector('.region-overlay')?.classList.remove('has-active');
}

/**
 * Selects the card's Diff tab and highlights region `n` there.
 *
 * @param {Element} card - .snapshot-card
 * @param {number} n - Region number (as listed)
 * @param {{ returnTo?: HTMLElement }} [options] - Where Esc sends focus back (default: the region's button)
 * @returns {boolean} false when the card can't show that region
 */
export function showRegion(card, n, { returnTo } = {}) {
  const regions = shownRegions(card);
  if (!regions.includes(n)) return false;
  const tab = selectView(card, 'diff');
  if (!tab) return false;
  const panel = document.getElementById(tab.getAttribute('aria-controls'));
  const box = panel?.querySelector(`.region-box[data-region="${n}"]`);
  if (!box) return false;

  unmark(card);
  box.classList.add('is-active');
  box.closest('.region-overlay')?.classList.add('has-active');
  const item = regionItem(card, n);
  item?.classList.add('is-active');
  item?.setAttribute('aria-current', 'true');
  active.set(card, { n, returnTo: returnTo || regionButton(card, n) });

  // Focus follows the highlight; the box is brought into view inside its (scrollable)
  // frame and the page.
  panel.focus({ preventScroll: true });
  box.scrollIntoView({ block: 'center', inline: 'nearest', behavior: scrollBehavior() });
  announce(`Region ${n} of ${regions.length} highlighted on the diff. Press Escape to clear it.`);
  return true;
}

/**
 * Clears the card's highlight. With restoreFocus, focus goes back to where the region was
 * shown from when it is still in the diff panel (or was lost to <body>).
 *
 * @returns {boolean} false when nothing was highlighted
 */
export function clearRegion(card, { restoreFocus = true } = {}) {
  const state = active.get(card);
  if (!state) return false;
  active.delete(card);
  unmark(card);
  const focused = document.activeElement;
  const inDiff = !focused || focused === document.body || Boolean(focused.closest?.('[data-panel="diff"]'));
  if (restoreFocus && inDiff && state.returnTo && document.contains(state.returnTo)) {
    state.returnTo.focus({ preventScroll: true });
    state.returnTo.scrollIntoView({ block: 'nearest', behavior: scrollBehavior() });
  }
  announce('Region highlight cleared.');
  return true;
}

/**
 * Highlights the next (step 1) or previous (-1) region of the card, wrapping around; the
 * first press starts at the first or last region.
 *
 * @returns {'shown' | 'no-panel' | 'no-regions'}
 */
export function stepRegion(card, step) {
  if (!card.querySelector('[data-what-changed]')) return 'no-panel';
  const regions = shownRegions(card);
  if (regions.length === 0) return 'no-regions';
  const current = active.get(card)?.n;
  const i = regions.indexOf(current);
  let next;
  if (i === -1) next = step > 0 ? regions[0] : regions[regions.length - 1];
  else next = regions[(i + step + regions.length) % regions.length];
  showRegion(card, next);
  return 'shown';
}

/**
 * Moves focus to the card's "What changed" section and scrolls it into view.
 *
 * @returns {boolean} false when the card has none
 */
export function focusPanel(card) {
  const section = card.querySelector('[data-what-changed]');
  if (!section) return false;
  section.focus({ preventScroll: true });
  section.scrollIntoView({ block: 'start', behavior: scrollBehavior() });
  return true;
}

document.addEventListener('click', (e) => {
  const btn = e.target instanceof Element ? e.target.closest('.btn-show-region') : null;
  const card = btn?.closest('.snapshot-card');
  if (!card) return;
  showRegion(card, Number(btn.dataset.region), { returnTo: btn });
});

// Esc clears a highlight (not a character key, so it works with single-key shortcuts off),
// but only while focus is in the highlighted card's "What changed" section or diff view:
// anywhere else Esc is left to whatever else uses it.
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape' || e.defaultPrevented || active.size === 0) return;
  if (document.querySelector('dialog[open]')) return; // Esc there closes the dialog
  const focused = document.activeElement instanceof Element ? document.activeElement : null;
  const card = focused?.closest('.snapshot-card');
  if (!card || !active.has(card) || !focused.closest('[data-what-changed], [data-panel="diff"]')) return;
  if (clearRegion(card)) e.preventDefault();
});
