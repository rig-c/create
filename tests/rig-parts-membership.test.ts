import { expect, test } from 'bun:test';
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { Finding } from '../src/check.ts';
import { isRunRecordFile, outputSetHash, sha256, treeFiles } from '../src/current.ts';
import type { NextReport } from '../src/next.ts';
import { TEMPLATES_DIR, type JsonObject } from '../src/templates.ts';
import { TEST_NOW } from './clock.ts';
import { tempDir } from './helpers.ts';

const EXAMPLE = join(TEMPLATES_DIR, 'example-current');
const AT = new Date(TEST_NOW).toISOString();
const CODE = 'RIG_PARTS_MEMBERSHIP_CHANGED';
const PARTS_RUN = 'outputs/parts/run.json';
const BUILD_RUN = 'outputs/rig/build-run.json';
const RIG_MANIFEST = 'outputs/rig/parts.json';
const PARTS_STAGE = 'outputs/parts.next';
const ASSEMBLE_CONFIG = 'specs/rig/assemble.json';
const BASE_NAMES = Array.from({ length: 23 }, (_, index) => `part_${index + 1}`);
const ADDED = ['cut_b', 'cut_a', 'cut_d', 'cut_c', 'cut_e'];

function read(dir: string, path: string): JsonObject {
  return JSON.parse(readFileSync(join(dir, path), 'utf8')) as JsonObject;
}

function write(dir: string, path: string, value: JsonObject): string {
  mkdirSync(dirname(join(dir, path)), { recursive: true });
  const bytes = JSON.stringify(value);
  writeFileSync(join(dir, path), bytes);
  return sha256(bytes);
}

function invoke<T>(dir: string, ...args: string[]): T {
  const result = Bun.spawnSync([process.execPath, join(import.meta.dir, 'cli-at.ts'), AT, ...args, dir, '--json'],
    { cwd: dir, stdout: 'pipe', stderr: 'pipe' });
  const json = JSON.parse(result.stdout.toString()) as T & { refusals?: Finding[] };
  expect(result.exitCode, result.stderr.toString() + JSON.stringify(json.refusals)).toBe(0);
  return json;
}

function membership(report: { warnings?: Finding[] }): Finding[] {
  return (report.warnings ?? []).filter(finding => finding.code === CODE);
}

function manifest(names: string[]): JsonObject {
  const source = read(EXAMPLE, 'outputs/parts/rig/parts.json');
  const sample = (source.parts as JsonObject[])[0]!;
  return { rig_size: source.rig_size!, scale_rig_per_source: 1, ghost_px: {},
    parts: names.map(name => ({ ...sample, name })) };
}

function stageParts(dir: string, names: string[]): void {
  const digest = write(dir, `${PARTS_STAGE}/rig/parts.json`, manifest(names));
  write(dir, `${PARTS_STAGE}/run.json`, {
    ...read(EXAMPLE, PARTS_RUN), outputs: [{ path: 'rig/parts.json', sha256: digest }],
  });
  write(dir, `${PARTS_STAGE}/check/parts-check.json`, {
    spec: 'rig-parts-parts-check/1', stage: 'parts',
    inputs: [{ path: 'parts.json', status: 'read', sha256: digest }],
    parts: { primary: names, alternates: [] }, refusals: [], reported: [], holes: [], exit_code: 0,
  });
}

function recordParts(dir: string): void {
  invoke(dir, 'record', 'parts', '--from', PARTS_STAGE, '--config', ASSEMBLE_CONFIG);
}

