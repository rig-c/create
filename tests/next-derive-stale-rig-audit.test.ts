import { afterEach, expect, test } from 'bun:test';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { asArray, isObject } from '../src/check.ts';
import { outputSetHash, sha256 } from '../src/current.ts';
import { rigBuildCoverageMove } from '../src/next-stale-rig-build.ts';
import { canonicalSplitRigMove, rigVisibleSwayMove } from '../src/next-stale-rig-split.ts';
import { shellWord } from '../src/shell-word.ts';
import { TEMPLATES_DIR, type Json, type JsonObject } from '../src/templates.ts';

const roots: string[] = [];
const config = 'specs/config.json';
const source = 'inputs/source.png';
const runPath = 'outputs/rig/build-run.json';
const buildFinding = { code: 'RIG_BUILD_INPUTS_UNATTESTED', path: 'current.rig.run', message: 'Legacy build' };
const staleFinding = { code: 'OUTPUT_STALE', path: 'current.rig', message: 'The rig inputs changed' };

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function projectRoot(): string {
  const root = mkdtempSync(join(realpathSync(tmpdir()), 'rig-stale-audit-'));
  roots.push(root);
  return root;
}

function write(root: string, path: string, bytes: string | Buffer) {
  const file = join(root, path);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, bytes);
  return { path, sha256: sha256(bytes) };
}

function buildFixture(configBytes: string | Buffer = '{"meshes":{}}', extraArgs: string[] = [], version = '2.72.0') {
  const root = projectRoot();
  const install = 'node_modules/@rig-c/parts';
  write(root, `${install}/package.json`, JSON.stringify({ name: '@rig-c/parts', version, bin: { 'rig-parts': 'cli.ts' } }));
  write(root, `${install}/src/config.ts`, 'export const configFileReferences = () => [];');
  write(root, `${install}/cli.ts`, '');
  const configBinding = write(root, config, configBytes);
  const sourceBinding = write(root, source, 'synthetic source');
  write(root, 'inputs/full.psd', 'synthetic layers');
  const argv = ['build', '--config', `../../${config}`, '--source', `../../${source}`, '--full', '../../inputs/full.psd', '--out', '.', ...extraArgs];
  const at = '2026-12-04T12:00:00.000Z';
  const receipt = write(root, runPath, JSON.stringify({
    spec: 'rig-run/2', package: { name: '@rig-c/parts', version: '2.68.0' }, command: 'build',
    started_at: at, finished_at: at, config: { path: `../../${config}`, sha256: configBinding.sha256 },
    outputs: [{ path: 'rig.json', sha256: '0'.repeat(64) }], argv,
  }));
  const node: JsonObject = { run: receipt, files: [receipt], built_from: [configBinding],
    rebuild: { recorded: true, runs: [{ ...receipt, spec: 'rig-run/2', argv }] } };
  return { root, node, configBinding, sourceBinding, move: () => rigBuildCoverageMove(root, node, buildFinding, shellWord) };
}

function expectBuildBlocked(fixture: ReturnType<typeof buildFixture>, detail: string) {
  expect(fixture.move()).toEqual({
    role: 'agent', field: buildFinding.path, awaits: buildFinding.path, command: null,
    act: expect.stringContaining(`${buildFinding.code}: ${runPath}: ${detail}`),
  });
}

test('legacy coverage offers a fresh build with a singleton recorded config binding', () => {
  const fixture = buildFixture();
  const builtFrom = asArray(fixture.node.built_from);
  expect(builtFrom).toHaveLength(1);
  expect(fixture.move()?.command).toContain('mkdir -- rig.next');
  expect(fixture.move()?.act).toContain('historical payload equality is unverified');
});

