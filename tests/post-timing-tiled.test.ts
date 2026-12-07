import { expect, test } from 'bun:test';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { interviewAnswerCommand, interviewOptionsCommand } from '../src/choice-writers.ts';
import { optionContext } from '../src/choices.ts';
import { outputSetHash, treeFiles } from '../src/current.ts';
import type { JsonObject } from '../src/templates.ts';
import { CANDIDATE_NOW, candidateFixture } from './candidate-fixture.ts';
import { arr, obj } from './fixtures.ts';

type Question = 'post_composition' | 'post_timing';

function scenario() {
  const f = candidateFixture({ legacyTiming: true });
  const post = obj(obj(f.project.interview).post);
  delete arr(post.items).map(obj).find(item => item.id === 'post_timing')!.guide;
  f.write('project.json', f.project);
  let now = CANDIDATE_NOW;
  const projectBytes = () => readFileSync(join(f.root, 'project.json'));

  function draft(question: Question, id: string, edit: (options: JsonObject[]) => void = () => {}) {
    const set = f.read(`evidence/interview/${question}.json`);
    set.id = id;
    set.drafted_at = new Date(++now).toISOString();
    set.context = optionContext(f.read('project.json'), 'post-interview', now, f.root);
    const options = arr(obj(arr(set.asks)[0]).options).map(obj);
    edit(options);
    const binding = f.write(`evidence/interview/${id}.json`, set);

    let registered: { path: string; sha256: string } | undefined;
    function register() {
      registered = JSON.parse(interviewOptionsCommand([question, f.root, '--file', binding.path], ++now)) as { path: string; sha256: string };
      return registered;
    }

    function answer(pick: string, fragment?: JsonObject) {
      if (!registered) throw new Error('The writer did not register this option set');
      const words = join(f.root, 'owner-words.txt');
      writeFileSync(words, `I choose ${pick}.\n`);
      const extra = fragment ? ['--other', `${question}=${words}`, '--other-fragment',
        `${question}=${join(f.root, f.write('other-fragment.json', fragment).path)}`] : [];
      return JSON.parse(interviewAnswerCommand([question, f.root, '--set', registered.path, '--sha256', registered.sha256,
        '--pick', `${question}=${pick}`, '--by', 'owner', '--owner-chat', words, '--said-at', new Date(now).toISOString(),
        '--relayed-by', 'operator', ...extra], ++now)) as JsonObject;
    }

    return { register, answer };
  }

  function rejects(action: () => unknown, path: string, seconds: number, loop = true) {
    const before = projectBytes();
    let refusal: unknown;
    try { action(); } catch (error) { refusal = error; }
    expect(refusal).toMatchObject({ code: 'POST_TIMING_TILED_MISMATCH', exitCode: 1 });
    for (const text of [path, `post_timing.seconds=${seconds}`, `post_timing.loop=${loop}`, 'source idle period=4 s',
      'outputs/rig/motion.json.animations.idle.duration', 'rig-create interview-options post_timing --file',
      'rig-create interview-answer post_timing --set', '--owner-chat']) {
      expect((refusal as Error).message).toContain(text);
    }
    expect(projectBytes()).toEqual(before);
    return (refusal as Error).message;
  }

  return { ...f, projectBytes, draft, rejects };
}

function tile(options: JsonObject[]): void {
  const first = options[0]!;
  const compose = obj(obj(first.fragment).compose);
  obj(compose.character).idle_repeats = 3;
  compose.idle = { duration: 12 };
  first.reason = 'The take lasts 12 seconds.';
}

function compatibleTiming(options: JsonObject[]): void {
  options[1]!.fragment = { seconds: 4, loop: true, beats: [] };
}

const timingPath = 'interview.post.items[post_timing].guide.value';

