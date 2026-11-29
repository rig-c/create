import { expect, test } from 'bun:test';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { readCandidateWindAttempt, retainWindRefusal } from '../src/candidate-wind-refusal.ts';
import { prepareCandidateScene, resolveCandidateSet } from '../src/candidate.ts';
import { collectItems, type Ctx } from '../src/check.ts';
import { checkChoices } from '../src/choices.ts';
import { composeWindDeclaration, composeWindEnforced, composeWindOptionFindings, readComposeWind, undeclaredComposeWind } from '../src/compose-wind.ts';
import type { JsonObject } from '../src/templates.ts';
import { CANDIDATE_NOW, CANDIDATE_QUESTION, CANDIDATE_SET, candidateFixture, literalDigest } from './candidate-fixture.ts';
import { interviewOptionsCommand } from '../src/choice-writers.ts';
import { arr, obj } from './fixtures.ts';

const clips = [{ name: 'wind', duration: 6, constraints: ['body_wind'] }];
const optionPath = 'evidence/interview/post_composition.json';

function declaration(withIdle?: JsonObject): JsonObject {
  return { compose: { character: { ...(withIdle === undefined ? {} : { with_idle: withIdle }) } } };
}

test('COMPOSE_WIND_DECLARATION requires exactly the producer clip names', () => {
  for (const value of [declaration(), declaration({ gust: false }), declaration({ wind: 2, gust: false })]) {
    const finding = composeWindDeclaration(value, clips, optionPath);
    expect(finding).toMatchObject({ code: 'COMPOSE_WIND_DECLARATION' });
    expect(finding?.message).toContain('wind');
  }
  expect(composeWindDeclaration(declaration({ wind: false }), clips, optionPath)).toBeUndefined();
  expect(composeWindDeclaration(declaration({ wind: 2 }), clips, optionPath)).toBeUndefined();
  expect(composeWindDeclaration(declaration(), [], optionPath)).toBeUndefined();
});

test('the wind producer receives the exact bound motion, and a changed motion is unavailable', () => {
  const { root, project } = candidateFixture();
  const motionPath = 'outputs/rig/motion.json';
  const raw = readFileSync(join(root, motionPath));
  let seen: JsonObject | undefined;
  const producer = (motion: JsonObject) => { seen = motion; return clips; };
  expect(readComposeWind(root, project, producer)).toEqual(clips);
  expect(seen).toEqual(JSON.parse(raw.toString()));
  writeFileSync(join(root, motionPath), Buffer.concat([raw, Buffer.from(' ')]));
  seen = undefined;
  expect(readComposeWind(root, project, producer)).toBeUndefined();
  expect(seen).toBeUndefined();
});

test('legacy omission is dated and a new declared choice resolves the missing clip', () => {
  const since = '2026-11-30T00:00:00Z';
  const boundary = Date.parse(since);
  expect(composeWindEnforced(boundary - 1, since)).toBe(false);
  expect(composeWindEnforced(boundary, since)).toBe(true);
  expect(undeclaredComposeWind(declaration(), clips)).toEqual(['wind']);
  expect(undeclaredComposeWind(declaration({ wind: false }), clips)).toEqual([]);
});

test('an accepted pre-cutoff take with an undeclared clip warns with rebuild commands', () => {
  const f = candidateFixture();
  const project = f.read('project.json');
  const ctx: Ctx = {
    dir: f.root, project, refusals: [], warnings: [], items: collectItems(project, { collection: null }),
    stage: 'accepted', effectiveStage: 'accepted', signoffs: [], steps: [], collection: null, predatesPartsReview: null,
  };
  checkChoices(ctx, () => clips);
  expect(ctx.refusals).toEqual([]);
  expect(ctx.warnings).toContainEqual(expect.objectContaining({
    code: 'DIRECTION_PHYSICS_CLIP_UNDECLARED',
    message: expect.stringMatching(/wind.*\n\s+rig-create interview-options post_composition/),
  }));
});

