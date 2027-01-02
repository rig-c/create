import { createHash } from 'node:crypto';
import { join, posix } from 'node:path';
import { existsSync, lstatSync, readdirSync, readFileSync, realpathSync } from './check-reads.ts';
import { asArray, isObject } from './check-context.ts';
import { sorted } from './step-hash.ts';
import type { Json, JsonObject } from './templates.ts';

export const CURRENT_KINDS = ['parts', 'rig', 'motion', 'direction'] as const;

export type CurrentKind = (typeof CURRENT_KINDS)[number];
export type FileBinding = { path: string; sha256: string };

export function isCurrentProject(project: JsonObject): boolean {
  return project.current !== undefined;
}

/** A `versions[]` row with `pre_interview: true` is migrated history, not a numbered output (#1075). */
export function hasNumberedOutputs(project: JsonObject): boolean {
  return asArray(project.drafts).length > 0
    || asArray(project.versions).some(entry => !isObject(entry) || entry.pre_interview !== true)
    || asArray(project.scenes).length > 0;
}

export const RUN_RECORD_NAME = 'run.json';
export const REBUILD_RUN_SPECS = ['rig-run/2', 'rig-run/3', 'rigc-run/2'] as const;
export type RebuildRunSpec = (typeof REBUILD_RUN_SPECS)[number];
/**
 * The producers' own rule for run records: a file named `run.json` (`rig-run/1`, `rigc-run/1`) or ending in `-run.json`
 * (core's `render-run.json`, Parts' `rig-run/2` `check-run.json` and `build-run.json`).
 */
/** Whether `path` names a producer run record: the one rule for output identity and `built_from`. */
export function isRunRecordFile(path: string): boolean {
  const name = posix.basename(path);
  return name === RUN_RECORD_NAME || name.endsWith('-run.json');
}
/** The compose check report carries absolute paths in its reasons, so no `built_from` names it (§4.1). */
const COMPOSE_CHECK_REPORT = 'outputs/direction/check/check.json';

export const outputRoot = (kind: CurrentKind): string => `outputs/${kind}`;
export const sha256 = (bytes: Buffer | string): string => createHash('sha256').update(bytes).digest('hex');
export const currentRecordHash = (node: JsonObject): string => sha256(JSON.stringify(sorted(node)));

export const hex64 = (value: Json | undefined): value is string => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
export const literal = (path: Json | undefined): path is string => typeof path === 'string' && path.length > 0 && !path.startsWith('/')
  && !/^[A-Za-z]:/.test(path) && !path.includes('\\') && !path.includes('\0') && !/[\uD800-\uDFFF]/u.test(path)
  && path.split('/').every(part => part !== '' && part !== '.' && part !== '..');

/** Whether a `built_from` entry may name `path`: never a run record, never the compose check report. */
export function builtFromNameAllowed(path: string): boolean {
  return !isRunRecordFile(path) && path !== COMPOSE_CHECK_REPORT;
}

/** The output-set hash: sha256 over the sorted `[path, sha256]` pairs of every file that is not a run record. */
export function outputSetHash(files: readonly { path: string; sha256: string }[]): string {
  const rows = files.filter(file => !isRunRecordFile(file.path))
    .map(file => [file.path, file.sha256] as const)
    .sort((a, b) => a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0);
  return sha256(JSON.stringify(rows));
}

/** Every regular file under `root` (project-relative), with its sha256 and size; a symlink or other entry throws. */
export function treeFiles(dir: string, root: string, recordAs = root): { path: string; sha256: string; bytes: number }[] {
  const files: { path: string; sha256: string; bytes: number }[] = [];
  const walk = (rel: string): void => {
    for (const name of readdirSync(join(dir, root, rel)).sort()) {
      const child = rel ? `${rel}/${name}` : name;
      const stat = lstatSync(join(dir, root, child));
      if (stat.isDirectory()) walk(child);
      else if (stat.isFile()) {
        const bytes = readFileSync(join(dir, root, child));
        files.push({ path: `${recordAs}/${child}`, sha256: sha256(bytes), bytes: bytes.length });
      } else throw Error(`${root}/${child} is not a regular file or directory`);
    }
  };
  walk('');
  return files.sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
}

