import { afterEach, expect, test } from 'bun:test';
import { cpSync, readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import type { CheckReport } from '../src/check.ts';
import type { NextReport } from '../src/next.ts';
import { PROJECT_STAGE_ORDER, STAGE_VALUES } from '../src/stages.ts';
import type { JsonObject } from '../src/templates.ts';
import { testClock } from './clock.ts';
import { cli, ownerChatArgs, tempDir } from './helpers.ts';

afterEach(() => testClock.reset());

test.each([
  ['a closing signoff recorded while paused still allows resume and advance', true],
  ['a previously authorized pause still resumes after the stage was signed', false],
])('%s', (_, signWhilePaused) => {
  const dir = join(tempDir(), 'project');
  cpSync(join(import.meta.dir, '../templates/example-chain/checkpoints/0b-plan-pending'), dir, { recursive: true });
  const read = (): JsonObject => JSON.parse(readFileSync(join(dir, 'project.json'), 'utf8'));
  const words = 'evidence/approval.txt';
  let now = Date.parse('2026-11-23T00:00:00Z');
  const run = (args: string[], ownerChat = false): string => {
    testClock.set(now += 1000);
    const authority = ownerChat ? ['--by', 'owner', ...ownerChatArgs(words)] : [];
    const { code, stderr, stdout } = cli([...args, ...authority], dir, process.env as Record<string, string>);
    expect({ command: args.join(' '), code, stderr }).toEqual({ command: args.join(' '), code: 0, stderr: '' });
    return stdout;
  };

  run(['interview', '--check', '--json']);
  run(['signoff', 'paused'], true);
  if (!signWhilePaused) run(['signoff', 'plan-approved'], true);
  run(['pause', '--by', 'owner', '--verbatim-file', words]);
  if (signWhilePaused) run(['signoff', 'plan-approved'], true);
  const pausedCheck: CheckReport = JSON.parse(run(['interview', '--check', '--json']));
  expect(pausedCheck).toMatchObject({ stage: 'paused', effective_stage: 'parts', refusals: [] });
  const pausedNext: NextReport = JSON.parse(run(['next', '--json']));
  const pausedMove = pausedNext.moves.find(move => move.field === 'pauses');
  expect(pausedMove).toMatchObject({
    role: 'human',
    field: 'pauses',
    awaits: 'project.stage',
    command: `rig-create resume parts --by '<who>' --verbatim-file '<file>' ${realpathSync(dir)}`,
  });
  expect(pausedMove?.review_act).toBeUndefined();

  const before = read();
  run(['resume', 'parts', '--by', 'owner', '--verbatim-file', words]);
  expect(read()).toEqual({
    ...before,
    stage: 'parts',
    stage_values: [...STAGE_VALUES],
    pauses: [
      ...(before.pauses as JsonObject[]),
      { from_stage: 'paused', stage: 'parts', order: PROJECT_STAGE_ORDER, by: 'owner', at: testClock.iso(), verbatim: readFileSync(join(dir, words), 'utf8') },
    ],
  });
  const resumedNext: NextReport = JSON.parse(run(['next', '--json']));
  expect(resumedNext.refusals).toEqual([]);
  expect(resumedNext.moves).toContainEqual(expect.objectContaining({
    role: 'agent', command: expect.stringContaining('rig-create step-status assemble in-progress '),
  }));
  expect(resumedNext.moves.some(move => move.command?.startsWith('rig-create advance plan-approved '))).toBe(false);
  run(['advance', 'parts']);
  expect((read().advances as JsonObject[]).at(-1)).toMatchObject({ from_stage: 'parts', stage: 'parts', order: PROJECT_STAGE_ORDER });
  const advancedCheck: CheckReport = JSON.parse(run(['interview', '--check', '--json']));
  expect(advancedCheck).toMatchObject({ stage: 'parts', effective_stage: 'parts', refusals: [] });
}, 30_000);
