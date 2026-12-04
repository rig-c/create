import { createHash } from 'node:crypto';
import { dirname, join, resolve } from 'node:path';
import { lstatSync, readFileSync, realpathSync, statSync } from './check-reads.ts';
import { CREATE_PACKAGE } from './pins.ts';
import { lockedPackage, type ToolchainKind } from './toolchain-lock.ts';

const INSTALL_PATH = `node_modules/${CREATE_PACKAGE}`;
const LOCKS = [
  { name: 'bun.lock', kind: 'bun-lock' },
  { name: 'package-lock.json', kind: 'npm-lock-v3' },
] as const;

function lockIntegrity(path: string, kind: ToolchainKind, installedVersion: string): string | undefined {
  const bytes = readFileSync(path, 'utf8');
  const raw = (kind === 'bun-lock' ? Bun.JSONC.parse(bytes) : JSON.parse(bytes)) as { lockfileVersion?: unknown } | null;
  const supported = kind === 'bun-lock' ? raw?.lockfileVersion === 1 || raw?.lockfileVersion === 2 : raw?.lockfileVersion === 3;
  if (!supported) return undefined;
  const { version, integrity } = lockedPackage(raw, kind, CREATE_PACKAGE);
  // Bun records a local tarball's path in the resolution slot instead of a version.
  const bunTarball = kind === 'bun-lock' && typeof version === 'string' && version.endsWith('.tgz');
  return (bunTarball || version === installedVersion) && typeof integrity === 'string' ? integrity : undefined;
}

function runningArchiveIntegrity(): string | undefined {
  const installed = realpathSync(join(import.meta.dir, '..'));
  const { name, version } = JSON.parse(readFileSync(join(installed, 'package.json'), 'utf8')) as { name?: unknown; version?: unknown };
  if (name !== CREATE_PACKAGE || typeof version !== 'string') return undefined;

  // Start outside the package itself. For Bun's isolated layout, installed is
  // under .bun; the logical node_modules entry at the lock root points to it.
  for (let root = dirname(installed); ; root = dirname(root)) {
    const locks = LOCKS.map(({ name, kind }) => {
      const path = join(root, name);
      return { path, kind, stat: lstatSync(path, { throwIfNoEntry: false }) };
    }).filter(lock => lock.stat !== undefined);
    if (locks.length) {
      // A lock for some other install cannot identify the code in this process.
      if (realpathSync(join(root, INSTALL_PATH)) !== installed) return undefined;
      // Bun writes this marker into local tarball installs. An edited lock
      // alone cannot vouch for an installation whose marker disagrees.
      const tag = join(installed, '.bun-tag');
      const tagStat = lstatSync(tag, { throwIfNoEntry: false });
      if (tagStat !== undefined) {
        const bun = locks.find(lock => lock.kind === 'bun-lock');
        if (!tagStat.isFile() || !bun?.stat?.isFile()) return undefined;
        const integrity = lockIntegrity(bun.path, bun.kind, version);
        return integrity === readFileSync(tag, 'utf8') ? integrity : undefined;
      }
      const integrities = locks.map(({ path, kind, stat }) => stat?.isFile() ? lockIntegrity(path, kind, version) : undefined);
      const [integrity] = integrities;
      return integrities.every(value => value === integrity) ? integrity : undefined;
    }
    if (dirname(root) === root) return undefined;
  }
}

export function compareCreateTarballPin(root: string, spec: string): 'equal' | 'different' | 'tarball-unreadable' | 'running-unreadable' {
  let bytes: Buffer;
  try {
    const path = resolve(root, spec.slice('file:'.length));
    if (!statSync(path).isFile()) return 'tarball-unreadable';
    bytes = readFileSync(path);
  } catch {
    return 'tarball-unreadable';
  }

  try {
    const [, algorithm, digest] = runningArchiveIntegrity()?.match(/^(sha256|sha384|sha512)-([A-Za-z0-9+/]+={0,2})$/) ?? [];
    if (!algorithm || !digest) return 'running-unreadable';
    const actual = createHash(algorithm).update(bytes).digest('base64');
    if (digest.length !== actual.length || Buffer.from(digest, 'base64').toString('base64') !== digest) return 'running-unreadable';
    // Exact archive bytes also cover compression and every tar entry, including
    // duplicates. No archive parsing or extraction is needed for this comparison.
    return actual === digest ? 'equal' : 'different';
  } catch {
    return 'running-unreadable';
  }
}
