import { expect, test } from 'bun:test';
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { CORRECTION_LEGACY_VIEW_SINCE } from '../src/corrections.ts';
import { sha256, treeFiles } from '../src/current.ts';
import { nextCommand, type NextReport } from '../src/next.ts';
import { recordCommand } from '../src/record.ts';
import { PROJECT_STAGE_ORDER } from '../src/stages.ts';
import type { JsonObject } from '../src/templates.ts';
import { amendCommand, checkProject, correctionCommand, directionCommand, TEST_NOW, testClock } from './clock.ts';
import { arr, obj, step } from './fixtures.ts';
import { ownerChatArgs, tempDir } from './helpers.ts';
import { seedStoredVerdict } from './historical-review-fixture.ts';
import { seedRetainedDirectionPost } from './numbered-seed.ts';

const feedbackPath = 'versions[v3].verdicts[0]';

function expectDeferredDirectionFeedback(dir: string, version: number, ...verdicts: number[]): NextReport {
  const current = JSON.parse(nextCommand([dir, '--json'], testClock.now()).stdout) as NextReport;
  const human = nextCommand([dir], testClock.now()).stdout;
  const flags = verdicts.map(index => `--answers-feedback ${version}:${index}`).join(' ');
  const command = `rig-create record direction ${dir} --from outputs/direction.next --direction specs/direction/direction.json ${flags}`;
  const { moves, awaits, refusals } = current;
  expect({ moves, awaits, refusals }).not.toEqual({ moves: [], awaits: [], refusals: [] });
  expect(current).toMatchObject({ stage: 'accepted', effective_stage: 'accepted', accepted: false, refusals: [] });
  expect(current.moves.some(move => /\bdirection write \d|--answers(?:-feedback)? \d+:\d/.test(move.command ?? ''))).toBe(false);
  const routes = current.moves.filter(move => move.field === 'current.direction');
  expect(routes).toHaveLength(1);
  const route = routes[0]!;
  expect(route).toMatchObject({ role: 'agent', awaits: 'current.direction', command: null });
  for (const index of verdicts) expect(route.act).toContain(`project.json.versions[v${version}].verdicts[${index}]`);
  expect([...route.act.matchAll(/--answers-feedback (\d+:\d+)/g)].map(match => match[1]))
    .toEqual(verdicts.map(index => `${version}:${index}`));
  expect(route.act).toEndWith(`\n    ${command}`);
  expect(current.awaits).toContain('current.direction');
  expect(human.split('\n')[0]).toEndWith('stage: accepted');
  expect(human).toContain(`  [agent] (current.direction -> current.direction) ${route.act}`);
  return current;
}

