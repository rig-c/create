import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { EXAMPLE_NOW, EXAMPLE_SOURCE_DATE_EPOCH } from '../scripts/example-time.ts';
import { outputSetHash, sha256, treeFiles } from '../src/current.ts';
import { MOTION_SEAMS_INVENTORY, MOTION_SEAMS_REPORT } from '../src/direction-motion-seams.ts';
import { directionCommand } from '../src/direction-writers.ts';
import { jobRuntimeExecArgv } from '../src/job-writer.ts';
import { LOOP_SEAM_REPORT_SINCE } from '../src/motion-loop-seam.ts';
import { checkProject } from '../src/check.ts';
import { nextCommand, nextProject } from '../src/next.ts';
import { planCommand } from '../src/plan-writers.ts';
import { recordCommand } from '../src/record.ts';
import { sceneCommand } from '../src/scene-writers.ts';
import { shellWord } from '../src/shell-word.ts';
import { currentTargetFor } from '../src/signoff-target.ts';
import type { JsonObject } from '../src/templates.ts';
import { arr, byId, obj } from './fixtures.ts';
import { run, tempDir } from './helpers.ts';

const policy = { channel_delta: 9, pixels_above: 2, warmup_cap: 6 };
const flags = ' --loop-seam-bar 9,2 --loop-seam-cap 6';
const budgetPath = 'specs/motion/loop-seam.json';
const startingBudget = 'For a starting budget, use {"channel_delta":8,"pixels_above":0,"warmup_cap":12}.';
const motionFrom = 'outputs/motion.next';
const directionFrom = 'outputs/direction.next';
const directionRoot = 'outputs/direction';
const directionSeamFlags = ' --loop-seam-bar 8,0 --loop-seam-cap 12';
const directionSeamArgs = `${directionSeamFlags} --motion-seams ${directionFrom}.motion-seams-request.json`;
const motionRoot = 'outputs/motion';
const seamRel = 'idle@1fps/loop-seam.json';

function put(dir: string, path: string, value: JsonObject): void {
  const file = join(dir, path);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(value));
}

function postFixture(kind: 'motion' | 'direction', historicalMotion = false, retainDirection = false, dir = tempDir()): string {
  cpSync(join(import.meta.dir, '../templates/example-current'), dir, { recursive: true });
  rmSync(join(dir, budgetPath), { force: true });
  const project = JSON.parse(readFileSync(join(dir, 'project.json'), 'utf8')) as JsonObject;
  project.stage = kind === 'motion' ? 'motion' : 'post';
  project.advances = (project.advances as JsonObject[]).slice(0, -2);
  project.signoffs = (project.signoffs as JsonObject[]).filter(signoff => signoff.stage !== 'direction-review');
  const current = project.current as JsonObject;
  if (!retainDirection) delete current.direction;
  if (historicalMotion) {
    // The grandfathering controls model a retained project from before derived progress.
    delete project.created_at;
    (current.motion as JsonObject).at = new Date(Date.parse(LOOP_SEAM_REPORT_SINCE) - 1).toISOString();
    for (const step of (project.plan as JsonObject).steps as JsonObject[]) {
      step.status = step.phase === 'post' && !retainDirection ? 'in-progress' : 'done';
    }
  }
  if (kind === 'motion') delete current.motion;
  put(dir, 'project.json', project);
  return dir;
}

function outputMove(dir: string, kind: 'motion' | 'direction') {
  const next = nextProject(dir, EXAMPLE_NOW);
  expect(next.refusals).toEqual([]);
  const moves = next.moves.filter(move => move.field === `current.${kind}`);
  expect(moves).toHaveLength(1);
  return moves[0]!;
}

test('#1568 next includes the starting budget in motion renders that name the seam policy', () => {
  const dir = postFixture('motion');
  const unbudgeted = outputMove(dir, 'motion');
  expect(unbudgeted.command).toContain('rigc render ');
  expect(unbudgeted.act).toContain(budgetPath);
  expect(unbudgeted.act).toContain(startingBudget);

  put(dir, budgetPath, policy);
  const budgeted = outputMove(dir, 'motion');
  expect(budgeted.command).toEndWith(`${flags})`);
  expect(budgeted.act).toContain(budgetPath);
  expect(budgeted.act).toContain(startingBudget);
});

