import { expect, test } from 'bun:test';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { readCandidateWindAttempt, retainWindRefusal } from '../src/candidate-wind-refusal.ts';
import { composeCandidate, prepareCandidateScene, resolveCandidateSet } from '../src/candidate.ts';
import { collectItems, type Ctx } from '../src/check.ts';
import { checkChoices, currentRigOptionContext, postCompositionWindFindings } from '../src/choices.ts';
import { COMPOSE_WIND_SINCE, composeWindDeclaration, composeWindEnforced, composeWindOptionFindings, readComposeWind, undeclaredComposeWind } from '../src/compose-wind.ts';
import { treeFiles, outputSetHash } from '../src/current.ts';
import { jobRuntimeExecArgv } from '../src/job-writer.ts';
import { nextCommand } from '../src/next.ts';
import type { JsonObject } from '../src/templates.ts';
import { CANDIDATE_NOW, CANDIDATE_QUESTION, CANDIDATE_SET, candidateFixture, literalDigest } from './candidate-fixture.ts';
import { interviewOptionsCommand } from '../src/choice-writers.ts';
import { arr, obj } from './fixtures.ts';
import { gitEnv, run, tempDir } from './helpers.ts';
import { interruptWriterCommit } from './history-recovery-fixture.ts';

const clips = [{ name: 'wind', duration: 6, constraints: ['body_wind'] }];
const optionPath = 'evidence/interview/post_composition.json';
const motionPath = 'outputs/rig/motion.json';
const boundary = Date.parse(COMPOSE_WIND_SINCE);

function rebindRigInventory(f: ReturnType<typeof candidateFixture>): void {
  const rig = obj(obj(f.project.current).rig);
  const files = treeFiles(f.root, 'outputs/rig');
  rig.files = files;
  rig.files_sha256 = outputSetHash(files);
  f.project.signoffs = arr(f.project.signoffs).filter(row => obj(row).stage !== 'rig-review');
}

function replaceBoundMotion(f: ReturnType<typeof candidateFixture>, motion: JsonObject): void {
  f.write(motionPath, motion);
  rebindRigInventory(f);
}

function addWindClip(f: ReturnType<typeof candidateFixture>): void {
  const motion = f.read(motionPath);
  obj(motion.animations).wind = { duration: 6, tracks: [{ physics: 'body_wind', property: 'wind', keys: [{ t: 0, v: 0 }] }] };
  replaceBoundMotion(f, motion);
}

function compositionCheck(f: ReturnType<typeof candidateFixture>): Ctx {
  const project = f.project;
  const items = collectItems(project, { collection: null }).filter(item => item.id === CANDIDATE_QUESTION);
  return { dir: f.root, project, refusals: [], warnings: [], items,
    stage: 'accepted', effectiveStage: 'accepted', signoffs: [], steps: [], collection: null, predatesPartsReview: null };
}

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
  const raw = readFileSync(join(root, motionPath));
  let seen: unknown;
  const producer = (motion: unknown) => { seen = motion; return clips; };
  expect(readComposeWind(root, project, producer)).toEqual(clips);
  expect(seen).toEqual(JSON.parse(raw.toString()));
  writeFileSync(join(root, motionPath), Buffer.concat([raw, Buffer.from(' ')]));
  seen = undefined;
  expect(readComposeWind(root, project, producer)).toBeUndefined();
  expect(seen).toBeUndefined();
});

test('legacy omission is dated and a new declared choice resolves the missing clip', () => {
  expect(composeWindEnforced(boundary - 1)).toBe(false);
  expect(composeWindEnforced(boundary)).toBe(true);
  expect(undeclaredComposeWind(declaration(), clips)).toEqual(['wind']);
  expect(undeclaredComposeWind(declaration({ wind: false }), clips)).toEqual([]);
});