const clipField = 'scene.characters[0].with_idle["wind"]';
const scaleField = 'scene.characters[0].with_idle';
const durationRefusal = (detail: string, field = clipField) => `[compose]   FAIL  SCENE_WITH_IDLE_DURATION: ${field} — ${detail}\n`;
const scaleRefusal = (field = scaleField) => `[compose]   FAIL  SCENE_SCALE_EXACT: ${field} — use scale 1\n`;
const noPair = durationRefusal('No pair within 10,000 copies');
const modelPath = 'outputs/rig/check/build/skeleton.model.json';

function offOptions({ sceneSpec = 'spine-parts-scene/1', play: count = 1 as number | false, scale = 1, diagnostics = noPair } = {}) {
  const f = candidateFixture();
  const set = f.read(optionPath);
  const options = arr(obj(arr(set.asks)[0]).options).map(obj).filter(option => option.kind === 'value');
  const characters = options.map(option => obj(obj(obj(option.fragment).compose).character));
  for (const character of characters) character.with_idle = { wind: false };
  const scene = { spec: sceneSpec, characters: [{ id: 'actor', build: 'character', with_idle: { wind: count }, scale }] };
  const sceneBytes = Buffer.from(`${JSON.stringify(scene)}\n`);
  const modelSha = literalDigest(readFileSync(join(f.root, modelPath)));
  const base = `evidence/wind/${modelSha}/${literalDigest(sceneBytes)}/scratch/candidates/preview.scene.json`;
  const scenePath = `${base}.scene.json`;
  const diagnosticsPath = `${base}.compose.txt`;
  mkdirSync(dirname(join(f.root, scenePath)), { recursive: true });
  writeFileSync(join(f.root, scenePath), sceneBytes);
  writeFileSync(join(f.root, diagnosticsPath), diagnostics);
  const evidence = { scene: { path: scenePath, sha256: literalDigest(sceneBytes) },
    compose: { path: diagnosticsPath, sha256: literalDigest(diagnostics) } };
  characters[0]!.with_idle_refused = { wind: evidence };
  return { ...f, options, characters, set, evidence };
}

function findings(f: ReturnType<typeof offOptions>) {
  return composeWindOptionFindings(f.set, clips, optionPath, { dir: f.root, project: f.project });
}

test.each([
  { diagnostics: noPair, scale: 1 },
  { diagnostics: scaleRefusal(), scale: 1.5 },
])('accepts the bound Parts refusal for an all-off set at scale $scale', args => {
  expect(findings(offOptions(args))).toEqual([]);
});

test.each([
  { label: 'wrong scene spec', sceneSpec: 'other/1' },
  { label: 'clip was never on', play: false as const },
  { label: 'Parts found a pair', diagnostics: durationRefusal('Smallest exact counts: idle 3, clip 2 (12 s)') },
  { label: 'another clip failed', diagnostics: durationRefusal('No pair within 10,000 copies', 'scene.characters[0].with_idle["gust"]') },
  { label: 'scale is already one', diagnostics: scaleRefusal() },
  { label: 'a different scale failure', diagnostics: scaleRefusal('scene.characters[0].tracks'), scale: 1.5 },
  { label: 'an unrelated Parts refusal', diagnostics: `[compose]   FAIL  SCENE_CAMERA_TRACK: ${clipField} — No pair within 10,000 copies\n` },
])('COMPOSE_WIND_DEFAULTED refuses evidence when $label', args => {
  expect(findings(offOptions(args))).toContainEqual(expect.objectContaining({ code: 'COMPOSE_WIND_DEFAULTED' }));
});

test.each(['scene', 'compose'] as const)('COMPOSE_WIND_DEFAULTED refuses altered %s bytes', key => {
  const f = offOptions();
  writeFileSync(join(f.root, f.evidence[key].path), 'changed bytes');
  expect(findings(f)).toContainEqual(expect.objectContaining({ code: 'COMPOSE_WIND_DEFAULTED' }));
});

