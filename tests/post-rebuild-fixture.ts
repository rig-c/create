import { expect } from 'bun:test';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { EXAMPLE_NOW, EXAMPLE_SOURCE_DATE_EPOCH } from '../scripts/example-time.ts';
import { outputSetHash, sha256, treeFiles } from '../src/current.ts';
import { directionCommand } from '../src/direction-writers.ts';
import { nextProject } from '../src/next.ts';
import { stageCompose } from '../src/scene-stage-compose.ts';
import { sceneCommand } from '../src/scene-writers.ts';
import { stepHash } from '../src/step-hash.ts';
import { type JsonObject } from '../src/templates.ts';
import { arr, copyLegacyCurrentExample, obj, step, type Mutate } from './fixtures.ts';
import { tempDir } from './helpers.ts';

export const scenePath = 'specs/direction/compose-scene.json';
export const directionPath = 'specs/direction/direction.json';
export const intentPath = 'specs/direction/intent.json';
export const motionPath = 'outputs/rig/motion.json';
export const choicePath = 'evidence/interview/post_composition.json';
export const windChoicePath = 'evidence/interview/post_composition-wind.json';
export const build = 'derived/compose-character';
export const seamFlags = ['--loop-seam-bar', '8,0', '--loop-seam-cap', '12'];
export const partsCli = Bun.fileURLToPath(import.meta.resolve('@rig-c/parts/bin/rig-parts.cjs'));
export const idleSeamRequest = '{"spec":"rig-parts-motion-seams-request/1","animation":"idle","fps":1}';
export const verifiedSkip = /^bound motion seams: SKIP — (?:NO_DECLARED_PAIRS|INCOMPLETE), \d+ verified frame\(s\); binding SHA-256 [a-f0-9]{64}$/m;

export function legacyFixture(mutate?: Mutate, root = tempDir('rig-create-test-')) {
  const dir = join(root, 'project');
  copyLegacyCurrentExample(dir);
  if (mutate) {
    const path = join(dir, 'project.json');
    const project = JSON.parse(readFileSync(path, 'utf8')) as JsonObject;
    mutate(project);
    writeFileSync(path, JSON.stringify(project));
  }
  return dir;
}