test('an accepted pre-cutoff take with an undeclared clip warns with rebuild commands', () => {
  const f = candidateFixture();
  Object.assign(f.project, f.read('project.json'));
  addWindClip(f);
  const current = obj(f.project.current);
  const before = new Date(boundary - 1).toISOString();
  obj(current.rig).at = before;
  obj(current.direction).at = before;
  const composition = arr(obj(obj(f.project.interview).post).items).map(obj).find(item => item.id === CANDIDATE_QUESTION)!;
  composition.guide = null;
  const ctx = compositionCheck(f);
  checkChoices(ctx);
  expect(ctx.refusals).toEqual([]);
  expect(ctx.warnings).toContainEqual(expect.objectContaining({
    code: 'DIRECTION_PHYSICS_CLIP_UNDECLARED',
    message: expect.stringContaining('physics-only clips ["wind"]'),
  }));
  f.write('project.json', f.project);
  const { stdout } = nextCommand([f.root], CANDIDATE_NOW);
  expect(stdout).toContain('WARN [DIRECTION_PHYSICS_CLIP_UNDECLARED]');
  expect(stdout).not.toContain('post_composition: Parts physics-only clips:');
  expect(stdout).toContain("rig-parts compose --scene '<Parts-scene.json>' --out '<fresh-output>'");
  expect(stdout).toContain('SCENE_WITH_IDLE_DURATION');
  expect(stdout).toContain('value.compose.character.with_idle.<clip>, character.idle_repeats, repeats.idle and idle.duration');
  expect(stdout).toContain('rig-create interview-options post_composition');
});

test('next names the Parts clip and the normal compose CLI gives exact tiling advice for the intended scene', () => {
  const f = candidateFixture();
  addWindClip(f);
  f.write('project.json', f.project);
  const build = 'derived/compose-character';
  rmSync(join(f.root, build), { recursive: true });
  const { stdout } = nextCommand([f.root], CANDIDATE_NOW);
  expect(stdout).toContain('Parts physics-only clips: "wind" (6 s, constraints ["body_wind"])');
  expect(stdout).toContain('physicsOnlyClips from @rig-c/parts/physics-clips');
  expect(stdout).toContain('scene.animations.idle.duration set to the source idle period');
  expect(stdout).toContain('SCENE_WITH_IDLE_DURATION');
  const json = JSON.parse(nextCommand([f.root, '--json'], CANDIDATE_NOW).stdout);
  expect(json.post_composition_physics_clips).toEqual([{ ...clips[0], constraint_count: 1 }]);
  const [stage, compose] = (json.post_composition_physics_guidance as string).split('\n').map(line => line.trim())
    .filter(line => line.startsWith('rig-'));
  expect(stage).toBe("rig-create scene stage-compose --compose-scene '<Parts-scene.json>'");
  expect(compose).toBe("rig-parts compose --scene '<Parts-scene.json>' --out '<fresh-output>'");

  const scenePath = 'specs/direction/compose-wind-draft.json';
  const scene = f.read('specs/direction/compose-scene.json');
  obj(arr(scene.characters)[0]).with_idle = { wind: 1 };
  expect(existsSync(join(f.root, scenePath))).toBe(false);
  f.write(scenePath, scene);
  const project = readFileSync(join(f.root, 'project.json'));
  const create = join(import.meta.dir, 'cli-at.ts');
  const stageArgs = stage!.replace("'<Parts-scene.json>'", scenePath).split(' ').slice(1);
  const staged = run([process.execPath, ...jobRuntimeExecArgv(), create, new Date(CANDIDATE_NOW).toISOString(), ...stageArgs], f.root, gitEnv());
  expect(staged.code, staged.stdout + staged.stderr).toBe(0);
  expect(readFileSync(join(f.root, build, 'rig/motion.json'))).toEqual(readFileSync(join(f.root, motionPath)));
  expect(readFileSync(join(f.root, 'project.json'))).toEqual(project);
  const partsCli = join(import.meta.dir, '../node_modules/@rig-c/parts/cli.ts');
  const trial = (source: string, out: string) => {
    const args = compose!.replace("'<Parts-scene.json>'", source).replace("'<fresh-output>'", out).split(' ').slice(1);
    return Bun.spawnSync([process.execPath, partsCli, ...args], { cwd: f.root, stdout: 'pipe', stderr: 'pipe' });
  };
  const first = trial(scenePath, 'outputs/wind-draft');
  expect(first.exitCode).toBe(1);
  expect(first.stdout.toString()).toContain('SCENE_WITH_IDLE_DURATION: scene.characters[0].with_idle["wind"]');
  expect(first.stdout.toString()).toContain('Write idle_repeats: 3, with_idle.wind: 2, scene.repeats.idle: 3, and scene.animations.idle.duration: 12');

  const noSceneIdle = 'specs/direction/compose-wind-no-scene-idle.json';
  delete scene.animations;
  f.write(noSceneIdle, scene);
  const partial = trial(noSceneIdle, 'outputs/wind-no-scene-idle');
  expect(partial.exitCode).toBe(1);
  expect(partial.stdout.toString()).toContain('SCENE_WITH_IDLE_DURATION: scene.characters[0].with_idle["wind"]');
  expect(partial.stdout.toString()).toContain('Write idle_repeats: 3 and with_idle.wind: 2 (12 s). Cannot name a scene.repeats count');
});