test('literal constructor and __proto__ paths are ordinary recovery bindings', () => {
  const fixture = buildFixture('{"meshes":{},"__proto__":{"assemble":{"take":["unused"]}},"constructor":{}}');
  fixture.node.built_from = [
    fixture.configBinding, write(fixture.root, 'constructor', 'first'), write(fixture.root, '__proto__', 'second'),
  ];
  expect(fixture.move()?.command).toContain('mkdir -- rig.next');
});

test('#1739 RED ambiguous escaped config keys block the build offer', () => {
  expectBuildBlocked(buildFixture(String.raw`{"meshes":{},"m\u0065shes":{}}`), `Cannot verify the retained rebuild inputs. ${config}: expected valid UTF-8 JSON`);
});

test('#1739 RED invalid UTF-8 in a bound config blocks the build offer', () => {
  const bytes = Buffer.concat([Buffer.from('{"key":"'), Buffer.from([0xff]), Buffer.from('","meshes":{}}')]);
  expectBuildBlocked(buildFixture(bytes), `Cannot verify the retained rebuild inputs. ${config}: expected valid UTF-8 JSON`);
});

test('#1739 RED conflicting same-path rows cannot be collapsed into the last digest', () => {
  const fixture = buildFixture();
  fixture.node.built_from = [{ path: config, sha256: '0'.repeat(64) }, fixture.configBinding];
  expectBuildBlocked(fixture, 'Cannot verify the retained rebuild inputs. Restore the bound rig inputs');
});

test('#1739 RED an ancestor symlink is refused even when the bound bytes match', () => {
  const fixture = buildFixture();
  const binding = write(fixture.root, 'inputs/real/evidence.png', 'synthetic evidence');
  symlinkSync('real', join(fixture.root, 'inputs/alias'), 'dir');
  fixture.node.built_from = [fixture.configBinding, { ...binding, path: 'inputs/alias/evidence.png' }];
  expectBuildBlocked(fixture, 'Restore the bound rig inputs');
});

test('#1739 RED unbound legacy CLI inputs are snapshotted before replay', () => {
  const { sourceBinding, move } = buildFixture();
  expect(move()?.command).toContain(`${sourceBinding.path} ${sourceBinding.sha256}`);
});

test('#1739 RED an overflowing producer version is not an installed release', () => {
  expectBuildBlocked(buildFixture(undefined, [], `${'9'.repeat(310)}.0.0`), 'Install @rig-c/parts 2.72.0 or later');
});

test('#1739 RED a lone surrogate cannot be replayed as a build selector', () => {
  expectBuildBlocked(buildFixture(undefined, ['--set', '\uD800']), 'Cannot verify the retained rebuild inputs. unsupported or incomplete build flag --set');
});

test('a NUL in producer argv is blocked and a missing input has no command', () => {
  expectBuildBlocked(buildFixture(undefined, ['--set', 'bad\0set']), 'Cannot verify the retained rebuild inputs. unsupported or incomplete build flag --set');
  const fixture = buildFixture();
  rmSync(join(fixture.root, source));
  expectBuildBlocked(fixture, 'Cannot verify the retained rebuild inputs.');
});

function object(value: Json | undefined): JsonObject {
  if (!isObject(value)) throw new Error('expected a fixture object');
  return value;
}

function splitFixture() {
  const root = projectRoot();
  cpSync(join(TEMPLATES_DIR, 'example-current'), root, { recursive: true });
  const read = (path: string) => object(JSON.parse(readFileSync(join(root, path), 'utf8')) as Json);
  const project = read('project.json');
  const current = object(project.current);
  const rig = object(current.rig);
  const parts = object(current.parts);
  const move = (amendedConfig?: { path: string; sha256: string }) =>
    canonicalSplitRigMove(root, project, rig, parts, staleFinding, shellWord, amendedConfig, false, false, [], false, 0);
  return { root, read, project, rig, move };
}

test('canonical split recovery offers its bound rig and check commands', () => {
  expect(splitFixture().move()?.command).toContain('rig-parts check');
});

