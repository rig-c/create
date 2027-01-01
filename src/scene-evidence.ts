import { createHash } from 'node:crypto';
import { readFileSync } from './check-reads.ts';
import { parseEvidenceJson } from './evidence-json.ts';
import { isObject, pathShape, sceneFail } from './scene-shape.ts';
import type { JsonObject } from './templates.ts';

export const sceneHash = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');

/** Both scene and choice readers use the same literal-file resolver and snapshot checks. */
export function bindSceneReader(literalFile: (dir: string, path: string) => string) {
  function sceneBytes(dir: string, path: string, code: string, snapshots?: Map<string, Buffer>): Buffer {
    try {
      if (!pathShape(path)) throw Error('a literal project-relative path is required');
      const bytes = readFileSync(literalFile(dir, path));
      const previous = snapshots?.get(path);
      if (previous && !previous.equals(bytes)) throw Error('source changed during validation');
      snapshots?.set(path, bytes);
      return bytes;
    } catch (error) {
      return sceneFail(code, typeof path === 'string' ? path : 'scene', error instanceof Error ? error.message : String(error));
    }
  }

  function boundBytes(dir: string, binding: JsonObject, code: string, snapshots?: Map<string, Buffer>): Buffer {
    if (typeof binding.path !== 'string') sceneFail(code, 'scene', 'a literal project-relative path is required');
    const bytes = sceneBytes(dir, binding.path, code, snapshots);
    const actual = sceneHash(bytes);
    if (actual !== binding.sha256) {
      const recorded = typeof binding.sha256 === 'string' ? binding.sha256 : 'invalid';
      sceneFail(code, binding.path, `raw bytes differ from the recorded sha256 (sha256 ${actual}, recorded ${recorded})`);
    }
    return bytes;
  }
  return { sceneBytes, boundBytes };
}

export function sceneJson(bytes: Buffer, path: string, code = 'SCENE_MALFORMED'): JsonObject {
  try {
    const value = parseEvidenceJson(bytes);
    if (isObject(value)) return value;
  } catch { /* Report malformed evidence under the scene code. */ }
  return sceneFail(code, path, 'expected a UTF-8 JSON object with unique keys and finite numbers');
}
