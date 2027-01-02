import { expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, delimiter, dirname, join, resolve } from 'node:path';
import { EXAMPLE_NOW, EXAMPLE_SOURCE_DATE_EPOCH } from '../scripts/example-time.ts';
import { prepareCandidateScene, resolveCandidateSet, verifyCandidateOutput } from '../src/candidate.ts';
import { asArray, collectItems } from '../src/check.ts';
import { interviewOptionsCommand } from '../src/choice-writers.ts';
import { optionContext, optionFile, OPTIONS_SPEC } from '../src/choices.ts';
import type { NextReport } from '../src/next.ts';
import type { Handoff } from '../src/review-handoff.ts';
import type { Json, JsonObject } from '../src/templates.ts';
import { withPublishedCurrentDirection } from './current-direction-publication-fixture.ts';
import { dispatchCli } from './dispatch-cli.ts';

const repo = resolve(import.meta.dir, '..');
const fixture = join(import.meta.dir, 'fixtures/adopted-animations');
const nodeModules = join(repo, 'node_modules');
const config = 'specs/rig/config.json';
const animations = 'specs/rig/animations.json';
const partsRoot = 'outputs/v1/out';
const model = 'check/build/skeleton.model.json';
const rigPreparationSteps = ['bones', 'meshes', 'constraints'];

const sha256 = (bytes: string | Buffer) => createHash('sha256').update(bytes).digest('hex');
const jsonBytes = (value: Json) => `${JSON.stringify(value, null, 2)}\n`;
const reasks = (report: NextReport) => report.moves.filter(move => move.command?.startsWith('rig-create interview-options '));

