import { afterEach, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { postCompositionWindFindings } from '../src/choices.ts';
import { COMPOSE_WIND_SINCE, composeWindOptionFindings, readComposeWindResult } from '../src/compose-wind.ts';
import { outputSetHash } from '../src/current.ts';
import { DIRECTION_CONTRACT, DIRECTION_SPEC, DirectionError, directionBytes, directionContract, directionHash, directionJson, validateDirectionShape } from '../src/direction.ts';
import type { Json, JsonObject } from '../src/templates.ts';

const roots: string[] = [];
const optionPath = 'evidence/interview/post_composition.json';
const motionPath = 'outputs/v1/out/rig/motion.json';
const directionPath = 'evidence/direction/v2.json';
const remedy = 'retain the source bytes, correct this record and retry direction check';
const clip = { name: 'wind', duration: 6, constraints: ['cloth'] };
const motion = '{"spec":"rigc-motion/1","animations":{"wind":{"duration":6,"tracks":[{"physics":"cloth"}]}}}';

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function projectDir(): string {
  const root = mkdtempSync(join(tmpdir(), 'wind-integrity-'));
  roots.push(root);
  return root;
}

function bind(root: string, path: string, input: string | Buffer) {
  const bytes = typeof input === 'string' ? Buffer.from(input) : input;
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), bytes);
  return { path, sha256: directionHash(bytes), bytes: bytes.length };
}

function invalidUtf8(prefix: string, suffix: string): Buffer {
  return Buffer.concat([Buffer.from(prefix), Buffer.from([0xff]), Buffer.from(suffix)]);
}

function numberedRig(binding: JsonObject): JsonObject {
  return { versions: [{ n: 1, kind: 'rig', outputs: [binding] }] };
}

test.each([
  ['escaped duplicate animations key', Buffer.from('{"anim\\u0061tions":{},' + motion.slice(1))],
  ['invalid UTF-8 in a constraint name', invalidUtf8('{"spec":"rigc-motion/1","animations":{"wind":{"duration":6,"tracks":[{"physics":"', '"}]}}}')],
] as const)('bound wind motion refuses %s before classifying clips', (_label, bytes) => {
  const root = projectDir();
  const rig = numberedRig(bind(root, motionPath, bytes));
  let called = false;
  expect(readComposeWindResult(root, rig, () => { called = true; return [clip]; }, 1)).toEqual({});
  expect(called).toBe(false);
  const set = { question: 'post_composition', drafted_at: COMPOSE_WIND_SINCE, context: { kind: 'rig', rig_version: 1 } };
  expect(postCompositionWindFindings(root, rig, set, optionPath)).toEqual([
    expect.objectContaining({ code: 'INTERVIEW_OPTIONS_STALE', path: optionPath,
      message: expect.stringContaining('Parts physics-only clips are unavailable for the bound rig motion') }),
  ]);
});

test('bound wind motion keeps producer diagnostics and refuses missing, changed and symlinked bytes', () => {
  const root = projectDir();
  const path = join(root, motionPath);
  const valid = numberedRig(bind(root, motionPath, motion));
  expect(readComposeWindResult(root, valid, undefined, 1)).toEqual({ clips: [clip] });
  const overflow = numberedRig(bind(root, motionPath, motion.replace('6,"tracks"', '1e309,"tracks"')));
  expect(readComposeWindResult(root, overflow, undefined, 1)).toEqual({
    invalidMotion: { path: motionPath, diagnostic: expect.stringContaining('PHYSICS_CLIPS_MOTION') },
  });
  expect(readComposeWindResult(root, valid, undefined, 1)).toEqual({});
  rmSync(path);
  expect(readComposeWindResult(root, valid, undefined, 1)).toEqual({});
  const targetRoot = projectDir();
  const outside = bind(targetRoot, 'motion.json', motion);
  symlinkSync(join(targetRoot, outside.path), path);
  expect(readComposeWindResult(root, valid, undefined, 1)).toEqual({});
});

const partsScene = '{"spec":"spine-parts-scene/1","characters":[{"with_idle":{"wind":1}}]}';
const clipPath = 'scene.characters[0].with_idle["wind"]';
const refusalData = { idle_period: 4, clip_period: 6, search: { limit: 10_000, result: { none: 'limit' } } };
const refusalPath = `${optionPath}.options[off].fragment.compose.character.with_idle_refused["wind"]`;