const KIND_OF_ROOT = new Map(CURRENT_KINDS.map(kind => [outputRoot(kind), kind]));
/** The kind whose output tree holds `path`, if any. */
export function upstreamKind(path: string): CurrentKind | undefined {
  for (const [root, kind] of KIND_OF_ROOT) if (path === root || path.startsWith(`${root}/`)) return kind;
}

export function adoptedVersion(node: JsonObject): number | undefined {
  const marker = node.adopted;
  if (isObject(marker) && Object.keys(marker).length === 1 && typeof marker.version === 'number'
    && Number.isSafeInteger(marker.version) && marker.version > 0) return marker.version;
}

export const legacyMotionRoot = (version: number): string => `outputs/v${version}/idle`;
const isLegacyMotionRoot = (path: string): boolean => /^outputs\/v[1-9]\d*\/idle$/.test(path);

export const CURRENT_RIG_MODEL = 'outputs/rig/check/build/skeleton.model.json';
export const CURRENT_MOTION_FRAMES = 'outputs/motion/frames.json';
const RIG_MODEL_RELATIVE = 'check/build/skeleton.model.json';

/** Historical rig product names compared across output roots, including any declared atlas pages. */
export function rigModelAtlasRelatives(dir: string, model: FileBinding | undefined): string[] {
  const paths = new Set([RIG_MODEL_RELATIVE, 'check/build/skeleton.atlas']);
  const file = model && regularProjectFile(dir, model.path);
  if (file) {
    try {
      const bytes = readFileSync(file);
      const compiled = sha256(bytes) === model.sha256 ? JSON.parse(bytes.toString('utf8')) as Json : undefined;
      if (isObject(compiled)) {
        for (const page of asArray(compiled.pages).filter(isObject)) {
          if (literal(page.name)) paths.add(`check/build/${page.name}`);
        }
      }
    } catch { /* The producer's recorded model and atlas hashes still apply. */ }
  }
  return [...paths];
}

export function motionSetHash(files: readonly FileBinding[], root: string): string {
  return outputSetHash(files.map(file => ({ path: `${outputRoot('motion')}${file.path.slice(root.length)}`, sha256: file.sha256 })));
}

/** The hash a `built_from` path has now: a file's sha256, or an output root's output-set hash; undefined when absent. */
export function currentHash(dir: string, path: string): string | undefined {
  try {
    if (!existsSync(join(dir, path))) return undefined;
    if (KIND_OF_ROOT.has(path) && lstatSync(join(dir, path)).isDirectory()) return outputSetHash(treeFiles(dir, path));
    if (isLegacyMotionRoot(path)) {
      if (realpathSync(join(dir, path)) !== join(realpathSync(dir), path) || !lstatSync(join(dir, path)).isDirectory()) return undefined;
      return motionSetHash(treeFiles(dir, path), path);
    }
    if (!lstatSync(join(dir, path)).isFile()) return undefined;
    return sha256(readFileSync(join(dir, path)));
  } catch { return undefined; }
}

export function hashStaleWhy(dir: string, binding: JsonObject): string | undefined {
  const now = currentHash(dir, String(binding.path));
  if (now === binding.sha256) return undefined;
  return `${String(binding.path)} ${now === undefined ? 'is missing' : `now hashes ${now.slice(0, 12)}, recorded ${String(binding.sha256).slice(0, 12)}`}`;
}

export function regularProjectFile(dir: string, rel: string): string | undefined {
  if (!literal(rel)) return undefined;
  try {
    const file = join(dir, rel);
    if (realpathSync(file) !== join(realpathSync(dir), rel) || !lstatSync(file).isFile()) return undefined;
    return file;
  } catch { return undefined; }
}

export function readBoundFileBytes(dir: string, path: string, digest: Json | undefined): Buffer | undefined {
  try {
    const file = regularProjectFile(dir, path);
    if (!file) return;
    const bytes = readFileSync(file);
    if (sha256(bytes) === digest) return bytes;
  } catch { return undefined; }
}
