import { expect, test } from 'bun:test';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { EXAMPLE_NOW } from '../scripts/example-time.ts';
import { resolveCandidateSet } from '../src/candidate.ts';
import { interviewAnswerCommand, interviewOptionsCommand } from '../src/choice-writers.ts';
import { optionContext } from '../src/choices.ts';
import { sha256, treeFiles } from '../src/current.ts';
import { nextProject } from '../src/next.ts';
import { recordCommand } from '../src/record.ts';
import { type JsonObject } from '../src/templates.ts';
import { arr, obj } from './fixtures.ts';
import {
  windChoicePath, scenePath, choicePath, legacyFixture, setup, warning, reasks, composeMove,
  recordsDirection,
} from './post-rebuild-fixture.ts';

test.each([['removed', 'extra ["wind"]'], ['added', 'missing ["gust"]']] as const)(
  'a %s physics clip re-asks composition before starting Parts', (change, diagnostic) => {
    const { dir } = setup(change);
    const next = nextProject(dir, EXAMPLE_NOW);
    expect(reasks(next).map(({ act }) => act)).toEqual([expect.stringContaining('COMPOSE_WIND_DECLARATION:')]);
    expect(reasks(next)[0]!.act).toContain(diagnostic);
    expect(composeMove(next)).toBeUndefined();
  });

test.each(['fixed', 'push_in', 'preview'] as const)('#1291 changed keyed bytes after a rig rebuild with a %s legacy camera request composition only', mode => {
  const dir = legacyFixture();
  const bytes = (path: string) => readFileSync(join(dir, path));
  const read = (path: string): JsonObject => JSON.parse(bytes(path).toString('utf8')) as JsonObject;
  const write = (path: string, value: JsonObject) => {
    const contents = Buffer.from(`${JSON.stringify(value, null, 2)}\n`);
    writeFileSync(join(dir, path), contents);
    return { path, sha256: sha256(contents) };
  };
  const offered = (set: JsonObject) => obj(arr(obj(arr(set.asks)[0]).options)[0]);
  let now = EXAMPLE_NOW;
  const rerecordRig = () => {
    const prior = obj(obj(read('project.json').current).rig);
    const recorded = recordCommand(['rig', dir, '--from', 'outputs/rig', '--config', 'specs/rig/config.json', '--json'], ++now);
    expect(recorded.exit, recorded.stderr).toBe(0);
    const rig = JSON.parse(recorded.stdout) as JsonObject;
    expect(rig.at).not.toBe(prior.at);
    expect(rig.files_sha256).toBe(prior.files_sha256);
  };
  const register = (question: 'camera_depth' | 'post_composition', value: JsonObject, id = `rebuild-${question}`) => {
    const set = read(`evidence/interview/${question}.json`);
    offered(set).fragment = value;
    const at = ++now;
    const context = optionContext(read('project.json'), 'post-interview', at, dir);
    const binding = write(`evidence/interview/${id}.json`, { ...set, id, context, drafted_at: new Date(at).toISOString() });
    expect(JSON.parse(interviewOptionsCommand([question, dir, '--file', binding.path], at))).toEqual(binding);
    return binding;
  };
  const pick = (question: 'camera_depth' | 'post_composition', binding: ReturnType<typeof register>, words: string) => {
    const path = join(dir, `evidence/interview/${question}-rebuild-words.txt`);
    writeFileSync(path, words);
    const at = ++now;
    return JSON.parse(interviewAnswerCommand([question, dir, '--set', binding.path, '--sha256', binding.sha256,
      '--pick', `${question}=keep`, '--by', 'owner', '--owner-chat', path,
      '--said-at', new Date(at).toISOString(), '--relayed-by', 'agent'], at)) as JsonObject;
  };

  // Supersede the accepted example's rig before registering the two new picks.
  expect(nextProject(dir, now)).toMatchObject({ accepted: true, refusals: [] });
  rerecordRig();
  const keyedPath = 'specs/direction/rebuild-camera.json';
  const scene = read(scenePath);
  const keyed = (zoom: number) => write(keyedPath, { ...scene, camera: { backdrop: 'backdrop', tracks: {
    idle: [{ t: 0, zoom: 1 }, { t: 2, zoom }, { t: 4, zoom: 1 }],
  } } });
  const originalScene = keyed(1.25);
  const compositionValue = obj(offered(read(choicePath)).fragment);
  const cameraCompose = { ...obj(compositionValue.compose), camera_scene: originalScene };
  // The preview-only control changes bytes solely under the retired camera
  // pick. The retained composition in this case remains valid and unkeyed.
  if (mode !== 'preview') compositionValue.compose = cameraCompose;
  const compositionSet = register('post_composition', compositionValue);
  pick('post_composition', compositionSet, 'Use this composed shot.\n');
  const cameraValue = { camera: mode === 'push_in' ? mode : 'fixed', depth: false,
    ...(mode === 'preview' ? { compose: cameraCompose } : {}) };
  const cameraSet = register('camera_depth', cameraValue);
  if (mode === 'preview') {
    const candidate = resolveCandidateSet(dir, read('project.json'), 'camera_depth', 'rebuild-camera_depth', now);
    expect(candidate.options).toEqual([expect.objectContaining({
      askId: 'camera_depth', optionId: 'keep', compose: cameraCompose,
    })]);
  }
  const answer = pick('camera_depth', cameraSet, mode === 'preview' ? 'Keep the shot as previewed.\n'
    : mode === 'push_in' ? 'Use the push-in from the selected scene without parallax.\n' : 'Keep the camera fixed without parallax.\n');
  expect(answer.value).toEqual(cameraValue);
  const original = read('project.json');
  expect(reasks(nextProject(dir, now))).toEqual([]);

  // The rig identity changes even when its producer bytes can be reused.
  rerecordRig();
  expect(keyed(1.375).sha256).not.toBe(originalScene.sha256);
  const projectBeforeNext = bytes('project.json');
  const evidenceBeforeNext = treeFiles(dir, 'evidence');
  const next = nextProject(dir, now);
  expect(next.refusals).toEqual([]);
  const repairs = reasks(next);
  expect(repairs.map(({ field }) => field)).toEqual(['interview.post.items[post_composition].guide']);
  for (const { act } of repairs) {
    expect(act).toContain('INTERVIEW_CAMERA_SCENE_INVALID:');
    expect(act).toContain(keyedPath);
    expect(act).toContain('candidate open');
  }
  expect(warning(next)).toContain('post_timing carried (');
  if (mode === 'fixed') expect(warning(next)).toContain('camera_depth carried pending compose (the retained camera value');
  expect(composeMove(next)).toBeUndefined();
  expect(recordsDirection(next)).toBe(false);
  expect(bytes('project.json')).toEqual(projectBeforeNext);
  expect(read('project.json').interview).toEqual(original.interview!);
  expect(treeFiles(dir, 'evidence')).toEqual(evidenceBeforeNext);

  const replacementPath = 'specs/direction/rebuild-camera-replacement.json';
  const replacement = write(replacementPath, read(keyedPath));
  const pending = register('post_composition', { compose: { ...cameraCompose, camera_scene: replacement } }, 'rebuild-composition-fresh');
  const afterPending = nextProject(dir, now);
  expect(afterPending.moves).toContainEqual(expect.objectContaining({
    command: expect.stringContaining(`interview-answer post_composition ${dir} --set ${pending.path}`),
  }));
  expect(afterPending.moves).toContainEqual(expect.objectContaining({
    command: expect.stringMatching(/^rig-create candidate open .* --question post_composition /),
  }));
  expect(afterPending.moves.some(move => /interview-(?:options|answer) (?:camera_depth|post_timing) /.test(move.command ?? ''))).toBe(false);
  pick('post_composition', pending, 'Use this shot for the repaired direction.\n');
  expect(reasks(nextProject(dir, now))).toEqual([]);
});

