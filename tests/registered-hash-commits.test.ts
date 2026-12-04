import { expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { delimiter, dirname, join, resolve } from 'node:path';
import { EXAMPLE_ANCHOR, EXAMPLE_SOURCE_DATE_EPOCH } from '../scripts/example-time.ts';
import { generateExampleCurrentLive } from '../scripts/generate-example-current.ts';
import { checkProject, collectItems } from '../src/check.ts';
import { OPTIONS_SPEC, optionContext, sha256 } from '../src/choices.ts';
import { isRunRecordFile } from '../src/current.ts';
import { CURRENT_DIRECTION_PATH } from '../src/current-direction.ts';
import { MOTION_SEAMS_REQUEST_SPEC } from '../src/direction-motion-seams.ts';
import { CURRENT_PARTS_LEDGER_SINCE } from '../src/fix-ledger.ts';
import { GITIGNORE } from '../src/init.ts';
import { PARTS_CHECK_SPEC } from '../src/parts-check.ts';
import { jobRuntimeExecArgv } from '../src/job-writer.ts';
import { runningCreateVersion } from '../src/pins.ts';
import { CURRENT_SCENE_PATH } from '../src/scene.ts';
import { readTemplate, TEMPLATES_DIR, type JsonObject } from '../src/templates.ts';
import { TEST_NOW } from './clock.ts';
import { syntheticLedgerReport } from './fix-ledger-report-fixture.ts';
import { arr, fixture, obj } from './fixtures.ts';
import { gitEnv, run, tempDir, treeDigest, type Run } from './helpers.ts';
import { assertInterruptedGitCommit, RECORD_INTERRUPTED_GIT_TRACE } from './interrupted-git-commit.ts';
import { stageDraftRigOut } from './rig-producer-fixture.ts';

const load = createRequire(import.meta.url);
const { newRaster } = load('@rig-c/parts/src/raster/types.ts') as typeof import('../node_modules/@rig-c/parts/src/raster/types.ts');
const { encodePngBytes } = load('@rig-c/parts/src/raster/png.ts') as typeof import('../node_modules/@rig-c/parts/src/raster/png.ts');
const { MATTE_GRAPH_ID, MATTE_MODEL, MATTE_NODE, matteGraph, matteGraphHash, matteParams, publishMatte } =
  load('@rig-c/parts/src/matte.ts') as typeof import('../node_modules/@rig-c/parts/src/matte.ts');

const PROJECT = 'project.json';
const UNRELATED = 'unrelated.txt';
const CLOCKED_CLI = join(import.meta.dir, 'cli-at.ts');
const OPERATOR = 'synthetic-operator';

type Repo = { dir: string; env: Record<string, string> };
type HistoryEntry = { sha: string; subject: string; command?: string; attribution?: string; operator?: string; files?: string[] };

function success(result: Run): string {
  expect({ code: result.code, stderr: result.code === 0 ? '' : result.stderr }).toEqual({ code: 0, stderr: '' });
  return result.stdout;
}

function git(repo: Repo, ...args: string[]): string {
  return success(run(['git', '--literal-pathspecs', ...args], repo.dir, repo.env));
}

function cliArgv(atMs: number, ...args: string[]): string[] {
  return [process.execPath, ...jobRuntimeExecArgv(), CLOCKED_CLI, new Date(atMs).toISOString(), ...args];
}

function cli(repo: Repo, atMs: number, ...args: string[]): Run {
  return run(cliArgv(atMs, ...args), repo.dir, repo.env);
}

function bytes({ dir }: Repo, path: string): Buffer {
  return readFileSync(join(dir, path));
}

function json(repo: Repo, path: string): JsonObject {
  return JSON.parse(bytes(repo, path).toString('utf8')) as JsonObject;
}

function put({ dir }: Repo, path: string, content: string | Buffer): void {
  mkdirSync(dirname(join(dir, path)), { recursive: true });
  writeFileSync(join(dir, path), content);
}

function putJson(repo: Repo, path: string, value: JsonObject): void {
  put(repo, path, `${JSON.stringify(value, null, 2)}\n`);
}

function head(repo: Repo): string {
  return git(repo, 'rev-parse', 'HEAD').trim();
}

function committedPaths(repo: Repo, rev = 'HEAD'): string[] {
  return git(repo, 'show', '--format=', '--name-only', '--no-renames', '-z', rev).split('\0').filter(Boolean).sort();
}

function historyEntries(repo: Repo, atMs = TEST_NOW): HistoryEntry[] {
  return JSON.parse(success(cli(repo, atMs, 'history', repo.dir, '--json'))) as HistoryEntry[];
}

function commitFault(repo: Repo, writer: string, killMarker?: string): Repo {
  const bin = tempDir();
  const actualGit = Bun.which('git');
  if (!actualGit) throw new Error('fixture needs Git');
  writeFileSync(join(bin, 'git'), `#!/bin/sh
commit=false
only=false
writer=false
for arg do
  case "$arg" in
    commit) commit=true ;;
    --only) only=true ;;
    *"writer: rig-create $RIG_TEST_WRITER"*) writer=true ;;
  esac
done
if "$commit" && "$only" && "$writer"; then
  if [ -n "$RIG_TEST_KILL_MARKER" ]; then
    test "$PPID" = "$RIG_TEST_WRITER_PID" || exit 71
    ${RECORD_INTERRUPTED_GIT_TRACE}
    printf '%s\\n' "$PPID" > "$RIG_TEST_KILL_MARKER" || exit 72
    kill -KILL "$PPID" || exit 73
    exit 74
  fi
  printf '%s\\n' 'fatal: synthetic scoped commit failure' >&2
  exit 128
fi
exec "$RIG_TEST_REAL_GIT" "$@"
`, { mode: 0o755 });
  return {
    dir: repo.dir,
    env: {
      ...repo.env,
      PATH: `${bin}${delimiter}${repo.env.PATH}`,
      RIG_TEST_REAL_GIT: actualGit,
      RIG_TEST_WRITER: writer,
      RIG_TEST_KILL_MARKER: killMarker ?? '',
    },
  };
}

function interruptedCommit(repo: Repo, writer: string, atMs: number, ...args: string[]): void {
  const marker = join(realpathSync(tempDir()), 'killed-writer');
  assertInterruptedGitCommit(commitFault(repo, writer, marker), cliArgv(atMs, ...args), marker);
}

function keyedSceneDoc(zoom = 1.25): JsonObject {
  return {
    spec: 'spine-parts-scene/1',
    canvas: { width: 128, height: 128 },
    plates: [{ name: 'backdrop', image: '../../inputs/background.png', at: [0, 0], opaque_backdrop: true, provenance: 'generated' }],
    characters: [{ id: 'actor', build: '../../derived/compose-character', offset: [0, 0] }],
    order: ['backdrop', 'actor'],
    animations: { idle: { duration: 4, tracks: [] } },
    camera: { tracks: { zoom: [{ t: 0, v: zoom }, { t: 4, v: zoom }] } },
  };
}

function composeFragment(cameraScene?: JsonObject, offsetX = 0): JsonObject {
  return {
    compose: {
      canvas: { width: 128, height: 128 },
      plates: [{ name: 'backdrop', image: 'inputs/background.png', at: [0, 0], opaque_backdrop: true }],
      order: ['backdrop', 'actor'],
      character: { offset: [offsetX, 0] },
      idle_tracks: [],
      ...(cameraScene ? { camera_scene: cameraScene } : {}),
    },
  };
}

function seedPostInterviewRepo(): Repo {
  const dir = fixture(() => {}, 'example-current/project.json');
  const repo: Repo = { dir, env: gitEnv({ name: 'Hash Census', email: 'census@example.test' }) };
  const project = json(repo, PROJECT);
  project.stage = 'post-interview';
  project.advances = arr(project.advances).slice(0, 7);
  project.signoffs = arr(project.signoffs).slice(0, 5);
  for (const item of arr(obj(obj(project.interview).post).items).map(obj)) {
    if (item.id === 'post_composition') item.guide = null;
  }
  delete obj(project.current).direction;
  obj(project.plan).steps = arr(obj(project.plan).steps).filter(row => obj(row).phase === 'rig');
  put(repo, '.gitignore', GITIGNORE);
  putJson(repo, PROJECT, project);
  put(repo, UNRELATED, 'initial\n');
  git(repo, 'init', '-q');
  git(repo, 'config', '--local', 'user.name', 'Hash Census');
  git(repo, 'config', '--local', 'user.email', 'census@example.test');
  git(repo, 'add', '--', '.');
  git(repo, 'rm', '-f', '--cached', '--', 'specs/direction/compose-scene.json', 'specs/direction/scene.json', 'specs/direction/direction.json');
  git(repo, 'commit', '-qm', 'Seed post-interview project');
  return repo;
}

test('#1180 interview-options commits registered camera_scene files, refuses ignored/staged paths, and baseline recovers pending and answered sets', () => {
  const repo = seedPostInterviewRepo();
  let t = EXAMPLE_ANCHOR + 60 * 60_000;
  const camA = 'specs/direction/cam-a.scene.json';
  const camB = 'specs/direction/cam-b.scene.json';
  const unreferencedSpec = 'specs/direction/unrelated.scene.json';
  const setPath = 'evidence/interview/post-cam-001.json';
  putJson(repo, camA, keyedSceneDoc(1.2));
  putJson(repo, camB, keyedSceneDoc(1.35));
  putJson(repo, unreferencedSpec, keyedSceneDoc(1.5));
  put(repo, UNRELATED, 'staged unrelated\n');
  git(repo, 'add', '--', UNRELATED);
  put(repo, UNRELATED, 'unstaged unrelated\n');

  const bindingA = { path: camA, sha256: sha256(bytes(repo, camA)) };
  const bindingB = { path: camB, sha256: sha256(bytes(repo, camB)) };
  const makeSet = (id: string, firstScene?: JsonObject, secondScene?: JsonObject): JsonObject => ({
    schema: OPTIONS_SPEC,
    id,
    question: 'post_composition',
    stage: 'post-interview',
    drafted_by: 'agent',
    drafted_at: new Date(t).toISOString(),
    context: optionContext(json(repo, PROJECT), 'post-interview', t, repo.dir),
    assembly: { rule: 'single' },
    asks: [{
      id: 'post_composition',
      prompt: 'Choose the camera composition.',
      options: [
        { id: 'orbit_a', kind: 'value', label: 'Orbit A', effect: 'Gentle zoom.', fragment: composeFragment(firstScene, 0), recommended: true, reason: 'Balanced.' },
        { id: 'orbit_b', kind: 'value', label: 'Orbit B', effect: 'Strong zoom.', fragment: composeFragment(secondScene, 4), recommended: false },
        { id: 'other', kind: 'other', label: 'Other', effect: 'Custom.', recommended: false },
        { id: 'auto', kind: 'auto', label: 'Auto', effect: 'Delegate.', recommended: false },
      ],
    }],
  });

  // 3a: camera_scene under gitignored derived/ or excluded path is refused at writer time with INTERVIEW_CAMERA_SCENE_INVALID.
  const ignoredScene = 'derived/ignored-cam.scene.json';
  putJson(repo, ignoredScene, keyedSceneDoc(1.1));
  const badSetPath = 'evidence/interview/post-cam-ignored.json';
  putJson(repo, badSetPath, makeSet('set-ignored-cam', { path: ignoredScene, sha256: sha256(bytes(repo, ignoredScene)) }));
  const beforeProject = bytes(repo, PROJECT);
  const startHead = head(repo);
  const ignoredRefusal = cli(repo, (t += 1000), 'interview-options', 'post_composition', repo.dir, '--file', badSetPath);
  expect(ignoredRefusal.code).toBe(1);
  expect(ignoredRefusal.stderr).toContain('INTERVIEW_CAMERA_SCENE_INVALID');
  expect(bytes(repo, PROJECT)).toEqual(beforeProject);
  expect(head(repo)).toBe(startHead);

  const excludedScene = 'review-live.json';
  putJson(repo, excludedScene, keyedSceneDoc(1.15));
  putJson(repo, badSetPath, makeSet('set-excluded-cam', { path: excludedScene, sha256: sha256(bytes(repo, excludedScene)) }));
  const excludedRefusal = cli(repo, (t += 1000), 'interview-options', 'post_composition', repo.dir, '--file', badSetPath);
  expect(excludedRefusal.code).toBe(1);
  expect(excludedRefusal.stderr).toContain('INTERVIEW_CAMERA_SCENE_INVALID');
  expect(bytes(repo, PROJECT)).toEqual(beforeProject);

  // Writer-time check only: a stored record already holding an ignored camera_scene path is not newly refused by checkProject.
  const storedProject = json(repo, PROJECT);
  const postItem = arr(obj(obj(storedProject.interview).post).items).map(obj).find(i => i.id === 'post_composition')!;
  postItem.pending_options = { path: badSetPath, sha256: sha256(bytes(repo, badSetPath)) };
  putJson(repo, badSetPath, makeSet('set-ignored-cam', { path: ignoredScene, sha256: sha256(bytes(repo, ignoredScene)) }));
  postItem.pending_options = { path: badSetPath, sha256: sha256(bytes(repo, badSetPath)) };
  expect(checkProject(repo.dir, storedProject, { now: t + 1000 }).refusals.map(f => f.code)).not.toContain('INTERVIEW_CAMERA_SCENE_INVALID');

  // Staged camera_scene refuses with PROJECT_COMMIT_DIRTY before mutating project.json.
  putJson(repo, setPath, makeSet('set-cam-001', bindingA, bindingB));
  git(repo, 'add', '--', camA);
  const stagedRefusal = cli(repo, (t += 1000), 'interview-options', 'post_composition', repo.dir, '--file', setPath);
  expect(stagedRefusal.code).toBe(1);
  expect(stagedRefusal.stderr).toContain('PROJECT_COMMIT_DIRTY');
  expect(bytes(repo, PROJECT)).toEqual(beforeProject);
  git(repo, 'rm', '--cached', '-q', '--', camA);

  // Core: interview-options commits project.json, the option set file, and every registered camera_scene.
  success(cli(repo, (t += 1000), 'interview-options', 'post_composition', repo.dir, '--file', setPath));
  expect(committedPaths(repo)).toEqual([PROJECT, setPath, camA, camB].sort());
  expect(git(repo, 'status', '--porcelain', '--', unreferencedSpec)).toBe(`?? ${unreferencedSpec}\n`);
  expect(git(repo, 'status', '--porcelain', '--', UNRELATED)).toBe(`MM ${UNRELATED}\n`);

  // #1175 + #1180: failed interview-options commit rolls back project.json, and interrupted save recovers camera_scene via baseline.
  const camC = 'specs/direction/cam-c.scene.json';
  const setPath2 = 'evidence/interview/post-cam-002.json';
  putJson(repo, camC, keyedSceneDoc(1.4));
  t += 1000;
  putJson(repo, setPath2, makeSet('set-cam-002', { path: camC, sha256: sha256(bytes(repo, camC)) }));
  const parentBeforeFault = head(repo);
  const preFaultBytes = bytes(repo, PROJECT);
  const faulted = cli(commitFault(repo, 'interview-options'), (t += 1000), 'interview-options', 'post_composition', repo.dir, '--file', setPath2);
  expect(faulted.code).toBe(1);
  expect(faulted.stderr).toMatch(/PROJECT_COMMIT_FAILED:.*synthetic scoped commit failure/);
  expect(bytes(repo, PROJECT)).toEqual(preFaultBytes);
  expect(head(repo)).toBe(parentBeforeFault);

  interruptedCommit(repo, 'interview-options', (t += 1000), 'interview-options', 'post_composition', repo.dir, '--file', setPath2);
  expect(bytes(repo, PROJECT)).not.toEqual(preFaultBytes);
  expect(head(repo)).toBe(parentBeforeFault);

  success(cli(repo, (t += 1000), 'history', 'baseline', repo.dir, '--by', OPERATOR));
  const baselineSha = head(repo);
  expect(baselineSha).not.toBe(parentBeforeFault);
  expect(committedPaths(repo)).toEqual([PROJECT, setPath2, camC].sort());
  expect(historyEntries(repo, t)[0]).toMatchObject({
    sha: baselineSha,
    command: 'history baseline',
    attribution: 'unverified',
    operator: OPERATOR,
    files: [PROJECT, setPath2, camC].sort(),
  });

  // 3c: interview-answer --other-fragment validates camera_scene with the same predicate and commits it (+ baseline recovery).
  put(repo, 'scratch/other-words.txt', 'Use a custom tighter camera orbit.\n');
  put(repo, 'scratch/owner-chat.txt', 'Custom tighter orbit please.\n');
  putJson(repo, 'scratch/bad-other.json', composeFragment({ path: ignoredScene, sha256: sha256(bytes(repo, ignoredScene)) }));
  const preAnswerBytes = bytes(repo, PROJECT);
  const badOther = cli(
    repo, (t += 1000), 'interview-answer', 'post_composition', repo.dir,
    '--set', setPath2, '--sha256', sha256(bytes(repo, setPath2)),
    '--pick', 'post_composition=other', '--other', 'post_composition=scratch/other-words.txt',
    '--other-fragment', 'post_composition=scratch/bad-other.json',
    '--by', 'owner', '--owner-chat', 'scratch/owner-chat.txt', '--said-at', new Date(t).toISOString(), '--relayed-by', OPERATOR,
  );
  expect(badOther.code).toBe(1);
  expect(badOther.stderr).toContain('INTERVIEW_CAMERA_SCENE_INVALID');
  expect(bytes(repo, PROJECT)).toEqual(preAnswerBytes);

  const camOther = 'specs/direction/cam-other.scene.json';
  putJson(repo, camOther, keyedSceneDoc(1.45));
  putJson(repo, 'scratch/good-other.json', composeFragment({ path: camOther, sha256: sha256(bytes(repo, camOther)) }));
  success(cli(
    repo, (t += 1000), 'interview-answer', 'post_composition', repo.dir,
    '--set', setPath2, '--sha256', sha256(bytes(repo, setPath2)),
    '--pick', 'post_composition=other', '--other', 'post_composition=scratch/other-words.txt',
    '--other-fragment', 'post_composition=scratch/good-other.json',
    '--by', 'owner', '--owner-chat', 'scratch/owner-chat.txt', '--said-at', new Date(t).toISOString(), '--relayed-by', OPERATOR,
  ));
  const answerSha = head(repo);
  expect(committedPaths(repo)).toEqual([PROJECT, camOther].sort());
  expect(historyEntries(repo, t).find(e => e.sha === answerSha)).toMatchObject({ sha: answerSha, command: 'interview-answer' });

  // Q2: scene write --compose-scene commits doc.compose.path when trackable and changed, and history scopes scene write to that one path.
  const setPath3 = 'evidence/interview/post-unkeyed.json';
  t += 1000;
  putJson(repo, setPath3, makeSet('set-unkeyed', undefined, undefined));
  success(cli(repo, (t += 1000), 'interview-options', 'post_composition', repo.dir, '--file', setPath3));
  put(repo, 'scratch/pick-unkeyed.txt', 'Keep orbit_a without camera keys.\n');
  success(cli(
    repo, (t += 1000), 'interview-answer', 'post_composition', repo.dir,
    '--set', setPath3, '--sha256', sha256(bytes(repo, setPath3)),
    '--pick', 'post_composition=orbit_a',
    '--by', 'owner', '--owner-chat', 'scratch/pick-unkeyed.txt', '--said-at', new Date(t).toISOString(), '--relayed-by', OPERATOR,
  ));
  const unkeyedScene = 'specs/direction/compose-scene.json';
  const unkeyedDoc = keyedSceneDoc(1);
  delete unkeyedDoc.camera;
  putJson(repo, unkeyedScene, unkeyedDoc);
  success(cli(repo, (t += 1000), 'scene', 'write', repo.dir, '--compose-scene', unkeyedScene));
  const sceneSha = head(repo);
  expect(committedPaths(repo)).toEqual([CURRENT_SCENE_PATH, unkeyedScene].sort());
  expect(historyEntries(repo, t).find(e => e.sha === sceneSha)).toMatchObject({ sha: sceneSha, command: 'scene write' });

  // A forged scene write commit touching a path other than scene.json and the named --compose-scene is rejected by history.
  const rogue = 'specs/direction/rogue.json';
  put(repo, rogue, '{}\n');
  git(repo, 'add', '--', rogue);
  const rogueSha = createHash('sha256').update('{}\n').digest('hex').slice(0, 12);
  git(repo, 'commit', '--only', '-qm', [
    `scene: write ${CURRENT_SCENE_PATH}`,
    '',
    `writer: rig-create scene write --compose-scene ${unkeyedScene}`,
    'command: scene write',
    `changed: ${rogue} ${rogueSha}`,
    'stale: none',
    `create: @rig-c/create ${runningCreateVersion()}`,
  ].join('\n'), '--', rogue);
  const forgedSha = head(repo);
  expect(historyEntries(repo, t + 1000).some(e => e.sha === forgedSha)).toBe(false);
}, 30_000);

test('#1180 interview-options commits unsigned current-parts context.structure and derived add commits trackable matte raw_output (+ baseline)', () => {
  const dir = join(tempDir(), 'unsigned-parts');
  cpSync(join(import.meta.dir, '../templates/example-current'), dir, { recursive: true });
  const repo: Repo = { dir, env: gitEnv({ name: 'Hash Census', email: 'census@example.test' }) };
  const project = json(repo, PROJECT);
  project.stage = 'rigging-interview';
  // Drop parts-review and later signoffs so rigging-interview uses unsigned current-parts structure snapshot.
  project.signoffs = arr(project.signoffs).filter(s => ['interview', 'plan-approved'].includes(String(obj(s).stage)));
  project.advances = arr(project.advances).slice(0, 4);
  delete obj(project.current).rig;
  delete obj(project.current).motion;
  delete obj(project.current).direction;
  for (const item of arr(obj(obj(project.interview).post).items).map(obj)) item.guide = null;
  for (const wp of arr(obj(project.interview).waypoints).map(obj)) {
    if (['turn', 'meshes'].includes(String(wp.id))) wp.guide = null;
  }
  obj(project.interview).step_plans = arr(obj(project.interview).step_plans).filter(p => obj(p).step === 'parts');
  obj(project.plan).steps = arr(obj(project.plan).steps).filter(s => ['seethrough', 'assemble'].includes(String(obj(s).id)));
  put(repo, '.gitignore', GITIGNORE);
  putJson(repo, PROJECT, project);

  const structureRel = readdirSync(join(dir, 'evidence/structure/current-parts'))
    .map(name => `evidence/structure/current-parts/${name}`)[0]!;
  const structureSaved = bytes(repo, structureRel);

  git(repo, 'init', '-q');
  git(repo, 'config', '--local', 'user.name', 'Hash Census');
  git(repo, 'config', '--local', 'user.email', 'census@example.test');
  git(repo, 'add', '--', '.');
  git(repo, 'rm', '-f', '--cached', '--', structureRel);
  git(repo, 'commit', '-qm', 'Seed unsigned rigging-interview project');
  put(repo, structureRel, structureSaved);

  let t = EXAMPLE_ANCHOR + 10 * 60_000;
  const turnSetPath = 'evidence/interview/turn-001.json';
  const turnSet: JsonObject = {
    schema: OPTIONS_SPEC,
    id: 'turn-unsigned-001',
    question: 'turn',
    stage: 'rigging-interview',
    drafted_by: 'agent',
    drafted_at: new Date(t).toISOString(),
    context: optionContext(json(repo, PROJECT), 'rigging-interview', t, repo.dir),
    assembly: { rule: 'single' },
    asks: [{
      id: 'view',
      prompt: 'Choose view mode.',
      options: [
        { id: 'fixed', kind: 'value', label: 'Fixed', effect: 'Keep painted view.', fragment: { mode: 'fixed' }, recommended: true, reason: 'Simple.' },
        { id: 'depth', kind: 'value', label: 'Depth', effect: 'Turn with depth.', fragment: { mode: '2.5d', groups: ['head'] }, recommended: false },
        { id: 'other', kind: 'other', label: 'Other', effect: 'Other.', recommended: false },
        { id: 'auto', kind: 'auto', label: 'Auto', effect: 'Delegate.', recommended: false },
      ],
    }],
  };
  putJson(repo, turnSetPath, turnSet);

  // Faulted commit rolls back project.json; interrupted commit then baseline recovers project.json + option file + unsigned structure snapshot.
  const seedHead = head(repo);
  const seedProjectBytes = bytes(repo, PROJECT);
  const faulted = cli(commitFault(repo, 'interview-options'), (t += 1000), 'interview-options', 'turn', repo.dir, '--file', turnSetPath);
  expect(faulted.code).toBe(1);
  expect(faulted.stderr).toMatch(/PROJECT_COMMIT_FAILED:.*synthetic scoped commit failure/);
  expect(bytes(repo, PROJECT)).toEqual(seedProjectBytes);
  expect(head(repo)).toBe(seedHead);

  interruptedCommit(repo, 'interview-options', (t += 1000), 'interview-options', 'turn', repo.dir, '--file', turnSetPath);
  success(cli(repo, (t += 1000), 'history', 'baseline', repo.dir, '--by', OPERATOR));
  expect(committedPaths(repo)).toEqual([PROJECT, structureRel, turnSetPath].sort());

  // Direct commit on redraft when structure snapshot is untracked also commits structureRel.
  git(repo, 'reset', '--hard', seedHead);
  put(repo, structureRel, structureSaved);
  putJson(repo, turnSetPath, turnSet);
  success(cli(repo, (t += 1000), 'interview-options', 'turn', repo.dir, '--file', turnSetPath));
  expect(committedPaths(repo)).toEqual([PROJECT, structureRel, turnSetPath].sort());

  // 3c: derived add with trackable matte receipt commits source (if changed), output mask, receipt, AND raw_output (model-mask.png).
  const paintingBytes = bytes(repo, 'inputs/painting.png');
  const modelMask = newRaster(128, 128);
  for (let i = 0; i < modelMask.data.length; i += 4) {
    const shade = i < modelMask.data.length / 2 ? 0 : 200;
    modelMask.data[i] = shade;
    modelMask.data[i + 1] = shade;
    modelMask.data[i + 2] = shade;
    modelMask.data[i + 3] = 255;
  }
  const matteDir = join(dir, 'evidence/figure-mask');
  const graph = matteGraph('painting.png', 'synthetic');
  publishMatte(matteDir, join(dir, 'inputs/painting.png'), paintingBytes, encodePngBytes(modelMask), {
    model: { node: MATTE_NODE, name: MATTE_MODEL, checkpoint_sha256: 'a'.repeat(64), checkpoint_sha256_from: 'declared' },
    params: matteParams(64, 10),
    graph: { id: MATTE_GRAPH_ID, api: graph, sha256: matteGraphHash(graph) },
    gpu: 'synthetic',
    input_transform: null,
    input_sha256: sha256(paintingBytes),
  });
  const matteOut = 'evidence/figure-mask/mask.png';
  const matteRaw = 'evidence/figure-mask/model-mask.png';
  const matteReceipt = 'evidence/figure-mask/receipt.json';
  const beforeMatte = head(repo);
  const beforeMatteBytes = bytes(repo, PROJECT);
  const matteFault = cli(
    commitFault(repo, 'derived add'), (t += 1000),
    'derived', 'add', repo.dir, '--source', 'inputs/painting.png', '--file', matteOut, '--receipt', matteReceipt,
  );
  expect(matteFault.code).toBe(1);
  expect(matteFault.stderr).toMatch(/PROJECT_COMMIT_FAILED:.*synthetic scoped commit failure/);
  expect(bytes(repo, PROJECT)).toEqual(beforeMatteBytes);
  expect(head(repo)).toBe(beforeMatte);

  interruptedCommit(
    repo, 'derived add', (t += 1000),
    'derived', 'add', repo.dir, '--source', 'inputs/painting.png', '--file', matteOut, '--receipt', matteReceipt,
  );
  success(cli(repo, (t += 1000), 'history', 'baseline', repo.dir, '--by', OPERATOR));
  expect(committedPaths(repo)).toEqual([PROJECT, matteOut, matteRaw, matteReceipt].sort());

  // Direct commit of trackable matte receipt also commits model-mask.png.
  git(repo, 'reset', '--hard', beforeMatte);
  publishMatte(matteDir, join(dir, 'inputs/painting.png'), paintingBytes, encodePngBytes(modelMask), {
    model: { node: MATTE_NODE, name: MATTE_MODEL, checkpoint_sha256: 'a'.repeat(64), checkpoint_sha256_from: 'declared' },
    params: matteParams(64, 10),
    graph: { id: MATTE_GRAPH_ID, api: graph, sha256: matteGraphHash(graph) },
    gpu: 'synthetic',
    input_transform: null,
    input_sha256: sha256(paintingBytes),
  });
  success(cli(repo, (t += 1000), 'derived', 'add', repo.dir, '--source', 'inputs/painting.png', '--file', matteOut, '--receipt', matteReceipt));
  expect(committedPaths(repo)).toEqual([PROJECT, matteOut, matteRaw, matteReceipt].sort());
}, 30_000);

test('#1180 record and direction write commit bound trackable inputs and --ledger-report, leave unrelated specs untouched, refuse post-build edits with both hashes, and skip adopted records', () => {
  const since = Date.parse(CURRENT_PARTS_LEDGER_SINCE);
  let t = since + 10_000;
  const iso = (ms: number): string => new Date(ms).toISOString();
  const assembleCfg = 'specs/rig/assemble.json';
  const rigCfg = 'specs/rig/config.json';
  const reqPath = 'specs/rig/interview-requirements.json';
  const sourcePath = 'inputs/source.txt';
  const layersPath = 'derived/layers/layers.json';
  const unrelatedTracked = 'specs/rig/unrelated-tracked.json';
  const unrelatedStaged = 'specs/rig/unrelated-staged.json';
  const unrelatedUntracked = 'specs/rig/unrelated-untracked.json';

  const dir = fixture(record => {
    record.fix_ledger = [{
      id: 'T1', at: iso(since - 1000), by: 'agent', check: 'synthetic', bar: 'Keep silhouette.',
      note: { ref: 'corrections[synthetic]', verbatim: 'Keep silhouette.' },
    }];
  }, 'project.json', {
    '.gitignore': GITIGNORE,
    [sourcePath]: 'synthetic source v1\n',
    [layersPath]: '{"layers":[]}\n',
    [unrelatedTracked]: '{"note":"initial"}\n',
  });
  const repo: Repo = { dir, env: gitEnv({ name: 'Hash Census', email: 'census@example.test' }) };
  git(repo, 'init', '-q');
  git(repo, 'config', '--local', 'user.name', 'Hash Census');
  git(repo, 'config', '--local', 'user.email', 'census@example.test');
  git(repo, 'add', '--', '.');
  git(repo, 'commit', '-qm', 'Seed project with live ledger row');

  // Stage one unrelated spec, modify one tracked unrelated spec unstaged, and leave one untracked spec beside them.
  put(repo, unrelatedStaged, '{"staged":true}\n');
  git(repo, 'add', '--', unrelatedStaged);
  put(repo, unrelatedTracked, '{"note":"edited-unstaged"}\n');
  put(repo, unrelatedUntracked, '{"untracked":true}\n');
  const stagedIndexBefore = git(repo, 'ls-files', '--stage', '--', unrelatedStaged);

  const stagePartsProducer = (cfgPath: string, revision: number, out = 'outputs/parts.next'): string => {
    putJson(repo, `${out}/rig/parts.json`, { revision });
    const manifestSha = sha256(bytes(repo, `${out}/rig/parts.json`));
    putJson(repo, `${out}/run.json`, {
      spec: 'rig-run/1', package: { name: '@rig-c/parts', version: '2.57.0' }, command: 'assemble',
      started_at: iso(t), finished_at: iso(t),
      config: { path: cfgPath, sha256: sha256(bytes(repo, cfgPath)) },
      inputs: [
        { role: 'source', path: sourcePath, sha256: sha256(bytes(repo, sourcePath)) },
        { role: 'full', path: layersPath, sha256: sha256(bytes(repo, layersPath)) },
      ],
      outputs: [{ path: 'rig/parts.json', sha256: manifestSha }],
    });
    putJson(repo, `${out}/check/parts-check.json`, {
      spec: PARTS_CHECK_SPEC, stage: 'parts',
      inputs: [{ path: 'parts.json', status: 'read', sha256: manifestSha }],
      parts: {}, refusals: [], reported: [], holes: [], exit_code: 0,
    });
    return manifestSha;
  };

  putJson(repo, assembleCfg, { rig_scale: 1, step: 'assemble-v1' });
  const consumedAssembleSha = sha256(bytes(repo, assembleCfg));
  const consumedSourceSha = sha256(bytes(repo, sourcePath));
  const manifest1 = stagePartsProducer(assembleCfg, 1);
  const ledger1 = syntheticLedgerReport(dir, manifest1, { T1: 'pass' }, 'first');

  // Condition 1a: editing --config after the build refuses with RECORD_CONFIG_MISMATCH naming the file and both hashes.
  putJson(repo, assembleCfg, { rig_scale: 1, step: 'edited-after-build' });
  const diskEditedAssembleSha = sha256(bytes(repo, assembleCfg));
  const beforeRecordProject = bytes(repo, PROJECT);
  const beforeRecordHead = head(repo);
  const cfgMismatch = cli(repo, (t += 1000), 'record', 'parts', dir, '--from', 'outputs/parts.next', '--config', assembleCfg, '--ledger-report', ledger1);
  expect(cfgMismatch.code).toBe(1);
  expect(cfgMismatch.stderr).toContain('RECORD_CONFIG_MISMATCH');
  expect(cfgMismatch.stderr).toContain(assembleCfg);
  expect(cfgMismatch.stderr).toContain(diskEditedAssembleSha);
  expect(cfgMismatch.stderr).toContain(consumedAssembleSha);
  expect(bytes(repo, PROJECT)).toEqual(beforeRecordProject);
  expect(head(repo)).toBe(beforeRecordHead);
  putJson(repo, assembleCfg, { rig_scale: 1, step: 'assemble-v1' });

  // Condition 1b: editing a consumed source input after the build refuses with RECORD_INPUT_CHANGED naming the file and both hashes.
  put(repo, sourcePath, 'edited after assemble\n');
  const diskEditedSourceSha = sha256(bytes(repo, sourcePath));
  const srcMismatch = cli(repo, (t += 1000), 'record', 'parts', dir, '--from', 'outputs/parts.next', '--config', assembleCfg, '--ledger-report', ledger1);
  expect(srcMismatch.code).toBe(1);
  expect(srcMismatch.stderr).toContain('RECORD_INPUT_CHANGED');
  expect(srcMismatch.stderr).toContain(sourcePath);
  expect(srcMismatch.stderr).toContain(diskEditedSourceSha);
  expect(srcMismatch.stderr).toContain(consumedSourceSha);
  expect(bytes(repo, PROJECT)).toEqual(beforeRecordProject);
  put(repo, sourcePath, 'synthetic source v1\n');

  // Index-only dirty check: staging --config refuses with PROJECT_COMMIT_DIRTY before mutating anything.
  git(repo, 'add', '--', assembleCfg);
  const stagedCfgRefusal = cli(repo, (t += 1000), 'record', 'parts', dir, '--from', 'outputs/parts.next', '--config', assembleCfg, '--ledger-report', ledger1);
  expect(stagedCfgRefusal.code).toBe(1);
  expect(stagedCfgRefusal.stderr).toContain('PROJECT_COMMIT_DIRTY');
  expect(bytes(repo, PROJECT)).toEqual(beforeRecordProject);
  git(repo, 'rm', '--cached', '-q', '--', assembleCfg);

  // Condition 2: record parts commits project.json + verified outputs + bound assemble.json + --ledger-report, leaving unrelated specs untouched.
  success(cli(repo, (t += 1000), 'record', 'parts', dir, '--from', 'outputs/parts.next', '--config', assembleCfg, '--ledger-report', ledger1));
  expect(committedPaths(repo)).toEqual([
    PROJECT,
    assembleCfg,
    ledger1,
    'outputs/parts/check/parts-check.json',
    'outputs/parts/rig/parts.json',
    'outputs/parts/run.json',
  ].sort());
  expect(git(repo, 'ls-files', '--stage', '--', unrelatedStaged)).toBe(stagedIndexBefore);
  expect(git(repo, 'status', '--porcelain', '--', unrelatedStaged, unrelatedTracked, unrelatedUntracked)).toBe(
    `A  ${unrelatedStaged}\n M ${unrelatedTracked}\n?? ${unrelatedUntracked}\n`,
  );
  expect(historyEntries(repo, t)[0]).toMatchObject({ sha: head(repo), command: 'record parts' });

  // #1175 + #1180: faulted record parts rolls back project.json and output trees; interrupted save recovers config + ledger report + outputs/parts via baseline.
  putJson(repo, assembleCfg, { rig_scale: 1, step: 'assemble-v2' });
  const manifest2 = stagePartsProducer(assembleCfg, 2);
  const ledger2 = syntheticLedgerReport(dir, manifest2, { T1: 'pass' }, 'second');
  const preFaultPartsHead = head(repo);
  const preFaultPartsRecord = bytes(repo, PROJECT);
  const faultedParts = cli(
    commitFault(repo, 'record parts'), (t += 1000),
    'record', 'parts', dir, '--from', 'outputs/parts.next', '--config', assembleCfg, '--ledger-report', ledger2,
  );
  expect(faultedParts.code).toBe(1);
  expect(faultedParts.stderr).toMatch(/PROJECT_COMMIT_FAILED:.*synthetic scoped commit failure/);
  expect(bytes(repo, PROJECT)).toEqual(preFaultPartsRecord);
  expect(existsSync(join(dir, 'outputs/parts.next'))).toBe(true);
  expect(head(repo)).toBe(preFaultPartsHead);

  interruptedCommit(
    repo, 'record parts', (t += 1000),
    'record', 'parts', dir, '--from', 'outputs/parts.next', '--config', assembleCfg, '--ledger-report', ledger2,
  );
  expect(bytes(repo, PROJECT)).not.toEqual(preFaultPartsRecord);
  expect(head(repo)).toBe(preFaultPartsHead);
  success(cli(repo, (t += 1000), 'history', 'baseline', dir, '--by', OPERATOR));
  expect(committedPaths(repo)).toEqual([
    PROJECT,
    assembleCfg,
    ledger2,
    'outputs/parts/check/parts-check.json',
    'outputs/parts/rig/parts.json',
    'outputs/parts/run.json',
  ].sort());

  // record rig: commits edited --config and requirements.file, refuses post-build edit of requirements.file with both hashes, leaves unrelated specs untouched.
  const producerDraft = join(TEMPLATES_DIR, 'example-draft');
  stageDraftRigOut(join(dir, 'outputs/rig.next'), join(dir, rigCfg));
  put(repo, rigCfg, readFileSync(join(producerDraft, 'config.json'), 'utf8'));
  putJson(repo, reqPath, { spec: 'rig-parts-requirements/1', bars: {} });
  const consumedReqSha = sha256(bytes(repo, reqPath));
  const modelSha = sha256(bytes(repo, 'outputs/rig.next/check/build/skeleton.model.json'));
  putJson(repo, 'outputs/rig.next/check/check.json', {
    spec: 'rig-parts-check/1',
    bar_outcomes: {},
    requirements: { file: { path: `../../../${reqPath}`, sha256: consumedReqSha }, lines: {} },
    build: { model_sha256: modelSha },
    PASS: true,
  });

  putJson(repo, reqPath, { spec: 'rig-parts-requirements/1', bars: { edited: true } });
  const editedReqSha = sha256(bytes(repo, reqPath));
  const reqMismatch = cli(repo, (t += 1000), 'record', 'rig', dir, '--from', 'outputs/rig.next', '--config', rigCfg);
  expect(reqMismatch.code).toBe(1);
  expect(reqMismatch.stderr).toContain('RECORD_INPUT_CHANGED');
  expect(reqMismatch.stderr).toContain(reqPath);
  expect(reqMismatch.stderr).toContain(editedReqSha);
  expect(reqMismatch.stderr).toContain(consumedReqSha);
  putJson(repo, reqPath, { spec: 'rig-parts-requirements/1', bars: {} });

  success(cli(repo, (t += 1000), 'record', 'rig', dir, '--from', 'outputs/rig.next', '--config', rigCfg));
  expect(committedPaths(repo)).toEqual([PROJECT, reqPath, rigCfg].sort());
  expect(git(repo, 'status', '--porcelain', '--', unrelatedStaged, unrelatedTracked, unrelatedUntracked)).toBe(
    `A  ${unrelatedStaged}\n M ${unrelatedTracked}\n?? ${unrelatedUntracked}\n`,
  );
  expect(historyEntries(repo, t)[0]).toMatchObject({ sha: head(repo), command: 'record rig' });

  // direction write --file commits trackable intent input alongside direction.json; post-build compose-scene edits refuse with file + both hashes.
  const postRepo = seedPostInterviewRepo();
  let pt = EXAMPLE_ANCHOR + 3 * 60 * 60_000;
  const postSet = 'evidence/interview/post-dir-001.json';
  const unkeyed = keyedSceneDoc(1);
  delete unkeyed.camera;
  const optSet: JsonObject = {
    schema: OPTIONS_SPEC,
    id: 'set-post-dir-001',
    question: 'post_composition',
    stage: 'post-interview',
    drafted_by: 'agent',
    drafted_at: iso(pt),
    context: optionContext(json(postRepo, PROJECT), 'post-interview', pt, postRepo.dir),
    assembly: { rule: 'single' },
    asks: [{
      id: 'post_composition',
      prompt: 'Choose composition.',
      options: [
        { id: 'keep', kind: 'value', label: 'Keep', effect: 'Keep.', fragment: composeFragment(undefined, 0), recommended: true, reason: 'Default.' },
        { id: 'alt', kind: 'value', label: 'Alt', effect: 'Shift.', fragment: composeFragment(undefined, 4), recommended: false },
        { id: 'other', kind: 'other', label: 'Other', effect: 'Other.', recommended: false },
        { id: 'auto', kind: 'auto', label: 'Auto', effect: 'Auto.', recommended: false },
      ],
    }],
  };
  putJson(postRepo, postSet, optSet);
  success(cli(postRepo, (pt += 1000), 'interview-options', 'post_composition', postRepo.dir, '--file', postSet));
  put(postRepo, 'scratch/pick.txt', 'Keep default composition.\n');
  success(cli(
    postRepo, (pt += 1000), 'interview-answer', 'post_composition', postRepo.dir,
    '--set', postSet, '--sha256', sha256(bytes(postRepo, postSet)), '--pick', 'post_composition=keep',
    '--by', 'owner', '--owner-chat', 'scratch/pick.txt', '--said-at', iso(pt), '--relayed-by', OPERATOR,
  ));
  success(cli(
    postRepo, (pt += 1000), 'plan', 'add', 'composition', postRepo.dir, '--by', 'agent', '--phase', 'post', '--order', '7',
    '--does', 'Prepare synthetic composition.', '--produces', 'Synthetic composition evidence.', '--rests-on', 'post_composition',
    '--bar', 'Retain the proposed synthetic result.',
  ));
  const composeScenePath = 'specs/direction/compose-scene.json';
  putJson(postRepo, composeScenePath, unkeyed);
  success(cli(postRepo, (pt += 1000), 'scene', 'write', postRepo.dir, '--compose-scene', composeScenePath));

  const citeItem = (guide: string): JsonObject => {
    const answer = collectItems(json(postRepo, PROJECT), { collection: null }).find(i => i.id === guide)?.raw;
    return { guide, asks: [guide], quote: String(obj(answer).verbatim) };
  };
  const intentPath = 'specs/direction/intent.json';
  putJson(postRepo, intentPath, {
    take: { duration: 4, loop: true },
    citations: { composition: citeItem('post_composition') },
  });
  success(cli(postRepo, (pt += 1000), 'direction', 'write', postRepo.dir, '--file', intentPath));
  expect(committedPaths(postRepo)).toEqual([CURRENT_DIRECTION_PATH, intentPath].sort());
  expect(historyEntries(postRepo, pt)[0]).toMatchObject({ sha: head(postRepo), command: 'direction write' });

  // Condition 1 on direction: editing compose-scene.json after scene/direction write names compose-scene.json and both hashes.
  cpSync(join(TEMPLATES_DIR, 'example-current/outputs/parts/rig'), join(postRepo.dir, 'derived/compose-character'), { recursive: true });
  for (const rel of ['rig.json', 'motion.json', 'images']) {
    cpSync(join(postRepo.dir, 'outputs/rig', rel), join(postRepo.dir, 'derived/compose-character/rig', rel), { recursive: true });
  }
  cpSync(join(postRepo.dir, 'outputs/rig/check/check.json'), join(postRepo.dir, 'derived/compose-character/check/check.json'));
  const partsBin = join(import.meta.dir, '../node_modules/@rig-c/parts/bin/rig-parts.cjs');
  success(run(
    [process.execPath, partsBin, 'compose', '--scene', composeScenePath, '--out', 'outputs/direction.next', '--loop-seam-bar', '8,0', '--loop-seam-cap', '12'],
    postRepo.dir, { ...postRepo.env, SOURCE_DATE_EPOCH: EXAMPLE_SOURCE_DATE_EPOCH },
  ));
  const consumedComposeSha = sha256(bytes(postRepo, composeScenePath));
  put(postRepo, composeScenePath, `${JSON.stringify(unkeyed, null, 2)}\n\n`);
  const editedComposeSha = sha256(bytes(postRepo, composeScenePath));
  const dirSpecMismatch = cli(postRepo, (pt += 1000), 'record', 'direction', postRepo.dir, '--from', 'outputs/direction.next', '--direction', CURRENT_DIRECTION_PATH);
  expect(dirSpecMismatch.code).toBe(1);
  expect(dirSpecMismatch.stderr).toContain('SCENE_FILE_CHANGED');
  expect(dirSpecMismatch.stderr).toContain(composeScenePath);
  expect(dirSpecMismatch.stderr).toContain(editedComposeSha);
  expect(dirSpecMismatch.stderr).toContain(consumedComposeSha);

  // Re-running scene write + direction write without re-running compose refuses with DIRECTION_COMPOSE_RUN_SCENE naming compose-scene.json and both hashes.
  success(cli(postRepo, (pt += 1000), 'scene', 'write', postRepo.dir, '--compose-scene', composeScenePath));
  success(cli(postRepo, (pt += 1000), 'direction', 'write', postRepo.dir, '--file', intentPath));
  const runSceneMismatch = cli(postRepo, (pt += 1000), 'record', 'direction', postRepo.dir, '--from', 'outputs/direction.next', '--direction', CURRENT_DIRECTION_PATH);
  expect(runSceneMismatch.code).toBe(1);
  expect(runSceneMismatch.stderr).toContain('DIRECTION_COMPOSE_RUN_SCENE');
  expect(runSceneMismatch.stderr).toContain(composeScenePath);
  expect(runSceneMismatch.stderr).toContain(editedComposeSha);
  expect(runSceneMismatch.stderr).toContain(consumedComposeSha);

  // Condition 4: record <kind> --adopt commits project.json only and baseline skips adopted built_from files.
  const adoptDir = tempDir('adopt-1180-');
  const adoptRepo: Repo = { dir: adoptDir, env: gitEnv({ name: 'Hash Census', email: 'census@example.test' }) };
  const adoptProject = readTemplate('project.json');
  const legacyCfg = 'specs/rig/legacy-adopted.json';
  const putMeasured = (rel: string, body: string) => {
    put(adoptRepo, rel, body);
    return { path: rel, sha256: sha256(Buffer.from(body)), bytes: Buffer.byteLength(body) };
  };
  adoptProject.versions = [{
    n: 4, kind: 'rig', at: '2026-10-01T00:00:00.000Z', built_by: 'synthetic-builder',
    built_with: { '@rig-c/parts': '2.57.0', '@rig-c/core': '3.8.1' },
    registration: {
      config_source: putMeasured(legacyCfg, '{"legacy":true}\n'),
      check_report: { ...putMeasured('evidence/v4/registration/check.json', '{"spec":"rig-parts-check/1"}\n'), spec: 'rig-parts-check/1' },
    },
    outputs: [
      putMeasured('outputs/v4/out/check/build/skeleton.model.json', '{"spec":"rigc-compiled/3"}'),
      putMeasured('outputs/v4/out/check/build/run.json', '{"spec":"rigc-run/1","command":"build"}'),
      putMeasured('outputs/v4/out/rig/run.json', '{"spec":"rig-run/1","command":"rig"}'),
      putMeasured('outputs/v4/out/parts.json', '{}'),
      putMeasured('outputs/v4/out/parts/body.png', 'synthetic part'),
      putMeasured('outputs/v4/idle/frames.json', '{"spec":"rigc-frames/1","sets":[{"animation":"idle"}]}'),
    ],
  }];
  put(adoptRepo, '.gitignore', GITIGNORE);
  putJson(adoptRepo, PROJECT, adoptProject);
  git(adoptRepo, 'init', '-q');
  git(adoptRepo, 'config', '--local', 'user.name', 'Hash Census');
  git(adoptRepo, 'config', '--local', 'user.email', 'census@example.test');
  git(adoptRepo, 'add', '--', PROJECT, '.gitignore');
  git(adoptRepo, 'commit', '-qm', 'Seed legacy project with untracked config_source');

  const adoptAt = Date.parse('2026-10-03T00:00:00Z');
  success(cli(adoptRepo, adoptAt, 'record', 'rig', adoptDir, '--adopt'));
  expect(committedPaths(adoptRepo)).toEqual([PROJECT]);
  expect(git(adoptRepo, 'status', '--porcelain', '--', legacyCfg)).toBe(`?? ${legacyCfg}\n`);
  expect(historyEntries(adoptRepo, adoptAt)[0]).toMatchObject({
    sha: head(adoptRepo),
    command: 'record rig adopt',
    subject: 'record rig adopt: v4',
  });

  // Even if project.json is dirtied and history baseline runs, adopted built_from stays out of baseline.
  const adoptedAfter = json(adoptRepo, PROJECT);
  adoptedAfter.origin = 'Updated synthetic origin.';
  putJson(adoptRepo, PROJECT, adoptedAfter);
  success(cli(adoptRepo, adoptAt + 1000, 'history', 'baseline', adoptDir, '--by', OPERATOR));
  expect(committedPaths(adoptRepo)).toEqual([PROJECT]);
  expect(git(adoptRepo, 'status', '--porcelain', '--', legacyCfg)).toBe(`?? ${legacyCfg}\n`);
}, 40_000);

test('#1180 generateExampleCurrent leaves a clean tree with every cited file tracked and a fresh Git clone rebuilds from Git alone', async () => {
  const scratch = tempDir('example-1180-');
  const generated = await generateExampleCurrentLive(join(scratch, 'gen'));
  const genRepo: Repo = { dir: generated, env: gitEnv({ name: 'Synthetic example', email: 'example@localhost' }) };

  // Condition 3a: zero untracked or modified files in the generated repository.
  expect(git(genRepo, 'status', '--porcelain')).toBe('');
  const trackedSpecs = git(genRepo, 'ls-files', 'specs/').trim().split('\n').sort();
  expect(trackedSpecs).toEqual([
    'specs/direction/compose-scene.json',
    'specs/direction/direction.json',
    'specs/direction/intent.json',
    'specs/direction/scene.json',
    'specs/motion/loop-seam.json',
    'specs/rig/assemble.json',
    'specs/rig/config.json',
    'specs/rig/interview-requirements.json',
  ]);

  // Condition 3b: fresh git clone at HEAD contains none of the gitignored outputs/derived trees, yet rebuilds cleanly from Git alone.
  const cloneDir = join(scratch, 'cloned');
  success(run(['git', 'clone', '-q', generated, cloneDir], scratch, genRepo.env));
  const cloneRepo: Repo = { dir: cloneDir, env: genRepo.env };
  git(cloneRepo, 'config', '--local', 'user.name', 'Synthetic example');
  git(cloneRepo, 'config', '--local', 'user.email', 'example@localhost');
  for (const absent of ['outputs/rig', 'outputs/motion', 'outputs/direction', 'derived']) {
    expect(existsSync(join(cloneDir, absent))).toBe(false);
  }

  const repoRoot = resolve(import.meta.dir, '..');
  const prodEnv = {
    ...cloneRepo.env,
    PATH: `${join(repoRoot, 'node_modules/.bin')}${delimiter}${process.env.PATH ?? ''}`,
    SOURCE_DATE_EPOCH: EXAMPLE_SOURCE_DATE_EPOCH,
  };
  const partsBin = join(repoRoot, 'node_modules/@rig-c/parts/bin/rig-parts.cjs');
  const coreBin = join(repoRoot, 'node_modules/@rig-c/core/bin/rigc.cjs');

  success(run([process.execPath, partsBin, 'rig', '--config', 'specs/rig/config.json', '--parts', 'outputs/parts/rig', '--out', 'outputs/rig'], cloneDir, prodEnv));
  success(run([
    process.execPath, partsBin, 'check', '--rig', 'outputs/rig', '--parts', 'outputs/parts/rig',
    '--source', 'inputs/painting.png', '--requirements', 'specs/rig/interview-requirements.json',
    '--out', 'outputs/rig/check', '--page-edges', 'free', '--pack-shape', 'polygon', '--no-extremes',
  ], cloneDir, prodEnv));
  const motionFps = 1;
  success(run([
    process.execPath, coreBin, 'render', '--candidate', 'outputs/rig/check/build', '--out', 'outputs/motion',
    '--animation', 'idle', '--fps', String(motionFps), '--max', '32', '--poser', 'core',
    '--loop-seam-bar', '8,0', '--loop-seam-cap', '12',
  ], cloneDir, prodEnv));
  cpSync(join(cloneDir, 'outputs/parts/rig'), join(cloneDir, 'derived/compose-character'), { recursive: true });
  for (const rel of ['rig.json', 'motion.json', 'images']) {
    cpSync(join(cloneDir, 'outputs/rig', rel), join(cloneDir, 'derived/compose-character/rig', rel), { recursive: true });
  }
  cpSync(join(cloneDir, 'outputs/rig/check/check.json'), join(cloneDir, 'derived/compose-character/check/check.json'));
  const directionOut = 'outputs/direction';
  const request = 'outputs/direction.motion-seams-request.json';
  putJson(cloneRepo, request, { spec: MOTION_SEAMS_REQUEST_SPEC, animation: 'idle', fps: motionFps });
  success(run([
    process.execPath, partsBin, 'compose', '--scene', 'specs/direction/compose-scene.json', '--out', directionOut,
    '--loop-seam-bar', '8,0', '--loop-seam-cap', '12', '--motion-seams', request,
  ], cloneDir, prodEnv));
  const verification = run([
    process.execPath, partsBin, 'compose', '--verify-motion-seams', directionOut, '--motion-seams', request,
  ], cloneDir, prodEnv);
  expect(verification.code, `${verification.stdout}\n${verification.stderr}`).toBe(1);
  expect(verification.stdout.trim()).toMatch(
    /^bound motion seams: SKIP — (?:NO_DECLARED_PAIRS|INCOMPLETE), \d+ verified frame\(s\); binding SHA-256 [a-f0-9]{64}$/,
  );

  // Every non-run product file hash in the fresh clone rebuild matches the recorded hash in project.json.
  const recordedCurrent = obj(json(cloneRepo, PROJECT).current);
  for (const kind of ['rig', 'motion', 'direction'] as const) {
    const files = arr(obj(recordedCurrent[kind]).files).map(obj);
    for (const file of files) {
      const path = String(file.path);
      if (isRunRecordFile(path.slice(`outputs/${kind}/`.length))) continue;
      expect(sha256(bytes(cloneRepo, path))).toBe(String(file.sha256));
    }
  }
  // The only missing Parts inputs are the untracked See-through manifest and the PNGs the producer consumed.
  const assembleRun = json(cloneRepo, 'outputs/parts/run.json');
  const full = arr(assembleRun.inputs).map(obj).find(input => input.role === 'full')!;
  const manifest = 'derived/layers/layers.json';
  expect(full.path).toBe(`../../${manifest}`);
  const wrapperPngs = arr(assembleRun.wrapper_pngs).map(obj);
  expect(wrapperPngs.length).toBeGreaterThan(0);
  const expectedMissing = [{ path: manifest, sha256: full.sha256 }, ...wrapperPngs.map(png => {
    expect(png.role).toBe('full');
    return { path: `derived/layers/${String(png.path)}`, sha256: png.sha256 };
  })].sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
  const missingPartsInputs = arr(obj(recordedCurrent.parts).built_from).map(obj)
    .filter(input => !existsSync(join(cloneDir, String(input.path))));
  expect(missingPartsInputs).toEqual(expectedMissing);

  // A rig with a Parts edge propagates Parts staleness to motion until those inputs are restored.
  const cloneOnlyReport = checkProject(cloneDir, undefined, { now: EXAMPLE_ANCHOR + 200_000 });
  expect(cloneOnlyReport.refusals).toEqual([]);
  expect(cloneOnlyReport.warnings.filter(warning => warning.path === 'current.parts')).toEqual([
    { code: 'OUTPUT_STALE', path: 'current.parts', message: expect.stringContaining(`${expectedMissing[0]!.path} is missing;`) },
  ]);
  const rigUsesParts = obj(json(cloneRepo, 'outputs/rig/run.json')).parts_input !== undefined;
  expect(arr(obj(recordedCurrent.rig).built_from).some(edge => obj(edge).path === 'outputs/parts')).toBe(rigUsesParts);
  const downstreamWarnings = cloneOnlyReport.warnings.filter(w => w.path === 'current.rig' || w.path === 'current.motion');
  expect(downstreamWarnings.map(({ code, path }) => ({ code, path }))).toEqual(rigUsesParts ? [
    { code: 'OUTPUT_STALE', path: 'current.rig' },
    { code: 'OUTPUT_STALE', path: 'current.motion' },
  ] : []);
  cpSync(join(generated, 'derived/layers'), join(cloneDir, 'derived/layers'), { recursive: true });
  const fullReport = checkProject(cloneDir, undefined, { now: EXAMPLE_ANCHOR + 200_000 });
  expect({ refusals: fullReport.refusals, warnings: fullReport.warnings }).toEqual({ refusals: [], warnings: [] });
  expect(git(cloneRepo, 'status', '--porcelain')).toBe('');
}, 120_000);

test('#1186 Git exclusions (.gitignore, nested .gitignore, and info/exclude) refuse camera scenes with source:line:pattern and byte-identical directory, and keep other excluded bound inputs out of commits', () => {
  const repo = seedPostInterviewRepo();
  let t = EXAMPLE_ANCHOR + 6 * 60 * 60_000;
  const iso = (ms: number): string => new Date(ms).toISOString();

  // Add project .gitignore, a nested subdirectory .gitignore, and .git/info/exclude rules (plus a negated exception).
  const rootIgnoreLines = GITIGNORE.trimEnd().split('\n');
  const scratchLine = rootIgnoreLines.length + 1;
  put(repo, '.gitignore', `${GITIGNORE}specs/scratch/\nspecs/negated/*\n!specs/negated/allowed.scene.json\nevidence/local-only/\n`);
  const nestedGitignore = 'specs/nested/.gitignore';
  put(repo, nestedGitignore, '*.ignored.scene.json\n');
  git(repo, 'add', '--', '.gitignore', nestedGitignore);
  git(repo, 'commit', '-qm', 'Add root and nested .gitignore exclusions');

  const infoExclude = join(repo.dir, '.git/info/exclude');
  const existingExcludeLines = readFileSync(infoExclude, 'utf8').replace(/\n$/, '').split('\n');
  const infoExcludeLine = existingExcludeLines.length + 1;
  writeFileSync(infoExclude, `${existingExcludeLines.join('\n')}\nspecs/info-excluded/\nevidence/exclude-only/\n`);

  const gitignoredCam = 'specs/scratch/cam.json';
  const nestedIgnoredCam = 'specs/nested/orbit.ignored.scene.json';
  const infoExcludedCam = 'specs/info-excluded/cam.json';
  const negatedAllowedCam = 'specs/negated/allowed.scene.json';
  putJson(repo, gitignoredCam, keyedSceneDoc(1.2));
  putJson(repo, nestedIgnoredCam, keyedSceneDoc(1.25));
  putJson(repo, infoExcludedCam, keyedSceneDoc(1.3));
  putJson(repo, negatedAllowedCam, keyedSceneDoc(1.35));

  const makeSet = (id: string, cam?: { path: string; sha256: string }): JsonObject => ({
    schema: OPTIONS_SPEC,
    id,
    question: 'post_composition',
    stage: 'post-interview',
    drafted_by: 'agent',
    drafted_at: iso(t),
    context: optionContext(json(repo, PROJECT), 'post-interview', t, repo.dir),
    assembly: { rule: 'single' },
    asks: [{
      id: 'post_composition',
      prompt: 'Choose composition.',
      options: [
        { id: 'orbit_a', kind: 'value', label: 'Orbit A', effect: 'Zoom.', fragment: composeFragment(cam, 0), recommended: true, reason: 'Balanced.' },
        { id: 'orbit_b', kind: 'value', label: 'Orbit B', effect: 'Shift.', fragment: composeFragment(undefined, 4), recommended: false },
        { id: 'other', kind: 'other', label: 'Other', effect: 'Other.', recommended: false },
        { id: 'auto', kind: 'auto', label: 'Auto', effect: 'Auto.', recommended: false },
      ],
    }],
  });

  // 1a. Project .gitignore rule refuses interview-options with INTERVIEW_CAMERA_SCENE_INVALID naming path and .gitignore:<line>:<pattern>, leaving directory byte-identical.
  const setGitignored = 'evidence/interview/post-1186-gitignored.json';
  putJson(repo, setGitignored, makeSet('set-1186-gitignored', { path: gitignoredCam, sha256: sha256(bytes(repo, gitignoredCam)) }));
  const beforeGitignoreRefusal = treeDigest(repo.dir);
  const resGitignore = cli(repo, (t += 1000), 'interview-options', 'post_composition', repo.dir, '--file', setGitignored);
  expect(resGitignore.code).toBe(1);
  expect(resGitignore.stderr).toContain('INTERVIEW_CAMERA_SCENE_INVALID');
  expect(resGitignore.stderr).toContain(gitignoredCam);
  expect(resGitignore.stderr).toContain(`.gitignore:${scratchLine}:specs/scratch/`);
  expect(treeDigest(repo.dir)).toEqual(beforeGitignoreRefusal);

  // 1b. Nested subdirectory .gitignore rule refuses interview-options naming path and specs/nested/.gitignore:1:*.ignored.scene.json, leaving directory byte-identical.
  const setNestedIgnored = 'evidence/interview/post-1186-nested.json';
  putJson(repo, setNestedIgnored, makeSet('set-1186-nested', { path: nestedIgnoredCam, sha256: sha256(bytes(repo, nestedIgnoredCam)) }));
  const beforeNestedRefusal = treeDigest(repo.dir);
  const resNested = cli(repo, (t += 1000), 'interview-options', 'post_composition', repo.dir, '--file', setNestedIgnored);
  expect(resNested.code).toBe(1);
  expect(resNested.stderr).toContain('INTERVIEW_CAMERA_SCENE_INVALID');
  expect(resNested.stderr).toContain(nestedIgnoredCam);
  expect(resNested.stderr).toContain(`${nestedGitignore}:1:*.ignored.scene.json`);
  expect(treeDigest(repo.dir)).toEqual(beforeNestedRefusal);

  // 1c. .git/info/exclude rule refuses interview-options naming path and .git/info/exclude:<line>:<pattern>, leaving directory byte-identical.
  const setInfoExcluded = 'evidence/interview/post-1186-info-excluded.json';
  putJson(repo, setInfoExcluded, makeSet('set-1186-info-excluded', { path: infoExcludedCam, sha256: sha256(bytes(repo, infoExcludedCam)) }));
  const beforeInfoRefusal = treeDigest(repo.dir);
  const resInfo = cli(repo, (t += 1000), 'interview-options', 'post_composition', repo.dir, '--file', setInfoExcluded);
  expect(resInfo.code).toBe(1);
  expect(resInfo.stderr).toContain('INTERVIEW_CAMERA_SCENE_INVALID');
  expect(resInfo.stderr).toContain(infoExcludedCam);
  expect(resInfo.stderr).toContain(`.git/info/exclude:${infoExcludeLine}:specs/info-excluded/`);
  expect(treeDigest(repo.dir)).toEqual(beforeInfoRefusal);

  // Stored records remain unchanged by checkProject (writer-time check only).
  const stored = json(repo, PROJECT);
  const postItem = arr(obj(obj(stored.interview).post).items).map(obj).find(i => i.id === 'post_composition')!;
  postItem.pending_options = { path: setGitignored, sha256: sha256(bytes(repo, setGitignored)) };
  expect(checkProject(repo.dir, stored, { now: t + 1000 }).refusals.map(f => f.code)).not.toContain('INTERVIEW_CAMERA_SCENE_INVALID');

  // Outside a Git work tree, behaviour stays as before (hard-coded directories only).
  const noGitDir = join(tempDir('no-git-1186-'), 'project');
  cpSync(repo.dir, noGitDir, { recursive: true, filter: src => !src.endsWith('/.git') && !src.includes('/.git/') });
  const noGitRepo: Repo = { dir: noGitDir, env: repo.env };
  const resNoGit = cli(noGitRepo, (t += 1000), 'interview-options', 'post_composition', noGitDir, '--file', setGitignored);
  expect(resNoGit.code).toBe(0);

  // Negated ! rule in .gitignore is accepted and committed.
  const setValid = 'evidence/interview/post-1186-valid.json';
  t += 1000;
  putJson(repo, setValid, makeSet('set-1186-valid', { path: negatedAllowedCam, sha256: sha256(bytes(repo, negatedAllowedCam)) }));
  success(cli(repo, (t += 1000), 'interview-options', 'post_composition', repo.dir, '--file', setValid));
  expect(committedPaths(repo)).toEqual([PROJECT, negatedAllowedCam, setValid].sort());

  // 1d. interview-answer --other-fragment also refuses all three sources with source:line:pattern and byte-identical directory.
  put(repo, 'scratch/words.txt', 'Use custom camera.\n');
  put(repo, 'scratch/chat.txt', 'Custom camera please.\n');
  putJson(repo, 'scratch/other-gitignored.json', composeFragment({ path: gitignoredCam, sha256: sha256(bytes(repo, gitignoredCam)) }));
  putJson(repo, 'scratch/other-nested.json', composeFragment({ path: nestedIgnoredCam, sha256: sha256(bytes(repo, nestedIgnoredCam)) }));
  putJson(repo, 'scratch/other-info-excluded.json', composeFragment({ path: infoExcludedCam, sha256: sha256(bytes(repo, infoExcludedCam)) }));

  for (const [fragFile, camPath, expectedRule] of [
    ['scratch/other-gitignored.json', gitignoredCam, `.gitignore:${scratchLine}:specs/scratch/`],
    ['scratch/other-nested.json', nestedIgnoredCam, `${nestedGitignore}:1:*.ignored.scene.json`],
    ['scratch/other-info-excluded.json', infoExcludedCam, `.git/info/exclude:${infoExcludeLine}:specs/info-excluded/`],
  ] as const) {
    const beforeAns = treeDigest(repo.dir);
    const ans = cli(
      repo, (t += 1000), 'interview-answer', 'post_composition', repo.dir,
      '--set', setValid, '--sha256', sha256(bytes(repo, setValid)),
      '--pick', 'post_composition=other', '--other', 'post_composition=scratch/words.txt',
      '--other-fragment', `post_composition=${fragFile}`,
      '--by', 'owner', '--owner-chat', 'scratch/chat.txt', '--said-at', iso(t), '--relayed-by', OPERATOR,
    );
    expect(ans.code).toBe(1);
    expect(ans.stderr).toContain('INTERVIEW_CAMERA_SCENE_INVALID');
    expect(ans.stderr).toContain(camPath);
    expect(ans.stderr).toContain(expectedRule);
    expect(treeDigest(repo.dir)).toEqual(beforeAns);
  }

  // 2. Other #1180 writers keep user-excluded files out of history without refusing:
  // scene write --compose-scene and direction write --file when excluded by .gitignore / info/exclude.
  success(cli(
    repo, (t += 1000), 'interview-answer', 'post_composition', repo.dir,
    '--set', setValid, '--sha256', sha256(bytes(repo, setValid)),
    '--pick', 'post_composition=orbit_b',
    '--by', 'owner', '--owner-chat', 'scratch/chat.txt', '--said-at', iso(t), '--relayed-by', OPERATOR,
  ));
  success(cli(
    repo, (t += 1000), 'plan', 'add', 'composition', repo.dir, '--by', 'agent', '--phase', 'post', '--order', '7',
    '--does', 'Prepare synthetic composition.', '--produces', 'Synthetic composition evidence.', '--rests-on', 'post_composition',
    '--bar', 'Retain the proposed synthetic result.',
  ));
  const excludedComposeScene = 'specs/scratch/unkeyed-compose.json';
  const unkeyed = keyedSceneDoc(1);
  delete unkeyed.camera;
  unkeyed.characters = [{ id: 'actor', build: '../../derived/compose-character', offset: [4, 0] }];
  putJson(repo, excludedComposeScene, unkeyed);
  success(cli(repo, (t += 1000), 'scene', 'write', repo.dir, '--compose-scene', excludedComposeScene));
  expect(committedPaths(repo)).toEqual([CURRENT_SCENE_PATH]);

  const citeItem = (guide: string): JsonObject => {
    const answer = collectItems(json(repo, PROJECT), { collection: null }).find(i => i.id === guide)?.raw;
    return { guide, asks: [guide], quote: String(obj(answer).verbatim) };
  };
  const excludedIntent = 'specs/info-excluded/intent.json';
  putJson(repo, excludedIntent, {
    take: { duration: 4, loop: true },
    citations: { composition: citeItem('post_composition') },
  });
  success(cli(repo, (t += 1000), 'direction', 'write', repo.dir, '--file', excludedIntent));
  expect(committedPaths(repo)).toEqual([CURRENT_DIRECTION_PATH]);

  // record parts with excluded --config (.gitignore) and excluded --ledger-report (.git/info/exclude), plus derived add with excluded raw_output.
  const since = Date.parse(CURRENT_PARTS_LEDGER_SINCE);
  let rt = since + 10_000;
  const recDir = fixture(record => {
    record.fix_ledger = [{
      id: 'T1', at: iso(since - 1000), by: 'agent', check: 'synthetic', bar: 'Keep silhouette.',
      note: { ref: 'corrections[synthetic]', verbatim: 'Keep silhouette.' },
    }];
  }, 'project.json', {
    '.gitignore': `${GITIGNORE}specs/local-cfg/\nevidence/figure-mask/model-mask.png\n`,
    'inputs/source.txt': 'synthetic source\n',
    'derived/layers/layers.json': '{"layers":[]}\n',
  });
  const recRepo: Repo = { dir: recDir, env: repo.env };
  git(recRepo, 'init', '-q');
  git(recRepo, 'config', '--local', 'user.name', 'Hash Census');
  git(recRepo, 'config', '--local', 'user.email', 'census@example.test');
  git(recRepo, 'add', '--', '.');
  git(recRepo, 'commit', '-qm', 'Seed record exclusion repo');
  writeFileSync(join(recDir, '.git/info/exclude'), `${readFileSync(join(recDir, '.git/info/exclude'), 'utf8')}\nevidence/local-ledger/\n`);

  const excludedCfg = 'specs/local-cfg/assemble.json';
  putJson(recRepo, excludedCfg, { rig_scale: 1 });
  putJson(recRepo, 'outputs/parts.next/rig/parts.json', { revision: 1 });
  const manifestSha = sha256(bytes(recRepo, 'outputs/parts.next/rig/parts.json'));
  putJson(recRepo, 'outputs/parts.next/run.json', {
    spec: 'rig-run/1', package: { name: '@rig-c/parts', version: '2.57.0' }, command: 'assemble',
    started_at: iso(rt), finished_at: iso(rt),
    config: { path: excludedCfg, sha256: sha256(bytes(recRepo, excludedCfg)) },
    inputs: [
      { role: 'source', path: 'inputs/source.txt', sha256: sha256(bytes(recRepo, 'inputs/source.txt')) },
      { role: 'full', path: 'derived/layers/layers.json', sha256: sha256(bytes(recRepo, 'derived/layers/layers.json')) },
    ],
    outputs: [{ path: 'rig/parts.json', sha256: manifestSha }],
  });
  putJson(recRepo, 'outputs/parts.next/check/parts-check.json', {
    spec: PARTS_CHECK_SPEC, stage: 'parts',
    inputs: [{ path: 'parts.json', status: 'read', sha256: manifestSha }],
    parts: {}, refusals: [], reported: [], holes: [], exit_code: 0,
  });
  const generatedReport = syntheticLedgerReport(recDir, manifestSha, { T1: 'pass' }, 'local');
  const excludedLedger = 'evidence/local-ledger/report.json';
  put(recRepo, excludedLedger, readFileSync(join(recDir, generatedReport)));

  success(cli(recRepo, (rt += 1000), 'record', 'parts', recDir, '--from', 'outputs/parts.next', '--config', excludedCfg, '--ledger-report', excludedLedger));
  expect(committedPaths(recRepo)).toEqual([
    PROJECT,
    'outputs/parts/check/parts-check.json',
    'outputs/parts/rig/parts.json',
    'outputs/parts/run.json',
  ].sort());

  // derived add when raw_output (evidence/figure-mask/model-mask.png) is excluded by .gitignore commits mask + receipt without raw_output.
  const paintingBytes = readFileSync(join(TEMPLATES_DIR, 'example-current/inputs/painting.png'));
  put(recRepo, 'inputs/painting.png', paintingBytes);
  success(cli(recRepo, (rt += 1000), 'input', 'add', 'inputs/painting.png', recDir, '--origin', 'Synthetic painting.'));
  const modelMask = newRaster(128, 128);
  for (let i = 0; i < modelMask.data.length; i += 4) {
    modelMask.data[i] = 200;
    modelMask.data[i + 1] = 200;
    modelMask.data[i + 2] = 200;
    modelMask.data[i + 3] = 255;
  }
  const graph = matteGraph('painting.png', 'synthetic');
  publishMatte(join(recDir, 'evidence/figure-mask'), join(recDir, 'inputs/painting.png'), paintingBytes, encodePngBytes(modelMask), {
    model: { node: MATTE_NODE, name: MATTE_MODEL, checkpoint_sha256: 'a'.repeat(64), checkpoint_sha256_from: 'declared' },
    params: matteParams(64, 10),
    graph: { id: MATTE_GRAPH_ID, api: graph, sha256: matteGraphHash(graph) },
    gpu: 'synthetic',
    input_transform: null,
    input_sha256: sha256(paintingBytes),
  });
  success(cli(
    recRepo, (rt += 1000), 'derived', 'add', recDir,
    '--source', 'inputs/painting.png', '--file', 'evidence/figure-mask/mask.png', '--receipt', 'evidence/figure-mask/receipt.json',
  ));
  expect(committedPaths(recRepo)).toEqual([PROJECT, 'evidence/figure-mask/mask.png', 'evidence/figure-mask/receipt.json'].sort());
}, 30_000);
