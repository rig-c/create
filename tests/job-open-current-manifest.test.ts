import { afterEach, expect, test } from 'bun:test';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { asArray, isObject } from '../src/check.ts';
import { main } from '../src/cli.ts';
import {
  enqueuePublication,
  JOB_BINDING_FILE,
  jobHash,
  jobHostStateRoot,
  publicationVersionHash,
  readWriterBinding,
  writePrivateJson,
  type WriterBinding,
} from '../src/job-outbox.ts';
import {
  CURRENT_LIVE_MANIFEST,
  currentJobIdentity,
  inspectCurrentPublication,
  prepareCurrentManifest,
  readPublished,
  writeCurrentManifest,
} from '../src/job-publication.ts';
import { ownerLanguageCommand } from '../src/owner-language-writer.ts';
import { commitCurrentPublication } from '../src/project-step-commit.ts';
import type { JsonObject } from '../src/templates.ts';
import { treeDigest } from './helpers.ts';
import { NOW, cleanCurrentJobs, cloneExampleCurrent, openBackground, runCli } from './job-open-current-fixture.ts';

afterEach(cleanCurrentJobs);

test('CLI validates --current options before writes or host startup', () => {
  const root = cloneExampleCurrent();
  const before = treeDigest(root);

  expect(main(['job', 'open', root, '--reviewer', 'owner', '--role', 'owner', '--current', 'rig', '--draft', 'd1'], NOW)).toBe(2);
  expect(main(['job', 'open', root, '--reviewer', 'owner', '--role', 'owner', '--current', 'rig', '--rig', '1'], NOW)).toBe(2);
  expect(main(['job', 'open', root, '--reviewer', 'owner', '--role', 'owner', '--current', 'rig', '--plan'], NOW)).toBe(2);
  expect(main(['job', 'open', root, '--reviewer', 'owner', '--role', 'owner', '--current', 'motion'], NOW)).toBe(2);
  expect(treeDigest(root)).toEqual(before);
  expect(existsSync(join(root, CURRENT_LIVE_MANIFEST))).toBe(false);
  expect(readWriterBinding(root)).toBeNull();
  expect(existsSync(jobHostStateRoot(root))).toBe(false);
});

