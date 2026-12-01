/**
 * The computed CSS properties recorded for every visible element in a styles sidecar
 * (visual-ci-styles v1, see collect.js and src/shared/schemas.js). Chosen for what can
 * change how a page looks: box model, layout, colour, type and visibility.
 *
 * The order is the column order of the sidecar's `styles` rows, and each sidecar
 * carries its own `props` list, so readers never depend on this module: adding a
 * property later only adds a column. Shorthands (border-style, border-radius, gap,
 * overflow) are read as Chromium serialises them in computed styles, e.g. "solid" or
 * "solid none".
 */
export const STYLE_PROPERTIES = Object.freeze([
  // Layout and visibility
  'display',
  'position',
  'float',
  'z-index',
  'opacity',
  'visibility',
  'transform',
  // Box model (width and height are in each element's box)
  'margin-top',
  'margin-right',
  'margin-bottom',
  'margin-left',
  'padding-top',
  'padding-right',
  'padding-bottom',
  'padding-left',
  'border-top-width',
  'border-right-width',
  'border-bottom-width',
  'border-left-width',
  'border-top-color',
  'border-style',
  'border-radius',
  // Colour
  'color',
  'background-color',
  'background-image', // cut to STYLES_LIMITS.maxValue: data: URLs can be huge
  // Type
  'font-family',
  'font-size',
  'font-weight',
  'font-style',
  'line-height',
  'letter-spacing',
  'text-align',
  'text-decoration-line',
  'text-transform',
  // Effects and flex/grid
  'box-shadow',
  'flex-direction',
  'justify-content',
  'align-items',
  'gap',
  'overflow'
]);
