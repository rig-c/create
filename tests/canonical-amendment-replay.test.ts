import { expect, test } from 'bun:test';
import { appendFileSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { generateExampleCurrentLive } from '../scripts/generate-example-current.ts';
import { amendCommand } from '../src/amend-writer.ts';
import { sha256 } from '../src/current.ts';
import { formatNext, nextProject } from '../src/next.ts';
import { advanceCommand } from '../src/progress-writers.ts';
import { handoff } from '../src/review-handoff.ts';
import { shellWord } from '../src/shell-word.ts';
import type { JsonObject } from '../src/templates.ts';
import { arr, obj } from './fixtures.ts';
import { ownerChatArgs, tempDir } from './helpers.ts';

test('#1319 next offers an upstream rebuild after a rigging config amendment at canonical direction', async () => {
  const dir = await generateExampleCurrentLive(join(realpathSync(tempDir()), 'generated'), { withSignoffs: false });
  const readProject = (): JsonObject => JSON.parse(readFileSync(join(dir, 'project.json'), 'utf8'));
  const accepted = readProject();
  expect(accepted).toMatchObject({ stage: 'accepted', signoffs: [] });
  const now = Date.parse(String(obj(arr(accepted.advances).at(-1)).at)) + 1000;
  expect(advanceCommand(['direction', dir], now).exit).toBe(0);
  const entered = readProject();
  expect(entered.stage).toBe('direction');
  const advance = obj(arr(entered.advances).at(-1));
  expect(advance).toMatchObject({ order: 'steps', from_stage: 'accepted', stage: 'direction' });

  const rows = JSON.stringify(obj(entered.plan).steps);
  for (const id of ['bones', 'meshes', 'constraints', 'motion', 'composition']) {
    expect(advance.steps_before).toContainEqual(expect.objectContaining({ id, status: 'done' }));
  }
  const before = nextProject(dir, now + 1000);
  const beforeText = formatNext(before);
  expect(before).toMatchObject({ stage: 'direction', effective_stage: 'direction', refusals: [] });
  expect(before.warnings?.filter(warning => warning.code === 'OUTPUT_STALE') ?? [], beforeText).toEqual([]);
  expect(before.moves.filter(move => move.lapse?.code === 'AMENDED_STEP'), beforeText).toEqual([]);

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
  expect(JSON.stringify(obj(amended.plan).steps)).toBe(rows);

  const after = nextProject(dir, now + 3000);
  const afterText = formatNext(after);
  expect(after).toMatchObject({ stage: 'direction', refusals: [] });
  expect(after.warnings?.filter(warning => warning.code === 'OUTPUT_STALE').map(({ path }) => path), afterText)
    .toEqual(['current.rig', 'current.motion', 'current.direction']);
  const rebuild = after.moves.find(move => move.field === 'current.rig');
  expect(rebuild, afterText).toMatchObject({ role: 'producer', awaits: 'current.rig' });
  expect(rebuild?.command, afterText).toContain(`rig-parts rig --config ${config} --parts outputs/parts/rig --out outputs/rig.next`);
  expect(rebuild?.command, afterText).toContain('rig-parts check ');
  expect(rebuild?.command, afterText).toEndWith(`rig-create record rig ${shellWord(dir)} --from outputs/rig.next --config ${config}`);
  expect(afterText).not.toContain('rig-create step-status ');
  expect(() => handoff(dir, null, now + 3000)).toThrow(expect.objectContaining({ code: 'OUTPUT_STALE' }));
}, 120_000);