test('#1073 next preserves a staged render until it can be recorded against the declared seam budget', () => {
  const dir = postFixture('motion');
  mkdirSync(join(dir, motionFrom));
  expect(outputMove(dir, 'motion').command).toContain('rigc render ');
  renameSync(join(dir, motionFrom), join(dir, 'outputs/motion.partial'));
  put(dir, budgetPath, policy);
  expect(outputMove(dir, 'motion').command).toEndWith(`${flags})`);
  cpSync(join(dir, 'outputs/motion'), join(dir, motionFrom), { recursive: true });
  rmSync(join(dir, motionFrom, seamRel), { force: true });
  expect(outputMove(dir, 'motion')).toMatchObject({ command: null, act: expect.stringContaining('MOTION_LOOP_SEAM_MISSING') });

  const set = `${motionFrom}/idle@1fps`;
  const first = readFileSync(join(dir, set, 'f0000.png'));
  const wrap = Buffer.from('synthetic wrap');
  writeFileSync(join(dir, set, 'loop-wrap.png'), wrap);
  const report = {
    spec: 'rigc-loop-seam/1', animation: 'idle', fps: 1, period: 4, warmup: 0,
    first: { path: 'idle@1fps/f0000.png', time: 0, sha256: sha256(first) },
    wrap: { path: 'idle@1fps/loop-wrap.png', time: 4, sha256: sha256(wrap) },
  };
  put(dir, `${set}/loop-seam.json`, { ...report, status: 'unjudged' });
  expect(outputMove(dir, 'motion')).toMatchObject({ command: null, act: expect.stringContaining('MOTION_LOOP_SEAM_UNJUDGED') });
  const held = 'outputs/motion.unjudged';
  renameSync(join(dir, motionFrom), join(dir, held));
  expect(outputMove(dir, 'motion').command).toEndWith(`${flags})`);
  expect(readFileSync(join(dir, held, 'idle@1fps/loop-wrap.png'))).toEqual(wrap);

  cpSync(join(dir, 'outputs/motion'), join(dir, motionFrom), { recursive: true });
  writeFileSync(join(dir, set, 'loop-wrap.png'), wrap);
  put(dir, `${set}/loop-seam.json`, { ...report, status: 'met', bar: { channelDelta: 9, pixelsAbove: 2 }, cap: 6, pixelsAbove: 0 });
  expect(outputMove(dir, 'motion').command).toContain('rig-create record motion ');
});

test('#1435 next offers the planned FPS and records a staged render only when the idle facts match', () => {
  const dir = postFixture('motion');
  const plan = 'motion-plan.md';
  writeFileSync(join(dir, plan), 'Render the recorded idle for four seconds at 12 fps.\n');
  const args = ['propose', 'motion', dir, '--file', plan, '--by', 'agent', '--idle-fps', '12'];
  expect(planCommand([...args, '--idle-period-min', '3.5', '--idle-period-max', '4'], EXAMPLE_NOW - 2_000).exit).toBe(0);
  expect(outputMove(dir, 'motion').command).toContain('--fps 12');

  cpSync(join(dir, motionRoot), join(dir, motionFrom), { recursive: true });
  // This staged inventory has neither a render receipt nor a seam report.
  rmSync(join(dir, motionFrom, 'render-run.json'));
  rmSync(join(dir, motionFrom, seamRel));
  const frames = `${motionFrom}/frames.json`;
  const manifest = JSON.parse(readFileSync(join(dir, frames), 'utf8')) as JsonObject;
  expect(outputMove(dir, 'motion')).toMatchObject({ command: null, act: expect.stringContaining('MOTION_PLAN_FPS_MISMATCH') });
  const [set] = manifest.sets as JsonObject[];
  put(dir, frames, { ...manifest, sets: [{ ...set, fps: 12 }, { ...set, dir: 'idle@24fps', fps: 24 }] });
  expect(outputMove(dir, 'motion')).toMatchObject({ command: null, act: expect.stringContaining('MOTION_PLAN_IDLE_SET_AMBIGUOUS') });
  rmSync(join(dir, frames));
  expect(outputMove(dir, 'motion')).toMatchObject({ command: null, act: expect.stringContaining('MOTION_PLAN_FPS_UNBOUND') });
  put(dir, frames, { ...manifest, sets: [{ ...set, fps: 12, duration: 24 }] });
  expect(outputMove(dir, 'motion').command).toContain('rig-create record motion ');

  expect(planCommand([...args, '--idle-period-min', '4.5', '--idle-period-max', '5'], EXAMPLE_NOW - 1_000).exit).toBe(0);
  expect(outputMove(dir, 'motion')).toMatchObject({ command: null, act: expect.stringContaining('MOTION_PLAN_PERIOD_MISMATCH') });
});

