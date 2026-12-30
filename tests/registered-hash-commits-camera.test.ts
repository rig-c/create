import { baselineCommitMatches } from '../src/project-step-commit.ts';
import { expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { EXAMPLE_ANCHOR } from '../scripts/example-time.ts';
import { checkProject } from '../src/check.ts';
import { OPTIONS_SPEC, optionContext, sha256 } from '../src/choices.ts';
import { runningCreateVersion } from '../src/pins.ts';
import { CURRENT_SCENE_PATH } from '../src/scene.ts';
import { type JsonObject } from '../src/templates.ts';
import { TEST_NOW } from './clock.ts';
import { arr, obj } from './fixtures.ts';
import { PROJECT, UNRELATED, OPERATOR, success, git, cli, bytes, json, put, putJson, head, committedPaths, historyEntries, commitFault, interruptedCommit, keyedSceneDoc, composeFragment, seedPostInterviewRepo } from './registered-hash-commits-fixture.ts';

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

test('#1684 baseline preserves divergent staged and unstaged project bytes', () => {
  const repo = seedPostInterviewRepo();
  const original = head(repo);
  const content = bytes(repo, PROJECT).toString();
  put(repo, PROJECT, content + '\n');
  git(repo, 'add', '--', PROJECT);
  const index = git(repo, 'write-tree');
  put(repo, PROJECT, content + '\n\n');
  const result = cli(repo, TEST_NOW, 'history', 'baseline', repo.dir, '--by', OPERATOR);
  expect(result.code).toBe(1);
  expect(result.stderr).toContain('PROJECT_COMMIT_DIRTY');
  expect(head(repo)).toBe(original);
  expect(git(repo, 'write-tree')).toBe(index);
  expect(bytes(repo, PROJECT).toString()).toBe(content + '\n\n');
});

test('#1684 history rejects tampered, short and missing asset digests on the same commit', () => {
  const repo = seedPostInterviewRepo();
  const parent = head(repo);
  const path = 'evidence/interview/post_composition.json';
  const hash = sha256(bytes(repo, path));
  const project = json(repo, PROJECT);
  const item = arr(obj(obj(project.interview).post).items).map(obj).find(row => row.id === 'post_composition')!;
  item.pending_options = { path, sha256: hash };
  putJson(repo, PROJECT, project);
  git(repo, 'commit', '-qm', 'Bind pending options', '--', PROJECT);
  const commit = head(repo);
  const matches = (digest: string) => baselineCommitMatches(repo.dir, commit, parent, new Map([[path, digest]]));
  expect(matches(hash.slice(0, 12))).toBe(true);
  expect(matches((hash[0] === '0' ? '1' : '0') + hash.slice(1, 12))).toBe(false);
  expect(matches(hash.slice(0, 11))).toBe(false);
  expect(matches('')).toBe(false);
  expect(head(repo)).toBe(commit);
});
