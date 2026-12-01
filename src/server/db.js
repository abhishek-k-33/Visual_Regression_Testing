import crypto from 'node:crypto';
import Database from 'better-sqlite3';
import fs from 'node:fs';
import path from 'node:path';
import { getStorageRoot, resolvePngInside } from './paths.js';
import { readStylesSidecar, stylesPathFor, fitsFileName, hiddenSiblingName } from '../cli/styles/sidecar.js';

/**
 * Default database path: data.sqlite inside the storage root (see getStorageRoot).
 *
 * @returns {string}
 */
export function getDefaultDbPath() {
  return path.join(getStorageRoot(), 'data.sqlite');
}

/**
 * Throws if better-sqlite3 cannot load its native binary. It does that on the first
 * `new Database()`, not when it is imported, so this opens (and closes) an in-memory one.
 */
export function assertDriverLoads() {
  new Database(':memory:').close();
}

let dbInstance = null;

/**
 * Initializes and returns the SQLite database instance.
 * Sets WAL mode for high concurrency and executes schema creation.
 *
 * @param {string} [customDbPath] - Optional custom path for the SQLite file
 * @returns {Database.Database} SQLite database connection
 */
export function initDb(customDbPath) {
  const dbPath = customDbPath || getDefaultDbPath();

  // Ensure parent directory exists
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });

  if (dbInstance) {
    try {
      dbInstance.close();
    } catch (_) {}
    dbInstance = null;
  }

  const db = new Database(dbPath);

  // Enable WAL mode for optimal concurrent performance
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');

  // Schema creation
  db.exec(`
    CREATE TABLE IF NOT EXISTS test_runs (
      id TEXT PRIMARY KEY,
      commit_hash TEXT,
      branch TEXT,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      status TEXT NOT NULL, -- 'PASSED', 'FAILED', 'APPROVED', 'REJECTED'
      imported_at DATETIME            -- set when the run was imported (visual-ci import), else NULL
    );

    CREATE TABLE IF NOT EXISTS snapshots (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      run_id TEXT NOT NULL,
      route TEXT NOT NULL,
      viewport TEXT NOT NULL,
      baseline_path TEXT,             -- shared baseline that approval promotes into
      baseline_snapshot_path TEXT,    -- per-run copy of the baseline actually compared
      baseline_sha256 TEXT,           -- hash of that baseline ('none' if there was none), to refuse stale approvals
      current_path TEXT NOT NULL,
      diff_path TEXT,
      mismatch_percentage REAL DEFAULT 0,
      status TEXT NOT NULL, -- 'MATCH', 'DIFF', 'NEW_BASELINE', 'MISSING_BASELINE', 'APPROVED', 'REJECTED'
      FOREIGN KEY (run_id) REFERENCES test_runs(id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_snapshots_run_id ON snapshots(run_id);
  `);

  // Migrate databases created before per-run baselines (and imports) existed. IMMEDIATE
  // locking so a dashboard and CLI opening the same old database at once don't both add
  // the columns.
  db.transaction(() => {
    const columns = new Set(db.prepare('PRAGMA table_info(snapshots)').all().map((c) => c.name));
    for (const column of ['baseline_snapshot_path', 'baseline_sha256']) {
      if (!columns.has(column)) db.exec(`ALTER TABLE snapshots ADD COLUMN ${column} TEXT`);
    }
    const runColumns = new Set(db.prepare('PRAGMA table_info(test_runs)').all().map((c) => c.name));
    if (!runColumns.has('imported_at')) db.exec('ALTER TABLE test_runs ADD COLUMN imported_at DATETIME');
  }).immediate();

  // History page lookups (route + viewport across runs). IF NOT EXISTS keeps it
  // safe for existing databases.
  db.exec('CREATE INDEX IF NOT EXISTS idx_snapshots_viewport_route ON snapshots(viewport, route)');

  dbInstance = db;
  return db;
}

/**
 * Returns the singleton or active database instance.
 *
 * @param {string} [dbPath] - Optional path
 * @returns {Database.Database}
 */
export function getDb(dbPath) {
  if (!dbInstance || (dbPath && dbInstance.name !== dbPath)) {
    dbInstance = initDb(dbPath);
  }
  return dbInstance;
}

/**
 * Closes the active database connection (useful for testing and graceful shutdowns).
 */
