import { beforeEach, expect, test } from 'bun:test';
import { randomUUID } from 'node:crypto';
import { readFileSync, realpathSync, rmSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { JOB_COMMENT_ONLY_ACT_SCHEMA, startJobHost } from '@rig-c/review/job-host';
import { asArray, isObject } from '../src/check.ts';
import { sha256 } from '../src/choices.ts';
import { commentCommand } from '../src/comment-act.ts';
import { CORRECTION_LEGACY_VIEW_SINCE } from '../src/corrections.ts';
import { GITIGNORE } from '../src/init.ts';
import {
acknowledgePublication,
enqueuePublication,
JOB_BINDING_FILE,
jobHash,
jobHostStateRoot,
readWriterBinding,writePrivateJson
} from '../src/job-outbox.ts';
import {
currentJobIdentity,
partsEnumerator,prepareLiveManifest,
readPublished,
readRecordPublished
} from '../src/job-publication.ts';
import { jobRuntimeExecArgv } from '../src/job-writer.ts';
import type { JsonObject } from '../src/templates.ts';
import { TEST_NOW } from './clock.ts';
import { copyWithRunningCreatePin } from './copied-create-pin.ts';
import { tempDir } from './helpers.ts';
import { runChild, TEST_CLI_CHILD_TIMEOUT_MS, testTimeoutWithChild } from './child-deadline.ts';
import { meshEdits } from './mesh-edit-fixture.ts';
import {
  PROJECT, UNRELATED, CLOCKED_CLI, type Repo, success, git, resetClock, tick, cli, bytes, put,
  putJson, makeRepo, head, plantUnrelated, fullState, assertCommittedStep, assertRefusedUnchanged,
} from './converted-writers-history-fixture.ts';

beforeEach(resetClock);

test('#1168 group 3: plan feedback and all plan step writers commit project.json with exact prefixes and preserve refused/replay states', () => {
  const repo = makeRepo();
  const unrelated = plantUnrelated(repo);
  let parent = head(repo);

  const source = 'inputs/painting.png';
  put(repo, source, readFileSync(join(import.meta.dir, '..', 'templates', 'example-current', source)));
  success(cli(repo, 'input', 'add', source, repo.dir, '--origin', 'synthetic source', '--painting'));
  parent = assertCommittedStep(repo, parent, 'input add', [PROJECT, source], unrelated);

  const planPath = 'plans/parts.md';
  put(repo, planPath, 'Build a standing idle character. Use core projection.\n');
  const proposal = JSON.parse(success(cli(repo, 'plan', 'propose', 'parts', repo.dir, '--file', planPath, '--by', 'agent', '--json'))) as { at: string };
  parent = assertCommittedStep(repo, parent, 'plan propose', [PROJECT, planPath], unrelated);

  // Refused plan feedback (missing plan for motion) leaves HEAD, index and tree unchanged.
  put(repo, 'scratch/feedback.txt', 'Looks good for parts.\n');
  assertRefusedUnchanged(repo, [
    'plan', 'feedback', 'motion', repo.dir, '--words-file', 'scratch/feedback.txt',
    '--by', 'synthetic-owner', '--said-at', new Date(TEST_NOW).toISOString(), '--relayed-by', 'agent',
  ], 'STEP_PLAN_MISSING');

  success(cli(repo,
    'plan', 'feedback', 'parts', repo.dir, '--words-file', 'scratch/feedback.txt',
    '--by', 'synthetic-owner', '--said-at', proposal.at, '--relayed-by', 'agent',
  ));
  parent = assertCommittedStep(repo, parent, 'plan feedback', [PROJECT], unrelated);

  // Record step-plan values so rig plan steps have answered rests_on guides.
  put(repo, 'scratch/reason.txt', 'Follow the proposed synthetic plan.\n');
  put(repo, 'scratch/rig-type.json', '"character.idle"\n');
  put(repo, 'scratch/rig-quote.txt', 'Build a standing idle character.\n');
  success(cli(repo, 'interview-decision', 'rig_type', repo.dir, '--by', 'agent', '--reasoning-file', 'scratch/reason.txt',
    '--value-file', 'scratch/rig-type.json', '--plan-quote-file', 'scratch/rig-quote.txt'));
  parent = assertCommittedStep(repo, parent, 'interview-decision', [PROJECT], unrelated);

  put(repo, 'scratch/assemble.json', '{"project":"core"}\n');
  put(repo, 'scratch/assemble-quote.txt', 'Use core projection.\n');
  success(cli(repo, 'interview-decision', 'assemble', repo.dir, '--by', 'agent', '--reasoning-file', 'scratch/reason.txt',
    '--value-file', 'scratch/assemble.json', '--plan-quote-file', 'scratch/assemble-quote.txt'));
  parent = assertCommittedStep(repo, parent, 'interview-decision', [PROJECT], unrelated);

  // Refused plan add (unknown rests-on) leaves HEAD, index and tree unchanged.
  assertRefusedUnchanged(repo, [
    'plan', 'add', 'assemble', repo.dir, '--by', 'agent', '--phase', 'rig', '--order', '1',
    '--does', 'Assemble parts.', '--produces', 'Parts output.', '--rests-on', 'unknown_guide',
    '--bar', 'Parts check passes with <= 0 refusals.',
  ], 'STEP_BASIS_UNKNOWN');

  // Dirty project.json refuses before writing.
  const cleanProject = bytes(repo, PROJECT);
  put(repo, PROJECT, `${cleanProject.toString().trimEnd()}\n\n`);
  assertRefusedUnchanged(repo, [
    'plan', 'add', 'assemble', repo.dir, '--by', 'agent', '--phase', 'rig', '--order', '1',
    '--does', 'Assemble parts.', '--produces', 'Parts output.', '--rests-on', 'assemble',
    '--bar', 'Parts check passes with <= 0 refusals.',
  ], 'PROJECT_COMMIT_DIRTY');
  put(repo, PROJECT, cleanProject);

  // plan add
  success(cli(repo,
    'plan', 'add', 'assemble', repo.dir, '--by', 'agent', '--phase', 'rig', '--order', '1',
    '--does', 'Assemble parts.', '--produces', 'Parts output.', '--rests-on', 'assemble',
    '--bar', 'Parts check passes with <= 0 refusals.',
  ));
  parent = assertCommittedStep(repo, parent, 'plan add', [PROJECT], unrelated);

  // plan revise
  success(cli(repo, 'plan', 'revise', 'assemble', repo.dir, '--by', 'agent', '--does', 'Assemble revised synthetic parts.'));
  parent = assertCommittedStep(repo, parent, 'plan revise', [PROJECT], unrelated);

  // plan bar-amend + unchanged replay
  put(repo, 'scratch/bar-reason.txt', 'Owner narrowed the numeric bar.\n');
  put(repo, 'scratch/bar-quote.txt', 'Keep parts check refusals = 0.\n');
  put(repo, 'scratch/bar-text.txt', 'Parts check exits with refusals = 0.');
  const barAmendArgs = [
    'plan', 'bar-amend', 'assemble', repo.dir, '--by', 'operator',
    '--reason-file', 'scratch/bar-reason.txt', '--quote-file', 'scratch/bar-quote.txt', '--bar-file', 'scratch/bar-text.txt',
  ];
  success(cli(repo, ...barAmendArgs));
  parent = assertCommittedStep(repo, parent, 'plan bar-amend', [PROJECT], unrelated);
  const beforeBarReplay = fullState(repo);
  success(cli(repo, ...barAmendArgs));
  expect(fullState(repo)).toEqual(beforeBarReplay);

  // The retired checkpoint withdrawal leaves HEAD, index and tree unchanged.
  put(repo, 'scratch/cp-reason.txt', 'Owner asked to skip the intermediate checkpoint.\n');
  put(repo, 'scratch/cp-quote.txt', 'Proceed without stopping at assemble checkpoint.\n');
  assertRefusedUnchanged(repo, [
    'plan', 'checkpoint-withdraw', 'assemble', repo.dir, '--by', 'operator',
    '--reason-file', 'scratch/cp-reason.txt', '--quote-file', 'scratch/cp-quote.txt',
  ], 'PLAN_OPTION_INVALID');

  // plan replace
  success(cli(repo,
    'plan', 'replace', 'assemble', repo.dir, '--by', 'agent', '--phase', 'rig', '--order', '1',
    '--does', 'Assemble replaced parts.', '--produces', 'Replaced parts output.', '--rests-on', 'assemble',
    '--bar', 'Parts check exits with refusals = 0.',
  ));
  parent = assertCommittedStep(repo, parent, 'plan replace', [PROJECT], unrelated);

  // plan remove
  success(cli(repo, 'plan', 'remove', 'assemble', repo.dir, '--by', 'agent'));
  assertCommittedStep(repo, parent, 'plan remove', [PROJECT], unrelated);

  // A retained enabled checkpoint also refuses a new withdrawal without changes.
  const seeded = JSON.parse(bytes(repo, PROJECT).toString('utf8')) as JsonObject;
  const atIso = new Date(TEST_NOW - 1_000).toISOString();
  (seeded.plan as JsonObject).steps = [{
    id: 'assemble', phase: 'rig', order: 1, does: 'Assemble parts.', produces: 'Parts output.',
    rests_on: ['assemble'], bar: 'Parts check exits with refusals = 0.', checkpoint_proposed: true,
    checkpoint: { delegated: false, by: 'synthetic-owner', at: atIso, verbatim: 'Keep checkpoint.', value: true },
    status: 'in-progress', drafted_at: atIso,
  }];
  const cpRepo = makeRepo(seeded);
  put(cpRepo, source, readFileSync(join(import.meta.dir, '..', 'templates', 'example-current', source)));
  put(cpRepo, planPath, 'Build a standing idle character. Use core projection.\n');
  git(cpRepo, 'add', '--', source, planPath);
  git(cpRepo, 'commit', '-qm', 'Seed inputs and plan');
  plantUnrelated(cpRepo);
  put(cpRepo, 'scratch/cp-reason.txt', 'Owner asked to skip the intermediate checkpoint.\n');
  put(cpRepo, 'scratch/cp-quote.txt', 'Proceed without stopping at assemble checkpoint.\n');
  const withdrawArgs = [
    'plan', 'checkpoint-withdraw', 'assemble', cpRepo.dir, '--by', 'operator',
    '--reason-file', 'scratch/cp-reason.txt', '--quote-file', 'scratch/cp-quote.txt',
  ];
  assertRefusedUnchanged(cpRepo, withdrawArgs, 'PLAN_OPTION_INVALID');
}, testTimeoutWithChild(30_000));

test('#1168 group 4: comment ingest and comment close commit exact paths, list in history, and leave unrelated/refused/replay states intact', async () => {
  const repo = makeRepo();
  repo.dir = realpathSync(repo.dir);
  const jobId = 'synthetic-comment-history-job';
  const origin = 'http://127.0.0.1:43199';
  const project = JSON.parse(bytes(repo, PROJECT).toString('utf8')) as JsonObject;
  project.review_job = { jobId, origin };
  putJson(repo, PROJECT, project);
  const modelPath = 'specs/rig/config.json';
  put(repo, modelPath, '{"bones":[]}\n');
  git(repo, 'add', '--', PROJECT, modelPath);
  git(repo, 'commit', '-qm', 'Seed job binding and config');

  const identity = currentJobIdentity({
    root: repo.dir, stateDir: 'unused-private-state', fingerprint: 'synthetic',
    reviewer: { id: 'synthetic-owner', role: 'owner' },
  }, repo.dir);
  writePrivateJson(join(repo.dir, JOB_BINDING_FILE), {
    schema: 'rig-create/job-binding@1', identity, jobId, origin, fetchCapability: 'synthetic-grant',
  }, true);

  const unrelated = plantUnrelated(repo);
  let parent = head(repo);
  const recordHash = jobHash(bytes(repo, PROJECT));
  const initialConfigSha = sha256(bytes(repo, modelPath));
  const act: JsonObject = {
    schema: JOB_COMMENT_ONLY_ACT_SCHEMA,
    actId: 'act-comment-1',
    jobId,
    publicationId: 'pub-1',
    kind: 'comments',
    at: new Date(tick()).toISOString(),
    authority: { actor: 'human', channel: 'review-ui', reviewer: { id: 'synthetic-owner', role: 'owner' } },
    source: {
      sourceHash: '1'.repeat(64), projectHash: recordHash,
      package: { id: 'pkg', revision: '1' }, selector: null,
      model: { path: modelPath, sha256: initialConfigSha },
      direction: null, optionSet: null, appliedResult: null, plan: null, parts: null, commit: parent,
    },
    value: { comments: [{ text: 'Tighten the synthetic config.' }] },
  };
  const actBytes = JSON.stringify(act);
  const actSha = jobHash(actBytes);

  // Refused comment ingest (empty comments) leaves HEAD, index and tree unchanged.
  const badAct = { ...act, value: { comments: [] } };
  const beforeBadIngest = fullState(repo);
  expect(() => commentCommand(['--from-review', 'act-comment-1', repo.dir], tick(), { fetch: () => ({ bytes: JSON.stringify(badAct) }) }))
    .toThrow(expect.objectContaining({ code: 'REVIEW_ACT_INVALID' }));
  expect(fullState(repo)).toEqual(beforeBadIngest);

  // Dirty project.json refuses before writing.
  const cleanProject = bytes(repo, PROJECT);
  put(repo, PROJECT, `${cleanProject.toString().trimEnd()}\n\n`);
  const beforeDirtyIngest = fullState(repo);
  expect(() => commentCommand(['--from-review', 'act-comment-1', repo.dir], tick(), { fetch: () => ({ bytes: actBytes }) }))
    .toThrow(expect.objectContaining({ code: 'PROJECT_COMMIT_DIRTY' }));
  expect(fullState(repo)).toEqual(beforeDirtyIngest);
  put(repo, PROJECT, cleanProject);

  // Valid comment ingest commits project.json with prefix `comment ingest:` and replay makes no commit.
  const ingested = commentCommand(['--from-review', 'act-comment-1', repo.dir, '--json'], tick(), { fetch: () => ({ bytes: actBytes }) });
  expect({ exit: ingested.exit, stderr: ingested.stderr }).toEqual({ exit: 0, stderr: undefined });
  parent = assertCommittedStep(repo, parent, 'comment ingest', [PROJECT], unrelated);

  const beforeReplayIngest = fullState(repo);
  const replayedIngest = commentCommand(['--from-review', 'act-comment-1', repo.dir, '--json'], tick(), { fetch: () => ({ bytes: actBytes }) });
  expect(replayedIngest.exit).toBe(0);
  expect(fullState(repo)).toEqual(beforeReplayIngest);

  // Refused comment close (unchanged saw sha256) leaves HEAD, index and tree unchanged.
  assertRefusedUnchanged(repo, [
    'comment', '--close', '0', repo.dir, '--act-sha256', actSha, '--after', `${modelPath}=${initialConfigSha}`,
  ], 'COMMENT_CLOSURE_INVALID');

  // Edit the bound config file and run comment --close: commits both project.json and the bound file.
  put(repo, modelPath, '{"bones":[{"name":"root"}]}\n');
  const afterConfigSha = sha256(bytes(repo, modelPath));
  const closeArgs = ['comment', '--close', '0', repo.dir, '--act-sha256', actSha, '--after', `${modelPath}=${afterConfigSha}`];
  success(cli(repo, ...closeArgs));
  parent = assertCommittedStep(repo, parent, 'comment close', [PROJECT, modelPath], unrelated);

  // Unchanged replay of comment --close makes no commit.
  const beforeReplayClose = fullState(repo);
  success(cli(repo, ...closeArgs));
  expect(fullState(repo)).toEqual(beforeReplayClose);

  // Mesh-carrying comment act commits project.json, retained act evidence, and written mesh-delta revision files while leaving MM unrelated untouched.
  const meshRoot = join(tempDir(), 'mesh-comment');
  copyWithRunningCreatePin(join(import.meta.dir, '../templates/example-chain/checkpoints/3-rig-review'), meshRoot);
  const meshDir = realpathSync(meshRoot);
  symlinkSync(join(import.meta.dir, '../node_modules'), join(meshDir, 'node_modules'), 'dir');
  const meshRepo: Repo = { dir: meshDir, env: repo.env };
  const workingConfig = 'working/config.json';
  const frozenConfig = 'evidence/v1/config-source.json';
  const portableConfig = 'derived/review/v1/config.json';
  const meshProject = JSON.parse(bytes(meshRepo, PROJECT).toString('utf8')) as JsonObject;
  const version = (meshProject.versions as JsonObject[])[0]!;
  const pkg = version.review_package as JsonObject;
  const rawConfig = JSON.parse(bytes(meshRepo, portableConfig).toString('utf8')) as JsonObject;
  const bust = { alpha: 0.25, apex_l: [74, 44], apex_r: [54, 44], bone_l: 'body', bone_r: 'body', cleavage: [64, 44] };
  const torsoMesh = (rawConfig.meshes as JsonObject).torso as JsonObject;
  (rawConfig.meshes as JsonObject).torso = {
    r: torsoMesh.r, segments: torsoMesh.segments,
    contour: { tolerance: 1, margin: 1, spacing: 4, bust },
  };
  const portableBytes = `${JSON.stringify(rawConfig, null, 2)}\n`;
  const workingBytes = `${JSON.stringify(rawConfig)}\n`;
  put(meshRepo, workingConfig, workingBytes);
  put(meshRepo, frozenConfig, workingBytes);
  put(meshRepo, portableConfig, portableBytes);
  put(meshRepo, 'evidence/v1/config.json', portableBytes);
  version.registration = { config_source: { path: frozenConfig, sha256: jobHash(workingBytes) } };
  const configSeal = { path: 'evidence/v1/config.json', sha256: jobHash(portableBytes) };
  (version.provenance as JsonObject).config = { ...configSeal, bytes: Buffer.byteLength(portableBytes) };
  pkg.config = configSeal;
  (pkg.files as JsonObject[]).find(row => row.path === 'config.json')!.sha256 = configSeal.sha256;
  putJson(meshRepo, PROJECT, meshProject);
  // Keep derived/ unignored so trackable mesh-delta revisions must be committed by comment ingest itself, not left untracked for baseline.
  put(meshRepo, '.gitignore', GITIGNORE.replace('/derived/\n', ''));
  put(meshRepo, UNRELATED, 'initial unrelated\n');
  git(meshRepo, 'init', '-q');
  git(meshRepo, 'config', '--local', 'user.name', 'Synthetic Writer');
  git(meshRepo, 'config', '--local', 'user.email', 'writer@example.test');
  git(meshRepo, 'add', '--', '.');
  git(meshRepo, 'commit', '-qm', 'Seed rig-review fixture for mesh comment');

  const hostState = jobHostStateRoot(meshDir);
  const meshIdentity = currentJobIdentity({
    root: meshDir, stateDir: hostState, fingerprint: 'rig-create/live-review/1',
    reviewer: { id: 'synthetic-owner', role: 'owner' },
    publicationMode: 'record-and-package',
  }, meshDir);
  let writerGrant: { jobId: string; origin: string; fetchCapability: string } | undefined;
  const host = await startJobHost({
    ...meshIdentity,
    partsEnumerator,
    readRecordPublished,
    readPublished: async input => {
      const ctx = await readPublished(input);
      return { ...ctx, subjects: [...ctx.subjects, { kind: 'review-verdict', stage: 'rig-review' }] };
    },
    installWriterBinding: grant => {
      writerGrant = grant;
    },
  });
  writePrivateJson(join(meshDir, JOB_BINDING_FILE), {
    schema: 'rig-create/job-binding@1',
    identity: meshIdentity,
    ...writerGrant!,
    listenerIncarnation: host.attachment!.listenerIncarnation,
  }, true);
  try {
    const boundRecord = JSON.parse(bytes(meshRepo, PROJECT).toString('utf8')) as JsonObject;
    boundRecord.review_job = { jobId: host.session.jobId, origin: host.origin };
    putJson(meshRepo, PROJECT, boundRecord);
    const livePath = prepareLiveManifest(meshDir, boundRecord, 1);
    git(meshRepo, 'add', '--', PROJECT, livePath);
    git(meshRepo, 'commit', '-qm', 'Bind live review job and manifest');

    const selector = { kind: 'rig' as const, version: 1 };
    const queued = enqueuePublication(meshDir, readWriterBinding(meshDir)!, { path: livePath, selector });
    const pubRes = await host.ports.handleJobApi(new Request(`${host.origin}/jobs/${host.session.jobId}/api`, {
      method: 'POST',
      headers: { authorization: `Bearer ${host.session.hostCredentials().agent}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        schema: 'rig-review/job-api@2', verb: 'publish', jobId: host.session.jobId,
        requestId: randomUUID(), expectedGeneration: host.session.status().generation, idempotencyKey: randomUUID(),
        result: { path: livePath, selector },
        freeze: { kind: 'producer-held', holdId: 'synthetic-freeze', record: { path: PROJECT, sha256: jobHash(bytes(meshRepo, PROJECT)) } },
      }),
    }));
    const pubJson = await pubRes.json() as { ok: boolean; value: JsonObject };
    expect(pubJson.ok).toBe(true);
    const pub = pubJson.value;
    acknowledgePublication(queued, String(pub.publicationId), Number(pub.generation), 'synthetic-req');
    rmSync(join(meshDir, '.rig-create-review/outbox'), { recursive: true, force: true });

    const uiHeaders = { origin: host.origin, 'X-Review-Capability': host.session.hostCredentials().ui, 'content-type': 'application/json' };
    const pageId = 'mesh-comment-page';
    const displayed = await host.ports.ackDisplayed(host.session.jobId, new Request(`${host.origin}/jobs/${host.session.jobId}/ui/displayed`, {
      method: 'POST', headers: uiHeaders,
      body: JSON.stringify({ publicationId: pub.publicationId, pageId, sourceHash: (pub.source as JsonObject).sourceHash }),
    }));
    if (!displayed.ok) throw new Error(displayed.error.code);

    const seed = (pub.chestLandmarks as JsonObject[])[0]!;
    const seedSource = seed.source as JsonObject;
    const seedFrame = seedSource.frame as JsonObject;
    const chestEdit = {
      attachment: seed.attachment, basis: 'setup',
      bust: { ...bust, apex_l: [75, 44] },
      skin: seed.skin, slot: seed.slot,
      source: { frame: { height: seedFrame.height, width: seedFrame.width }, hash: seedSource.hash },
    };
    const pubSource = pub.source as JsonObject;
    const submitted = await host.ports.commitUIAct(host.session.jobId, new Request(`${host.origin}/jobs/${host.session.jobId}/ui/acts`, {
      method: 'POST', headers: uiHeaders,
      body: JSON.stringify({
        publicationId: pub.publicationId,
        pageId,
        displayedNonce: displayed.value.displayedNonce,
        expectedGeneration: host.session.status().generation,
        submissionId: pageId,
        kind: 'comments',
        value: {
          comments: [{ text: 'Nudge torso hull and landmark.' }],
          carriers: [
            { kind: 'mesh-edits', file: pubSource.model, meshEdits: meshEdits(meshDir, pubSource) },
            { kind: 'chest-landmarks', file: pubSource.model, chestLandmarks: [{ edit: chestEdit, sha256: jobHash(JSON.stringify(chestEdit)) }] },
          ],
        },
      }),
    }));
    if (!submitted.ok) throw new Error(submitted.error.code);
    const meshActId = submitted.value.actId;
    const cutoff = Date.parse(CORRECTION_LEGACY_VIEW_SINCE);
    const meshActAt = new Date(cutoff - 2_000).toISOString();
    const meshReceiptAt = new Date(cutoff - 1).toISOString();
    // Serve the finalized fixture act with its historical date over the live CLI fetch route.
    const execute = host.session.execute.bind(host.session);
    host.session.execute = async (input, signal) => {
      const value = await execute(input, signal);
      if (input.verb === 'fetch-act' && input.actId === meshActId) {
        return { ...(value as typeof submitted.value), at: meshActAt };
      }
      return value;
    };

    const meshUnrelated = plantUnrelated(meshRepo);
    const meshParent = head(meshRepo);
    const beforeCorrections = asArray((JSON.parse(bytes(meshRepo, PROJECT).toString('utf8')) as JsonObject).corrections).length;

    const { stdout: meshStdout, stderr: meshStderr, code: meshExit } = await runChild(
      [process.execPath, ...jobRuntimeExecArgv(), CLOCKED_CLI, meshReceiptAt, 'comment', '--from-review', meshActId, meshDir, '--config', workingConfig, '--json'],
      { cwd: meshDir, env: meshRepo.env, timeoutMs: TEST_CLI_CHILD_TIMEOUT_MS },
    );
    expect({ exit: meshExit, stderr: meshStderr, ok: meshStdout.length > 0 }).toEqual({ exit: 0, stderr: '', ok: true });

    const afterMeshProject = JSON.parse(bytes(meshRepo, PROJECT).toString('utf8')) as JsonObject;
    const lastReceipt = asArray(afterMeshProject.review_acts).filter(isObject).at(-1)!;
    expect(lastReceipt).toMatchObject({ actId: meshActId, bytes: JSON.stringify({ ...submitted.value, at: meshActAt }) });
    const evidencePath = `evidence/v1/${String(lastReceipt.sha256)}.act.json`;
    const meshCorrections = asArray(afterMeshProject.corrections).slice(beforeCorrections).filter(isObject);
    for (const correction of meshCorrections) {
      expect(correction).toMatchObject({ at: meshActAt, closure: { at: meshReceiptAt } });
    }
    const meshFiles = meshCorrections.flatMap(row =>
      isObject(row.outcome) ? asArray(row.outcome.written).filter(isObject).map(w => String(w.path)) : []);
    expect(meshFiles.length).toBeGreaterThan(0);

    assertCommittedStep(meshRepo, meshParent, 'comment ingest', [PROJECT, evidencePath, ...meshFiles], meshUnrelated);
  } finally {
    host.stop();
    rmSync(jobHostStateRoot(meshDir), { recursive: true, force: true });
  }
}, 90_000);
