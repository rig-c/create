import { dirname, join, relative, resolve, sep } from 'node:path';
import { lstatSync, readFileSync } from './check-reads.ts';
import { locateParts, PARTS_PACKAGE } from './parts-sections.ts';
import { lockedPackage } from './toolchain-lock.ts';
import { checkNoDuplicateKeys } from './packages-upgrade-json.ts';
import { refuse } from './refusal.ts';
import { publicationObject } from './job-publication-json.ts';

/** The parts the check loads: its name and version, and its integrity from the governing lockfiles. */
export interface RecordPartsIdentity { readonly name: string; readonly version: string; readonly integrity: string }

function readBunLock(bytes: Buffer): unknown {
  const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  const lock: unknown = Bun.JSONC.parse(text);
  // The key scanner accepts trailing commas. Skip JSONC comments, protecting quoted URLs and escapes.
  const uncommented = text.replace(/"(?:[^"\\]|\\.)*"|\/\/[^\r\n]*|\/\*[\s\S]*?\*\//g,
    token => token.startsWith('"') ? token : ' ');
  checkNoDuplicateKeys(uncommented);
  return lock;
}

/** Read each lockfile present at this root, using the actual path to the selected install. */
function lockedParts(base: string, installed: string): { file: string; version: unknown; integrity: unknown }[] {
  const entries: { file: string; version: unknown; integrity: unknown }[] = [];
  const installPath = relative(base, installed).split(sep).join('/');
  const bun = join(base, 'bun.lock');
  if (lstatSync(bun, { throwIfNoEntry: false })) {
    let raw: unknown;
    try { raw = readBunLock(readFileSync(bun)); } catch { raw = undefined; }
    entries.push({ file: 'bun.lock', ...lockedPackage(raw, 'bun-lock', PARTS_PACKAGE, installPath) });
  }
  const npm = join(base, 'package-lock.json');
  if (lstatSync(npm, { throwIfNoEntry: false })) {
    let raw: unknown;
    try { raw = publicationObject(readFileSync(npm), 'package-lock.json'); } catch { raw = undefined; }
    entries.push({ file: 'package-lock.json', ...lockedPackage(raw, 'npm-lock-v3', PARTS_PACKAGE, installPath) });
  }
  return entries;
}

/**
 * The identity of the parts `checkProject(dir)` loads (`locateParts`): the installed version and the
 * integrity every lockfile in the nearest enclosing lockfile root records for that install.
 */
export function loadedPartsIdentity(dir: string, who: 'project' | 'host'): RecordPartsIdentity {
  const missing = (why: string): never => refuse('JOB_RECORD_PARTS_LOCK_MISSING', `project.json: the ${who}'s ${PARTS_PACKAGE} ${why}; install it from a lockfile that records its integrity and publish again`);
  const installed = locateParts(dir);
  if (installed === null) return missing('is not installed');
  let version: unknown;
  try { version = publicationObject(readFileSync(join(installed, 'package.json')), 'package.json').version; } catch { version = undefined; }
  if (typeof version !== 'string') return missing(`at ${installed} has no readable version`);
  let base = dirname(dirname(dirname(resolve(installed))));
  let entries = lockedParts(base, installed);
  while (!entries.length && dirname(base) !== base) {
    base = dirname(base);
    entries = lockedParts(base, installed);
  }
  if (!entries.length) return missing(`${version} has no lockfile governing its install`);
  const integrities = new Set<string>();
  for (const entry of entries) {
    if (entry.version !== version || typeof entry.integrity !== 'string' || !/^sha(?:256|384|512)-\S+$/.test(entry.integrity)) {
      return missing(`${version} has no matching ${entry.file} entry with an integrity`);
    }
    integrities.add(entry.integrity);
  }
  if (integrities.size !== 1) return missing(`${version} has different integrities in bun.lock and package-lock.json`);
  return { name: PARTS_PACKAGE, version, integrity: [...integrities][0]! };
}

export function recordPartsIdentity(root: string, phase: 'inventory' | 'retained', sealedParts?: RecordPartsIdentity): RecordPartsIdentity {
  // The check's waypoints come from the parts it loads, which no project file seals.
  let parts = loadedPartsIdentity(root, phase === 'inventory' ? 'project' : 'host');
  if (phase === 'retained') {
    if (!sealedParts || typeof sealedParts !== 'object' || Array.isArray(sealedParts)
      || !Object.hasOwn(sealedParts, 'name') || !Object.hasOwn(sealedParts, 'version') || !Object.hasOwn(sealedParts, 'integrity')
      || typeof sealedParts.name !== 'string' || typeof sealedParts.version !== 'string' || typeof sealedParts.integrity !== 'string') {
      refuse('JOB_PUBLICATION_INVALID', 'project.json: the retained phase needs the parts identity the inventory phase returned; pass it unchanged');
    }
    if (sealedParts.name !== parts.name || sealedParts.version !== parts.version || sealedParts.integrity !== parts.integrity) {
      refuse('JOB_RECORD_PARTS_MISMATCH', `project.json: the project was checked with ${sealedParts.name} ${sealedParts.version} (${sealedParts.integrity}), but the host loads ${parts.name} ${parts.version} (${parts.integrity}); rebuild the project on the host's ${parts.name} ${parts.version}, or run the check where ${sealedParts.version} is installed`);
    }
    parts = { name: sealedParts.name, version: sealedParts.version, integrity: sealedParts.integrity };
  }
  return parts;
}
