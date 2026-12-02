/**
 * "What changed" on the run page (1.1.0), without a browser: where the dashboard finds a
 * snapshot's changes.json (resolveStorageFile, names from snapshotFiles), how it reads it
 * (bounded, lenient, cached by mtime), the panel model (wording, swatches, overlay boxes)
 * and the server-rendered HTML (everything from the document escaped).
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { initDb, closeDb, createTestRun, createSnapshot } from '../src/server/db.js';
import { runDetailModel, resolveStorageFile, readWhatChanged, whatChangedCacheInfo } from '../src/server/viewModels.js';
import { whatChangedPanel, colorSwatch } from '../src/server/whatChanged.js';
import app from '../src/server/app.js';
import { pageLocals } from '../src/server/urls.js';
import {
  changesDoc, explainedDoc, styleChange, textChange, movedChange, unexplainedChange, writeChangesNextTo
} from './helpers/changes-fixture.js';

let tmp;
let storageRoot;
let db;

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vrt-what-changed-'));
  storageRoot = path.join(tmp, 'storage');
  fs.mkdirSync(storageRoot, { recursive: true });
  db = initDb(path.join(tmp, 'wc.sqlite'));
});

afterEach(() => {
  closeDb();
  fs.rmSync(tmp, { recursive: true, force: true });
});

const at = (...p) => path.join(storageRoot, ...p);

/** A run with one snapshot; its current PNG (an empty file is enough here) at runs/<id>/<name>. */
function seed({ runId = 'r1', route = '/', viewport = 'desktop', status = 'DIFF', currentPath, changes } = {}) {
  createTestRun({ id: runId, status: 'FAILED' }, db);
  const name = `${route === '/' ? 'index' : route.slice(1)}-${viewport}`;
  const onDisk = at('runs', runId, `${name}.png`);
  fs.mkdirSync(path.dirname(onDisk), { recursive: true });
  fs.writeFileSync(onDisk, '');
  fs.writeFileSync(at('runs', runId, `${name}-diff.png`), '');
  if (changes !== undefined) writeChangesNextTo(onDisk, changes);
  createSnapshot({
    run_id: runId, route, viewport, status, mismatch_percentage: 3,
    baseline_path: at('baselines', `${name}.png`),
    current_path: currentPath ?? onDisk,
    diff_path: at('runs', runId, `${name}-diff.png`)
  }, db);
  return runDetailModel({ db, runId, storageRoot }).snapshots[0];
}

function render(model) {
  return new Promise((resolve, reject) => {
    app.render('run-detail', { ...model, ...pageLocals({ base: '', mode: 'static' }) }, (err, html) => (err ? reject(err) : resolve(html)));
  });
}

describe('resolveStorageFile', () => {
  it('keeps paths under the storage root', () => {
    expect(resolveStorageFile(at('runs', 'r1', 'a.png'), storageRoot)).toBe(at('runs', 'r1', 'a.png'));
  });

  it('maps paths recorded under another root (Docker /app/storage, Windows) onto this one', () => {
    expect(resolveStorageFile('/app/storage/runs/docker-run/index-desktop.png', storageRoot)).toBe(at('runs', 'docker-run', 'index-desktop.png'));
    expect(resolveStorageFile('/app/storage/runs/d/baselines/index-desktop.png', storageRoot)).toBe(at('runs', 'd', 'baselines', 'index-desktop.png'));
    expect(resolveStorageFile('/app/storage/baselines/index-desktop.png', storageRoot)).toBe(at('baselines', 'index-desktop.png'));
    expect(resolveStorageFile('C:\\ci\\storage\\runs\\w\\a.png', storageRoot)).toBe(at('runs', 'w', 'a.png'));
  });

  it('refuses empty, unknown and dot-segment paths', () => {
    expect(resolveStorageFile(null, storageRoot)).toBeNull();
    expect(resolveStorageFile('', storageRoot)).toBeNull();
    expect(resolveStorageFile('/elsewhere/a.png', storageRoot)).toBeNull();
    expect(resolveStorageFile('/app/storage/runs/../a.png', storageRoot)).toBeNull();
    expect(resolveStorageFile('/x/runs/..', storageRoot)).toBeNull();
    expect(resolveStorageFile('/x/runs/./a.png', storageRoot)).toBeNull();
  });
});

