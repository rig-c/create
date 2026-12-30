import { expect, test } from 'bun:test';
import { cpSync, existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { EXAMPLE_ANCHOR, EXAMPLE_SOURCE_DATE_EPOCH } from '../scripts/example-time.ts';
import { collectItems } from '../src/check.ts';
import { OPTIONS_SPEC, optionContext, sha256 } from '../src/choices.ts';
import { CURRENT_DIRECTION_PATH } from '../src/current-direction.ts';
import { CURRENT_PARTS_LEDGER_SINCE } from '../src/fix-ledger.ts';
import { GITIGNORE } from '../src/init.ts';
import { PARTS_CHECK_SPEC } from '../src/parts-check.ts';
import { readTemplate, TEMPLATES_DIR, type JsonObject } from '../src/templates.ts';
import { syntheticLedgerReport } from './fix-ledger-report-fixture.ts';
import { fixture, obj } from './fixtures.ts';
import { gitEnv, run, tempDir } from './helpers.ts';
import { stageDraftRigOut } from './rig-producer-fixture.ts';
import { PROJECT, OPERATOR, type Repo, success, git, cli, bytes, json, put, putJson, head, committedPaths, historyEntries, commitFault, interruptedCommit, keyedSceneDoc, composeFragment, seedPostInterviewRepo } from './registered-hash-commits-fixture.ts';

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
