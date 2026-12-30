import { mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { isObject } from '../src/check.ts';
import { outputSetHash, sha256, treeFiles, type CurrentKind } from '../src/current.ts';
import { ledgerCommand } from '../src/fix-ledger.ts';
import { nextProject } from '../src/next.ts';
import { type Json, type JsonObject } from '../src/templates.ts';
import { testClock } from './clock.ts';
import { fixture, type Mutate } from './fixtures.ts';
import { tempDir } from './helpers.ts';

export const CONFIG = 'specs/rig/config.json';
export const PARTS = 'outputs/parts/parts.json';
export const MODEL = 'outputs/rig/check/build/skeleton.model.json';
export const FRAMES = 'outputs/motion/frames.json';
export const RIG_RUN = 'outputs/rig/build-run.json';
export const MOTION_RUN = 'outputs/motion/render-run.json';
export const DIRECTION_RUN = 'outputs/direction/compose-run.json';
export const BUILD_ARGS = ['build', '--config', `../../${CONFIG}`, '--source', '../../inputs/painting.png', '--full', '../../layers/full', '--out', '.'];
export const RENDER_ARGS = ['--candidate', '../rig/check/build', '--animation', "idle's take", '--out=.'];

export function put(dir: string, path: string, value: JsonObject): void {
  mkdirSync(dirname(join(dir, path)), { recursive: true });
  writeFileSync(join(dir, path), `${JSON.stringify(value)}\n`);
}

export function binding(dir: string, path: string): { path: string; sha256: string } {
  return { path, sha256: sha256(readFileSync(join(dir, path))) };
}

export function currentNode(dir: string, kind: CurrentKind, run: string, report: string, inputs: string[]): JsonObject {
  const files = treeFiles(dir, `outputs/${kind}`);
  return { at: testClock.iso(), built_by: 'agent', built_with: {}, files, files_sha256: outputSetHash(files),
    built_from: inputs.map(path => binding(dir, path)), run: binding(dir, run), report: binding(dir, report) };
}

export const stamp = { started_at: '2026-11-25T00:00:00.000Z', finished_at: '2026-11-25T00:00:01.000Z' };
export const partsPackage = { name: '@rig-c/parts', version: '2.56.0' };
export const corePackage = { name: '@rig-c/core', version: '3.8.1' };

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

export function readProject(dir: string): JsonObject {
  return readObject(dir, 'project.json');
}

export function readObject(dir: string, path: string): JsonObject {
  const record = JSON.parse(readFileSync(join(dir, path), 'utf8')) as Json;
  if (!isObject(record)) throw new Error('expected synthetic project record');
  return record;
}

export function replaceRig(dir: string, run: string, rebuild: JsonObject): void {
  const project = readProject(dir);
  (project.current as JsonObject).rig = { ...currentNode(dir, 'rig', run, MODEL, [CONFIG]), rebuild,
    built_from: (project.current as { rig: JsonObject }).rig.built_from! };
  put(dir, 'project.json', project);
}

export const next = (dir: string) => nextProject(dir, testClock.now());

export function motionReplayCommand(dir: string): string {
  const outputs = join(realpathSync(dir), 'outputs');
  const stage = `${outputs}/motion.next`;
  return `(cd -P ${outputs} && test "$PWD" = ${outputs} && mkdir -- motion.next) && `
    + `(cd -P ${stage} && test "$PWD" = ${stage} && rigc render --candidate ../rig/check/build --animation 'idle'\\''s take' '--out=.') && `
    + `rig-create record motion ${dir} --from outputs/motion.next`;
}

export const staleDirectionIntentSource = 'Fill <intent.json> with the project-relative path to a retained JSON file containing {take, citations}. See rig-create direction --help.';

export function directionWriters(dir: string, scene: string): string {
  const target = 'outputs/direction.next';
  const request = `${target}.motion-seams-request.json`;
  return `${staleDirectionIntentSource} Run rig-create scene write ${dir} --compose-scene ${scene}, then rig-create direction write ${dir} --file '<intent.json>'. `
    + `Read the idle fps from the frame manifest sealed by the new scene. Write ${request} with spec rig-parts-motion-seams-request/1, animation idle, and that numeric fps. `
    + `Then obtain the compose arguments from the operator and run rig-parts compose from the project root with the same Parts scene into a fresh ${target} with --motion-seams ${request}. `
    + `Verify with rig-parts compose --verify-motion-seams ${target} --motion-seams ${request}. Proceed to record after a bound PASS, or when verification exits 1 and prints the "bound motion seams: SKIP" receipt with its reason, verified frame count and binding SHA-256 on stdout. For other verification failures, inspect the Parts diagnostics before recording. `
    + `After rebuilding, run rig-create record direction ${dir} --from ${target} --direction specs/direction/direction.json.`;
}

export function stageCompose(dir: string, scene: string, build?: string): string {
  return `Run rig-create scene stage-compose ${dir} --compose-scene ${scene} to verify and stage the recorded Parts and rig files${build ? ` at ${build}` : ''}. Preserve any occupied staging build with different bytes at an unused path first. `;
}

export function freshPost(dir: string, staleRecord: JsonObject): JsonObject {
  const project = structuredClone(staleRecord);
  (project.current as { rig: JsonObject }).rig.built_from = [binding(dir, PARTS), binding(dir, CONFIG)];
  return project;
}
export const rebuildTargets = ['current.rig', 'current.motion', 'current.direction'];