describe('snap.whatChanged (runDetailModel)', () => {
  it('attaches the validated document of a DIFF snapshot', () => {
    const doc = explainedDoc();
    const snap = seed({ changes: doc });
    expect(snap.whatChanged.status).toBe('explained');
    expect(snap.whatChanged.doc).toEqual(doc);
    expect(snap.whatChangedPanel.regions).toHaveLength(3);
  });

  it('is "none" for a DIFF without changes.json (older run, explain off)', () => {
    const snap = seed();
    expect(snap.whatChanged).toEqual({ status: 'none', reason: null, doc: null });
    expect(snap.whatChangedPanel).toBeNull();
  });

  it('is "none" for other statuses, even when a file is there', () => {
    for (const status of ['MATCH', 'NEW_BASELINE', 'APPROVED', 'MISSING_BASELINE']) {
      const snap = seed({ runId: `r-${status}`, status, changes: explainedDoc() });
      expect(snap.whatChanged.status, status).toBe('none');
    }
  });

  it('is "unavailable" with the document\'s own reason', () => {
    const snap = seed({ changes: changesDoc({ status: 'unavailable', reason: 'no-baseline-styles', regions: [{ box: [0, 0, 10, 10], changes: [] }] }) });
    expect(snap.whatChanged).toMatchObject({ status: 'unavailable', reason: 'no-baseline-styles' });
    expect(snap.whatChangedPanel.message).toMatch(/baseline was captured before this feature.*re-capture the baseline/i);
    // Where things changed is still known: the regions stay, without details.
    expect(snap.whatChangedPanel.regions).toEqual([
      { n: 1, box: { left: 0, top: 0, width: 2.0833, height: 3.125 }, area: '10 × 10 px at 0, 0', more: 0, changes: [] }
    ]);
  });

  it('is "unavailable" (unreadable) for invalid JSON, a wrong schema, a symlink or a file over 256 KB', () => {
    expect(seed({ runId: 'bad-json', changes: '{ nope' }).whatChanged).toMatchObject({ status: 'unavailable', reason: 'unreadable', doc: null });
    expect(seed({ runId: 'bad-schema', changes: { ...explainedDoc(), schema: 'other' } }).whatChanged.reason).toBe('unreadable');
    expect(seed({ runId: 'too-big', changes: JSON.stringify(explainedDoc()) + ' '.repeat(256 * 1024) }).whatChanged.reason).toBe('unreadable');

    const outside = path.join(tmp, 'outside.changes.json');
    fs.writeFileSync(outside, JSON.stringify(explainedDoc()));
    const snap = seed({ runId: 'linked' });
    fs.symlinkSync(outside, at('runs', 'linked', 'index-desktop.changes.json'));
    expect(runDetailModel({ db, runId: 'linked', storageRoot }).snapshots[0].whatChanged.reason).toBe('unreadable');
    expect(snap.whatChanged.status).toBe('none'); // before the link existed
  });

  it('ignores unknown keys (a later v1) and still reads the document', () => {
    const doc = { ...explainedDoc(), future_field: { x: 1 } };
    doc.regions[0].changes[0].future = true;
    expect(seed({ changes: doc }).whatChanged.status).toBe('explained');
  });

  it('finds the file of a Docker-recorded current path (/app/storage/...) on the host', () => {
    const snap = seed({ runId: 'docker-run', currentPath: '/app/storage/runs/docker-run/index-desktop.png', changes: explainedDoc() });
    expect(snap.whatChanged.status).toBe('explained');
  });

  it('derives the file name from route and viewport, never from the stored current name', () => {
    // The stored current PNG is not the name snapshotFiles() gives for "/" @ desktop.
    const odd = at('runs', 'odd', 'something-else.png');
    fs.mkdirSync(path.dirname(odd), { recursive: true });
    fs.writeFileSync(odd, '');
    writeChangesNextTo(odd, explainedDoc());
    const snap = seed({ runId: 'odd', currentPath: odd });
    expect(snap.whatChanged.status).toBe('none');
  });

  it('never looks outside runs/ (a current path under baselines/ or outside storage)', () => {
    const inBaselines = at('baselines', 'index-desktop.png');
    fs.mkdirSync(path.dirname(inBaselines), { recursive: true });
    fs.writeFileSync(inBaselines, '');
    writeChangesNextTo(inBaselines, explainedDoc());
    expect(seed({ runId: 'b', currentPath: inBaselines }).whatChanged.status).toBe('none');
    expect(seed({ runId: 'c', currentPath: '/somewhere/else/index-desktop.png' }).whatChanged.status).toBe('none');
  });

  it('refuses a run folder that is a symlink out of the storage', () => {
    const elsewhere = path.join(tmp, 'elsewhere');
    fs.mkdirSync(elsewhere);
    fs.writeFileSync(path.join(elsewhere, 'index-desktop.png'), '');
    writeChangesNextTo(path.join(elsewhere, 'index-desktop.png'), explainedDoc());
    fs.mkdirSync(at('runs'), { recursive: true });
    fs.symlinkSync(elsewhere, at('runs', 'via-link'));
    createTestRun({ id: 'via-link', status: 'FAILED' }, db);
    createSnapshot({ run_id: 'via-link', route: '/', viewport: 'desktop', status: 'DIFF', mismatch_percentage: 1, current_path: at('runs', 'via-link', 'index-desktop.png') }, db);
    expect(runDetailModel({ db, runId: 'via-link', storageRoot }).snapshots[0].whatChanged).toMatchObject({ status: 'unavailable', reason: 'unreadable' });
  });

  it('caches by file identity and mtime, and re-reads a changed file', () => {
    const doc = explainedDoc();
    seed({ changes: doc });
    const file = at('runs', 'r1', 'index-desktop.changes.json');
    const first = readWhatChanged(file);
    expect(readWhatChanged(file)).toBe(first);
    expect(whatChangedCacheInfo(file).has).toBe(true);

    const other = changesDoc({ regions: [{ box: [0, 0, 5, 5], changes: [textChange('p', 'a', 'b')] }] });
    fs.writeFileSync(file, JSON.stringify(other));
    const later = new Date(Date.now() + 5000);
    fs.utimesSync(file, later, later);
    const second = readWhatChanged(file);
    expect(second).not.toBe(first);
    expect(second.doc.regions).toHaveLength(1);
  });
});

