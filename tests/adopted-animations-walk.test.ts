import { expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, delimiter, dirname, join, resolve } from 'node:path';
import { EXAMPLE_NOW, EXAMPLE_SOURCE_DATE_EPOCH } from '../scripts/example-time.ts';
import { collectItems } from '../src/check.ts';
import { interviewOptionsCommand } from '../src/choice-writers.ts';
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

function openAdoptedWalk(tiled: boolean) {
  const dir = mkdtempSync(join(tmpdir(), 'create-adopted-animations-'));
  const env = {
    ...process.env,
    PATH: `${nodeModules}/.bin${delimiter}${process.env.PATH ?? ''}`,
    SOURCE_DATE_EPOCH: EXAMPLE_SOURCE_DATE_EPOCH,
  };

  // The walk crosses process boundaries, so share one advancing clock across
  // CLI calls and the owner words they bind.
  let instant = EXAMPLE_NOW;
  const now = () => ++instant;
  const cli = `import { main } from ${JSON.stringify(join(repo, 'src/cli.ts'))};
    process.exitCode = main(process.argv.slice(2), Number(process.argv[1]));`;
  const spawn = (args: string[]) => {
    const result = Bun.spawnSync([process.execPath, ...args], {
      cwd: dir, env, stdout: 'pipe', stderr: 'pipe', timeout: 120_000,
    });
    return {
      exitCode: result.exitCode,
      stdout: result.stdout.toString(),
      stderr: result.stderr.toString(),
    };
  };
  const createSpawn = (...args: string[]) => spawn(['-e', cli, '--', String(now()), ...args]);
  const checked = (tool: string, args: string[], { exitCode, stdout, stderr }: ReturnType<typeof spawn>) => {
    if (exitCode !== 0) {
      throw new Error(`${tool} ${args.join(' ')} exited ${exitCode}\n${stdout}\n${stderr}`);
    }
    return { stdout, stderr };
  };
  const run = (tool: string, entry: string, args: string[]) => checked(tool, args, spawn([entry, ...args]));
  const create = (...args: string[]) => checked('rig-create', args, createSpawn(...args));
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
    '--said-at', new Date(now()).toISOString(), '--relayed-by', 'agent',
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
  const tile = (period: number): JsonObject => tiled ? { repeats: { idle: 3 }, idle: { duration: period * 3 } } : {};
  const tileCharacter: JsonObject = tiled ? { idle_repeats: 3 } : {};
  const baseCompose = { canvas, plates, order, character, idle_tracks: [] };
  const compose = { ...baseCompose, character: { ...character, ...tileCharacter }, ...tile(4) };
  const post: { step: string; question: string; keep: Json; alternative: Json; words: string }[] = [
    { step: 'camera', question: 'camera_depth', keep: { camera: 'fixed', depth: false }, alternative: { camera: 'fixed', depth: true },
      words: 'Keep the camera fixed with no depth motion.' },
    { step: 'timing', question: 'post_timing', keep: { seconds: 4, loop: true }, alternative: { seconds: 8, loop: true },
      words: 'Loop the four-second idle.' },
    { step: 'composition', question: 'post_composition', keep: { compose }, alternative: { compose: { ...baseCompose, character: { offset: [4, 0] } } },
      words: 'Keep the full backdrop behind the character at its original position.' },
  ];
  create('interview-options', '--adopt', '.');
  const draft = ({ step, question, keep, alternative, words }: typeof post[number], revision: string, context?: JsonObject) => {
    const draftedAt = now();
    const id = `animations-walk-${step}-${revision}`;
    const keepCompose = (keep as { compose?: { idle?: { duration?: unknown } } }).compose;
    const tiledDuration = typeof keepCompose?.idle?.duration === 'number' ? keepCompose.idle.duration : undefined;
    const set = jsonBytes({
      schema: OPTIONS_SPEC, id, question, stage: 'post-interview',
      drafted_by: 'agent', drafted_at: new Date(draftedAt).toISOString(),
      context: context ?? optionContext(project(), 'post-interview', draftedAt, dir), assembly: { rule: 'single' },
      asks: [{ id: question, prompt: `Choose ${step} for the synthetic scene.`, options: [
        { id: 'keep', kind: 'value', label: words, effect: 'Use the proposed value.', fragment: keep,
          recommended: true, reason: question === 'post_composition' && tiledDuration !== undefined
            ? `The tiled take lasts ${tiledDuration} seconds.`
            : 'Fits the recorded synthetic rig.' },
        { id: 'alternative', kind: 'value', label: `Change ${step}`, effect: 'Use the alternate value.', fragment: alternative, recommended: false },
        { id: 'other', kind: 'other', label: 'Other', effect: 'Supply different words.', recommended: false },
        { id: 'auto', kind: 'auto', label: 'Delegate', effect: 'Ask the agent to decide.', recommended: false },
      ] }],
    });
    const path = put(`evidence/interview/${id}.json`, set);
    return { path, sha256: sha256(set) };
  };
  const register = (row: typeof post[number], revision: string, context?: JsonObject) => {
    const { question, step, words } = row;
    const { path, sha256 } = draft(row, revision, context);
    expect(JSON.parse(create('interview-options', question, '.', '--file', path).stdout)).toEqual({ path, sha256 });
    const retained = optionFile(dir, { path, sha256 }).set;
    const [keep, alternative] = (retained.asks as { options: JsonObject[] }[])[0]!.options.filter(option => option.kind === 'value');
    expect(keep!.fragment).not.toEqual(alternative!.fragment);
    return () => JSON.parse(create('interview-answer', question, '.', '--set', path, '--sha256', sha256,
      '--pick', `${question}=keep`, ...relay(`${step}-${revision}`, words)).stdout) as { verbatim: string };
  };
  const citations: JsonObject = {};
  for (const row of post) {
    const answer = register(row, 'original')();
    citations[row.step] = { guide: row.question, asks: [row.question], quote: answer.verbatim };
  }
  const beforeAmend = next();
  expect(beforeAmend.post_option_context?.kind).toBe('adopted-rig');
  expect(beforeAmend.moves.some(move => move.command?.startsWith('rig-create interview-options '))).toBe(false);

  const addPostPlanSteps = () => {
    for (const [i, { step, question }] of post.entries()) {
      create('plan', 'add', step, '.', '--by', 'agent', '--phase', 'post', '--order', String(7 + i),
        '--does', `Prepare the selected ${step}.`, '--produces', `Recorded ${step} for the synthetic scene.`,
        '--rests-on', question, '--bar', 'Follow the recorded owner choice.', '--checkpoint-proposed', 'false');
    }
  };

  return {
    dir, now, run, create, createSpawn, parts, read, project, next, put, relay, status, handoff,
    initial, painting, adoptedHash, canvas, plates, character, order, tile, tileCharacter, baseCompose, compose,
    post, draft, register, citations, beforeAmend, addPostPlanSteps,
  };
}