test('#1435 next offers a period repair before any idle frames exist', () => {
  const dir = postFixture('motion');
  const plan = 'motion-plan.md';
  writeFileSync(join(dir, plan), 'Keep the recorded four-second idle.\n');
  const args = ['propose', 'motion', dir, '--file', plan, '--by', 'agent'];
  expect(planCommand([...args, '--idle-period-min', '4.5', '--idle-period-max', '5'], EXAMPLE_NOW - 2_000).exit).toBe(0);
  expect(outputMove(dir, 'motion')).toMatchObject({ command: null, act: expect.stringContaining('MOTION_PLAN_PERIOD_MISMATCH') });
  expect(outputMove(dir, 'motion').act).not.toContain('MOTION_PLAN_FPS_UNBOUND');
  expect(planCommand([...args, '--idle-period-min', '4', '--idle-period-max', '4'], EXAMPLE_NOW - 1_000).exit).toBe(0);
  expect(outputMove(dir, 'motion').command).toContain('rigc render ');
});

test('#1435 next rebuilds stale motion at the current planned rate before staging exists', () => {
  const dir = postFixture('direction', true);
  const project = JSON.parse(readFileSync(join(dir, 'project.json'), 'utf8')) as JsonObject;
  const motion = (project.current as JsonObject).motion as JsonObject;
  (motion.built_from as JsonObject[]).push({ path: 'inputs/previous-render-source.json', sha256: 'a'.repeat(64) });
  put(dir, 'project.json', project);
  const motionMove = () => nextProject(dir, EXAMPLE_NOW).moves.find(move => move.field === 'current.motion');
  expect(motionMove()?.command).toContain('rig-create record motion ');

  const plan = 'motion-plan.md';
  writeFileSync(join(dir, plan), 'Render the idle at 24 fps.\n');
  expect(planCommand(['propose', 'motion', dir, '--file', plan, '--by', 'agent', '--idle-fps', '24'], EXAMPLE_NOW - 1_000).exit).toBe(0);
  const move = motionMove();
  expect(move?.command).toContain('--out outputs/motion.next --animation idle --fps 24');
  expect(move?.command).not.toContain('rig-create record motion ');

  // Change one bound rig input while preserving the owner-signed rig record.
  const requirements = 'specs/rig/interview-requirements.json';
  const requirementsFile = join(dir, requirements);
  writeFileSync(requirementsFile, `${readFileSync(requirementsFile, 'utf8')}\n`);
  const upstream = nextProject(dir, EXAMPLE_NOW);
  expect(upstream.refusals).toEqual([]);
  expect(upstream.warnings).toContainEqual(expect.objectContaining({
    code: 'OUTPUT_STALE', path: 'current.rig', message: expect.stringContaining(requirements),
  }));
  expect(upstream.moves.some(entry => entry.field === 'current.rig')).toBe(true);
  expect(upstream.moves.some(entry => entry.field === 'current.motion')).toBe(false);
});