test('a pick on the cutoff refuses an undeclared clip even when the option set predates the cutoff', () => {
  const f = candidateFixture();
  addWindClip(f);
  const before = new Date(boundary - 1).toISOString();
  const current = obj(f.project.current);
  obj(current.rig).at = before;
  const set = f.read(optionPath);
  set.drafted_at = before;
  set.context = currentRigOptionContext(f.project, boundary - 1, f.root);
  const retained = arr(obj(obj(f.read('project.json').interview).post).items).map(obj).find(row => row.id === CANDIDATE_QUESTION)!;
  const item = arr(obj(obj(f.project.interview).post).items).map(obj).find(row => row.id === CANDIDATE_QUESTION)!;
  const answer = obj(retained.guide);
  obj(answer.choice).set = f.write(optionPath, set);
  answer.at = new Date(boundary).toISOString();
  current.direction = { at: answer.at };
  item.guide = answer;
  const ctx = compositionCheck(f);
  checkChoices(ctx);
  // The stored pick keeps the retained registration time, which is after the moved answer time (#1487).
  expect(ctx.refusals).toEqual([
    expect.objectContaining({ code: 'POST_COMPOSITION_PICK_CHRONOLOGY', path: `interview.post.items[${CANDIDATE_QUESTION}].guide.choice.registered_at` }),
    expect.objectContaining({ code: 'COMPOSE_WIND_DECLARATION', path: expect.stringContaining('.guide.value.') }),
  ]);
  expect(ctx.warnings).toContainEqual(expect.objectContaining({ code: 'COMPOSE_WIND_DECLARATION', path: expect.stringContaining('.options[') }));
});

test('bound motion with no physics clips permits options without a wind declaration', () => {
  const f = candidateFixture();
  expect(readComposeWind(f.root, f.project)).toEqual([]);
  expect(postCompositionWindFindings(f.root, f.project, f.read(optionPath), optionPath, boundary)).toEqual([]);
});

test('a rig inventory without motion is grandfathered for retained sets and stale for fresh sets', () => {
  const f = candidateFixture();
  rmSync(join(f.root, motionPath));
  rebindRigInventory(f);
  const set = f.read(optionPath);
  set.drafted_at = new Date(CANDIDATE_NOW).toISOString();
  set.context = currentRigOptionContext(f.project, CANDIDATE_NOW, f.root);
  expect(readComposeWind(f.root, f.project)).toBeUndefined();
  expect(postCompositionWindFindings(f.root, f.project, set, optionPath, boundary - 1)).toEqual([]);
  expect(postCompositionWindFindings(f.root, f.project, set, optionPath, boundary)).toEqual([
    expect.objectContaining({ code: 'INTERVIEW_OPTIONS_STALE', path: optionPath }),
  ]);
});

test('a bad bound motion becomes INTERVIEW_OPTIONS_STALE with the Parts diagnostic', () => {
  const f = candidateFixture();
  replaceBoundMotion(f, { spec: 'rigc-motion/1', animations: { idle: { duration: 1 } } });
  const set = f.read(optionPath);
  set.drafted_at = new Date(CANDIDATE_NOW).toISOString();
  set.context = currentRigOptionContext(f.project, CANDIDATE_NOW, f.root);
  expect(readComposeWind(f.root, f.project)).toBeUndefined();
  expect(postCompositionWindFindings(f.root, f.project, set, optionPath)).toEqual([expect.objectContaining({
    code: 'INTERVIEW_OPTIONS_STALE', path: optionPath,
    message: expect.stringMatching(/outputs\/rig\/motion\.json: PHYSICS_CLIPS_MOTION: motion\.animations\["idle"\]/),
  })]);
});

