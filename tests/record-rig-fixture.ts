import { expect } from 'bun:test';
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname, join, relative, sep } from 'node:path';
import { isRunRecordFile, outputSetHash, treeFiles } from '../src/current.ts';
import { recordCommand } from '../src/record.ts';
import { Refusal } from '../src/refusal.ts';
import { TEMPLATES_DIR, type JsonObject } from '../src/templates.ts';
import { testClock } from './clock.ts';
import { fixture } from './fixtures.ts';
import { stageDraftRigOut } from './rig-producer-fixture.ts';

export const PRODUCER = join(TEMPLATES_DIR, 'example-draft');
export const NEXT = 'outputs/rig.next';
export const CONFIG = 'specs/rig/config.json';
export const CONFIG_REQUIREMENTS = 'specs/rig/interview-requirements.json';
export const sha = (bytes: Buffer | string): string => createHash('sha256').update(bytes).digest('hex');
export const read = (dir: string): JsonObject => JSON.parse(readFileSync(join(dir, 'project.json'), 'utf8')) as JsonObject;
export const rig = (dir: string): JsonObject => (read(dir).current as JsonObject).rig as JsonObject;
export const codes = (findings: { code: string }[], code: string): number => findings.filter(f => f.code === code).length;

export function write(dir: string, path: string, bytes: string | Buffer): void {
  mkdirSync(dirname(join(dir, path)), { recursive: true });
  writeFileSync(join(dir, path), bytes);
}

/** A synthetic producer output: the example draft's parts rig and core build, with a check report bound to its model. */
export function producerOut(dir: string, at = NEXT): void {
  stageDraftRigOut(join(dir, at), join(dir, CONFIG));
  const model = sha(readFileSync(join(dir, at, 'check/build/skeleton.model.json')));
  write(dir, `${at}/check/check.json`, `${JSON.stringify({ spec: 'rig-parts-check/1', bar_outcomes: {}, build: { model_sha256: model }, PASS: true }, null, 1)}\n`);
}

/** Rewrite the producer's check report with the right spec and model but red outcomes. */
export function redReport(dir: string, outcomes: JsonObject): void {
  const model = sha(readFileSync(join(dir, NEXT, 'check/build/skeleton.model.json')));
  write(dir, `${NEXT}/check/check.json`, JSON.stringify({ spec: 'rig-parts-check/1', bar_outcomes: {}, build: { model_sha256: model }, ...outcomes, PASS: false }));
}

export function project(): string {
  const dir = fixture(() => {}, 'example-numbered/example-project.json');
  write(dir, CONFIG, readFileSync(join(PRODUCER, 'config.json')));
  write(dir, CONFIG_REQUIREMENTS, readFileSync(join(PRODUCER, 'interview-requirements.json')));
  producerOut(dir);
  return dir;
}

export const args = (dir: string, extra: string[] = []): string[] => ['rig', dir, '--from', NEXT, '--config', CONFIG, ...extra];
export const record = (dir: string, extra: string[] = []) => recordCommand(args(dir, extra), testClock.now());
export const configBindings = (dir: string) => [CONFIG, CONFIG_REQUIREMENTS].map(path => ({ path, sha256: sha(readFileSync(join(dir, path))) }));

export function refused(fn: () => unknown, code: string): void {
  try { fn(); } catch (error) {
    if (!(error instanceof Refusal)) throw error;
    expect(error.code).toBe(code);
    return;
  }
  throw new Error(`expected ${code}`);
}

