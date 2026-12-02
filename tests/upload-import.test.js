import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { Writable } from 'node:stream';
import { monitorEventLoopDelay } from 'node:perf_hooks';
import app from '../src/server/app.js';
import { initDb, closeDb, getTestRunById, getSnapshotsByRunId } from '../src/server/db.js';
import { isImportBusy, RETRY_AFTER_SECONDS, DEFAULT_MAX_UPLOAD_BYTES, LINGER_MAX_BYTES } from '../src/server/uploadImport.js';
import { writeZip, folderEntries } from './helpers/zip.js';
import { writeFakeRun } from './helpers/fake-run.js';

// POST /api/imports: the dashboard's upload of a CI artifact zip.

const RAW_CONTROL = /[\p{Cc}\p{Cf}]/u;
const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

async function waitFor(check, { timeout = 5000, interval = 10 } = {}) {
  const start = Date.now();
  while (!(await check())) {
    if (Date.now() - start > timeout) throw new Error('timed out waiting for a condition');
    await sleep(interval);
  }
}

let server;
let port;
let root;
let storageRoot;
let db;
let previousEnv;

beforeAll(async () => {
  previousEnv = { storage: process.env.VISUAL_STORAGE_DIR, cap: process.env.VISUAL_IMPORT_MAX_UPLOAD_BYTES };
  server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  port = server.address().port;
});

afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
  delete process.env.VISUAL_IMPORT_IDLE_TIMEOUT_MS;
  for (const [key, value] of [['VISUAL_STORAGE_DIR', previousEnv.storage], ['VISUAL_IMPORT_MAX_UPLOAD_BYTES', previousEnv.cap]]) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'vrt-upload-'));
  storageRoot = path.join(root, 'storage');
  fs.mkdirSync(path.join(storageRoot, 'baselines'), { recursive: true });
  process.env.VISUAL_STORAGE_DIR = storageRoot;
  delete process.env.VISUAL_IMPORT_MAX_UPLOAD_BYTES;
  delete process.env.VISUAL_IMPORT_IDLE_TIMEOUT_MS;
  db = initDb(path.join(storageRoot, 'data.sqlite'));
});

afterEach(async () => {
  vi.restoreAllMocks();
  // Whatever the test did, no upload temp file may be left behind, and the lock is free.
  await waitFor(() => !isImportBusy());
  expect(uploads()).toEqual([]);
  closeDb();
  fs.rmSync(root, { recursive: true, force: true });
});

const uploads = () => fs.readdirSync(storageRoot).filter((f) => f.startsWith('.upload-'));

/** An artifact zip laid out like actions/upload-artifact's (<runId>/...). */
function artifact(options = {}) {
  const dir = fs.mkdtempSync(path.join(root, 'ci-'));
  const { runDir, manifest } = writeFakeRun(dir, options);
  const zip = writeZip(path.join(root, `${manifest.run.id}-${Date.now()}.zip`), folderEntries(runDir, manifest.run.id));
  return { zip, body: fs.readFileSync(zip), manifest };
}

/**
 * Raw POST, so tests control Content-Length, chunking and aborts. Resolves with the
 * response (even if the server stops reading the body early); rejects if no response
 * arrives within `timeout`, so a server that never answers fails the test instead of
 * hanging it.
 */
// holdAfterBytes: once more than this many bytes are sent, wait for the response (or the
// timeout) before sending the rest, so "answered before the body was complete" doesn't
// depend on how fast a loaded machine runs.
function post({ body, headers = {}, chunks = null, chunkDelay = 0, holdAfterBytes, onRequest, timeout = 10000 } = {}) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const req = http.request({
      host: '127.0.0.1', port, method: 'POST', path: '/api/imports',
      headers: { 'X-Requested-With': 'test', 'Content-Type': 'application/zip', ...headers }
    }, (res) => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', (c) => { text += c; });
      res.on('end', () => {
        settled = true;
        let json = null;
        try { json = JSON.parse(text); } catch { /* not JSON */ }
        resolve({ status: res.statusCode, headers: res.headers, json, text });
      });
    });
    req.on('error', (err) => { if (!settled) setTimeout(() => { if (!settled) reject(err); }, 200); });
    req.setTimeout(timeout, () => req.destroy(new Error(`no response within ${timeout} ms`)));
    onRequest?.(req);
    if (chunks) {
      (async () => {
        let sent = 0;
        for (const chunk of chunks) {
          if (settled || req.destroyed) return;
          req.write(chunk);
          sent += chunk.length;
          if (holdAfterBytes !== undefined && sent > holdAfterBytes) {
            while (!settled && !req.destroyed) await sleep(10);
          }
          if (chunkDelay) await sleep(chunkDelay);
        }
        if (!req.destroyed) req.end();
      })();
    } else if (body !== undefined) {
      req.end(body);
    }
  });
}