test('#1739 RED split recovery refuses duplicate escaped keys in an amended config', () => {
  const fixture = splitFixture();
  const original = fixture.read('specs/rig/config.json');
  const amended = write(fixture.root, 'specs/rig/amended.json',
    `{${String.raw`"m\u0065shes":{},`}${JSON.stringify(original).slice(1)}`);
  expect(fixture.move(amended)).toBeUndefined();
});

test('#1739 RED split recovery declines a check selector with a lone surrogate', () => {
  const { root, read, rig, move } = splitFixture();
  const path = 'outputs/rig/check/check-run.json';
  const check = read(path);
  const argv = [...asArray(check.argv), '--set', '\uD800'];
  check.argv = argv;
  const binding = write(root, path, JSON.stringify(check));
  const file = object(asArray(rig.files).find(row => isObject(row) && row.path === path));
  Object.assign(file, binding, { bytes: readFileSync(join(root, path)).length });
  rig.rebuild = { recorded: true, runs: [{ ...binding, spec: 'rig-run/2', argv }] };
  expect(move()).toBeUndefined();
});

test('a dangling symlink occupies the combined build staging path', () => {
  const fixture = buildFixture();
  symlinkSync('missing-rig', join(fixture.root, 'outputs/rig.next'), 'dir');
  expectBuildBlocked(fixture, 'Preserve the occupied outputs/rig.next');
});

function visibleSwayMove(prefix = '') {
  const { root, read, project, rig } = splitFixture();
  const path = 'specs/rig/interview-requirements.json';
  const original = read(path);
  const requirements = write(root, path, `{${prefix}${JSON.stringify(original).slice(1)}`);
  Object.assign(object(asArray(rig.built_from).find(row => isObject(row) && row.path === path)), requirements);

  const updateFile = (filePath: string, value: JsonObject) => {
    const bytes = JSON.stringify(value);
    const binding = write(root, filePath, bytes);
    Object.assign(object(asArray(rig.files).find(row => isObject(row) && row.path === filePath)),
      binding, { bytes: Buffer.byteLength(bytes) });
    return binding;
  };
  const reportPath = 'outputs/rig/check/check.json';
  const report = read(reportPath);
  object(object(report.requirements).file).sha256 = requirements.sha256;
  const reportBinding = updateFile(reportPath, report);
  object(rig.report).sha256 = reportBinding.sha256;
  const receiptPath = 'outputs/rig/check/check-run.json';
  const receipt = read(receiptPath);
  object(asArray(receipt.outputs).find(row => isObject(row) && row.path === 'check.json')).sha256 = reportBinding.sha256;
  Object.assign(object(asArray(object(rig.rebuild).runs)[0]), updateFile(receiptPath, receipt));
  rig.files_sha256 = outputSetHash(asArray(rig.files).map(row => {
    const { path: file, sha256: digest } = object(row);
    return { path: String(file), sha256: String(digest) };
  }));

  const finding = { code: 'VISIBLE_SWAY_FAILED', path: 'current.rig', message: 'The visible-sway threshold was unmet' };
  return rigVisibleSwayMove(root, project, sha256(readFileSync(join(root, 'project.json'))), finding, {
    spec: 'rig-parts-visible-sway/1', metric: 'peak_to_peak_tip_minus_root_x', unit: 'output_px', comparator: 'gte',
    subject: { part: 'lantern', slot: 'lantern', attachment: 'lantern' }, threshold_px: 2,
  }, shellWord, 0);
}

test('split recovery derives visible-sway requirements from a bound recipe', () => {
  expect(visibleSwayMove()?.command).toContain('visible-sway-');
});

test('#1739 RED split visible-sway recovery does not rewrite ambiguous requirements', () => {
  expect(visibleSwayMove(String.raw`"f\u0070s":24,`)).toBeUndefined();
});

test('#1739 RED split visible-sway recovery does not turn an overflowing number into null', () => {
  expect(visibleSwayMove('"weight":1e400,')).toBeUndefined();
});
