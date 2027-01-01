import { cpSync } from 'node:fs';
import { join } from 'node:path';
import { PROJECT_STAGE_ORDER } from '../src/stages.ts';
import type { JsonObject } from '../src/templates.ts';
import { arr, copyLegacyCurrentExample, obj } from './fixtures.ts';
import { tempDir } from './helpers.ts';

export function copyPostProject(legacy = false): string {
  const dir = join(tempDir(), 'project');
  if (legacy) copyLegacyCurrentExample(dir);
  else cpSync(join(import.meta.dir, '../templates/example-current'), dir, { recursive: true });
  return dir;
}

export function rewindExample(project: JsonObject, stage: 'motion' | 'direction' = 'direction'): number {
  const advances = arr(project.advances).map(obj);
  const arrival = advances.findIndex(move => move.order === PROJECT_STAGE_ORDER && move.stage === stage);
  if (arrival < 0) throw new Error(`worked example has no canonical ${stage} arrival`);
  project.stage = stage;
  project.advances = advances.slice(0, arrival + 1);
  project.signoffs = arr(project.signoffs).filter(raw => obj(raw).stage !== 'direction-review');
  return Date.parse(String(advances[arrival]!.at)) + 120_000;
}
