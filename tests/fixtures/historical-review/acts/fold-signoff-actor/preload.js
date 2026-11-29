import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import { writeFileSync } from 'node:fs';
import { mock } from 'bun:test';

const { HISTORICAL_ACT_NOW, HISTORICAL_ACT_PORT_FILE, HISTORICAL_ACT_UUID_PREFIX } = process.env;
const fixed = Date.parse(HISTORICAL_ACT_NOW);
const Clock = Date;
globalThis.Date = class extends Clock {
  constructor(...args) { super(...(args.length ? args : [fixed])); }
  static now() { return fixed; }
};

// Public act identities may be stable. The host's independently generated capabilities stay random.
let next = 0;
mock.module('node:crypto', () => ({
  ...crypto,
  randomUUID: () => `${HISTORICAL_ACT_UUID_PREFIX}-0000-4000-8000-${String(++next).padStart(12, '0')}`,
}));

if (process.env.HISTORICAL_ACT_MESH_REVISION === 'fixed') {
  const mkdir = fs.mkdirSync;
  const mkdtemp = fs.mkdtempSync;
  mock.module('node:fs', () => ({
    ...fs,
    mkdtempSync(prefix, options) {
      if (prefix !== `${process.cwd()}/derived/mesh-delta-`) return mkdtemp(prefix, options);
      // Give this isolated writer run a repeatable revision name before it writes any bytes.
      const path = `${prefix}fixture`;
      mkdir(path, { mode: 0o700 });
      return path;
    },
  }));
}

// These scratch projects have no repository. Keep the legacy CLI's private-ignore probes local.
const spawnSync = Bun.spawnSync;
Bun.spawnSync = (args, options) => Array.isArray(args) && args[0] === 'git'
  ? { exitCode: 1, success: false, stdout: Buffer.alloc(0), stderr: Buffer.alloc(0) }
  : spawnSync(args, options);

const loopback = '127.0.0.1';
const virtualPort = 1;
const virtualOrigin = `http://${loopback}:${virtualPort}`;
const serve = Bun.serve;
Bun.serve = options => {
  if (options.hostname !== loopback || options.port !== 0 || options.idleTimeout !== 0) {
    throw new Error('Unexpected historical Review host listener');
  }
  // The producer sees a stable loopback locator for its record hash. The actual listener is ephemeral.
  const server = serve({ ...options, fetch(request, host) {
    const url = new URL(request.url);
    return options.fetch(new Request(`${virtualOrigin}${url.pathname}${url.search}`, request), host);
  } });
  process.env.HISTORICAL_ACT_REAL_PORT = String(server.port);
  writeFileSync(HISTORICAL_ACT_PORT_FILE, process.env.HISTORICAL_ACT_REAL_PORT);
  Object.defineProperty(server, 'port', { value: virtualPort });
  return server;
};

const send = globalThis.fetch;
globalThis.fetch = (request, init) => {
  const url = new URL(request instanceof Request ? request.url : request);
  if (url.origin !== virtualOrigin) throw new Error('Unexpected historical Review fetch origin');
  const port = process.env.HISTORICAL_ACT_REAL_PORT;
  if (!port) throw new Error('Historical Review listener port is missing');
  url.port = port;
  return send(request instanceof Request ? new Request(url, request) : url, init);
};
