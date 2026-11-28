import path from 'node:path';
import { createRequire } from 'node:module';
import { CliError } from './errors.js';
import { shellQuote } from './invocation.js';

const require = createRequire(import.meta.url);

/**
 * better-sqlite3, the driver of the run database, could not be loaded: its package is
 * missing, or (the usual case) its native binary is missing or was built for another
 * platform or Node.js. Code INTERNAL, like other failures outside the user's input.
 */
export class DatabaseDriverError extends CliError {
  constructor(cause) {
    const firstLine = String(cause?.message ?? cause).split('\n')[0];
    super('INTERNAL', `better-sqlite3, the SQLite driver of the run database, could not be loaded (${firstLine}). ${driverAdvice()}`, { cause });
    this.name = 'DatabaseDriverError';
  }
}

/** Where better-sqlite3 is installed, for the build command (null if it can't be found). */
function driverDir() {
  try {
    return path.dirname(require.resolve('better-sqlite3/package.json'));
  } catch {
    return null;
  }
}

/**
 * How to fix it. better-sqlite3 13 ships prebuilt binaries in its package (no download,
 * no install script, so `npm rebuild` does nothing): for linux (glibc and musl), darwin
 * and win32 on x64 and arm64. Anywhere else it has to be compiled.
 *
 * @returns {string}
 */
export function driverAdvice() {
  const dir = driverDir();
  const where = dir ? `cd ${shellQuote(dir)}` : 'cd node_modules/better-sqlite3';
  return 'It ships prebuilt binaries for Linux (glibc and musl), macOS and Windows on x64 and arm64: ' +
    'reinstall the dependencies on one of those with Node.js 22 or newer (delete node_modules, then npm install). ' +
    `Elsewhere, build it from source (needs Python, make and a C++ compiler): ${where} && npm run build-release`;
}

const mentionsDriver = (err) => /better[-_]sqlite3/i.test(`${err?.message ?? err}\n${err?.stack ?? ''}`);

/**
 * Imports src/server/db.js and checks that better-sqlite3 really works: it loads its
 * native binary on the first `new Database()`, not on import, so importing alone
 * proves nothing.
 *
 * @returns {Promise<typeof import('../server/db.js')>}
 * @throws {DatabaseDriverError} when the driver can't be loaded
 */
export async function loadDatabase() {
  let db;
  try {
    db = await import('../server/db.js');
  } catch (err) {
    if (mentionsDriver(err)) throw new DatabaseDriverError(err);
    throw err;
  }
  try {
    db.assertDriverLoads();
  } catch (err) {
    throw new DatabaseDriverError(err);
  }
  return db;
}
