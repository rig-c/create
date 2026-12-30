import { expect, test } from 'bun:test';
import { cpSync, existsSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { JOB_COMMENT_ONLY_ACT_SCHEMA } from '@rig-c/review/job-host';
import { commentCommand } from '../src/comment-act.ts';
import { sha256 } from '../src/current.ts';
import { GITIGNORE } from '../src/init.ts';
import { JOB_BINDING_FILE, jobHash, writePrivateJson } from '../src/job-outbox.ts';
import { currentJobIdentity } from '../src/job-publication.ts';
import { jobRuntimeExecArgv } from '../src/job-writer.ts';
import { TEST_NOW } from './clock.ts';
import { arr, fixture, obj } from './fixtures.ts';
import { gitEnv, run, tempDir } from './helpers.ts';
import {
  PROJECT, CLOCKED_CLI, OPERATOR, type Repo, success, git, cli, cliArgv, commitFault,
  interruptedCommit, bytes, json, put, putJson, fixtureRepo, seed, head, scope, plantUnrelatedChanges,
  step, historyEntries,
} from './tool-write-history-fixture.ts';

test('#1168 baseline recovers bound assets across comment_closures, corrections, review_acts, and collection_binding', () => {
  // 9) comment_closures and 10) corrections and 11) review_acts (retained act + bust_config)
  const dir = realpathSync(fixture(p => {
    p.stage = 'parts-review';
    p.signoffs = arr(p.signoffs).filter(s => ['interview', 'plan-approved', 'parts'].includes(String(obj(s).stage)));
  }, 'example-numbered/example-project.json'));
  const repo = fixtureRepo(dir);
  const jobId = 'rec-job-1';
  const origin = 'http://127.0.0.1:43255';
  const rec = json(repo, PROJECT);
  rec.review_job = { jobId, origin };
  putJson(repo, PROJECT, rec);
  const modelPath = 'specs/rig/config.json';
  put(repo, modelPath, '{"bones":[]}\n');
  put(repo, '.gitignore', GITIGNORE);
  seed(repo);
  git(repo, 'config', '--local', 'user.name', 'History Fixture');
  git(repo, 'config', '--local', 'user.email', 'fixture@example.test');

  const identity = currentJobIdentity({
    root: dir, stateDir: 'unused-private-state', fingerprint: 'rec-fp',
    reviewer: { id: 'owner', role: 'owner' },
  }, dir);
  writePrivateJson(join(dir, JOB_BINDING_FILE), {
    schema: 'rig-create/job-binding@1', identity, jobId, origin, fetchCapability: 'cap-1',
  }, true);

  let parent = head(repo);
  const recordHash = jobHash(bytes(repo, PROJECT));
  const initialConfigSha = sha256(bytes(repo, modelPath));
  const actBytes = JSON.stringify({
    schema: JOB_COMMENT_ONLY_ACT_SCHEMA,
    actId: 'act-rec-1',
    jobId,
    publicationId: 'pub-1',
    kind: 'comments',
    at: new Date(TEST_NOW).toISOString(),
    authority: { actor: 'human', channel: 'review-ui', reviewer: { id: 'owner', role: 'owner' } },
    source: {
      sourceHash: '1'.repeat(64), projectHash: recordHash,
      package: { id: 'pkg', revision: '1' }, selector: null,
      model: { path: modelPath, sha256: initialConfigSha },
      direction: null, optionSet: null, appliedResult: null, plan: null, parts: null, commit: parent,
    },
    value: { comments: [{ text: 'Tighten config.' }] },
  });
  commentCommand(['--from-review', 'act-rec-1', dir], TEST_NOW, { fetch: () => ({ bytes: actBytes }) });
  parent = head(repo);
  const unrelated = plantUnrelatedChanges(repo);

  // 9) comment_closures.after[]
  put(repo, modelPath, '{"bones":["root"]}\n');
  const afterSha = sha256(bytes(repo, modelPath));
  const closeBefore = bytes(repo, PROJECT);
  const closeArgs = ['comment', '--close', '0', dir, '--act-sha256', jobHash(actBytes), '--after', `${modelPath}=${afterSha}`, '--reason', 'Fixed', '--by', 'agent'];
  const closeFailed = cli(commitFault(repo, 'comment close'), ...closeArgs);
  expect(closeFailed.code).toBe(1);
  expect(closeFailed.stderr).toMatch(/PROJECT_COMMIT_FAILED:/);
  expect(bytes(repo, PROJECT)).toEqual(closeBefore);
  expect(head(repo)).toBe(parent);
  interruptedCommit(repo, 'comment close', cliArgv(closeArgs));

  success(cli(repo, 'history', 'baseline', dir, '--by', OPERATOR));
  parent = step(repo, parent, /^history baseline: attribution unverified$/, [PROJECT, modelPath], unrelated);
  expect(historyEntries(repo)[0]).toMatchObject({ sha: parent, command: 'history baseline', files: [PROJECT, modelPath].sort() });

  // 10) corrections
  success(cli(repo, 'correction', '--adopt', dir));
  parent = head(repo);
  const partsManifestRel = 'evidence/corr-parts/parts.json';
  const partsImageRel = 'evidence/corr-parts/parts/body.png';
  put(repo, partsManifestRel, '{}\n');
  put(repo, partsImageRel, 'synthetic body part bytes');
  const manifestBinding = { path: partsManifestRel, sha256: sha256(bytes(repo, partsManifestRel)) };
  const imageBinding = { path: partsImageRel, sha256: sha256(bytes(repo, partsImageRel)) };
  const sortedInv = [manifestBinding, imageBinding].sort((a, b) => (a.path < b.path ? -1 : 1));
  put(repo, 'derived/parts-id.json', `${JSON.stringify({ kind: 'parts', manifest: manifestBinding, files: sortedInv })}\n`);
  put(repo, 'scratch/corr-words.txt', 'Trim the body silhouette edge.\n');
  const corrBefore = bytes(repo, PROJECT);
  const corrArgs = [
    'correction', 'record', dir, '--id', 'c-parts-1', '--path', 'described', '--stage', 'parts-review',
    '--parts-file', 'derived/parts-id.json', '--by', 'owner', '--verbatim-file', 'scratch/corr-words.txt',
  ];
  const corrFailed = cli(commitFault(repo, 'correction'), ...corrArgs);
  expect({ code: corrFailed.code, stderr: corrFailed.stderr }).toMatchObject({
    code: 1,
    stderr: expect.stringMatching(/PROJECT_COMMIT_FAILED:/),
  });
  expect(bytes(repo, PROJECT)).toEqual(corrBefore);
  expect(head(repo)).toBe(parent);
  interruptedCommit(repo, 'correction', cliArgv(corrArgs));

  success(cli(repo, 'history', 'baseline', dir, '--by', OPERATOR));
  parent = step(repo, parent, /^history baseline: attribution unverified$/, [PROJECT, partsImageRel, partsManifestRel], unrelated);
  expect(historyEntries(repo)[0]).toMatchObject({ sha: parent, command: 'history baseline', files: [PROJECT, partsImageRel, partsManifestRel].sort() });

  // 11) review_acts retained rig act + bust_config (saved just before a failed commit)
  const bustConfigRel = 'working/bust-config.json';
  const bustConfigBytes = '{"meshes":{"torso":{}}}\n';
  put(repo, bustConfigRel, bustConfigBytes);
  const rigActObj = {
    schema: JOB_COMMENT_ONLY_ACT_SCHEMA,
    actId: 'act-bust-1',
    jobId,
    publicationId: 'pub-rig',
    kind: 'comments',
    at: new Date(TEST_NOW).toISOString(),
    source: { selector: { kind: 'rig', version: 1 } },
    value: { comments: [{ text: 'Adjust bust landmark.' }] },
  };
  const rigActBytes = JSON.stringify(rigActObj);
  const rigActSha = sha256(Buffer.from(rigActBytes));
  const rigActRel = `evidence/v1/${rigActSha}.act.json`;
  put(repo, rigActRel, rigActBytes);
  const savedWithBust = json(repo, PROJECT);
  savedWithBust.review_acts = [
    ...arr(savedWithBust.review_acts),
    {
      schema: 'rig-create/review-act@1',
      kind: 'comments',
      jobId,
      actId: 'act-bust-1',
      bytes: rigActBytes,
      sha256: rigActSha,
      comment: 1,
      bust_config: { path: bustConfigRel, sha256: sha256(Buffer.from(bustConfigBytes)) },
    },
  ];
  putJson(repo, PROJECT, savedWithBust);

  success(cli(repo, 'history', 'baseline', dir, '--by', OPERATOR));
  parent = step(repo, parent, /^history baseline: attribution unverified$/, [PROJECT, bustConfigRel, rigActRel], unrelated);
  expect(historyEntries(repo)[0]).toMatchObject({ sha: parent, command: 'history baseline', files: [PROJECT, bustConfigRel, rigActRel].sort() });

  // 12) collection_binding
  const colRoot = join(tempDir(), 'baseline-col');
  const colEnv = gitEnv({ name: 'History Fixture', email: 'fixture@example.test' });
  success(run([process.execPath, ...jobRuntimeExecArgv(), CLOCKED_CLI, new Date(TEST_NOW).toISOString(), 'init', '--collection', colRoot, '--no-install'], tempDir(), colEnv));
  const colRepo: Repo = { dir: colRoot, env: colEnv };
  git(colRepo, 'config', '--local', 'user.name', 'History Fixture');
  git(colRepo, 'config', '--local', 'user.email', 'fixture@example.test');
  const memberDir = join(colRoot, 'members/alpha');
  cpSync(join(import.meta.dir, '../templates/example-current'), memberDir, { recursive: true });
  const memberRepo: Repo = { dir: memberDir, env: colEnv };
  const memberRec = json(memberRepo, PROJECT);
  memberRec.name = 'alpha';
  delete memberRec.collection;
  putJson(memberRepo, PROJECT, memberRec);
  const colRec = json(colRepo, 'collection.json');
  colRec.members = [{ name: 'alpha', project: 'members/alpha/project.json', input: null, note: null }];
  putJson(colRepo, 'collection.json', colRec);
  git(colRepo, 'add', '--', '.');
  git(colRepo, 'commit', '-qm', 'Seed collection member');
  const colInitial = head(colRepo);

  const cbOut = 'evidence/recovered-binding.json';
  const cbBefore = bytes(memberRepo, PROJECT);
  const cbArgs = ['collection-binding', memberDir, '--out', cbOut];
  const cbFailed = cli(commitFault(memberRepo, 'collection-binding'), ...cbArgs);
  expect(cbFailed.code).toBe(1);
  expect(cbFailed.stderr).toMatch(/PROJECT_COMMIT_FAILED:/);
  expect(bytes(memberRepo, PROJECT)).toEqual(cbBefore);
  expect(existsSync(join(memberDir, cbOut))).toBe(true);
  expect(git(colRepo, 'ls-files', '--stage', '--', `members/alpha/${cbOut}`)).toBe('');
  expect(head(colRepo)).toBe(colInitial);
  interruptedCommit(memberRepo, 'collection-binding', cliArgv(cbArgs));

  success(cli(memberRepo, 'history', 'baseline', memberDir, '--by', OPERATOR));
  const colRecovered = head(colRepo);
  expect(colRecovered).not.toBe(colInitial);
  expect(scope(colRepo)).toEqual([`members/alpha/${cbOut}`, 'members/alpha/project.json'].sort());
  expect(git(colRepo, 'show', `HEAD:members/alpha/${cbOut}`)).toBe(bytes(memberRepo, cbOut).toString());
  expect(historyEntries(memberRepo)[0]).toMatchObject({
    sha: colRecovered,
    command: 'history baseline',
    attribution: 'unverified',
    files: [cbOut, PROJECT].sort(),
  });
}, 30_000);
