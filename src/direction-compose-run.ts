import { isDeepStrictEqual as equal } from 'node:util';
import type { Json, JsonObject } from './templates.ts';

export type ComposeBounds = [number, number, number, number];
export interface ComposeRunPlacement {
  canvas_clip: true;
  bounds: ComposeBounds;
  clipped_bounds: ComposeBounds;
}
interface RunFile { path: string; sha256: string }
export interface ComposeRun {
  spec: 'rig-compose-run/1';
  parts_version?: string;
  scene: RunFile;
  characters: { id: string; build: string; files: RunFile[]; placement?: ComposeRunPlacement }[];
  plate: RunFile | null;
  plates: { name: string; path: string; sha256: string }[];
  output_profile?: 'no-extremes';
}
const text = (v: unknown): v is string => typeof v === 'string' && v.trim().length > 0;
const filePath = (v: unknown): v is string => text(v) && !v.includes('\0') && Buffer.from(v).toString('utf8') === v;
export const relativePath = (v: unknown): v is string => filePath(v) && !v.startsWith('/') && !v.includes('\\') && !/^[A-Za-z]:/.test(v) && v.split('/').every(p => p !== '' && p !== '.' && p !== '..');
export const composeBounds = (v: unknown): v is ComposeBounds => Array.isArray(v) && v.length === 4
  && [0, 1, 2, 3].every(i => Object.hasOwn(v, i) && Number.isFinite(v[i]));
const mandatoryRigFiles = ['parts.json', 'rig/rig.json', 'rig/motion.json'];
const rigFile = (path: string): boolean => mandatoryRigFiles.includes(path) || path.startsWith('rig/images/');

// The direction and scene entry points already depend on composed direction.
// Receive their readers at call time so run verification stays independent.
interface RunChecks {
  closed: (v: unknown, required: string[], optional?: string[]) => v is JsonObject;
  hex: (v: unknown) => v is string;
  isObject: (v: Json | undefined) => v is JsonObject;
  objects: (v: Json | undefined) => JsonObject[];
  directionFail: (code: string, path: string, why: string) => never;
}

export function readComposeRun(
  { closed, hex, isObject, objects, directionFail, directionJson }: RunChecks & {
    directionJson: (bytes: Uint8Array, path: string) => JsonObject;
  },
  bytes: Buffer, path: string, scene?: JsonObject, allowedOutputProfile?: 'no-extremes',
): ComposeRun {
  const runFile = (v: unknown): boolean => closed(v, ['path', 'sha256']) && filePath(v.path) && hex(v.sha256);
  const runPlacement = (v: unknown): v is ComposeRunPlacement => isObject(v as JsonObject)
    && equal(Object.keys(v as JsonObject), ['canvas_clip', 'bounds', 'clipped_bounds'])
    && (v as JsonObject).canvas_clip === true && composeBounds((v as JsonObject).bounds) && composeBounds((v as JsonObject).clipped_bounds);
  const bad = (): never => directionFail('DIRECTION_COMPOSE_RUN', path,
    'retain the closed Parts rig-compose-run/1 record with scene, characters, plate and plates, and any nonempty parts_version immediately after spec; compose again');
  let run: JsonObject;
  try { run = directionJson(bytes, path); } catch { return bad(); }
  const keys = Object.keys(run);
  const optional = allowedOutputProfile ? ['parts_version', 'output_profile'] : ['parts_version'];
  if (!closed(run, ['spec', 'scene', 'characters', 'plate', 'plates'], optional)
    || ('parts_version' in run && (!text(run.parts_version) || keys[keys.indexOf('spec') + 1] !== 'parts_version'))
    || ('output_profile' in run && run.output_profile !== allowedOutputProfile) || run.spec !== 'rig-compose-run/1'
    || !runFile(run.scene) || !(run.plate === null || runFile(run.plate)) || !Array.isArray(run.characters) || !Array.isArray(run.plates)) return bad();
  const characters = objects(run.characters); const plates = objects(run.plates);
  if (characters.length !== run.characters.length || characters.length === 0 || new Set(characters.map(c => c.id)).size !== characters.length
    || plates.length !== run.plates.length || new Set(plates.map(p => p.name)).size !== plates.length) return bad();
  const sceneCharacters = scene && Array.isArray(scene.characters) ? objects(scene.characters) : null;
  for (const c of characters) {
    if (!closed(c, ['id', 'build', 'files'], ['placement']) || !text(c.id) || !filePath(c.build) || !Array.isArray(c.files)
      || ('placement' in c && (!equal(Object.keys(c), ['id', 'build', 'files', 'placement']) || !runPlacement(c.placement)))) return bad();
    if (sceneCharacters) {
      const sc = sceneCharacters.find(row => row.id === c.id) ?? (characters.length === 1 && sceneCharacters.length === 1 ? sceneCharacters[0] : undefined);
      if (sc && (!('canvas_clip' in sc) || sc.canvas_clip === true) && (sc.canvas_clip === true) !== ('placement' in c)) return bad();
    }
    const files = objects(c.files);
    if (files.length !== c.files.length || new Set(files.map(f => f.path)).size !== files.length
      || files.some(f => !runFile(f) || !relativePath(f.path) || !(f.path === 'check/check.json' || rigFile(f.path)))
      || !files.some(f => f.path === 'check/check.json')) return bad();
  }
  if (plates.some(p => !closed(p, ['name', 'path', 'sha256']) || !text(p.name) || !filePath(p.path) || !hex(p.sha256))) return bad();
  return run as unknown as ComposeRun;
}