const clipField = 'scene.characters[0].with_idle["wind"]';
const scaleField = 'scene.characters[0].with_idle';
const durationRefusal = (detail: string, field = clipField) => `[compose]   FAIL  SCENE_WITH_IDLE_DURATION: ${field} — ${detail}\n`;
const scaleRefusal = (field = scaleField) => `[compose]   FAIL  SCENE_SCALE_EXACT: ${field} — use scale 1\n`;
const noPair = durationRefusal('No pair within 10,000 copies');
const modelPath = 'outputs/rig/check/build/skeleton.model.json';

function structuredRefusal(scene: JsonObject, finding: JsonObject): JsonObject {
  return { spec: 'rig-compose-refusal/1', parts_version: '2.76.0', scene, stage: 'compose', count: 1, findings: [finding] };
}

const durationData = { idle_period: 4, clip_period: 6, search: { limit: 10000, result: { none: 'limit' } } };
function durationFinding(data: JsonObject = durationData, object = clipField): JsonObject {
  return { code: 'SCENE_WITH_IDLE_DURATION', object, detail: 'Producer prose may change.', data };
}

function offOptions({ sceneSpec = 'spine-parts-scene/1', play: count = 1 as number | false, scale = 1, diagnostics = noPair, report }: { sceneSpec?: string; play?: number | false; scale?: number; diagnostics?: string; report?: (source: JsonObject) => JsonObject } = {}) {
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
  const diagnosticsPath = report ? `${base}.compose-refusal.json` : `${base}.compose.txt`;
  const bytes = report ? JSON.stringify(report({ path: 'scratch/candidates/preview.scene.json', sha256: literalDigest(sceneBytes) })) : diagnostics;
  mkdirSync(dirname(join(f.root, scenePath)), { recursive: true });
  writeFileSync(join(f.root, scenePath), sceneBytes);
  writeFileSync(join(f.root, diagnosticsPath), bytes);
  const evidence = { scene: { path: scenePath, sha256: literalDigest(sceneBytes) },
    compose: { path: diagnosticsPath, sha256: literalDigest(bytes) } };
  characters[0]!.with_idle_refused = { wind: evidence };
  return { ...f, options, characters, set, evidence };
}

function findings(f: ReturnType<typeof offOptions>) {
  return composeWindOptionFindings(f.set, clips, optionPath, { dir: f.root, project: f.project });
}

test('#1367 history baseline recovers both wind refusal files in a fresh clone', () => {
  const f = offOptions();
  addWindClip(f);
  f.save();
  const env = gitEnv({ name: 'Synthetic Test', email: 'synthetic@example.invalid' });
  const git = (...args: string[]) => {
    const result = run(['git', ...args], f.root, env);
    expect(result.code, result.stderr).toBe(0);
    return result.stdout.trim();
  };
  git('init', '-q');
  git('add', 'project.json');
  git('commit', '-qm', 'Seed synthetic project');
  const before = git('rev-parse', 'HEAD');
  const path = 'evidence/interview/wind-recovery.json';
  f.set.id = 'wind-recovery';
  f.set.drafted_at = new Date(CANDIDATE_NOW).toISOString();
  f.set.context = currentRigOptionContext(f.project, CANDIDATE_NOW, f.root);
  f.write(path, f.set);
  const cli = [process.execPath, ...jobRuntimeExecArgv(), join(import.meta.dir, 'cli-at.ts'), new Date(CANDIDATE_NOW).toISOString()];
  interruptWriterCommit(f.root, env, 'interview-options', [...cli, 'interview-options', 'post_composition', f.root, '--file', path]);
  expect(git('rev-parse', 'HEAD')).toBe(before);
  const baseline = run([...cli, 'history', 'baseline', f.root, '--by', 'synthetic-operator'], f.root, env);
  expect(baseline.code, baseline.stderr).toBe(0);
  const clone = join(tempDir(), 'clone');
  git('clone', '-q', f.root, clone);
  expect(readFileSync(join(clone, path))).toEqual(readFileSync(join(f.root, path)));
  const bindings = Object.values(f.evidence);
  expect(bindings.filter(binding => !existsSync(join(clone, binding.path))).map(binding => binding.path)).toEqual([]);
  for (const binding of bindings) expect(literalDigest(readFileSync(join(clone, binding.path)))).toBe(binding.sha256);
  const history = run([...cli, 'history', clone, '--json'], clone, env);
  expect(history.code, history.stderr).toBe(0);
  expect(JSON.parse(history.stdout)[0]).toMatchObject({
    command: 'history baseline',
    attribution: 'unverified',
    files: expect.arrayContaining([path, 'project.json', ...bindings.map(binding => binding.path)]),
  });
});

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

