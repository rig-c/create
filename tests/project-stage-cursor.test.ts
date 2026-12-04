import { afterEach, expect, test } from 'bun:test';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { asArray, checkProject, isObject } from '../src/check.ts';
import { derivedStatusReader } from '../src/derived-plan.ts';
import { freshProjectRecord } from '../src/init.ts';
import { jobHostStateRoot, jobPrivateRoot } from '../src/job-outbox.ts';
import { nextCommand, type NextReport } from '../src/next.ts';
import { pauseCommand, resumeCommand } from '../src/pause.ts';
import { advanceCommand, stepStatusCommand } from '../src/progress-writers.ts';
import { shellWord } from '../src/shell-word.ts';
import { EXAMPLE_NOW, EXAMPLE_SOURCE_DATE_EPOCH } from '../scripts/example-time.ts';
import { canonicalProjectStage, HISTORICAL_STAGE_VALUES, LEGACY_STAGE_VALUES, PARTS_STEPS, PROJECT_STAGE_ORDER, STAGE_VALUES, stageIndex } from '../src/stages.ts';
import { readTemplate, TEMPLATES_DIR, type JsonObject } from '../src/templates.ts';
import { withPublishedCurrentDirection } from './current-direction-publication-fixture.ts';
import { run } from './helpers.ts';

const now = EXAMPLE_NOW;
const roots: string[] = [];
const records = (value: unknown): JsonObject[] => Array.isArray(value) ? value.filter(isObject) : [];
const read = (dir: string): JsonObject => JSON.parse(readFileSync(join(dir, 'project.json'), 'utf8')) as JsonObject;
const write = (dir: string, project: JsonObject): void => writeFileSync(join(dir, 'project.json'), `${JSON.stringify(project, null, 2)}\n`);
const check = (dir: string, rawStageReport = false) => checkProject(dir, undefined, { now, readOnly: true, rawStageReport });
afterEach(() => {
  for (const dir of roots.splice(0)) {
    rmSync(jobPrivateRoot(dir), { recursive: true, force: true });
    rmSync(jobHostStateRoot(dir), { recursive: true, force: true });
    rmSync(dir, { recursive: true, force: true });
  }
});

function copyExample(example: string): string {
  const dir = mkdtempSync(join(tmpdir(), 'create-stage-cursor-'));
  roots.push(dir);
  cpSync(join(TEMPLATES_DIR, example), dir, { recursive: true });
  if (example === 'example-numbered') renameSync(join(dir, 'example-project.json'), join(dir, 'project.json'));
  return dir;
}

/** Use the current example's real producer bytes before or after it is regenerated for the step cursor. */
function worked(stage: 'parts' | 'rigging' | 'motion', omit: readonly string[] = [], { publicationOnly = false } = {}) {
  const dir = copyExample('example-current');
  const project = read(dir);
  const allMoves = records(project.advances);
  const canonical = allMoves.some(move => move.order === PROJECT_STAGE_ORDER);
  const legacyTarget = { parts: 'parts-review', rigging: 'rigging-interview', motion: 'post-interview' }[stage];
  const index = allMoves.findIndex(move => move.stage === (canonical ? stage : legacyTarget));
  if (index < 0 && stage !== 'parts') throw new Error(`fixture has no advance to ${stage}`);
  project.stage = canonical ? stage : legacyTarget;
  project.advances = allMoves.slice(0, index + 1);
  if (!isObject(project.current)) throw new Error('fixture has no current outputs');
  for (const kind of omit) delete project.current[kind];
  const beforePost = stage !== 'motion' || omit.includes('rig') || omit.includes('motion');
  const omittedSignoffs = new Set([
    ...(omit.includes('rig') ? ['rig-review'] : []),
    ...(omit.includes('direction') ? ['direction-review'] : []),
    ...(beforePost ? ['post-interview'] : []),
  ]);
  project.signoffs = records(project.signoffs).filter(signoff => !omittedSignoffs.has(String(signoff.stage)));
  if (!isObject(project.plan)) throw new Error('fixture has no plan');
  let steps = records(project.plan.steps);
  if (beforePost) {
    if (!isObject(project.interview) || !isObject(project.interview.post)) throw new Error('fixture has no post work');
    for (const item of records(project.interview.post.items)) { item.guide = null; item.history = []; }
    steps = steps.filter(step => step.phase !== 'post');
  }
  if (stage === 'parts') steps = steps.filter(step => PARTS_STEPS.includes(String(step.id)));
  if (stage === 'rigging' && canonical) {
    // The departure snapshot records the work as it stood before the rig was built.
    const departure = allMoves.find(move => move.from_stage === 'rigging' && move.stage === 'motion');
    if (!departure) throw new Error('fixture has no canonical motion departure');
    const at = Date.parse(String(departure.at));
    const statuses = new Map(records(departure.steps_before).map(step => [step.id, step.status]));
    steps = steps.flatMap(step => {
      const status = statuses.get(step.id);
      if (status === undefined) return [];
      const status_history = records(step.status_history).filter(event => Date.parse(String(event.at)) <= at);
      return [{ ...step, status, status_history }];
    });
  }
  if (publicationOnly) {
    // Isolate the general publication gate from planned output prerequisites.
    steps = steps.filter(step => step.id !== 'motion' && (step.id !== 'constraints' || !omit.includes('rig')));
  }
  project.plan.steps = steps;
  write(dir, project);
  const partsCheck = allMoves.map(move => move.parts_check).find(isObject);
  if (!partsCheck) throw new Error('current example has no bound parts-check report');
  return { dir, partsCheck, partsFlags: ['--parts-check', String(partsCheck.path), '--parts', String(partsCheck.parts)] };
}