export function closeDb() {
  if (dbInstance) {
    dbInstance.close();
    dbInstance = null;
  }
}

/**
 * Inserts a new test run record.
 *
 * @param {object} run - Test run metadata
 * @param {string} run.id - Unique run ID
 * @param {string} [run.commit_hash] - Git commit hash
 * @param {string} [run.branch] - Git branch
 * @param {string} run.status - 'PASSED', 'FAILED', 'APPROVED', 'REJECTED'
 * @param {string} [run.created_at] - 'YYYY-MM-DD HH:MM:SS' UTC (defaults to now)
 * @param {string} [run.imported_at] - Same format; only for runs imported from elsewhere
 * @param {Database.Database} [db] - Optional DB instance
 * @returns {object} The created run
 */
export function createTestRun(run, db = getDb()) {
  // created_at defaults to SQLite's CURRENT_TIMESTAMP ('YYYY-MM-DD HH:MM:SS', UTC);
  // callers may pass the same format so the row matches the run's run.json.
  const stmt = db.prepare(`
    INSERT INTO test_runs (id, commit_hash, branch, status, created_at, imported_at)
    VALUES (?, ?, ?, ?, COALESCE(?, CURRENT_TIMESTAMP), ?)
  `);

  stmt.run(
    run.id,
    run.commit_hash || null,
    run.branch || null,
    run.status || 'PASSED',
    run.created_at || null,
    run.imported_at || null
  );

  return getTestRunById(run.id, db);
}

/**
 * Inserts a snapshot record associated with a test run.
 *
 * @param {object} snap - Snapshot metadata
 * @param {Database.Database} [db] - Optional DB instance
 * @returns {object} The created snapshot with its ID
 */