/** Compare a list of character bindings; the @3 authoring contract currently supplies one. */
export function composeRunMatchesAcceptedRig(
  { isObject, hex, objects, directionFail, directionHash, sceneBytes }: Omit<RunChecks, 'closed'> & {
    directionHash: (bytes: Uint8Array) => string;
    sceneBytes: (dir: string, path: string, code: string, snapshots?: Map<string, Buffer>) => Buffer;
  },
  dir: string, run: ComposeRun, characters: readonly { id: string; build: string; rig: JsonObject }[], path: string, snapshots?: Map<string, Buffer>,
): void {
  const bad = (where: string): never => directionFail('DIRECTION_COMPOSE_RUN_RIG', where, 'compose must bind the mandatory rig files and every consumed image to matching accepted frozen outputs and sealed package hashes; restore that build and compose again');
  if (run.characters.length !== characters.length || new Set(characters.map(c => c.id)).size !== characters.length) bad(`${path}.characters`);
  for (const c of characters) {
    const consumed = run.characters.find(row => row.id === c.id);
    if (!consumed || consumed.build !== c.build) return bad(`${path}.characters[${c.id}]`);
    const pkg = c.rig.review_package;
    const where = `versions[v${String(c.rig.n)}].review_package`;
    if (!isObject(pkg) || !relativePath(pkg.from) || !Array.isArray(pkg.files) || !Array.isArray(c.rig.outputs)) return bad(where);
    const root = `${pkg.from}/`;
    const recorded = objects(c.rig.outputs).filter(row => typeof row.path === 'string' && row.path.startsWith(root) && rigFile(row.path.slice(root.length)));
    const expected = recorded.map(row => ({ path: String(row.path).slice(root.length), sha256: row.sha256 }));
    const sealed = objects(pkg.files).filter(row => typeof row.path === 'string' && row.path.startsWith('out/') && rigFile(row.path.slice(4)))
      .map(row => ({ path: String(row.path).slice(4), sha256: row.sha256 }));
    const actual = consumed.files.filter(row => rigFile(row.path));
    const sorted = <T extends { path: string }>(rows: T[]): T[] => [...rows].sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
    // Parts records only distinct default-skin images it consumed, not directory extras.
    if (!mandatoryRigFiles.every(name => expected.some(row => row.path === name))
      || new Set(expected.map(row => row.path)).size !== expected.length || expected.some(row => !relativePath(row.path) || !hex(row.sha256))
      || !equal(sorted(expected), sorted(sealed))
      || !equal(sorted(expected.filter(row => mandatoryRigFiles.includes(row.path))), sorted(actual.filter(row => mandatoryRigFiles.includes(row.path))))
      || actual.some(row => !expected.some(file => file.path === row.path && file.sha256 === row.sha256))) return bad(where);
    for (const row of recorded) {
      const bytes = sceneBytes(dir, String(row.path), 'DIRECTION_COMPOSE_RUN_RIG', snapshots);
      if (directionHash(bytes) !== row.sha256) bad(String(row.path));
    }
  }
}

export function validateComposeRunInputs(
  { objects, directionFail }: Pick<RunChecks, 'objects' | 'directionFail'>,
  run: ComposeRun, scene: JsonObject, sceneSha256: string, registered: JsonObject[], path: string,
): void {
  if (run.scene.sha256 !== sceneSha256) {
    directionFail('DIRECTION_COMPOSE_RUN_SCENE', `${path}.scene`,
      `${run.scene.path} sha256 ${sceneSha256} differs from ${run.scene.sha256} recorded by compose; compose again from the exact retained scene bytes`);
  }
  const plates = objects(scene.plates);
  if (!Array.isArray(scene.plates) || scene.plates.length !== plates.length || plates.some(p => !text(p.name) || !filePath(p.image))) {
    return directionFail('DIRECTION_COMPOSE_RUN_PLATE', `${path}.plates`, 'retain a name and image path for every scene plate');
  }
  const expected = plates.map(p => ({ name: p.name as string, path: p.image, sha256: registered.find(row => row.path === p.image)?.sha256 }));
  const sorted = <T extends { name: string }>(rows: T[]): T[] => [...rows].sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
  if (!equal(sorted(run.plates), sorted(expected)) || run.plate !== null && !registered.some(row => row.path === run.plate!.path && row.sha256 === run.plate!.sha256)) {
    directionFail('DIRECTION_COMPOSE_RUN_PLATE', `${path}.plates`, 'every consumed named or legacy plate must bind the registered plate path and sha256; compose again');
  }
}
