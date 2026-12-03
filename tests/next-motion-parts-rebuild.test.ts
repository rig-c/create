import { expect, test } from 'bun:test';
import { mkdirSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { delimiter, dirname, join } from 'node:path';
import { EXAMPLE_NOW, EXAMPLE_SOURCE_DATE_EPOCH } from '../scripts/example-time.ts';
import { shellWord } from '../src/job-acts.ts';
import { nextCommand, type NextReport } from '../src/next.ts';
import type { JsonObject } from '../src/templates.ts';
import { arr, fixture, obj } from './fixtures.ts';
import { run } from './helpers.ts';

function readJson(path: string): JsonObject {
  return JSON.parse(readFileSync(path, 'utf8')) as JsonObject;
}

test.each([
  ['#1358', ['specs/rig/assemble.json', 'specs/rig/config.json'], 'specs/rig/assemble.json'],
  ['#1390', ['specs/rig/config.json'], 'specs/rig/config.json'],
])('%s next rebuilds stale Parts before offering the rig at motion', (issue, editedConfigs, rebuildConfig) => {
  const dir = realpathSync(fixture(project => {
    project.current = { parts: obj(project.current).parts };
    project.stage = 'motion';
    project.advances = arr(project.advances).slice(0, 2).map(advance => ({
      ...obj(advance), signoffs_before: [], signoff: null,
    }));
    project.signoffs = [];
    // The recorded arrival predates the rig and render. Reuse its step snapshot.
    const arrival = obj(arr(project.advances).at(-1));
    expect(arr(arrival.steps_before)).toContainEqual({ id: 'motion', phase: 'rig', status: 'pending' });
    const statuses = new Map(arr(arrival.steps_before).map(obj).map(row => [row.id, row.status]));
    const arrivedAt = Date.parse(String(arrival.at));
    const plan = obj(project.plan);
    plan.steps = arr(plan.steps).map(obj).flatMap(row => {
      const status = statuses.get(row.id);
      if (status === undefined) return [];
      const status_history = arr(row.status_history).map(obj).filter(event => Date.parse(String(event.at)) <= arrivedAt);
      return [{ ...row, status, status_history }];
    });
    const post = obj(obj(project.interview).post);
    post.held = false;
    post.date = null;
    for (const item of arr(post.items).map(obj)) {
      item.guide = null;
      item.history = [];
    }
  }, 'example-current/project.json'));

  const seams = [{ part: 'face', neighbour: 'torso' }];
  for (const config of editedConfigs) {
    const path = join(dir, config);
    writeFileSync(path, `${JSON.stringify({ ...readJson(path), motion_seams: seams })}\n`);
  }

  const node = Bun.which('node');
  const env = {
    PATH: [dirname(process.execPath), ...(node ? [dirname(node)] : []), '/usr/bin', '/bin'].join(delimiter),
    SOURCE_DATE_EPOCH: EXAMPLE_SOURCE_DATE_EPOCH,
  };
  if (issue === '#1390') {
    const rig = run([join(import.meta.dir, '../node_modules/.bin/rig-parts'), 'rig',
      '--config', 'specs/rig/config.json', '--parts', 'outputs/parts/rig', '--out', 'outputs/rig.next'], dir, env);
    expect(rig.code).not.toBe(0);
    expect(`${rig.stdout}\n${rig.stderr}`).toContain('ASSEMBLY_CONFIG_STALE');
  }

  // Use the checkout's linked producer and run the record writer on the same clock as next.
  const bin = join(dir, 'node_modules/.bin');
  mkdirSync(bin, { recursive: true });
  symlinkSync(join(import.meta.dir, '../node_modules/.bin/rig-parts'), join(bin, 'rig-parts'));
  const writer = [process.execPath, join(import.meta.dir, 'cli-at.ts'), new Date(EXAMPLE_NOW).toISOString()];
  writeFileSync(join(bin, 'rig-create'), `#!/bin/sh\nexec ${writer.map(shellWord).join(' ')} "$@"\n`, { mode: 0o700 });

  const readNext = () => {
    const result = nextCommand([dir, '--json'], EXAMPLE_NOW);
    expect(result.exit, result.stderr).toBe(0);
    const report = JSON.parse(result.stdout) as NextReport;
    expect(report.stage).toBe('motion');
    expect(report.refusals).toEqual([]);
    return report;
  };
  const stale = expect.objectContaining({ code: 'OUTPUT_STALE', path: 'current.parts' });
  const before = readNext();
  expect(before.warnings ?? []).toContainEqual(stale);
  expect(before.moves.some(move => /\brig-parts (?:rig|build)\s/.test(move.command ?? ''))).toBe(false);
  const rebuild = before.moves.find(move => move.field === 'current.parts');
  expect(rebuild).toMatchObject({ role: 'producer', awaits: 'current.parts' });
  const command = rebuild?.runnable_command;
  if (!command) throw new Error(`next did not offer a runnable Parts rebuild: ${JSON.stringify(rebuild)}`);
  expect(command.match(/\b(?:rig-parts (?:assemble|check-parts)|rig-create record parts)\b/g)).toEqual([
    'rig-parts assemble', 'rig-parts check-parts', 'rig-create record parts',
  ]);
  expect(command).toContain(`--config ${rebuildConfig}`);
  const human = nextCommand([dir], EXAMPLE_NOW);
  expect(human.exit, human.stderr).toBe(0);
  expect(human.stdout).toContain(command);

  const replay = run(['/bin/sh', '-c', command], dir, env);
  expect(replay.code, `${replay.stdout}\n${replay.stderr}`).toBe(0);
  expect(readJson(join(dir, 'outputs/parts/rig/parts.json')).motion_seams).toEqual(seams);

  const after = readNext();
  expect(after.warnings ?? []).not.toContainEqual(stale);
  expect(after.moves.find(move => move.field === 'current.rig')?.command)
    .toContain('rig-parts rig --config specs/rig/config.json --parts outputs/parts/rig');
}, 30_000);