test('a changed idle period requests composition only while a matching bound derived timing citation carries', () => {
  const changed = nextProject(setup('idle').dir, EXAMPLE_NOW);
  expect(reasks(changed)).toEqual([expect.objectContaining({
    command: expect.stringMatching(/^rig-create interview-options post_composition /),
    act: expect.stringMatching(/POST_TIMING_TILED_MISMATCH:.*outputs\/rig\/motion\.json\.animations\.idle\.duration \(5 s\)/),
  })]);
  expect(composeMove(changed)).toBeUndefined();
  expect(recordsDirection(changed)).toBe(false);
  const derived = nextProject(setup('derived').dir, EXAMPLE_NOW);
  expect(reasks(derived)).toEqual([]);
  expect(warning(derived)).toContain('post_timing carried (its derived citation matches');
});

test.each(['stale', 'truncated'] as const)('#1679 a %s retained composition blocks the strength rebuild', damage => {
  const { dir } = setup('strength');
  const path = join(dir, windChoicePath);
  const original = readFileSync(path, 'utf8');
  const record = readFileSync(join(dir, 'project.json'));
  expect(nextProject(dir, EXAMPLE_NOW).refusals).toEqual([]);
  writeFileSync(path, damage === 'stale' ? original + ' ' : original.slice(0, -8));
  const next = nextProject(dir, EXAMPLE_NOW);
  expect(next.refusals.map(row => row.code)).toContain('INTERVIEW_OPTIONS_FILE');
  expect(next.accepted).toBe(false);
  expect(composeMove(next)).toBeUndefined();
  expect(recordsDirection(next)).toBe(false);
  expect(readFileSync(join(dir, 'project.json'))).toEqual(record);
});
