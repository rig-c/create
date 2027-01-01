import { decodePng, encodePng } from '@rig-c/core/plate';
import { expect } from 'bun:test';
import { cpSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { EXAMPLE_NOW } from '../scripts/example-time.ts';
import { checkProject } from '../src/check.ts';
import { treeFiles } from '../src/current.ts';
import { partsReplacementApi } from '../src/record-replacement.ts';
import type { JsonObject } from '../src/templates.ts';
import { json, NEXT, PARTS, record, unchangedOnRefusal } from './record-replacement-fixtures.ts';
import { depthProject, stageDepthReplacement, stageReplacement } from './record-replacement-producers.ts';

export function expectDepthOverColour(): void {
  const dir = depthProject();
  const { receipt: colourReceipt, bytes: colourBytes } = stageReplacement(dir, 0);
  expect(record(dir, colourReceipt).exit).toBe(0);
  const saved = json(join(dir, 'project.json'));
  const current = saved.current as JsonObject;
  const colour = treeFiles(dir, `${PARTS}/rig`).filter(file => file.path.endsWith('.png'));
  const colourPaths = new Set(colour.map(file => file.path));
  const { receipt, parsed } = stageDepthReplacement(dir);
  const now = EXAMPLE_NOW + 1_000;
  expect(record(dir, receipt, now).exit).toBe(0);
  const after = json(join(dir, 'project.json'));
  const parts = (after.current as JsonObject).parts as JsonObject;
  expect(parts.replacement).toMatchObject({
    change: 'depth', previous: current.parts, source_sha256: parsed.source_sha256, result_sha256: parsed.result_sha256,
  });
  expect(after).toEqual({ ...saved, current: { ...current, parts } });
  expect(treeFiles(dir, `${PARTS}/rig`).filter(file => colourPaths.has(file.path))).toEqual(colour);
  expect(readFileSync(join(dir, `${PARTS}${colourReceipt.slice(NEXT.length)}`))).toEqual(colourBytes);
  const checked = checkProject(dir, undefined, { now, readOnly: true });
  expect(checked.refusals).toEqual([]);
  expect(checked.warnings.filter(finding => finding.code === 'OUTPUT_STALE').map(finding => finding.path).sort())
    .toEqual(['current.direction', 'current.motion', 'current.rig']);
}

export function expectDepthSourceMismatch(): void {
  const dir = depthProject();
  const earlier = 'derived/earlier-parts';
  cpSync(join(dir, PARTS, 'rig'), join(dir, earlier), { recursive: true });
  expect(record(dir, stageReplacement(dir, 0).receipt).exit).toBe(0);
  const { receipt } = stageDepthReplacement(dir, earlier);
  unchangedOnRefusal(dir, receipt, 'RECORD_REPLACEMENT_SOURCE_MISMATCH', 'source_sha256');
}

export function expectDepthColourMismatch(): void {
  const dir = depthProject();
  const { receipt, parsed } = stageDepthReplacement(dir);
  const { readReplacementRecord, replacementTreeDigest } = partsReplacementApi();
  const staged = join(dir, NEXT, 'rig');
  const colour = 'parts/lantern.png';
  const file = join(staged, colour);
  const { width, height, data } = decodePng(readFileSync(file));
  const opaque = data.findIndex((value, index) => index % 4 === 3 && value === 255);
  expect(opaque).toBeGreaterThanOrEqual(3);
  data[opaque - 3] = data[opaque - 3]! ^ 1;
  writeFileSync(file, encodePng(width, height, data));

  // Repair the generic hash and path claims so only the producer's depth delta can reject the edit.
  const resultSha = replacementTreeDigest(staged, { result: true });
  expect(resultSha).not.toBe(parsed.result_sha256);
  expect(parsed.copied).toContain(colour);
  const tampered = { ...parsed, result_sha256: resultSha,
    copied: parsed.copied.filter(path => path !== colour), rederived: [...parsed.rederived, colour].sort(),
  };
  const bytes = Buffer.from(JSON.stringify(tampered));
  expect(readReplacementRecord(bytes)).toEqual(tampered);
  writeFileSync(join(dir, receipt), bytes);
  expect(replacementTreeDigest(staged, { result: true })).toBe(resultSha);
  unchangedOnRefusal(dir, receipt, 'RECORD_REPLACEMENT_RESULT_MISMATCH', `DEPTH_RECORD_DELTA: ${colour}`);
}