/** Plant a downstream motion and direction node, as a later `record motion` / `record direction` would write them. */
export function plantDownstream(dir: string): void {
  const p = read(dir);
  const node = (kind: string, file: string, bytes: string, runName: string, builtFrom: { path: string; sha256: string }[]): JsonObject => {
    write(dir, `outputs/${kind}/${file}`, bytes);
    write(dir, `outputs/${kind}/${runName}`, '{"started_at":"2026-11-24T00:00:00.000Z","finished_at":"2026-11-24T00:00:00.000Z"}\n');
    const files = treeFiles(dir, `outputs/${kind}`);
    const at = (path: string) => ({ path, sha256: files.find(f => f.path === path)!.sha256 });
    return { at: testClock.iso(), built_by: 'agent', built_with: { '@rig-c/core': '3.8.1' }, files, files_sha256: outputSetHash(files),
      built_from: builtFrom, run: at(`outputs/${kind}/${runName}`), report: at(`outputs/${kind}/${file}`) };
  };
  const model = 'outputs/rig/check/build/skeleton.model.json';
  const current = p.current as JsonObject;
  // Core's idle render writes render-run.json (rigc-run/2); it is a run record, so the output-set hash leaves it out.
  const motion = node('motion', 'frames.json', '{"frames":1}\n', 'render-run.json', [
    { path: 'outputs/rig', sha256: String(rig(dir).files_sha256) },
    { path: model, sha256: sha(readFileSync(join(dir, model))) },
  ]);
  current.motion = motion;
  current.direction = node('direction', 'take.json', '{"take":1}\n', 'run.json', [
    { path: 'outputs/motion', sha256: String(motion.files_sha256) },
    { path: 'outputs/motion/frames.json', sha256: sha('{"frames":1}\n') },
  ]);
  writeFileSync(join(dir, 'project.json'), `${JSON.stringify(p, null, 2)}\n`);
}

/** Plant Parts check-run.json (rig-run/2) and Core idle/render-run.json (rigc-run/2) shaped like the producers' source. */
export function plantV2RunRecords(dir: string, options: { envPath?: string; at?: string } = {}): { checkArgv: string[]; renderArgv: string[] } {
  const at = options.at ?? NEXT;
  const rigRun = JSON.parse(readFileSync(join(dir, at, 'run.json'), 'utf8')) as {
    package: { name: string; version: string };
  };
  const coreBuild = JSON.parse(readFileSync(join(dir, at, 'check/build/run.json'), 'utf8')) as {
    package: { name: string; version: string };
  };
  const checkArgv = ['check', '--rig', '..', '--out', '.', '--parts', '../../parts', '--source', '../../../inputs/painting.png', '--no-extremes'];
  const checkFiles = treeFiles(dir, `${at}/check`, '')
    .map(f => ({ path: f.path.slice(1), sha256: f.sha256 }))
    .filter(f => !isRunRecordFile(f.path));
  write(dir, `${at}/check/check-run.json`, `${JSON.stringify({
    spec: 'rig-run/2',
    package: rigRun.package,
    command: 'check',
    started_at: '2026-11-25T00:00:00.000Z',
    finished_at: '2026-11-25T00:00:01.000Z',
    outputs: checkFiles,
    argv: checkArgv,
  }, null, 1)}\n`);

  write(dir, `${at}/idle/frames.json`, '{"frames":4}\n');
  write(dir, `${at}/idle/idle/f0000.png`, 'PNG0');
  const renderArgv = [
    '--candidate', '../check/build',
    '--animation', 'idle',
    '--fps', '12',
    ...(options.envPath ? ['--environment', `../../../${options.envPath}`] : []),
    '--out', '.',
  ];
  const inputs: JsonObject[] = [
    { role: 'skeleton', path: '../check/build/skeleton.json', sha256: sha(readFileSync(join(dir, at, 'check/build/skeleton.json'))) },
    { role: 'atlas', path: '../check/build/skeleton.atlas', sha256: sha(readFileSync(join(dir, at, 'check/build/skeleton.atlas'))) },
    { role: 'model', path: '../check/build/skeleton.model.json', sha256: sha(readFileSync(join(dir, at, 'check/build/skeleton.model.json'))) },
  ];
  if (options.envPath) {
    inputs.push({ role: 'environment', path: `../../../${options.envPath}`, sha256: sha(readFileSync(join(dir, options.envPath))) });
  }
  write(dir, `${at}/idle/render-run.json`, `${JSON.stringify({
    spec: 'rigc-run/2',
    package: coreBuild.package,
    command: 'render',
    argv: renderArgv,
    started_at: '2026-11-25T00:00:01.000Z',
    finished_at: '2026-11-25T00:00:02.000Z',
    inputs,
    outputs: [
      { path: 'frames.json', sha256: sha('{"frames":4}\n') },
      { path: 'idle/f0000.png', sha256: sha('PNG0') },
    ],
  }, null, 2)}\n`);
  return { checkArgv, renderArgv };
}