function windRefusalFindings(sceneText: string, transformReport = (report: string) => report) {
  const root = projectDir();
  const model = bind(root, 'outputs/rig/check/build/skeleton.model.json', '{}');
  const files = [model];
  const project = { current: { rig: {
    at: '2026-11-29T16:00:00.000Z', built_by: 'agent', built_with: {}, built_from: [],
    run: { path: model.path, sha256: model.sha256 }, report: { path: model.path, sha256: model.sha256 },
    files, files_sha256: outputSetHash(files), rebuild: { recorded: false, note: 'retained synthetic model' },
  } } };
  const original = 'scratch/attempt.json';
  const stem = `evidence/wind/${model.sha256}/${directionHash(Buffer.from(sceneText))}/${original}`;
  const { path, sha256 } = bind(root, `${stem}.scene.json`, sceneText);
  const report = transformReport(JSON.stringify({
    spec: 'rig-compose-refusal/1', parts_version: '2.0.0', scene: { path: original, sha256 },
    stage: 'compose', count: 1, findings: [{ code: 'SCENE_WITH_IDLE_DURATION', object: clipPath, detail: 'Cannot tile.', data: refusalData }],
  }));
  const { path: reportPath, sha256: reportHash } = bind(root, `${stem}.compose-refusal.json`, report);
  const set = { question: 'post_composition', asks: [{ options: [{
    id: 'off', kind: 'value', fragment: { compose: {
      canvas: { width: 16, height: 16 }, plates: [], order: ['actor'], idle_tracks: [],
      character: { offset: [0, 0], with_idle: { wind: false },
        with_idle_refused: { wind: { scene: { path, sha256 }, compose: { path: reportPath, sha256: reportHash } } } },
    } },
  }] }] };
  const findings = composeWindOptionFindings(set, [clip], optionPath, { dir: root, project });
  return { findings, scenePath: path, reportPath };
}

test('wind evidence accepts an unambiguous bound scene and structured Parts refusal', () => {
  expect(windRefusalFindings(partsScene).findings).toEqual([]);
});

test('ambiguous bound scene cannot authorize leaving wind off', () => {
  const raw = '{"spec":"not-a-scene",' + partsScene.slice(1);
  const { findings, scenePath } = windRefusalFindings(raw);
  expect(findings).toContainEqual(expect.objectContaining({
    code: 'COMPOSE_WIND_DEFAULTED', path: refusalPath,
    message: expect.stringContaining(`${scenePath}: retain one value per JSON key`),
  }));
});

test('ambiguous bound Parts report cannot authorize leaving wind off', () => {
  const { findings, reportPath } = windRefusalFindings(partsScene, report => '{"st\\u0061ge":"check",' + report.slice(1));
  expect(findings).toContainEqual(expect.objectContaining({
    code: 'COMPOSE_WIND_DEFAULTED', path: refusalPath,
    message: expect.stringContaining(`${reportPath} lacks a bound Parts SCENE_WITH_IDLE_DURATION failure`),
  }));
});

test('bound wind evidence rejects unsafe counts before using the Parts finding', () => {
  const { findings, scenePath } = windRefusalFindings(partsScene.replace('"wind":1', '"wind":9007199254740992'));
  expect(findings).toContainEqual(expect.objectContaining({
    code: 'COMPOSE_WIND_DEFAULTED', path: refusalPath,
    message: expect.stringContaining(`${scenePath} must attempt "wind" with a positive count`),
  }));
});

function directionDocument(schema: Json = DIRECTION_SPEC, easing: Json = 'linear'): JsonObject {
  return {
    schema, rig: { version: 1, model: { path: 'evidence/model.json', sha256: 'a'.repeat(64) } },
    take: { duration: 1, loop: false },
    camera: { space: 'rig-world-y-up', keys: [{ time: 0, box: { x: 0, y: 0, width: 1, height: 1 }, easing }] },
    timing: { keys: [{ time: 0, source_time: 0, easing: 'linear' }, { time: 1, source_time: 1, easing: 'hold' }] },
    citations: { camera: { guide: 'camera_depth', asks: ['camera_depth'], quote: 'Hold the frame.' },
      timing: { guide: 'post_timing', asks: ['post_timing'], quote: 'Use one second.' } },
  };
}

function expectDirectionError(run: () => unknown, code: string, path: string, why: string): void {
  let error: unknown;
  try { run(); } catch (caught) { error = caught; }
  expect(error).toBeInstanceOf(DirectionError);
  expect(error).toMatchObject({ code, path, message: `${path}: ${why}; ${remedy}` });
}