test('composition registration refuses 12s timing for a 4s source idle and succeeds after a timing re-ask', () => {
  const f = scenario();
  const timing = f.draft('post_timing', 'initial-timing', options => {
    options[1]!.fragment = { seconds: 12, loop: true };
  });
  timing.register();
  timing.answer('alternative');
  const composition = f.draft('post_composition', 'tiled-composition', tile);
  // #1550 row 7: the refusal explains how to consume the writer's fresh registration.
  expect(f.rejects(composition.register, timingPath, 12)).toContain('--sha256 <sha256 printed by interview-options for this set>');

  const reask = f.draft('post_timing', 'reasked-timing', compatibleTiming);
  const registered = reask.register();
  expect(reask.answer('alternative')).toMatchObject({
    value: { seconds: 4, loop: true, beats: [] },
    choice: { set: registered },
  });
  composition.register();
  expect(obj(obj(composition.answer('keep').value).compose).idle).toEqual({ duration: 12 });
});

test('composition answer checks the actual pick if timing changed after registration', () => {
  const f = scenario();
  const composition = f.draft('post_composition', 'composition-before-timing', tile);
  composition.register();
  const timing = f.draft('post_timing', 'timing-after-composition-offer');
  timing.register();
  timing.answer('alternative');
  f.rejects(() => composition.answer('keep'), timingPath, 8);
  expect(obj(obj(composition.answer('alternative').value).compose).idle).toBeUndefined();
});

test('timing registration checks every concrete offer against the selected tiled composition', () => {
  const f = scenario();
  const composition = f.draft('post_composition', 'selected-tiled-composition', tile);
  composition.register();
  composition.answer('keep');
  const timing = f.draft('post_timing', 'mixed-timing');
  f.rejects(timing.register, 'evidence/interview/mixed-timing.json.asks[0].options[1].fragment', 8);

  const nonlooping = f.draft('post_timing', 'nonlooping-timing', options => {
    options[1]!.fragment = { seconds: 4, loop: false };
  });
  f.rejects(nonlooping.register, 'evidence/interview/nonlooping-timing.json.asks[0].options[1].fragment', 4, false);
  const reask = f.draft('post_timing', 'compatible-timing', compatibleTiming);
  reask.register();
  expect(reask.answer('alternative').value).toEqual({ seconds: 4, loop: true, beats: [] });
});

test('timing answer checks the actual pick if composition changed after registration', () => {
  const f = scenario();
  const timing = f.draft('post_timing', 'timing-before-composition');
  timing.register();
  const composition = f.draft('post_composition', 'composition-after-timing-offer', tile);
  composition.register();
  composition.answer('keep');
  f.rejects(() => timing.answer('alternative'), timingPath, 8);
  f.rejects(() => timing.answer('other', { seconds: 12, loop: true }), timingPath, 12);
  expect(timing.answer('keep').value).toEqual({ seconds: 4, loop: true });
});

test('a repeated physics clip uses the bound source idle period even when the character idle does not repeat', () => {
  const f = scenario();
  const motionPath = 'outputs/rig/motion.json';
  const motion = f.read(motionPath);
  obj(motion.animations).wind = { duration: 2, tracks: [{ physics: 'body_wind', property: 'wind', keys: [{ t: 0, v: 0 }] }] };
  f.write(motionPath, motion);
  const rig = obj(obj(f.project.current).rig);
  const files = treeFiles(f.root, 'outputs/rig');
  rig.files = files;
  rig.files_sha256 = outputSetHash(files);
  f.project.signoffs = arr(f.project.signoffs).filter(row => obj(row).stage !== 'rig-review');
  f.write('project.json', f.project);

  const composition = f.draft('post_composition', 'clip-repeat', options => {
    const on = obj(obj(options[0]!.fragment).compose);
    obj(on.character).with_idle = { wind: 2 };
    on.idle = { duration: 4 };
    options[0]!.reason = 'The take lasts 4 seconds.';
    obj(obj(obj(options[1]!.fragment).compose).character).with_idle = { wind: false };
  });
  composition.register();
  composition.answer('keep');
  const timing = f.draft('post_timing', 'clip-period-is-not-idle', options => {
    options[1]!.fragment = { seconds: 2, loop: true };
  });
  f.rejects(timing.register, 'evidence/interview/clip-period-is-not-idle.json.asks[0].options[1].fragment', 2);
});
