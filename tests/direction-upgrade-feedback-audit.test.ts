import { expect, test } from 'bun:test';
import { mkdirSync, readFileSync, readlinkSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { EXAMPLE_NOW } from '../scripts/example-time.ts';
import { checkProject, type Finding } from '../src/check.ts';
import { sha256 } from '../src/current.ts';
import { checkCurrentDirectionCamera, CURRENT_DIRECTION_PATH, currentDirectionSource } from '../src/current-direction.ts';
import { DirectionError } from '../src/direction.ts';
import { checkFeedback, parseFeedbackPair } from '../src/feedback.ts';
import { feedbackCommand } from '../src/feedback-writers.ts';
import { packagesCommand } from '../src/packages-upgrade.ts';
import { readTemplate, type JsonObject } from '../src/templates.ts';
import { obj } from './fixtures.ts';
import { tempDir, treeDigest } from './helpers.ts';
import { pins, refusal, upgradeSuite } from './packages-upgrade-fixture.ts';

const root = join(import.meta.dir, 'fixtures/correction-current-direction');
const read = (path: string): JsonObject => JSON.parse(readFileSync(join(root, path), 'utf8'));
const at = Date.parse('2026-12-01T00:00:00Z');

test('direction rejects a partial legacy citation, swapped asks, corrupt take and stale bindings', () => {
  const project = read('project.json');
  const source = (doc: JsonObject) => currentDirectionSource(root, project, doc, new Map(), at);
  source(read(CURRENT_DIRECTION_PATH));
  function reject(change: (doc: JsonObject) => void, code = 'DIRECTION_CURRENT_SPEC_INVALID') {
    const doc = read(CURRENT_DIRECTION_PATH);
    change(doc);
    try {
      source(doc);
    } catch (error) {
      expect(error).toBeInstanceOf(DirectionError);
      expect((error as DirectionError).code).toBe(code);
      return;
    }
    throw new Error(`expected ${code}`);
  }
  reject(doc => { delete obj(doc.citations).composition; }, 'DIRECTION_COMPOSE_CITATION');
  reject(doc => { delete obj(doc.citations).timing; });
  reject(doc => { obj(obj(doc.citations).timing).asks = ['post_composition']; });
  reject(doc => { obj(obj(doc.citations).camera).guide = 'post_timing'; });
  reject(doc => { obj(doc.take).duration = 0; });
  reject(doc => { obj(obj(doc.rig).model).sha256 = '0'.repeat(64); });
  reject(doc => { obj(doc.scene).sha256 = '0'.repeat(64); });
});

const { fixture } = upgradeSuite();
function unchanged(dir: string, code: string) {
  const before = treeDigest(dir);
  refusal(() => packagesCommand(['upgrade', dir, '--by', 'operator'], EXAMPLE_NOW), code);
  expect(treeDigest(dir)).toEqual(before);
}

test('upgrade rejects ranges, downgrades, conflicting pins, broken JSON and a non-file lock', () => {
  const { dir, manifest } = fixture(pins);
  const file = join(dir, 'package.json');
  for (const version of ['^1.0.0', '999.0.0']) {
    writeFileSync(file, JSON.stringify({ dependencies: { ...pins, '@rig-c/core': version } }));
    unchanged(dir, version.startsWith('^') ? 'PACKAGE_UPGRADE_INPUT' : 'PACKAGE_UPGRADE_DOWNGRADE');
  }
  writeFileSync(file, JSON.stringify({ dependencies: pins, peerDependencies: { '@rig-c/core': '0.0.1' } }));
  unchanged(dir, 'PACKAGE_UPGRADE_INPUT');
  writeFileSync(file, '{');
  unchanged(dir, 'PACKAGE_UPGRADE_INPUT');
  writeFileSync(file, manifest);
  rmSync(join(dir, 'bun.lock'));
  mkdirSync(join(dir, 'bun.lock'));
  unchanged(dir, 'PACKAGE_UPGRADE_INPUT');
});

test('a new waypoint refusal after install swap restores the entire original tree', () => {
  const { dir } = fixture({ ...pins, '@rig-c/parts': '2.23.4' });
  const parts = join(dir, 'node_modules/@rig-c/parts');
  mkdirSync(join(parts, 'src'), { recursive: true });
  writeFileSync(join(parts, 'package.json'), JSON.stringify({ name: '@rig-c/parts', version: '2.23.4', type: 'module' }));
  writeFileSync(join(parts, 'src/config.ts'), "export const CONFIG_SECTIONS = ['key'];\n");
  const project = readTemplate('project.json');
  obj(project.interview).waypoints = [];
  writeFileSync(join(dir, 'project.json'), JSON.stringify(project));
  unchanged(dir, 'PACKAGE_UPGRADE_REFUSAL');
}, 30_000);

test('withdraw rejects malformed IDs, blank words, bad clocks and invalid UTF-8 before writing', () => {
  const dir = tempDir();
  const file = join(dir, 'project.json');
  const words = join(dir, 'words');
  const bytes = JSON.stringify(readTemplate('project.json'));
  writeFileSync(file, bytes);
  function reject(id: string, content: string | Buffer, code: string, said = new Date(at).toISOString()) {
    writeFileSync(words, content);
    refusal(() => feedbackCommand(['withdraw', id, dir, '--by', 'owner', '--owner-chat', words,
      '--said-at', said, '--relayed-by', 'operator'], at), code);
    expect(readFileSync(file, 'utf8')).toBe(bytes);
  }
  reject('1:-1', 'Withdraw.', 'FEEDBACK_WITHDRAW_USAGE');
  reject('1:0', ' \n', 'OWNER_CHAT_INVALID');
  reject('1:0', 'Withdraw.', 'OWNER_CHAT_INVALID', 'yesterday');
  reject('1:0', Buffer.from([0xc3, 0x28]), 'VERBATIM_INVALID_UTF8');
});

test('duplicate references do not mask the first unknown direction verdict', () => {
  const project = read('project.json');
  const ref = { version: 999, verdict: 0 };
  obj(obj(project.current).direction).answers_feedback = [ref, { ...ref }];
  const { refusals } = checkProject(root, project, { now: at, readOnly: true });
  expect(refusals).toContainEqual(expect.objectContaining({ code: 'DIRECTION_FEEDBACK_REF_INVALID', path: 'current.direction.answers_feedback[0]' }));
  expect(refusals).toContainEqual(expect.objectContaining({ code: 'FEEDBACK_REF_DUPLICATE', path: 'current.direction.answers_feedback[1]' }));
});

test('a Parts pin that is only a prefix of the question set version still requires a move', () => {
  const { dir, bytes } = fixture(pins);
  const file = join(dir, 'project.json');
  const pin = `@rig-c/parts ${pins['@rig-c/parts']}`;
  const stale = bytes.replace(pin, `${pin}0`);
  expect(stale).not.toBe(bytes);
  writeFileSync(file, stale);
  const result = packagesCommand(['upgrade', dir, '--by', 'operator', '--json'], EXAMPLE_NOW);
  expect(JSON.parse(result).question_set).toEqual({
    from: JSON.parse(stale).interview.question_set, to: JSON.parse(bytes).interview.question_set,
  });
  expect(JSON.parse(readFileSync(file, 'utf8')).interview.question_set).toBe(JSON.parse(bytes).interview.question_set);
}, 30_000);

test('a dangling install link survives a refused upgrade', () => {
  const { dir } = fixture({ ...pins, '@rig-c/parts': '2.23.4' });
  const install = join(dir, 'node_modules');
  rmSync(install, { recursive: true });
  symlinkSync('missing-install', install, 'dir');
  try {
    refusal(() => packagesCommand(['upgrade', dir, '--by', 'operator'], EXAMPLE_NOW), 'PACKAGE_UPGRADE_INPUT');
  } finally {
    expect(readlinkSync(install)).toBe('missing-install');
  }
}, 30_000);

test('feedback IDs cannot round to a different version or verdict', () => {
  expect(parseFeedbackPair('9007199254740993:0')).toBeNull();
  expect(parseFeedbackPair('1:9007199254740993')).toBeNull();
});

test('an inherited property is not a stored review stage', () => {
  const refusals: Finding[] = [];
  const verdict = { by: 'owner', at: new Date(at).toISOString(), verbatim: 'Fine.', review: 'constructor', verdict: 'accepted', on_items: [] };
  const project = { versions: [{ n: 1, verdicts: [verdict] }] };
  checkFeedback({ dir: root, project, refusals, warnings: [], items: [], signoffs: [], steps: [],
    stage: 'direction', effectiveStage: 'direction', collection: null, predatesPartsReview: null }, at);
  expect(refusals.map(row => row.code)).toContain('VERDICT_MALFORMED');
});

test('a retained keyed camera needs a corresponding choice even with matching file hashes', () => {
  const dir = tempDir();
  mkdirSync(join(dir, 'specs/direction'), { recursive: true });
  function bind(path: string, value: JsonObject) {
    const bytes = JSON.stringify(value);
    writeFileSync(join(dir, path), bytes);
    return { path, sha256: sha256(bytes) };
  }
  const compose = bind('specs/direction/compose-scene.json', { camera: { tracks: { idle: [{ t: 0 }] } } });
  const scene = bind('specs/direction/scene.json', { compose });
  const spec = bind(CURRENT_DIRECTION_PATH, { ...read(CURRENT_DIRECTION_PATH), scene });
  const direction = { at: new Date(at).toISOString(), built_from: [spec, scene, compose] };
  const refusals: Finding[] = [];
  checkCurrentDirectionCamera(dir, { current: { direction } }, refusals);
  expect(refusals.map(row => row.code)).toEqual(['SCENE_CAMERA_CHOICE_MISSING']);
});
