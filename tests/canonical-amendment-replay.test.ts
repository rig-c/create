import { expect, test } from 'bun:test';
import { appendFileSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { generateExampleCurrent } from '../scripts/generate-example-current.ts';
import { amendCommand } from '../src/amend-writer.ts';
import { sha256 } from '../src/current.ts';
import { formatNext, nextProject } from '../src/next.ts';
import { advanceCommand, stepStatusCommand } from '../src/progress-writers.ts';
import type { JsonObject } from '../src/templates.ts';
import { arr, obj, step } from './fixtures.ts';
import { ownerChatArgs, tempDir } from './helpers.ts';

test('#1319 next offers upstream step redo after a rigging config amendment at canonical direction', () => {
  const dir = generateExampleCurrent(join(realpathSync(tempDir()), 'generated'), undefined, undefined, false);
  const readProject = (): JsonObject => JSON.parse(readFileSync(join(dir, 'project.json'), 'utf8'));
  const accepted = readProject();
  expect(accepted).toMatchObject({ stage: 'accepted', signoffs: [] });
  const now = Date.parse(String(obj(arr(accepted.advances).at(-1)).at)) + 1000;
  expect(advanceCommand(['direction', dir], now).exit).toBe(0);
  const entered = readProject();
  expect(entered.stage).toBe('direction');
  expect(arr(entered.advances).at(-1)).toMatchObject({ order: 'steps', from_stage: 'accepted', stage: 'direction' });

  const rigSteps = ['bones', 'meshes', 'constraints', 'motion'];
  const resetSteps = [...rigSteps, 'composition'];
  const before = nextProject(dir, now + 1000);
  const beforeText = formatNext(before);
  expect(before).toMatchObject({ stage: 'direction', effective_stage: 'direction', refusals: [] });
  expect(before.warnings?.filter(warning => warning.code === 'OUTPUT_STALE') ?? [], beforeText).toEqual([]);
  expect(before.moves.filter(move => move.lapse?.code === 'AMENDED_STEP'), beforeText).toEqual([]);
  for (const id of resetSteps) expect(step(entered, id).status).toBe('done');

  const config = 'specs/rig/config.json';
  appendFileSync(join(dir, config), '\n');
  const words = join(dir, 'scratch', 'amendment-owner-words.txt');
  writeFileSync(words, 'Revisit the synthetic rig bones.\n');
  const amendedAt = now + 2000;
  expect(amendCommand(['rigging', dir, '--kind', 'config-field', '--target', '/bones', '--change', config,
    '--by', 'owner', ...ownerChatArgs(words, new Date(amendedAt - 500).toISOString())], amendedAt).exit).toBe(0);
  const amended = readProject();
  expect(amended).toMatchObject({ stage: 'direction', signoffs: [], advances: entered.advances });
  expect(amended.current).toEqual(entered.current!);
  expect(amended.interview).toEqual(entered.interview!);
  expect(amended.amendments).toEqual([expect.objectContaining({
    target: { stage: 'rigging', kind: 'config-field', id: '/bones' },
    changes: [{ path: config, sha256: sha256(readFileSync(join(dir, config))) }],
  })]);
  expect(arr(obj(amended.plan).steps).map(obj).filter(row => row.status === 'pending').map(row => row.id)).toEqual(resetSteps);

  const after = nextProject(dir, now + 3000);
  const afterText = formatNext(after);
  expect(after).toMatchObject({ stage: 'direction', refusals: [] });
  expect(after.warnings?.filter(warning => warning.code === 'OUTPUT_STALE').map(({ path }) => path), afterText)
    .toEqual(['current.rig', 'current.motion', 'current.direction']);
  for (const id of rigSteps) {
    const field = `plan.steps[${id}].status`;
    const command = `rig-create step-status ${id} in-progress ${dir} --by agent`;
    expect(beforeText).not.toContain(command);
    expect(after.moves, afterText).toContainEqual(expect.objectContaining({
      role: 'agent', field, awaits: field, command,
      lapse: expect.objectContaining({ code: 'AMENDED_STEP', source_field: 'amendments[0]', target_field: `plan.steps[${id}]` }),
    }));
    expect(afterText).toContain(`[agent] (${field} -> ${field}) ${command}`);
  }
  expect(stepStatusCommand(['bones', 'in-progress', dir, '--by', 'agent'], now + 4000).exit).toBe(0);
  const resumed = readProject();
  expect(resumed.stage).toBe('direction');
  expect(step(resumed, 'bones').status).toBe('in-progress');
}, 120_000);
