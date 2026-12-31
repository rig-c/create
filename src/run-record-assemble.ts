import { posix } from 'node:path';
import { fail, isBuildWrapperRole, isRunRecordOutputName } from './run-record-spec.ts';
import type { JsonObject } from './templates.ts';

/** Candidate manifest or source paths under the two published assemble receipt conventions. */
export function assembleInputPaths(out: string, raw: string, role: string): {
  outRelative: string; projectRelative: string; legacyManifest?: string;
} {
  const projectRelative = posix.normalize(raw);
  return {
    outRelative: posix.join(out, raw),
    projectRelative,
    ...(role === 'full' || role === 'head' ? { legacyManifest: posix.join(projectRelative, 'layers.json') } : {}),
  };
}

/** The producer already selected the files. Only rebase their paths and collapse identical bindings. */
export function assembleWrapperPngBindings(
  run: JsonObject, at: string, inputs: ReadonlyMap<string, string>, outputRoots: readonly string[],
): { path: string; sha256: string }[] {
  const rows = run.wrapper_pngs;
  if (!Array.isArray(rows)) return [];
  const build = run.spec === 'rig-run/3';
  const manifests = new Map([...inputs].filter(([role, path]) =>
    (build ? isBuildWrapperRole(role) : role === 'full' || role === 'head') && posix.basename(path) === 'layers.json'));
  if (manifests.size === 0) {
    fail('RECORD_BUILT_FROM_INVALID', at, build
      ? 'wrapper_pngs is present but no build input binds a wrapper manifest'
      : 'wrapper_pngs is present but neither full nor head binds a wrapper manifest');
  }
  const bindings = new Map<string, string>();
  for (const [index, row] of (rows as JsonObject[]).entries()) {
    const where = `${at}[${index}]`;
    const manifest = manifests.get(String(row.role));
    if (!manifest) fail('RECORD_BUILT_FROM_INVALID', where, `role ${String(row.role)} does not bind a wrapper manifest`);
    const path = posix.join(posix.dirname(manifest), String(row.path));
    if (outputRoots.some(root => path === root || path.startsWith(`${root}/`)) || isRunRecordOutputName(path)
      || path === 'outputs/direction/check/check.json') {
      fail('RECORD_BUILT_FROM_INVALID', where, `${path} is in a protected tree or names a provenance report`);
    }
    const digest = String(row.sha256);
    const previous = bindings.get(path);
    if (previous !== undefined && previous !== digest) {
      fail('RECORD_BUILT_FROM_INVALID', where, `conflicting wrapper PNG hashes for ${path}`);
    }
    bindings.set(path, digest);
  }
  return [...bindings].map(([path, sha256]) => ({ path, sha256 }));
}
