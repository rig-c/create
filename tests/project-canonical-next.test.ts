import { expect, test } from 'bun:test';
import { cpSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { checkProject } from '../src/check.ts';
import { nextCommand, type NextReport } from '../src/next.ts';
import { PROJECT_STAGE_ORDER } from '../src/stages.ts';
import type { JsonObject } from '../src/templates.ts';
import { arr } from './fixtures.ts';
import { tempDir } from './helpers.ts';

test.each([
  ['historical pause', '0b-plan-pending', { from_stage: 'post' }, 'plan-approved', 'parts'],
  ['steps-order pause', '3-rig-review', { from_stage: 'motion', order: PROJECT_STAGE_ORDER }, 'rigging', 'motion'],
] as const)('%s keeps the checked effective stage and the writer resume target', (_, checkpoint, origin, rawStage, effectiveStage) => {
  const dir = join(tempDir(), 'project');
  cpSync(join(import.meta.dir, '../templates/example-chain/checkpoints', checkpoint), dir, { recursive: true });
  const recordPath = join(dir, 'project.json');
  const project = JSON.parse(readFileSync(recordPath, 'utf8')) as JsonObject;
  const now = Date.parse('2026-11-29T00:00:00Z');
  const signoff = { stage: 'paused', checkpoint: null, at: new Date(now - 2000).toISOString() };
  const words = 'Hold the synthetic project.\n';
  project.signoffs = [...arr(project.signoffs), { ...signoff, by: 'owner', verbatim: words }];
  project.pauses = [{ ...origin, stage: 'paused', signoff, by: 'owner', at: new Date(now - 1000).toISOString(), verbatim: words }];
  project.stage = 'paused';
  const bytes = JSON.stringify(project);
  writeFileSync(recordPath, bytes);

  const raw = checkProject(dir, undefined, { now, readOnly: true, rawStageReport: true });
  expect(raw.effective_stage).toBe(rawStage);
  expect(raw.refusals).toEqual([]);
  const checked = checkProject(dir, undefined, { now, readOnly: true });
  expect(checked.effective_stage).toBe(effectiveStage);
  const next = JSON.parse(nextCommand([dir, '--json'], now).stdout) as NextReport;
  expect(next.stage).toBe('paused');
  expect(next.effective_stage).toBe(effectiveStage);
  expect(next.refusals).toEqual([]);
  expect(next.moves).toContainEqual(expect.objectContaining({ field: 'pauses',
    command: expect.stringContaining('rig-create resume motion '),
  }));
  expect(readFileSync(recordPath, 'utf8')).toBe(bytes);
});
