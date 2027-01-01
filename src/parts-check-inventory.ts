import { createHash } from 'node:crypto';
import { join, resolve } from 'node:path';
import { lstatSync, readdirSync, readFileSync, realpathSync } from './check-reads.ts';
import { isJsonObject } from './parts-check-json.ts';
import { decodeRecordObject } from './record-json.ts';
import { containedPartsPath } from './parts-check-paths.ts';
import type { JsonObject } from './templates.ts';

/** Hash regular files and keep the bytes of the one input whose declaration is read here. */
function inventory(root: string) {
  const files = new Map<string, string>();
  const problems: string[] = [];
  let manifest: Buffer | undefined;
  const walk = (abs: string, rel: string): void => {
    for (const entry of readdirSync(abs, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) {
      const path = rel === '' ? entry.name : `${rel}/${entry.name}`;
      const file = join(abs, entry.name);
      try {
        const stat = lstatSync(file);
        if (stat.isDirectory()) walk(file, path);
        else if (stat.isFile()) {
          const bytes = readFileSync(file);
          files.set(path, createHash('sha256').update(bytes).digest('hex'));
          if (path === 'parts.json') manifest = bytes;
        } else problems.push(`${path} is not a regular file`);
      } catch {
        problems.push(`${path} cannot be read`);
      }
    }
  };
  walk(root, '');
  return { files, problems, manifest };
}

/** Why the report no longer matches the assembled parts on disk, or null when it does. */
export function partsCheckStaleness(dir: string, partsRoot: string, inputs: JsonObject[]): string[] | null {
  let root: string;
  try {
    const project = realpathSync(dir);
    const path = resolve(project, partsRoot);
    if (!lstatSync(path).isDirectory()) return [`${partsRoot} is not a directory`];
    root = realpathSync(path);
    if (containedPartsPath(project, root) === null) return [`${partsRoot} is not a directory`];
  } catch {
    return [`${partsRoot} is not a directory`];
  }
  let scanned: ReturnType<typeof inventory>;
  try { scanned = inventory(root); }
  catch { return [`${partsRoot} cannot be read`]; }

  const { files, problems: reasons, manifest: bytes } = scanned;
  let manifest: JsonObject | undefined;
  if (bytes !== undefined) {
    try { manifest = decodeRecordObject(bytes); }
    catch { /* A corrupt manifest cannot declare the exclusion. */ }
  }
  const alternates = Array.isArray(manifest?.alternates) ? manifest.alternates : [];
  const scenes = [manifest?.scene, ...alternates.filter(isJsonObject).map(set => set.scene)];
  // The producer excludes this declared root mask from its report inputs (#1177).
  const excludesFigureMask = scenes.some(scene => isJsonObject(scene) && scene.figure_mask === 'figure_rig.png');
  const named = new Set<string>();
  for (const row of inputs) {
    const path = String(row.path);
    named.add(path);
    const now = files.get(path);
    if (row.status === 'read') {
      if (now === undefined) reasons.push(`${path} is gone`);
      else if (now !== row.sha256) reasons.push(`${path} changed after the check`);
      else if (path === 'parts.json' && !manifest) reasons.push('parts.json is not a JSON object');
    } else if (row.status === 'absent') {
      if (now !== undefined) reasons.push(`${path} was absent at the check and exists now`);
    } else reasons.push(`${path} was ${String(row.status)} at the check`);
  }
  for (const path of files.keys()) {
    if (!named.has(path) && !(excludesFigureMask && path === 'figure_rig.png')) reasons.push(`${path} is not in the report's inputs`);
  }
  if (!files.has('parts.json') && !inputs.some(row => row.path === 'parts.json' && row.status !== 'absent')) {
    reasons.push('parts.json is gone');
  }
  return reasons.length === 0 ? null : reasons;
}