function refuseWithoutWrite(dir: string, code: string, action: () => unknown, message?: string): void {
  const file = join(dir, 'project.json');
  const before = readFileSync(file);
  expect(action).toThrow(expect.objectContaining({ code, ...(message ? { message: expect.stringContaining(message) } : {}) }));
  expect(readFileSync(file)).toEqual(before);
}

function motionStep(project: JsonObject): JsonObject {
  const step = records(isObject(project.plan) ? project.plan.steps : undefined).find(row => row.id === 'motion');
  if (!step) throw new Error('fixture has no motion plan row');
  return step;
}

function staleMotionContact(dir: string): () => void {
  const path = join(dir, 'outputs/motion/idle@1fps/contact.png');
  const original = readFileSync(path);
  writeFileSync(path, Buffer.concat([original, Buffer.from('\n')]));
  return () => writeFileSync(path, original);
}

const oldStages = [
  ['interview', 'parts'], ['plan-approved', 'parts'], ['parts', 'parts'], ['parts-review', 'parts'],
  ['rigging-interview', 'rigging'], ['rigging', 'rigging'], ['rig-review', 'rigging'],
  ['post-interview', 'motion'], ['post', 'motion'], ['direction-review', 'direction'],
  ['accepted', 'accepted'], ['paused', 'paused'],
] as const;

test('check publishes the conservative project cursor for every historical stage', () => {
  const project = readTemplate('project.json');
  expect(project).toMatchObject({ stage: 'parts', stage_values: ['parts', 'rigging', 'motion', 'direction', 'accepted', 'paused'] });
  for (const [old, current] of oldStages) {
    const candidate = { ...project, stage: old, stage_values: [...HISTORICAL_STAGE_VALUES] };
    expect(canonicalProjectStage(old)).toBe(current);
    const options = { now, readOnly: true, recordPublication: true };
    const report = checkProject(TEMPLATES_DIR, candidate, options);
    const raw = checkProject(TEMPLATES_DIR, candidate, { ...options, rawStageReport: true });
    expect(report).toEqual({
      ...raw,
      stage: current,
      effective_stage: old === 'paused' ? canonicalProjectStage(raw.effective_stage) ?? null : current,
    });
    expect(raw.stage).toBe(old);
    if (old !== 'paused') expect(raw.effective_stage).toBe(old);
  }
  expect(canonicalProjectStage('motion')).toBe('motion');
  expect(canonicalProjectStage('direction')).toBe('direction');
  expect(canonicalProjectStage('toString')).toBeUndefined();
  expect(canonicalProjectStage({ stage: 'parts' })).toBeUndefined();
  expect(stageIndex('plan-approved')).toBeLessThan(stageIndex('parts-review'));
  expect(stageIndex('post-interview')).toBeLessThan(stageIndex('post'));
});

