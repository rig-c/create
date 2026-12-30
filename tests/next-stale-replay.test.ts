import { expect, test } from 'bun:test';
import { cpSync, existsSync, renameSync, writeFileSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { EXAMPLE_ANCHOR, EXAMPLE_SOURCE_DATE_EPOCH } from '../scripts/example-time.ts';
import { asArray, checkProject, isObject } from '../src/check.ts';
import { sha256, treeFiles } from '../src/current.ts';
import { MOTION_SEAMS_REPORT, MOTION_SEAMS_REQUEST_SPEC } from '../src/direction-motion-seams.ts';
import { shellWord } from '../src/job-acts.ts';
import { nextCommand, nextProject, type NextReport } from '../src/next.ts';
import { recordCommand } from '../src/record.ts';
import { TEMPLATES_DIR } from '../src/templates.ts';
import { fixture, obj } from './fixtures.ts';
import { tempDir } from './helpers.ts';
import { FRAMES, DIRECTION_RUN, put, binding, readProject, readObject, staleDirectionIntentSource } from './next-stale-fixture.ts';

function exampleShell(dir: string, now: number): (command: string, expectedExit?: number) => string {
  const bin = tempDir('next-stale-bin-');
  const cli = [process.execPath, join(import.meta.dir, 'cli-at.ts'), new Date(now).toISOString()];
  writeFileSync(join(bin, 'rig-create'), `#!/bin/sh\nexec ${cli.map(shellWord).join(' ')} "$@"\n`, { mode: 0o700 });
  const env = { ...process.env, SOURCE_DATE_EPOCH: EXAMPLE_SOURCE_DATE_EPOCH,
    PATH: [bin, join(import.meta.dir, '../node_modules/.bin'), process.env.PATH].join(delimiter) };
  return (command, expectedExit = 0) => {
    const result = Bun.spawnSync(['/bin/sh', '-c', command], { cwd: dir, env, stdout: 'pipe', stderr: 'pipe' });
    expect(result.exitCode, `${command}\n${result.stdout}\n${result.stderr}`).toBe(expectedExit);
    return result.stdout.toString();
  };
}

test('#1239 the printed stale motion command replays and records the public example without a config', () => {
  const atlas = 'outputs/rig/check/build/skeleton.atlas';
  const dir = fixture(project => {
    // Plant a prior atlas binding while retaining the public producer files and replay receipt.
    const motion = obj(obj(project.current).motion);
    const prior = asArray(motion.built_from).filter(isObject).find(file => file.path === atlas);
    expect(prior).toBeDefined();
    prior!.sha256 = sha256(Buffer.from('prior atlas'));
  }, 'example-current/project.json');
  const now = EXAMPLE_ANCHOR + 120_000;
  const stale = { code: 'OUTPUT_STALE', path: 'current.motion' };
  const report = nextProject(dir, now);
  expect(report.refusals).toEqual([]);
  expect(report.warnings).toContainEqual(expect.objectContaining(stale));
  const move = report.moves.find(entry => entry.field === 'current.motion');
  const command = move?.command;
  expect(move).toMatchObject({ role: 'producer', awaits: 'current.motion' });
  expect(command).toBeString();
  expect(command).toEndWith(`rig-create record motion ${shellWord(dir)} --from outputs/motion.next`);
  expect(nextCommand([dir], now).stdout).toContain(command!);
  exampleShell(dir, now)(command!);

  const motion = obj(obj(readProject(dir).current).motion);
  expect(motion.at).toBe(new Date(now).toISOString());
  expect(motion.built_from).toContainEqual(binding(dir, atlas));
  expect(existsSync(join(dir, 'outputs/motion.next'))).toBe(false);
  const checked = checkProject(dir, undefined, { now, readOnly: true });
  expect(checked.refusals).toEqual([]);
  expect(checked.warnings).not.toContainEqual(expect.objectContaining(stale));
}, 60_000);

test('#1239 the printed stale direction steps stage, rewrite and record the public compose output', () => {
  const dir = join(tempDir('next-stale-current-direction-'), 'project');
  cpSync(join(TEMPLATES_DIR, 'example-current'), dir, { recursive: true });
  const now = EXAMPLE_ANCHOR + 120_000;
  const run = exampleShell(dir, now);
  const seam = '--loop-seam-bar 8,0 --loop-seam-cap 12';
  run(`rigc render --candidate outputs/rig/check/build --out outputs/motion.next --animation idle --fps 2 --max 32 --poser core ${seam}`);
  const recorded = recordCommand(['motion', dir, '--from', 'outputs/motion.next'], now);
  expect(recorded.exit, recorded.stderr).toBe(0);

  // #1550 row 5: motion was replaced by the writer and next must explain the intent operand.
  const stale = { code: 'OUTPUT_STALE', path: 'current.direction' };
  const report = JSON.parse(run('rig-create next . --json')) as NextReport;
  expect(report.refusals).toEqual([]);
  expect(report.warnings).toContainEqual(expect.objectContaining(stale));
  expect(readObject(dir, DIRECTION_RUN).spec).toBe('rig-compose-run/1');
  const move = report.moves.find(entry => entry.field === 'current.direction');
  expect(move).toMatchObject({ role: 'agent', field: 'current.direction', awaits: 'current.direction', command: null });
  expect(move?.act).not.toContain('unknown producer run spec');
  expect(move?.act).not.toContain('RUN_RECORD_SPEC_UNKNOWN');
  expect(move?.act).not.toContain('Rebuild arguments need operator review');
  expect(move?.act).toContain(staleDirectionIntentSource);
  expect(nextCommand([dir], now).stdout).toContain(move!.act);
  const command = (pattern: RegExp): string => {
    const printed = move!.act.match(pattern)?.[1];
    expect(printed, move!.act).toBeString();
    return printed!;
  };
  const stage = command(/Run (rig-create scene stage-compose .+?) to verify/);
  const writeScene = command(/Run (rig-create scene write .+?), then/);
  const writeDirection = command(/then (rig-create direction write .+?)\. Read the idle fps/);
  const compose = command(/and run (rig-parts compose) from the project root/);
  const target = command(/into a fresh (outputs\/\S+) with --motion-seams/);
  const request = command(/Write (outputs\/\S+) with spec rig-parts-motion-seams-request\/1/);
  const verify = command(/Verify with (rig-parts compose .+?)\. Proceed to record/);
  const record = command(/After rebuilding, run (rig-create record direction .+)\.$/);

  const build = 'derived/compose-character';
  renameSync(join(dir, build), join(dir, 'derived/prior-compose-character'));
  run(stage);
  expect(treeFiles(dir, build, build)).toEqual(treeFiles(dir, 'derived/prior-compose-character', build));
  run(writeScene);
  expect(writeDirection).toEndWith(" --file '<intent.json>'");
  run(writeDirection.replace("'<intent.json>'", 'specs/direction/intent.json'));
  // The guidance leaves other compose arguments to the operator. Use the public example's recipe.
  put(dir, request, { spec: MOTION_SEAMS_REQUEST_SPEC, animation: 'idle', fps: 2 });
  run(`${compose} --scene specs/direction/compose-scene.json --out ${shellWord(target)} ${seam} --motion-seams ${shellWord(request)}`);
  expect(run(verify, 1)).toMatch(/^bound motion seams: SKIP — (?:NO_DECLARED_PAIRS|INCOMPLETE), \d+ verified frame\(s\); binding SHA-256 [a-f0-9]{64}$/m);
  run(record);
  expect(readObject(dir, `outputs/direction/${MOTION_SEAMS_REPORT}`)).toMatchObject({ fps: 2 });

  const direction = obj(obj(readProject(dir).current).direction);
  expect(direction.at).toBe(new Date(now).toISOString());
  expect(direction.built_from).toContainEqual(binding(dir, FRAMES));
  expect(existsSync(join(dir, 'outputs/direction.next'))).toBe(false);
  const checked = checkProject(dir, undefined, { now, readOnly: true });
  // The rebuilt direction is not the one the acceptance cites, so it is published and accepted again next.
  expect(checked.refusals).toEqual([{
    code: 'ADVANCE_ACCEPTED_DIRECTION_UNPUBLISHED', path: 'current.direction',
    message: "current.direction: the recorded direction is not the direction this acceptance's Review publication names, so the acceptance does not cover it. Publish it with rig-create job open --current direction, then run rig-create advance accepted.",
  }]);
  expect(checked.warnings).not.toContainEqual(expect.objectContaining(stale));
}, 60_000);