test('#1106 next routes a live numbered direction bounce through current outputs after adoption', () => {
  const dir = join(tempDir('next-direction-feedback-'), 'project');
  cpSync(join(import.meta.dir, '../templates/example-chain'), dir, { recursive: true });
  const recordPath = join(dir, 'project.json');
  const readNext = (): NextReport => JSON.parse(nextCommand([dir, '--json'], testClock.now()).stdout) as NextReport;

  try {
    testClock.set(TEST_NOW);
    expect(readNext()).toMatchObject({ stage: 'accepted', effective_stage: 'accepted', accepted: true, refusals: [], awaits: [], moves: [] });

    const words = join(dir, 'evidence/revise-direction.txt');
    writeFileSync(words, 'Keep the push-in and make its camera move gentler.\n');
    const input = 'evidence/direction-revision.json';
    const direction = JSON.parse(readFileSync(join(dir, 'evidence/direction-input.json'), 'utf8')) as JsonObject;
    obj(arr(obj(direction.camera).keys)[1]).box = { x: -61, y: 3, width: 122, height: 122 };
    writeFileSync(join(dir, input), `${JSON.stringify(direction, null, 2)}\n`);
    expect(amendCommand(['direction-review', dir, '--kind', 'motion-track', '--target', 'camera', '--change', input,
      '--by', 'user', ...ownerChatArgs(words)]).exit).toBe(0);
    testClock.set(TEST_NOW + 1_000);
    expect(seedRetainedDirectionPost(['write', '3', dir, '--file', input, '--rig', '1'], testClock.now()).exit).toBe(0);
    const bounce = join(dir, 'evidence/direction-bounce.txt');
    writeFileSync(bounce, 'Hold the wide view longer before the push-in.\n');
    testClock.set(TEST_NOW + 2_000);
    seedStoredVerdict(dir, 3, { review: 'direction-review', verdict: 'bounced', by: 'user',
      at: testClock.now(), verbatim: readFileSync(bounce, 'utf8'), source: 'synthetic review' });
    const checked = checkProject(dir);
    expect(checked).toMatchObject({ stage: 'accepted', effective_stage: 'direction', refusals: [] });
    expect(checked.warnings).toContainEqual(expect.objectContaining({ code: 'FEEDBACK_OPEN', path: feedbackPath }));

    const numbered = readNext();
    expect(numbered).toMatchObject({ accepted: false, refusals: [], awaits: ['signoffs[stage=direction-review]', 'versions'] });
    expect(numbered.moves).toEqual([
      expect.objectContaining({
        role: 'human', field: 'amendments[0]', awaits: 'signoffs[stage=direction-review]', command: null,
        act: expect.stringContaining('NUMBERED_ACT_RETIRED: The direction-review approval at signoffs[7] lapsed after amendments[0] (camera).'),
        lapse: expect.objectContaining({
          code: 'AMENDED_STEP', amendment_id: 'camera', source_field: 'amendments[0]', target_field: 'signoffs[7]',
        }),
      }),
      expect.objectContaining({
        role: 'agent', field: 'versions', awaits: 'versions', command: null,
        act: expect.stringContaining('NUMBERED_ACT_RETIRED: Numbered scenes and posts are read-only.'),
      }),
    ]);
    expect(numbered.moves[0]).not.toHaveProperty('review_act');

    // The chain binds a rig model, but never registered adoptable parts, motion, or compose output trees.
    // Adopting the rig alone switches next away from numbered verdict moves.
    const beforeAdoption = JSON.parse(readFileSync(recordPath, 'utf8')) as JsonObject;
    testClock.set(TEST_NOW + 3_000);
    expect(recordCommand(['rig', dir, '--adopt'], testClock.now()).exit).toBe(0);
    expect(directionCommand(['--adopt', dir]).exit).toBe(0);
    expect(correctionCommand(['--adopt', dir]).exit).toBe(0);
    const adoptedBytes = readFileSync(recordPath);
    const adopted = JSON.parse(adoptedBytes.toString('utf8')) as JsonObject;
    expect(adopted).toMatchObject({ versions: beforeAdoption.versions, current: { rig: { adopted: { version: 1 } } } });

    const model = 'derived/review/v1/out/check/build/skeleton.model.json';
    const captureAt = new Date(Date.parse(CORRECTION_LEGACY_VIEW_SINCE) - 1).toISOString();
    const pending = { ...adopted, corrections: [{ schema: 'rig-create/correction@1', id: 'legacy-open', path: 'described',
      stage: 'rig-review', at: captureAt, by: 'user', verbatim: 'Review the retained rig.',
      on: { kind: 'rig', n: 1, config: obj(obj(arr(adopted.versions)[0]).provenance).config!, model: { path: model, sha256: sha256(readFileSync(join(dir, model))) } },
      artifact: { kind: 'description' }, outcome: null, resolves: null }] };
    const pendingReport = checkProject(dir, pending);
    expect(pendingReport.refusals).toContainEqual(expect.objectContaining({
      code: 'CORRECTION_PENDING', path: 'corrections[legacy-open]',
    }));
    expect(pendingReport.warnings).toContainEqual(expect.objectContaining({ code: 'CORRECTION_LEGACY_PENDING', path: 'corrections[0]' }));
    const current = expectDeferredDirectionFeedback(dir, 3, 0);
    expect(current.moves.some(move => move.field === 'current.rig')).toBe(false);
    expect(current.moves).toContainEqual(expect.objectContaining({ field: 'current.motion',
      command: expect.stringContaining('rigc render --candidate outputs/v1/out/check/build') }));
    expect(current.moves.find(move => move.field === 'current.direction')?.act).toContain('SCENE_CURRENT_MOTION_REQUIRED');
    expect(readFileSync(recordPath)).toEqual(adoptedBytes);

    const secondBounce = join(dir, 'evidence/direction-bounce-follow-up.txt');
    writeFileSync(secondBounce, 'Keep the framing steady at the end.\n');
    testClock.set(TEST_NOW + 4_000);
    seedStoredVerdict(dir, 3, { review: 'direction-review', verdict: 'bounced', by: 'user',
      at: testClock.now(), verbatim: readFileSync(secondBounce, 'utf8'), source: 'synthetic review' });
    const repeatedBytes = readFileSync(recordPath);
    expectDeferredDirectionFeedback(dir, 3, 0, 1);
    expect(readFileSync(recordPath)).toEqual(repeatedBytes);
  } finally {
    testClock.reset();
  }
});

