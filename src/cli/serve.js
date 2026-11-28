import net from 'node:net';
import { CliError } from './errors.js';

export const DEFAULT_PORT = 4000;
export const DEFAULT_HOST = '127.0.0.1';

/**
 * A TCP port from a flag or an environment variable: a whole number from 0 to 65535
 * (0 picks a free port).
 *
 * @param {unknown} value
 * @param {string} source - Where it came from, for the error message (e.g. "--port")
 * @returns {number}
 * @throws {CliError} INVALID_ARGUMENT
 */
export function parsePort(value, source) {
  const text = String(value ?? '').trim();
  if (/^\d{1,5}$/.test(text) && Number(text) <= 65535) return Number(text);
  throw new CliError('INVALID_ARGUMENT', `Invalid port ${JSON.stringify(String(value ?? ''))} (from ${source}): use a whole number from 0 to 65535.`);
}

/**
 * Port and host for `visual-ci serve`: the flags, else PORT / VISUAL_CI_HOST from the
 * environment, else 4000 and 127.0.0.1. Not the plain HOST variable that
 * `node src/server/app.js` (npm start, Docker) uses: tcsh, among others, sets HOST to
 * the machine's name, which would quietly put the dashboard on the network.
 *
 * @param {{ port?: string, host?: string }} options - Parsed flags
 * @param {NodeJS.ProcessEnv} [env=process.env]
 * @returns {{ port: number, host: string }}
 */
export function resolveServeOptions(options, env = process.env) {
  const port = options.port !== undefined
    ? parsePort(options.port, '--port')
    : env.PORT ? parsePort(env.PORT, 'the PORT environment variable') : DEFAULT_PORT;

  let host = DEFAULT_HOST;
  if (options.host !== undefined) {
    host = String(options.host).trim();
    if (!host) throw new CliError('INVALID_ARGUMENT', '--host cannot be empty.');
  } else if (env.VISUAL_CI_HOST && env.VISUAL_CI_HOST.trim()) {
    host = env.VISUAL_CI_HOST.trim();
  }
  return { port, host };
}

/**
 * True when only this computer can connect: localhost, 127.0.0.0/8 or ::1. Anything
 * else (0.0.0.0, ::, a LAN address, a host name) may be reachable from the network.
 *
 * @param {string} host
 * @returns {boolean}
 */
export function isLoopbackHost(host) {
  const h = String(host).trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (h === 'localhost' || h === '::1') return true;
  return net.isIPv4(h) && h.startsWith('127.');
}

/** The warning `visual-ci serve` prints when it listens on more than loopback. */
export function exposedWarning(host) {
  return `[WARN] Listening on ${host}, which other computers may be able to reach. The dashboard has no login: ` +
    'anyone who can reach it can import runs and approve or reject baselines. Only do this on a trusted network.';
}