function seed(builtNames = [...BASE_NAMES, ...ADDED], spec = 'rig-run/3', produced = manifest(builtNames)): string {
  const dir = tempDir('rig-parts-membership-');
  cpSync(EXAMPLE, dir, { recursive: true });
  const project = read(dir, 'project.json');
  const current = project.current as JsonObject;
  const originalRig = current.rig as JsonObject;
  // Keep the historical advance and its report in this synthetic motion-stage project.
  project.stage = 'motion';
  project.advances = (project.advances as JsonObject[]).slice(0, 2);
  project.current = { parts: current.parts! };
  // This scenario has reached motion but has not rendered it yet.
  const motion = ((project.plan as JsonObject).steps as JsonObject[]).find(step => step.id === 'motion')!;
  motion.status = 'pending';
  delete motion.status_history;
  project.signoffs = (project.signoffs as JsonObject[]).slice(0, 1);
  const post = (project.interview as JsonObject).post as JsonObject;
  const composition = (post.items as JsonObject[])[0]!;
  delete composition.guide;
  write(dir, 'project.json', project);
  stageParts(dir, BASE_NAMES);
  recordParts(dir);

  const { parts_input: _partsInput, outputs: _outputs, ...split } = read(dir, 'outputs/rig/run.json');
  rmSync(join(dir, 'outputs/rig/run.json'));
  mkdirSync(join(dir, 'outputs/rig/rig'));
  cpSync(join(dir, 'outputs/rig/rig.json'), join(dir, 'outputs/rig/rig/rig.json'));
  const rigDigest = sha256(readFileSync(join(dir, 'outputs/rig/rig/rig.json')));
  const digest = write(dir, RIG_MANIFEST, produced);
  const assemble = read(dir, PARTS_RUN);
  const run = write(dir, BUILD_RUN, {
    ...split, spec, command: 'build', ...(spec === 'rig-run/3' ? { inputs: assemble.inputs! } : {}),
    outputs: [{ path: 'parts.json', sha256: digest }, { path: 'rig/rig.json', sha256: rigDigest }],
    argv: ['build', '--config', '../../specs/rig/config.json', '--source', '../../inputs/painting.png',
      '--full', '../../derived/layers', '--out', '.'],
  });
  const nextProject = read(dir, 'project.json');
  const files = treeFiles(dir, 'outputs/rig');
  (nextProject.current as JsonObject).rig = {
    ...originalRig, files, files_sha256: outputSetHash(files.filter(file => !isRunRecordFile(file.path))),
    built_from: (originalRig.built_from as JsonObject[]).filter(row => row.path !== 'outputs/parts'),
    run: { path: BUILD_RUN, sha256: run }, rebuild: { recorded: false, note: 'Synthetic combined receipt.' },
  };
  write(dir, 'project.json', nextProject);
  return dir;
}

test('both CLI readers warn once on 23 → 28 and next offers usable state-dependent remedies', () => {
  const dir = seed();
  const checked = invoke<{ refusals: Finding[]; warnings: Finding[] }>(dir, 'interview', '--check');
  const next = invoke<NextReport>(dir, 'next');
  expect(checked.refusals).toEqual([]);
  expect(membership(checked)).toEqual([{ code: CODE, path: 'current.rig', message: expect.stringContaining(
    '23 parts and the combined rig build declares 28 parts. Added (5): ["cut_a","cut_b","cut_c","cut_d","cut_e"]. Removed (0): [].',
  ) }]);
  expect(membership(next)).toEqual(membership(checked));
  expect(next.moves.find(move => move.field === 'current.rig')?.command).toContain("rig-parts rig --config '<rig-config.json>'");
  expect(next.moves.find(move => move.field === 'current.rig')?.command).toContain('--parts outputs/parts/rig --out outputs/rig.next');
  const parts = next.moves.find(move => move.field === 'current.parts');
  expect(parts?.command).toBeNull();
  expect(parts?.act).toContain(" --current parts --reviewer '<reviewer>' --role owner");
  expect(next.moves.some(move => move.field === 'current.motion')).toBe(true);
});

test('equal membership with different bytes is silent, and same-count substitutions identify removals', () => {
  expect(membership(invoke<NextReport>(seed([...BASE_NAMES].reverse()), 'next'))).toEqual([]);
  const changed = membership(invoke<NextReport>(seed([...BASE_NAMES.slice(1), 'replacement']), 'next'));
  expect(changed).toHaveLength(1);
  expect(changed[0]?.message).toContain('23 parts and the combined rig build declares 23 parts. Added (1): ["replacement"]. Removed (1): ["part_1"].');
});

test('missing, malformed, changed or unstamped evidence cannot establish membership drift', () => {
  const missing = seed();
  rmSync(join(missing, PARTS_RUN));
  const changed = seed();
  write(changed, RIG_MANIFEST, manifest([...BASE_NAMES.slice(1), ...ADDED]));
  for (const dir of [missing, changed, seed(undefined, 'rig-run/2'), seed(undefined, undefined, { parts: ADDED })]) {
    expect(membership(invoke<NextReport>(dir, 'next'))).toEqual([]);
  }
});

test('record parts moves the warning baseline and preserves the historical advance and report', () => {
  const dir = seed();
  const before = read(dir, 'project.json').advances as JsonObject[];
  const report = String((before[0]!.parts_check as JsonObject).path);
  const bytes = readFileSync(join(dir, report));
  stageParts(dir, [...BASE_NAMES, ...ADDED].reverse());
  const next = invoke<NextReport>(dir, 'next');
  expect(membership(next)).toHaveLength(1);
  expect(next.moves.find(move => move.field === 'current.parts')?.command)
    .toBe(`rig-create record parts ${dir} --from ${PARTS_STAGE} --config ${ASSEMBLE_CONFIG}`);
  recordParts(dir);
  expect(membership(invoke<NextReport>(dir, 'next'))).toEqual([]);
  expect(membership(invoke<{ warnings: Finding[] }>(dir, 'interview', '--check'))).toEqual([]);
  expect(read(dir, 'project.json').advances).toEqual(before);
  expect(readFileSync(join(dir, report))).toEqual(bytes);
});