test.each([
  ['escaped nested duplicate key', Buffer.from('{"take":{"dur\\u0061tion":2,"duration":1,"loop":false}}')],
  ['invalid UTF-8 in a citation', invalidUtf8('{"quote":"', '"}')],
] as const)('direction JSON refuses %s with a direction-specific finding', (_label, raw) => {
  expectDirectionError(() => directionJson(raw, directionPath), 'DIRECTION_SCHEMA', directionPath, 'JSON object required');
});

test.each([
  ['schema', directionDocument([DIRECTION_SPEC]), 'expected closed direction@1 or direction@2'],
  ['easing', directionDocument(DIRECTION_SPEC, ['linear']), 'camera.keys[0]: invalid typed key/easing'],
] as const)('numbered direction refuses a singleton array for %s', (_label, doc, message) => {
  expectDirectionError(() => validateDirectionShape(doc, directionPath), 'DIRECTION_SCHEMA', directionPath, message);
});

test('numbered direction rejects inherited fields and unexpected own keys', () => {
  const take = { loop: false };
  Object.setPrototypeOf(take, { duration: 1 });
  expectDirectionError(() => validateDirectionShape({ ...directionDocument(), take }, directionPath),
    'DIRECTION_SCHEMA', directionPath, 'take duration must be positive finite seconds and loop boolean');
  for (const key of ['__proto__', 'constructor']) {
    expectDirectionError(() => validateDirectionShape({ ...directionDocument(), [key]: {} }, directionPath),
      'DIRECTION_SCHEMA', directionPath, 'expected closed direction@1 or direction@2');
  }
});

test('numbered direction permits a singleton camera key and refuses sparse timing and numeric overflow', () => {
  const doc = directionDocument();
  expect(() => validateDirectionShape(doc, directionPath)).not.toThrow();
  const raw = JSON.stringify(doc).replace('"duration":1', '"duration":1e309');
  expectDirectionError(() => validateDirectionShape(directionJson(Buffer.from(raw), directionPath), directionPath),
    'DIRECTION_SCHEMA', directionPath, 'take duration must be positive finite seconds and loop boolean');
  const keys: Json[] = [{ time: 0, source_time: 0, easing: 'linear' }];
  keys.length = 2;
  expectDirectionError(() => validateDirectionShape({ ...doc, timing: { keys } }, directionPath),
    'DIRECTION_SCHEMA', directionPath, 'timing.keys[1]: invalid typed key/easing');
});

test('direction adoption cannot grandfather a post whose timestamp cannot establish its age', () => {
  const at = '2026-11-09T00:00:00Z';
  const contract = { schema: DIRECTION_CONTRACT, adopted_at: at, grandfathered_posts: [2] };
  const project = { direction_contract: contract, versions: [{ n: 2, kind: 'post', at: 'invalid' }] };
  expectDirectionError(() => directionContract(project, Date.parse(at)), 'DIRECTION_CONTRACT_INVALID',
    'direction_contract.grandfathered_posts', 'grandfathered posts must be existing pre-adoption posts');
  project.versions[0]!.at = '2026-11-08T00:00:00Z';
  expect(directionContract(project, Date.parse(at))).toEqual(contract);
});

test('direction paths cannot alias a replacement-character filename through a lone surrogate', () => {
  const root = projectDir();
  const path = `evidence/${String.fromCharCode(0xd800)}.json`;
  const literal = `evidence/${String.fromCharCode(0xfffd)}.json`;
  bind(root, literal, '{}');
  expect(directionBytes(root, literal)).toEqual(Buffer.from('{}'));
  expectDirectionError(() => directionBytes(root, path), 'DIRECTION_FILE', path, 'literal project-relative POSIX path required');
});

test('direction refuses NUL, symlink and nonregular paths', () => {
  const root = projectDir();
  bind(root, 'evidence/model.json', '{}');
  const symlink = 'evidence/link.json';
  symlinkSync('model.json', join(root, symlink));
  for (const path of [symlink, 'evidence']) {
    expectDirectionError(() => directionBytes(root, path), 'DIRECTION_FILE', path, 'symlink or nonregular file');
  }
  const nul = 'evidence/' + String.fromCharCode(0) + '.json';
  expect(() => directionBytes(root, nul)).toThrow(expect.objectContaining({ code: 'DIRECTION_FILE', path: nul }));
});
