import { decodePng, encodePng } from '@rig-c/core/plate';
import { expect } from 'bun:test';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { checkProject } from '../src/check.ts';
import { sha256 } from '../src/current.ts';
import { nextCommand, type NextReport } from '../src/next.ts';
import { handoff } from '../src/review-handoff.ts';
import { treeDigest } from './helpers.ts';
import { NEXT, PARTS } from './record-replacement-fixtures.ts';

export const LAYER = 'derived/layers/lantern.png';
export const STALE_PARTS = { code: 'OUTPUT_STALE', path: 'current.parts' };

export function expectPartsFresh(dir: string, now: number): void {
  const report = checkProject(dir, undefined, { now, readOnly: true });
  expect(report.refusals).toEqual([]);
  expect(report.warnings).not.toContainEqual(expect.objectContaining(STALE_PARTS));
}

export function editSourceLayer(dir: string): void {
  const file = join(dir, LAYER);
  const before = readFileSync(file);
  const { width, height, data } = decodePng(before);
  const alpha = data.findIndex((value, index) => index % 4 === 3 && value === 255);
  expect(alpha).toBeGreaterThanOrEqual(3);
  data[alpha - 3] = data[alpha - 3]! ^ 1;
  const edited = Buffer.from(encodePng(width, height, data));
  expect(sha256(edited)).not.toBe(sha256(before));
  writeFileSync(file, edited);
}

export function expectReplacementStaleAfterLayerEdit(dir: string, now: number, commands: string[]): void {
  expectPartsFresh(dir, now);
  const file = join(dir, 'project.json');
  const before = readFileSync(file);
  const outputs = treeDigest(join(dir, PARTS));
  editSourceLayer(dir);
  expect(() => handoff(dir, null, now)).toThrow(expect.objectContaining({ code: 'OUTPUT_STALE' }));
  const stale = expect.objectContaining({ ...STALE_PARTS, message: expect.stringContaining(LAYER) });
  const report = checkProject(dir, undefined, { now, readOnly: true });
  expect(report.refusals).toEqual([]);
  expect(report.warnings).toContainEqual(stale);

  const result = nextCommand([dir, '--json'], now);
  expect(result.exit).toBe(0);
  const next = JSON.parse(result.stdout) as NextReport;
  expect(next.refusals).toEqual([]);
  expect(next.warnings).toContainEqual(stale);
  expect(next.moves[0]).toMatchObject({ field: 'current.parts', awaits: 'current.parts', command: null });
  const act = next.moves[0]!.act;
  const replay = /\bre-assemble\b[\s\S]*\bre-apply\b([\s\S]*)/i.exec(act);
  expect(replay).not.toBeNull();
  const producers = Array.from((replay?.[1] ?? '').matchAll(/\brig-parts (?:replace-parts|depth-apply)\b/g), match => match[0]);
  expect(producers).toEqual(commands);
  expect(act).toContain(`use the replacement_record path in ${NEXT}/rig/parts.json, resolved from ${NEXT}/rig and passed relative to the project`);
  if (commands.includes('rig-parts depth-apply')) {
    expect(act).toContain('depth-apply --source-sha256 <current Parts tree digest>');
    expect(act).toContain('use replacementTreeDigest from @rig-c/parts/replace-parts on the newly recorded outputs/parts/rig, without result mode');
    expect(act).toContain('stage the produced bundle’s set directory');
  } else {
    expect(act).not.toContain('--source-sha256');
  }
  expect(next.moves.some(move => move.command?.startsWith('rig-create handoff '))).toBe(false);
  expect(readFileSync(file)).toEqual(before);
  expect(treeDigest(join(dir, PARTS))).toEqual(outputs);
}