test('#1435 delayed next feedback targets the exact shown motion proposal with shared Markdown', () => {
  const dir = postFixture('motion');
  const plan = 'motion-plan.md';
  const markdown = 'Use the proposed idle sampling rate.\n';
  writeFileSync(join(dir, plan), markdown);
  const args = ['propose', 'motion', dir, '--file', plan, '--by', 'agent', '--idle-fps'];
  const saidAt = EXAMPLE_NOW - 2_000;
  expect(planCommand([...args, '12'], saidAt).exit).toBe(0);
  const command = nextProject(dir, saidAt).moves.find(move => move.command?.startsWith('rig-create plan feedback motion '))?.command;
  const locator = / --proposal (\d+:[a-f0-9]{64}) /.exec(command ?? '')?.[1];
  if (!locator) throw new Error('next did not bind the displayed motion proposal');
  expect(planCommand([...args, '24'], EXAMPLE_NOW - 1_000).exit).toBe(0);

  const words = join(dir, 'motion-feedback.txt');
  writeFileSync(words, 'Keep the 12 fps preview.');
  const feedback = ['feedback', 'motion', dir, '--words-file', words, '--by', 'owner',
    '--said-at', new Date(saidAt).toISOString(), '--relayed-by', 'agent'];
  const before = readFileSync(join(dir, 'project.json'));
  expect(() => planCommand([...feedback, '--sha256', sha256(markdown)], EXAMPLE_NOW))
    .toThrow(expect.objectContaining({ code: 'STEP_PLAN_FEEDBACK_AMBIGUOUS', message: expect.stringContaining(`--proposal ${locator}`) }));
  expect(readFileSync(join(dir, 'project.json'))).toEqual(before);
  expect(planCommand([...feedback, '--proposal', locator], EXAMPLE_NOW).exit).toBe(0);
  const project = JSON.parse(readFileSync(join(dir, 'project.json'), 'utf8')) as JsonObject;
  const proposals = (project.interview as JsonObject).step_plans as JsonObject[];
  expect(proposals[Number(locator.split(':')[0])]?.feedback).toEqual([expect.objectContaining({ owner_words: 'Keep the 12 fps preview.' })]);
  expect(proposals.at(-1)?.feedback).toEqual([]);
});

test('#1536 next stops prompting for motion feedback after a valid reply or a grandfathered reply', () => {
  const dir = postFixture('motion');
  const plan = 'motion-plan.md';
  writeFileSync(join(dir, plan), 'Render the synthetic idle at 12 fps.\n');
  const proposedAt = EXAMPLE_NOW - 2000;
  expect(planCommand(['propose', 'motion', dir, '--file', plan, '--by', 'agent', '--idle-fps', '12'], proposedAt).exit).toBe(0);
  const printedFeedback = () => nextCommand([dir], EXAMPLE_NOW).stdout.split('\n').find(line => line.includes('rig-create plan feedback motion '));
  const line = printedFeedback();
  if (!line) throw new Error('next omitted the pending motion feedback command');
  const command = line.slice(line.indexOf('rig-create plan feedback motion '));
  const words = join(dir, 'motion-feedback.txt');
  writeFileSync(words, 'Keep the 12 fps preview.');
  const runFeedback = (saidAt: number) => {
    const entry = [process.execPath, join(import.meta.dir, 'cli-at.ts'), new Date(EXAMPLE_NOW).toISOString()].map(shellWord).join(' ');
    const filled = command.replace("'<words file>'", shellWord(words)).replace("'<owner>'", 'owner')
      .replace("'<ISO date>'", new Date(saidAt).toISOString()).replace("'<operator>'", 'agent');
    return Bun.spawnSync(['bash', '-c', `rig-create() { ${entry} "$@"; }\n${filled}`]);
  };
  const path = join(dir, 'project.json');
  const before = readFileSync(path);
  const early = runFeedback(proposedAt - 1);
  expect(early.exitCode).toBe(1);
  expect(early.stderr.toString()).toContain('STEP_PLAN_FEEDBACK_PREDATES_PLAN');
  expect(readFileSync(path)).toEqual(before);
  const relayed = runFeedback(proposedAt);
  expect(relayed.exitCode, relayed.stderr.toString()).toBe(0);
  expect(printedFeedback()).toBeUndefined();

  const project = JSON.parse(readFileSync(path, 'utf8')) as JsonObject;
  const proposal = arr(obj(project.interview).step_plans).map(obj).at(-1)!;
  const reply = obj(arr(proposal.feedback)[0]);
  reply.said_at = new Date(proposedAt - 1).toISOString();
  delete reply.relay_chronology_checked;
  put(dir, 'project.json', project);
  const legacy = checkProject(dir, undefined, { now: EXAMPLE_NOW, readOnly: true });
  expect(legacy.warnings).toContainEqual(expect.objectContaining({
    code: 'STEP_PLAN_FEEDBACK_PREDATES_PLAN', message: expect.stringContaining('The feedback stands'),
  }));
  expect(printedFeedback()).toBeUndefined();
});

