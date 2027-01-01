import { expect } from 'bun:test';
import { cpSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { EXAMPLE_NOW } from '../scripts/example-time.ts';
import { treeFiles } from '../src/current.ts';
import { recordCommand } from '../src/record.ts';
import { readTemplate, TEMPLATES_DIR, type JsonObject } from '../src/templates.ts';
import { tempDir, treeDigest } from './helpers.ts';

export const PARTS = 'outputs/parts';
export const NEXT = `${PARTS}.next`;
export const CHECK = 'check/parts-check.json';
export const ASSEMBLY_CONFIG = 'specs/rig/assemble.json';

export function json(path: string): JsonObject {
  return JSON.parse(readFileSync(path, 'utf8')) as JsonObject;
}

export function project(): string {
  const dir = join(tempDir('record-replacement-'), 'project');
  cpSync(join(TEMPLATES_DIR, 'example-current'), dir, { recursive: true });
  return dir;
}

export function record(dir: string, receipt: string, now = EXAMPLE_NOW) {
  return recordCommand(['parts', dir, '--from', NEXT, '--replacement-record', receipt, '--json'], now);
}

export function unchangedOnRefusal(dir: string, receipt: string, code: string, message?: string): void {
  const file = join(dir, 'project.json');
  const before = readFileSync(file);
  const outputs = treeDigest(join(dir, 'outputs'));
  expect(() => record(dir, receipt, EXAMPLE_NOW)).toThrow(expect.objectContaining({ code,
    ...(message ? { message: expect.stringContaining(message) } : {}),
  }));
  expect(readFileSync(file)).toEqual(before);
  expect(treeDigest(join(dir, 'outputs'))).toEqual(outputs);
}

export const ADOPTED_PARTS = 'outputs/v6/out';
export const NUMBERED_SIBLINGS = ['rig/rig.json', 'check/build/skeleton.model.json'];

export function adoptedProject(): string {
  const dir = tempDir('record-adopted-replacement-');
  const source = join(dir, ADOPTED_PARTS);
  cpSync(join(TEMPLATES_DIR, 'example-draft/input'), source, { recursive: true });
  for (const path of NUMBERED_SIBLINGS) {
    mkdirSync(dirname(join(source, path)), { recursive: true });
    writeFileSync(join(source, path), '{"fixture":"numbered rig output"}\n');
  }
  const record = readTemplate('project.json');
  record.versions = [{ n: 6, kind: 'rig', at: new Date(EXAMPLE_NOW - 1_000).toISOString(),
    built_by: 'synthetic-builder', built_with: { '@rig-c/parts': '2.68.0' }, outputs: treeFiles(dir, ADOPTED_PARTS),
  }];
  writeFileSync(join(dir, 'project.json'), JSON.stringify(record));
  expect(recordCommand(['parts', dir, '--adopt'], EXAMPLE_NOW).exit).toBe(0);
  return dir;
}