describe('the panel model (whatChangedPanel)', () => {
  const panelOf = (doc) => whatChangedPanel({ status: doc.status, reason: doc.unavailable_reason, doc });

  it('lists regions with numbers, overlay boxes as percentages of the image, and each change', () => {
    const panel = panelOf(explainedDoc());
    expect(panel.status).toBe('explained');
    expect(panel.regions.map((r) => r.n)).toEqual([1, 2, 3]);
    expect(panel.regions[0].box).toEqual({ left: 0, top: 12.5, width: 50, height: 15.625 });
    expect(panel.regions[2].box).toEqual({ left: 20.8333, top: 62.5, width: 16.6667, height: 12.5 });
    expect(panel.regions[1].more).toBe(2);

    const [style] = panel.regions[0].changes;
    expect(style).toMatchObject({ kind: 'style', element: 'h1', selector: 'body > div.card > h1' });
    expect(style.props[0]).toEqual({ name: 'color', from: 'rgb(56, 189, 248)', to: 'rgb(244, 63, 94)', fromSwatch: 'rgb(56, 189, 248)', toSwatch: 'rgb(244, 63, 94)' });
    expect(style.props[1]).toMatchObject({ name: 'font-size', fromSwatch: null, toSwatch: null });
    expect(style.move).toEqual({ text: '8 px up', cause: { element: 'div.card', selector: 'body > div.card', prop: 'height', from: '284.63px', to: '300.63px', kind: null } });

    const [text, moved] = panel.regions[1].changes;
    expect(text).toMatchObject({ kind: 'text', element: 'p', text: { from: 'Hello world', to: 'Hello there' } });
    expect(moved.move.text).toBe('14 px right, 8 px down');
    const [added, resized] = panel.regions[2].changes;
    expect(added.kind).toBe('added');
    expect(resized.resize).toEqual({ from: '480 × 284.63', to: '480 × 300.63' });
    expect(panel.notes).toContain('Page height changed from 320 px to 340 px.');
  });

  it('clamps boxes to the image and drops a box when the image has no size', () => {
    const doc = changesDoc({ regions: [{ box: [400, 300, 200, 100], changes: [textChange('p', 'a', 'b')] }] });
    expect(panelOf(doc).regions[0].box).toEqual({ left: 83.3333, top: 93.75, width: 16.6667, height: 6.25 });
    const empty = changesDoc({ width: 0, height: 0, regions: [{ box: [0, 0, 1, 1], changes: [textChange('p', 'a', 'b')] }] });
    expect(panelOf(empty).regions[0].box).toBeNull();
  });

  it('says what an unexplained snapshot probably is, and words each hint', () => {
    const doc = changesDoc({ regions: [{ box: [0, 0, 10, 10], changes: [unexplainedChange('image', 'body > img.hero'), unexplainedChange('canvas')] }] });
    const panel = panelOf(doc);
    expect(panel.status).toBe('unexplained');
    expect(panel.message).toBe('No style or text difference found — likely an image, font or canvas change.');
    const [image, canvas] = panel.regions[0].changes;
    expect(image).toMatchObject({ element: 'img.hero', hint: expect.stringMatching(/image/i) });
    expect(canvas).toMatchObject({ element: null, hint: expect.stringMatching(/canvas/i) });
  });

  it('counts properties beyond the listed ones, truncated regions and truncated sidecars', () => {
    const doc = changesDoc({
      regions: [{ box: [0, 0, 10, 10], changes: [styleChange('div', [['color', 'rgb(0, 0, 0)', 'rgb(1, 1, 1)']], { props_more: 4 })] }],
      regionsTruncated: true, stylesTruncated: true, pageWidth: { from: 480, to: 500 }
    });
    const panel = panelOf(doc);
    expect(panel.regions[0].changes[0].propsMore).toBe(4);
    expect(panel.notes).toEqual([
      'Page width changed from 480 px to 500 px.',
      'Only the 20 largest changed regions are listed.',
      'The page has more elements than were recorded, so some changes may be missing.'
    ]);
  });

  it('is null for "none"; a message for every unavailable reason', () => {
    expect(whatChangedPanel({ status: 'none', reason: null, doc: null })).toBeNull();
    expect(whatChangedPanel(null)).toBeNull();
    for (const [reason, re] of [
      ['no-baseline-styles', /captured before this feature/],
      ['no-current-styles', /could not be recorded/],
      ['baseline-styles-mismatch', /belongs to another screenshot/],
      ['unreadable', /could not be read/]
    ]) {
      const panel = whatChangedPanel({ status: 'unavailable', reason, doc: null });
      expect(panel.message, reason).toMatch(/^Style details unavailable: /);
      expect(panel.message, reason).toMatch(re);
    }
  });
});