/**
 * Rearrange producerOut into the folder `rig-parts build --out` writes (parts src/build.ts BUILD_OWNS, cli.ts cmdBuild):
 * parts/ and parts.json from assemble, rig/ from the rig stage with no run.json (only `rig-parts rig` stamps one),
 * check/ with rigc's check/build/run.json (rigc-run/1) and the idle render's render-run.json, the --loop files at the
 * top, and build-run.json (rig-run/2) last, listing every file except run records. No root run.json, no check-run.json.
 */
export function buildLayoutOut(dir: string, at = NEXT): { buildArgv: string[] } {
  rmSync(join(dir, at, 'run.json'));
  for (const name of ['rig.json', 'motion.json', 'mesh_report.json', 'images']) {
    mkdirSync(join(dir, at, 'rig'), { recursive: true });
    renameSync(join(dir, at, name), join(dir, at, 'rig', name));
  }
  const stampPath = `${at}/check/build/run.json`;
  const stamp = JSON.parse(readFileSync(join(dir, stampPath), 'utf8')) as {
    package: { name: string; version: string };
    inputs: { path: string }[];
  };
  for (const input of stamp.inputs) input.path = input.path.replace('../../', '../../rig/');
  write(dir, stampPath, `${JSON.stringify(stamp, null, 2)}\n`);
  for (const [path, bytes] of [
    ['parts/face.png', 'PART-face'], ['parts/torso.png', 'PART-torso'], ['parts.json', '{"parts":["face","torso"]}\n'],
    ['recomposite_rig.png', 'RECOMP'], ['recomposite_error_rig.png', 'ERRMAP'], ['painting_in_rig.png', 'PAINT'],
    ['source_cover.json', '{"cover":1}\n'], ['check/contact.png', 'CONTACT'], ['check/motion_heat.png', 'HEAT'],
    ['check/idle_frames/frames.json', '{"frames":1}\n'], ['check/idle_frames/idle/f0000.png', 'IDLE0'],
    ['idle.png', 'APNG'], ['idle-indexed.png', 'IAPNG'], ['idle.gif', 'GIF'],
  ] as const) write(dir, `${at}/${path}`, bytes);
  write(dir, `${at}/check/idle_frames/render-run.json`, `${JSON.stringify({
    spec: 'rigc-run/2', package: stamp.package, command: 'render',
    argv: ['--candidate', '../build', '--animation', 'idle', '--out', '.'],
    started_at: '2026-11-25T00:00:01.000Z', finished_at: '2026-11-25T00:00:02.000Z',
    inputs: [{ role: 'skeleton', path: '../build/skeleton.json', sha256: sha(readFileSync(join(dir, at, 'check/build/skeleton.json'))) }],
    outputs: [{ path: 'frames.json', sha256: sha('{"frames":1}\n') }, { path: 'idle/f0000.png', sha256: sha('IDLE0') }],
  }, null, 2)}\n`);
  const buildArgv = ['build', '--config', `../../${CONFIG}`, '--source', '../../inputs/painting.png', '--full', '../../layers/full', '--out', '.', '--loop'];
  write(dir, `${at}/build-run.json`, `${JSON.stringify({
    spec: 'rig-run/2',
    package: { name: '@rig-c/parts', version: '2.56.0' },
    command: 'build',
    started_at: '2026-11-25T00:00:00.000Z',
    finished_at: '2026-11-25T00:00:03.000Z',
    config: { path: `../../${CONFIG}`, sha256: sha(readFileSync(join(dir, CONFIG))) },
    outputs: treeFiles(dir, at, '').map(f => ({ path: f.path.slice(1), sha256: f.sha256 })).filter(f => !isRunRecordFile(f.path)),
    argv: buildArgv,
  }, null, 1)}\n`);
  return { buildArgv };
}

