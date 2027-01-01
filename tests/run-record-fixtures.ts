import type { JsonObject } from '../src/templates.ts';

export function partsRunRecord(overrides: Partial<Record<string, unknown>> = {}): JsonObject {
  return {
    spec: 'rig-run/1',
    package: { name: '@rig-c/parts', version: '2.27.1' },
    command: 'rig',
    started_at: '2026-11-07T00:00:00.000Z',
    finished_at: '2026-11-07T00:00:01.000Z',
    config: { path: '../config.json', sha256: '1'.repeat(64) },
    outputs: [
      { path: 'images/rectangle.png', sha256: '2'.repeat(64) },
      { path: 'mesh_report.json', sha256: '3'.repeat(64) },
      { path: 'motion.json', sha256: '4'.repeat(64) },
      { path: 'rig.json', sha256: '5'.repeat(64) },
    ],
    ...overrides,
  } as JsonObject;
}

export function coreRunRecord(overrides: Partial<Record<string, unknown>> = {}): JsonObject {
  return {
    spec: 'rigc-run/1',
    package: { name: 'rig-c', version: '3.5.0' },
    command: 'build',
    started_at: '2026-11-07T00:00:01.000Z',
    finished_at: '2026-11-07T00:00:02.000Z',
    inputs: [
      { role: 'rig', path: '../rig/rig.json', sha256: '5'.repeat(64) },
      { role: 'motion', path: '../rig/motion.json', sha256: '4'.repeat(64) },
      { role: 'manifest', path: '../parts/parts.json', sha256: '6'.repeat(64) },
      { role: 'cuts', path: '../cuts.json', sha256: '7'.repeat(64) },
    ],
    outputs: [
      { path: '../compile-report.json', sha256: '8'.repeat(64) },
      { path: 'skeleton.atlas', sha256: '9'.repeat(64) },
      { path: 'skeleton.json', sha256: 'a'.repeat(64) },
      { path: 'skeleton.model.json', sha256: 'b'.repeat(64) },
    ],
    ...overrides,
  } as JsonObject;
}

export function partsCheckRunRecord(overrides: Partial<Record<string, unknown>> = {}): JsonObject {
  return {
    spec: 'rig-run/2',
    package: { name: '@rig-c/parts', version: '2.56.0' },
    command: 'check',
    started_at: '2026-11-25T00:00:00.000Z',
    finished_at: '2026-11-25T00:00:01.000Z',
    outputs: [
      { path: 'build/skeleton.atlas', sha256: '1'.repeat(64) },
      { path: 'build/skeleton.json', sha256: '2'.repeat(64) },
      { path: 'build/skeleton.model.json', sha256: '3'.repeat(64) },
      { path: 'check.json', sha256: '4'.repeat(64) },
    ],
    argv: ['check', '--rig', '..', '--out', '.', '--parts', '../../parts', '--no-extremes'],
    ...overrides,
  } as JsonObject;
}

export function partsBuildRunRecord(overrides: Partial<Record<string, unknown>> = {}): JsonObject {
  return {
    spec: 'rig-run/2',
    package: { name: '@rig-c/parts', version: '2.56.0' },
    command: 'build',
    started_at: '2026-11-25T00:00:00.000Z',
    finished_at: '2026-11-25T00:00:02.000Z',
    config: { path: '../../specs/rig/config.json', sha256: 'a'.repeat(64) },
    outputs: [
      { path: 'check/check.json', sha256: 'b'.repeat(64) },
      { path: 'parts.json', sha256: 'c'.repeat(64) },
      { path: 'rig/rig.json', sha256: 'd'.repeat(64) },
    ],
    argv: [
      'build',
      '--config', '../../specs/rig/config.json',
      '--source', '../../inputs/painting.png',
      '--full', '../../outputs/parts/sources/full',
      '--out', '.',
      '--alt', 'smile=../../inputs/smile.png:../../outputs/parts/sources/smile',
      '--no-extremes',
    ],
    ...overrides,
  } as JsonObject;
}

export function partsBuildRunV3() {
  const { outputs, argv, ...throughConfig } = partsBuildRunRecord({
    argv: ['build', '--config', '../../specs/rig/config.json', '--source', '../../inputs/painting.png', '--full', '../parts/sources/full', '--out', '.'],
  });
  return {
    ...throughConfig,
    spec: 'rig-run/3',
    inputs: [
      { role: 'source', path: '../../inputs/painting.png', sha256: '1'.repeat(64) },
      { role: 'full', path: '../parts/sources/full/layers.json', sha256: '2'.repeat(64) },
    ],
    outputs,
    argv: argv as string[],
  };
}

export function coreRenderRunRecord(overrides: Partial<Record<string, unknown>> = {}): JsonObject {
  return {
    spec: 'rigc-run/2',
    package: { name: '@rig-c/core', version: '3.8.1' },
    command: 'render',
    argv: ['--candidate', '../check/build', '--animation', 'idle', '--fps', '24', '--max', '640', '--geometry', '--out', '.'],
    started_at: '2026-11-25T00:00:02.000Z',
    finished_at: '2026-11-25T00:00:03.000Z',
    inputs: [
      { role: 'skeleton', path: '../check/build/skeleton.json', sha256: '2'.repeat(64) },
      { role: 'atlas', path: '../check/build/skeleton.atlas', sha256: '1'.repeat(64) },
      { role: 'model', path: '../check/build/skeleton.model.json', sha256: '3'.repeat(64) },
    ],
    outputs: [
      { path: 'frames.json', sha256: 'e'.repeat(64) },
      { path: 'idle/f0000.png', sha256: 'f'.repeat(64) },
      { path: 'idle/geometry.json', sha256: '9'.repeat(64) },
    ],
    ...overrides,
  } as JsonObject;
}

export const row = (role: string, path: string) => ({ role, path, sha256: '5'.repeat(64) });

export function stampedBuild() {
  const { outputs, argv, ...run } = partsBuildRunV3();
  run.inputs.push(row('alt[0].source', '../../inputs/side.png'),
    row('alt[0].full', '../../layers/side/layers.json'),
    row('alt[0].head', '../../layers/side-head/layers.json'));
  argv.push('--alt', 'side=../../inputs/side.png:../../layers/side:../../layers/side-head');
  return {
    ...run,
    wrapper_pngs: [
      row('full', 'parts/\u{1f600}.png'),
      row('full', 'parts/\ue000.png'),
      row('alt[0].full', 'parts/fallback.png'),
      row('alt[0].head', 'hidden.png'),
    ],
    outputs,
    argv,
  };
}