test('the cursor list and both exact historical lists are accepted', () => {
  const project = readTemplate('project.json');
  for (const stage_values of [STAGE_VALUES, HISTORICAL_STAGE_VALUES, LEGACY_STAGE_VALUES]) {
    const report = checkProject(TEMPLATES_DIR, { ...project, stage_values: [...stage_values] }, { now, readOnly: true });
    expect(report.warnings.map(warning => warning.code)).not.toContain('STAGE_VALUES_STALE');
  }
  const report = checkProject(TEMPLATES_DIR, { ...project, stage_values: [...HISTORICAL_STAGE_VALUES, null] }, { now, readOnly: true });
  expect(report.warnings.map(warning => warning.code)).toContain('STAGE_VALUES_STALE');
});

test('open canonical Parts uses the initial interview phase and completed or historical Parts keeps its phase', () => {
  const fresh = freshProjectRecord('synthetic', now);
  const options = { now, readOnly: true, recordPublication: true };
  const reference = 'interview.framing[reference].answer';
  const publicReport = checkProject(TEMPLATES_DIR, fresh, options);
  expect(publicReport).toMatchObject({ stage: 'parts', effective_stage: 'parts' });
  expect(publicReport.refusals).toContainEqual(expect.objectContaining({ code: 'INTERVIEW_INCOMPLETE', path: reference }));
  expect(checkProject(TEMPLATES_DIR, fresh, { ...options, rawStageReport: true }).effective_stage).toBe('interview');

  const worked = readTemplate('example-current/project.json');
  if (!isObject(worked.current) || !isObject(worked.plan)) throw new Error('fixture has no completed Parts');
  const historical = JSON.parse(readFileSync(join(import.meta.dir, 'fixtures/legacy-current-example/project.json'), 'utf8')) as JsonObject;
  if (!isObject(historical.plan)) throw new Error('fixture has no historical plan rows');
  const completedSteps = records(historical.plan.steps).filter(step => step.id === 'assemble' || step.id === 'seethrough');
  for (const candidate of [
    { ...fresh, current: { parts: worked.current.parts! } },
    { ...fresh, plan: { steps: completedSteps } },
    { ...fresh, stage_values: [...HISTORICAL_STAGE_VALUES] },
  ]) {
    const raw = checkProject(TEMPLATES_DIR, candidate, { ...options, rawStageReport: true });
    expect(raw.effective_stage).toBe('parts');
    expect(raw.refusals).toContainEqual(expect.objectContaining({ code: 'FRAMING_SILENT', path: reference }));
  }
});

test('advance validates the current parts evidence and writes a canonical parts exit', () => {
  const { dir, partsCheck, partsFlags } = worked('parts', ['rig', 'motion', 'direction']);
  const before = read(dir);
  refuseWithoutWrite(dir, 'STAGE_UNKNOWN', () => advanceCommand(['rigging-interview', dir], now));
  refuseWithoutWrite(dir, 'PROGRESS_OPTION_INVALID', () => advanceCommand(['paused', dir], now));
  refuseWithoutWrite(dir, 'PARTS_CHECK_MISSING', () => advanceCommand(['rigging', dir], now));
  expect(advanceCommand(['rigging', dir, ...partsFlags], now).exit).toBe(0);
  const after = read(dir);
  expect(after).toMatchObject({ stage: 'rigging', stage_values: [...STAGE_VALUES], signoffs: before.signoffs });
  const moves = records(after.advances);
  expect(asArray(after.advances).slice(0, -1)).toEqual(asArray(before.advances));
  expect(moves.at(-1)).toMatchObject({
    from_stage: 'parts', stage: 'rigging', order: PROJECT_STAGE_ORDER,
    parts_check: partsCheck,
  });
  expect(check(dir)).toMatchObject({ stage: 'rigging', effective_stage: 'rigging' });
  expect(check(dir, true)).toMatchObject({ stage: 'rigging', effective_stage: 'rigging-interview' });
  expect(check(dir).refusals.map(finding => finding.code)).not.toContain('STAGE_MOVE_UNLINKED');

  // The date exemption applies only to receipts from the historical order.
  const last = moves.at(-1)!;
  delete last.parts_check;
  last.at = '2026-11-07T00:00:00Z';
  write(dir, after);
  expect(check(dir).refusals).toContainEqual(expect.objectContaining({ code: 'PARTS_CHECK_MISSING' }));
});

