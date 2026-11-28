import path from 'node:path';
import { pathToFileURL } from 'node:url';

let modes = [];
let sqliteCopy = null;

export async function initialize(data) {
  modes = data?.modes ?? [];
  sqliteCopy = data?.sqliteCopy ?? null;
}

const isPackage = (specifier, name) => specifier === name || specifier.startsWith(`${name}/`);

function notFound(specifier, parentURL) {
  const err = new Error(`Cannot find package '${specifier}' imported from ${parentURL} (simulated by the test loader)`);
  err.code = 'ERR_MODULE_NOT_FOUND';
  return err;
}

export async function resolve(specifier, context, nextResolve) {
  if (isPackage(specifier, 'better-sqlite3')) {
    if (modes.includes('better-sqlite3')) throw notFound(specifier, context.parentURL);
    if (modes.includes('better-sqlite3-binary') && specifier === 'better-sqlite3') {
      return { url: pathToFileURL(path.join(sqliteCopy, 'lib', 'index.js')).href, format: 'commonjs', shortCircuit: true };
    }
  }
  if (modes.includes('playwright') && specifier === 'playwright') throw notFound(specifier, context.parentURL);
  return nextResolve(specifier, context);
}
