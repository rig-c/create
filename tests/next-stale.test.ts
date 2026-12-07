import { expect, test } from 'bun:test';
import { cpSync, existsSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { delimiter, dirname, join } from 'node:path';
import { generateExampleParts } from '../scripts/generate-example-parts.ts';
import { withExampleReviewJob } from '../scripts/example-current-review.ts';
import { EXAMPLE_ANCHOR, EXAMPLE_SOURCE_DATE_EPOCH } from '../scripts/example-time.ts';
import { amendCommand } from '../src/amend-writer.ts';
import { asArray, checkProject, isObject } from '../src/check.ts';
import { currentRecordHash, outputSetHash, PARTS_REPLACEMENT_SPEC, sha256, treeFiles, type CurrentKind } from '../src/current.ts';
import { MOTION_SEAMS_REPORT, MOTION_SEAMS_REQUEST_SPEC } from '../src/direction-motion-seams.ts';
import { CURRENT_SCENE_PATH, CURRENT_SCENE_SPEC } from '../src/scene.ts';
import { ledgerCommand } from '../src/fix-ledger.ts';
import { shellWord } from '../src/job-acts.ts';
import { JOB_BINDING_FILE, acknowledgedDirectionCitation, writePrivateJson } from '../src/job-outbox.ts';
import { nextCommand, nextProject, type NextReport } from '../src/next.ts';
import { resolveAdoptSource } from '../src/record-adopt.ts';
import { recordCommand } from '../src/record.ts';
import { PROJECT_STAGE_ORDER, stageIndex } from '../src/stages.ts';
import { readTemplate, TEMPLATES_DIR, type Json, type JsonObject } from '../src/templates.ts';
import { advanceCommand, planCommand, signoffCommand, testClock } from './clock.ts';
import { fixture, obj, plantLegacyReopen, retainSignoffs, type Mutate } from './fixtures.ts';
import { ownerChatArgs, tempDir } from './helpers.ts';

const CONFIG = 'specs/rig/config.json';
const PARTS = 'outputs/parts/parts.json';
const MODEL = 'outputs/rig/check/build/skeleton.model.json';
const FRAMES = 'outputs/motion/frames.json';
const RIG_RUN = 'outputs/rig/build-run.json';
const MOTION_RUN = 'outputs/motion/render-run.json';
const DIRECTION_RUN = 'outputs/direction/compose-run.json';
const BUILD_ARGS = ['build', '--config', `../../${CONFIG}`, '--source', '../../inputs/painting.png', '--full', '../../layers/full', '--out', '.'];
const RENDER_ARGS = ['--candidate', '../rig/check/build', '--animation', "idle's take", '--out=.'];

function put(dir: string, path: string, value: JsonObject): void {
  mkdirSync(dirname(join(dir, path)), { recursive: true });
  writeFileSync(join(dir, path), `${JSON.stringify(value)}\n`);
}

function binding(dir: string, path: string): { path: string; sha256: string } {
  return { path, sha256: sha256(readFileSync(join(dir, path))) };
}

function currentNode(dir: string, kind: CurrentKind, run: string, report: string, inputs: string[]): JsonObject {
  const files = treeFiles(dir, `outputs/${kind}`);
  return { at: testClock.iso(), built_by: 'agent', built_with: {}, files, files_sha256: outputSetHash(files),
    built_from: inputs.map(path => binding(dir, path)), run: binding(dir, run), report: binding(dir, report) };
}

const stamp = { started_at: '2026-11-25T00:00:00.000Z', finished_at: '2026-11-25T00:00:01.000Z' };
const partsPackage = { name: '@rig-c/parts', version: '2.56.0' };
const corePackage = { name: '@rig-c/core', version: '3.8.1' };

/** Reusable by the before/after `next --json` comparison against the base checkout. */
export function staleFixture(mutate?: Mutate): string {
  const dir = fixture(mutate, 'example-numbered/example-project.json');
  const reasonFile = join(tempDir(), 'retire-t1.txt');
  writeFileSync(reasonFile, 'The signed example fix is outside this synthetic rebuild scenario.\n');
  ledgerCommand(['retire', 'T1', dir, '--by', 'user', '--reason-file', reasonFile], testClock.now());
  put(dir, CONFIG, { synthetic: 'rig config' });
  put(dir, PARTS, { parts: ['face'] });

  put(dir, MODEL, { synthetic: 'model' });
  put(dir, RIG_RUN, { spec: 'rig-run/2', package: partsPackage, command: 'build', ...stamp,
    config: { ...binding(dir, CONFIG), path: `../../${CONFIG}` },
    outputs: [{ ...binding(dir, MODEL), path: 'check/build/skeleton.model.json' }], argv: BUILD_ARGS });
  put(dir, FRAMES, { frames: 1 });
  put(dir, MOTION_RUN, { spec: 'rigc-run/2', package: corePackage, command: 'render', argv: RENDER_ARGS, ...stamp,
    inputs: [{ role: 'skeleton', path: '../rig/check/build/skeleton.model.json', sha256: binding(dir, MODEL).sha256 }],
    outputs: [{ ...binding(dir, FRAMES), path: 'frames.json' }] });
  put(dir, 'outputs/direction/take.json', { take: 1 });
  put(dir, DIRECTION_RUN, { spec: 'rig-compose-run/1', argv: ['compose', '--out', '.'] });

  const rig = currentNode(dir, 'rig', RIG_RUN, MODEL, [PARTS, CONFIG]);
  rig.rebuild = { recorded: true, runs: [{ ...binding(dir, RIG_RUN), spec: 'rig-run/2', argv: BUILD_ARGS }] };
  const motion = currentNode(dir, 'motion', MOTION_RUN, FRAMES, [MODEL]);
  const direction = currentNode(dir, 'direction', DIRECTION_RUN, 'outputs/direction/take.json', [FRAMES]);
  // Parts has already been replaced. Only the rig's direct binding has changed.
  put(dir, PARTS, { parts: ['face', 'eyelid'] });
  put(dir, 'outputs/parts/run.json', { spec: 'rig-run/1', package: partsPackage, command: 'assemble', ...stamp,
    config: { ...binding(dir, CONFIG), path: `../../${CONFIG}` }, outputs: [{ ...binding(dir, PARTS), path: 'parts.json' }] });
  const project = readProject(dir);
  // Deliberately put the downstream nodes first in the record.
  project.current = { direction, motion, rig, parts: currentNode(dir, 'parts', 'outputs/parts/run.json', PARTS, [CONFIG]) };
  put(dir, 'project.json', project);
  return dir;
}

function readProject(dir: string): JsonObject {
  return readObject(dir, 'project.json');
}

function readObject(dir: string, path: string): JsonObject {
  const record = JSON.parse(readFileSync(join(dir, path), 'utf8')) as Json;
  if (!isObject(record)) throw new Error('expected synthetic project record');
  return record;
}

function replaceRig(dir: string, run: string, rebuild: JsonObject): void {
  const project = readProject(dir);
  (project.current as JsonObject).rig = { ...currentNode(dir, 'rig', run, MODEL, [CONFIG]), rebuild,
    built_from: (project.current as { rig: JsonObject }).rig.built_from! };
  put(dir, 'project.json', project);
}

const next = (dir: string) => nextProject(dir, testClock.now());

function motionReplayCommand(dir: string): string {
  const outputs = join(realpathSync(dir), 'outputs');
  const stage = `${outputs}/motion.next`;
  return `(cd -P ${outputs} && test "$PWD" = ${outputs} && mkdir -- motion.next) && `
    + `(cd -P ${stage} && test "$PWD" = ${stage} && rigc render --candidate ../rig/check/build --animation 'idle'\\''s take' '--out=.') && `
    + `rig-create record motion ${dir} --from outputs/motion.next`;
}

const staleDirectionIntentSource = 'Fill <intent.json> with the project-relative path to a retained JSON file containing {take, citations}. See rig-create direction --help.';

function directionWriters(dir: string, scene: string): string {
  const target = 'outputs/direction.next';
  const request = `${target}.motion-seams-request.json`;
  return `${staleDirectionIntentSource} Run rig-create scene write ${dir} --compose-scene ${scene}, then rig-create direction write ${dir} --file '<intent.json>'. `
    + `Read the idle fps from the frame manifest sealed by the new scene. Write ${request} with spec rig-parts-motion-seams-request/1, animation idle, and that numeric fps. `
    + `Then obtain the compose arguments from the operator and run rig-parts compose from the project root with the same Parts scene into a fresh ${target} with --motion-seams ${request}. `
    + `Verify with rig-parts compose --verify-motion-seams ${target} --motion-seams ${request}. Proceed to record after a bound PASS, or when verification exits 1 and prints the "bound motion seams: SKIP" receipt with its reason, verified frame count and binding SHA-256 on stdout. For other verification failures, inspect the Parts diagnostics before recording. `
    + `After rebuilding, run rig-create record direction ${dir} --from ${target} --direction specs/direction/direction.json.`;
}

function stageCompose(dir: string, scene: string, build?: string): string {
  return `Run rig-create scene stage-compose ${dir} --compose-scene ${scene} to verify and stage the recorded Parts and rig files${build ? ` at ${build}` : ''}. Preserve any occupied staging build with different bytes at an unused path first. `;
}

test('next offers the stale cascade after parts is replaced, while check still warns and the stage stays accepted', () => {
  const dir = staleFixture();
  const report = checkProject(dir, undefined, { now: testClock.now(), readOnly: true });
  const fields = ['current.rig', 'current.motion', 'current.direction'];
  expect(report.refusals).toEqual([]);
  expect(report.warnings.filter(f => f.code === 'OUTPUT_STALE').map(f => f.path)).toEqual(fields);
  const result = next(dir);
  expect(result).toMatchObject({ stage: 'accepted', accepted: true, refusals: [], awaits: fields });
  expect(result.moves.map(move => move.field)).toEqual(fields);
  const [rig, motion, direction] = result.moves;
  expect(rig?.command).toBeNull();
  expect(rig?.act).toContain('Have the operator incorporate the current parts into the assembly inputs');
  expect(rig?.act).toContain('rig-parts build ');
  expect(rig?.act).toContain(`After rebuilding, run rig-create record rig ${dir} --from outputs/rig.next --config ${CONFIG}`);
  expect(motion).toEqual({
    role: 'producer', field: 'current.motion', awaits: 'current.motion', command: motionReplayCommand(dir),
    act: 'current.motion: stale, upstream rig is stale. Use the current upstream inputs. Rebuild in outputs/motion.next, then record the green output.',
  });
  expect(direction?.command).toBeNull();
  const directionSteps = 'Record the current rig and motion first. Resolve characters[0].build relative to the Parts scene referenced by specs/direction/scene.json (for example, to derived/compose-character). '
    + stageCompose(dir, "'<Parts scene file>'")
    + directionWriters(dir, "'<Parts scene file>'");
  expect(direction?.act).toBe(`current.direction: stale, upstream motion is stale. ${directionSteps}`);
  const human = nextCommand([dir], testClock.now());
  expect(human.exit).toBe(0);
  expect(human.stdout).toContain(motionReplayCommand(dir));
  expect(human.stdout).toContain(directionSteps);
  expect(human.stdout).not.toContain('when the installed version provides it');
});

test.each([['derived/compose-input'], ['outputs/rig']])('stale direction follows the Parts scene character build at %s', build => {
  const dir = staleFixture();
  const scene = 'specs/custom/shot.json';
  put(dir, scene, { spec: 'spine-parts-scene/1', characters: [{ id: 'actor', build: `../../${build}` }] });
  put(dir, CURRENT_SCENE_PATH, { schema: CURRENT_SCENE_SPEC, compose: binding(dir, scene) });

  const report = next(dir);
  expect(report.refusals).toEqual([]);
  expect(report.warnings).toContainEqual(expect.objectContaining({ code: 'OUTPUT_STALE', path: 'current.direction' }));
  const move = report.moves.find(move => move.field === 'current.direction');
  expect(move).toMatchObject({ role: 'agent', awaits: 'current.direction', command: null });
  const direct = build === 'outputs/rig';
  const hint = direct ? 'Use outputs/rig directly if it already supplies the Parts compose layout (characters[0].build in specs/custom/shot.json). For split outputs, point characters[0].build at a separate in-project staging folder. ' : '';
  expect(move?.act).toBe(`current.direction: stale, upstream motion is stale. Record the current rig and motion first. ${hint}${stageCompose(dir, scene, direct ? undefined : build)}${directionWriters(dir, scene)}`);
  expect(move?.act).not.toContain('derived/compose-character');
});

test('stale motion with an unsafe output argument gives a manual recording move', () => {
  const dir = staleFixture();
  put(dir, MOTION_RUN, { ...readObject(dir, MOTION_RUN), argv: [...RENDER_ARGS.slice(0, -1), '--out=../motion'] });
  const project = readProject(dir);
  (project.current as JsonObject).motion = currentNode(dir, 'motion', MOTION_RUN, FRAMES, [MODEL]);
  put(dir, 'project.json', project);

  const move = next(dir).moves.find(move => move.field === 'current.motion');
  expect(move).toEqual({
    role: 'agent', field: 'current.motion', awaits: 'current.motion', command: null,
    act: 'current.motion: stale, upstream rig is stale. '
      + `Rebuild arguments need operator review (${MOTION_RUN} has no single effective --out . for safe staged replay). `
      + 'Obtain the render arguments from the operator and render into a fresh outputs/motion.next. '
      + `After rebuilding, run rig-create record motion ${dir} --from outputs/motion.next.`,
  });
});

test('parts appears first when its config changes, with operator work for the legacy assemble receipt', () => {
  const dir = staleFixture();
  put(dir, CONFIG, { synthetic: 'updated config' });
  const moves = next(dir).moves;
  expect(moves.map(move => move.field)).toEqual(['current.parts', 'current.rig', 'current.motion', 'current.direction']);
  expect(moves[0]?.command).toBeNull();
  expect(moves[0]?.act).toContain('Obtain the assemble and parts-check arguments from the operator');
  expect(moves[0]?.act).toContain(`rig-create record parts ${dir} --from outputs/parts.next --config ${CONFIG}`);
});

test('#1111 a changed input preserves the adopted rig and names the missing rebuild recipe', () => {
  const dir = join(tempDir('next-stale-adopted-'), 'project');
  cpSync(join(import.meta.dir, '../templates/example-chain'), dir, { recursive: true });
  expect(recordCommand(['rig', dir, '--adopt'], testClock.now()).exit).toBe(0);
  const project = readProject(dir);
  const rig = (project.current as { rig: JsonObject }).rig;
  const config = 'specs/rig/rebuild-input.json';
  put(dir, config, { synthetic: 'original input' });
  rig.built_from = [...asArray(rig.built_from), binding(dir, config)];
  put(dir, 'project.json', project);

  const retained = 'outputs/v1/out/check/build/skeleton.model.json';
  const projectBytes = readFileSync(join(dir, 'project.json'));
  const modelBytes = readFileSync(join(dir, retained));
  const fresh = next(dir);
  expect(fresh.moves.filter(move => move.field === 'current.rig')).toEqual([
    expect.objectContaining({ command: `rig-create handoff ${dir} --json` }),
  ]);

  put(dir, config, { synthetic: 'changed input' });
  const changed = next(dir);
  expect(changed.refusals).toEqual([]);
  expect(changed.warnings).toContainEqual(expect.objectContaining({ code: 'OUTPUT_STALE', path: 'current.rig',
    message: expect.stringContaining(config) }));
  const repair = changed.moves.find(move => move.field === 'current.rig');
  expect(repair).toMatchObject({ role: 'agent', command: null, awaits: 'current.rig' });
  expect(repair?.act).toContain('Retain the previous rig at outputs/v1/out');
  expect(repair?.act).toContain('REBUILD_ARGS_UNRECORDED: current.rig.rebuild');
  expect(repair?.act).toContain('the retained output can be reused for its recorded inputs');
  expect(readFileSync(join(dir, 'project.json'))).toEqual(projectBytes);
  expect(readFileSync(join(dir, retained))).toEqual(modelBytes);
});

const NUMBERED_RIG = 'outputs/v1/out';
const NUMBERED_CHECK_RUN = `${NUMBERED_RIG}/check/check-run.json`;
const REPLACEMENT_PARTS = 'outputs/parts/rig';
const RETAINED_CONFIG = 'evidence/v1/config.json';
const CHECK_REQUIREMENTS = "evidence/check scope/owner's requirements.json";
const NUMBERED_CHECK_ARGS = ['check', '--rig', '../rig', '--out', '.', '--parts', '..',
  '--page-edges', 'free', '--pack-shape', 'polygon', '--requirements', `../../../../${CHECK_REQUIREMENTS}`, '--keep-stills'];

function adoptedPartsReplacementFixture(argv: string[], bound = true): string {
  const dir = join(tempDir('next-adopted-parts-replacement-'), 'project');
  cpSync(join(TEMPLATES_DIR, 'example-chain/checkpoints/3-rig-review'), dir, { recursive: true });
  cpSync(join(TEMPLATES_DIR, 'example-current/outputs/parts'), join(dir, 'outputs/parts'), { recursive: true });
  const project = readProject(dir);
  const model = binding(dir, `${NUMBERED_RIG}/check/build/skeleton.model.json`);
  cpSync(join(dir, 'evidence/v1/interview-requirements.json'), join(dir, CHECK_REQUIREMENTS));
  put(dir, NUMBERED_CHECK_RUN, { spec: 'rig-run/2', package: partsPackage, command: 'check', ...stamp,
    outputs: [{ path: 'build/skeleton.model.json', sha256: model.sha256 }], argv });
  if (bound) {
    const version = obj(asArray(project.versions)[0]);
    version.outputs = [...asArray(version.outputs), { ...binding(dir, NUMBERED_CHECK_RUN), bytes: readFileSync(join(dir, NUMBERED_CHECK_RUN)).length }];
  }
  const source = resolveAdoptSource(project, 'rig');
  if (!source.ok) throw new Error(source.why);
  const files = source.files.map(file => ({ ...file, bytes: file.bytes ?? readFileSync(join(dir, file.path)).length }));
  const rig: JsonObject = { at: source.at, built_by: source.builtBy, built_with: source.builtWith,
    files, files_sha256: outputSetHash(files), built_from: source.builtFrom, adopted: { version: source.version },
    ...(source.run ? { run: source.run } : {}), ...(source.report ? { report: source.report } : {}),
    rebuild: { recorded: false, note: 'Preserve the numbered rig.' } };
  const receipt = `${REPLACEMENT_PARTS}/replacement.json`;
  put(dir, receipt, { synthetic: 'bound Parts replacement' });
  const parts = currentNode(dir, 'parts', receipt, 'outputs/parts/check/parts-check.json', []);
  parts.replacement = { spec: PARTS_REPLACEMENT_SPEC, source: NUMBERED_RIG,
    source_sha256: 'a'.repeat(64), result_sha256: 'b'.repeat(64), previous: {},
    superseded: { rig: currentRecordHash(rig) } };
  project.current = { parts, rig };
  put(dir, 'project.json', project);
  return dir;
}

test('#1270 next builds and checks a rig replacement with inventory-bound check arguments', () => {
  const dir = adoptedPartsReplacementFixture(NUMBERED_CHECK_ARGS);
  const report = next(dir);
  expect(report.refusals).toEqual([]);
  const move = report.moves.find(move => move.field === 'current.rig');
  const command = move?.command;
  expect(command, move?.act).toBeString();
  expect(move?.role).toBe('producer');
  expect(move?.awaits).toBe('current.rig');
  expect(move?.act).toContain(NUMBERED_CHECK_RUN);
  expect(existsSync(join(dir, 'outputs/rig.next'))).toBe(false);

  const bin = join(dir, 'bin');
  mkdirSync(bin);
  for (const tool of ['rig-parts', 'rig-create']) {
    writeFileSync(join(bin, tool), '#!/bin/sh\nprintf "%s\\n" "${0##*/}" "$@"\n', { mode: 0o755 });
  }
  const env = { ...process.env, PATH: [bin, process.env.PATH].join(delimiter) };
  const run = () => Bun.spawnSync(['/bin/sh', '-c', command!], { cwd: dir, env, stderr: 'pipe' });
  const fresh = run();
  expect(fresh.exitCode, fresh.stderr.toString()).toBe(0);
  expect(fresh.stdout.toString().trimEnd().split('\n')).toEqual([
    'rig-parts', 'rig', '--config', RETAINED_CONFIG, '--parts', REPLACEMENT_PARTS, '--out', 'outputs/rig.next',
    'rig-parts', 'check', '--rig', 'outputs/rig.next', '--out', 'outputs/rig.next/check', '--parts', REPLACEMENT_PARTS,
    '--page-edges', 'free', '--pack-shape', 'polygon', '--requirements', CHECK_REQUIREMENTS, '--keep-stills',
    'rig-create', 'record', 'rig', dir, '--from', 'outputs/rig.next', '--config', RETAINED_CONFIG,
  ]);

  // Also stop execution when the destination becomes occupied after next emitted the command.
  put(dir, 'outputs/rig.next/retained.json', { retained: true });
  const stageBefore = treeFiles(dir, 'outputs/rig.next');
  const result = run();
  expect(result.exitCode).toBe(1);
  expect(result.stderr.toString()).toContain('File exists');
  expect(result.stdout.toString()).toBe('');
  expect(treeFiles(dir, 'outputs/rig.next')).toEqual(stageBefore);
  expect(next(dir).moves.find(move => move.field === 'current.rig')).toMatchObject({
    role: 'agent', command: null, act: expect.stringContaining('Preserve the occupied outputs/rig.next'),
  });
});

test.each([
  ['unbound', 'the adopted inventory has no binding'],
  ['missing', 'the receipt is missing or is not a literal file'],
  ['changed', 'the receipt no longer matches its recorded SHA-256'],
  ['symlinked', 'the receipt is missing or is not a literal file'],
  ['unsafe argv', 'unsafe receipt-relative path'],
] as const)(
  '#1270 next names the numbered receipt when it is %s', (mode, reason) => {
    const argv = mode === 'unsafe argv' ? [...NUMBERED_CHECK_ARGS, '--source', '../../../../../outside.png'] : NUMBERED_CHECK_ARGS;
    const dir = adoptedPartsReplacementFixture(argv, mode !== 'unbound');
    const receipt = join(dir, NUMBERED_CHECK_RUN);
    if (mode === 'missing') rmSync(receipt);
    if (mode === 'changed') writeFileSync(receipt, '{}\n');
    if (mode === 'symlinked') {
      renameSync(receipt, `${receipt}.retained`);
      symlinkSync(`${receipt}.retained`, receipt);
    }
    const move = next(dir).moves.find(move => move.field === 'current.rig');
    expect(move).toMatchObject({ role: 'agent', command: null, awaits: 'current.rig' });
    expect(move?.act).toContain(`Retain the previous rig at ${NUMBERED_RIG}`);
    expect(move?.act).toContain(`REBUILD_ARGS_UNRECORDED: ${NUMBERED_CHECK_RUN}`);
    expect(move?.act).toContain(reason);
    expect(move?.act).toContain('original inventory-bound rig-run/2 check receipt with the recorded argv');
  },
);

test('#1270 next verifies the amended config and the replacement Parts inventory', () => {
  const dir = adoptedPartsReplacementFixture(NUMBERED_CHECK_ARGS);
  const project = readProject(dir);
  const config = readObject(dir, RETAINED_CONFIG);
  obj(asArray(obj(config.motion).tracks)[0]).amp = 1.2;
  put(dir, CONFIG, config);
  project.amendments = [{ target: { stage: 'rigging', kind: 'config-field', id: 'motion' },
    by: 'owner', at: testClock.iso(), verbatim: 'Use the revised motion config.', source: 'owner chat, relayed',
    said_at: testClock.iso(), relayed_by: 'operator', changes: [binding(dir, CONFIG)] }];
  put(dir, 'project.json', project);
  const rigMove = () => next(dir).moves.find(move => move.field === 'current.rig');
  expect(rigMove()?.command).toContain(`rig-parts rig --config ${CONFIG} --parts ${REPLACEMENT_PARTS}`);

  put(dir, `${REPLACEMENT_PARTS}/unexpected.json`, { changed: true });
  expect(rigMove()?.command).toBeNull();
  expect(rigMove()?.act).toContain('restore the recorded Parts inventory at outputs/parts');
  rmSync(join(dir, REPLACEMENT_PARTS, 'unexpected.json'));

  obj(asArray(obj(config.motion).tracks)[0]).amp = 1.4;
  put(dir, CONFIG, config);
  expect(rigMove()?.command).toBeNull();
  expect(rigMove()?.act).toContain(`RECORD_CONFIG_MISMATCH: current.rig needs a readable, matching Parts rig config at ${CONFIG}`);
});

test('rig replay uses fresh sibling and nested directories, unchanged argv and producer-before-writer order', () => {
  const dir = staleFixture();
  const nested = "outputs/rig/actor's idle/render-run.json";
  const renderArgs = ['--candidate', '../check/build', '--animation', "idle's take", '--out=.'];
  put(dir, nested, { ...readObject(dir, MOTION_RUN), argv: renderArgs });
  replaceRig(dir, RIG_RUN, { recorded: true, runs: [
    { ...binding(dir, nested), spec: 'rigc-run/2', argv: renderArgs },
    { ...binding(dir, RIG_RUN), spec: 'rig-run/2', argv: BUILD_ARGS },
  ] });
  const project = readProject(dir);
  (project.current as { rig: JsonObject }).rig.built_from = [binding(dir, CONFIG)];
  put(dir, 'project.json', project);
  put(dir, CONFIG, { synthetic: 'updated config' });

  const bin = join(dir, 'node_modules/.bin');
  const trace = join(dir, 'replay.txt');
  mkdirSync(bin, { recursive: true });
  for (const executable of ['rig-parts', 'rigc', 'rig-create']) {
    writeFileSync(join(bin, executable), '#!/bin/sh\nprintf "%s\\n" "${0##*/}" "$PWD" "$@" >> "$REPLAY_TRACE"\n', { mode: 0o755 });
  }
  const report = next(dir);
  const command = report.moves.find(move => move.field === 'current.rig')?.command;
  if (typeof command !== 'string') throw new Error('next omitted the raw rig replay command');
  const versionWarnings = report.warnings?.filter(warning => warning.code === 'REBUILD_PRODUCER_VERSION_MISMATCH');
  expect(versionWarnings).toEqual(expect.arrayContaining([
    expect.objectContaining({ path: 'current.rig.rebuild', message: expect.stringContaining(`${RIG_RUN} recorded @rig-c/parts ${partsPackage.version}`) }),
    expect.objectContaining({ path: 'current.rig.rebuild', message: expect.stringContaining(`${nested} recorded @rig-c/core ${corePackage.version}`) }),
  ]));
  const text = nextCommand([dir], testClock.now()).stdout;
  expect(text).toContain('WARN [REBUILD_PRODUCER_VERSION_MISMATCH]');
  const json = JSON.parse(nextCommand([dir, '--json'], testClock.now()).stdout) as NextReport;
  const move = json.moves.find(move => move.field === 'current.rig');
  expect(move?.command).toBe(command);
  const runnable = move!.runnable_command!;
  const launched = command
    .replace(' && rig-parts build ', ' && bun x --no-install rig-parts build ')
    .replace(' && rigc render ', ' && bun x --no-install rigc render ')
    .replace(' && rig-create record ', ' && bun x --no-install rig-create record ');
  expect(runnable).toBe(`(cd ${shellWord(realpathSync(dir))} && ${launched})`);
  expect(runnable).toContain(`test "$PWD" = ${shellWord(join(realpathSync(dir), 'outputs/rig.next'))}`);
  expect(runnable).not.toMatch(/export PATH=|node_modules\/\.bin/);
  expect(text).not.toMatch(/export PATH=|node_modules\/\.bin/);
  expect(text.split('\n').filter(line => line.endsWith(runnable))).toHaveLength(1);
  renameSync(join(bin, 'rigc'), join(bin, 'missing-rigc'));
  const partial = JSON.parse(nextCommand([dir, '--json'], testClock.now()).stdout) as NextReport;
  const partialMove = partial.moves.find(entry => entry.field === 'current.rig');
  if (!partialMove?.runnable_command) throw new Error('next omitted the partially qualified rig replay');
  expect(partialMove.command).toBe(command);
  const partialCommand = partialMove.runnable_command;
  expect(partialCommand).toContain(' && rigc render ');
  expect(partialCommand).toContain(' && bun x --no-install rig-parts build ');
  expect(partialCommand).not.toContain('bun x --no-install rigc');
  renameSync(join(bin, 'missing-rigc'), join(bin, 'rigc'));
  const run = () => Bun.spawnSync(['/bin/sh', '-c', runnable], { cwd: dirname(dir),
    env: { ...process.env, PATH: `${dirname(process.execPath)}:${process.env.PATH ?? ''}`, REPLAY_TRACE: trace }, stderr: 'pipe' });
  const output = join(dir, 'outputs');
  const redirected = join(dir, 'redirected-outputs');
  // Replace the parent after next has validated the run bytes, then try the printed command.
  renameSync(output, redirected);
  symlinkSync(redirected, output, 'dir');
  expect(run().exitCode).not.toBe(0);
  expect(existsSync(join(redirected, 'rig.next'))).toBe(false);
  expect(existsSync(trace)).toBe(false);
  rmSync(output);
  renameSync(redirected, output);
  const first = run();
  expect(first.stderr.toString()).toBe('');
  expect(first.exitCode).toBe(0);
  const lines = readFileSync(trace, 'utf8').trimEnd().split('\n');
  const root = realpathSync(dir);
  expect(lines).toEqual(['rig-parts', `${root}/outputs/rig.next`, ...BUILD_ARGS,
    'rigc', `${root}/outputs/rig.next/actor's idle`, 'render', ...renderArgs,
    'rig-create', root, 'record', 'rig', dir, '--from', 'outputs/rig.next', '--config', CONFIG]);
  expect(run().exitCode).not.toBe(0);
  expect(readFileSync(trace, 'utf8').trimEnd().split('\n')).toEqual(lines);
}, 30_000);

test('editing only animations_from stales current.rig and next replays the recorded rig-run/3 build', () => {
  const dir = staleFixture();
  const project = readProject(dir);
  delete project.current;
  put(dir, 'project.json', project);
  rmSync(join(dir, 'outputs/rig'), { recursive: true });
  const plate = join(dir, 'inputs/build');
  generateExampleParts(plate);
  const exampleSpecs = join(TEMPLATES_DIR, 'example-current/specs/rig');
  for (const name of ['config.json', 'interview-requirements.json']) {
    cpSync(join(exampleSpecs, name), join(dir, 'specs/rig', name));
  }
  const config = readObject(dir, CONFIG);
  const animations = 'specs/rig/animations.json';
  Object.assign(config.motion as JsonObject, { animations_from: 'animations.json' });
  put(dir, CONFIG, config);
  const writeAnimation = (angle: number) => put(dir, animations, {
    spec: 'rigc-motion/1', animations: { turn: { duration: 2, tracks: [
      { bone: 'body', property: 'rotate', keys: [{ t: 0, v: [0] }, { t: 2, v: [angle] }] },
    ] } },
  });
  writeAnimation(3);

  const bin = join(import.meta.dir, '../node_modules/.bin');
  const createBin = join(dir, 'bin');
  mkdirSync(createBin);
  symlinkSync(join(import.meta.dir, '../src/cli.ts'), join(createBin, 'rig-create'));
  const env = { ...process.env, PATH: [createBin, bin, process.env.PATH].join(delimiter), SOURCE_DATE_EPOCH: EXAMPLE_SOURCE_DATE_EPOCH };
  const producer = Bun.spawnSync(['rig-parts', 'build', '--config', CONFIG, '--source', 'inputs/build/painting.png',
    '--full', 'inputs/build/layers', '--requirements', 'specs/rig/interview-requirements.json', '--out', 'outputs/rig.next',
    '--page-edges', 'free', '--pack-shape', 'polygon', '--no-extremes'], { cwd: dir, env, stderr: 'pipe' });
  expect(producer.exitCode, `${producer.stdout}\n${producer.stderr}`).toBe(0);
  expect(recordCommand(['rig', dir, '--from', 'outputs/rig.next', '--config', CONFIG], testClock.now()).exit).toBe(0);
  const { spec, argv, inputs } = readObject(dir, RIG_RUN);
  expect(spec).toBe('rig-run/3');
  expect(inputs).not.toContainEqual(expect.objectContaining({ path: expect.stringContaining('animations.json') }));
  expect(obj(obj(readProject(dir).current).rig).built_from).toContainEqual(binding(dir, animations));

  writeAnimation(1);
  const stale = expect.objectContaining({ code: 'OUTPUT_STALE', path: 'current.rig', message: expect.stringContaining(animations) });
  expect(checkProject(dir, undefined, { now: testClock.now() }).warnings).toContainEqual(stale);
  const report = next(dir);
  expect(report.warnings).toContainEqual(stale);
  expect(report.warnings?.filter(warning => warning.code === 'REBUILD_PRODUCER_VERSION_MISMATCH')).toEqual([]);
  const command = report.moves.find(move => move.field === 'current.rig')?.command;
  expect(command).toBeString();
  const replay = Bun.spawnSync(['/bin/sh', '-c', command!], { cwd: dir, env, stderr: 'pipe' });
  expect(replay.exitCode, `${replay.stdout}\n${replay.stderr}`).toBe(0);
  expect(readObject(dir, RIG_RUN).argv).toEqual(argv);
  expect(obj(obj(readProject(dir).current).rig).built_from).toContainEqual(binding(dir, animations));
  expect(next(dir).warnings?.filter(warning => warning.code === 'OUTPUT_STALE' && warning.path === 'current.rig') ?? []).toEqual([]);
}, 120_000);

test('a recorded rig check survives as a partial step when the preceding rig build arguments are absent', () => {
  const dir = staleFixture();
  const legacy = 'outputs/rig/run.json';
  const check = 'outputs/rig/check/check-run.json';
  const checkArgs = ['check', '--rig', '..', '--out', '.'];
  const { argv: _argv, ...build } = readObject(dir, RIG_RUN);
  put(dir, legacy, { ...build, spec: 'rig-run/1', command: 'rig' });
  rmSync(join(dir, RIG_RUN));
  put(dir, check, { spec: 'rig-run/2', package: partsPackage, command: 'check', ...stamp,
    outputs: [{ ...binding(dir, MODEL), path: 'build/skeleton.model.json' }], argv: checkArgs });
  replaceRig(dir, legacy, { recorded: true, runs: [{ ...binding(dir, check), spec: 'rig-run/2', argv: checkArgs }] });
  const move = next(dir).moves[0];
  expect(move?.command).toBeNull();
  expect(move?.act).toContain('Obtain the missing rig build arguments from the operator');
  expect(move?.runnable_command).toContain('/outputs/rig.next/check');
  expect(move?.runnable_command).toContain('rig-parts check --rig .. --out .');
  expect(move?.runnable_command).toContain(`rig-create record rig ${dir} --from outputs/rig.next --config ${CONFIG}`);
});

test('next refuses a changed recorded rig run before offering rebuild work', () => {
  const dir = staleFixture();
  const v2 = readObject(dir, RIG_RUN);
  put(dir, RIG_RUN, { ...v2, argv: [...BUILD_ARGS.slice(0, -1), '../rig'] });
  // The run is a recorded rig file, so check refuses it before any rebuild move (#1489).
  const report = next(dir);
  expect(report.refusals).toContainEqual(expect.objectContaining({
    code: 'CURRENT_RIG_FILES_CHANGED', field: 'current.rig.files', message: expect.stringContaining(`${RIG_RUN} is missing or differs`),
  }));
  expect(report.moves.some(move => move.command?.includes('rig-parts build --'))).toBe(false);
});

test.each([
  ['mismatched mirror', 'disagrees with the recorded rebuild spec or argv'],
  ['unsafe out', 'has no single effective --out . for safe staged replay'],
  ['Parts equals spelling', 'has no single effective --out . for safe staged replay'],
  ['duplicate out', 'has no single effective --out . for safe staged replay'],
  ['out consumed as a value', 'has no single effective --out . for safe staged replay'],
] as const)('next requires operator work for %s', (mode, reason) => {
  const dir = staleFixture();
  const v2 = readObject(dir, RIG_RUN);
  const unsafe = mode === 'Parts equals spelling' ? [...BUILD_ARGS.slice(0, -2), '--out=.']
    : mode === 'duplicate out' ? [...BUILD_ARGS, '--out', '../rig']
      : mode === 'out consumed as a value' ? [...BUILD_ARGS.slice(0, -2), '--head', '--out', '.']
        : [...BUILD_ARGS.slice(0, -1), '../rig'];
  if (mode !== 'mismatched mirror') put(dir, RIG_RUN, { ...v2, argv: unsafe });
  replaceRig(dir, RIG_RUN, { recorded: true, runs: [{ ...binding(dir, RIG_RUN), spec: 'rig-run/2', argv: unsafe }] });
  const move = next(dir).moves[0];
  expect(move?.command).toBeNull();
  expect(move?.act).toContain(reason);
  expect(move?.act).not.toContain('rig-parts build --');
});

test('post-interview hides stale option authoring, Review groups and answer refresh while preserving independent plan work', () => {
  const dir = staleFixture(project => {
    project.stage = 'post-interview';
    delete project.scenes;
    project.versions = asArray(project.versions).filter(v => isObject(v) && v.kind === 'rig');
    (project.direction_contract as JsonObject).grandfathered_posts = [];
    retainSignoffs(project, row => stageIndex(String(row.stage)) < stageIndex('post-interview'));
    project.advances = asArray(project.advances).filter(row => isObject(row) && stageIndex(String(row.stage)) <= stageIndex('post-interview'));
    const post = (project.interview as JsonObject).post as JsonObject;
    for (const item of asArray(post.items).filter(isObject)) {
      if (item.id !== 'post_composition') continue;
      item.pending_options = ((item.guide as JsonObject).choice as JsonObject).set!;
      item.guide = null;
    }
    const plan = project.plan as JsonObject;
    plan.steps = asArray(plan.steps).filter(step => isObject(step) && step.phase !== 'post');
  });
  const staleRecord = readProject(dir);
  const project = structuredClone(staleRecord);
  (project.current as { rig: JsonObject }).rig.built_from = [binding(dir, PARTS), binding(dir, CONFIG)];
  put(dir, 'project.json', project);
  const fresh = next(dir);
  expect(fresh.effective_stage).toBe('motion');
  expect(fresh.refusals.map(finding => finding.code)).toEqual(['INTERVIEW_INCOMPLETE']);
  expect(fresh.moves.some(move => move.command?.startsWith('rig-create interview-answer post_composition '))).toBe(true);
  expect(fresh.moves.some(move => move.command?.startsWith('rig-create job open ') && move.command.includes('--question post_composition'))).toBe(true);
  const plan = fresh.moves.find(move => move.command?.startsWith('rig-create plan propose direction '));
  expect(plan).toBeDefined();
  const offersChoice = (report: ReturnType<typeof next>) => report.moves.some(move =>
    move.command?.startsWith('rig-create interview-options ') || move.command?.startsWith('rig-create interview-answer ')
      || move.command?.startsWith('rig-create candidate open ') || move.command?.includes('--question post_composition'));

  put(dir, 'project.json', staleRecord);
  const stale = next(dir);
  expect(stale.moves.filter(move => !move.field.startsWith('current.'))).toEqual([plan!]);
  expect(stale.awaits).not.toContain('interview.post.items[post_composition].guide');
  expect(offersChoice(stale)).toBe(false);

  // Without a registered set, drafting the composition also depends on live motion.
  for (const record of [project, staleRecord]) {
    const post = (record.interview as JsonObject).post as JsonObject;
    delete asArray(post.items).filter(isObject).find(item => item.id === 'post_composition')!.pending_options;
  }
  put(dir, 'project.json', project);
  const single = next(dir);
  expect(single.moves.some(move => move.command?.startsWith('rig-create interview-options post_composition '))).toBe(true);
  put(dir, 'project.json', staleRecord);
  expect(next(dir).moves.filter(move => !move.field.startsWith('current.'))).toEqual([plan!]);
  expect(offersChoice(next(dir))).toBe(false);
});

function postFixture(stepStatus: 'pending' | 'done'): string {
  return staleFixture(project => {
    project.stage = 'post';
    project.versions = asArray(project.versions).filter(v => isObject(v) && v.kind === 'rig');
    retainSignoffs(project, row => stageIndex(String(row.stage)) < stageIndex('direction-review'));
    project.advances = asArray(project.advances).filter(row => isObject(row) && stageIndex(String(row.stage)) <= stageIndex('post'));
    (project.direction_contract as JsonObject).grandfathered_posts = [];
    if (stepStatus === 'pending') {
      for (const step of asArray((project.plan as JsonObject).steps).filter(isObject)) {
        if (step.phase !== 'post') continue;
        step.status = 'pending';
        delete step.status_history;
      }
    }
  });
}

function freshPost(dir: string, staleRecord: JsonObject): JsonObject {
  const project = structuredClone(staleRecord);
  (project.current as { rig: JsonObject }).rig.built_from = [binding(dir, PARTS), binding(dir, CONFIG)];
  return project;
}

const rebuildTargets = ['current.rig', 'current.motion', 'current.direction'];

test('stale rig leads with rebuilds while independent post step statuses stay runnable', () => {
  const dir = postFixture('pending');
  put(dir, 'outputs/motion.next/frames.json', { frames: 2 });
  const staleRecord = readProject(dir);
  put(dir, 'project.json', freshPost(dir, staleRecord));
  const fresh = next(dir);
  const plan = ['camera', 'timing', 'composition'].map(id => ({
    role: 'agent' as const, field: `plan.steps[${id}].status`, awaits: `plan.steps[${id}].status`,
    command: `rig-create step-status ${id} in-progress ${dir} --by agent`,
    act: `advance plan.steps[${id}].status from pending to in-progress`,
  }));
  expect(fresh).toMatchObject({ effective_stage: 'motion', refusals: [] });
  // A recorded current.motion is replaced only through its rebuild move; staged bytes alone offer no record (#1030).
  expect(fresh.moves).toEqual(plan);
  expect(fresh.awaits).toEqual(plan.map(move => move.awaits));

  put(dir, 'project.json', staleRecord);
  const stale = next(dir);
  expect(stale).toMatchObject({ effective_stage: 'motion', refusals: [] });
  expect(stale.moves.slice(0, 3).map(({ field, awaits, command }) => ({ field, awaits, command })))
    .toEqual(rebuildTargets.map(field => ({ field, awaits: field, command: field === 'current.motion' ? motionReplayCommand(dir) : null })));
  expect(stale.moves.slice(3)).toEqual(plan);
  expect(stale.awaits).toEqual([...rebuildTargets, ...plan.map(move => move.awaits)]);
});

test('stale rig and motion suppress the advance to direction and its stage await', () => {
  const dir = postFixture('done');
  const staleRecord = readProject(dir);
  const freshRecord = freshPost(dir, staleRecord);
  put(dir, 'project.json', freshRecord);
  const fresh = next(dir);
  expect(fresh).toMatchObject({ effective_stage: 'motion', refusals: [] });
  expect(fresh.moves.filter(move => move.field === 'stage')).toEqual([{
    role: 'agent', field: 'stage', awaits: 'project.stage',
    command: `rig-create advance direction ${dir}`, act: 'advance stage from motion to direction',
  }]);
  expect(fresh.awaits).toContain('project.stage');
  expect(fresh.moves.some(move => move.command?.startsWith('rig-create direction write '))).toBe(false);

  put(dir, 'project.json', staleRecord);
  const stale = next(dir);
  expect(stale).toMatchObject({ effective_stage: 'motion', refusals: [] });
  expect(stale.moves.map(move => move.field)).toEqual(rebuildTargets);
  expect(stale.awaits).not.toContain('project.stage');

  put(dir, 'project.json', freshRecord);
  expect(advanceCommand(['direction', dir])).toMatchObject({ exit: 0 });
  expect(readProject(dir).stage).toBe('direction');
});

function bindReviewWriter(dir: string): void {
  writePrivateJson(join(dir, JOB_BINDING_FILE), {
    schema: 'rig-create/job-binding@1', identity: { root: realpathSync(dir) },
    jobId: 'synthetic-job', origin: 'http://127.0.0.1', fetchCapability: 'synthetic', listenerIncarnation: '',
  }, true);
}

function expectCurrentReview(dir: string, stage: 'rig-review' | 'direction-review'): void {
  const report = next(dir);
  const awaits = `signoffs[stage=${stage}]`;
  expect(report).toMatchObject({ effective_stage: stage === 'rig-review' ? 'motion' : 'direction', refusals: [] });
  expect(report.awaits).not.toContain(awaits);
  expect(report.awaits.some(field => field.startsWith('versions['))).toBe(false);
  expect(report.moves.some(move => move.review_act?.kind === 'review-verdict')).toBe(false);
  expect(report.moves.filter(move => move.awaits === awaits)).toEqual([]);
}

test('next guides current rigging through motion toward direction without a numbered verdict or a signoff prompt', () => {
  const unstartedPost = (readTemplate('project.json').interview as JsonObject).post!;
  const dir = staleFixture(project => {
    project.stage = 'rigging';
    project.versions = asArray(project.versions).filter(v => isObject(v) && v.kind === 'rig');
    for (const version of asArray(project.versions).filter(isObject)) {
      version.verdicts = asArray(version.verdicts).filter(verdict => isObject(verdict) && verdict.verdict !== 'accepted');
    }
    (project.direction_contract as JsonObject).grandfathered_posts = [];
    // No post options or scene have been authored against the still-unsigned rig.
    (project.interview as JsonObject).post = unstartedPost;
    project.scenes = [];
    const plan = project.plan as JsonObject;
    plan.steps = asArray(plan.steps).filter(step => isObject(step) && step.phase === 'rig');
    retainSignoffs(project, row => stageIndex(String(row.stage)) < stageIndex('rig-review'));
    project.advances = asArray(project.advances).filter(row => isObject(row) && stageIndex(String(row.stage)) <= stageIndex('rigging'));
  });
  put(dir, 'project.json', freshPost(dir, readProject(dir)));
  bindReviewWriter(dir);
  const rigging = next(dir);
  expect(rigging.refusals).toEqual([]);
  expect(rigging.moves).toContainEqual(expect.objectContaining({ command: `rig-create advance motion ${dir}` }));
  expect(advanceCommand(['motion', dir])).toMatchObject({ exit: 0 });
  expectCurrentReview(dir, 'rig-review');
  const words = join(dir, 'owner-rig-approval.txt');
  writeFileSync(words, 'The synthetic rig is approved.\n');
  expect(signoffCommand(['rig-review', dir, '--by', 'owner', ...ownerChatArgs(words)])).toMatchObject({ exit: 0 });
  expect(asArray(readProject(dir).signoffs).at(-1)).toMatchObject({ target: { subject: 'current.rig' } });
  expect(next(dir).moves).toContainEqual(expect.objectContaining({ command: `rig-create advance direction ${dir}` }));
});

test('a bound current direction advances, signs in owner chat and reaches accepted without a numbered post', async () => {
  // Rewind the producer-backed example at its recorded motion arrival. Keep
  // the complete direction tree and its original model, spec and input seals.
  const dir = fixture(project => {
    const history = asArray(project.advances).filter(isObject);
    const motion = history.findIndex(move => move.order === PROJECT_STAGE_ORDER && move.stage === 'motion');
    expect(motion).toBeGreaterThanOrEqual(0);
    project.stage = 'motion';
    project.advances = history.slice(0, motion + 1);
    retainSignoffs(project, signoff => signoff.stage !== 'direction-review');
    expect(asArray(project.versions).filter(isObject).some(version => version.kind === 'post')).toBe(false);
  }, 'example-current/project.json');
  const freshRecord = readProject(dir);

  await withExampleReviewJob(dir, async publish => {
    await publish('rig', testClock.now());
    const bound = next(dir);
    expect(bound).toMatchObject({ effective_stage: 'motion', refusals: [] });
    expect(bound.moves.filter(move => move.field === 'stage')).toEqual([{
      role: 'agent', field: 'stage', awaits: 'project.stage',
      command: `rig-create advance direction ${dir}`, act: 'advance stage from motion to direction',
    }]);
    expect(bound.awaits).toContain('project.stage');
    expect(bound.awaits.some(field => field.startsWith('versions['))).toBe(false);
    expect(bound.moves.some(move => move.command?.startsWith('rig-create direction write '))).toBe(false);

    const config = join(dir, CONFIG);
    const configBytes = readFileSync(config);
    writeFileSync(config, Buffer.concat([configBytes, Buffer.from('\n')]));
    try {
      const stale = next(dir);
      expect(stale.moves.map(move => move.field)).toEqual([...rebuildTargets, 'interview.step_plans[2].feedback']);
      expect(stale.awaits).not.toContain('project.stage');
    } finally {
      writeFileSync(config, configBytes);
    }

    expect(advanceCommand(['direction', dir])).toMatchObject({ exit: 0 });
    expectCurrentReview(dir, 'direction-review');
    const output = join(dir, 'outputs/direction');
    const moved = join(dir, 'unavailable-direction');
    renameSync(output, moved);
    expect(next(dir).awaits).not.toContain('project.stage');
    const directionBytes = readFileSync(join(dir, 'project.json'));
    expect(() => advanceCommand(['accepted', dir])).toThrow(expect.objectContaining({ code: 'ADVANCE_ACCEPTED_INCOMPLETE' }));
    expect(readFileSync(join(dir, 'project.json'))).toEqual(directionBytes);
    renameSync(moved, output);

    expectCurrentReview(dir, 'direction-review');
    renameSync(output, moved);
    expect(next(dir).awaits).not.toContain('signoffs[stage=direction-review]');
    renameSync(moved, output);

    const words = join(dir, 'owner-direction-approval.txt');
    writeFileSync(words, 'The synthetic direction is approved.\n');
    expect(signoffCommand(['direction-review', dir, '--by', 'owner', ...ownerChatArgs(words)])).toMatchObject({ exit: 0 });
    expect(asArray(readProject(dir).signoffs).at(-1)).toMatchObject({ target: { subject: 'current.direction' } });
    const planPath = 'plans/revised-direction.md';
    mkdirSync(join(dir, 'plans'), { recursive: true });
    writeFileSync(join(dir, planPath), 'Keep the recorded camera and timing for the synthetic take.\n');
    expect(planCommand(['propose', 'direction', dir, '--file', planPath, '--by', 'agent'])).toMatchObject({ exit: 0 });
    await publish('direction', testClock.now());
    const publication = acknowledgedDirectionCitation(dir, readProject(dir));
    expect(publication).toBeDefined();
    expect(next(dir).moves).toContainEqual(expect.objectContaining({ command: `rig-create advance accepted ${dir}` }));
    expect(advanceCommand(['accepted', dir])).toMatchObject({ exit: 0 });
    expect(next(dir)).toMatchObject({ stage: 'accepted', accepted: true, refusals: [] });
    const accepted = readProject(dir);
    expect(accepted.versions).toEqual(freshRecord.versions!);
    expect(obj(asArray(accepted.advances).at(-1)).direction_publication).toEqual(publication!);
  });
}, 105_000);

test('next gives numbered rig migration guidance for a project without current', () => {
  const dir = tempDir('rig-create-next-legacy-');
  cpSync(join(import.meta.dir, '../templates/example-chain/checkpoints/3-rig-review'), dir, { recursive: true });
  expect(readProject(dir).current).toBeUndefined();
  const report = next(dir);
  const awaits = 'versions[n=1].verdicts[review=rig-review]';
  expect(report.awaits).toContain(awaits);
  expect(report.moves.filter(move => move.awaits === awaits)).toMatchObject([{
    role: 'human', command: null, act: expect.stringContaining('NUMBERED_ACT_RETIRED'),
  }]);
  expect(report.moves.some(move => move.review_act?.kind === 'review-verdict')).toBe(false);
});

test('a lapsed numbered direction verdict stays visible without a re-signoff gate', () => {
  const dir = staleFixture();
  put(dir, 'project.json', freshPost(dir, readProject(dir)));
  plantLegacyReopen(dir, 'direction-review', { at: new Date(testClock.now() - 1_000).toISOString() });
  const report = next(dir);
  expect(report).toMatchObject({ effective_stage: 'direction', refusals: [] });
  expect(report.warnings).toContainEqual(expect.objectContaining({ code: 'REOPEN_VERDICT_LAPSED' }));
  expect(report.moves.some(move => move.field === 'signoffs')).toBe(false);
  expect(report.moves.filter(move => move.field === 'current.direction')).toEqual([{
    role: 'agent',
    field: 'current.direction',
    awaits: 'current.direction',
    command: null,
    act: expect.stringMatching(/current\.direction does not bind specs\/direction\/direction\.json\..*rig-create record direction/s),
  }]);
  expect(report.moves.some(move => /^rig-create job open .* --current direction(?:\s|$)/.test(move.command ?? ''))).toBe(false);
});

test('#1245 next names the registered config for an adopted rig when no rigging amendment changed a config', () => {
  const dir = join(tempDir('next-adopted-unamended-'), 'project');
  cpSync(join(TEMPLATES_DIR, 'example-chain/checkpoints/3-rig-review'), dir, { recursive: true });
  const registered = 'evidence/v1/config.json';
  expect(recordCommand(['rig', dir, '--adopt'], testClock.now()).exit).toBe(0);
  expect(obj(obj(readProject(dir).current).rig).built_from).toEqual([binding(dir, registered)]);

  const unamended = next(dir);
  expect(unamended.refusals).toEqual([]);
  expect(unamended.moves.find(move => move.field === 'current.rig')).toMatchObject({
    role: 'agent', field: 'current.rig', awaits: 'current.rig',
    command: `rig-create record rig ${dir} --from outputs/rig.next --config ${registered}`,
  });

  // A rigging amendment that changes a non-config file keeps the registered config.
  const animations = 'specs/rig/animations.json';
  put(dir, animations, { spec: 'rigc-motion/1', animations: { turn: { duration: 2, tracks: [] } } });
  const words = join(dir, 'evidence/amend-non-config.txt');
  writeFileSync(words, 'Adjust external animations only.\n');
  const amendAt = testClock.now() + 1_000;
  expect(amendCommand(['rigging', dir, '--kind', 'motion-track', '--target', 'turn', '--change', animations,
    '--by', 'owner', '--owner-chat', words, '--said-at', new Date(amendAt - 500).toISOString(),
    '--relayed-by', 'operator'], amendAt).exit).toBe(0);
  expect(nextProject(dir, amendAt).moves.find(move => move.field === 'current.rig')).toMatchObject({
    role: 'agent', field: 'current.rig', awaits: 'current.rig',
    command: `rig-create record rig ${dir} --from outputs/rig.next --config ${registered}`,
  });
});

test('#1245 next names the amended config on an adopted rig and following it records with WARN RECORD_ADOPTED_RIG_INPUT_CHANGED', () => {
  const dir = join(tempDir('next-adopted-amended-'), 'project');
  cpSync(join(TEMPLATES_DIR, 'example-chain'), dir, { recursive: true });
  const registered = 'evidence/v1/config.json';
  expect(recordCommand(['rig', dir, '--adopt'], testClock.now()).exit).toBe(0);
  expect(obj(obj(readProject(dir).current).rig).built_from).toEqual([binding(dir, registered)]);

  const configData = readObject(dir, registered);
  const tracks = asArray(obj(configData.motion).tracks);
  obj(tracks[0]).amp = 1.2;
  put(dir, CONFIG, configData);
  cpSync(join(dir, 'evidence/v1/interview-requirements.json'), join(dir, 'specs/rig/interview-requirements.json'));
  const words = join(dir, 'evidence/amend-motion.txt');
  writeFileSync(words, 'Make the body sway slightly stronger in the idle.\n');
  const amendAt = testClock.now() + 1_000;
  expect(amendCommand(['rigging', dir, '--kind', 'motion-track', '--target', 'idle', '--change', CONFIG,
    '--by', 'owner', '--owner-chat', words, '--said-at', new Date(amendAt - 500).toISOString(),
    '--relayed-by', 'operator'], amendAt).exit).toBe(0);

  const afterAmend = nextProject(dir, amendAt);
  expect(afterAmend.refusals).toEqual([]);
  const rigMove = afterAmend.moves.find(move => move.field === 'current.rig');
  expect(rigMove).toMatchObject({
    role: 'agent', field: 'current.rig', awaits: 'current.rig',
    command: `rig-create record rig ${dir} --from outputs/rig.next --config ${CONFIG}`,
  });

  // If the amended config becomes unreadable, next reports RECORD_CONFIG_MISMATCH for the amended path rather than reverting to registered.
  const aside = join(dir, 'specs/rig/config.aside.json');
  renameSync(join(dir, CONFIG), aside);
  expect(nextProject(dir, amendAt).moves.find(move => move.field === 'current.rig')).toMatchObject({
    role: 'agent', field: 'current.rig', awaits: 'current.rig', command: null,
    act: expect.stringContaining(`RECORD_CONFIG_MISMATCH: current.rig has no readable matching build config (${CONFIG}).`),
  });
  renameSync(aside, join(dir, CONFIG));

  const from = 'outputs/rig.next';
  const env = { ...process.env, SOURCE_DATE_EPOCH: EXAMPLE_SOURCE_DATE_EPOCH };
  const runProducer = (bin: string, args: string[]) => {
    const result = Bun.spawnSync([process.execPath, join(import.meta.dir, '../node_modules/@rig-c', bin), ...args],
      { cwd: dir, env, stderr: 'pipe' });
    expect(result.exitCode, `${result.stdout}\n${result.stderr}`).toBe(0);
  };
  runProducer('parts/bin/rig-parts.cjs', ['rig', '--config', CONFIG, '--parts', 'outputs/v1/out', '--out', from]);
  runProducer('core/bin/rigc.cjs', ['build', '--rig', `${from}/rig.json`, '--motion', `${from}/motion.json`,
    '--out', `${from}/check/build`, '--profile', 'rig-play', '--pack', '--page-edges', 'free', '--pack-shape', 'polygon']);
  const modelSha = sha256(readFileSync(join(dir, from, 'check/build/skeleton.model.json')));
  put(dir, `${from}/check/check.json`, {
    spec: 'rig-parts-check/1', bar_outcomes: {}, build: { model_sha256: modelSha }, PASS: true,
  });

  const recordArgs = rigMove!.command!.slice('rig-create record '.length).split(' ');
  const recorded = recordCommand(recordArgs, amendAt + 1_000);
  expect(recorded.exit).toBe(0);
  expect(recorded.stderr).toContain('WARN RECORD_ADOPTED_RIG_INPUT_CHANGED');
  expect(recorded.stderr).toContain(`${registered} -> ${CONFIG}`);
  const updatedRig = obj(obj(readProject(dir).current).rig);
  expect(updatedRig.adopted).toBeUndefined();
  expect(updatedRig.built_from).toContainEqual(binding(dir, CONFIG));
  expect(checkProject(dir, undefined, { now: amendAt + 1_000, readOnly: true }).refusals).toEqual([]);
});

test('#1245 current rig producer move also names a rigging amendment config change', () => {
  const dir = join(tempDir('next-amended-build-move-'), 'project');
  cpSync(join(TEMPLATES_DIR, 'example-current'), dir, { recursive: true });
  const amendedConfig = 'specs/rig/amended-config.json';
  const configData = readObject(dir, CONFIG);
  obj(asArray(obj(configData.motion).tracks)[0]).amp = 1.2;
  put(dir, amendedConfig, configData);
  const project = readProject(dir);
  const advances = asArray(project.advances).filter(isObject);
  const arrival = advances.findIndex(row => row.order === PROJECT_STAGE_ORDER && row.stage === 'motion');
  if (arrival < 0) throw new Error('worked example has no canonical motion arrival');
  project.stage = 'motion';
  project.advances = advances.slice(0, arrival + 1);
  project.scenes = [];
  (project.interview as JsonObject).post = (readTemplate('project.json').interview as JsonObject).post!;
  const plan = project.plan as JsonObject;
  plan.steps = asArray(plan.steps).filter(step => isObject(step) && step.phase === 'rig');
  retainSignoffs(project, row => stageIndex(String(row.stage)) < stageIndex('rig-review'));
  const current = obj(project.current);
  delete current.rig;
  delete current.motion;
  delete current.direction;
  put(dir, 'project.json', project);
  rmSync(join(dir, 'outputs/rig'), { recursive: true, force: true });
  rmSync(join(dir, 'outputs/motion'), { recursive: true, force: true });
  rmSync(join(dir, 'outputs/direction'), { recursive: true, force: true });

  const words = join(dir, 'evidence/amend-config.txt');
  mkdirSync(dirname(words), { recursive: true });
  writeFileSync(words, 'Rebuild the rig from the amended config.\n');
  const amendAt = EXAMPLE_ANCHOR + 120_000;
  expect(amendCommand(['rigging', dir, '--kind', 'config-field', '--target', 'motion', '--change', amendedConfig,
    '--by', 'owner', '--owner-chat', words, '--said-at', new Date(amendAt - 1_000).toISOString(),
    '--relayed-by', 'operator'], amendAt).exit).toBe(0);

  const report = nextProject(dir, amendAt);
  expect(report.refusals).toEqual([]);
  expect(report.moves.find(move => move.field === 'current.rig')).toMatchObject({
    role: 'producer', field: 'current.rig', awaits: 'current.rig',
    command: `(cd ${dir} && rig-parts rig --config ${amendedConfig} --parts outputs/parts/rig --out outputs/rig.next)`,
  });
});

function exampleShell(dir: string, now: number): (command: string, expectedExit?: number) => string {
  const bin = tempDir('next-stale-bin-');
  const cli = [process.execPath, join(import.meta.dir, 'cli-at.ts'), new Date(now).toISOString()];
  writeFileSync(join(bin, 'rig-create'), `#!/bin/sh\nexec ${cli.map(shellWord).join(' ')} "$@"\n`, { mode: 0o700 });
  const env = { ...process.env, SOURCE_DATE_EPOCH: EXAMPLE_SOURCE_DATE_EPOCH,
    PATH: [bin, join(import.meta.dir, '../node_modules/.bin'), process.env.PATH].join(delimiter) };
  return (command, expectedExit = 0) => {
    const result = Bun.spawnSync(['/bin/sh', '-c', command], { cwd: dir, env, stdout: 'pipe', stderr: 'pipe' });
    expect(result.exitCode, `${command}\n${result.stdout}\n${result.stderr}`).toBe(expectedExit);
    return result.stdout.toString();
  };
}

test('#1239 the printed stale motion command replays and records the public example without a config', () => {
  const atlas = 'outputs/rig/check/build/skeleton.atlas';
  const dir = fixture(project => {
    // Plant a prior atlas binding while retaining the public producer files and replay receipt.
    const motion = obj(obj(project.current).motion);
    const prior = asArray(motion.built_from).filter(isObject).find(file => file.path === atlas);
    expect(prior).toBeDefined();
    prior!.sha256 = sha256(Buffer.from('prior atlas'));
  }, 'example-current/project.json');
  const now = EXAMPLE_ANCHOR + 120_000;
  const stale = { code: 'OUTPUT_STALE', path: 'current.motion' };
  const report = nextProject(dir, now);
  expect(report.refusals).toEqual([]);
  expect(report.warnings).toContainEqual(expect.objectContaining(stale));
  const move = report.moves.find(entry => entry.field === 'current.motion');
  const command = move?.command;
  expect(move).toMatchObject({ role: 'producer', awaits: 'current.motion' });
  expect(command).toBeString();
  expect(command).toEndWith(`rig-create record motion ${shellWord(dir)} --from outputs/motion.next`);
  expect(nextCommand([dir], now).stdout).toContain(command!);
  exampleShell(dir, now)(command!);

  const motion = obj(obj(readProject(dir).current).motion);
  expect(motion.at).toBe(new Date(now).toISOString());
  expect(motion.built_from).toContainEqual(binding(dir, atlas));
  expect(existsSync(join(dir, 'outputs/motion.next'))).toBe(false);
  const checked = checkProject(dir, undefined, { now, readOnly: true });
  expect(checked.refusals).toEqual([]);
  expect(checked.warnings).not.toContainEqual(expect.objectContaining(stale));
}, 60_000);

test('#1239 the printed stale direction steps stage, rewrite and record the public compose output', () => {
  const dir = join(tempDir('next-stale-current-direction-'), 'project');
  cpSync(join(TEMPLATES_DIR, 'example-current'), dir, { recursive: true });
  const now = EXAMPLE_ANCHOR + 120_000;
  const run = exampleShell(dir, now);
  const seam = '--loop-seam-bar 8,0 --loop-seam-cap 12';
  run(`rigc render --candidate outputs/rig/check/build --out outputs/motion.next --animation idle --fps 2 --max 32 --poser core ${seam}`);
  const recorded = recordCommand(['motion', dir, '--from', 'outputs/motion.next'], now);
  expect(recorded.exit, recorded.stderr).toBe(0);

  // #1550 row 5: motion was replaced by the writer and next must explain the intent operand.
  const stale = { code: 'OUTPUT_STALE', path: 'current.direction' };
  const report = JSON.parse(run('rig-create next . --json')) as NextReport;
  expect(report.refusals).toEqual([]);
  expect(report.warnings).toContainEqual(expect.objectContaining(stale));
  expect(readObject(dir, DIRECTION_RUN).spec).toBe('rig-compose-run/1');
  const move = report.moves.find(entry => entry.field === 'current.direction');
  expect(move).toMatchObject({ role: 'agent', field: 'current.direction', awaits: 'current.direction', command: null });
  expect(move?.act).not.toContain('unknown producer run spec');
  expect(move?.act).not.toContain('RUN_RECORD_SPEC_UNKNOWN');
  expect(move?.act).not.toContain('Rebuild arguments need operator review');
  expect(move?.act).toContain(staleDirectionIntentSource);
  expect(nextCommand([dir], now).stdout).toContain(move!.act);
  const command = (pattern: RegExp): string => {
    const printed = move!.act.match(pattern)?.[1];
    expect(printed, move!.act).toBeString();
    return printed!;
  };
  const stage = command(/Run (rig-create scene stage-compose .+?) to verify/);
  const writeScene = command(/Run (rig-create scene write .+?), then/);
  const writeDirection = command(/then (rig-create direction write .+?)\. Read the idle fps/);
  const compose = command(/and run (rig-parts compose) from the project root/);
  const target = command(/into a fresh (outputs\/\S+) with --motion-seams/);
  const request = command(/Write (outputs\/\S+) with spec rig-parts-motion-seams-request\/1/);
  const verify = command(/Verify with (rig-parts compose .+?)\. Proceed to record/);
  const record = command(/After rebuilding, run (rig-create record direction .+)\.$/);

  const build = 'derived/compose-character';
  renameSync(join(dir, build), join(dir, 'derived/prior-compose-character'));
  run(stage);
  expect(treeFiles(dir, build, build)).toEqual(treeFiles(dir, 'derived/prior-compose-character', build));
  run(writeScene);
  expect(writeDirection).toEndWith(" --file '<intent.json>'");
  run(writeDirection.replace("'<intent.json>'", 'specs/direction/intent.json'));
  // The guidance leaves other compose arguments to the operator. Use the public example's recipe.
  put(dir, request, { spec: MOTION_SEAMS_REQUEST_SPEC, animation: 'idle', fps: 2 });
  run(`${compose} --scene specs/direction/compose-scene.json --out ${shellWord(target)} ${seam} --motion-seams ${shellWord(request)}`);
  expect(run(verify, 1)).toMatch(/^bound motion seams: SKIP — (?:NO_DECLARED_PAIRS|INCOMPLETE), \d+ verified frame\(s\); binding SHA-256 [a-f0-9]{64}$/m);
  run(record);
  expect(readObject(dir, `outputs/direction/${MOTION_SEAMS_REPORT}`)).toMatchObject({ fps: 2 });

  const direction = obj(obj(readProject(dir).current).direction);
  expect(direction.at).toBe(new Date(now).toISOString());
  expect(direction.built_from).toContainEqual(binding(dir, FRAMES));
  expect(existsSync(join(dir, 'outputs/direction.next'))).toBe(false);
  const checked = checkProject(dir, undefined, { now, readOnly: true });
  // The rebuilt direction is not the one the acceptance cites, so it is published and accepted again next.
  expect(checked.refusals).toEqual([{
    code: 'ADVANCE_ACCEPTED_DIRECTION_UNPUBLISHED', path: 'current.direction',
    message: "current.direction: the recorded direction is not the direction this acceptance's Review publication names, so the acceptance does not cover it. Publish it with rig-create job open --current direction, then run rig-create advance accepted.",
  }]);
  expect(checked.warnings).not.toContainEqual(expect.objectContaining(stale));
}, 60_000);