test('a canonical writer links to the sealed historical chain and preserves prior raw IDs', () => {
  const dir = copyExample('example-chain/checkpoints/3-rig-review');
  const before = read(dir);
  expect(before.stage).toBe('rig-review');
  expect(advanceCommand(['motion', dir], now).exit).toBe(0);
  const after = read(dir);
  const moves = records(after.advances);
  expect(after.signoffs).toEqual(before.signoffs);
  expect(asArray(after.advances).slice(0, -1)).toEqual(asArray(before.advances));
  expect(moves.at(-1)).toMatchObject({ from_stage: 'rigging', stage: 'motion', order: PROJECT_STAGE_ORDER });
  expect([...check(dir).refusals, ...check(dir).warnings]).not.toContainEqual(expect.objectContaining({ code: 'STAGE_MOVE_UNLINKED' }));

  // The old stages occupy the same new bucket, but their historical link must still match exactly.
  const historicMove = moves[1]!;
  historicMove.from_stage = 'interview';
  write(dir, after);
  expect(check(dir).warnings).toContainEqual(expect.objectContaining({ code: 'STAGE_MOVE_UNLINKED', path: 'advances[1]' }));
});

test('motion starts before a rig exists and direction checks both the rig and the motion', () => {
  const publicationOnly = { publicationOnly: true };
  const { dir } = worked('rigging', ['rig', 'motion', 'direction'], publicationOnly);
  expect(advanceCommand(['motion', dir], now).exit).toBe(0);
  expect(check(dir, true)).toMatchObject({ stage: 'motion', effective_stage: 'rigging' });
  refuseWithoutWrite(dir, 'JOB_PUBLICATION_INVALID', () => advanceCommand(['direction', dir], now + 1000), 'current.rig');

  const { dir: rigOnly } = worked('motion', ['motion', 'direction'], publicationOnly);
  expect(advanceCommand(['motion', rigOnly], now).exit).toBe(0);
  expect(check(rigOnly, true)).toMatchObject({ stage: 'motion', effective_stage: 'rig-review' });
  refuseWithoutWrite(rigOnly, 'JOB_PUBLICATION_INVALID', () => advanceCommand(['direction', rigOnly], now + 1000), 'current.motion');

  const { dir: withMotion } = worked('motion', [], publicationOnly);
  const restore = staleMotionContact(withMotion);
  refuseWithoutWrite(withMotion, 'JOB_PUBLICATION_INVALID', () => advanceCommand(['direction', withMotion], now), 'current.motion');
  restore();
  expect(advanceCommand(['direction', withMotion], now).exit).toBe(0);
  expect(check(withMotion)).toMatchObject({ stage: 'direction', effective_stage: 'direction', refusals: [] });
});

test('a completed explicit motion row refuses a stale moved frame until its original bytes are restored', () => {
  const { dir } = worked('motion');
  const project = read(dir);
  const step = motionStep(project);
  Object.assign(step, { does: 'Render the motion.', produces: 'Verified motion frames.' });
  write(dir, project);
  expect(stepStatusCommand(['motion', 'in-progress', dir, '--by', 'agent'], now - 2_000).exit).toBe(0);
  expect(stepStatusCommand(['motion', 'done', dir, '--by', 'agent'], now - 1_000).exit).toBe(0);
  const restore = staleMotionContact(dir);
  refuseWithoutWrite(dir, 'PLANNED_MOTION_RENDER_MISSING', () => advanceCommand(['direction', dir], now), 'plan.steps[motion]');
  restore();
  expect(advanceCommand(['direction', dir], now).exit).toBe(0);
  expect(check(dir)).toMatchObject({ stage: 'direction', effective_stage: 'direction', refusals: [] });
});