test('#1073 next passes the declared seam budget to current compose and preserves incomplete output', () => {
  const dir = postFixture('direction', true);
  const compose = outputMove(dir, 'direction').command;
  if (compose === null) throw new Error('next did not offer a compose command');
  expect(compose).toContain('rig-parts compose --scene specs/direction/compose-scene.json --out outputs/direction.next');
  expect(compose).not.toContain('--loop-seam');
  const requestFlag = ` --motion-seams ${directionFrom}.motion-seams-request.json`;
  expect(compose).toContain(`--out ${directionFrom}${requestFlag} && (status=0; receipt=$(rig-parts compose --verify-motion-seams `);
  const judgedCompose = compose.replace(requestFlag, directionSeamArgs);
  put(dir, `${directionFrom}/scene.json`, { partial: true });
  expect(outputMove(dir, 'direction').command).toBe(compose);
  put(dir, budgetPath, { channel_delta: 8, pixels_above: 0, warmup_cap: 12 });
  expect(outputMove(dir, 'direction')).toMatchObject({ command: null, act: expect.stringContaining('Preserve outputs/direction.next') });
  const held = 'outputs/direction.incomplete';
  renameSync(join(dir, directionFrom), join(dir, held));
  expect(outputMove(dir, 'direction').command).toBe(judgedCompose);
  expect(readFileSync(join(dir, held, 'scene.json'), 'utf8')).toBe('{"partial":true}');

  cpSync(join(dir, 'outputs/direction'), join(dir, directionFrom), { recursive: true });
  const checkPath = `${directionFrom}/check/check.json`;
  const report = JSON.parse(readFileSync(join(dir, checkPath), 'utf8')) as JsonObject;
  delete report.loop_seam;
  put(dir, checkPath, report);
  expect(outputMove(dir, 'direction')).toMatchObject({ command: null, act: expect.stringContaining('DIRECTION_LOOP_SEAM_MISSING') });

  const idleRoot = `${directionFrom}/check/idle_frames`;
  const set = 'idle';
  put(dir, `${idleRoot}/frames.json`, { spec: 'rigc-frames/1', sets: [{ animation: 'idle', dir: set, fps: 12, duration: 4 }] });
  const first = readFileSync(join(dir, idleRoot, set, 'f0000.png'));
  const wrap = Buffer.from('synthetic compose wrap');
  writeFileSync(join(dir, idleRoot, set, 'loop-wrap.png'), wrap);
  const seam = { spec: 'rigc-loop-seam/1', animation: 'idle', fps: 12, period: 4, warmup: 0,
    first: { path: `${set}/f0000.png`, time: 0, sha256: sha256(first) },
    wrap: { path: `${set}/loop-wrap.png`, time: 4, sha256: sha256(wrap), encoding: 'png' },
  };
  put(dir, checkPath, { ...report, loop_seam: { ...seam, status: 'unjudged' } });
  expect(outputMove(dir, 'direction')).toMatchObject({ command: null, act: expect.stringContaining('DIRECTION_LOOP_SEAM_UNJUDGED') });
  // Restore the producer's judged output and the exact check bytes bound by its motion-seams report.
  rmSync(join(dir, directionFrom), { recursive: true });
  cpSync(join(dir, directionRoot), join(dir, directionFrom), { recursive: true });
  expect(outputMove(dir, 'direction').command).toContain('rig-create record direction ');
});