test('#1114 next offers adoption and a render from the adopted rig when current-path post needs motion', () => {
  const dir = join(tempDir('next-adopted-rig-motion-'), 'project');
  cpSync(join(import.meta.dir, '../templates/example-current'), dir, { recursive: true });
  const recordPath = join(dir, 'project.json');
  const project = JSON.parse(readFileSync(recordPath, 'utf8')) as JsonObject;
  const current = obj(project.current);
  const advances = arr(project.advances).map(obj);
  // Exercise adoption on the earlier workflow, which can reuse a retained numbered rig.
  const oldSteps = arr(advances.at(-1)?.steps_before).map(obj);
  delete project.created_at;
  for (const row of arr(obj(project.plan).steps).map(obj)) {
    if (row.phase === 'rig') row.status = oldSteps.find(snapshot => snapshot.id === row.id)?.status ?? 'pending';
  }
  const motionArrival = advances.findIndex(move => move.order === PROJECT_STAGE_ORDER && move.stage === 'motion');
  if (motionArrival < 0) throw new Error('worked example has no canonical motion arrival');
  project.stage = 'motion';
  project.advances = advances.slice(0, motionArrival + 1);
  const retainSignoff = (row: JsonObject) => !['rig-review', 'post-interview', 'direction-review'].includes(String(row.stage));
  project.signoffs = arr(project.signoffs).map(obj).filter(retainSignoff);
  for (const advance of arr(project.advances).map(obj)) {
    advance.signoffs_before = arr(advance.signoffs_before).map(obj).filter(retainSignoff);
    if (advance.signoff !== null && !retainSignoff(obj(advance.signoff))) advance.signoff = null;
  }
  // Keep the post picks and their shown rig snapshot without the optional rig signature.
  for (const item of arr(obj(obj(project.interview).post).items).map(obj)) {
    const binding = obj(obj(obj(item.guide).choice).set);
    const path = join(dir, String(binding.path));
    const set = JSON.parse(readFileSync(path, 'utf8')) as JsonObject;
    delete obj(set.context).signoff_at;
    const bytes = `${JSON.stringify(set, null, 2)}\n`;
    writeFileSync(path, bytes);
    binding.sha256 = sha256(bytes);
  }
  for (const step of arr(obj(project.plan).steps).map(obj)) {
    if (step.phase !== 'post' || !Array.isArray(step.status_history)) continue;
    step.status = 'in-progress';
    step.status_history = arr(step.status_history).slice(0, 1);
  }
  // This scenario needs its first render. Retain the writer's start event.
  const motion = step(project, 'motion');
  if (Array.isArray(motion.status_history)) {
    const start = obj(motion.status_history[0]);
    expect(start).toMatchObject({ from_status: 'pending', status: 'in-progress' });
    motion.status_history = [start];
  }
  motion.status = 'in-progress';
  delete current.motion;
  delete current.direction;
  rmSync(join(dir, 'specs/motion/loop-seam.json'), { force: true });
  const save = () => writeFileSync(recordPath, `${JSON.stringify(project, null, 2)}\n`);
  const motionMoves = () => {
    const report = JSON.parse(nextCommand([dir, '--json'], TEST_NOW).stdout) as NextReport;
    expect(report).toMatchObject({ stage: 'motion', effective_stage: 'motion', refusals: [] });
    expect(report.open_direction_comments).toBeUndefined();
    expect(report.moves.filter(move => move.field === 'current.rig'
      && !move.command?.startsWith(`rig-create job open ${dir} --current rig `))).toEqual([]);
    return report.moves.filter(move => move.field === 'current.motion');
  };
  const render = (build: string) => `(cd ${dir} && rigc render --candidate ${build} --out outputs/motion.next --animation idle --fps '<frames-per-second>')`;
  save();
  expect(motionMoves().map(move => move.command)).toEqual([render('outputs/rig/check/build')]);

  const build = 'outputs/v1/out/check/build';
  const idle = 'outputs/v1/idle';
  mkdirSync(join(dir, dirname(build)), { recursive: true });
  cpSync(join(dir, 'outputs/rig/check/build'), join(dir, build), { recursive: true });
  cpSync(join(dir, 'outputs/motion'), join(dir, idle), { recursive: true });
  project.versions = [{ n: 1, kind: 'rig', pre_interview: true, original_n: 1, original_verdicts: [], verdicts: [],
    at: '2026-11-01T00:00:00.000Z', built_by: 'agent', built_with: {}, outputs: [...treeFiles(dir, build), ...treeFiles(dir, idle)] }];
  delete current.rig;
  save();
  expect(recordCommand(['rig', dir, '--adopt'], TEST_NOW).exit).toBe(0);
  expect(motionMoves().map(move => [move.role, move.command])).toEqual([
    ['agent', `rig-create record motion --adopt ${dir}`],
    ['producer', render(build)],
  ]);
});