export function createSnapshot(snap, db = getDb()) {
  const stmt = db.prepare(`
    INSERT INTO snapshots (
      run_id, route, viewport, baseline_path, baseline_snapshot_path, baseline_sha256,
      current_path, diff_path, mismatch_percentage, status
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const info = stmt.run(
    snap.run_id,
    snap.route,
    snap.viewport,
    snap.baseline_path || null,
    snap.baseline_snapshot_path || null,
    snap.baseline_sha256 || null,
    snap.current_path,
    snap.diff_path || null,
    snap.mismatch_percentage !== undefined ? snap.mismatch_percentage : 0,
    snap.status || 'MATCH'
  );

  return getSnapshotById(info.lastInsertRowid, db);
}

/**
 * Fetches all test runs ordered by creation date descending (newest insert first
 * when several share the same second),
 * augmented with snapshot counts (total, diffs, matches).
 *
 * @param {Database.Database} [db] - Optional DB instance
 * @returns {Array<object>}
 */
export function getAllTestRuns(db = getDb()) {
  const stmt = db.prepare(`
    SELECT 
      r.*,
      COUNT(s.id) as total_snapshots,
      SUM(CASE WHEN s.status IN ('DIFF', 'MISSING_BASELINE') THEN 1 ELSE 0 END) as diff_count,
      SUM(CASE WHEN s.status = 'MATCH' THEN 1 ELSE 0 END) as match_count,
      SUM(CASE WHEN s.status = 'NEW_BASELINE' THEN 1 ELSE 0 END) as new_baseline_count,
      SUM(CASE WHEN s.status = 'APPROVED' THEN 1 ELSE 0 END) as approved_count,
      SUM(CASE WHEN s.status = 'REJECTED' THEN 1 ELSE 0 END) as rejected_count
    FROM test_runs r
    LEFT JOIN snapshots s ON s.run_id = r.id
    GROUP BY r.id
    ORDER BY r.created_at DESC, r.rowid DESC
  `);
  return stmt.all();
}

/**
 * Fetches a single test run by its ID.
 *
 * @param {string} id - Run ID
 * @param {Database.Database} [db] - Optional DB instance
 * @returns {object|null}
 */
export function getTestRunById(id, db = getDb()) {
  const stmt = db.prepare(`
    SELECT 
      r.*,
      COUNT(s.id) as total_snapshots,
      SUM(CASE WHEN s.status IN ('DIFF', 'MISSING_BASELINE') THEN 1 ELSE 0 END) as diff_count,
      SUM(CASE WHEN s.status = 'MATCH' THEN 1 ELSE 0 END) as match_count,
      SUM(CASE WHEN s.status = 'NEW_BASELINE' THEN 1 ELSE 0 END) as new_baseline_count,
      SUM(CASE WHEN s.status = 'APPROVED' THEN 1 ELSE 0 END) as approved_count,
      SUM(CASE WHEN s.status = 'REJECTED' THEN 1 ELSE 0 END) as rejected_count
    FROM test_runs r
    LEFT JOIN snapshots s ON s.run_id = r.id
    WHERE r.id = ?
    GROUP BY r.id
  `);
  return stmt.get(id) || null;
}

/**
 * Fetches all snapshots belonging to a given run ID.
 *
 * @param {string} runId - Run ID
 * @param {Database.Database} [db] - Optional DB instance
 * @returns {Array<object>}
 */
export function getSnapshotsByRunId(runId, db = getDb()) {
  const stmt = db.prepare(`
    SELECT * FROM snapshots
    WHERE run_id = ?
    ORDER BY id ASC
  `);
  return stmt.all(runId);
}

/**
 * Fetches a single snapshot by its primary key ID.
 *
 * @param {number|string} id - Snapshot ID
 * @param {Database.Database} [db] - Optional DB instance
 * @returns {object|null}
 */
export function getSnapshotById(id, db = getDb()) {
  const stmt = db.prepare('SELECT * FROM snapshots WHERE id = ?');
  return stmt.get(id) || null;
}

// ─── History (one route + viewport across runs) ─────────────────────────────

/**
 * Distinct routes recorded for a viewport (the history page maps them to slugs).
 *
 * @param {string} viewport
 * @param {Database.Database} [db] - Optional DB instance
 * @returns {string[]}
 */
export function getRoutesForViewport(viewport, db = getDb()) {
  return db.prepare('SELECT DISTINCT route FROM snapshots WHERE viewport = ?').pluck().all(viewport);
}

/**
 * Every distinct route/viewport pair in the database (e.g. to pre-render history pages).
 *
 * @param {Database.Database} [db] - Optional DB instance
 * @returns {Array<{ route: string, viewport: string }>}
 */
export function getRouteViewportPairs(db = getDb()) {
  return db.prepare('SELECT DISTINCT route, viewport FROM snapshots ORDER BY route, viewport').all();
}

/**
 * Snapshots of the given routes at one viewport, joined with their run, newest run
 * first (insertion order breaks ties within the same second, like getAllTestRuns).
 *
 * @param {object} options
 * @param {string[]} options.routes - Route spellings to include (empty -> [])
 * @param {string} options.viewport
 * @param {number} [options.limit=100]
 * @param {Database.Database} [db] - Optional DB instance
 * @returns {Array<object>} snapshot columns plus created_at, branch, commit_hash, run_status
 */
export function getSnapshotHistory({ routes, viewport, limit = 100 }, db = getDb()) {
  if (!routes || routes.length === 0) return [];
  const placeholders = routes.map(() => '?').join(', ');
  return db.prepare(`
    SELECT s.*, r.created_at, r.branch, r.commit_hash, r.status AS run_status
    FROM snapshots s
    JOIN test_runs r ON r.id = s.run_id
    WHERE s.viewport = ? AND s.route IN (${placeholders})
    ORDER BY r.created_at DESC, r.rowid DESC, s.id DESC
    LIMIT ?
  `).all(viewport, ...routes, limit);
}

/**
 * Recalculates and updates the parent test_run status based on all its child snapshots:
 * - If any snapshot is 'DIFF' or 'MISSING_BASELINE', run is 'FAILED'
 * - If any snapshot is 'REJECTED', run is 'REJECTED'
 * - If all snapshots are 'APPROVED', 'MATCH', or 'NEW_BASELINE':
 *     - If at least one was 'APPROVED', run is 'APPROVED'
 *     - Else, run is 'PASSED'
 *
 * @param {string} runId - Parent run ID
 * @param {Database.Database} [db] - Optional DB instance
 * @returns {string} New run status
 */
export function recalculateRunStatus(runId, db = getDb()) {
  const snapshots = getSnapshotsByRunId(runId, db);
  if (!snapshots || snapshots.length === 0) {
    return 'PASSED';
  }

  let hasDiff = false;
  let hasRejected = false;
  let hasApproved = false;

  for (const s of snapshots) {
    if (s.status === 'DIFF' || s.status === 'MISSING_BASELINE') hasDiff = true;
    if (s.status === 'REJECTED') hasRejected = true;
    if (s.status === 'APPROVED') hasApproved = true;
  }

  let newStatus = 'PASSED';
  if (hasRejected) {
    newStatus = 'REJECTED';
  } else if (hasDiff) {
    newStatus = 'FAILED';
  } else if (hasApproved) {
    newStatus = 'APPROVED';
  }

  db.prepare('UPDATE test_runs SET status = ? WHERE id = ?').run(newStatus, runId);
  return newStatus;
}

const hashFile = (file) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');

/** Snapshot statuses that still need a review decision. */
export const PENDING_STATUSES = Object.freeze(['DIFF', 'MISSING_BASELINE']);

const STALE_BASELINE_MESSAGE =
  'Conflict: the baseline has changed since this run (a newer run was probably approved). ' +
  'Re-run the visual tests and review the new result instead.';

/**
 * Refuses to approve a run whose baseline has since been replaced (e.g. a newer run was
 * approved), which would otherwise silently revert the newer baseline.
 * - baseline_sha256 'none': the run found no baseline, so there must still be none.
 * - any other hash: the baseline must still have that hash.
 * - NULL (rows recorded before hashes existed): unchecked, except legacy
 *   MISSING_BASELINE rows, which must still have no baseline.
 * Approving is always allowed when the baseline already equals this run's screenshot,
 * since the copy then changes nothing.
 */
function assertBaselineUnchanged(snapshot, source, target, hash = hashFile) {
  if (isBaselineStale(snapshot, { source, target, hash })) throw new Error(STALE_BASELINE_MESSAGE);
}

/**
 * The rule behind assertBaselineUnchanged, without throwing: true when approving would be
 * refused because the baseline at `target` is no longer the one the run compared against.
 *
 * @param {object} snapshot - Snapshot row (baseline_sha256, status)
 * @param {object} files
 * @param {string} files.source - This run's screenshot
 * @param {string} files.target - The shared baseline approval would replace
 * @param {(file: string) => string} [files.hash] - SHA-256 hex of a file (e.g. cached)
 * @returns {boolean}
 */
export function isBaselineStale(snapshot, { source, target, hash = hashFile }) {
  const recorded = snapshot.baseline_sha256 ||
    (snapshot.status === 'MISSING_BASELINE' ? 'none' : null);
  if (!recorded) return false;

  const exists = fs.existsSync(target);
  const actual = exists ? hash(target) : 'none';
  if (actual === recorded) return false;
  if (exists && fs.existsSync(source) && actual === hash(source)) return false; // already this screenshot: no-op
  return true;
}

function conflictError(message, conflicts) {
  const err = new Error(message);
  err.status = 409;
  err.conflicts = conflicts;
  return err;
}

const conflictEntry = (s) => ({ id: s.id, route: s.route, viewport: s.viewport });

/**
 * Works out what approving one snapshot would do, without changing anything.
 * Allowlist: the source must be a .png in <storage>/runs/ and the target a .png in
 * <storage>/baselines/ (symlinks resolved). Also runs the stale-baseline check.
 * (Like before, resolving a not-yet-existing target may create its parent folder.)
 *
 * @param {object} snapshot - Snapshot row
 * @param {string} [storageRoot] - Defaults to getStorageRoot()
 * @returns {{ snapshot: object, source: string|null, target: string|null }}
 *   source/target are null when the row has no files to promote (status-only approval)
 * @throws {Error} "Access denied: ..." or "Conflict: ..." (with err.conflicts)
 */
export function planApproval(snapshot, storageRoot = getStorageRoot()) {
  if (!snapshot.baseline_path || !snapshot.current_path) {
    return { snapshot, source: null, target: null, files: [] };
  }
  const source = resolvePngInside(snapshot.current_path, path.join(storageRoot, 'runs'));
  const target = resolvePngInside(snapshot.baseline_path, path.join(storageRoot, 'baselines'), { mustExist: false });
  // Each file is hashed at most once while planning.
  const hashes = new Map();
  const hash = (file) => {
    if (!hashes.has(file)) hashes.set(file, hashFile(file));
    return hashes.get(file);
  };
  try {
    assertBaselineUnchanged(snapshot, source, target, hash);
  } catch (err) {
    throw conflictError(err.message, [conflictEntry(snapshot)]);
  }
  // What each file looked like when it was checked; re-checked just before writing.
  const files = [{ source, target, seen: fs.existsSync(target) ? hash(target) : 'none' }];

  // The styles sidecars sit next to the already-resolved PNGs (same real folders). A
  // name too long to exist (a PNG name close to 255 bytes) means there is none.
  const sourceStyles = stylesPathFor(source);
  const targetStyles = stylesPathFor(target);
  if (fitsFileName(targetStyles)) {
    assertNotLinked(sourceStyles, snapshot.current_path);
    assertNotLinked(targetStyles, snapshot.baseline_path);
    const pngSha256 = hash(source);
    const promoted = readStylesSidecar(sourceStyles, { pngSha256 });
    if (promoted.available) {
      // Written from the bytes that were validated (no second read of the source).
      files.push({ data: promoted.text, target: targetStyles, seen: baselineState(targetStyles) });
    } else if (readStylesSidecar(targetStyles, { pngSha256 }).available) {
      // No usable sidecar in the run (e.g. an imported run), but the baseline's already
      // describes this screenshot: keep it, as long as it is unchanged at write time.
      files.push({ keep: true, target: targetStyles, seen: baselineState(targetStyles) });
    } else {
      // Otherwise the baseline's would describe the old image: it goes.
      files.push({ source: null, target: targetStyles, seen: baselineState(targetStyles) });
    }
  }
  return { snapshot, source, target, seen: files[0].seen, files };
}

/** Refuses a styles sidecar that is a symlink (or anything but a regular file). */
function assertNotLinked(file, shownAs) {
  let st;
  try {
    st = fs.lstatSync(file);
  } catch (err) {
    if (err.code === 'ENOENT') return;
    throw err;
  }
  if (!st.isFile()) {
    throw new Error(`Access denied: the styles sidecar next to "${shownAs}" is ${st.isSymbolicLink() ? 'a symlink' : 'not a regular file'}.`);
  }
}

/** Hash of a baseline file, or 'none' when it doesn't exist. */
function baselineState(target) {
  return fs.existsSync(target) ? hashFile(target) : 'none';
}

/**
 * Hidden sibling path used for temp copies and backups (never served: not a ".png").
 * Short (".vrt-<hex>.tmp"), so it fits whatever the length of the target's name.
 */
function siblingPath(target, kind) {
  return hiddenSiblingName(path.dirname(target), kind);
}

/**
 * Puts baselines back after a failed batch: each backup (a hard link or copy of the
 * old file) is renamed back over its target, which is atomic and copies nothing;
 * targets that didn't exist before are removed. Never throws: returns the targets it
 * could not restore (their backups are kept on disk so nothing is lost).
 */
function restoreBaselines(written) {
  const failed = [];
  for (const { target, backup } of [...written].reverse()) {
    try {
      if (backup && isSameFile(backup, target)) {
        // The swap never happened: the target is still the old file (the backup is a
        // hard link to it), and rename() between two links to one file is a no-op.
        fs.rmSync(backup, { force: true });
      } else if (backup) {
        fs.renameSync(backup, target);
      } else {
        fs.rmSync(target, { force: true });
      }
    } catch (restoreErr) {
      console.error(`[ERROR] Could not restore baseline ${target}: ${restoreErr.message}`);
      failed.push(backup ? `${target} (backup kept at ${backup})` : target);
    }
  }
  return failed;
}

function isSameFile(a, b) {
  try {
    const sa = fs.statSync(a);
    const sb = fs.statSync(b);
    return sa.ino === sb.ino && sa.dev === sb.dev;
  } catch {
    return false;
  }
}

/** Keeps the current baseline under a hidden name: a hard link if possible, else a copy. */
function backUpBaseline(target) {
  const backup = siblingPath(target, 'bak');
  try {
    fs.linkSync(target, backup);
  } catch {
    fs.copyFileSync(target, backup, fs.constants.COPYFILE_EXCL);
  }
  return backup;
}

/**
 * Promotes every planned screenshot (and its styles sidecar) and records the approvals,
 * all or nothing. Each plan lists its files: { source | data | keep, target, seen }, the
 * PNG first; a `keep` file is only re-checked. For each file: re-check that the target is still what planning saw (else 409
 * Conflict); then either write the source file (or the data) to a hidden temp file, keep
 * the old target as a hidden backup and rename the temp file over the target, or
 * (neither: a run without a usable sidecar) keep the old target as a backup and remove
 * it. All status changes
 * happen in one transaction. On any failure, backups are renamed back, new files
 * removed, and the error rethrown (mentioning any file that could not be restored).
 */
function executeApprovalPlans(plans, db) {
  const written = []; // { target, backup } for every target that may have changed
  let tmp = null;
  try {
    for (const { snapshot, files } of plans) {
      for (const { source, data, keep, target, seen } of files) {
        if (baselineState(target) !== seen) {
          throw conflictError(
            'Conflict: a baseline changed while the batch was being approved. Re-run the visual tests and review the new result instead.',
            [conflictEntry(snapshot)]
          );
        }
        if (keep) continue; // only re-checked
        if (!source && data === undefined) {
          if (seen === 'none') continue; // nothing to remove
          const backup = backUpBaseline(target);
          written.push({ target, backup });
          fs.rmSync(target);
          continue;
        }
        tmp = siblingPath(target, 'tmp');
        if (source) fs.copyFileSync(source, tmp, fs.constants.COPYFILE_EXCL);
        else fs.writeFileSync(tmp, data, { flag: 'wx' });
        const backup = seen === 'none' ? null : backUpBaseline(target);
        written.push({ target, backup }); // before the rename, so a half-done step is still rolled back
        fs.renameSync(tmp, target);
        tmp = null;
      }
    }

    const runIds = [...new Set(plans.map((p) => p.snapshot.run_id))];
    const runStatuses = db.transaction(() => {
      const update = db.prepare('UPDATE snapshots SET status = ? WHERE id = ?');
      for (const { snapshot } of plans) update.run('APPROVED', snapshot.id);
      return Object.fromEntries(runIds.map((runId) => [runId, recalculateRunStatus(runId, db)]));
    })();

    for (const { backup } of written) {
      if (!backup) continue;
      try {
        fs.rmSync(backup, { force: true });
      } catch (cleanupErr) {
        console.error(`[WARN] Could not remove baseline backup ${backup}: ${cleanupErr.message}`);
      }
    }
    return runStatuses;
  } catch (err) {
    if (tmp) {
      try {
        fs.rmSync(tmp, { force: true });
      } catch (cleanupErr) {
        console.error(`[WARN] Could not remove temp file ${tmp}: ${cleanupErr.message}`);
      }
    }
    const notRestored = restoreBaselines(written);
    if (notRestored.length) {
      err.message += ` Additionally, these baselines could not be restored: ${notRestored.join('; ')}.`;
    }
    throw err;
  }
}

/**
 * Approves several snapshots at once, all or nothing:
 * 1. Plans every snapshot first (path allowlist + stale-baseline check). Any conflicts
 *    are collected and reported together in one "Conflict" error (err.status 409,
 *    err.conflicts [{ id, route, viewport }]) before anything is changed. An
 *    "Access denied" or "not found" error is thrown as for a single approval.
 * 2. Refuses (as a Conflict) when two snapshots would write the same baseline file.
 * 3. Copies every screenshot over its baseline and marks the snapshots APPROVED,
 *    recalculating each affected run once; on any failure, everything is rolled back.
 *
 * @param {Array<number|string>} snapshotIds
 * @param {Database.Database} [db]
 * @param {object} [options]
 * @param {string} [options.storageRoot] - Storage root (defaults to getStorageRoot())
 * @returns {{ approved: number[], snapshots: object[], runStatuses: Record<string, string> }}
 */
export function approveSnapshots(snapshotIds, db = getDb(), options = {}) {
  const storageRoot = options.storageRoot || getStorageRoot();
  // Approving the same snapshot twice in one call is the same as approving it once.
  const ids = [...new Map(snapshotIds.map((id) => [String(id), id])).values()];
  const snapshots = ids.map((id) => {
    const snapshot = getSnapshotById(id, db);
    if (!snapshot) throw new Error(`Snapshot with id ${id} not found.`);
    return snapshot;
  });

  const plans = [];
  const conflicts = [];
  for (const snapshot of snapshots) {
    try {
      plans.push(planApproval(snapshot, storageRoot));
    } catch (err) {
      if (!err.conflicts) throw err;
      conflicts.push(...err.conflicts);
    }
  }
  if (conflicts.length) {
    if (snapshots.length === 1) throw conflictError(STALE_BASELINE_MESSAGE, conflicts);
    const list = conflicts.map((c) => `${c.route} @ ${c.viewport}`).join(', ');
    throw conflictError(
      `Conflict: the baseline has changed since this run for ${conflicts.length} of ${snapshots.length} ` +
      `snapshot(s) (${list}); a newer run was probably approved. Nothing was approved. ` +
      'Re-run the visual tests and review the new result instead.',
      conflicts
    );
  }

  const byTarget = new Map();
  for (const plan of plans.filter((p) => p.target)) {
    const other = byTarget.get(plan.target);
    if (other) {
      throw conflictError(
        `Conflict: ${other.snapshot.route} @ ${other.snapshot.viewport} and ${plan.snapshot.route} @ ` +
        `${plan.snapshot.viewport} would both write the baseline ${path.basename(plan.target)}. ` +
        'Nothing was approved; approve them one at a time.',
        [conflictEntry(other.snapshot), conflictEntry(plan.snapshot)]
      );
    }
    byTarget.set(plan.target, plan);
  }

  const runStatuses = executeApprovalPlans(plans, db);
  return {
    approved: snapshots.map((s) => s.id),
    snapshots: snapshots.map((s) => getSnapshotById(s.id, db)),
    runStatuses
  };
}

/**
 * Approves a snapshot:
 * 1. Copies current_path screenshot over baseline_path on disk
 * 2. Updates snapshot status in SQLite to 'APPROVED'
 * 3. Recalculates parent test_run status
 *
 * @param {number|string} snapshotId - Snapshot ID
 * @param {Database.Database} [db] - Optional DB instance
 * @param {object} [options]
 * @param {string} [options.storageRoot] - Storage root (defaults to getStorageRoot())
 * @returns {object} Updated snapshot and new parent run status
 */
export function approveSnapshot(snapshotId, db = getDb(), options = {}) {
  const result = approveSnapshots([snapshotId], db, options);
  const snapshot = result.snapshots[0];
  return {
    snapshot,
    runStatus: result.runStatuses[snapshot.run_id]
  };
}

/**
 * Approves every snapshot of a run that still needs review (DIFF or MISSING_BASELINE),
 * all or nothing (see approveSnapshots).
 *
 * @param {string} runId
 * @param {Database.Database} [db]
 * @param {object} [options]
 * @param {string} [options.storageRoot] - Storage root (defaults to getStorageRoot())
 * @returns {{ approved: number[], runStatus: string, snapshots: object[] }}
 *   With nothing pending, approved is [] and no file or row is touched.
 * @throws {Error} "Run with id ... not found.", "Access denied: ..." or "Conflict: ..."
 */
export function approveAllPending(runId, db = getDb(), options = {}) {
  const run = getTestRunById(runId, db);
  if (!run) throw new Error(`Run with id ${runId} not found.`);

  const pending = getSnapshotsByRunId(runId, db).filter((s) => PENDING_STATUSES.includes(s.status));
  if (pending.length === 0) return { approved: [], runStatus: run.status, snapshots: [] };

  const result = approveSnapshots(pending.map((s) => s.id), db, options);
  return { approved: result.approved, runStatus: result.runStatuses[runId], snapshots: result.snapshots };
}

/**
 * Rejects a snapshot:
 * 1. Updates snapshot status in SQLite to 'REJECTED'
 * 2. Updates parent run status to 'REJECTED'
 *
 * @param {number|string} snapshotId - Snapshot ID
 * @param {Database.Database} [db] - Optional DB instance
 * @returns {object} Updated snapshot and new parent run status
 */
export function rejectSnapshot(snapshotId, db = getDb()) {
  const snapshot = getSnapshotById(snapshotId, db);
  if (!snapshot) {
    throw new Error(`Snapshot with id ${snapshotId} not found.`);
  }

  db.prepare('UPDATE snapshots SET status = ? WHERE id = ?').run('REJECTED', snapshotId);
  const runStatus = recalculateRunStatus(snapshot.run_id, db);

  return {
    snapshot: getSnapshotById(snapshotId, db),
    runStatus
  };
}