function fractionalIdleFixture(dir: string) {
  postFixture('direction', true, false, dir);
  const duration = 80 / 12;
  const read = (path: string): JsonObject => obj(JSON.parse(readFileSync(join(dir, path), 'utf8')));
  const env = {
    ...process.env,
    PATH: [join(import.meta.dir, '../node_modules/.bin'), dirname(process.execPath), process.env.PATH ?? ''].join(delimiter),
    // The installed entry points launch Bun through Node. Forward only the source condition.
    BUN_OPTIONS: jobRuntimeExecArgv().join(' '),
    SOURCE_DATE_EPOCH: EXAMPLE_SOURCE_DATE_EPOCH,
  };
  const shell = (command: string) => {
    const result = run(['/bin/sh', '-c', command], dir, env);
    expect(result.code, `${command}\n${result.stdout}\n${result.stderr}`).toBe(0);
  };
  const configPath = 'specs/rig/config.json';
  const config = read(configPath);
  const motion = obj(config.motion);
  motion.duration = duration;
  obj(arr(motion.tracks)[0]).period = duration;
  put(dir, configPath, config);
  put(dir, budgetPath, { channel_delta: 255, pixels_above: 0, warmup_cap: 2 });
  shell(`rig-parts rig --config ${configPath} --parts outputs/parts/rig --out outputs/rig.next`);
  shell('rig-parts check --rig outputs/rig.next --parts outputs/parts/rig --source inputs/painting.png '
    + '--requirements specs/rig/interview-requirements.json --out outputs/rig.next/check --page-edges free --pack-shape polygon --no-extremes');
  expect(recordCommand(['rig', dir, '--from', 'outputs/rig.next', '--config', configPath], EXAMPLE_NOW - 4_000).exit).toBe(0);
  shell(`rigc render --candidate outputs/rig/check/build --out ${motionFrom} --animation idle --fps 12 --max 32 --poser core`
    + ' --loop-seam-bar 255,0 --loop-seam-cap 2');
  expect(recordCommand(['motion', dir, '--from', motionFrom], EXAMPLE_NOW - 3_000).exit).toBe(0);

  const scenePath = 'specs/direction/compose-scene.json';
  const scene = read(scenePath);
  obj(obj(scene.animations).idle).duration = duration;
  obj(arr(scene.characters)[0]).build = '../../derived/compose-80-frames';
  put(dir, scenePath, scene);
  expect(sceneCommand(['stage-compose', dir, '--compose-scene', scenePath], EXAMPLE_NOW - 2_000).exit).toBe(0);
  expect(sceneCommand(['write', dir, '--compose-scene', scenePath], EXAMPLE_NOW - 2_000).exit).toBe(0);
  const intentPath = 'specs/direction/intent.json';
  const intent = read(intentPath);
  obj(intent.take).duration = duration;
  put(dir, intentPath, intent);
  expect(directionCommand(['write', dir, '--file', intentPath], EXAMPLE_NOW - 1_000).exit).toBe(0);
  return { duration, read, shell };
}

describe('#1566 walk 9b', () => {
  let dir: string | undefined;
  let fixture: ReturnType<typeof fractionalIdleFixture>;
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'rig-create-1566-'));
    fixture = fractionalIdleFixture(dir);
  }, 30_000);
  afterAll(() => { if (dir) rmSync(dir, { recursive: true, force: true }); });

  test('runs the printed budgeted compose for an 80/12 s idle', () => {
    if (!dir) throw new Error('the compose fixture was not prepared');
    const { duration, read, shell } = fixture;
    const compose = outputMove(dir, 'direction').command;
    if (compose === null) throw new Error('next did not offer a compose command');
    expect(compose).toContain(' --loop-seam-bar 255,0 --loop-seam-cap 2 --motion-seams ');
    const output = / --out (outputs\/direction\.next(?:-[a-f0-9]{64})?) /.exec(compose)?.[1];
    if (!output) throw new Error(`next did not name a direction staging path: ${compose}`);
    expect(nextCommand([dir], EXAMPLE_NOW).stdout).toContain(compose);
    shell(compose);
    expect(read(`${output}/check/check.json`)).toMatchObject({
      PASS: true,
      loop_seam: { status: 'met', fps: 12, bar: { channelDelta: 255, pixelsAbove: 0 }, cap: 2 },
    });
    const inventory = read(`${output}/${MOTION_SEAMS_INVENTORY}`);
    expect(inventory).toMatchObject({ animation: 'idle', fps: 12, declared_duration: duration, frame_count: 81 });
    expect(inventory.duration).toBe(Math.fround(duration));
    expect(outputMove(dir, 'direction').command).toContain('rig-create record direction ');
  }, 30_000);
});