test('a structured refusal authorizes wind off using the exact finding, regardless of prose', () => {
  const duration = offOptions({ report: source => structuredRefusal(source, durationFinding()) });
  expect(findings(duration)).toEqual([]);
  const scale = offOptions({ scale: 1.5, report: source => structuredRefusal(source,
    { code: 'SCENE_SCALE_EXACT', object: scaleField, detail: '', data: null }) });
  expect(findings(scale)).toEqual([]);
});

test.each([
  ['wrong report spec', { spec: 'rig-compose-refusal/2' }],
  ['wrong scene hash', { scene: { path: 'scratch/candidates/preview.scene.json', sha256: '0'.repeat(64) } }],
  ['wrong scene path', { scene: { path: 'other.json' } }],
  ['wrong stage', { stage: 'check' }],
  ['unknown stage', { stage: 'other' }],
  ['incomplete finding count', { count: 2 }],
  ['wrong clip', { findings: [durationFinding(durationData, 'scene.characters[0].with_idle["gust"]')] }],
  ['unknown code with familiar prose', { findings: [{ code: 'FUTURE_REFUSAL', object: clipField, detail: noPair, data: null }] }],
  ['missing data with familiar prose', { findings: [{ ...durationFinding(), detail: noPair, data: null }] }],
  ['a found pair', { findings: [durationFinding({ ...durationData, search: { limit: 10000, result: { found: { idle_repeats: 3, with_idle: 2 } } } })] }],
  ['a non-finite search', { findings: [durationFinding({ ...durationData, search: { limit: 10000, result: { none: 'non_finite' } } })] }],
  ['a different limit', { findings: [durationFinding({ ...durationData, search: { limit: 10, result: { none: 'limit' } } })] }],
] as const)('COMPOSE_WIND_DEFAULTED refuses structured evidence with %s', (_label, patch) => {
  const f = offOptions({ report: source => ({
    ...structuredRefusal(source, durationFinding()), ...patch,
    ...('scene' in patch ? { scene: { ...source, ...patch.scene } } : {}),
  }) as JsonObject });
  expect(findings(f)).toContainEqual(expect.objectContaining({ code: 'COMPOSE_WIND_DEFAULTED' }));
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
  addWindClip(f);
  f.save();
  const set = f.read(optionPath);
  set.id = 'wind-reason';
  set.drafted_at = new Date(CANDIDATE_NOW).toISOString();
  set.context = currentRigOptionContext(f.project, CANDIDATE_NOW, f.root);
  const [option, alternative] = arr(obj(arr(set.asks)[0]).options).map(obj);
  obj(obj(obj(alternative!.fragment).compose).character).with_idle = { wind: false };
  const compose = obj(obj(option!.fragment).compose);
  Object.assign(obj(compose.character), { with_idle: { wind: 2 }, idle_repeats: 3 });
  compose.idle = { duration: 12 };
  option!.reason = 'The take lasts 112 seconds.';
  const path = 'evidence/interview/wind-reason.json';
  f.write(path, set);
  const before = readFileSync(join(f.root, 'project.json'));
  const register = () => interviewOptionsCommand(['post_composition', f.root, '--file', path], CANDIDATE_NOW);
  expect(register).toThrow(expect.objectContaining({ code: 'COMPOSE_VALUE_INVALID' }));
  expect(readFileSync(join(f.root, 'project.json'))).toEqual(before);
  option!.reason = 'The take lasts 12 seconds.';
  f.write(path, set);
  expect(JSON.parse(register()).path).toBe(path);
});