describe('colorSwatch: only strict rgb()/rgba() values become a swatch', () => {
  it.each([
    ['rgb(56, 189, 248)', 'rgb(56, 189, 248)'],
    ['rgba(0, 0, 0, 0)', 'rgba(0, 0, 0, 0)'],
    ['rgba(10, 20, 30, 0.5)', 'rgba(10, 20, 30, 0.5)'],
    ['rgba(10, 20, 30, 1)', 'rgba(10, 20, 30, 1)']
  ])('%s', (value, swatch) => expect(colorSwatch(value)).toBe(swatch));

  it.each([
    'red', '#ff0000', 'rgb(300, 0, 0)', 'rgb(1,2,3)', 'rgb(1, 2, 3); background: url(x)', 'rgb(1, 2, 3) ',
    'color(display-p3 1 0 0)', 'oklch(0.7 0.1 200)', 'rgba(1, 2, 3, 2)', 'rgb(1, 2, 3, 0.5)', 'rgba(1, 2, 3)',
    'url(javascript:alert(1))', 'rgb(1, 2, 3)"><script>', 'var(--x)', '', '16px', 'rgb(-1, 2, 3)'
  ])('no swatch for %j', (value) => expect(colorSwatch(value)).toBeNull());
});

describe('server-rendered panel (run-detail.ejs)', () => {
  it('renders the explained panel: section, ordered regions, buttons, swatches and overlay boxes', async () => {
    seed({ changes: explainedDoc() });
    const html = await render(runDetailModel({ db, runId: 'r1', storageRoot }));
    const id = html.match(/<section class="what-changed" id="(snapshot-\d+)-what-changed" aria-labelledby="\1-what-changed-heading"/)?.[1];
    expect(id).toBeTruthy();
    expect(html).toContain(`<h3 class="what-changed-title" id="${id}-what-changed-heading">What changed</h3>`);
    expect(html.match(/<li class="wc-region"/g)).toHaveLength(3);
    expect(html.match(/class="btn-show-region"/g)).toHaveLength(3);
    expect(html).toMatch(/Show on diff<span class="visually-hidden"> \(region 1\)<\/span>/);
    // Swatches: two for color, none for font-size; colour rebuilt from numbers
    expect(html.match(/class="wc-swatch"/g)).toHaveLength(2);
    expect(html).toContain('style="background-color: rgb(56, 189, 248)"');
    // Overlay: aria-hidden, one numbered box per region, positioned in %
    expect(html).toMatch(/<div class="region-overlay" aria-hidden="true">/);
    expect(html.match(/class="region-box"/g)).toHaveLength(3);
    expect(html).toContain('style="left: 20.8333%; top: 62.5%; width: 16.6667%; height: 12.5%"');
    expect(html).toContain('Page height changed from 320 px to 340 px.');
    expect(html).toContain('+2 more changes in this region');
    expect(html).toContain('/js/what-changed.js');
  });

  it('renders the unavailable message, and still the numbered regions and boxes, each with a "no details" line', async () => {
    seed({ changes: changesDoc({ status: 'unavailable', reason: 'no-baseline-styles', regions: [{ box: [0, 0, 10, 10], changes: [] }, { box: [0, 100, 50, 20], changes: [] }] }) });
    const html = await render(runDetailModel({ db, runId: 'r1', storageRoot }));
    expect(html).toContain('Style details unavailable: the baseline was captured before this feature');
    expect(html.match(/<li class="wc-region"/g)).toHaveLength(2);
    expect(html.match(/class="wc-detail wc-no-details">No details for this region\.<\/p>/g)).toHaveLength(2);
    expect(html).not.toContain('<ul class="wc-changes">');
    expect(html.match(/class="region-box"/g)).toHaveLength(2);
    expect(html.match(/class="btn-show-region"/g)).toHaveLength(2);
  });

  it('an unreadable file has no regions at all (nothing of it is trusted)', async () => {
    seed({ changes: '{ nope' });
    const html = await render(runDetailModel({ db, runId: 'r1', storageRoot }));
    expect(html).toContain('Style details unavailable: ');
    expect(html).not.toContain('class="wc-region"');
    expect(html).not.toContain('class="region-overlay"');
  });

  it('renders nothing for "none"', async () => {
    seed();
    const html = await render(runDetailModel({ db, runId: 'r1', storageRoot }));
    expect(html).not.toContain('class="what-changed"');
    expect(html).not.toContain('class="region-overlay"');
  });

  it('escapes hostile selectors, values and texts; never puts them in a style attribute', async () => {
    const evil = '<script>alert(1)</script>';
    const attr = '" onmouseover="alert(1)';
    const doc = changesDoc({
      regions: [{
        box: [0, 0, 100, 100],
        changes: [
          styleChange(`div.${'x'.repeat(5)} > a[href="${attr}"]`, [['color', 'rgb(1, 2, 3)"><img src=x onerror=alert(1)>', `red; background: url(${evil})`]]),
          textChange(`p > ${evil}`, evil, '</li></ol><img src=x onerror=alert(2)>'),
          // The cause: its selector (also in a title attribute) and its from/to values
          movedChange('body > a.btn', 4, 0, { selector: `div[data-x="${attr}"] > <b onclick=alert(5)>`, prop: 'margin-left', from: '<img src=x onerror=alert(3)>', to: `${evil}` }),
          unexplainedChange('image', 'body > <svg onload=alert(4)>')
        ]
      }]
    });
    seed({ changes: doc });
    const html = await render(runDetailModel({ db, runId: 'r1', storageRoot }));
    expect(html).not.toContain('<script>alert(1)</script>');
    expect(html).not.toContain('<img src=x');
    expect(html).not.toContain('onmouseover="alert');
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(html).toContain('&lt;img src=x onerror=alert(2)&gt;');
    expect(html).not.toContain('<b onclick');
    expect(html).not.toContain('<svg onload');
    expect(html).toContain('&lt;img src=x onerror=alert(3)&gt;');
    expect(html).toContain('&lt;svg onload=alert(4)&gt;');
    // The cause's full selector in a title attribute, quotes escaped
    expect(html).toContain('title="div[data-x=&#34;&#34; onmouseover=&#34;alert(1)&#34;] &gt; &lt;b onclick=alert(5)&gt;"');
    expect(html).not.toContain('class="wc-swatch"');
    for (const style of html.matchAll(/style="([^"]*)"/g)) expect(style[1]).not.toMatch(/alert|url\(|script/);
  });

  it('a document with bidi or control characters is refused, so none of it is shown', async () => {
    const doc = explainedDoc();
    doc.regions[0].changes[0].selector = 'body > h1\u202Egnp.exe';
    seed({ changes: JSON.stringify(doc) });
    const model = runDetailModel({ db, runId: 'r1', storageRoot });
    expect(model.snapshots[0].whatChanged).toMatchObject({ status: 'unavailable', reason: 'unreadable' });
    const html = await render(model);
    expect(html).not.toContain('\u202E');
    expect(html).toContain('Style details unavailable: ');
  });
});

