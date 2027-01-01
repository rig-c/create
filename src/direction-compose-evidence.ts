import { join } from 'node:path';
import { isDeepStrictEqual as equal } from 'node:util';
import { lstatSync, readdirSync } from './check-reads.ts';
import { relativePath } from './direction-compose-run.ts';
import { parseEvidenceJson } from './evidence-json.ts';
import type { Json, JsonObject } from './templates.ts';

type Fail = (code: string, path: string, why: string) => never;
type InventoryChecks = {
  directionFail: Fail;
  sceneBinding: (value: unknown) => value is JsonObject;
  objects: (value: Json | undefined) => JsonObject[];
};

export const composeRoot = (n: number): string => `outputs/v${n}/compose`;
export const composeScenePath = (n: number): string => `evidence/compose-src/v${n}/scene.json`;

export function composeObject(bytes: Uint8Array): JsonObject {
  const value = parseEvidenceJson(bytes);
  if (value === null || typeof value !== 'object' || Array.isArray(value)) throw Error('JSON object required');
  return value;
}

function postNumber(out: Json | undefined): number | undefined {
  const match = typeof out === 'string' && /^outputs\/v([1-9][0-9]*)\/compose$/.exec(out);
  if (!match) return;
  const n = Number(match[1]);
  return Number.isSafeInteger(n) ? n : undefined;
}

export function inventoryRows({ directionFail, sceneBinding, objects }: InventoryChecks, project: JsonObject, doc: JsonObject): JsonObject[] {
  const out = (doc.compose as JsonObject | undefined)?.out;
  const n = postNumber(out);
  if (typeof out !== 'string' || n === undefined) {
    return directionFail('DIRECTION_COMPOSE_INVENTORY', 'direction.compose.out', 'use outputs/v<N>/compose for this post');
  }
  const versions = objects(project.versions).filter(v => v.n === n && v.kind === 'post');
  const outputs = versions[0]?.outputs;
  const files = objects(outputs);
  const rows = files.filter(row => typeof row.path === 'string' && row.path.startsWith(`${out}/`));
  if (versions.length !== 1 || !Array.isArray(outputs) || files.length !== outputs.length || !rows.length
    || rows.some(row => !sceneBinding(row) || !relativePath(row.path))
    || new Set(rows.map(row => row.path)).size !== rows.length) {
    directionFail('DIRECTION_COMPOSE_INVENTORY', out, 'retain the post compose inventory in versions[].outputs');
  }
  return rows;
}

function diskInventory(dir: string, out: string, fail: Fail): string[] {
  const disk: string[] = [];
  const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
  const walk = (path: string): void => {
    const stat = lstatSync(join(dir, path));
    if (stat.isDirectory()) {
      const names = readdirSync(join(dir, path), { encoding: 'buffer' }).map(name => decoder.decode(name));
      for (const name of names.sort()) walk(`${path}/${name}`);
    } else if (stat.isFile()) disk.push(path);
    else fail('DIRECTION_COMPOSE_INVENTORY', path, 'frozen compose inventory requires regular files and real directories');
  };
  try {
    // lstat of the compose directory alone would follow links in its parents.
    const segments = out.split('/');
    for (let i = 1; i < segments.length; i++) {
      if (!lstatSync(join(dir, ...segments.slice(0, i))).isDirectory()) throw Error('expected real directories');
    }
    walk(out);
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'DIRECTION_COMPOSE_INVENTORY') throw error;
    fail('DIRECTION_COMPOSE_INVENTORY', out, 'restore the readable frozen compose tree');
  }
  return disk.sort();
}

type EvidenceChecks = InventoryChecks & {
  sceneBytes: (dir: string, path: string, code: string, snapshots?: Map<string, Buffer>) => Buffer;
  directionHash: (bytes: Uint8Array) => string;
};

/** Bind each document to this post and check the entire inventory before interpreting any bytes. */
export function readComposeEvidence(checks: EvidenceChecks, dir: string, project: JsonObject, doc: JsonObject,
  snapshots?: Map<string, Buffer>, pendingInventory?: JsonObject[]) {
  const { directionFail, directionHash, sceneBinding, sceneBytes } = checks;
  const compose = doc.compose as JsonObject;
  const n = postNumber(compose.out);
  if (n === undefined) return directionFail('DIRECTION_COMPOSE_SCHEMA', 'direction.compose.out', 'use outputs/v<N>/compose for this post');
  const out = composeRoot(n);
  const paths = { scene: composeScenePath(n), report: `${out}/scene.json`, check: `${out}/check/check.json`, run: `${out}/compose-run.json` };
  for (const [key, path] of Object.entries(paths)) {
    if ((compose[key] as JsonObject).path !== path) directionFail('DIRECTION_COMPOSE_SCHEMA', `direction.compose.${key}`, 'use the immutable post compose path');
  }
  const modelPath = `${out}/check/build/skeleton.model.json`;
  if ((doc.model as JsonObject).path !== modelPath) directionFail('DIRECTION_COMPOSE_SCHEMA', 'direction.model.path', 'bind the frozen composed model');
  const rows = pendingInventory ?? inventoryRows(checks, project, doc);
  const disk = diskInventory(dir, out, directionFail);
  if (rows.some(row => !sceneBinding(row)) || !equal(disk, rows.map(row => row.path).sort())) {
    directionFail('DIRECTION_COMPOSE_INVENTORY', out, 'restore the exact frozen compose file inventory');
  }
  const bound = (binding: JsonObject): Buffer => {
    const path = binding.path as string;
    const bytes = sceneBytes(dir, path, 'DIRECTION_COMPOSE_FILE', snapshots);
    if (directionHash(bytes) !== binding.sha256) directionFail('DIRECTION_COMPOSE_HASH', path, 'restore the exact frozen compose bytes');
    return bytes;
  };
  for (const row of rows) bound(row);
  for (const binding of [compose.report, compose.check, compose.run, doc.model] as JsonObject[]) {
    if (!rows.some(row => equal(row, binding))) directionFail('DIRECTION_COMPOSE_INVENTORY', binding.path as string, 'bind every compose output in the post inventory');
  }
  const json = (binding: Json): JsonObject => {
    const bytes = bound(binding as JsonObject);
    try { return composeObject(bytes); }
    catch { return directionFail('DIRECTION_SCHEMA', (binding as JsonObject).path as string, 'JSON object required'); }
  };
  return {
    n, paths, scene: json(compose.scene), report: json(compose.report), check: json(compose.check), model: json(doc.model),
    readRunBytes: () => bound(compose.run as JsonObject),
  };
}
