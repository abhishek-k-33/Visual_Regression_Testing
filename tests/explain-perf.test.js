import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { matchElements } from '../src/cli/explain/match.js';
import { explainChanges, ExplainTimeoutError } from '../src/cli/explain/explain.js';
import { explainSnapshot } from '../src/cli/explain/snapshot.js';
import { serializeStyles } from '../src/cli/styles/sidecar.js';
import { perfShape, diffImageWith } from './helpers/explain-fixtures.js';

// "What changed" on hostile page shapes: the deadline (explain.timeoutMs) is checked inside
// the work, and the work itself stays near-linear. Wall-clock bounds are generous (CI
// machines vary); the `stats` counters check the complexity itself.

const time = (fn) => {
  const started = performance.now();
  const value = fn();
  return { value, ms: performance.now() - started };
};

describe('the deadline is checked inside the work', () => {
  it('a clock that passes the deadline mid-way stops it there (not only between regions)', () => {
    const { baseline, current, regions, image } = perfShape('inserted', 10000);
    let calls = 0;
    const now = () => calls++; // 1 "ms" per check
    expect(() => explainChanges({ regions, baseline, current, image, deadline: 100, timeoutMs: 100, now })).toThrow(ExplainTimeoutError);
    expect(calls).toBeGreaterThan(100); // it was asked often enough to notice
    expect(calls).toBeLessThan(110); // and stopped right after
  });

  it('match pass 3 checks the deadline too', () => {
    const { baseline, current } = perfShape('stacked', 10000);
    let calls = 0;
    const tick = () => {
      if (++calls > 20) throw new ExplainTimeoutError(1);
    };
    expect(() => matchElements(baseline, current, { tick })).toThrow(ExplainTimeoutError);
  });

  describe('explainSnapshot with timeoutMs 100 on 10000 elements (real clock)', () => {
    let tmp;
    beforeAll(() => {
      tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vrt-explain-perf-'));
    });
    afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

    it.each(['inserted', 'stacked'])('%s: done or timed out promptly; never a half-written file', (kind) => {
      const shape = perfShape(kind, 10000);
      const baselineFile = path.join(tmp, `${kind}-b.styles.json`);
      const currentFile = path.join(tmp, `${kind}-c.styles.json`);
      fs.writeFileSync(baselineFile, serializeStyles(shape.baseline));
      fs.writeFileSync(currentFile, serializeStyles(shape.current));
      const changesPath = path.join(tmp, `${kind}.changes.json`);
      fs.writeFileSync(changesPath, 'old');
      const [x, y, w, h] = shape.regions.regions[0].box;
      const { value: out, ms } = time(() => explainSnapshot({
        diffImage: diffImageWith(Math.min(w, 1280), Math.min(h, 2000), [[x, y, Math.min(w, 1280), Math.min(h, 2000)]]),
        dimensions: { baseline: { width: 1280, height: 2000 }, current: { width: 1280, height: 2000 } },
        changesPath,
        stylesPath: currentFile,
        currentSha256: 'a'.repeat(64),
        baselineStylesPaths: [baselineFile],
        baselineSha256: 'a'.repeat(64),
        explain: { enabled: true, timeoutMs: 100 }
      }));
      // Reading and validating two 10000-element sidecars is outside the deadline's work
      // but inside this bound.
      expect(ms).toBeLessThan(3000);
      if (out.warning) {
        expect(out.warning).toMatch(/took longer than 100 ms/);
        expect(out.changesPath).toBeNull();
        expect(fs.existsSync(changesPath)).toBe(false);
      } else {
        expect(out.doc.regions[0].changes.length).toBeGreaterThan(0);
      }
    });
  });
});

describe('near-linear work', () => {
  it('10000 moved elements: causes only for the entries kept, sibling scans bounded', () => {
    const { baseline, current, regions, image } = perfShape('inserted', 10000);
    const stats = {};
    const { value: doc, ms } = time(() => explainChanges({ regions, baseline, current, image, stats }));
    expect(doc.regions[0].changes).toHaveLength(10);
    expect(doc.regions[0].more).toBeGreaterThan(9000);
    expect(stats.causeCalls).toBeLessThanOrEqual(10);
    expect(stats.siblingSteps).toBeLessThanOrEqual(2 * 10000 + 10 * 64);
    // The inserted <p> pushed them all: the shown moves say so.
    const moved = doc.regions[0].changes.filter((c) => c.kind === 'moved');
    expect(moved.length).toBeGreaterThan(0);
    for (const c of moved) expect(c.cause).toEqual({ selector: 'body > p', kind: 'added' });
    expect(ms).toBeLessThan(2000);
  });

  it('10000 stacked elements: pass 3 looks at a bounded number of candidates', () => {
    const { baseline, current } = perfShape('stacked', 10000);
    const stats = {};
    const { ms } = time(() => matchElements(baseline, current, { stats }));
    expect(stats.pass3Comparisons).toBeLessThanOrEqual(10000 * 9 * 32);
    expect(ms).toBeLessThan(2000);
  });

  it('2000 flat elements stay fast', () => {
    const { baseline, current, regions, image } = perfShape('inserted', 2000);
    explainChanges({ regions, baseline, current, image }); // warm-up (JIT)
    const { value: doc, ms } = time(() => explainChanges({ regions, baseline, current, image }));
    expect(doc.status).toBe('explained');
    expect(ms).toBeLessThan(300);
  });
});