/** One chunk of a chunked request body. */
const frame = (size) => Buffer.concat([Buffer.from(`${size.toString(16)}\r\n`), Buffer.alloc(size, 7), Buffer.from('\r\n')]);

/**
 * An upload on a raw socket, so a test decides when the client reads. Chunked unless
 * `contentLength` is given (then the test writes raw body bytes). Starts paused (nothing
 * is read until finish() or resume()). finish() ends the body (or just the client's
 * side) and resolves with everything received and the first socket error (null if none).
 */
function rawUpload({ contentType = 'application/zip', contentLength } = {}) {
  const socket = net.connect(port, '127.0.0.1');
  socket.pause();
  const client = { socket, closed: false, error: null };
  socket.on('error', (err) => { client.error ??= err; });
  const closed = new Promise((resolve) => socket.on('close', () => { client.closed = true; resolve(); }));
  const length = contentLength === undefined ? 'Transfer-Encoding: chunked' : `Content-Length: ${contentLength}`;
  socket.write('POST /api/imports HTTP/1.1\r\nHost: 127.0.0.1\r\nX-Requested-With: test\r\n' +
    `Content-Type: ${contentType}\r\n${length}\r\n\r\n`);
  client.finish = async () => {
    let text = '';
    socket.on('data', (c) => { text += c; });
    socket.resume();
    if (!socket.destroyed) socket.end(contentLength === undefined ? '0\r\n\r\n' : undefined);
    await closed;
    return { text, error: client.error ? client.error.code || client.error.message : null };
  };
  return client;
}

/** Resolves once the server has sent the response headers of the next request it gets. */
function nextAnswer() {
  let response;
  server.once('request', (_req, res) => { response = res; });
  return waitFor(() => response?.headersSent);
}

/**
 * The pattern that lost error responses: the server answers while the client is still
 * uploading, and the client (busy, say) writes more before it reads. Sends `first`,
 * waits for the answer and for the server to close the connection if it was going to,
 * sends each of `more`, calls `whileLingering`, then reads. Resolves with the reply and
 * the client's first socket error (null if none).
 */
async function answeredWhileUploading({ client: open = () => rawUpload(), first, more, whileLingering }) {
  const answered = nextAnswer();
  const client = open();
  for (const chunk of first) client.socket.write(chunk);
  await answered;
  await sleep(100);
  for (const chunk of more) {
    client.socket.write(chunk);
    await sleep(50);
  }
  whileLingering?.();
  const { text, error } = await client.finish();
  const split = text.indexOf('\r\n\r\n');
  return {
    error,
    status: Number(text.split(' ')[1]),
    head: split < 0 ? '' : text.slice(0, split).toLowerCase(),
    json: split < 0 ? null : JSON.parse(text.slice(split + 4))
  };
}

/** Every early error must come out whole, with Connection: close, and no reset. */
function expectCleanError(reply, status, message) {
  expect(reply.error).toBeNull();
  expect(reply.status).toBe(status);
  expect(reply.head).toContain('connection: close');
  expect(reply.json.error).toContain(message);
}