test('#1437 job open prints the supported owner language before the capability fragment', async () => {
  const root = cloneExampleCurrent();
  ownerLanguageCommand(['set', 'ko', root]);
  const { url } = await openBackground(root, ['--current', 'parts']);
  expect(url.search).toBe('?lang=ko');
  expect(url.hash).toMatch(/^#cap=.+$/);
  const response = await fetch(url, { signal: AbortSignal.timeout(1000) });
  expect(response.status).toBe(200);
  await response.body?.cancel();
}, 15_000);

test('job open --current refuses missing, malformed, or drifted current outputs before writes or host startup', async () => {
  const missingRoot = cloneExampleCurrent();
  const missingProject = JSON.parse(readFileSync(join(missingRoot, 'project.json'), 'utf8')) as JsonObject;
  delete (missingProject.current as JsonObject).rig;
  writeFileSync(join(missingRoot, 'project.json'), `${JSON.stringify(missingProject, null, 2)}\n`);
  const beforeMissing = treeDigest(missingRoot);

  const missingResult = await runCli(missingRoot, [
    'job', 'open', missingRoot, '--reviewer', 'synthetic-owner', '--role', 'owner', '--current', 'rig',
  ]);
  expect(missingResult.exit).toBe(1);
  expect(missingResult.stderr).toStartWith('JOB_PUBLICATION_INVALID: project.json.current.rig:');
  expect(treeDigest(missingRoot)).toEqual(beforeMissing);
  expect(existsSync(jobHostStateRoot(missingRoot))).toBe(false);

  const driftedRoot = cloneExampleCurrent();
  writeFileSync(join(driftedRoot, 'outputs/parts/rig/parts.json'), '{"corrupted":true}\n');
  const beforeDrifted = treeDigest(driftedRoot);

  const driftedResult = await runCli(driftedRoot, [
    'job', 'open', driftedRoot, '--reviewer', 'synthetic-owner', '--role', 'owner', '--current', 'parts',
  ]);
  expect(driftedResult.exit).toBe(1);
  expect(driftedResult.stderr).toStartWith('JOB_PUBLICATION_INVALID: project.json.current.parts:');
  expect(treeDigest(driftedRoot)).toEqual(beforeDrifted);
  expect(existsSync(jobHostStateRoot(driftedRoot))).toBe(false);

  const malformedRoot = cloneExampleCurrent();
  const malformedProject = JSON.parse(readFileSync(join(malformedRoot, 'project.json'), 'utf8')) as JsonObject;
  ((malformedProject.current as JsonObject).rig as JsonObject).files_sha256 = '0'.repeat(64);
  writeFileSync(join(malformedRoot, 'project.json'), `${JSON.stringify(malformedProject, null, 2)}\n`);
  const beforeMalformed = treeDigest(malformedRoot);

  const malformedResult = await runCli(malformedRoot, [
    'job', 'open', malformedRoot, '--reviewer', 'synthetic-owner', '--role', 'owner', '--current', 'rig',
  ]);
  expect(malformedResult.exit).toBe(1);
  expect(malformedResult.stderr).toStartWith('CURRENT_MALFORMED: current.rig.files_sha256:');
  expect(treeDigest(malformedRoot)).toEqual(beforeMalformed);
  expect(existsSync(jobHostStateRoot(malformedRoot))).toBe(false);

  const badDirectionRoot = cloneExampleCurrent();
  const badDirectionBytes = Buffer.from(`${JSON.stringify({ schema: 'rig-create/direction@3', take: { duration: 4, loop: true } }, null, 2)}\n`);
  writeFileSync(join(badDirectionRoot, 'specs/direction/direction.json'), badDirectionBytes);
  const badDirectionProject = JSON.parse(readFileSync(join(badDirectionRoot, 'project.json'), 'utf8')) as JsonObject;
  const badDirNode = (badDirectionProject.current as JsonObject).direction as JsonObject;
  badDirNode.built_from = asArray(badDirNode.built_from).filter(isObject).map(entry =>
    entry.path === 'specs/direction/direction.json'
      ? { path: 'specs/direction/direction.json', sha256: jobHash(badDirectionBytes) }
      : entry,
  );
  writeFileSync(join(badDirectionRoot, 'project.json'), `${JSON.stringify(badDirectionProject, null, 2)}\n`);
  const beforeBadDirection = treeDigest(badDirectionRoot);

  const badDirectionResult = await runCli(badDirectionRoot, [
    'job', 'open', badDirectionRoot, '--reviewer', 'synthetic-owner', '--role', 'owner', '--current', 'direction',
  ]);
  expect(badDirectionResult.exit).toBe(1);
  expect(badDirectionResult.stderr).toStartWith('JOB_PUBLICATION_INVALID: project.json.current.direction:');
  expect(treeDigest(badDirectionRoot)).toEqual(beforeBadDirection);
  expect(existsSync(jobHostStateRoot(badDirectionRoot))).toBe(false);
});

test('#1392 current parts preserves the manifest for projects without a registered painting', () => {
  const root = cloneExampleCurrent();
  const record = readFileSync(join(root, 'project.json'));
  const project = JSON.parse(record.toString('utf8')) as JsonObject;
  const recordHash = jobHash(record);
  const withoutPainting = inspectCurrentPublication(root, { ...project, inputs: [] }, 'parts', recordHash);
  const withPainting = inspectCurrentPublication(root, project, 'parts', recordHash);
  expect(JSON.parse(withoutPainting.manifestBytes.toString('utf8'))).not.toHaveProperty('producer');
  expect(withoutPainting.manifestBytes.equals(withPainting.legacyManifest!.bytes)).toBe(true);
});

test('#1392 a painting without its recorded assembly config keeps the legacy parts view', () => {
  const root = cloneExampleCurrent();
  const record = readFileSync(join(root, 'project.json'));
  const project = JSON.parse(record.toString('utf8')) as JsonObject;
  const recordHash = jobHash(record);
  const { legacyManifest } = inspectCurrentPublication(root, project, 'parts', recordHash);
  rmSync(join(root, 'specs/rig/assemble.json'));
  const { manifestBytes } = inspectCurrentPublication(root, project, 'parts', recordHash);
  expect(manifestBytes.equals(legacyManifest!.bytes)).toBe(true);
});

test('#1392 the publication reader seals the actual retained pre-source manifest', async () => {
  const root = cloneExampleCurrent();
  const record = readFileSync(join(root, 'project.json'));
  const project = JSON.parse(record.toString('utf8')) as JsonObject;
  const recordHash = jobHash(record);
  const inspection = inspectCurrentPublication(root, project, 'parts', recordHash);
  const { bytes, closureFiles } = inspection.legacyManifest!;
  writeCurrentManifest(root, { ...inspection, closureFiles, manifestBytes: bytes });

  const context = await readPublished({
    root,
    record: { path: 'project.json', sha256: recordHash },
    result: { path: CURRENT_LIVE_MANIFEST, selector: { kind: 'current', output: 'parts', record: recordHash } as never },
  });
  expect(context.files).toContainEqual({ path: CURRENT_LIVE_MANIFEST, sha256: jobHash(bytes) });
  expect(context.files?.some(file => file.path === 'specs/rig/assemble.json')).toBe(false);
});

test('prepareCurrentManifest, readPublished, commitCurrentPublication, and publicationVersionHash obey the current contract', async () => {
  const gitRoot = cloneExampleCurrent({ git: true });
  const recordBytes = readFileSync(join(gitRoot, 'project.json'));
  const recordHash = jobHash(recordBytes);
  const project = JSON.parse(recordBytes.toString('utf8')) as JsonObject;

  // 1. Parts manifest + context + commit binding.
  const partsPrepared = prepareCurrentManifest(gitRoot, project, 'parts', recordHash);
  expect(partsPrepared.path).toBe(CURRENT_LIVE_MANIFEST);
  const partsCommit = commitCurrentPublication(gitRoot, 'parts', recordHash, partsPrepared.closurePaths);
  expect(partsCommit.warning).toBeUndefined();
  expect(partsCommit.commit).toMatch(/^[a-f0-9]{40}$/);

  const partsManifest = JSON.parse(readFileSync(join(gitRoot, CURRENT_LIVE_MANIFEST), 'utf8')) as JsonObject;
  expect(partsManifest).toMatchObject({
    schema: 'rig-review/1',
    id: 'create',
    revision: recordHash.slice(0, 12),
    title: 'current parts',
    producer: { config: 'specs/rig/assemble.json', parts: 'outputs/parts/rig', source: 'inputs/painting.png' },
    animations: [],
    checkpoints: [],
    authoring: [],
    panels: {
      schema: 'rig-review/panels@1',
      left: ['parts.list'],
      stage: ['parts.canvas'],
      toolbar: ['parts.layers'],
      side: ['parts.issues', 'act.submit'],
    },
  });
  expect(Object.hasOwn(partsManifest, 'model')).toBe(false);
  expect(Object.hasOwn(partsManifest, 'direction')).toBe(false);

  const partsSelector = { kind: 'current' as const, output: 'parts' as const, record: recordHash };
  const partsContext = await readPublished({
    root: gitRoot,
    record: { path: 'project.json', sha256: recordHash },
    result: { path: CURRENT_LIVE_MANIFEST, selector: partsSelector as never },
  });
  expect(partsContext).toMatchObject({
    selector: partsSelector,
    plan: null,
    subjects: [],
    commit: partsCommit.commit,
  });
  expect(partsContext.parts).not.toBeNull();
  expect(partsContext.files?.some(file => file.path === 'specs/rig/assemble.json')).toBe(true);
  expect(partsContext.partIds.length).toBeGreaterThan(0);
  for (const forbidden of ['previousDraft', 'previousBuild', 'answeredDirectionFeedback', 'chestLandmarks', 'checkpointEvidence']) {
    expect(Object.hasOwn(partsContext, forbidden)).toBe(false);
  }

  // 2. Rig manifest + context + versionHash stability across project.json edits.
  const rigPrepared = prepareCurrentManifest(gitRoot, project, 'rig', recordHash);
  const rigCommit = commitCurrentPublication(gitRoot, 'rig', recordHash, rigPrepared.closurePaths);
  expect(rigCommit.warning).toBeUndefined();
  expect(rigCommit.commit).toMatch(/^[a-f0-9]{40}$/);

  const rigManifest = JSON.parse(readFileSync(join(gitRoot, CURRENT_LIVE_MANIFEST), 'utf8')) as JsonObject;
  expect(rigManifest).toMatchObject({
    schema: 'rig-review/1',
    id: 'create',
    revision: recordHash.slice(0, 12),
    title: 'current rig',
    model: 'outputs/rig/check/build/skeleton.model.json',
    animations: [],
    checkpoints: [],
    authoring: [],
  });
  expect(Object.hasOwn(rigManifest, 'direction')).toBe(false);

  const rigSelector = { kind: 'current' as const, output: 'rig' as const, record: recordHash };
  const rigContext = await readPublished({
    root: gitRoot,
    record: { path: 'project.json', sha256: recordHash },
    result: { path: CURRENT_LIVE_MANIFEST, selector: rigSelector as never },
  });
  expect(rigContext).toMatchObject({
    selector: rigSelector,
    plan: null,
    parts: null,
    subjects: [],
    partIds: [],
    commit: rigCommit.commit,
  });

  const beforeVersionHash = publicationVersionHash(recordBytes, { path: CURRENT_LIVE_MANIFEST, selector: rigSelector });
  const editedProject = { ...project, title: 'Edited title without touching rig files' };
  const editedBytes = Buffer.from(`${JSON.stringify(editedProject, null, 2)}\n`);
  expect(publicationVersionHash(editedBytes, { path: CURRENT_LIVE_MANIFEST, selector: rigSelector })).toBe(beforeVersionHash);

  // 2b. Direction manifest + context + no scene + versionHash tracks specs/direction/direction.json.
  const directionPrepared = prepareCurrentManifest(gitRoot, project, 'direction', recordHash);
  expect(directionPrepared.closurePaths).toContain('specs/direction/direction.json');
  const directionCommit = commitCurrentPublication(gitRoot, 'direction', recordHash, directionPrepared.closurePaths);
  expect(directionCommit.warning).toBeUndefined();
  expect(directionCommit.commit).toMatch(/^[a-f0-9]{40}$/);

  const directionManifest = JSON.parse(readFileSync(join(gitRoot, CURRENT_LIVE_MANIFEST), 'utf8')) as JsonObject;
  expect(directionManifest).toMatchObject({
    schema: 'rig-review/1',
    id: 'create',
    revision: recordHash.slice(0, 12),
    title: 'current direction',
    model: 'outputs/direction/check/build/skeleton.model.json',
    direction: 'specs/direction/direction.json',
    animations: [],
    checkpoints: [],
    authoring: [],
  });
  expect(Object.hasOwn(directionManifest, 'scene')).toBe(false);

  const directionSelector = { kind: 'current' as const, output: 'direction' as const, record: recordHash };
  const directionContext = await readPublished({
    root: gitRoot,
    record: { path: 'project.json', sha256: recordHash },
    result: { path: CURRENT_LIVE_MANIFEST, selector: directionSelector as never },
  });
  expect(directionContext).toMatchObject({
    selector: directionSelector,
    plan: null,
    parts: null,
    subjects: [],
    partIds: [],
    commit: directionCommit.commit,
  });
  expect(directionContext.files).toContainEqual({
    path: 'specs/direction/direction.json',
    sha256: jobHash(readFileSync(join(gitRoot, 'specs/direction/direction.json'))),
  });
  for (const forbidden of ['previousDraft', 'previousBuild', 'answeredDirectionFeedback', 'chestLandmarks', 'checkpointEvidence']) {
    expect(Object.hasOwn(directionContext, forbidden)).toBe(false);
  }
  const beforeDirectionVersionHash = publicationVersionHash(recordBytes, { path: CURRENT_LIVE_MANIFEST, selector: directionSelector });
  expect(publicationVersionHash(editedBytes, { path: CURRENT_LIVE_MANIFEST, selector: directionSelector })).toBe(beforeDirectionVersionHash);
  const specEditedProject = structuredClone(project);
  const specDirNode = (specEditedProject.current as JsonObject).direction as JsonObject;
  specDirNode.built_from = asArray(specDirNode.built_from).filter(isObject).map(entry =>
    entry.path === 'specs/direction/direction.json' ? { path: 'specs/direction/direction.json', sha256: 'f'.repeat(64) } : entry,
  );
  const specEditedBytes = Buffer.from(`${JSON.stringify(specEditedProject, null, 2)}\n`);
  expect(publicationVersionHash(specEditedBytes, { path: CURRENT_LIVE_MANIFEST, selector: directionSelector })).not.toBe(beforeDirectionVersionHash);

  // 3. Non-git directory warns PROJECT_NOT_IN_GIT and omits commit without blocking readPublished.
  const noGitRoot = cloneExampleCurrent({ git: false });
  const noGitBytes = readFileSync(join(noGitRoot, 'project.json'));
  const noGitHash = jobHash(noGitBytes);
  const noGitProject = JSON.parse(noGitBytes.toString('utf8')) as JsonObject;
  const noGitPrepared = prepareCurrentManifest(noGitRoot, noGitProject, 'rig', noGitHash);
  const noGitCommit = commitCurrentPublication(noGitRoot, 'rig', noGitHash, noGitPrepared.closurePaths);
  expect(noGitCommit).toMatchObject({
    warning: { code: 'PROJECT_NOT_IN_GIT', path: 'project.json' },
  });
  expect(noGitCommit.commit).toBeUndefined();
  const noGitContext = await readPublished({
    root: noGitRoot,
    record: { path: 'project.json', sha256: noGitHash },
    result: { path: CURRENT_LIVE_MANIFEST, selector: { kind: 'current', output: 'rig', record: noGitHash } as never },
  });
  expect(Object.hasOwn(noGitContext, 'commit')).toBe(false);

  // 4. Failed git commit warns PROJECT_COMMIT_FAILED and omits commit when HEAD does not hold the edited project.json.
  writeFileSync(join(gitRoot, 'project.json'), editedBytes);
  const editedHash = jobHash(editedBytes);
  const editedPrepared = prepareCurrentManifest(gitRoot, editedProject, 'rig', editedHash);
  writeFileSync(join(gitRoot, '.git/index.lock'), 'locked\n');
  try {
    const failedCommit = commitCurrentPublication(gitRoot, 'rig', editedHash, editedPrepared.closurePaths);
    expect(failedCommit).toMatchObject({
      warning: { code: 'PROJECT_COMMIT_FAILED', path: 'project.json' },
    });
    expect(failedCommit.commit).toBeUndefined();
    const failedContext = await readPublished({
      root: gitRoot,
      record: { path: 'project.json', sha256: editedHash },
      result: { path: CURRENT_LIVE_MANIFEST, selector: { kind: 'current', output: 'rig', record: editedHash } as never },
    });
    expect(Object.hasOwn(failedContext, 'commit')).toBe(false);
  } finally {
    rmSync(join(gitRoot, '.git/index.lock'), { force: true });
  }
});

test('readPublished omits commit when a matching pending current entry has no commit even if HEAD holds the same project.json', async () => {
  const gitRoot = cloneExampleCurrent({ git: true });
  const recordBytes = readFileSync(join(gitRoot, 'project.json'));
  const recordHash = jobHash(recordBytes);
  const project = JSON.parse(recordBytes.toString('utf8')) as JsonObject;

  // 1. Publish and commit `current parts` so HEAD holds the exact `project.json` (`recordHash`) and the parts manifest.
  const partsPrepared = prepareCurrentManifest(gitRoot, project, 'parts', recordHash);
  const partsCommit = commitCurrentPublication(gitRoot, 'parts', recordHash, partsPrepared.closurePaths);
  expect(partsCommit.warning).toBeUndefined();
  expect(partsCommit.commit).toMatch(/^[a-f0-9]{40}$/);

  // 2. Without modifying `project.json`, prepare `current rig` while `.git/index.lock` forces PROJECT_COMMIT_FAILED.
  const rigPrepared = prepareCurrentManifest(gitRoot, project, 'rig', recordHash);
  const binding: WriterBinding = {
    schema: 'rig-create/job-binding@1',
    identity: currentJobIdentity({
      root: gitRoot,
      stateDir: join(jobHostStateRoot(gitRoot), 'host'),
      fingerprint: 'rig-create/live-review/1',
      reviewer: { id: 'synthetic-owner', role: 'owner' },
      publicationMode: 'record-and-package',
    }, gitRoot),
    jobId: 'synthetic-job',
    origin: 'http://127.0.0.1:9',
    fetchCapability: 'cap',
    listenerIncarnation: 'incarnation',
  };
  writePrivateJson(join(gitRoot, JOB_BINDING_FILE), binding, true);

  writeFileSync(join(gitRoot, '.git/index.lock'), 'locked\n');
  try {
    const failedRigCommit = commitCurrentPublication(gitRoot, 'rig', recordHash, rigPrepared.closurePaths);
    expect(failedRigCommit).toMatchObject({
      warning: { code: 'PROJECT_COMMIT_FAILED', path: 'project.json' },
    });
    expect(failedRigCommit.commit).toBeUndefined();

    const rigSelector = { kind: 'current' as const, output: 'rig' as const, record: recordHash };
    const pending = enqueuePublication(
      gitRoot,
      binding,
      { path: CURRENT_LIVE_MANIFEST, selector: rigSelector },
      undefined,
      failedRigCommit.commit,
    );
    expect(pending.commit).toBeUndefined();

    const rigContext = await readPublished({
      root: gitRoot,
      record: { path: 'project.json', sha256: recordHash },
      result: { path: CURRENT_LIVE_MANIFEST, selector: rigSelector as never },
    });
    expect(Object.hasOwn(rigContext, 'commit')).toBe(false);
    expect(rigContext.commit).toBeUndefined();
  } finally {
    rmSync(join(gitRoot, '.git/index.lock'), { force: true });
  }
});

test.each(['duplicate', 'traversal'] as const)('#1676 job open rejects a %s rig binding without replacing the Parts manifest', async mode => {
  const root = cloneExampleCurrent();
  const file = join(root, 'project.json');
  const bytes = readFileSync(file);
  const project = JSON.parse(bytes.toString()) as JsonObject;
  prepareCurrentManifest(root, project, 'parts', jobHash(bytes));
  const live = join(root, CURRENT_LIVE_MANIFEST);
  const prior = readFileSync(live);
  const rig = (project.current as JsonObject).rig as JsonObject;
  const files = rig.files as JsonObject[];
  if (mode === 'duplicate') files.splice(1, 0, files[0]!);
  else files[1]!.path = 'outputs/rig/../parts/rig/parts.json';
  writeFileSync(file, JSON.stringify(project));
  const before = treeDigest(root);

  const result = await runCli(root, [
    'job', 'open', root, '--reviewer', 'owner', '--role', 'owner', '--current', 'rig',
  ]);
  expect(result.exit, result.stderr).toBe(1);
  expect(result.stderr).toStartWith('CURRENT_MALFORMED: current.rig.files[1]:');
  expect(readFileSync(live)).toEqual(prior);
  expect(treeDigest(root)).toEqual(before);
  expect(readWriterBinding(root)).toBeNull();
  expect(existsSync(jobHostStateRoot(root))).toBe(false);
}, 15_000);
