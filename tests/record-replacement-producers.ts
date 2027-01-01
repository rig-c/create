import { decodePng, encodePng } from '@rig-c/core/plate';
import { expect } from 'bun:test';
import { cpSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { EXAMPLE_NOW, EXAMPLE_SOURCE_DATE_EPOCH } from '../scripts/example-time.ts';
import { sha256 } from '../src/current.ts';
import { recordCommand } from '../src/record.ts';
import { partsReplacementApi } from '../src/record-replacement.ts';
import type { JsonObject } from '../src/templates.ts';
import { json, NEXT, PARTS, project } from './record-replacement-fixtures.ts';

const load = createRequire(import.meta.url);
export const DEPTH_CONFIG = 'specs/rig/depth-replacement-test.json';
const DEPTH_PART = 'lantern';

export function runParts(dir: string, args: string[]): void {
  const proc = Bun.spawnSync([process.execPath, load.resolve('@rig-c/parts/cli.ts'), ...args], {
    cwd: dir, env: { ...process.env, SOURCE_DATE_EPOCH: EXAMPLE_SOURCE_DATE_EPOCH }, stdout: 'pipe', stderr: 'pipe',
  });
  if (proc.exitCode !== 0) throw new Error(`rig-parts ${args[0]} exited ${proc.exitCode}\n${proc.stdout}\n${proc.stderr}`);
}

/** #1635's documented edit request, using the current example's synthetic lantern crop. */
export function stageReplacement(dir: string, channel: number, source = `${PARTS}/rig`) {
  const api = partsReplacementApi();
  const manifest = json(join(dir, source, 'parts.json')) as {
    rig_size: [number, number]; parts: { name: string; x: number; y: number; w: number; h: number }[];
  };
  const part = manifest.parts.find(part => part.name === 'lantern')!;
  const original = readFileSync(join(dir, source, 'parts/lantern.png'));
  const { width, height, data } = decodePng(original);
  data[channel] = (data[channel]! + 1) % 256;
  const edited = Buffer.from(encodePng(width, height, data));
  const edits = 'derived/replacement-edit';
  mkdirSync(join(dir, edits), { recursive: true });
  writeFileSync(join(dir, edits, 'lantern.png'), edited);
  writeFileSync(join(dir, edits, 'edits.json'), JSON.stringify({
    rig_size: manifest.rig_size, dir: '.', edits: [{ box: [part.x, part.y, part.w, part.h], receipt: {
      part: part.name, file: 'lantern.png', sha256: sha256(edited), from_sha256: sha256(original), editor: 'synthetic-editor',
    } }],
  }));
  const sourceDigest = api.replacementTreeDigest(join(dir, source));
  runParts(dir, ['replace-parts', '--parts', source, '--edits', `${edits}/edits.json`, '--out', `${NEXT}/rig`, '--source-sha256', sourceDigest]);
  runParts(dir, ['check-parts', '--parts', `${NEXT}/rig`, '--out', `${NEXT}/check`]);
  const pointer = json(join(dir, NEXT, 'rig/parts.json')).replacement_record;
  if (typeof pointer !== 'string') throw new Error('Parts did not write a replacement_record pointer');
  const receipt = `${NEXT}/rig/${pointer}`;
  const bytes = readFileSync(join(dir, receipt));
  const parsed = api.readReplacementRecord(bytes);
  expect(parsed.source_sha256).toBe(sourceDigest);
  expect(parsed.result_sha256).toBe(api.replacementTreeDigest(join(dir, NEXT, 'rig'), { result: true }));
  return { receipt, bytes, parsed };
}

export function depthProject(dir = project(), additionalConfig: JsonObject = {}): string {
  // Parts binds the turn configuration at assembly. Use the same config
  // for assembly and depth-apply so the source stamp remains valid.
  writeFileSync(join(dir, DEPTH_CONFIG), JSON.stringify({ ...json(join(dir, 'specs/rig/config.json')),
    turn: { body: { bone: 'body', pivot: 15, roles: { [DEPTH_PART]: 'surface' } } },
    ...additionalConfig,
  }));
  runParts(dir, ['assemble', '--source', 'inputs/painting.png', '--full', 'derived/layers',
    '--config', DEPTH_CONFIG, '--out', NEXT]);
  runParts(dir, ['check-parts', '--parts', `${NEXT}/rig`, '--out', `${NEXT}/check`]);
  expect(recordCommand(['parts', dir, '--from', NEXT, '--config', DEPTH_CONFIG], EXAMPLE_NOW - 1_000).exit).toBe(0);
  return dir;
}

export function stageDepthReplacement(dir: string, source = `${PARTS}/rig`, relief = 2) {
  const { readReplacementRecord, replacementTreeDigest } = partsReplacementApi();
  const part = DEPTH_PART;
  const input = `derived/depth-replacement-${relief}`;
  const bundle = `${input}/bundle`;
  const map = `${input}/${part}.json`;
  const recipe = `${input}/recipe.json`;
  const manifest = json(join(dir, source, 'parts.json'));
  const { w, h } = (manifest.parts as { name: string; w: number; h: number }[]).find(row => row.name === part)!;
  const put = (path: string, data: object) => writeFileSync(join(dir, path), JSON.stringify(data));
  mkdirSync(join(dir, input), { recursive: true });
  put(recipe, { spec: 'rig-parts-depth/1', prepare: { longSide: 64, paddingFraction: 0, padding: 0 },
    groups: { body: { near: 'white', zScale: 30, pivot: 15 } },
    parts: { [part]: { map: `${part}.json`, source: 'depth', frame: 'part', group: 'body', median: 15, relief } }, clear: [] });
  put(map, { spec: 'rig-parts-map/1', width: w, height: h, channels: 1,
    data: Array.from({ length: w * h }, (_, i) => i / (w * h)) });
  runParts(dir, ['depth-prepare', '--parts', source, '--config', recipe, '--out', `${input}/prepared`]);
  runParts(dir, ['depth-bind', '--map', map, '--input', `${input}/prepared/${part}.png`, '--part', part]);
  runParts(dir, ['depth-apply', '--parts', source, '--manifest', `${input}/prepared/manifest.json`, '--config', recipe,
    '--rig-config', DEPTH_CONFIG, '--out', bundle, '--source-sha256', replacementTreeDigest(join(dir, source))]);
  cpSync(join(dir, bundle, 'set'), join(dir, NEXT, 'rig'), { recursive: true });
  runParts(dir, ['check-parts', '--parts', `${NEXT}/rig`, '--out', `${NEXT}/check`]);
  const pointer = json(join(dir, NEXT, 'rig/parts.json')).replacement_record;
  if (typeof pointer !== 'string') throw new Error('Parts did not write a depth replacement_record pointer');
  const receipt = `${NEXT}/rig/${pointer}`;
  const parsed = readReplacementRecord(readFileSync(join(dir, receipt)));
  expect(parsed.change).toBe('depth');
  expect(parsed.rederived).toEqual(['parts.json', `parts/${part}_depth.png`]);
  expect(parsed.source_sha256).toBe(replacementTreeDigest(join(dir, source)));
  expect(parsed.result_sha256).toBe(replacementTreeDigest(join(dir, NEXT, 'rig'), { result: true }));
  return { receipt, parsed };
}
