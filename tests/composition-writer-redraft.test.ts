import { expect, test } from 'bun:test';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { optionContext } from '../src/choices.ts';
import { outputSetHash, treeFiles } from '../src/current.ts';
import { currentTargetFor } from '../src/signoff-target.ts';
import type { JsonObject } from '../src/templates.ts';
import { arr, obj } from './fixtures.ts';
import { run } from './helpers.ts';
import { manualScene, manualIntent, optionPath, atCli, fixture } from './composition-writer-fixture.ts';

test.each(['without wind', 'with wind'])('#1574 pending Other on a compose question %s prints the redraft and holds scene write', (variant) => {
  const f = fixture();
  for (const path of [manualScene, manualIntent]) rmSync(join(f.dir, path));
  const wind = variant === 'with wind';
  const project = f.read('project.json');
  obj(arr(obj(obj(project.interview).post).items)[0]).guide = null;
  if (wind) {
    // Give the synthetic recorded rig a Parts-readable physics-only clip.
    const motionPath = 'outputs/rig/motion.json';
    const source = f.read(motionPath);
    source.physics = { body_wind: { bone: 'body', rotate: 1 } };
    obj(source.animations).wind = { duration: 4, tracks: [{ physics: 'body_wind', property: 'wind', keys: [{ t: 0, v: 0 }] }] };
    const hash = f.put(motionPath, source);
    const rig = obj(obj(project.current).rig);
    const runPath = String(obj(rig.run).path);
    const run = f.read(runPath);
    obj(arr(run.outputs).find(file => obj(file).path === 'motion.json')).sha256 = hash;
    obj(rig.run).sha256 = f.put(runPath, run);
    const files = treeFiles(f.dir, 'outputs/rig');
    rig.files = files;
    rig.files_sha256 = outputSetHash(files);
    const signoff = obj(arr(project.signoffs).find(row => obj(row).stage === 'rig-review'));
    signoff.target = currentTargetFor(f.dir, project, 'rig', Date.parse(String(signoff.at)))!;
  }
  f.put('project.json', project);
  const declareWind = (set: JsonObject) => {
    if (!wind) return;
    for (const option of arr(obj(arr(set.asks)[0]).options).map(obj).filter(option => option.kind === 'value')) {
      obj(obj(obj(option.fragment).compose).character).with_idle = { wind: 1 };
    }
  };
  const bin = join(f.dir, 'scratch/bin');
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, 'rig-create'), '#!/bin/sh\nexec "$CREATE_TEST_BUN" "$CREATE_TEST_CLI" "$CREATE_TEST_AT" "$@"\n', { mode: 0o700 });
  const env = {
    CREATE_TEST_BUN: process.execPath, CREATE_TEST_CLI: atCli, CREATE_TEST_AT: new Date(f.now).toISOString(),
    PATH: `${bin}:${process.env.PATH ?? ''}`,
  };
  const next = () => JSON.parse(f.cli('next', f.dir, '--json').stdout) as ReturnType<typeof f.next>;
  const execute = (command: string, exit = 0) => {
    const result = run(['sh', '-c', command], f.dir, env);
    expect(result.code, result.stdout + result.stderr).toBe(exit);
    return result;
  };
  const question = 'post_composition';
  const retained = 'evidence/interview/other-first.json';
  const original = f.read(optionPath);
  original.id = 'composition-before-other';
  original.drafted_at = new Date(f.now).toISOString();
  original.context = optionContext(f.read('project.json'), 'post-interview', f.now, f.dir);
  declareWind(original);
  f.put(retained, original);
  const shown = next().moves.find(move => move.command?.startsWith('rig-create interview-options post_composition '));
  expect(shown?.command, JSON.stringify(next())).toBeDefined();
  execute(shown!.command!.replace("'<option-set.json>'", retained));
  const fillRelay = (command: string, file: string) => command
    .replaceAll('<words file>', file)
    .replace("'<owner>'", 'owner')
    .replace("'<operator>'", 'operator')
    .replace("'<ISO date>'", new Date(f.now).toISOString());
  const ownerWords = '  Move the character slightly to the right.\r\n';
  writeFileSync(join(f.dir, 'scratch/other.txt'), ownerWords);
  const other = next().moves.find(move => move.command?.includes('--other') && move.command.includes('post_composition=other'));
  expect(other?.command, JSON.stringify(next())).toBeDefined();
  execute(fillRelay(other!.command!, 'scratch/other.txt'));
  const guide = () => obj(obj(arr(obj(obj(f.read('project.json').interview).post).items)[0]).guide);
  expect(guide()).toMatchObject({
    owner_words: ownerWords, verbatim: ownerWords, value: null,
    choice: { picks: [{ ask: question, option_id: 'other', other_text: ownerWords }] },
  });
  writeFileSync(join(f.dir, 'scratch/other-pending-record.json'), readFileSync(join(f.dir, 'project.json')));
  expect(f.cli('scene', 'write', f.dir, '--from-composition').stderr).toContain('DIRECTION_COMPOSE_CITATION');
  const report = next();
  const refusal = report.refusals.find(row => row.code === 'INTERVIEW_CHOICE_REQUIRED');
  expect(report.post_composition_physics_clips?.map(clip => clip.name) ?? []).toEqual(wind ? ['wind'] : []);
  expect(refusal?.message).toContain('fragment.compose');
  expect(refusal?.message).toContain('owner’s declared language');
  expect(refusal?.message).not.toContain('해요체');
  expect(report.moves.some(move => move.command?.includes('scene write'))).toBe(false);

  const draft = report.moves.find(move => move.command?.startsWith('rig-create interview-options post_composition '))!;
  expect(draft.act).toContain('fragment.compose');
  expect(draft.act).toContain('owner’s declared language');
  expect(f.cli('next', f.dir).stdout).toContain(draft.act);
  const set = f.read(retained);
  set.id = 'composition-after-other';
  set.drafted_at = new Date(f.now).toISOString();
  const option = obj(arr(obj(arr(set.asks)[0]).options)[0]);
  option.label = 'Move the character slightly right.';
  option.effect = 'Place the character two pixels to the right.';
  option.reason = 'This placement follows the requested adjustment.';
  obj(obj(obj(option.fragment).compose).character).offset = [2, 0];
  const newPath = 'evidence/interview/after-other.json';
  if (wind) {
    const invalid = structuredClone(set);
    const invalidOption = obj(arr(obj(arr(invalid.asks)[0]).options)[0]);
    delete obj(obj(obj(invalidOption.fragment).compose).character).with_idle;
    f.put(newPath, invalid);
    const before = readFileSync(join(f.dir, 'project.json'));
    const rejected = execute(draft.command!.replace("'<option-set.json>'", newPath), 1);
    expect(rejected.stderr).toContain('COMPOSE_WIND_DECLARATION');
    expect(readFileSync(join(f.dir, 'project.json'))).toEqual(before);
  }
  f.put(newPath, set);
  execute(draft.command!.replace("'<option-set.json>'", newPath));

  const pending = next();
  expect(pending.moves.some(move => move.command?.includes('scene write'))).toBe(false);
  const relay = pending.moves.find(move => move.command?.startsWith('rig-create interview-answer post_composition '))!;
  writeFileSync(join(f.dir, 'scratch/confirmed.txt'), 'Use the two-pixel adjustment.\n');
  if (wind) {
    const fragment = structuredClone(obj(option.fragment));
    delete obj(obj(fragment.compose).character).with_idle;
    f.put('scratch/wrong-fragment.json', fragment);
    const before = readFileSync(join(f.dir, 'project.json'));
    const otherRelay = pending.moves.find(move => move.command?.includes('--other') && move.command.includes('post_composition=other'))!;
    const wrong = execute(fillRelay(otherRelay.command!, 'scratch/other.txt')
      + ' --other-fragment post_composition=scratch/wrong-fragment.json', 1);
    expect(wrong.stderr).toContain('COMPOSE_WIND_DECLARATION');
    expect(readFileSync(join(f.dir, 'project.json'))).toEqual(before);
  }
  execute(fillRelay(relay.command!, 'scratch/confirmed.txt').replace('post_composition=<option-id>', 'post_composition=keep'));
  expect(guide()).toMatchObject({ owner_words: 'Use the two-pixel adjustment.\n', value: option.fragment! });

  const picked = next();
  const revise = picked.moves.find(move => move.command?.startsWith('rig-create plan revise composition '))!;
  execute(revise.command!.replace("'<why this step fits the recorded answer>'", "'Use the confirmed offset.'"));
  writeFileSync(join(f.dir, 'scratch/other-concrete-record.json'), readFileSync(join(f.dir, 'project.json')));
  const confirmed = next();
  expect(confirmed.refusals.some(row => row.code === 'INTERVIEW_CHOICE_REQUIRED')).toBe(false);
  const scene = confirmed.moves.find(move => move.command?.includes('scene write') && move.command.includes('--from-composition'));
  expect(scene?.command, JSON.stringify(confirmed)).toBeDefined();
  execute(scene!.command!);
  const character = obj(arr(f.read(String(f.source().path)).characters)[0]);
  expect(character.offset).toEqual([2, 0]);
  if (wind) expect(character.with_idle).toEqual({ wind: 1 });
  else expect(character.with_idle).toBeUndefined();
});