test('#1449/#1495 next qualifies seamless-loop claims for an unbudgeted physics-on compose', () => {
  const dir = postFixture('direction', true);
  const read = (path: string): JsonObject => JSON.parse(readFileSync(join(dir, path), 'utf8')) as JsonObject;
  const leadIn = 'rig-parts build --loop --lead-in <periods>';
  const withoutPhysics = outputMove(dir, 'direction');
  expect(withoutPhysics.command).toContain('rig-parts compose --scene ');
  expect(withoutPhysics.command).not.toContain('--loop-seam');
  expect(withoutPhysics.act).not.toContain(leadIn);
  expect(withoutPhysics.act).not.toContain(budgetPath);
  expect(withoutPhysics.act).not.toContain('physics-on seam is unmeasured');

  // Synthesize only the count in the copied packed report. Rebind its receipt and the rig inventory.
  const reportPath = 'outputs/rig/check/build-report.json';
  const receiptPath = 'outputs/rig/check/check-run.json';
  const report = read(reportPath);
  const packed = arr(report.gates).map(obj).find(gate => gate.atlas === 'packed');
  obj(obj(packed).stats).physicsConstraints = 1;
  put(dir, reportPath, report);
  const receipt = read(receiptPath);
  const output = arr(receipt.outputs).map(obj).find(file => file.path === 'build-report.json')!;
  output.sha256 = sha256(readFileSync(join(dir, reportPath)));
  put(dir, receiptPath, receipt);
  const project = read('project.json');
  const rig = obj(obj(project.current).rig);
  const files = treeFiles(dir, 'outputs/rig');
  rig.files = files;
  rig.files_sha256 = outputSetHash(files);
  obj(arr(obj(rig.rebuild).runs)[0]).sha256 = files.find(file => file.path === receiptPath)!.sha256;

  // Keep the synthetic signoff and displayed choice bound to the same rig.
  const target = currentTargetFor(dir, project, 'rig');
  arr(project.signoffs).map(obj).find(signoff => signoff.stage === 'rig-review')!.target = target;
  const post = obj(obj(project.interview).post);
  const guide = obj(byId(arr(post.items), 'post_composition').guide);
  const choice = obj(guide.choice);
  const options = read(String(obj(choice.set).path));
  obj(options.context).target = target;
  const optionsPath = 'specs/direction/synthetic-post-composition.json';
  put(dir, optionsPath, options);
  choice.set = { path: optionsPath, sha256: sha256(readFileSync(join(dir, optionsPath))) };
  put(dir, 'project.json', project);

  const unbudgeted = outputMove(dir, 'direction');
  expect(unbudgeted).toMatchObject({ role: 'producer', command: withoutPhysics.command });
  expect(unbudgeted.act).toContain(`For standalone rig loop images, use ${leadIn}`);
  expect(unbudgeted.act).toContain(`To judge the physics-on seam of this composed take, optionally declare channel_delta, pixels_above and warmup_cap in ${budgetPath}`);
  expect(unbudgeted.act).toContain(startingBudget);
  expect(unbudgeted.act).toContain('A positive warmup_cap lets compose try lead-in periods.');
  expect(unbudgeted.act).toContain('compose command with --loop-seam-bar and --loop-seam-cap');
  expect(unbudgeted.act).toContain('Without measured seam evidence, the physics-on seam is unmeasured.');
  expect(unbudgeted.act).toContain('If the plan promises seamless looping, declare the budget and verify the measured result meets it before claiming the take loops seamlessly.');

  put(dir, budgetPath, { channel_delta: 8, pixels_above: 0, warmup_cap: 12 });
  const budgeted = outputMove(dir, 'direction');
  expect(budgeted.command).toContain(`--out ${directionFrom}${directionSeamArgs} && (status=0; receipt=$(rig-parts compose --verify-motion-seams `);
  expect(budgeted.act).not.toContain(leadIn);
  expect(budgeted.act).not.toContain(budgetPath);
  expect(budgeted.act).not.toContain('physics-on seam is unmeasured');
});