describe('POST /api/imports', () => {
  it('201: imports an artifact; the run is in the DB and the dashboard; re-upload is 200', async () => {
    const { body, manifest } = artifact({ runId: 'ci_upload_1' });
    const res = await post({ body });
    expect(res.status).toBe(201);
    expect(res.json).toEqual({
      success: true,
      runs: [{ id: 'ci_upload_1', url: '/runs/ci_upload_1', status: 'FAILED', snapshots: 1 }]
    });
    const run = getTestRunById('ci_upload_1', db);
    expect(run.imported_at).toBeTruthy();
    expect(getSnapshotsByRunId('ci_upload_1', db)[0].baseline_sha256).toBe(manifest.snapshots[0].baseline_sha256);

    const page = await (await fetch(`http://127.0.0.1:${port}/runs/ci_upload_1`)).text();
    expect(page).toContain('<span class="imported-badge">Imported</span>');
    const img = await fetch(`http://127.0.0.1:${port}/storage/runs/ci_upload_1/index-desktop.png`);
    expect(img.status).toBe(200);

    const again = await post({ body, headers: { 'Content-Type': 'application/x-zip-compressed' } });
    expect(again.status).toBe(200);
    expect(again.json.runs[0]).toMatchObject({ id: 'ci_upload_1', alreadyImported: true });
  });

  it('accepts application/octet-stream (with parameters) too', async () => {
    const { body } = artifact({ runId: 'ci_octet' });
    const res = await post({ body, headers: { 'Content-Type': 'application/octet-stream; charset=binary' } });
    expect(res.status).toBe(201);
  });

  describe('CSRF (same checks as every write)', () => {
    it('403 without the X-Requested-With header', async () => {
      const { body } = artifact();
      const res = await post({ body, headers: { 'X-Requested-With': '' } });
      expect(res.status).toBe(403);
      expect(res.json.error).toContain('missing X-Requested-With');
      expect(getTestRunById('ci_fake', db)).toBeNull();
    });

    it('403 from another origin', async () => {
      const { body } = artifact();
      for (const headers of [{ Origin: 'https://evil.example' }, { 'Sec-Fetch-Site': 'cross-site' }]) {
        const res = await post({ body, headers });
        expect(res.status).toBe(403);
      }
      expect(getTestRunById('ci_fake', db)).toBeNull();
    });
  });

  it('415 for any other Content-Type (or none)', async () => {
    const { body } = artifact();
    for (const type of ['text/plain', 'multipart/form-data; boundary=x', 'application/json', '']) {
      const res = await post({ body, headers: { 'Content-Type': type } });
      expect(res.status, type).toBe(415);
      expect(res.json.success).toBe(false);
    }
  });

  describe('413 upload cap', () => {
    it('defaults to 200 MB', () => {
      expect(DEFAULT_MAX_UPLOAD_BYTES).toBe(200 * 1024 * 1024);
    });

    it('refuses early on Content-Length over the cap', async () => {
      process.env.VISUAL_IMPORT_MAX_UPLOAD_BYTES = '1000';
      const res = await post({ body: Buffer.alloc(5000) });
      expect(res.status).toBe(413);
      expect(res.json.error).toContain('1000 bytes limit');
    });

    it('stops a chunked body (no Content-Length) once it passes the cap', async () => {
      process.env.VISUAL_IMPORT_MAX_UPLOAD_BYTES = '20000';
      const chunks = Array.from({ length: 50 }, () => Buffer.alloc(4096, 7)); // 200 KB in total, 5 ms apart
      let finished = false;
      // The client holds the rest of the body once it has sent twice the cap: the server
      // must answer from the first ~40 KB (a server that waited for the whole body would
      // never answer, and the request would time out).
      const res = await post({
        chunks, chunkDelay: 5, holdAfterBytes: 40000, onRequest: (req) => { req.on('finish', () => { finished = true; }); }
      });
      const finishedAtResponse = finished;
      expect(res.status).toBe(413);
      expect(res.json.error).toContain('20 KB limit');
      expect(finishedAtResponse).toBe(false); // answered before the client finished sending
    });

    // The 413 above comes while the client is still sending. Closing the connection then
    // must not reset it: a reset makes the client's next write fail (EPIPE/ECONNRESET),
    // and a client that writes before it reads (any busy one) never sees the 413.
    it('a client still uploading when the 413 arrives can read it (no connection reset)', async () => {
      process.env.VISUAL_IMPORT_MAX_UPLOAD_BYTES = '20000';
      for (let i = 0; i < 3; i++) {
        const reply = await answeredWhileUploading({
          first: Array.from({ length: 6 }, () => frame(4096)), // 24 KB: over the cap
          more: [frame(4096), frame(4096)],
          // Still reading the rest of the body, but the import itself is over.
          whileLingering: () => {
            expect(isImportBusy()).toBe(false);
            expect(uploads()).toEqual([]);
          }
        });
        expectCleanError(reply, 413, '20 KB limit');
      }
    });

    // A smoke test: it passes without the clean close too, because a client sending at
    // full speed usually reads the 413 before it writes again. The raw-socket test above
    // is the regression test.
    it('smoke: a client sending at full speed reads the 413 (x5)', async () => {
      process.env.VISUAL_IMPORT_MAX_UPLOAD_BYTES = '20000';
      for (let i = 0; i < 5; i++) {
        const res = await new Promise((resolve, reject) => {
          let done = false;
          const req = http.request({
            host: '127.0.0.1', port, method: 'POST', path: '/api/imports',
            headers: { 'X-Requested-With': 'test', 'Content-Type': 'application/zip' }
          }, (response) => {
            let text = '';
            response.setEncoding('utf8');
            response.on('data', (c) => { text += c; });
            response.on('end', () => { done = true; resolve({ status: response.statusCode, text }); });
          });
          req.on('error', (err) => { if (!done) reject(err); }); // no grace period: any error fails
          const chunk = Buffer.alloc(16384, 7);
          let sent = 0;
          const pump = () => {
            while (!done && !req.destroyed && sent < 2 * 1024 * 1024) {
              sent += chunk.length;
              if (!req.write(chunk)) return req.once('drain', pump);
            }
            if (!done && !req.destroyed) req.end();
          };
          pump();
        });
        expect(res.status).toBe(413);
        expect(JSON.parse(res.text).error).toContain('20 KB limit');
      }
    });

    /**
     * Goes over the cap, then sends `block` after `block` until the server disconnects
     * (or 128 MB / 5 s, the linger deadline, have gone by). Reads and ignores the 413.
     */
    async function sendUntilCutOff(block) {
      process.env.VISUAL_IMPORT_MAX_UPLOAD_BYTES = '20000';
      const client = rawUpload();
      client.socket.resume();
      for (let k = 0; k < 6; k++) client.socket.write(frame(4096));
      const giveUpAt = 128 * 1024 * 1024;
      const started = Date.now();
      let sent = 0;
      while (!client.closed && sent < giveUpAt && Date.now() - started < 5000) {
        sent += block.length;
        if (!client.socket.write(block)) {
          await new Promise((resolve) => { client.socket.once('drain', resolve); client.socket.once('close', resolve); });
        }
      }
      return { closed: client.closed, sent, ms: Date.now() - started, giveUpAt };
    }

    it('stops reading the rest of the body after LINGER_MAX_BYTES', async () => {
      const { closed, sent, ms, giveUpAt } = await sendUntilCutOff(frame(64 * 1024));
      // Cut off by the byte limit (well before the 5 s deadline): what was sent is the
      // allowance plus what the kernel buffers held (tens of MB on loopback at most).
      expect(closed).toBe(true);
      expect(ms).toBeLessThan(2000);
      expect(sent).toBeGreaterThan(LINGER_MAX_BYTES);
      expect(sent).toBeLessThan(giveUpAt);
    }, 10000);

    it('counts the bytes on the wire, so chunk extensions cannot stretch the linger', async () => {
      // One body byte per ~8 KB on the wire: counted as body, 4 MB would be ~32 GB to parse.
      const withExtension = Buffer.from(`1;${'x'.repeat(8000)}\r\nX\r\n`);
      const { closed, ms } = await sendUntilCutOff(Buffer.concat(Array.from({ length: 64 }, () => withExtension)));
      expect(closed).toBe(true);
      expect(ms).toBeLessThan(2000);
    }, 10000);

    it('a client that trickles data after the 413 is disconnected after the linger time', async () => {
      process.env.VISUAL_IMPORT_MAX_UPLOAD_BYTES = '20000';
      process.env.VISUAL_IMPORT_IDLE_TIMEOUT_MS = '300'; // lingers min(LINGER_MAX_MS, idle)
      const client = rawUpload();
      let text = '';
      client.socket.on('data', (c) => { text += c; });
      client.socket.resume();
      for (let k = 0; k < 6; k++) client.socket.write(frame(4096));
      await waitFor(() => text.includes('"success":false'));
      const answered = Date.now();
      while (!client.closed && Date.now() - answered < 5000) { // never idle, never finished
        client.socket.write(frame(1024));
        await sleep(20);
      }
      expect(client.closed).toBe(true);
      expect(Date.now() - answered).toBeLessThan(2000);
      expect(text).toMatch(/^HTTP\/1\.1 413 /);
    }, 10000);
  });

  // Every error sent before the body has been read closes the same way as the 413 above.
  describe('other early errors: readable by a client still uploading (no connection reset)', () => {
    const chunked = { first: Array.from({ length: 6 }, () => frame(4096)), more: [frame(4096), frame(4096)] };

    it('415: wrong Content-Type', async () => {
      const reply = await answeredWhileUploading({ ...chunked, client: () => rawUpload({ contentType: 'text/plain' }) });
      expectCleanError(reply, 415, 'Upload the artifact as a raw .zip body');
    });

    it('413: Content-Length over the cap', async () => {
      process.env.VISUAL_IMPORT_MAX_UPLOAD_BYTES = '20000';
      const bytes = () => Buffer.alloc(4096, 7);
      const reply = await answeredWhileUploading({
        client: () => rawUpload({ contentLength: 8 * 4096 }),
        first: Array.from({ length: 6 }, bytes),
        more: [bytes(), bytes()] // the whole declared body, in the end
      });
      expectCleanError(reply, 413, '20 KB limit');
    });

    it('503: another import holds the lock', async () => {
      const holder = rawUpload();
      holder.socket.write(frame(100));
      try {
        await waitFor(() => uploads().length === 1); // the first upload is being received
        const reply = await answeredWhileUploading(chunked);
        expectCleanError(reply, 503, 'Another import is in progress');
        expect(reply.head).toContain(`retry-after: ${RETRY_AFTER_SECONDS}`);
      } finally {
        await holder.finish(); // 100 bytes are not a zip: a 400, and the lock is free again
      }
    });

    it('507: not enough free disk space', async () => {
      vi.spyOn(fs.promises, 'statfs').mockResolvedValue({ bsize: 4096, bavail: 1000 });
      const reply = await answeredWhileUploading(chunked);
      expectCleanError(reply, 507, 'Not enough free disk space');
    });
  });

  it('a client that aborts mid-upload leaves no temp file', async () => {
    const { body } = artifact();
    let request;
    const pending = post({
      headers: { 'Content-Length': String(body.length) },
      onRequest: (req) => { request = req; req.write(body.subarray(0, 100)); }
    }).catch(() => null);
    await waitFor(() => uploads().length === 1);
    request.destroy();
    await pending;
    await waitFor(() => !isImportBusy() && uploads().length === 0);
    expect(getTestRunById('ci_fake', db)).toBeNull();
  });

  it('503 with Retry-After while another import runs (no queue), then the first completes', async () => {
    const first = artifact({ runId: 'ci_first' });
    const second = artifact({ runId: 'ci_second' });
    let request;
    const firstDone = post({
      headers: { 'Content-Length': String(first.body.length) },
      onRequest: (req) => { request = req; req.write(first.body.subarray(0, 50)); }
    });
    await waitFor(() => uploads().length === 1); // the first upload is being received

    const busy = await post({ body: second.body });
    expect(busy.status).toBe(503);
    expect(busy.headers['retry-after']).toBe(String(RETRY_AFTER_SECONDS));
    expect(busy.json.error).toContain('Another import is in progress');

    request.end(first.body.subarray(50));
    expect((await firstDone).status).toBe(201);
    expect(getTestRunById('ci_second', db)).toBeNull();
    expect((await post({ body: second.body })).status).toBe(201);
  });

  describe('507 disk guard', () => {
    it('refuses when the disk has less than max(2 x cap, 1 GB) free', async () => {
      vi.spyOn(fs.promises, 'statfs').mockResolvedValue({ bsize: 4096, bavail: 1000, blocks: 1e6, bfree: 1000 });
      const { body } = artifact();
      const res = await post({ body });
      expect(res.status).toBe(507);
      expect(res.json.error).toMatch(/Not enough free disk space to import: 4 MB free, at least 1024 MB needed/);
      expect(getTestRunById('ci_fake', db)).toBeNull();
    });

    it('a larger cap raises the bar', async () => {
      process.env.VISUAL_IMPORT_MAX_UPLOAD_BYTES = String(1024 * 1024 * 1024); // 1 GB -> 2 GB needed
      vi.spyOn(fs.promises, 'statfs').mockResolvedValue({ bsize: 1024 * 1024, bavail: 1500 });
      const res = await post({ body: artifact().body });
      expect(res.status).toBe(507);
      expect(res.json.error).toContain('at least 2048 MB needed');
    });

    it('carries on where statfs is unavailable', async () => {
      vi.spyOn(fs.promises, 'statfs').mockRejectedValue(Object.assign(new Error('ENOSYS'), { code: 'ENOSYS' }));
      expect((await post({ body: artifact().body })).status).toBe(201);
    });
  });

  describe('import errors propagate, sanitised', () => {
    it('400: not a zip', async () => {
      const res = await post({ body: Buffer.from('this is not a zip archive') });
      expect(res.status).toBe(400);
      expect(res.json.error).toMatch(/^Not a valid zip archive/);
    });

    it('400: an empty body', async () => {
      const res = await post({ body: Buffer.alloc(0) });
      expect(res.status).toBe(400);
      expect(res.json.error).toContain('empty');
    });

    it('400: a terminal-escape entry name comes back escaped', async () => {
      const dir = fs.mkdtempSync(path.join(root, 'ci-'));
      const { runDir } = writeFakeRun(dir);
      const zip = writeZip(path.join(root, 'evil.zip'), [
        ...folderEntries(runDir, 'ci_fake'),
        { name: 'x\\\u001b]0;PWNED\u0007\u001b[2J\u009b2J\u202e', data: 'x' }
      ]);
      const res = await post({ body: fs.readFileSync(zip) });
      expect(res.status).toBe(400);
      expect(res.json.error).toContain('Unsafe file name');
      expect(res.text).not.toMatch(/[\u001b\u0007\u009b\u202e]/); // no raw characters in the response body
      expect(res.json.error).not.toMatch(RAW_CONTROL);
    });

    it('422: an invalid manifest, with control characters escaped in the message', async () => {
      const dir = fs.mkdtempSync(path.join(root, 'ci-'));
      const { runDir } = writeFakeRun(dir, { branch: 'main' });
      const manifestPath = path.join(runDir, 'run.json');
      const m = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
      m.run.branch = 'main\u009b2J\u202e';
      fs.writeFileSync(manifestPath, JSON.stringify(m));
      const zip = writeZip(path.join(root, 'bad.zip'), folderEntries(runDir, 'ci_fake'));
      const res = await post({ body: fs.readFileSync(zip) });
      expect(res.status).toBe(422);
      expect(res.json.error).toContain('run.branch');
      expect(res.json.error).not.toMatch(RAW_CONTROL);
      expect(res.json.error).toContain('\\u{9B}');
    });

    it('422: a sidecar with a bidi character, a hash or a png_sha256 that does not match', async () => {
      const cases = [
        [{ edit: (d) => { d.changes.regions[0].changes[0].selector = 'body\u202eevil'; } }, /index-desktop\.changes\.json" is not a valid changes file/],
        [{ edit: (d) => { d.styles = d.baselineStyles; } }, /index-desktop\.styles\.json" describes a different screenshot/],
        [{ tamper: (runDir) => fs.appendFileSync(path.join(runDir, 'index-desktop.changes.json'), ' ') }, /does not match changes_sha256/]
      ];
      for (const [i, [{ edit, tamper }, message]] of cases.entries()) {
        const dir = fs.mkdtempSync(path.join(root, 'ci-'));
        const { runDir } = writeFakeRun(dir, { runId: `ci_bad_${i}`, sidecars: true, edit });
        tamper?.(runDir);
        const res = await post({ body: fs.readFileSync(writeZip(path.join(root, `bad-${i}.zip`), folderEntries(runDir, `ci_bad_${i}`))) });
        expect(res.status, res.text).toBe(422);
        expect(res.json.error).toMatch(message);
        expect(res.json.error).not.toMatch(RAW_CONTROL);
        expect(getTestRunById(`ci_bad_${i}`, db)).toBeFalsy();
      }
      expect(fs.existsSync(path.join(storageRoot, 'runs')) ? fs.readdirSync(path.join(storageRoot, 'runs')) : []).toEqual([]);
    });

    it('413: a changes.json over its 256 KB limit', async () => {
      const pad = 'x'.repeat(256 * 1024);
      const { body } = artifact({ runId: 'ci_big_changes', sidecars: true, edit: (d) => { d.changes = JSON.stringify({ ...d.changes, pad }); } });
      const res = await post({ body });
      expect(res.status).toBe(413);
      expect(res.json.error).toContain('256 KB');
    });

    it('409 is not reachable without a run id, but id collisions are renamed', async () => {
      const { body } = artifact({ runId: 'ci_twice', createdAt: new Date('2026-11-24T08:00:00Z') });
      expect((await post({ body })).status).toBe(201);
      const other = artifact({ runId: 'ci_twice', createdAt: new Date('2026-11-24T09:00:00Z') });
      const res = await post({ body: other.body });
      expect(res.status).toBe(201);
      expect(res.json.runs[0]).toMatchObject({ id: 'ci_twice-imp2', renamedFrom: 'ci_twice' });
    });
  });

  describe('server-side failures', () => {
    const serverPathsIn = (text) => [storageRoot, root, os.tmpdir()].filter((p) => text.includes(p));

    it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
      '500 (not a hang) when the temp file cannot be created; nothing left, lock released', async () => {
        const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
        fs.chmodSync(storageRoot, 0o555);
        let res;
        try {
          res = await post({ body: artifact({ runId: 'ci_eacces' }).body, timeout: 5000 });
        } finally {
          fs.chmodSync(storageRoot, 0o755);
        }
        expect(res.status).toBe(500);
        expect(res.json.error).toBe('Import failed because of a server error (EACCES).');
        expect(serverPathsIn(res.text)).toEqual([]); // no absolute paths leak to the client
        // The details are in the server log, as a readable multi-line stack.
        const log = logged.mock.calls.map((c) => c.join(' ')).join('\n');
        expect(log).toContain('EACCES');
        expect(log.split('\n').length).toBeGreaterThan(2);
        expect(log).not.toContain('\\u{A}');

        await waitFor(() => !isImportBusy());
        expect((await post({ body: artifact({ runId: 'ci_after_eacces' }).body })).status).toBe(201);
      });

    it('500 when writing the upload fails part-way (disk full); nothing left, lock released', async () => {
      vi.spyOn(console, 'error').mockImplementation(() => {});
      const realCreate = fs.createWriteStream;
      vi.spyOn(fs, 'createWriteStream').mockImplementationOnce((file, ...rest) => {
        const real = realCreate(file, ...rest); // creates the temp file, like a real partial write
        let chunks = 0;
        return new Writable({
          write(chunk, _enc, cb) {
            chunks += 1;
            if (chunks === 1) return real.write(chunk, cb);
            return cb(Object.assign(new Error(`ENOSPC: no space left on device, write '${file}'`), { code: 'ENOSPC' }));
          },
          destroy(err, cb) { real.destroy(); cb(err); }
        });
      });
      const { body } = artifact({ runId: 'ci_enospc' });
      const res = await post({ chunks: [body.subarray(0, 100), body.subarray(100)], chunkDelay: 20, timeout: 5000 });
      expect(res.status).toBe(500);
      expect(res.json.error).toBe('Import failed because of a server error (ENOSPC).');
      expect(serverPathsIn(res.text)).toEqual([]);
      await waitFor(() => !isImportBusy() && uploads().length === 0);
      expect((await post({ body })).status).toBe(201);
    });

    it('507 when only the filesystem of runs/ (where the archive is unpacked) is low', async () => {
      const runsDir = path.join(storageRoot, 'runs');
      vi.spyOn(fs.promises, 'statfs').mockImplementation(async (dir) => (
        path.resolve(dir) === runsDir ? { bsize: 4096, bavail: 10 } : { bsize: 4096, bavail: 1e9 }));
      const res = await post({ body: artifact().body });
      expect(res.status).toBe(507);
      expect(res.json.error).toContain('40 KB free');
    });

    it('unpacks inside runs/ when runs/ is on another filesystem, and imports fine', async () => {
      const runsDir = path.join(storageRoot, 'runs');
      fs.mkdirSync(runsDir, { recursive: true });
      const realStat = fs.promises.stat.bind(fs.promises);
      vi.spyOn(fs.promises, 'stat').mockImplementation(async (p, ...rest) => {
        const st = await realStat(p, ...rest);
        return path.resolve(String(p)) === runsDir ? { ...st, dev: st.dev + 1, isDirectory: () => true } : st;
      });
      const mkdtemp = vi.spyOn(fs.promises, 'mkdtemp');
      const res = await post({ body: artifact({ runId: 'ci_xdev' }).body });
      expect(res.status).toBe(201);
      expect(mkdtemp.mock.calls.map(([prefix]) => prefix)).toEqual([path.join(runsDir, '.import-')]);
      expect(fs.readdirSync(runsDir)).toEqual(['ci_xdev']); // staging removed again
    });

    it('a stalled upload is dropped after the idle timeout: lock released, temp file removed', async () => {
      process.env.VISUAL_IMPORT_IDLE_TIMEOUT_MS = '200';
      const { body } = artifact({ runId: 'ci_stalled' });
      const stalled = post({
        headers: { 'Content-Length': String(body.length) },
        onRequest: (req) => req.write(body.subarray(0, 100)), // then nothing more
        timeout: 5000
      }).then(() => 'answered', (err) => `dropped: ${err.message}`);
      await waitFor(() => uploads().length === 1);
      const started = Date.now();
      await waitFor(() => !isImportBusy() && uploads().length === 0, { timeout: 3000 });
      expect(Date.now() - started).toBeLessThan(2000);
      expect(await stalled).toMatch(/^dropped/);
      expect((await post({ body })).status).toBe(201);
    });
  });

  it('stays responsive: requests are served while a large import runs, without blocking reads', async () => {
    // ~40 MB per image (3 images): unpacking, hashing and writing take a while, but are
    // all streamed, so the event loop keeps serving requests.
    // With the 1.1.0 sidecars: they are parsed and checked while streaming, never read back.
    const { body } = artifact({ runId: 'ci_big', padBytes: 40 * 1024 * 1024, sidecars: true });
    // The real guard: no imported file is ever read synchronously (whole or in part).
    const readFileSync = vi.spyOn(fs, 'readFileSync');
    const openSync = vi.spyOn(fs, 'openSync');
    const readSync = vi.spyOn(fs, 'readSync');
    const loopDelay = monitorEventLoopDelay({ resolution: 10 });
    loopDelay.enable();

    let done = false;
    const upload = post({ body, timeout: 60000 }).finally(() => { done = true; });
    let served = 0;
    while (!done) {
      const res = await fetch(`http://127.0.0.1:${port}/api/runs`);
      await res.json();
      if (!done) served += 1;
      await sleep(20);
    }
    loopDelay.disable();
    const res = await upload;
    expect(res.status).toBe(201);
    expect(getSnapshotsByRunId('ci_big', db)).toHaveLength(1);
    expect(fs.existsSync(path.join(storageRoot, 'runs', 'ci_big', 'index-desktop.changes.json'))).toBe(true);

    const underStorage = (p) => typeof p === 'string' && p.startsWith(storageRoot);
    expect(readFileSync.mock.calls.map(([p]) => p).filter(underStorage)).toEqual([]);
    const storageFds = new Set(openSync.mock.calls
      .map(([p], i) => (underStorage(String(p)) ? openSync.mock.results[i].value : null))
      .filter((fd) => fd !== null));
    expect(storageFds.size).toBe(0);
    expect(readSync.mock.calls.filter(([fd]) => storageFds.has(fd))).toEqual([]);

    // Requests really were served during the import, and the loop never stalled for
    // long (generous bound: client and server share this process, and CI is noisy).
    expect(served).toBeGreaterThanOrEqual(3);
    expect(loopDelay.percentile(99) / 1e6).toBeLessThan(1000);
  }, 60000);
});
