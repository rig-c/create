import { expect, test } from 'bun:test';
import { cpSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { EXAMPLE_ANCHOR } from '../scripts/example-time.ts';
import { checkProject, collectItems } from '../src/check.ts';
import { OPTIONS_SPEC, optionContext, sha256 } from '../src/choices.ts';
import { CURRENT_DIRECTION_PATH } from '../src/current-direction.ts';
import { CURRENT_PARTS_LEDGER_SINCE } from '../src/fix-ledger.ts';
import { GITIGNORE } from '../src/init.ts';
import { PARTS_CHECK_SPEC } from '../src/parts-check.ts';
import { CURRENT_SCENE_PATH } from '../src/scene.ts';
import { TEMPLATES_DIR, type JsonObject } from '../src/templates.ts';
import { syntheticLedgerReport } from './fix-ledger-report-fixture.ts';
import { arr, fixture, obj } from './fixtures.ts';
import { tempDir, treeDigest } from './helpers.ts';
import { newRaster, encodePngBytes, MATTE_GRAPH_ID, MATTE_MODEL, MATTE_NODE, matteGraph, matteGraphHash, matteParams, publishMatte, PROJECT, OPERATOR, type Repo, success, git, cli, bytes, json, put, putJson, committedPaths, keyedSceneDoc, composeFragment, seedPostInterviewRepo } from './registered-hash-commits-fixture.ts';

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
