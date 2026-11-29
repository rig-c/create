import { expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, delimiter, dirname, join, resolve } from 'node:path';
import { EXAMPLE_SOURCE_DATE_EPOCH } from '../scripts/example-time.ts';
import { collectItems } from '../src/check.ts';
import { optionContext, optionFile, OPTIONS_SPEC } from '../src/choices.ts';
import type { NextReport } from '../src/next.ts';
import type { Handoff } from '../src/review.ts';
import type { Json, JsonObject } from '../src/templates.ts';

const repo = resolve(import.meta.dir, '..');
const fixture = join(import.meta.dir, 'fixtures/adopted-animations');
const nodeModules = join(repo, 'node_modules');
const config = 'specs/rig/config.json';
const animations = 'specs/rig/animations.json';
const partsRoot = 'outputs/v1/out';
const model = 'check/build/skeleton.model.json';
const rigSteps = ['bones', 'meshes', 'constraints', 'motion'];

const sha256 = (bytes: string | Buffer) => createHash('sha256').update(bytes).digest('hex');
const jsonBytes = (value: Json) => `${JSON.stringify(value, null, 2)}\n`;

test('#1246 and #1247 replacing an adopted rig re-asks all bound post answers and reaches current handoff', () => {
  const dir = mkdtempSync(join(tmpdir(), 'create-adopted-animations-'));
  const env = {
    ...process.env,
    PATH: `${nodeModules}/.bin${delimiter}${process.env.PATH ?? ''}`,
    SOURCE_DATE_EPOCH: EXAMPLE_SOURCE_DATE_EPOCH,
  };

  const run = (tool: string, entry: string, args: string[]) => {
    const result = Bun.spawnSync([process.execPath, entry, ...args], {
      cwd: dir, env, stdout: 'pipe', stderr: 'pipe', timeout: 120_000,
    });
    const stdout = result.stdout.toString();
    const stderr = result.stderr.toString();
    if (result.exitCode !== 0) {
      throw new Error(`${tool} ${args.join(' ')} exited ${result.exitCode}\n${stdout}\n${stderr}`);
    }
    return { stdout, stderr };
  };
  const create = (...args: string[]) => run('rig-create', join(repo, 'src/cli.ts'), args);
  const parts = (...args: string[]) => run('rig-parts', join(nodeModules, '@rig-c/parts/bin/rig-parts.cjs'), args);
  const read = (path: string) => readFileSync(join(dir, path));
  const project = (): JsonObject => JSON.parse(read('project.json').toString());
  const next = (): NextReport => JSON.parse(create('next', dir, '--json').stdout);
  const put = (path: string, contents: string) => {
    mkdirSync(join(dir, dirname(path)), { recursive: true });
    writeFileSync(join(dir, path), contents);
    return path;
  };
  const relay = (id: string, words: string) => [
    '--by', 'owner', '--owner-chat', put(`evidence/owner/adopted-animations-${id}.txt`, `${words}\n`),
    '--said-at', new Date().toISOString(), '--relayed-by', 'agent',
  ];
  const status = (steps: readonly string[], value: string) => {
    for (const step of steps) create('step-status', step, value, '.', '--by', 'agent');
  };
  const handoff = (): Extract<Handoff, { record: 'current.rig' }> => {
    const report = JSON.parse(create('handoff', '.', '--json').stdout) as Handoff;
    if (report.record !== 'current.rig') throw new Error(`Expected current.rig handoff: ${JSON.stringify(report)}`);
    expect(report.ok).toBe(true);
    return report;
  };

  try {
    cpSync(fixture, dir, { recursive: true, filter: path => basename(path) !== '.git' });
    const initial = project();
    expect(initial).toMatchObject({
      stage: 'rig-review',
      current: { rig: { adopted: { version: 1 } }, parts: { adopted: { version: 1 } } },
    });
    expect(initial.versions).toContainEqual(expect.objectContaining({
      n: 1, kind: 'rig', verdicts: expect.arrayContaining([
        expect.objectContaining({ review: 'rig-review', verdict: 'accepted' }),
      ]),
    }));
    const painting = String(initial.painting);
    create('advance', 'post-interview', '.');
    const adoptedFiles = handoff().files;
    const adoptedModel = adoptedFiles.find(file => file.path === `${partsRoot}/${model}`);
    const adoptedHash = sha256(read(`${partsRoot}/${model}`));
    expect(adoptedModel?.sha256).toBe(adoptedHash);

    const plate = 'inputs/adopted-animations-background.png';
    cpSync(join(dir, partsRoot, 'parts/background.png'), join(dir, plate));
    create('input', 'add', plate, '.', '--origin', 'Synthetic backdrop from the approved Parts.');
    const canvas = { width: 128, height: 128 };
    const plates = [{ name: 'backdrop', image: plate, at: [0, 0], opaque_backdrop: true }];
    const character = { offset: [0, 0] };
    const order = ['backdrop', 'actor'];
    const compose = { canvas, plates, order, character, idle_tracks: [] };
    const post: { step: string; question: string; keep: Json; alternative: Json; words: string }[] = [
      { step: 'camera', question: 'camera_depth', keep: { camera: 'fixed', depth: false }, alternative: { camera: 'fixed', depth: true },
        words: 'Keep the camera fixed with no depth motion.' },
      { step: 'timing', question: 'post_timing', keep: { seconds: 4, loop: true }, alternative: { seconds: 8, loop: true },
        words: 'Loop the four-second idle.' },
      { step: 'composition', question: 'post_composition', keep: { compose }, alternative: { compose: { ...compose, character: { offset: [4, 0] } } },
        words: 'Keep the full backdrop behind the character at its original position.' },
    ];
    create('interview-options', '--adopt', '.');
    const register = ({ step, question, keep, alternative, words }: typeof post[number], revision: string, context?: JsonObject) => {
      const draftedAt = Date.now();
      const id = `animations-walk-${step}-${revision}`;
      const set = jsonBytes({
        schema: OPTIONS_SPEC, id, question, stage: 'post-interview',
        drafted_by: 'agent', drafted_at: new Date(draftedAt).toISOString(),
        context: context ?? optionContext(project(), 'post-interview', draftedAt, dir), assembly: { rule: 'single' },
        asks: [{ id: question, prompt: `Choose ${step} for the synthetic scene.`, options: [
          { id: 'keep', kind: 'value', label: words, effect: 'Use the proposed value.', fragment: keep,
            recommended: true, reason: 'Fits the recorded synthetic rig.' },
          { id: 'alternative', kind: 'value', label: `Change ${step}`, effect: 'Use the alternate value.', fragment: alternative, recommended: false },
          { id: 'other', kind: 'other', label: 'Other', effect: 'Supply different words.', recommended: false },
          { id: 'auto', kind: 'auto', label: 'Delegate', effect: 'Ask the agent to decide.', recommended: false },
        ] }],
      });
      const path = put(`evidence/interview/${id}.json`, set);
      create('interview-options', question, '.', '--file', path);
      return () => JSON.parse(create('interview-answer', question, '.', '--set', path, '--sha256', sha256(set),
        '--pick', `${question}=keep`, ...relay(`${step}-${revision}`, words)).stdout) as { verbatim: string };
    };
    for (const row of post) register(row, 'original')();
    const beforeAmend = next();
    expect(beforeAmend.post_option_context?.kind).toBe('adopted-rig');
    expect(beforeAmend.moves.some(move => move.command?.startsWith('rig-create interview-options '))).toBe(false);

    const configBytes = read(config);
    const motion = JSON.parse(read(animations).toString()) as {
      animations: { gesture: { tracks: { keys: { v: number[] }[] }[] } };
    };
    const tracks = motion.animations.gesture.tracks;
    expect(tracks).toHaveLength(1);
    const key = tracks[0]!.keys[1]!;
    expect(key.v[0]).toBe(1);
    key.v[0] = 2;
    put(animations, jsonBytes(motion));
    create('amend', 'rigging', '.', '--kind', 'motion-track', '--target', 'gesture', '--change', animations,
      ...relay('gesture', 'Increase the gesture key from one to two.'));
    status(rigSteps, 'in-progress');

    const requirements = 'specs/rig/rig-check-requirements.json';
    cpSync(join(repo, 'templates/example-remesh/evidence/rig-check-requirements.json'), join(dir, requirements));
    parts('rig', '--config', config, '--parts', partsRoot, '--out', 'outputs/rig.next');
    parts('check', '--rig', 'outputs/rig.next', '--parts', partsRoot, '--source', painting, '--requirements', requirements,
      '--out', 'outputs/rig.next/check', '--page-edges', 'free', '--pack-shape', 'polygon', '--no-extremes');
    const replacement = create('record', 'rig', '.', '--from', 'outputs/rig.next', '--config', config, '--json');
    const warnings = [...replacement.stderr.matchAll(/^rig-create: WARN ([A-Z_]+): (.+)$/gm)];
    const changed = warnings.find(([, code]) => code === 'RECORD_ADOPTED_RIG_INPUT_CHANGED');
    expect(changed?.[2]).toBe(`current.rig.files: replacement of accepted v1 changes ${model} after recorded inputs changed at ${animations}; rebuild any stale downstream outputs`);
    expect(read(config)).toEqual(configBytes);
    expect(JSON.parse(replacement.stdout)).toMatchObject({ built_from: expect.arrayContaining([
      { path: config, sha256: sha256(configBytes) },
      { path: animations, sha256: sha256(read(animations)) },
    ]) });
    status(rigSteps, 'done');
    create('advance', 'rig-review', '.');
    create('advance', 'post-interview', '.');

    const beforeNext = read('project.json');
    const reask = next();
    expect(reask.refusals).toEqual([]);
    expect(reask.post_option_context?.kind).toBe('current-rig');
    expect(reask.moves.filter(move => move.command?.startsWith('rig-create interview-options ')).map(move => move.command))
      .toEqual(post.map(({ question }) => `rig-create interview-options ${question} ${dir} --file '<option-set.json>'`));
    expect(reask.moves.some(move => move.command?.startsWith('rig-create direction write '))).toBe(false);
    expect(reask.direction_intent_follow_up).toBeUndefined();
    const text = create('next', dir).stdout;
    for (const { step, question } of post) {
      expect(text).toContain(`evidence/interview/animations-walk-${step}-original.json. Draft ${question}`);
    }
    const sourceAnswer = beforeAmend.answers?.find(answer => answer.question_id === 'reference');
    const reference = collectItems(project(), { collection: null }).find(item => item.id === 'reference');
    if (reference?.state.state !== 'user') throw new Error('Expected the retained source reference answer');
    const choice = reference.state.answer.choice as JsonObject;
    expect(optionFile(dir, choice.set).set.context).toMatchObject({ kind: 'inputs' });
    expect(reask.answers?.find(answer => answer.question_id === 'reference')).toEqual(sourceAnswer!);
    expect(reask.moves.some(move => move.awaits === sourceAnswer!.field)).toBe(false);
    expect(read('project.json')).toEqual(beforeNext);

    for (const [i, { step, question }] of post.entries()) {
      create('plan', 'add', step, '.', '--by', 'agent', '--phase', 'post', '--order', String(7 + i),
        '--does', `Prepare the selected ${step}.`, '--produces', `Recorded ${step} for the synthetic scene.`,
        '--rests-on', question, '--bar', 'Follow the recorded owner choice.', '--checkpoint-proposed', 'false');
    }
    create('advance', 'post', '.');
    const postSteps = post.map(({ step }) => step);
    status(postSteps, 'in-progress');

    const seamFlags = ['--loop-seam-bar', '8,0', '--loop-seam-cap', '12'];
    put('specs/motion/loop-seam.json', jsonBytes({ channel_delta: 8, pixels_above: 0, warmup_cap: 12 }));
    run('rigc', join(nodeModules, '@rig-c/core/bin/rigc.cjs'), [
      'render', '--candidate', 'outputs/rig/check/build', '--out', 'outputs/motion.next',
      '--animation', 'idle', '--fps', '1', '--max', '32', '--poser', 'core', ...seamFlags,
    ]);
    create('record', 'motion', '.', '--from', 'outputs/motion.next');

    const characterBuild = 'derived/compose-character';
    const scene = put('specs/direction/compose-scene.json', jsonBytes({
      spec: 'spine-parts-scene/1', canvas, order,
      plates: plates.map(value => ({ ...value, image: `../../${value.image}`, provenance: 'generated' })),
      characters: [{ id: 'actor', build: `../../${characterBuild}`, ...character }],
      animations: { idle: { duration: 4, tracks: [] } },
    }));
    create('scene', 'write', '.', '--compose-scene', scene);
    const writeDirection = `rig-create direction write ${dir} --file specs/direction/intent.json`;
    const isReask = (command: string | null) => command?.startsWith('rig-create interview-options ');
    const postNext = next();
    expect(postNext.effective_stage).toBe('post');
    expect(postNext.moves.filter(move => isReask(move.command))).toHaveLength(3);
    expect(postNext.moves.some(move => move.command === writeDirection)).toBe(false);
    expect(postNext.direction_intent_follow_up).toBeUndefined();

    const citations: JsonObject = {};
    for (const [index, row] of post.entries()) {
      const pick = register(row, 'replacement', reask.post_option_context);
      if (index === 0) {
        const pending = next();
        expect(pending.moves).toContainEqual(expect.objectContaining({
          command: expect.stringContaining('rig-create interview-answer camera_depth '),
        }));
        expect(pending.moves.filter(move => isReask(move.command))).toHaveLength(2);
        expect(pending.moves.some(move => move.command === writeDirection)).toBe(false);
      }
      const answer = pick();
      citations[row.step] = { guide: row.question, asks: [row.question], quote: answer.verbatim };
      create('plan', 'revise', row.step, '.', '--by', 'agent', '--reason', 'The current rig keeps the confirmed post choice.');
    }
    const intent = put('specs/direction/intent.json', jsonBytes({ take: { duration: 4, loop: true }, citations }));
    expect(next().moves).toContainEqual(expect.objectContaining({ command: writeDirection }));
    create('direction', 'write', '.', '--file', intent);
    expect(next().moves).toContainEqual(expect.objectContaining({ field: 'current.direction',
      command: `rig-create scene stage-compose ${dir} --compose-scene ${scene}` }));
    expect(existsSync(join(dir, characterBuild))).toBe(false);
    const beforeStaging = read('project.json');
    create('scene', 'stage-compose', '.', '--compose-scene', scene);
    expect(read('project.json')).toEqual(beforeStaging);
    expect(read(`${characterBuild}/parts.json`)).toEqual(read(`${partsRoot}/parts.json`));
    expect(read(`${characterBuild}/rig/motion.json`)).toEqual(read('outputs/rig/motion.json'));
    expect(read(`${characterBuild}/rig/motion.json`)).not.toEqual(read(`${partsRoot}/rig/motion.json`));
    expect(read(`${characterBuild}/check/check.json`)).toEqual(read('outputs/rig/check/check.json'));
    parts('compose', '--scene', scene, '--out', 'outputs/direction.next', ...seamFlags);
    create('record', 'direction', '.', '--from', 'outputs/direction.next', '--direction', 'specs/direction/direction.json');
    status(postSteps, 'done');
    create('advance', 'direction-review', '.');
    create('advance', 'accepted', '.');

    expect(JSON.parse(create('interview', '--check', '.', '--json').stdout)).toMatchObject({
      stage: 'accepted', effective_stage: 'accepted', refusals: [],
    });
    expect(project().versions).toEqual(initial.versions!);
    const { files } = handoff();
    const rebuiltPath = `outputs/rig/${model}`;
    const rebuiltHash = sha256(read(rebuiltPath));
    expect(files).toContainEqual({ path: rebuiltPath, sha256: rebuiltHash });
    expect(rebuiltHash).not.toBe(adoptedHash);
    expect(files.filter(file => file.path.startsWith('outputs/v1/'))).toHaveLength(0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, 240_000);
