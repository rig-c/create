import { expect } from 'bun:test';
import { cpSync, mkdirSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { resolveCandidateSet } from '../src/candidate.ts';
import { interviewAnswerCommand, interviewOptionsCommand } from '../src/choice-writers.ts';
import { optionContext } from '../src/choices.ts';
import { CURRENT_DIRECTION_PATH } from '../src/current-direction.ts';
import { sha256 } from '../src/current.ts';
import { nextProject } from '../src/next.ts';
import { advanceCommand } from '../src/progress-writers.ts';
import { CURRENT_SCENE_PATH } from '../src/scene.ts';
import type { JsonObject } from '../src/templates.ts';
import { arr, obj } from './fixtures.ts';
import { ownerChatArgs } from './helpers.ts';
import { copyPostProject, rewindExample } from './next-post-plan-fixture.ts';

export function checkOptionSetGuidance() {
  const dir = copyPostProject();
  const recordPath = join(dir, 'project.json');
  const read = (): JsonObject => JSON.parse(readFileSync(recordPath, 'utf8')) as JsonObject;
  const project = read();
  const nowAtArrival = rewindExample(project);
  const interview = obj(project.interview);
  interview.step_plans = arr(interview.step_plans).filter(row => obj(row).step !== 'direction');
  for (const item of arr(obj(interview.post).items).map(obj)) item.guide = null;
  obj(project.plan).steps = arr(obj(project.plan).steps).filter(entry => obj(entry).phase === 'rig');
  delete obj(project.current).direction;
  writeFileSync(recordPath, `${JSON.stringify(project, null, 2)}\n`);
  rmSync(join(dir, 'outputs/direction'), { recursive: true, force: true });
  unlinkSync(join(dir, 'specs/direction/scene.json'));
  unlinkSync(join(dir, 'specs/direction/direction.json'));

  let now = nowAtArrival;
  const reportBefore = nextProject(dir, now);
  const compositionIncomplete = reportBefore.refusals.find(
    r => r.code === 'INTERVIEW_INCOMPLETE' && r.field === 'interview.post.items[post_composition].guide',
  );
  expect(compositionIncomplete?.fix).toContain('rig-create interview-options');
  expect(compositionIncomplete?.fix).toContain('rig-create interview-answer');

  const optionSet = JSON.parse(readFileSync(join(dir, 'evidence/interview/post_composition.json'), 'utf8')) as JsonObject;
  optionSet.id = 'fresh-post-composition';
  optionSet.drafted_at = new Date(now).toISOString();
  optionSet.context = optionContext(read(), 'post-interview', now, dir);
  const optionBytes = `${JSON.stringify(optionSet, null, 2)}\n`;
  mkdirSync(join(dir, 'scratch'), { recursive: true });
  writeFileSync(join(dir, 'scratch/post_composition.json'), optionBytes);
  const recordBeforeRefusal = readFileSync(recordPath);
  expect(() => interviewOptionsCommand(['post_composition', dir, '--file', 'scratch/post_composition.json'], now))
    .toThrow(expect.objectContaining({
      code: 'INTERVIEW_OPTIONS_FILE',
      message: expect.stringContaining('evidence/interview/'),
    }));
  expect(readFileSync(recordPath)).toEqual(recordBeforeRefusal);

  // Planted controls: retaining the same bytes under evidence/interview/ succeeds, and answering clears that INTERVIEW_INCOMPLETE refusal.
  const retainedPath = 'evidence/interview/fresh-post-composition.json';
  writeFileSync(join(dir, retainedPath), optionBytes);
  const binding = { path: retainedPath, sha256: sha256(optionBytes) };
  expect(JSON.parse(interviewOptionsCommand(['post_composition', dir, '--file', retainedPath], now++))).toEqual(binding);
  expect(readFileSync(join(dir, retainedPath), 'utf8')).toBe(optionBytes);
  const resolved = resolveCandidateSet(dir, read(), 'post_composition', String(optionSet.id), now);
  expect(resolved.binding).toEqual(binding);
  expect(resolved.set).toEqual(optionSet);
  const pending = nextProject(dir, now).moves;
  expect(pending).toContainEqual(expect.objectContaining({
    command: expect.stringContaining(`candidate open ${dir} --question post_composition --set ${optionSet.id}`),
    act: 'Open the candidate previews for this option set so the owner can look before choosing in chat. Run the first open in the background and share the preview URLs once. It runs until answered.',
  }));
  expect(pending).toContainEqual(expect.objectContaining({ role: 'human', act: expect.stringContaining('Fixed camera · 4 s') }));
  expect(pending).toContainEqual(expect.objectContaining({
    command: expect.stringContaining(`--set ${retainedPath} --sha256 ${binding.sha256}`),
  }));
  const words = join(dir, 'scratch/owner-words.txt');
  writeFileSync(words, 'Keep the fixed four-second take.\n');
  const answer = JSON.parse(interviewAnswerCommand(['post_composition', dir, '--set', retainedPath, '--sha256', binding.sha256,
    '--pick', 'post_composition=keep', '--by', 'owner', ...ownerChatArgs(words, new Date(now).toISOString())], now++));
  expect(answer.choice.set).toEqual(binding);
  const reportAfter = nextProject(dir, now);
  expect(reportAfter.refusals.filter(r => r.code === 'INTERVIEW_INCOMPLETE')).toEqual([]);
}

export function checkMotionAndSceneGuidance() {
  const dir = copyPostProject();
  const recordPath = join(dir, 'project.json');
  const full = JSON.parse(readFileSync(recordPath, 'utf8')) as JsonObject;
  const project = structuredClone(full);
  const now = rewindExample(project, 'motion');
  const interview = obj(project.interview);
  interview.step_plans = arr(interview.step_plans).filter(row => obj(row).step !== 'direction');
  for (const item of arr(obj(interview.post).items).map(obj)) item.guide = null;
  obj(project.plan).steps = arr(obj(project.plan).steps).filter(row => obj(row).phase === 'rig');
  project.inputs = arr(project.inputs).filter(input => obj(input).path !== 'inputs/background.png');
  delete obj(project.current).motion;
  delete obj(project.current).direction;
  writeFileSync(recordPath, `${JSON.stringify(project, null, 2)}\n`);
  rmSync(join(dir, 'specs/motion/loop-seam.json'), { force: true });
  rmSync(join(dir, 'outputs/motion'), { recursive: true, force: true });
  rmSync(join(dir, 'outputs/direction'), { recursive: true, force: true });
  unlinkSync(join(dir, 'specs/direction/scene.json'));
  unlinkSync(join(dir, 'specs/direction/direction.json'));

  const beforeDirection = nextProject(dir, now);
  expect(beforeDirection.stage).toBe('motion');
  expect(beforeDirection.moves.some(move => move.command?.startsWith('rig-create plan propose direction ')
    || move.command?.startsWith('rig-create input add '))).toBe(false);
  const withoutSeam = beforeDirection.moves.find(move => move.field === 'current.motion')!;
  expect(withoutSeam).toBeDefined();
  expect(withoutSeam.command).toBe(`(cd ${dir} && rigc render --candidate outputs/rig/check/build --out outputs/motion.next --animation idle --fps '<frames-per-second>')`);
  expect(withoutSeam.command).not.toContain('--max');
  expect(withoutSeam.command).not.toContain('--poser');
  expect(withoutSeam.act).toContain('--max defaults to 256 pixels on the long side');
  expect(withoutSeam.act).not.toContain('--poser');
  expect(withoutSeam.act).toContain('specs/motion/loop-seam.json');
  expect(withoutSeam.act).toContain('--loop-seam-bar');
  expect(withoutSeam.act).toContain('--loop-seam-cap');

  // Planted control for #1235.4: declaring specs/motion/loop-seam.json adds the seam flags to the command and switches the act.
  writeFileSync(join(dir, 'specs/motion/loop-seam.json'), JSON.stringify({ channel_delta: 8, pixels_above: 0, warmup_cap: 12 }));
  const withSeam = nextProject(dir, now).moves.find(move => move.field === 'current.motion')!;
  expect(withSeam.command).toBe(`(cd ${dir} && rigc render --candidate outputs/rig/check/build --out outputs/motion.next --animation idle --fps '<frames-per-second>' --loop-seam-bar 8,0 --loop-seam-cap 12)`);
  expect(withSeam.act).toContain('with --loop-seam-bar and --loop-seam-cap from specs/motion/loop-seam.json');
  expect(withSeam.act).toContain('--max defaults to 256 pixels on the long side');
  expect(withSeam.act).not.toContain('--poser');

  // Restore current.motion to reach the Parts scene authoring move (#1235.3).
  obj(project.current).motion = obj(full.current).motion;
  writeFileSync(recordPath, `${JSON.stringify(project, null, 2)}\n`);
  cpSync(join(import.meta.dir, '../templates/example-current/outputs/motion'), join(dir, 'outputs/motion'), { recursive: true });
  expect(advanceCommand(['direction', dir], now).exit).toBe(0);

  // Reuse the worked example's Direction inputs, pick and plan to isolate scene authoring.
  const withDirectionPlan = JSON.parse(readFileSync(recordPath, 'utf8')) as JsonObject;
  expect(withDirectionPlan.stage).toBe('direction');
  withDirectionPlan.interview = full.interview!;
  withDirectionPlan.inputs = full.inputs!;
  withDirectionPlan.plan = full.plan!;
  writeFileSync(recordPath, JSON.stringify(withDirectionPlan));
  unlinkSync(join(dir, 'specs/direction/compose-scene.json'));

  const sceneMove = nextProject(dir, now).moves.find(move => move.field === CURRENT_SCENE_PATH)!;
  expect(sceneMove).toBeDefined();
  expect(sceneMove.command).toBe(`rig-create scene write ${dir} --compose-scene specs/direction/compose-scene.json`);
  for (const required of ['outputs/parts/rig/', 'parts.json', 'painting_in_rig.png', 'parts/*', 'rig/rig.json', 'rig/motion.json', 'rig/images/*', 'check/check.json']) {
    expect(sceneMove.act).toContain(required);
  }

  // Planted control for #1235.3: restoring the sealed scene clears the scene authoring move and advances to direction write.
  cpSync(join(import.meta.dir, '../templates/example-current/specs/direction/compose-scene.json'), join(dir, 'specs/direction/compose-scene.json'));
  cpSync(join(import.meta.dir, '../templates/example-current/specs/direction/scene.json'), join(dir, 'specs/direction/scene.json'));
  const afterScene = nextProject(dir, now);
  expect(afterScene.moves.some(move => move.field === CURRENT_SCENE_PATH)).toBe(false);
  expect(afterScene.moves.some(move => move.field === CURRENT_DIRECTION_PATH)).toBe(true);
}
