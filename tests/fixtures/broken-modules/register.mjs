// node --import <this file> ...: breaks modules on purpose, as chosen by VRT_BREAK
// (comma-separated), for tests/lazy-imports.test.js:
//
//   better-sqlite3          the package can't be resolved (not installed)
//   better-sqlite3-binary   it resolves to a copy without its native binary (VRT_SQLITE_COPY,
//                           the copied package folder), so `new Database()` throws
//                           "Cannot find module '.../better_sqlite3.node'": what a failed
//                           or foreign-platform install looks like
//   playwright              the package can't be resolved
import { register } from 'node:module';

register('./hooks.mjs', import.meta.url, {
  data: {
    modes: (process.env.VRT_BREAK || '').split(',').map((m) => m.trim()).filter(Boolean),
    sqliteCopy: process.env.VRT_SQLITE_COPY || null
  }
});