test('candidate wind evidence retains exact scene and report bytes and reuses the binding', () => {
  const f = candidateFixture();
  obj(obj(obj(f.options[0]!.fragment).compose).character).with_idle = { wind: 1 };
  f.save();
  const { options } = resolveCandidateSet(f.root, f.project, CANDIDATE_QUESTION, CANDIDATE_SET, CANDIDATE_NOW);
  const snapshots = new Map<string, Buffer>();
  const sourcePath = 'scratch/candidates/wind-attempt/preview.scene.json';
  const attempt = prepareCandidateScene(f.root, f.project, options[0]!, sourcePath, snapshots);
  const scene = readCandidateWindAttempt(f.root, attempt, snapshots)!;
  const report = Buffer.from(JSON.stringify(structuredRefusal(attempt.source, durationFinding())) + '\n');
  expect(scene).toEqual(readFileSync(join(f.root, sourcePath)));
  const binding = retainWindRefusal(f.root, attempt.modelSha256, attempt.source, scene, report);
  expect(binding.scene.path).toBe(`evidence/wind/${attempt.modelSha256}/${attempt.source.sha256}/${sourcePath}.scene.json`);
  expect(binding.compose.path).toBe(`evidence/wind/${attempt.modelSha256}/${attempt.source.sha256}/${sourcePath}.compose-refusal.json`);
  expect(readFileSync(join(f.root, binding.scene.path)).equals(scene)).toBe(true);
  expect(readFileSync(join(f.root, binding.compose.path))).toEqual(report);
  expect(retainWindRefusal(f.root, attempt.modelSha256, attempt.source, scene, report)).toEqual(binding);
  expect(() => retainWindRefusal(f.root, attempt.modelSha256, attempt.source, scene, Buffer.from('different report'))).toThrow();
  expect(readFileSync(join(f.root, binding.compose.path))).toEqual(report);
});


test('#1268 candidate retains the actual Parts scale refusal bound to the attempted scene', async () => {
  const f = candidateFixture();
  addWindClip(f);
  const character = obj(obj(obj(f.options[0]!.fragment).compose).character);
  character.with_idle = { wind: 1 };
  character.scale = 1.5;
  f.save();
  const set = f.read(optionPath);
  set.context = currentRigOptionContext(f.project, CANDIDATE_NOW, f.root);
  const post = obj(obj(f.project.interview).post);
  const item = arr(post.items).map(obj).find(row => row.id === CANDIDATE_QUESTION)!;
  item.pending_options = f.write(optionPath, set);
  f.write('project.json', f.project);
  const { options } = resolveCandidateSet(f.root, f.project, CANDIDATE_QUESTION, CANDIDATE_SET, CANDIDATE_NOW);
  const snapshots = new Map<string, Buffer>();
  const row = 'scratch/candidates/scale-refusal';
  const from = `${row}/compose`;
  const scenePath = `${row}/preview.scene.json`;
  const attempt = prepareCandidateScene(f.root, f.project, options[0]!, scenePath, snapshots);
  const before = readFileSync(join(f.root, 'project.json'));
  await expect(composeCandidate(f.root, f.project, from, attempt, snapshots))
    .rejects.toMatchObject({ code: 'DIRECTION_COMPOSE_GREEN' });
  const report = readFileSync(join(f.root, from, 'compose-refusal.json'));
  const retained = `evidence/wind/${attempt.modelSha256}/${attempt.source.sha256}/${scenePath}`;
  expect(f.read(`${retained}.compose-refusal.json`)).toMatchObject({
    spec: 'rig-compose-refusal/1', stage: 'compose', scene: attempt.source,
    findings: expect.arrayContaining([expect.objectContaining({ code: 'SCENE_SCALE_EXACT', object: scaleField })]),
  });
  expect(readFileSync(join(f.root, `${retained}.compose-refusal.json`))).toEqual(report);
  expect(literalDigest(readFileSync(join(f.root, `${retained}.scene.json`)))).toBe(attempt.source.sha256);
  expect(readFileSync(join(f.root, 'project.json'))).toEqual(before);
});