test('a compact motion row goes pending on a stale moved frame and next rebuilds and records it', () => {
  const dir = realpathSync(worked('motion').dir);
  const status = () => {
    const project = read(dir);
    return derivedStatusReader(dir, project, now)(motionStep(project));
  };
  expect(status()).toBe('done');
  staleMotionContact(dir);
  expect(status()).toBe('pending');
  refuseWithoutWrite(dir, 'PLANNED_STEP_INCOMPLETE', () => advanceCommand(['direction', dir], now),
    `Render the current rig and run rig-create record motion ${shellWord(dir)} --from <render-out>`);

  const result = nextCommand([dir, '--json'], now);
  expect(result.exit, result.stderr).toBe(0);
  const report = JSON.parse(result.stdout) as NextReport;
  const move = report.moves.find(entry => entry.field === 'current.motion');
  const command = move?.runnable_command ?? move?.command;
  if (!command) throw new Error(`next did not offer a runnable motion repair: ${JSON.stringify({ refusals: report.refusals, move })}`);
  expect(command).toContain('rigc render --candidate ../rig/check/build --out .');
  expect(command).toContain(`rig-create record motion ${shellWord(dir)} --from outputs/motion.next`);
  expect(nextCommand([dir], now).stdout).toContain(command);

  const frames = JSON.parse(readFileSync(join(dir, 'outputs/motion/frames.json'), 'utf8')) as JsonObject;
  const samples = records(frames.sets)[0];
  if (typeof samples?.fps !== 'number' || typeof samples.animation !== 'string') {
    throw new Error('fixture has no recorded animation or frame rate');
  }
  const concrete = command.replaceAll("'<frames-per-second>'", shellWord(String(samples.fps)));
  expect(concrete).toContain(`--animation ${shellWord(samples.animation)} --fps ${samples.fps}`);
  expect(concrete).not.toMatch(/<[^>]+>/);

  // Run the advertised commands with the checkout's real producer and clocked writer.
  const bin = join(dir, 'test-bin');
  mkdirSync(bin);
  const commands = {
    rigc: [process.execPath, join(import.meta.dir, '../node_modules/@rig-c/core/bin/rigc.cjs')],
    'rig-create': [process.execPath, join(import.meta.dir, 'cli-at.ts'), new Date(now).toISOString()],
  };
  for (const [tool, argv] of Object.entries(commands)) {
    writeFileSync(join(bin, tool), `#!/bin/sh\nexec ${argv.map(shellWord).join(' ')} "$@"\n`, { mode: 0o700 });
  }
  const replay = run(['/bin/sh', '-c', concrete], dir, {
    ...process.env, PATH: [bin, dirname(process.execPath), process.env.PATH].join(delimiter), SOURCE_DATE_EPOCH: EXAMPLE_SOURCE_DATE_EPOCH,
  });
  expect(replay.code, `${replay.stdout}\n${replay.stderr}`).toBe(0);
  expect(status()).toBe('done');
  expect(advanceCommand(['direction', dir], now + 1_000).exit).toBe(0);
  const after = check(dir);
  expect(after.stage).toBe('direction');
  expect([...after.refusals, ...after.warnings].map(finding => finding.code)).not.toContain('PLANNED_MOTION_RENDER_MISSING');
}, 30_000);

test('step-status normalizes only the cursor and retains an overlapping historical phase', () => {
  const dir = copyExample('example-chain/checkpoints/4-direction-post');
  const before = read(dir);
  expect(stepStatusCommand(['composition', 'in-progress', dir, '--by', 'agent'], now).exit).toBe(0);
  expect(read(dir)).toMatchObject({
    stage: 'motion', stage_values: [...STAGE_VALUES], advances: before.advances, signoffs: before.signoffs,
  });
  expect(check(dir)).toMatchObject({ stage: 'motion', effective_stage: 'motion' });
  expect(check(dir, true)).toMatchObject({ stage: 'motion', effective_stage: 'post' });
});