test('COMPOSE_WIND_DEFAULTED requires evidence for the current rig only when all options are off', () => {
  const f = offOptions();
  const changed = f.write(modelPath, { ...f.read(modelPath), synthetic_revision: 2 });
  const model = arr(obj(obj(f.project.current).rig).files).map(obj).find(file => file.path === modelPath)!;
  model.sha256 = changed.sha256;
  expect(findings(f)).toContainEqual(expect.objectContaining({ code: 'COMPOSE_WIND_DEFAULTED' }));
  delete f.characters[0]!.with_idle_refused;
  expect(findings(f)).toContainEqual(expect.objectContaining({ code: 'COMPOSE_WIND_DEFAULTED' }));
  f.characters[1]!.with_idle = { wind: 1 };
  expect(findings(f)).toEqual([]);
});

test('a tiling option must state the exact take length in seconds', () => {
  const f = offOptions();
  delete f.characters[0]!.with_idle_refused;
  f.characters[0]!.with_idle = { wind: 2 };
  f.characters[0]!.idle_repeats = 3;
  obj(obj(f.options[0]!.fragment).compose).idle = { duration: 12 };
  f.options[0]!.reason = 'The take lasts 112 seconds.';
  expect(findings(f)).toContainEqual(expect.objectContaining({ code: 'COMPOSE_VALUE_INVALID' }));
  f.options[0]!.reason = '한 바퀴가 12초예요.';
  expect(findings(f)).toEqual([]);
});

test('interview-options refuses a wrong tiling reason without rewriting the record', () => {
  const f = candidateFixture();
  f.save();
  const set = f.read(optionPath);
  set.id = 'wind-reason';
  const option = obj(arr(obj(arr(set.asks)[0]).options)[0]);
  const compose = obj(obj(option.fragment).compose);
  Object.assign(obj(compose.character), { with_idle: { wind: 2 }, idle_repeats: 3 });
  compose.idle = { duration: 12 };
  option.reason = 'The take lasts 112 seconds.';
  const path = 'evidence/interview/wind-reason.json';
  f.write(path, set);
  const before = readFileSync(join(f.root, 'project.json'));
  const register = () => interviewOptionsCommand(['post_composition', f.root, '--file', path], CANDIDATE_NOW);
  expect(register).toThrow(expect.objectContaining({ code: 'COMPOSE_VALUE_INVALID' }));
  expect(readFileSync(join(f.root, 'project.json'))).toEqual(before);
  option.reason = 'The take lasts 12 seconds.';
  f.write(path, set);
  expect(JSON.parse(register()).path).toBe(path);
});

test('candidate wind evidence retains exact scene and stdout bytes and reuses the binding', () => {
  const f = candidateFixture();
  obj(obj(obj(f.options[0]!.fragment).compose).character).with_idle = { wind: 1 };
  f.save();
  const { options } = resolveCandidateSet(f.root, f.project, CANDIDATE_QUESTION, CANDIDATE_SET, CANDIDATE_NOW);
  const snapshots = new Map<string, Buffer>();
  const sourcePath = 'scratch/candidates/wind-attempt/preview.scene.json';
  const attempt = prepareCandidateScene(f.root, f.project, options[0]!, sourcePath, snapshots);
  const scene = readCandidateWindAttempt(f.root, attempt, snapshots)!;
  const stdout = Buffer.from(noPair);
  expect(scene).toEqual(readFileSync(join(f.root, sourcePath)));
  const binding = retainWindRefusal(f.root, attempt.modelSha256, attempt.source, scene, stdout);
  expect(binding.scene.path).toBe(`evidence/wind/${attempt.modelSha256}/${attempt.source.sha256}/${sourcePath}.scene.json`);
  expect(readFileSync(join(f.root, binding.scene.path)).equals(scene)).toBe(true);
  expect(readFileSync(join(f.root, binding.compose.path))).toEqual(stdout);
  expect(retainWindRefusal(f.root, attempt.modelSha256, attempt.source, scene, stdout)).toEqual(binding);
  expect(() => retainWindRefusal(f.root, attempt.modelSha256, attempt.source, scene, Buffer.from('different stdout'))).toThrow();
  expect(readFileSync(join(f.root, binding.compose.path))).toEqual(stdout);
});
