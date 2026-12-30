import { afterEach, expect, test } from 'bun:test';
import { cpSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { checkProject } from '../src/check.ts';
import { nextProject } from '../src/next.ts';
import { INTERVIEW_VALUE_UNANSWERED_SINCE } from '../src/step-plans.ts';
import type { JsonObject } from '../src/templates.ts';
import { main } from '../src/cli.ts';
import { advanceCommand, interviewCommand, planCommand, testClock } from './clock.ts';
import { arr, obj } from './fixtures.ts';
import { tempDir } from './helpers.ts';
import { withPartsCheck } from './parts-check-fixture.ts';
import { REPO, quiet, freshProject, refusalOf, proposeParts, decide, PARTS_PLAN, cli } from './step-plans-fixture.ts';

afterEach(() => testClock.reset());

test('#1323 check and advance refuse unanswered code-read values by code until interview-decision records them', () => {
  const dir = freshProject();
  cpSync(join(REPO, 'templates/example-current/package.json'), join(dir, 'package.json'));
  expect(cli(['input', 'painting', 'inputs/painting.png', dir]).code).toBe(0);
  expect(cli(['owner-language', 'set', 'en', dir]).code).toBe(0);

  proposeParts(dir, PARTS_PLAN);
  const nextAtParts = nextProject(dir, testClock.now());
  expect(nextAtParts.awaits).toEqual(expect.arrayContaining([
    'interview.framing[rig_type].answer',
    'interview.waypoints[assemble].guide',
  ]));

  const checked = interviewCommand(['--check', dir]);
  expect(checked.exit).toBe(1);
  expect(checked.stdout).not.toContain('clean:');
  const report = checkProject(dir, undefined, { now: testClock.now() });
  expect(report.refusals.map(r => [r.code, r.path])).toEqual([
    ['INTERVIEW_VALUE_UNANSWERED', 'interview.framing[rig_type].answer'],
    ['INTERVIEW_VALUE_UNANSWERED', 'interview.waypoints[assemble].guide'],
  ]);
  expect(report.refusals[0]?.message).toContain('rig-create interview-decision rig_type');
  expect(report.refusals[1]?.message).toContain('rig-create interview-decision assemble');

  // The composed example uses the same synthetic painting as freshProject.
  cpSync(join(REPO, 'templates/example-composed-direction/inputs/source/layers'), join(dir, 'inputs/layers'), { recursive: true });
  expect(cli(['derived', 'add', dir, '--source', 'inputs/painting.png', '--file', 'inputs/layers']))
    .toEqual({ code: 0, stderr: '' });

  for (const [id, order] of [['seethrough', '1'], ['assemble', '2']] as const) {
    expect(cli(['plan', 'add', id, dir, '--by', 'agent', '--phase', 'rig', '--order', order, '--does', 'work', '--produces', 'result',
      '--rests-on', id, '--bar', '1 px']).code).toBe(0);
    for (const status of ['in-progress', 'done']) {
      testClock.set(testClock.now() + 1000);
      expect(cli(['step-status', id, status, dir, '--by', 'agent']).code).toBe(0);
    }
  }
  const partsFlags = withPartsCheck(dir);

  const projectFile = join(dir, 'project.json');
  const beforePartsAdvance = readFileSync(projectFile);
  const refusedPartsAdvance = refusalOf(() => advanceCommand(['rigging', dir, ...partsFlags]));
  expect(refusedPartsAdvance.code).toBe('INTERVIEW_VALUE_UNANSWERED');
  expect(refusedPartsAdvance.message).toContain('rig-create interview-decision');
  expect(readFileSync(projectFile)).toEqual(beforePartsAdvance);

  testClock.set(testClock.now() + 1000);
  decide(dir, 'rig_type', 'character.idle', 'This is a standing character with an idle loop.');
  testClock.set(testClock.now() + 1000);
  decide(dir, 'assemble', { project: 'core', ground: 'plain' }, 'The parts are projected from their core masks on a plain ground.');

  const cleanParts = interviewCommand(['--check', dir]);
  expect(cleanParts.exit).toBe(0);
  expect(cleanParts.stdout).toContain('clean: 0 warnings; the record is complete for stage parts');
  expect(advanceCommand(['rigging', dir, ...partsFlags]).exit).toBe(0);
  expect(JSON.parse(readFileSync(projectFile, 'utf8')).stage).toBe('rigging');

  const riggingPlan = 'Keep the painted view. Keep the synthetic torso rigid.\n';
  const motionPlan = 'Give the synthetic body a four-second loop.\n';
  writeFileSync(join(dir, 'plans/rigging.md'), riggingPlan);
  writeFileSync(join(dir, 'plans/motion.md'), motionPlan);
  testClock.set(testClock.now() + 1000);
  expect(planCommand(['propose', 'rigging', dir, '--file', 'plans/rigging.md', '--by', 'agent']).exit).toBe(0);
  testClock.set(testClock.now() + 1000);
  expect(planCommand(['propose', 'motion', dir, '--file', 'plans/motion.md', '--by', 'agent']).exit).toBe(0);
  for (const [index, id] of ['bones', 'meshes', 'constraints', 'motion'].entries()) {
    testClock.set(testClock.now() + 1000);
    expect(cli(['plan', 'add', id, dir, '--by', 'agent', '--phase', 'rig', '--order', String(index + 3),
      '--does', 'work', '--produces', 'result', '--rests-on', id, '--bar', '1 px']).code).toBe(0);
  }

  expect(interviewCommand(['--check', dir]).exit).toBe(1);
  expect(checkProject(dir, undefined, { now: testClock.now() }).refusals.map(r => [r.code, r.path])).toEqual([
    ['INTERVIEW_VALUE_UNANSWERED', 'interview.waypoints[meshes].guide'],
    ['INTERVIEW_VALUE_UNANSWERED', 'interview.waypoints[turn].guide'],
  ]);
  const beforeMotionAdvance = readFileSync(projectFile);
  expect(refusalOf(() => advanceCommand(['motion', dir])).code).toBe('INTERVIEW_VALUE_UNANSWERED');
  expect(readFileSync(projectFile)).toEqual(beforeMotionAdvance);

  testClock.set(testClock.now() + 1000);
  decide(dir, 'turn', { mode: 'fixed' }, 'Keep the painted view.');
  testClock.set(testClock.now() + 1000);
  decide(dir, 'meshes', {}, 'Keep the synthetic torso rigid.');
  // Revise the meshes step drafted before the meshes answer was recorded.
  testClock.set(testClock.now() + 1000);
  expect(cli(['plan', 'revise', 'meshes', dir, '--by', 'agent', '--reason', 'Matches the recorded rigid mesh decision.']).code).toBe(0);

  const cleanRigging = interviewCommand(['--check', dir]);
  expect(cleanRigging.exit).toBe(0);
  expect(cleanRigging.stdout).toContain('clean: 0 warnings; the record is complete for stage rigging');
  expect(advanceCommand(['motion', dir]).exit).toBe(0);
  expect(JSON.parse(readFileSync(projectFile, 'utf8')).stage).toBe('motion');
});

test('#1323 a later-stage project keeps naming unanswered code-read values in check and next', () => {
  const dir = join(tempDir(), 'later-stage');
  cpSync(join(REPO, 'templates/example-current'), dir, { recursive: true });
  const file = join(dir, 'project.json');
  const project = JSON.parse(readFileSync(file, 'utf8')) as JsonObject;
  const framing = arr(obj(project.interview).framing).map(obj);
  const waypoints = arr(obj(project.interview).waypoints).map(obj);
  framing.find(item => item.id === 'rig_type')!.answer = null;
  waypoints.find(item => item.id === 'turn')!.guide = null;
  project.signoffs = [];

  for (const stage of ['rigging', 'motion', 'direction', 'accepted'] as const) {
    project.stage = stage;
    writeFileSync(file, `${JSON.stringify(project, null, 2)}\n`);
    const report = checkProject(dir, undefined, { now: testClock.now() });
    const unanswered = report.refusals.filter(r => r.code === 'INTERVIEW_VALUE_UNANSWERED').map(r => r.path);
    expect(unanswered).toEqual([
      'interview.framing[rig_type].answer',
      'interview.waypoints[turn].guide',
    ]);
    const next = nextProject(dir, testClock.now());
    expect(next.accepted).toBe(false);
    expect(next.refusals.filter(r => r.code === 'INTERVIEW_VALUE_UNANSWERED').map(r => r.field)).toEqual([
      'interview.framing[rig_type].answer',
      'interview.waypoints[turn].guide',
    ]);
    expect(next.awaits).toEqual(expect.arrayContaining([
      'interview.framing[rig_type].answer',
      'interview.waypoints[turn].guide',
    ]));
    expect(next.moves.filter(m => m.command?.includes('--plan-quote-file')).map(m => m.field)).toEqual([
      'interview.framing[rig_type].answer',
      'interview.waypoints[turn].guide',
    ]);
  }
});

test('#1323 step plans proposed before INTERVIEW_VALUE_UNANSWERED_SINCE warn with the same code and still offer decision moves', () => {
  const beforeSince = Date.parse(INTERVIEW_VALUE_UNANSWERED_SINCE) - 60_000;
  testClock.set(beforeSince);
  const dir = freshProject();
  expect(quiet(() => main(['owner-language', 'set', 'en', dir], testClock.now()))).toBe(0);
  proposeParts(dir, PARTS_PLAN);

  const afterSince = Date.parse(INTERVIEW_VALUE_UNANSWERED_SINCE) + 3_600_000;
  testClock.set(afterSince);
  const atParts = checkProject(dir, undefined, { now: testClock.now() });
  expect(atParts.refusals).toEqual([]);
  expect(atParts.warnings.filter(w => w.code === 'INTERVIEW_VALUE_UNANSWERED').map(w => w.path)).toEqual([
    'interview.framing[rig_type].answer',
    'interview.waypoints[assemble].guide',
  ]);
  expect(interviewCommand(['--check', dir]).exit).toBe(0);

  // Even when a pre-SINCE record has already moved to a later stage, check warns and next offers the decision moves.
  const file = join(dir, 'project.json');
  const project = JSON.parse(readFileSync(file, 'utf8')) as JsonObject;
  project.stage = 'motion';
  writeFileSync(file, `${JSON.stringify(project, null, 2)}\n`);
  const atMotion = checkProject(dir, undefined, { now: testClock.now() });
  expect(atMotion.refusals.filter(r => r.code === 'INTERVIEW_VALUE_UNANSWERED')).toEqual([]);
  expect(atMotion.warnings.filter(w => w.code === 'INTERVIEW_VALUE_UNANSWERED').map(w => w.path)).toEqual([
    'interview.framing[rig_type].answer',
    'interview.waypoints[assemble].guide',
  ]);
  const next = nextProject(dir, testClock.now());
  expect(next.warnings?.filter(w => w.code === 'INTERVIEW_VALUE_UNANSWERED').map(w => w.path)).toEqual([
    'interview.framing[rig_type].answer',
    'interview.waypoints[assemble].guide',
  ]);
  expect(next.moves.filter(m => m.command?.includes('--plan-quote-file')).map(m => m.field)).toEqual([
    'interview.framing[rig_type].answer',
    'interview.waypoints[assemble].guide',
  ]);
});