test.each([
  { name: 'with a tiled composition and no rig replacement', tiled: true },
  { name: 'without a tiled composition', tiled: false },
])('#1260 direction write refuses a hand-written derived timing citation $name', ({ tiled }) => {
  const walk = openAdoptedWalk(tiled);
  const {
    dir, create, createSpawn, read, put, status,
    canvas, plates, character, order, tileCharacter, post, citations, addPostPlanSteps,
  } = walk;
  try {
    addPostPlanSteps();
    create('advance', 'post', '.');
    status(post.map(({ step }) => step), 'in-progress');
    create('record', 'motion', '.', '--adopt');

    const takeDuration = tiled ? 12 : 4;
    const scene = put('specs/direction/compose-scene.json', jsonBytes({
      spec: 'spine-parts-scene/1', canvas, order,
      plates: plates.map(value => ({ ...value, image: `../../${value.image}`, provenance: 'generated' })),
      characters: [{ id: 'actor', build: '../../derived/compose-character', ...character, ...tileCharacter }],
      ...(tiled ? { repeats: { idle: 3 } } : {}),
      animations: { idle: { duration: takeDuration, tracks: [] } },
    }));
    create('scene', 'write', '.', '--compose-scene', scene);

    const validIntent = put('specs/direction/intent.json', jsonBytes({
      take: { duration: takeDuration, loop: true },
      citations,
    }));
    create('direction', 'write', '.', '--file', validIntent);
    expect(JSON.parse(read('specs/direction/direction.json').toString()).citations).toEqual(citations);

    const beforeProject = read('project.json');
    const beforeDirection = read('specs/direction/direction.json');
    const handWrittenIntent = put('specs/direction/intent.json', jsonBytes({
      take: { duration: takeDuration, loop: true },
      citations: { ...citations, timing: { derived_from: 'composition', seconds: 4, loop: true } },
    }));
    const refused = createSpawn('direction', 'write', '.', '--file', handWrittenIntent);
    expect(refused.exitCode).toBe(1);
    expect(refused.stderr).toMatch(/^rig-create: DIRECTION_TIMING_NOT_DERIVED: direction\.citations\.timing: /m);
    expect(refused.stderr).toContain('post_timing');
    expect(read('project.json')).toEqual(beforeProject);
    expect(read('specs/direction/direction.json')).toEqual(beforeDirection);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, 60_000);

test.each([
  { name: 'carries the non-tiled choices', tiled: false, replacementPeriod: 4 },
  { name: 'carries the tiled choices with the same source period', tiled: true, replacementPeriod: 4 },
  { name: 're-asks changed timing and then re-asks both choices on bound Parts RED', tiled: true, replacementPeriod: 5 },
])('#1257 #1266 $name and reaches current handoff', ({ tiled, replacementPeriod }) => {
  const walk = openAdoptedWalk(tiled);
  const {
    dir, now, run, create, createSpawn, parts, read, project, next, put, relay, status, handoff,
    initial, painting, adoptedHash, canvas, plates, character, order, tile, tileCharacter, baseCompose, compose,
    post, draft, register, citations, beforeAmend, addPostPlanSteps,
  } = walk;

  try {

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
    const changedPeriod = replacementPeriod !== 4;
    if (changedPeriod) {
      const sourceConfig = JSON.parse(configBytes.toString());
      sourceConfig.motion.duration = replacementPeriod;
      sourceConfig.motion.tracks[0].period = replacementPeriod;
      put(config, jsonBytes(sourceConfig));
    }
    create('amend', 'rigging', '.', '--kind', 'motion-track', '--target', 'gesture', '--change', animations,
      ...(changedPeriod ? ['--change', config] : []), ...relay('gesture', 'Rebuild with the revised motion.'));
    status(rigSteps, 'in-progress');

    const requirements = 'specs/rig/rig-check-requirements.json';
    cpSync(join(repo, 'templates/example-remesh/evidence/rig-check-requirements.json'), join(dir, requirements));
    parts('rig', '--config', config, '--parts', partsRoot, '--out', 'outputs/rig.next');
    parts('check', '--rig', 'outputs/rig.next', '--parts', partsRoot, '--source', painting, '--requirements', requirements,
      '--out', 'outputs/rig.next/check', '--page-edges', 'free', '--pack-shape', 'polygon', '--no-extremes');
    const replacement = create('record', 'rig', '.', '--from', 'outputs/rig.next', '--config', config, '--json');
    const warnings = [...replacement.stderr.matchAll(/^rig-create: WARN ([A-Z_]+): (.+)$/gm)];
    const changed = warnings.find(([, code]) => code === 'RECORD_ADOPTED_RIG_INPUT_CHANGED');
    expect(changed?.[2]).toContain(`current.rig.files: replacement of accepted v1 changes ${model} after recorded inputs changed at `);
    if (!changedPeriod) expect(read(config)).toEqual(configBytes);
    expect(JSON.parse(replacement.stdout)).toMatchObject({ built_from: expect.arrayContaining([
      { path: config, sha256: sha256(read(config)) },
      { path: animations, sha256: sha256(read(animations)) },
    ]) });
    status(rigSteps, 'done');
    create('advance', 'rig-review', '.');
    create('advance', 'post-interview', '.');

    const beforeNext = read('project.json');
    const reasked = changedPeriod ? [post[1]!] : [];
    const timingGuidance = `The tiled composition fixes post_timing at ${replacementPeriod} s with loop:true.`;
    const reask = next();
    expect(reask.refusals).toEqual([]);
    expect(reask.post_option_context?.kind).toBe('current-rig');
    expect(reask.moves.filter(move => move.command?.startsWith('rig-create interview-options ')).map(move => move.command))
      .toEqual(reasked.map(({ question }) => `rig-create interview-options ${question} ${dir} --file '<option-set.json>'`));
    expect(reask.moves.some(move => move.command?.startsWith('rig-create direction write '))).toBe(false);
    expect(reask.direction_intent_follow_up).toBeUndefined();
    const text = create('next', dir).stdout;
    for (const { step, question } of reasked) {
      expect(text).toContain(`evidence/interview/animations-walk-${step}-original.json. Draft ${question}`);
    }
    if (!changedPeriod) {
      const warnings = reask.warnings?.filter(warning => warning.code === 'POST_REBUILD_ANSWERS_CARRIED');
      expect(warnings).toHaveLength(1);
      expect(warnings?.[0]?.message).toContain('camera_depth carried pending compose');
      expect(warnings?.[0]?.message).toContain('post_composition carried pending compose');
      expect(warnings?.[0]?.message).toContain('post_timing carried');
    }
    if (tiled && !changedPeriod) {
      expect(reask.awaits.some(path => path.includes('post_timing'))).toBe(false);
      expect(reask.moves.some(move => move.command?.includes('interview-answer post_timing'))).toBe(false);
      expect(reask.post_timing_guidance).toBe(timingGuidance);
      expect(text.split('\n').filter(line => line.includes(timingGuidance))).toHaveLength(1);
      const timing = post[1]!;
      const wrong = draft({ ...timing, keep: { seconds: replacementPeriod, loop: true } }, 'wrong', reask.post_option_context);
      expect(() => interviewOptionsCommand([timing.question, dir, '--file', wrong.path], now()))
        .toThrow(expect.objectContaining({ code: 'POST_TIMING_TILED_MISMATCH', exitCode: 1,
          message: expect.stringContaining(`${wrong.path}.asks[0].options[1].fragment`) }));
      const fixed = { seconds: replacementPeriod, loop: true };
      const duplicate = draft({ ...timing, keep: fixed, alternative: fixed }, 'duplicate', reask.post_option_context);
      expect(() => interviewOptionsCommand([timing.question, dir, '--file', duplicate.path], now()))
        .toThrow(expect.objectContaining({ code: 'POST_TIMING_FIXED_BY_COMPOSITION', exitCode: 1 }));
    }
    const sourceAnswer = beforeAmend.answers?.find(answer => answer.question_id === 'reference');
    const reference = collectItems(project(), { collection: null }).find(item => item.id === 'reference');
    if (reference?.state.state !== 'user') throw new Error('Expected the retained source reference answer');
    const choice = reference.state.answer.choice as JsonObject;
    expect(optionFile(dir, choice.set).set.context).toMatchObject({ kind: 'inputs' });
    expect(reask.answers?.find(answer => answer.question_id === 'reference')).toEqual(sourceAnswer!);
    expect(reask.moves.some(move => move.awaits === sourceAnswer!.field)).toBe(false);
    expect(read('project.json')).toEqual(beforeNext);

    if (changedPeriod) {
      const timing = post[1]!;
      const fixed = { seconds: replacementPeriod, loop: true };
      const pick = register({ ...timing, keep: fixed, alternative: { ...fixed, beats: [] } }, 'replacement', reask.post_option_context);
      expect(next().moves).toContainEqual(expect.objectContaining({ command: expect.stringContaining('rig-create interview-answer post_timing ') }));
      const answer = pick();
      citations[timing.step] = { guide: timing.question, asks: [timing.question], quote: answer.verbatim };
    }
    addPostPlanSteps();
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
    const writeScene = (duration: number) => {
      const scene = put('specs/direction/compose-scene.json', jsonBytes({
        spec: 'spine-parts-scene/1', canvas, order,
        plates: plates.map(value => ({ ...value, image: `../../${value.image}`, provenance: 'generated' })),
        characters: [{ id: 'actor', build: `../../${characterBuild}`, ...character, ...tileCharacter }],
        ...(tiled ? { repeats: { idle: 3 } } : {}),
        animations: { idle: { duration, tracks: [] } },
      }));
      create('scene', 'write', '.', '--compose-scene', scene);
      return scene;
    };
    const takeDuration = tiled ? 3 * replacementPeriod : replacementPeriod;
    const scene = writeScene(changedPeriod ? 12 : takeDuration);
    const writeDirection = `rig-create direction write ${dir} --file specs/direction/intent.json`;
    const isReask = (command: string | null) => command?.startsWith('rig-create interview-options ');
    const postNext = next();
    expect(postNext.effective_stage).toBe('post');
    expect(postNext.moves.filter(move => isReask(move.command))).toHaveLength(0);
    expect(postNext.direction_intent_follow_up).toBeUndefined();
    if (tiled && !changedPeriod) {
      expect(next().moves.some(move => move.command?.includes('interview-options post_timing'))).toBe(false);
      expect(collectItems(project(), { collection: null }).find(item => item.id === 'post_timing')?.raw)
        .toMatchObject({ value: { seconds: 4, loop: true }, choice: { set: { path: 'evidence/interview/animations-walk-timing-original.json' } } });
    }
    const writeIntent = (duration: number) => put('specs/direction/intent.json', jsonBytes({ take: { duration, loop: true }, citations }));
    const intent = writeIntent(changedPeriod ? 12 : takeDuration);
    expect(next().moves).toContainEqual(expect.objectContaining({ command: writeDirection }));
    create('direction', 'write', '.', '--file', intent);
    expect(JSON.parse(read('specs/direction/direction.json').toString()).citations).toEqual(tiled && !changedPeriod ? {
      ...citations, timing: { derived_from: 'composition', seconds: replacementPeriod, loop: true },
    } : citations);
    if (!tiled) {
      const beforeProject = read('project.json');
      const beforeDirection = read('specs/direction/direction.json');
      const handWritten = put('specs/direction/hand-written-intent.json', jsonBytes({
        take: { duration: takeDuration, loop: true },
        citations: { ...citations, timing: { derived_from: 'composition', seconds: replacementPeriod, loop: true } },
      }));
      const refused = createSpawn('direction', 'write', '.', '--file', handWritten);
      expect(refused.exitCode).toBe(1);
      expect(refused.stderr).toMatch(/^rig-create: DIRECTION_TIMING_NOT_DERIVED: direction\.citations\.timing: /m);
      expect(refused.stderr).toContain('post_timing');
      expect(read('project.json')).toEqual(beforeProject);
      expect(read('specs/direction/direction.json')).toEqual(beforeDirection);
    }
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
    const stagedCompose = () => {
      const command = next().moves.find(move => move.command?.startsWith('rig-create scene compose-rebuild '))?.command;
      const from = /--out (outputs\/direction\.next-[a-f0-9]{64})$/.exec(command ?? '')?.[1];
      if (!from) throw Error(`expected compose from next: ${JSON.stringify(next().moves)}`);
      return from;
    };
    const from = stagedCompose();
    if (changedPeriod) {
      const failed = createSpawn('scene', 'compose-rebuild', '.', '--out', from);
      expect(failed.exitCode, failed.stdout + failed.stderr).toBe(1);
      expect(failed.stdout).toContain('FAIL  SCENE_REPEAT_DURATION:');
      const red = next();
      expect(red.moves.filter(move => isReask(move.command)).map(move => move.act)).toEqual([
        expect.stringContaining('SCENE_REPEAT_DURATION:'),
        expect.stringContaining('SCENE_REPEAT_DURATION:'),
      ]);
      const camera = post[0]!;
      const composition = post[2]!;
      const picks = [
        [camera, register(camera, 'replacement', red.post_option_context)],
        [composition, register({ ...composition, keep: { compose: { ...compose, ...tile(replacementPeriod) } } }, 'replacement', red.post_option_context)],
      ] as const;
      for (const [row, pick] of picks) {
        const answer = pick();
        citations[row.step] = { guide: row.question, asks: [row.question], quote: answer.verbatim };
        create('plan', 'revise', row.step, '.', '--by', 'agent', '--reason', 'Follow the post choice after the refused compose.');
      }
      renameSync(join(dir, from), join(dir, `${from}-red`));
      writeScene(takeDuration);
      create('direction', 'write', '.', '--file', writeIntent(takeDuration));
    }
    const ready = next();
    // Fresh answers may return the project to the ordinary compose route.
    const rebuiltCompose = ready.moves.some(move => move.command?.startsWith('rig-create scene compose-rebuild '));
    const greenFrom = rebuiltCompose ? stagedCompose() : 'outputs/direction.next';
    if (rebuiltCompose) create('scene', 'compose-rebuild', '.', '--out', greenFrom);
    else parts('compose', '--scene', scene, '--out', greenFrom, ...seamFlags);
    create('record', 'direction', '.', '--from', greenFrom, '--direction', 'specs/direction/direction.json');
    if (tiled) {
      expect(JSON.parse(read('outputs/direction/scene.json').toString())).toMatchObject({
        idle_duration: takeDuration, characters: [expect.objectContaining({ idle_duration: replacementPeriod })],
      });
    }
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
    if (tiled && replacementPeriod === 4) {
      register({ ...post[2]!, keep: { compose: baseCompose } }, 'non-tiled')();
      create('plan', 'revise', 'composition', '.', '--by', 'agent', '--reason', 'Follow the new non-tiled owner choice.');
      const afterReanswer = JSON.parse(create('interview', '--check', '.', '--json').stdout) as {
        refusals: { code: string }[];
        warnings: { code: string }[];
      };
      expect(afterReanswer.refusals).toEqual([]);
      expect(afterReanswer.warnings.map(warning => warning.code)).not.toContain('DIRECTION_TIMING_NOT_DERIVED');
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, 240_000);