export function setup(change: 'strength' | 'removed' | 'added' | 'idle' | 'derived', stage = change === 'strength' ? 'accepted' : 'post') {
  const dir = legacyFixture(project => {
    if (stage === 'accepted') return; // Also exercise a stale direction on an accepted project.
    project.stage = stage;
    project.advances = arr(project.advances).filter(move => obj(move).stage !== 'accepted');
    project.signoffs = arr(project.signoffs).filter(signoff => obj(signoff).stage !== 'direction-review');
  });
  const read = (path: string): JsonObject => JSON.parse(readFileSync(join(dir, path), 'utf8')) as JsonObject;
  const write = (path: string, document: JsonObject) => {
    const bytes = `${JSON.stringify(document, null, 2)}\n`;
    writeFileSync(join(dir, path), bytes);
    return { path, sha256: sha256(Buffer.from(bytes)) };
  };
  const project = read('project.json');
  const rig = read('outputs/rig/rig.json');
  arr(rig.bones).map(obj).find(bone => bone.name === 'body')!.length = 48;
  rig.constraints = [{ type: 'physics', name: 'body_wind', bone: 'body', rotate: 1, inertia: 0 }];
  write('outputs/rig/rig.json', rig);
  const motion = read(motionPath);
  const clip = (duration: number, force: number): JsonObject => ({ duration, loop: true,
    tracks: [{ physics: 'body_wind', property: 'wind', keys: [{ t: 0, v: [0] }, { t: duration / 2, v: [force] }, { t: duration, v: [0] }] }] });
  const animations = obj(motion.animations);
  animations.wind = clip(2, 1);
  if (change === 'derived') obj(animations.idle).duration = 5;
  write(motionPath, motion);
  const originalMotion = read(motionPath);

  const composition = arr(obj(obj(project.interview).post).items).map(obj).find(item => item.id === 'post_composition')!;
  // The released three-answer record signs the original pick. Plant a later
  // wind pick and its plan revision while keeping both signed revisions intact.
  const signedGuide = obj(composition.guide);
  const approval = arr(project.signoffs).map(obj).find(row => row.stage === 'post-interview')!;
  const approvedAt = Date.parse(String(approval.at));
  const saidAt = new Date(approvedAt + 1).toISOString();
  const guide: JsonObject = { ...structuredClone(signedGuide), said_at: saidAt, at: new Date(approvedAt + 2).toISOString() };
  composition.history = [...arr(composition.history), signedGuide];
  composition.guide = guide;
  const value = obj(guide.value);
  const compose = obj(value.compose);
  obj(compose.character).with_idle = { wind: 2 };
  compose.idle = { duration: 4 };
  const scene = read(scenePath);
  Object.assign(obj(arr(scene.characters)[0]), obj(compose.character));
  obj(obj(scene.animations).idle).duration = 4;
  write(scenePath, scene);
  const set: JsonObject = { ...read(choicePath), id: 'post_composition-wind', drafted_at: saidAt };
  const [selected] = arr(obj(arr(set.asks)[0]).options).map(obj);
  selected!.fragment = value;
  selected!.reason = 'The take lasts 4 seconds.';
  obj(guide.choice).set = write(windChoicePath, set);

  const plan = obj(project.plan);
  const row = step(project, 'composition');
  const revisedAt = new Date(approvedAt + 3).toISOString();
  plan.replaced = [...arr(plan.replaced ?? []), {
    step: structuredClone(row), sha256: stepHash(row), action: 'revised', at: revisedAt, by: 'agent',
    reason: 'Recheck the same four-second plan against the selected wind clip.',
  }];
  row.drafted_at = revisedAt;

  const direction = read(directionPath);
  const current = obj(project.current);
  const priorDirection = obj(current.direction);
  if (change === 'derived') {
    obj(direction.citations).timing = { derived_from: 'composition', seconds: 5, loop: true };
    const binding = write(directionPath, direction);
    arr(priorDirection.built_from).map(obj).find(row => row.path === directionPath)!.sha256 = binding.sha256;
  }
  write(intentPath, { take: { duration: 4, loop: true }, citations: direction.citations! });

  switch (change) {
    case 'removed': delete animations.wind; break;
    case 'added': animations.gust = clip(2, 1); break;
    case 'idle': obj(animations.idle).duration = 5; break;
    default: animations.wind = clip(2, 2); break;
  }
  write(motionPath, motion);
  const rigNode = obj(current.rig);
  const files = treeFiles(dir, 'outputs/rig');
  rigNode.files = files;
  rigNode.files_sha256 = outputSetHash(files);
  rigNode.at = new Date(EXAMPLE_NOW - 60_000).toISOString();
  write('project.json', project);
  return { dir, read, write, originalMotion };
}

export const warning = (next: ReturnType<typeof nextProject>) => next.warnings?.find(row => row.code === 'POST_REBUILD_ANSWERS_CARRIED')?.message;
export const reasks = (next: ReturnType<typeof nextProject>) => next.moves.filter(move => move.command?.startsWith('rig-create interview-options '));
export const composeMove = (next: ReturnType<typeof nextProject>) => next.moves.find(move => move.command?.includes(' && rig-parts compose '));
export const recordsDirection = (next: ReturnType<typeof nextProject>) => next.moves.some(move => move.command?.startsWith('rig-create record direction '));
export const refusalGuidance = 'If Parts refuses, read the failure code in the terminal. If the chosen composition needs to change, register a fresh post_composition option set with interview-options and relay the owner’s pick in chat.';

