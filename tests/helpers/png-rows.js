/**
 * Rows of a PNG where the pixel in column `x` has exactly the colour `rgb`: lets a test
 * check that a box recorded in a styles sidecar is where the screenshot drew it.
 *
 *   rowsWithColour('shot.png', 390, [0x00, 0x33, 0x66]) -> { first: 500, last: 529, count: 30 }
 */
import fs from 'node:fs';
import { PNG } from 'pngjs';

export function rowsWithColour(file, x, [r, g, b]) {
  const png = PNG.sync.read(fs.readFileSync(file));
  const rows = [];
  for (let y = 0; y < png.height; y++) {
    const i = (y * png.width + x) * 4;
    if (png.data[i] === r && png.data[i + 1] === g && png.data[i + 2] === b) rows.push(y);
  }
  return { first: rows[0] ?? null, last: rows.at(-1) ?? null, count: rows.length };
}