test('#1073 next offers a replacement render when recorded motion is refused for a missing seam report', () => {
  const dir = postFixture('direction');
  const project = JSON.parse(readFileSync(join(dir, 'project.json'), 'utf8')) as JsonObject;
  const motion = (project.current as JsonObject).motion as JsonObject;
  rmSync(join(dir, motionRoot, seamRel), { force: true });
  const files = treeFiles(dir, motionRoot);
  motion.files = files;
  motion.files_sha256 = outputSetHash(files);
  put(dir, 'project.json', project);
  put(dir, budgetPath, policy);
  const next = nextProject(dir, EXAMPLE_NOW);
  expect(next.refusals.map(finding => finding.code)).toEqual(['MOTION_LOOP_SEAM_MISSING']);
  expect(next.moves.find(move => move.field === 'current.motion')?.command).toEndWith(`${flags})`);
  expect(next.moves.some(move => move.command?.includes('rig-parts compose'))).toBe(false);
});

test('#1073 next offers a replacement compose when recorded direction is refused for missing seam evidence', () => {
  const dir = postFixture('direction', true, true);
  const root = 'outputs/direction';
  const checkPath = `${root}/check/check.json`;
  const report = JSON.parse(readFileSync(join(dir, checkPath), 'utf8')) as JsonObject;
  delete report.loop_seam;
  put(dir, checkPath, report);
  const checkHash = sha256(readFileSync(join(dir, checkPath)));
  const project = JSON.parse(readFileSync(join(dir, 'project.json'), 'utf8')) as JsonObject;
  const direction = obj(obj(project.current).direction);
  // Keep the copied motion-seams attestation consistent with the synthetic check report.
  const motionSeamPath = join(dir, root, MOTION_SEAMS_REPORT);
  const { binding_sha256: _binding, ...seams } = obj(JSON.parse(readFileSync(motionSeamPath, 'utf8')));
  obj(seams.sources).check_sha256 = checkHash;
  const binding = sha256(Buffer.from(`${JSON.stringify(seams, null, 1)}\n`));
  const motionSeamReport = Buffer.from(`${JSON.stringify({ ...seams, binding_sha256: binding }, null, 1)}\n`);
  writeFileSync(motionSeamPath, motionSeamReport);
  obj(obj(direction.motion_seams).report).sha256 = sha256(motionSeamReport);
  const files = treeFiles(dir, root);
  direction.files = files;
  direction.files_sha256 = outputSetHash(files);
  direction.report = { path: checkPath, sha256: checkHash };
  put(dir, 'project.json', project);
  put(dir, budgetPath, { channel_delta: 8, pixels_above: 0, warmup_cap: 12 });

  const next = nextProject(dir, EXAMPLE_NOW);
  expect(next.refusals.map(finding => finding.code)).toEqual(['DIRECTION_LOOP_SEAM_MISSING']);
  expect(next.moves.find(move => move.field === 'current.direction')?.command)
    .toContain(`--out ${directionFrom}${directionSeamArgs} && (status=0; receipt=$(rig-parts compose --verify-motion-seams `);
});

test('#1386 next offers a replacement compose when recorded direction lacks motion-seams evidence', () => {
  const dir = postFixture('direction', true, true);
  const project = obj(JSON.parse(readFileSync(join(dir, 'project.json'), 'utf8')));
  const direction = obj(obj(project.current).direction);
  rmSync(join(dir, directionRoot, dirname(MOTION_SEAMS_REPORT)), { recursive: true });
  delete direction.motion_seams;
  const files = treeFiles(dir, directionRoot);
  direction.files = files;
  direction.files_sha256 = outputSetHash(files);
  put(dir, 'project.json', project);

  const next = nextProject(dir, EXAMPLE_NOW);
  expect(next.refusals.map(finding => finding.code)).toEqual(['DIRECTION_MOTION_SEAMS_MISSING']);
  const move = next.moves.find(move => move.field === 'current.direction');
  expect(move?.role).toBe('producer');
  expect(move?.command).toContain(`rig-parts compose --verify-motion-seams ${directionFrom} --motion-seams `);
  expect(next.moves.some(move => move.command?.startsWith('rig-create record direction '))).toBe(false);
});