test('pause and resume write canonical motion endpoints', () => {
  const { dir } = worked('motion');
  const before = read(dir);
  const words = join(dir, 'pause-words.txt');
  writeFileSync(words, 'Pause this synthetic run.\n');
  const args = [dir, '--by', 'owner', '--verbatim-file', words];
  expect(pauseCommand(args, now).exit).toBe(0);
  expect(read(dir)).toMatchObject({
    stage: 'paused', stage_values: [...STAGE_VALUES], advances: before.advances, signoffs: before.signoffs,
    pauses: [{ stage: 'paused', from_stage: 'motion', order: PROJECT_STAGE_ORDER, signoff: null }],
  });
  expect(check(dir)).toMatchObject({ stage: 'paused', effective_stage: 'motion' });
  refuseWithoutWrite(dir, 'RESUME_STAGE_MISMATCH', () => resumeCommand(['post', ...args], now + 1000));
  expect(resumeCommand(['motion', ...args], now + 1000).exit).toBe(0);
  expect(asArray(read(dir).pauses).at(-1)).toMatchObject({ from_stage: 'paused', stage: 'motion', order: PROJECT_STAGE_ORDER });
  expect(check(dir)).toMatchObject({ stage: 'motion', effective_stage: 'motion', refusals: [] });
});

test('resume uses the latest pause at a tied clock time and refuses an unreadable origin', () => {
  const { dir } = worked('motion');
  const words = join(dir, 'pause-words.txt');
  writeFileSync(words, 'Pause this synthetic run.\n');
  const args = [dir, '--by', 'owner', '--verbatim-file', words];
  expect(pauseCommand(args, now).exit).toBe(0);
  expect(resumeCommand(['motion', ...args], now).exit).toBe(0);
  expect(advanceCommand(['direction', dir], now).exit).toBe(0);
  expect(pauseCommand(args, now).exit).toBe(0);
  const paused = read(dir);
  expect(resumeCommand(['direction', ...args], now).exit).toBe(0);
  expect(read(dir).stage).toBe('direction');

  records(paused.pauses).at(-1)!.from_stage = 'unknown';
  write(dir, paused);
  refuseWithoutWrite(dir, 'PAUSE_MALFORMED', () => resumeCommand(['parts', ...args], now));
});

test('acceptance normally requires direction', async () => {
  const { dir } = worked('motion');
  refuseWithoutWrite(dir, 'ADVANCE_ACCEPTED_INCOMPLETE', () => advanceCommand(['accepted', dir], now), 'advance direction');
  expect(advanceCommand(['direction', dir], now).exit).toBe(0);
  await withPublishedCurrentDirection(dir, now, () => {
    expect(advanceCommand(['accepted', dir], now + 1000).exit).toBe(0);
  });
  expect(check(dir)).toMatchObject({ stage: 'accepted', effective_stage: 'accepted', refusals: [] });

}, 70_000);

test('the sealed historical direction boundary still requires its numbered evidence', () => {
  const historical = copyExample('example-numbered');
  const project = read(historical);
  expect(check(historical).refusals).toEqual([]);
  const historicalMoves = structuredClone(project.advances);
  delete project.direction_contract;
  write(historical, project);
  expect(read(historical).advances).toEqual(historicalMoves);
  expect(check(historical).refusals).toContainEqual(expect.objectContaining({
    code: 'DIRECTION_REVIEW_POST_MISSING', path: 'advances[8]',
  }));
});

test('the historical no-post path may accept directly from motion', () => {
  const { dir } = worked('motion', ['direction']);
  const project = read(dir);
  project.signoffs = records(project.signoffs).filter(signoff => signoff.stage !== 'post-interview');
  if (!isObject(project.interview) || !isObject(project.interview.post)) throw new Error('fixture has no post interview');
  for (const item of records(project.interview.post.items)) {
    item.guide = { not_applicable: true, because: 'This project needs no post work.', by: 'owner', at: new Date(now - 1000).toISOString() };
  }
  if (!isObject(project.plan)) throw new Error('fixture has no plan');
  project.plan.steps = records(project.plan.steps).filter(step => step.phase !== 'post');
  write(dir, project);
  expect(advanceCommand(['accepted', dir], now).exit).toBe(0);
  expect(records(read(dir).advances).at(-1)).toMatchObject({
    from_stage: 'motion', stage: 'accepted', order: PROJECT_STAGE_ORDER, post_not_passed: true,
  });
  expect(check(dir)).toMatchObject({ stage: 'accepted', effective_stage: 'accepted', refusals: [] });
});
