import { beforeEach, expect, test } from 'bun:test';
import { cpSync, realpathSync, rmSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { JOB_COMMENT_ONLY_ACT_SCHEMA, type JobOwnerHost } from '@rig-c/review/job-host';
import { asArray } from '../src/check.ts';
import { sha256 } from '../src/choices.ts';
import { freshProjectRecord } from '../src/init.ts';
import { jobEvents } from '../src/job-acts.ts';
import { closeCreateJob, withdrawCreateJobAct } from '../src/job-close.ts';
import { openCreateJob, publishPending } from '../src/job-host.ts';
import {
enqueuePublication,
JOB_BINDING_FILE,
jobHash,
jobHostStateRoot,
readWriterBinding,
reconcilePublication,
writePrivateJson
} from '../src/job-outbox.ts';
import {
currentJobIdentity,prepareCurrentManifest
} from '../src/job-publication.ts';
import { jobRuntimeExecArgv } from '../src/job-writer.ts';
import { HISTORICAL_STAGE_VALUES, PROJECT_STAGE_ORDER, STAGE_VALUES } from '../src/stages.ts';
import type { JsonObject } from '../src/templates.ts';
import { TEST_NOW } from './clock.ts';
import { copyLegacyCurrentExample, step } from './fixtures.ts';
import { gitEnv, tempDir } from './helpers.ts';
import { testTimeoutWithChild } from './child-deadline.ts';
import { copyLegacyPartsStatusFixture } from './legacy-parts-status-fixture.ts';
import {
  PROJECT, UNRELATED, CLOCKED_CLI, type Repo, success, git, resetClock, tick, cli, bytes, put,
  putJson, makeRepo, head, plantUnrelated, fullState, assertCommittedStep, assertRefusedUnchanged,
  assertClonedOwnerChat,
} from './converted-writers-history-fixture.ts';

beforeEach(resetClock);

test('#1168 group 7: pause, resume, advance, step-status, direction --adopt, record --adopt, job withdraw-act, and job close commit exact paths and preserve refused/no-op invariants', async () => {
  // 1) pause, resume, advance, and direction --adopt on the compact current fixture
  const curDir = join(tempDir(), 'group7-current');
  cpSync(join(import.meta.dir, '../templates/example-current'), curDir, { recursive: true });
  const repo: Repo = { dir: curDir, env: gitEnv({ name: 'Synthetic Writer', email: 'writer@example.test' }) };
  const curRecord = JSON.parse(bytes(repo, PROJECT).toString('utf8')) as JsonObject;
  curRecord.stage = 'parts';
  curRecord.signoffs = (curRecord.signoffs as JsonObject[]).filter(s => ['interview', 'plan-approved'].includes(String(s.stage)));
  curRecord.advances = [];
  delete (curRecord.current as JsonObject).rig;
  delete (curRecord.current as JsonObject).motion;
  delete (curRecord.current as JsonObject).direction;
  delete curRecord.scenes;
  delete curRecord.directions;
  delete curRecord.direction_contract;
  delete (curRecord.interview as JsonObject).rigging_context;
  for (const item of (((curRecord.interview as JsonObject).post as JsonObject).items as JsonObject[])) item.guide = null;
  for (const wp of ((curRecord.interview as JsonObject).waypoints as JsonObject[])) {
    if (['turn', 'meshes'].includes(String(wp.id))) wp.guide = null;
  }
  (curRecord.interview as JsonObject).step_plans = ((curRecord.interview as JsonObject).step_plans as JsonObject[])
    .filter(plan => plan.step === 'parts');
  (curRecord.plan as JsonObject).steps = ((curRecord.plan as JsonObject).steps as JsonObject[])
    .filter(step => ['seethrough', 'assemble'].includes(String(step.id)));
  putJson(repo, PROJECT, curRecord);
  put(repo, UNRELATED, 'initial unrelated\n');
  const partsCheckSaved = bytes(repo, 'evidence/parts-check.json');
  git(repo, 'init', '-q');
  git(repo, 'config', '--local', 'user.name', 'Synthetic Writer');
  git(repo, 'config', '--local', 'user.email', 'writer@example.test');
  git(repo, 'add', '--', '.');
  git(repo, 'rm', '-f', '--cached', '--', 'evidence/parts-check.json');
  git(repo, 'commit', '-qm', 'Seed current parts stage for group 7');
  put(repo, 'evidence/parts-check.json', partsCheckSaved);
  const unrelated = plantUnrelated(repo);
  let parent = head(repo);

  // pause & resume on current path (#1170): unsigned pause commits project.json -> repeat pause & wrong resume refuse -> resume commits
  put(repo, 'scratch/pause-words.txt', 'Pause parts stage temporarily.\n');
  assertRefusedUnchanged(repo, ['resume', 'parts', repo.dir, '--by', 'synthetic-owner', '--verbatim-file', 'scratch/pause-words.txt'], 'RESUME_NOT_PAUSED');
  assertRefusedUnchanged(repo, ['pause', repo.dir, '--by', 'agent', '--verbatim-file', 'scratch/pause-words.txt'], 'SIGNOFF_NOT_HUMAN');

  success(cli(repo, 'pause', repo.dir, '--by', 'synthetic-owner', '--verbatim-file', 'scratch/pause-words.txt'));
  parent = assertCommittedStep(repo, parent, 'pause', [PROJECT], unrelated);
  assertRefusedUnchanged(repo, ['pause', repo.dir, '--by', 'synthetic-owner', '--verbatim-file', 'scratch/pause-words.txt'], 'PAUSE_ALREADY_PAUSED');

  put(repo, 'scratch/resume-words.txt', 'Resume parts stage.\n');
  assertRefusedUnchanged(repo, ['resume', 'motion', repo.dir, '--by', 'synthetic-owner', '--verbatim-file', 'scratch/resume-words.txt'], 'RESUME_STAGE_MISMATCH');
  success(cli(repo, 'resume', 'parts', repo.dir, '--by', 'synthetic-owner', '--verbatim-file', 'scratch/resume-words.txt'));
  parent = assertCommittedStep(repo, parent, 'resume', [PROJECT], unrelated);

  // Compact routine progress refuses manual status writes. Retained rows still accept transitions.
  assertRefusedUnchanged(repo, ['step-status', 'seethrough', 'in-progress', repo.dir, '--by', 'agent'], 'STEP_STATUS_TRANSITION');
  const statusRepo: Repo = { ...repo, dir: join(tempDir(), 'group7-legacy-status') };
  copyLegacyPartsStatusFixture(statusRepo.dir);
  put(statusRepo, UNRELATED, 'initial unrelated\n');
  git(statusRepo, 'init', '-q');
  git(statusRepo, 'add', '--', '.');
  git(statusRepo, 'commit', '-qm', 'Seed retained Parts status repo');
  const statusUnrelated = plantUnrelated(statusRepo);
  let statusParent = head(statusRepo);
  assertRefusedUnchanged(statusRepo, ['step-status', 'seethrough', 'done', statusRepo.dir, '--by', 'agent'], 'STEP_STATUS_TRANSITION');
  for (const stepId of ['seethrough', 'assemble']) {
    for (const status of ['in-progress', 'done']) {
      success(cli(statusRepo, 'step-status', stepId, status, statusRepo.dir, '--by', 'agent'));
      statusParent = assertCommittedStep(statusRepo, statusParent, 'step-status', [PROJECT], statusUnrelated);
      const project = JSON.parse(bytes(statusRepo, PROJECT).toString('utf8')) as JsonObject;
      const row = step(project, stepId);
      expect(row.status).toBe(status);
      expect(asArray(row.status_history).at(-1)).toMatchObject({
        from_status: status === 'in-progress' ? 'pending' : 'in-progress', status, by: 'agent',
      });
    }
  }

  // advance: refused removed flag + valid advance with bound --parts-check commits project.json + evidence/parts-check.json
  assertRefusedUnchanged(repo, ['advance', 'rigging', repo.dir, '--by', 'agent'], 'ADVANCE_WORDS_REMOVED');
  success(cli(repo, 'advance', 'rigging', repo.dir, '--parts-check', 'evidence/parts-check.json', '--parts', 'outputs/parts/rig'));
  parent = assertCommittedStep(repo, parent, 'advance', [PROJECT, 'evidence/parts-check.json'], unrelated);
  const rigging = JSON.parse(bytes(repo, PROJECT).toString('utf8')) as JsonObject;
  expect(rigging).toMatchObject({ stage: 'rigging', stage_values: [...STAGE_VALUES] });
  expect(asArray(rigging.advances).slice(0, -1)).toEqual(curRecord.advances!);
  expect(asArray(rigging.advances).at(-1)).toMatchObject({ from_stage: 'parts', stage: 'rigging', order: PROJECT_STAGE_ORDER,
    parts_check: { path: 'evidence/parts-check.json', parts: 'outputs/parts/rig' } });

  // Plain advance back to parts commits only project.json.
  success(cli(repo, 'advance', 'parts', repo.dir));
  parent = assertCommittedStep(repo, parent, 'advance', [PROJECT], unrelated);
  const parts = JSON.parse(bytes(repo, PROJECT).toString('utf8')) as JsonObject;
  expect(asArray(parts.advances).at(-1)).toMatchObject({ from_stage: 'rigging', stage: 'parts', order: PROJECT_STAGE_ORDER });

  // direction --adopt: domain refusal + dirty refusal + adopt commit + unchanged retry makes no commit
  assertRefusedUnchanged(repo, ['direction', '--adopt', repo.dir, '--unknown'], 'DIRECTION_USAGE');
  const cleanBeforeDirAdopt = bytes(repo, PROJECT);
  put(repo, PROJECT, `${cleanBeforeDirAdopt.toString('utf8')}\n`);
  assertRefusedUnchanged(repo, ['direction', '--adopt', repo.dir], 'PROJECT_COMMIT_DIRTY');
  put(repo, PROJECT, cleanBeforeDirAdopt);

  success(cli(repo, 'direction', '--adopt', repo.dir));
  assertCommittedStep(repo, parent, 'direction adopt', [PROJECT], unrelated);

  const beforeDirAdoptRetry = fullState(repo);
  success(cli(repo, 'direction', '--adopt', repo.dir));
  expect(fullState(repo)).toEqual(beforeDirAdoptRetry);

  // 2) record parts|rig|motion|direction --adopt
  // These numbered outputs predate the four-step cursor. Preserve the historical Parts phase.
  const adoptRepo = makeRepo({
    ...freshProjectRecord('synthetic-adopt', TEST_NOW),
    stage: 'parts',
    stage_values: [...HISTORICAL_STAGE_VALUES],
  });
  git(adoptRepo, 'config', '--local', 'user.name', 'Synthetic Writer');
  git(adoptRepo, 'config', '--local', 'user.email', 'writer@example.test');
  const writeLegacy = (path: string, body: string) => {
    put(adoptRepo, path, body);
    return { path, sha256: sha256(Buffer.from(body)), bytes: Buffer.byteLength(body) };
  };
  const adoptRecord = JSON.parse(bytes(adoptRepo, PROJECT).toString('utf8')) as JsonObject;
  adoptRecord.versions = [
    {
      n: 4,
      kind: 'rig',
      at: '2026-10-01T00:00:00.000Z',
      built_by: 'synthetic-builder',
      built_with: { '@rig-c/parts': '2.57.0', '@rig-c/core': '3.8.1' },
      registration: {
        config_source: writeLegacy('evidence/v4/registration/config-source.json', '{}'),
        check_report: { ...writeLegacy('evidence/v4/registration/check.json', '{"spec":"rig-parts-check/1"}'), spec: 'rig-parts-check/1' },
      },
      outputs: [
        writeLegacy('outputs/v4/out/parts.json', '{}'),
        writeLegacy('outputs/v4/out/parts/body.png', 'synthetic part'),
        writeLegacy('outputs/v4/out/rig/run.json', '{"spec":"rig-run/1","command":"rig"}'),
        writeLegacy('outputs/v4/out/check/build/skeleton.model.json', '{"spec":"rigc-compiled/3"}'),
        writeLegacy('outputs/v4/out/check/build/run.json', '{"spec":"rigc-run/1","command":"build"}'),
        writeLegacy('outputs/v4/idle/frames.json', '{"spec":"rigc-frames/1","sets":[{"animation":"idle"}]}'),
      ],
    },
    {
      n: 7,
      kind: 'post',
      rig_version: 4,
      at: '2026-10-01T00:00:00.000Z',
      built_by: 'synthetic-builder',
      built_with: { '@rig-c/parts': '2.57.0', '@rig-c/core': '3.8.1' },
      outputs: [
        writeLegacy('outputs/v7/compose/check/build/skeleton.model.json', '{"spec":"rigc-compiled/3"}'),
      ],
    },
  ];
  putJson(adoptRepo, PROJECT, adoptRecord);
  git(adoptRepo, 'add', '--', '.');
  git(adoptRepo, 'commit', '-qm', 'Seed legacy versions for record --adopt');
  const adoptUnrelated = plantUnrelated(adoptRepo);
  let adoptParent = head(adoptRepo);

  for (const kind of ['parts', 'rig', 'motion', 'direction'] as const) {
    const args = ['record', kind, adoptRepo.dir, '--adopt'];
    const res = cli(adoptRepo, ...args);
    expect(res.code, `rig-create ${args.map(arg => JSON.stringify(arg)).join(' ')}\n${res.stderr}`).toBe(0);
    adoptParent = assertCommittedStep(adoptRepo, adoptParent, `record ${kind} adopt`, [PROJECT], adoptUnrelated);
    // Once current.<kind> exists, --adopt refuses and leaves HEAD/index/tree unchanged.
    assertRefusedUnchanged(adoptRepo, args, 'RECORD_ADOPT_CURRENT_EXISTS');
  }

  // 3) job withdraw-act and job close (with and without disposition)
  const jobRepo = makeRepo({ ...freshProjectRecord('synthetic-job-close', TEST_NOW), owner: { language: 'en' } });
  git(jobRepo, 'config', '--local', 'user.name', 'Synthetic Writer');
  git(jobRepo, 'config', '--local', 'user.email', 'writer@example.test');
  const canonicalDir = realpathSync(jobRepo.dir);
  jobRepo.dir = canonicalDir;
  const origin = 'http://127.0.0.1:43210';

  const installFakeBoundJob = (jobId: string, pendingActIds: string[]) => {
    const identity = currentJobIdentity({
      root: canonicalDir,
      stateDir: join(tempDir(), `state-${jobId}`),
      fingerprint: 'synthetic-close-fp',
      reviewer: { id: 'synthetic-owner', role: 'owner' },
    }, canonicalDir);
    const rec = JSON.parse(bytes(jobRepo, PROJECT).toString('utf8')) as JsonObject;
    rec.review_job = { jobId, origin };
    putJson(jobRepo, PROJECT, rec);
    git(jobRepo, 'add', '--', PROJECT);
    git(jobRepo, 'commit', '-qm', `Bind ${jobId}`, '--only', '--', PROJECT);
    writePrivateJson(join(canonicalDir, JOB_BINDING_FILE), {
      schema: 'rig-create/job-binding@1',
      identity,
      jobId,
      origin,
      fetchCapability: 'cap-fetch',
      listenerIncarnation: `inc-${jobId}`,
    }, true);

    let closed = false;
    const acts = pendingActIds.map(actId => ({
      schema: JOB_COMMENT_ONLY_ACT_SCHEMA,
      jobId,
      actId,
      publicationId: 'pub-1',
      at: new Date(TEST_NOW).toISOString(),
      authority: { actor: 'human', channel: 'review-ui', reviewer: { id: 'synthetic-owner', role: 'owner' } },
      kind: 'comments',
      source: {
        sourceHash: 'a'.repeat(64),
        projectHash: 'b'.repeat(64),
        selector: { kind: 'current', output: 'parts' },
        manifest: { path: 'review-live.json', sha256: 'c'.repeat(64) },
      },
      value: { comments: [{ id: 'c1', text: 'Synthetic pending comment.' }] },
    }));
    const startHost = async () => ({
      reused: true,
      origin,
      stop: () => {},
      session: {
        jobId,
        authorize: () => {},
        status: () => ({ generation: 1 }),
        hostCredentials: () => ({ agent: 'cap-agent', owner: 'cap-owner' }),
      },
      ports: {
        handleJobApi: async (req: Request) => {
          const body = await req.json() as { verb: string; after?: unknown };
          if (body.verb === 'next') {
            return Response.json({
              ok: true,
              value: body.after
                ? { status: 'timeout', cursor: 'end', events: [] }
                : { status: acts.length ? 'events' : 'timeout', cursor: 'end', events: acts.map(act => ({ type: 'act', act })) },
            });
          }
          if (body.verb === 'close') {
            closed = true;
            return Response.json({ ok: true, value: { closed: true } });
          }
          return Response.json({ ok: false });
        },
      },
    } as unknown as JobOwnerHost);
    return { startHost, isClosed: () => closed };
  };

  // 3a) job withdraw-act: refuses dirty project.json, then commits the record and relay file
  const job1 = installFakeBoundJob('job-withdraw-1', ['act-w1']);
  const jobUnrelated = plantUnrelated(jobRepo);
  let jobParent = head(jobRepo);

  const withdrawChat = 'evidence/withdraw-chat.txt';
  put(jobRepo, withdrawChat, 'Withdraw my earlier comment act.\n');
  const withdrawOpts = {
    '--by': 'synthetic-owner',
    '--owner-chat': join(canonicalDir, withdrawChat),
    '--said-at': new Date(TEST_NOW).toISOString(),
    '--relayed-by': 'synthetic-operator',
  };

  const cleanJob1 = bytes(jobRepo, PROJECT);
  // Stage an index-only edit on project.json while keeping working-tree bytes equal to original so PROJECT_COMMIT_DIRTY fires.
  put(jobRepo, PROJECT, `${cleanJob1.toString('utf8')}\n`);
  git(jobRepo, 'add', '--', PROJECT);
  put(jobRepo, PROJECT, cleanJob1);
  const beforeDirtyWithdraw = fullState(jobRepo);
  await expect(withdrawCreateJobAct(canonicalDir, 'act-w1', withdrawOpts, tick(), job1.startHost))
    .rejects.toMatchObject({ code: 'PROJECT_COMMIT_DIRTY' });
  expect(fullState(jobRepo)).toEqual(beforeDirtyWithdraw);
  git(jobRepo, 'reset', '-q', 'HEAD', '--', PROJECT);

  await withdrawCreateJobAct(canonicalDir, 'act-w1', withdrawOpts, tick(), job1.startHost);
  jobParent = assertCommittedStep(jobRepo, jobParent, 'job withdraw-act', [PROJECT, withdrawChat], jobUnrelated);
  assertClonedOwnerChat(jobRepo, withdrawChat);
  const retryChat = 'evidence/retry-chat.txt';
  put(jobRepo, retryChat, 'A retry must leave this file alone.\n');
  const retryOpts = { ...withdrawOpts, '--owner-chat': join(canonicalDir, retryChat) };
  const beforeRetryWithdraw = fullState(jobRepo);
  await expect(withdrawCreateJobAct(canonicalDir, 'act-w1', retryOpts, tick(), job1.startHost))
    .rejects.toMatchObject({ code: 'REVIEW_ACT_DISCARDED' });
  expect(fullState(jobRepo)).toEqual(beforeRetryWithdraw);

  // Plain close makes no commit even with dirty project.json.
  const dirtyBeforePlainClose = `${bytes(jobRepo, PROJECT).toString('utf8')}\n`;
  put(jobRepo, PROJECT, dirtyBeforePlainClose);
  const beforePlainClose = fullState(jobRepo);
  const closedPlain = await closeCreateJob(canonicalDir, job1.startHost, false, undefined, tick());
  expect(closedPlain).toEqual({ status: 'closed' });
  expect(job1.isClosed()).toBe(true);
  expect(fullState(jobRepo)).toEqual(beforePlainClose);
  git(jobRepo, 'checkout', '--', PROJECT);

  // Owner close with no pending acts also leaves the supplied words untracked.
  const jobNoActs = installFakeBoundJob('job-no-acts', []);
  const beforeOwnerClose = fullState(jobRepo);
  expect(await closeCreateJob(canonicalDir, jobNoActs.startHost, false, retryOpts, tick())).toEqual({ status: 'closed' });
  expect(jobNoActs.isClosed()).toBe(true);
  expect(fullState(jobRepo)).toEqual(beforeOwnerClose);

  // 3b) job close --discard-acts: refuses dirty project.json BEFORE closing host, then commits project.json with 'job close'
  const job2 = installFakeBoundJob('job-discard-2', ['act-d1']);
  jobParent = head(jobRepo);

  const cleanJob2 = bytes(jobRepo, PROJECT);
  put(jobRepo, PROJECT, `${cleanJob2.toString('utf8')}\n`);
  git(jobRepo, 'add', '--', PROJECT);
  put(jobRepo, PROJECT, cleanJob2);
  const beforeDirtyClose = fullState(jobRepo);
  await expect(closeCreateJob(canonicalDir, job2.startHost, false, { '--discard-acts': 'Superseded by new stage', '--by': 'agent' }, tick()))
    .rejects.toMatchObject({ code: 'PROJECT_COMMIT_DIRTY' });
  expect(job2.isClosed()).toBe(false);
  expect(fullState(jobRepo)).toEqual(beforeDirtyClose);
  git(jobRepo, 'reset', '-q', 'HEAD', '--', PROJECT);

  const closeChat = 'evidence/close-chat.txt';
  put(jobRepo, closeChat, 'Close the job and discard the remaining comment.\n');
  const closeOpts = { ...withdrawOpts, '--owner-chat': join(canonicalDir, closeChat) };
  git(jobRepo, 'add', '--', closeChat);
  const beforeStagedOwnerClose = fullState(jobRepo);
  await expect(closeCreateJob(canonicalDir, job2.startHost, false, closeOpts, tick()))
    .rejects.toMatchObject({ code: 'PROJECT_COMMIT_DIRTY' });
  expect(job2.isClosed()).toBe(false);
  expect(fullState(jobRepo)).toEqual(beforeStagedOwnerClose);
  git(jobRepo, 'reset', '-q', 'HEAD', '--', closeChat);

  const closedDiscard = await closeCreateJob(canonicalDir, job2.startHost, false, closeOpts, tick());
  expect(closedDiscard).toEqual({ status: 'closed' });
  expect(job2.isClosed()).toBe(true);
  assertCommittedStep(jobRepo, jobParent, 'job close', [PROJECT, closeChat], jobUnrelated);
  assertClonedOwnerChat(jobRepo, closeChat);

  // 3c) With a pending finalized comment act on the bound job, step-status ... done still exits 0 and commits.
  const stepJobRoot = join(tempDir(), 'group7-pending-act-step-status');
  copyLegacyCurrentExample(stepJobRoot);
  const stepJobDir = realpathSync(stepJobRoot);
  symlinkSync(join(import.meta.dir, '../node_modules'), join(stepJobDir, 'node_modules'), 'dir');
  const stepJobRepo: Repo = { dir: stepJobDir, env: repo.env };
  const stepJobRec = JSON.parse(bytes(stepJobRepo, PROJECT).toString('utf8')) as JsonObject;
  stepJobRec.stage = 'post';
  stepJobRec.signoffs = (stepJobRec.signoffs as JsonObject[]).filter(s => s.stage !== 'direction-review');
  stepJobRec.advances = (stepJobRec.advances as JsonObject[]).filter(a => !['direction-review', 'accepted'].includes(String(a.stage)));
  const composeStep = ((stepJobRec.plan as JsonObject).steps as JsonObject[]).find(s => s.id === 'composition')!;
  composeStep.status = 'in-progress';
  composeStep.status_history = (composeStep.status_history as JsonObject[]).filter(h => h.status !== 'done');
  putJson(stepJobRepo, PROJECT, stepJobRec);
  put(stepJobRepo, UNRELATED, 'initial unrelated\n');
  git(stepJobRepo, 'init', '-q');
  git(stepJobRepo, 'config', '--local', 'user.name', 'Synthetic Writer');
  git(stepJobRepo, 'config', '--local', 'user.email', 'writer@example.test');
  git(stepJobRepo, 'add', '--', '.');
  git(stepJobRepo, 'commit', '-qm', 'Seed current project with in-progress compose step');

  const stepHost = await openCreateJob(stepJobDir, { id: 'synthetic-owner', role: 'owner' }, tick());
  try {
    const stepBoundRec = JSON.parse(bytes(stepJobRepo, PROJECT).toString('utf8')) as JsonObject;
    const stepRecHash = jobHash(bytes(stepJobRepo, PROJECT));
    const { path: curManifest } = prepareCurrentManifest(stepJobDir, stepBoundRec, 'parts', stepRecHash);
    git(stepJobRepo, 'add', '--', curManifest);
    git(stepJobRepo, 'commit', '-qm', 'Commit current live manifest');

    const curSelector = { kind: 'current' as const, output: 'parts' as const, record: stepRecHash };
    const curQueued = enqueuePublication(stepJobDir, readWriterBinding(stepJobDir)!, { path: curManifest, selector: curSelector });
    await reconcilePublication(stepJobDir, curQueued, entry => publishPending(entry, undefined, undefined, undefined, undefined, tick()));
    let curPub: JsonObject | undefined;
    for await (const ev of jobEvents(stepHost, true)) {
      if (ev.type === 'published') curPub = ev.publication as unknown as JsonObject;
    }
    expect(curPub).toBeDefined();

    const curUiHeaders = { origin: stepHost.origin, 'X-Review-Capability': stepHost.session.hostCredentials().ui, 'content-type': 'application/json' };
    const curPageId = 'pending-act-page';
    const curDisplayed = await stepHost.ports.ackDisplayed(stepHost.session.jobId, new Request(`${stepHost.origin}/jobs/${stepHost.session.jobId}/ui/displayed`, {
      method: 'POST',
      headers: curUiHeaders,
      body: JSON.stringify({ publicationId: curPub!.publicationId, pageId: curPageId, sourceHash: (curPub!.source as JsonObject).sourceHash }),
    }));
    if (!curDisplayed.ok) throw new Error(curDisplayed.error.code);

    const pendingSubmitted = await stepHost.ports.commitUIAct(stepHost.session.jobId, new Request(`${stepHost.origin}/jobs/${stepHost.session.jobId}/ui/acts`, {
      method: 'POST',
      headers: curUiHeaders,
      body: JSON.stringify({
        publicationId: curPub!.publicationId,
        pageId: curPageId,
        displayedNonce: curDisplayed.value.displayedNonce,
        expectedGeneration: stepHost.session.status().generation,
        submissionId: curPageId,
        kind: 'comments',
        value: { comments: [{ text: 'Finalized comment act pending ingestion.' }] },
      }),
    }));
    if (!pendingSubmitted.ok) throw new Error(pendingSubmitted.error.code);

    const stepJobUnrelated = plantUnrelated(stepJobRepo);
    const stepJobParent = head(stepJobRepo);
    const spawnAsyncCli = async (cliArgs: string[]) => {
      const child = Bun.spawn(
        [process.execPath, ...jobRuntimeExecArgv(), CLOCKED_CLI, new Date(Math.max(tick(), Date.parse(pendingSubmitted.value.at) + 2_000)).toISOString(), ...cliArgs],
        { cwd: stepJobDir, env: stepJobRepo.env, stdout: 'pipe', stderr: 'pipe' },
      );
      const [stdout, stderr, code] = await Promise.all([
        new Response(child.stdout).text(),
        new Response(child.stderr).text(),
        child.exited,
      ]);
      return { stdout, stderr, code };
    };

    // Confirm the bound job genuinely holds an unresolved finalized act that gates record-only writers (input add).
    put(stepJobRepo, 'inputs/gated-probe.png', 'probe');
    const gatedInput = await spawnAsyncCli(['input', 'add', 'inputs/gated-probe.png', stepJobDir, '--origin', 'synthetic']);
    expect(gatedInput.code).toBeGreaterThan(0);
    expect(gatedInput.stderr).toContain('JOB_ASK_PENDING');
    rmSync(join(stepJobDir, 'inputs/gated-probe.png'), { force: true });
    expect(head(stepJobRepo)).toBe(stepJobParent);

    // step-status ... done is ungated by pending asks, exits 0, and commits project.json.
    const stepDone = await spawnAsyncCli(['step-status', 'composition', 'done', stepJobDir, '--by', 'agent']);
    expect({ code: stepDone.code, stderr: stepDone.stderr }).toEqual({ code: 0, stderr: '' });
    assertCommittedStep(stepJobRepo, stepJobParent, 'step-status', [PROJECT], stepJobUnrelated);
  } finally {
    stepHost.stop();
    rmSync(jobHostStateRoot(stepJobDir), { recursive: true, force: true });
  }
}, testTimeoutWithChild(35_000));