describe('unknown keys in changes.json are kept in the file but never shown', () => {
  const MARKER = 'UNKNOWN-KEY-MARKER-7f3a';

  /** explainedDoc() with the marker in an unknown key at every level of the document. */
  function docWithMarkers() {
    const doc = explainedDoc();
    doc.extra = MARKER;
    doc.image.extra = MARKER;
    doc.page_height_change.extra = MARKER;
    for (const region of doc.regions) {
      region.extra = MARKER;
      for (const change of region.changes) {
        change.extra = MARKER;
        for (const p of change.props) p.extra = MARKER;
        for (const key of ['text', 'box', 'move', 'cause']) if (change[key]) change[key].extra = MARKER;
      }
    }
    return doc;
  }

  it('the model copies only the known fields (nothing of the raw document passes through)', () => {
    const snap = seed({ changes: docWithMarkers() });
    expect(snap.whatChanged.status).toBe('explained');
    expect(JSON.stringify(snap.whatChanged)).not.toContain(MARKER);
    expect(JSON.stringify(snap.whatChangedPanel)).not.toContain(MARKER);
    // Still the same document otherwise
    expect(snap.whatChanged.doc).toEqual(explainedDoc());
  });

  it('never appears in /runs/:id, /api/runs/:id or the static page', async () => {
    const { startUiServer } = await import('./helpers/ui-fixture.js');
    const ui = await startUiServer();
    try {
      ui.createReviewRun('ui-marker');
      writeChangesNextTo(path.join(ui.storageRoot, 'runs', 'ui-marker', 'index-desktop.png'), docWithMarkers());
      const page = await (await fetch(`${ui.baseUrl}/runs/ui-marker`)).text();
      expect(page).toContain('class="what-changed"');
      expect(page).not.toContain(MARKER);
      const api = await fetch(`${ui.baseUrl}/api/runs/ui-marker`);
      expect(api.status).toBe(200);
      expect(await api.text()).not.toContain(MARKER);
      const model = runDetailModel({ db: ui.db, runId: 'ui-marker', storageRoot: ui.storageRoot });
      const html = await ui.renderStatic('run-detail', model);
      expect(html).toContain('class="what-changed"');
      expect(html).not.toContain(MARKER);
    } finally {
      await ui.close();
    }
  }, 30000);
});