export function prepare(dir: string) {
  const scene = sceneCommand(['write', dir, '--compose-scene', scenePath], EXAMPLE_NOW);
  expect(scene.exit, scene.stderr).toBe(0);
  const direction = directionCommand(['write', dir, '--file', intentPath], EXAMPLE_NOW);
  expect(direction.exit, direction.stderr).toBe(0);
  const next = nextProject(dir, EXAMPLE_NOW);
  expect(next.refusals).toEqual([]);
  expect(next.moves).toContainEqual(expect.objectContaining({ command: `rig-create scene stage-compose ${dir} --compose-scene ${scenePath}` }));
  rmSync(join(dir, build), { recursive: true });
  const stage = stageCompose([dir, '--compose-scene', scenePath]);
  expect(stage.exit, stage.stderr).toBe(0);
  const ready = nextProject(dir, EXAMPLE_NOW);
  expect(ready.refusals).toEqual([]);
  const command = composeMove(ready)?.command;
  const from = /--out (outputs\/direction\.next-[a-f0-9]{64}) /.exec(command ?? '')?.[1];
  expect(from, JSON.stringify(ready.moves)).toBeDefined();
  const request = `${from}.motion-seams-request.json`;
  expect(command).toBe(`(cd ${dir} && printf '%s\\n' '${idleSeamRequest}' > ${request} && rig-parts compose --scene ${scenePath} --out ${from} ${seamFlags.join(' ')} --motion-seams ${request}`
    + ` && (status=0; receipt=$(rig-parts compose --verify-motion-seams ${from} --motion-seams ${request} || { status=$?; printf .; exit "$status"; }; printf .) || status=$?; `
    + `receipt=\${receipt%.}; printf '%s' "$receipt"; `
    + `if [ "$status" -eq 1 ] && [ -n "$receipt" ] && [ "$receipt." = "$(printf '%s' "$receipt" | LC_ALL=C grep -E '^bound motion seams: SKIP — (NO_DECLARED_PAIRS|INCOMPLETE), [0-9]+ verified frame[(]s[)]; binding SHA-256 [a-f0-9]{64}$'; printf .)" ]; then exit 0; fi; exit "$status"))`);
  return from!;
}

export function create(dir: string, now: number, ...args: string[]): string {
  return createWithExit(dir, now, 0, ...args).stdout.toString();
}

export function createWithExit(dir: string, now: number, expected: number, ...args: string[]) {
  const command = [process.execPath, join(import.meta.dir, 'cli-at.ts'), new Date(now).toISOString(), ...args];
  const result = Bun.spawnSync(command, { cwd: dir, stdout: 'pipe', stderr: 'pipe' });
  expect(result.exitCode, `${command.map(arg => JSON.stringify(arg)).join(' ')}\n${result.stdout}${result.stderr}`).toBe(expected);
  return result;
}

const coreCli = join(import.meta.dir, '../node_modules/@rig-c/core/bin/rigc.cjs');

export function producer(dir: string, bin: string, ...args: string[]) {
  return Bun.spawnSync([process.execPath, bin, ...args], {
    cwd: dir, stdout: 'pipe', stderr: 'pipe',
    env: { ...process.env, PATH: [join(import.meta.dir, '../node_modules/.bin'), process.env.PATH].join(delimiter),
      SOURCE_DATE_EPOCH: EXAMPLE_SOURCE_DATE_EPOCH },
  });
}

export function produce(dir: string, bin: string, ...args: string[]) {
  const result = producer(dir, bin, ...args);
  if (result.exitCode !== 0) throw new Error(`${args.join(' ')} exited ${result.exitCode}\n${result.stdout}${result.stderr}`);
}

export function renderIdle(dir: string) {
  produce(dir, coreCli, 'render', '--candidate', 'outputs/rig/check/build', '--out', 'outputs/motion.next',
    '--animation', 'idle', '--fps', '1', '--max', '32', '--poser', 'core', ...seamFlags);
}

export function printedMoveRunner(dir: string) {
  // Execute the offered commands with the real CLIs and a fixed clock per write.
  const bin = join(dir, 'derived', 'next-walk-bin');
  mkdirSync(bin, { recursive: true });
  for (const [name, args] of [
    ['rig-create', '"$WALK_CREATE" "$WALK_AT"'], ['rig-parts', '"$WALK_PARTS"'], ['rigc', '"$WALK_CORE"'],
  ] as const) {
    writeFileSync(join(bin, name), `#!/bin/sh\nexec "$WALK_BUN" ${args} "$@"\n`, { mode: 0o700 });
  }
  return (command: string, at: number) => Bun.spawnSync(['/bin/sh', '-c', command], {
    cwd: dir, stdout: 'pipe', stderr: 'pipe',
    env: { ...process.env, PATH: [bin, join(import.meta.dir, '../node_modules/.bin'), process.env.PATH].join(delimiter),
      SOURCE_DATE_EPOCH: EXAMPLE_SOURCE_DATE_EPOCH,
      WALK_BUN: process.execPath, WALK_AT: new Date(at).toISOString(), WALK_CREATE: join(import.meta.dir, 'cli-at.ts'),
      WALK_PARTS: partsCli, WALK_CORE: coreCli },
  });
}