export const PAINTING = 'inputs/painting.png';
const FULL_LAYERS = 'outputs/parts/sources/full/layers.json';
const HEAD_PSD = 'outputs/parts/sources/head.psd';
const REQUIREMENTS = 'specs/rig/build-requirements.json';
export const ENVIRONMENT = 'specs/rig/build-environment.json';
const WIND_BAND = 'specs/rig/build-wind-band.json';
const ALT_PAINTING = 'outputs/parts/sources/side/painting.png';
export const ALT_FULL = 'outputs/parts/sources/side/full/layers.json';
export const ALT_HEAD = 'outputs/parts/sources/side/head/layers.json';

/** Plant the Parts STABILITY input inventory on the regular build fixture. */
export function buildLayoutV3Out(dir: string, at = NEXT) {
  buildLayoutOut(dir, at);
  const path = `${at}/build-run.json`;
  const { outputs, argv, ...throughConfig } = JSON.parse(readFileSync(join(dir, path), 'utf8')) as JsonObject;
  const buildArgv = argv as string[];
  const fromOut = (file: string): string => relative(join(dir, at), join(dir, file)).split(sep).join('/');
  buildArgv[buildArgv.indexOf('--full') + 1] = fromOut(dirname(FULL_LAYERS));
  buildArgv.splice(buildArgv.indexOf('--out'), 0, '--head', fromOut(HEAD_PSD));
  buildArgv.splice(buildArgv.indexOf('--loop'), 0,
    '--requirements', fromOut(REQUIREMENTS),
    '--alt', `side=${fromOut(ALT_PAINTING)}:${fromOut(dirname(ALT_FULL))}:${fromOut(dirname(ALT_HEAD))}`,
    '--environment', fromOut(ENVIRONMENT), '--wind-band', fromOut(WIND_BAND));
  const extraFiles = [
    ['full', FULL_LAYERS, '{"layers":[]}\n'],
    ['head', HEAD_PSD, 'synthetic PSD'],
    ['requirements', REQUIREMENTS, '{}\n'],
    ['environment', ENVIRONMENT, '{"schedule":[]}\n'],
    ['wind-band', WIND_BAND, '{"band":[]}\n'],
    ['alt[0].source', ALT_PAINTING, 'synthetic alternate painting'],
    ['alt[0].full', ALT_FULL, '{"layers":["side"]}\n'],
    ['alt[0].head', ALT_HEAD, '{"layers":["head"]}\n'],
  ] as const;
  for (const [, file, bytes] of extraFiles) write(dir, file, bytes);
  const files = [['source', PAINTING], ...extraFiles] as const;
  const bindings = files.map(([role, file]) => ({ role, path: file, sha256: sha(readFileSync(join(dir, file))) }));
  const inputs = bindings.map(({ role, path, sha256 }) => ({ role, path: fromOut(path), sha256 }));
  const run = { ...throughConfig, spec: 'rig-run/3', inputs, outputs, argv: buildArgv };
  write(dir, path, JSON.stringify(run));
  return { run, path, buildArgv, bindings };
}

export function stampBuildWrapperPngs(dir: string) {
  const { run, path } = buildLayoutV3Out(dir);
  const { outputs, argv, ...header } = run;
  const entries = [
    { role: 'full', manifest: FULL_LAYERS, path: 'parts/torso.png' },
    { role: 'alt[0].full', manifest: ALT_FULL, path: 'fallback.png' },
    { role: 'alt[0].head', manifest: ALT_HEAD, path: 'depth/face.png' },
  ];
  const pngs = entries.map((entry, i) => {
    const file = `${dirname(entry.manifest)}/${entry.path}`;
    const bytes = `synthetic PNG ${i}`;
    write(dir, file, bytes);
    return { path: file, sha256: sha(bytes) };
  });
  const wrapper_pngs = entries.map(({ role, path }, i) => ({ role, path, sha256: pngs[i]!.sha256 }));
  const stamped = { ...header, wrapper_pngs, outputs, argv };
  write(dir, path, JSON.stringify(stamped));
  return { path, stamped, pngs };
}