function expectNoLegacyPostReask(report: NextReport): void {
  expect(report.awaits.filter(path => /camera_depth|post_timing/.test(path))).toEqual([]);
  expect(report.moves.filter(move => /camera_depth|post_timing/.test(`${move.awaits} ${move.command ?? ''}`))).toEqual([]);
}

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
  const createSpawn = (...args: string[]) => spawn([join(repo, 'tests/cli-at.ts'), new Date(now()).toISOString(), ...args]);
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
  const readCreate = (command: 'next' | 'handoff', throughCli: boolean) => {
    const args = [command, command === 'handoff' ? '.' : dir, '--json'];
    if (throughCli) return create(...args).stdout;
    const result = dispatchCli(args, dir, now());
    return checked('rig-create', args, {
      exitCode: result.code, stdout: result.stdout, stderr: result.stderr,
    }).stdout;
  };
  const next = (throughCli = false): NextReport => JSON.parse(readCreate('next', throughCli));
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
  const handoff = (throughCli = false): Extract<Handoff, { record: 'current.rig' }> => {
    const report = JSON.parse(readCreate('handoff', throughCli)) as Handoff;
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
  create('advance', 'motion', '.');
  create('record', 'motion', '.', '--adopt');
  create('advance', 'direction', '.');
  create('plan', 'propose', 'direction', '.', '--by', 'agent',
    '--file', put('plans/direction.md', 'Use the recorded rig and motion for the synthetic take.\n'));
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
    const duration = typeof keepCompose?.idle?.duration === 'number' ? keepCompose.idle.duration : undefined;
    const set = jsonBytes({
      schema: OPTIONS_SPEC, id, question, stage: 'post-interview',
      drafted_by: 'agent', drafted_at: new Date(draftedAt).toISOString(),
      context: context ?? optionContext(project(), 'post-interview', draftedAt, dir), assembly: { rule: 'single' },
      asks: [{ id: question, prompt: `Choose ${step} for the synthetic scene.`, options: [
        { id: 'keep', kind: 'value', label: words, effect: 'Use the proposed value.', fragment: keep,
          recommended: true, reason: question === 'post_composition' && duration !== undefined
            ? `The take lasts ${duration} seconds.`
            : 'Fits the recorded synthetic rig.' },
        { id: 'alternative', kind: 'value', label: `Change ${step}`, effect: 'Use the alternate value.', fragment: alternative, recommended: false },
        { id: 'other', kind: 'other', label: 'Other', effect: 'Supply different words.', recommended: false },
        { id: 'auto', kind: 'auto', label: 'Delegate', effect: 'Ask the agent to decide.', recommended: false },
      ] }],
    });
    const path = put(`evidence/interview/${id}.json`, set);
    return { id, path, sha256: sha256(set) };
  };
  const register = (row: typeof post[number], revision: string, context?: JsonObject) => {
    const { question, step, words } = row;
    const { id, path, sha256 } = draft(row, revision, context);
    expect(JSON.parse(create('interview-options', question, '.', '--file', path).stdout)).toEqual({ path, sha256 });
    const retained = optionFile(dir, { path, sha256 }).set;
    const [keep, alternative] = (retained.asks as { options: JsonObject[] }[])[0]!.options.filter(option => option.kind === 'value');
    expect(keep!.fragment).not.toEqual(alternative!.fragment);
    const answer = () => JSON.parse(create('interview-answer', question, '.', '--set', path, '--sha256', sha256,
      '--pick', `${question}=keep`, ...relay(`${step}-${revision}`, words)).stdout) as JsonObject;
    return { id, path, sha256, answer };
  };
  const citations: JsonObject = {};
  for (const row of post) {
    const answer = register(row, 'original').answer();
    citations[row.step] = { guide: row.question, asks: [row.question], quote: answer.verbatim! };
  }
  const beforeAmend = next();
  expect(beforeAmend.post_option_context?.kind).toBe('adopted-rig');
  expect(beforeAmend.moves.some(move => move.command?.startsWith('rig-create interview-options '))).toBe(false);

  const addPostPlanSteps = (compositionOnly = false) => {
    const rows = compositionOnly ? post.filter(row => row.question === 'post_composition') : post;
    for (const [i, { step, question }] of rows.entries()) {
      create('plan', 'add', step, '.', '--by', 'agent', '--phase', 'post', '--order', String(7 + i),
        '--does', `Prepare the selected ${step}.`, '--produces', `Recorded ${step} for the synthetic scene.`,
        '--rests-on', question, '--bar', 'Follow the recorded owner choice.');
    }
  };

  return {
    dir, now, run, create, createSpawn, parts, read, project, next, put, relay, status, handoff,
    initial, painting, adoptedHash, canvas, plates, character, order, tileCharacter, baseCompose,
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
    status(post.map(({ step }) => step), 'in-progress');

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
  { name: 'carries valid non-tiled legacy choices', tiled: false, replacementPeriod: 4 },
  { name: 'carries valid tiled legacy choices at the same source period', tiled: true, replacementPeriod: 4 },
  { name: 'renders and relays a fresh composition pick when a retime invalidates legacy timing', tiled: false, replacementPeriod: 5 },
])('#1257 #1266 #1305 $name and reaches current handoff', async ({ tiled, replacementPeriod }) => {
  const walk = openAdoptedWalk(tiled);
  const repick = replacementPeriod !== 4;
  const {
    dir, now, run, create, parts, read, project, next, put, relay, status, handoff,
    initial, painting, adoptedHash, canvas, plates, character, order, tileCharacter, baseCompose,
    post, draft, register, citations, beforeAmend, addPostPlanSteps,
  } = walk;
  const postRecord = (id: string) => collectItems(project(), { collection: null }).find(item => item.kind === 'post' && item.id === id)!.record;
  const legacyRecords = () => ['camera_depth', 'post_timing'].map(postRecord);
  const originalLegacy = legacyRecords();
  const originalComposition = postRecord('post_composition');

  try {
    expect(originalLegacy.map(row => row.guide)).toMatchObject([
      { value: { camera: 'fixed', depth: false } }, { value: { seconds: 4, loop: true } },
    ]);
    const configBytes = read(config);
    expect(JSON.parse(read('evidence/v1/registration/compile-report.json').toString())).toMatchObject({
      gates: expect.arrayContaining([
        expect.objectContaining({ atlas: 'packed', stats: expect.objectContaining({ physicsConstraints: 0 }) }),
      ]),
    });
    const target = repick ? 'idle' : 'gesture';
    if (repick) {
      const retimed = JSON.parse(configBytes.toString()) as { motion: { duration: number; tracks: { period: number }[] } };
      expect(retimed.motion.duration).toBe(4);
      retimed.motion.duration = replacementPeriod;
      for (const track of retimed.motion.tracks) track.period = replacementPeriod;
      put(config, jsonBytes(retimed));
    } else {
      const motion = JSON.parse(read(animations).toString()) as {
        animations: { gesture: { tracks: { keys: { v: number[] }[] }[] } };
      };
      const tracks = motion.animations.gesture.tracks;
      expect(tracks).toHaveLength(1);
      const key = tracks[0]!.keys[1]!;
      expect(key.v[0]).toBe(1);
      key.v[0] = 2;
      put(animations, jsonBytes(motion));
    }
    create('amend', 'rigging', '.', '--kind', 'motion-track', '--target', target, '--change', repick ? config : animations,
      ...relay(target, repick ? 'Rebuild with a five-second idle.' : 'Rebuild with the revised gesture.'));
    status([...rigPreparationSteps, 'motion'], 'in-progress');
    create('plan', 'revise', 'constraints', '.', '--by', 'agent', '--no-physics-required');

    const requirements = 'specs/rig/rig-check-requirements.json';
    cpSync(join(repo, 'templates/example-remesh/evidence/rig-check-requirements.json'), join(dir, requirements));
    parts('rig', '--config', config, '--parts', partsRoot, '--out', 'outputs/rig.next');
    parts('check', '--rig', 'outputs/rig.next', '--parts', partsRoot, '--source', painting, '--requirements', requirements,
      '--out', 'outputs/rig.next/check', '--page-edges', 'free', '--pack-shape', 'polygon', '--no-extremes');
    const replacement = create('record', 'rig', '.', '--from', 'outputs/rig.next', '--config', config, '--json');
    const warnings = [...replacement.stderr.matchAll(/^rig-create: WARN ([A-Z_]+): (.+)$/gm)];
    const changed = warnings.find(([, code]) => code === 'RECORD_ADOPTED_RIG_INPUT_CHANGED');
    expect(changed?.[2]).toContain(`current.rig.files: replacement of accepted v1 changes ${model} after recorded inputs changed at `);
    if (!repick) expect(read(config)).toEqual(configBytes);
    expect(JSON.parse(replacement.stdout)).toMatchObject({ built_from: expect.arrayContaining([
      { path: config, sha256: sha256(read(config)) },
      { path: animations, sha256: sha256(read(animations)) },
    ]) });
    expect(JSON.parse(read('outputs/rig/motion.json').toString())).toMatchObject({
      animations: { idle: { duration: replacementPeriod, loop: true } },
    });
    status(rigPreparationSteps, 'done');

    const beforeNext = read('project.json');
    const beforeMotion = next();
    expect(beforeMotion.refusals).toEqual([]);
    expect(beforeMotion.post_option_context?.kind).toBe('current-rig');
    expectNoLegacyPostReask(beforeMotion);
    expect(beforeMotion.moves.some(move => move.command?.startsWith('rig-create direction write '))).toBe(false);
    const sourceAnswer = beforeAmend.answers?.find(answer => answer.question_id === 'reference');
    const reference = collectItems(project(), { collection: null }).find(item => item.id === 'reference');
    if (reference?.state.state !== 'user') throw new Error('Expected the retained source reference answer');
    const choice = reference.state.answer.choice as JsonObject;
    expect(optionFile(dir, choice.set).set.context).toMatchObject({ kind: 'inputs' });
    expect(beforeMotion.answers?.find(answer => answer.question_id === 'reference')).toEqual(sourceAnswer!);
    expect(beforeMotion.moves.some(move => move.awaits === sourceAnswer!.field)).toBe(false);
    expect(read('project.json')).toEqual(beforeNext);

    const seamFlags = ['--loop-seam-bar', '8,0', '--loop-seam-cap', '12'];
    put('specs/motion/loop-seam.json', jsonBytes({ channel_delta: 8, pixels_above: 0, warmup_cap: 12 }));
    run('rigc', join(nodeModules, '@rig-c/core/bin/rigc.cjs'), [
      'render', '--candidate', 'outputs/rig/check/build', '--out', 'outputs/motion.next',
      '--animation', 'idle', '--fps', '1', '--max', '32', '--poser', 'core', ...seamFlags,
    ]);
    create('record', 'motion', '.', '--from', 'outputs/motion.next');
    status(['motion'], 'done');

    const characterBuild = 'derived/compose-character';
    const takeDuration = tiled ? 3 * replacementPeriod : replacementPeriod;
    const authorScene = (path: string, zoom?: number) => put(path, jsonBytes({
      spec: 'spine-parts-scene/1', canvas, order,
      plates: plates.map(value => ({ ...value, image: `../../${value.image}`, provenance: 'generated' })),
      characters: [{ id: 'actor', build: `../../${characterBuild}`, ...character, ...tileCharacter }],
      ...(tiled ? { repeats: { idle: 3 } } : {}),
      animations: { idle: { duration: takeDuration, loop: true, tracks: [] } },
      ...(zoom === undefined ? {} : { camera: { backdrop: 'backdrop', tracks: { idle: [
        { t: 0, pan: [0, 0], zoom: 1.01 }, { t: takeDuration / 2, pan: [0, 0], zoom }, { t: takeDuration, pan: [0, 0], zoom: 1.01 },
      ] } } }),
    }));
    const rebuilt = next();
    expect(rebuilt.refusals).toEqual([]);
    expectNoLegacyPostReask(rebuilt);
    const scene = authorScene('specs/direction/compose-scene.json', repick ? 1.05 : undefined);
    let compositionCitation = citations.composition!;
    if (repick) {
      expect(reasks(rebuilt).map(move => move.command)).toEqual([
        expect.stringContaining(`rig-create interview-options post_composition ${dir} --file `),
      ]);
      expect(rebuilt.moves.some(move => move.command?.startsWith('rig-create direction write '))).toBe(false);
      const fragment = (path: string) => ({ compose: { ...baseCompose, idle: { duration: takeDuration },
        camera_scene: { path, sha256: sha256(read(path)) } } });
      const fresh = register({ ...post[2]!, keep: fragment(scene), alternative: { compose: { ...baseCompose, idle: { duration: takeDuration } } },
        words: 'Use the five-second take with the gentle camera push.' }, 'retimed', rebuilt.post_option_context);
      const pending = next();
      expectNoLegacyPostReask(pending);
      expect(pending.moves).toContainEqual(expect.objectContaining({
        command: expect.stringContaining(`rig-create candidate open ${dir} --question post_composition --set ${fresh.id} `),
      }));
      expect(pending.moves).toContainEqual(expect.objectContaining({
        command: expect.stringContaining(`rig-create interview-answer post_composition ${dir} --set ${fresh.path} --sha256 ${fresh.sha256} `),
      }));
      expect(pending.moves.some(move => move.command?.startsWith('rig-create direction write '))).toBe(false);

      // Use the candidate verifier with the real Parts producer. Opening Review is unnecessary for this check.
      create('scene', 'stage-compose', '.', '--compose-scene', scene);
      const snapshot = project();
      const { options } = resolveCandidateSet(dir, snapshot, 'post_composition', fresh.id, now());
      const snapshots = new Map<string, Buffer>();
      const candidate = prepareCandidateScene(dir, snapshot, options.find(option => option.optionId === 'keep')!,
        'derived/retimed-preview/scene.json', snapshots);
      expect(candidate.source).toEqual({ path: scene, sha256: sha256(read(scene)) });
      const fixed = prepareCandidateScene(dir, snapshot, options.find(option => option.optionId === 'alternative')!,
        'derived/fixed-preview/scene.json', new Map());
      expect(fixed).toMatchObject({ generated: true, keyed: false, takeDuration });
      expect(read('derived/fixed-preview/character/parts.json')).toEqual(read(`${partsRoot}/parts.json`));
      const preview = 'outputs/retimed-preview';
      parts('compose', '--scene', candidate.source.path, '--out', preview, '--no-extremes');
      expect(verifyCandidateOutput(dir, snapshot, preview, candidate, snapshots)).toMatchObject({ duration: takeDuration, loop: true });
      expect(sha256(read(fresh.path))).toBe(fresh.sha256);
      rmSync(join(dir, characterBuild), { recursive: true });
      const chosen = fresh.answer();
      expect(chosen.choice).toMatchObject({ set: { path: fresh.path, sha256: fresh.sha256 }, picks: [{ ask: 'post_composition', option_id: 'keep' }] });
      expect(postRecord('post_composition').history).toEqual([...asArray(originalComposition.history), originalComposition.guide]);
      compositionCitation = { guide: 'post_composition', asks: ['post_composition'], quote: chosen.verbatim! };
    } else {
      expect(reasks(rebuilt)).toEqual([]);
      expect(rebuilt.warnings?.filter(warning => warning.code === 'POST_REBUILD_ANSWERS_CARRIED')).toEqual([
        expect.objectContaining({ message: expect.stringContaining('post_composition carried pending compose') }),
      ]);
      expect(postRecord('post_composition')).toEqual(originalComposition);
      if (tiled) {
        // The old three-answer writer still refuses invalid legacy timing drafts.
        const timing = post[1]!;
        const fixed = { seconds: replacementPeriod, loop: true };
        const wrong = draft({ ...timing, keep: fixed }, 'wrong', rebuilt.post_option_context);
        expect(() => interviewOptionsCommand([timing.question, dir, '--file', wrong.path], now()))
          .toThrow(expect.objectContaining({ code: 'POST_TIMING_TILED_MISMATCH', exitCode: 1,
            message: expect.stringContaining(`${wrong.path}.asks[0].options[1].fragment`) }));
        const duplicate = draft({ ...timing, keep: fixed, alternative: fixed }, 'duplicate', rebuilt.post_option_context);
        expect(() => interviewOptionsCommand([timing.question, dir, '--file', duplicate.path], now()))
          .toThrow(expect.objectContaining({ code: 'POST_TIMING_FIXED_BY_COMPOSITION', exitCode: 1 }));
      }
    }
    expect(legacyRecords()).toEqual(originalLegacy);
    addPostPlanSteps(true);
    const postSteps = ['composition'];
    status(postSteps, 'in-progress');
    create('scene', 'write', '.', '--compose-scene', scene);
    const writeDirection = `rig-create direction write ${dir} --file specs/direction/intent.json`;
    const postNext = next();
    expect(postNext).toMatchObject({ stage: 'direction', effective_stage: 'direction' });
    expect(reasks(postNext)).toEqual([]);
    expectNoLegacyPostReask(postNext);
    expect(postNext.direction_intent_follow_up).toBeUndefined();
    const directionCitations = { composition: compositionCitation };
    const intent = put('specs/direction/intent.json', jsonBytes({ take: { duration: takeDuration, loop: true }, citations: directionCitations }));
    expect(next().moves).toContainEqual(expect.objectContaining({ command: writeDirection }));
    create('direction', 'write', '.', '--file', intent);
    expect(JSON.parse(read('specs/direction/direction.json').toString()).citations).toEqual(directionCitations);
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
    // The tiled walk still exercises the piped CLI for the runnable compose
    // command and the final handoff. Other reads use the same dispatcher.
    const ready = next(tiled);
    const command = ready.moves.find(move => move.command?.includes(' && rig-parts compose '))?.command;
    const from = /--out (outputs\/direction\.next(?:-[a-f0-9]{64})?) /.exec(command ?? '')?.[1];
    if (!from || (!repick && from === 'outputs/direction.next')) {
      throw new Error(`Expected Parts compose from next: ${JSON.stringify(ready.moves)}`);
    }
    const request = `${from}.motion-seams-request.json`;
    const seamRequest = '{"spec":"rig-parts-motion-seams-request/1","animation":"idle","fps":1}';
    expect(command).toBe(`(cd ${dir} && printf '%s\\n' '${seamRequest}' > ${request} && rig-parts compose --scene ${scene} --out ${from} ${seamFlags.join(' ')} --motion-seams ${request}`
      + ` && (status=0; receipt=$(rig-parts compose --verify-motion-seams ${from} --motion-seams ${request} || { status=$?; printf .; exit "$status"; }; printf .) || status=$?; `
      + `receipt=\${receipt%.}; printf '%s' "$receipt"; `
      + `if [ "$status" -eq 1 ] && [ -n "$receipt" ] && [ "$receipt." = "$(printf '%s' "$receipt" | LC_ALL=C grep -E '^bound motion seams: SKIP — (NO_DECLARED_PAIRS|INCOMPLETE), [0-9]+ verified frame[(]s[)]; binding SHA-256 [a-f0-9]{64}$'; printf .)" ]; then exit 0; fi; exit "$status"))`);
    put(request, `${seamRequest}\n`);
    parts('compose', '--scene', scene, '--out', from, ...seamFlags, '--motion-seams', request);
    const directionSpec = 'specs/direction/direction.json';
    expect(next().moves).toContainEqual(expect.objectContaining({
      command: `rig-create record direction ${dir} --from ${from} --direction ${directionSpec}`,
    }));
    create('record', 'direction', '.', '--from', from, '--direction', directionSpec);
    expect(JSON.parse(read('outputs/direction/scene.json').toString())).toMatchObject({
      ...(repick ? { spec: 'spine-parts-scene-report/2' } : {}),
      idle_duration: takeDuration, characters: [expect.objectContaining({ idle_duration: replacementPeriod })],
    });
    status(postSteps, 'done');
    await withPublishedCurrentDirection(dir, now(), () => create('advance', 'accepted', '.'));

    expect(JSON.parse(create('interview', '--check', '.', '--json').stdout)).toMatchObject({
      stage: 'accepted', effective_stage: 'accepted', refusals: [],
    });
    expect(legacyRecords()).toEqual(originalLegacy);
    if (!repick) expect(postRecord('post_composition')).toEqual(originalComposition);
    expect(project().versions).toEqual(initial.versions!);
    const { files } = handoff(tiled);
    const rebuiltPath = `outputs/rig/${model}`;
    const rebuiltHash = sha256(read(rebuiltPath));
    expect(files).toContainEqual({ path: rebuiltPath, sha256: rebuiltHash });
    expect(rebuiltHash).not.toBe(adoptedHash);
    expect(files.filter(file => file.path.startsWith('outputs/v1/'))).toHaveLength(0);
    if (tiled) {
      register({ ...post[2]!, keep: { compose: baseCompose } }, 'non-tiled').answer();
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
