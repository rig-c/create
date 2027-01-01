import { expect } from 'bun:test';
import { cpSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { JOB_COMMENT_ONLY_ACT_SCHEMA, type JobOwnerHost } from '@rig-c/review/job-host';
import { sha256 } from '../src/choices.ts';
import { main } from '../src/cli.ts';
import { commentCommand } from '../src/comment-act.ts';
import { FALLBACK_IDENTITY } from '../src/init.ts';
import { closeCreateJob, withdrawCreateJobAct } from '../src/job-close.ts';
import { JOB_BINDING_FILE, jobHash, writePrivateJson } from '../src/job-outbox.ts';
import { currentJobIdentity } from '../src/job-publication.ts';
import { jobRuntimeExecArgv } from '../src/job-writer.ts';
import type { JsonObject } from '../src/templates.ts';
import { TEST_NOW } from './clock.ts';
import { fixture } from './fixtures.ts';
import { tempDir } from './helpers.ts';
import { runChild, TEST_CLI_CHILD_TIMEOUT_MS } from './child-deadline.ts';
import {
  CLOCKED_CLI,
  type Repo,
  git,
  seedCommit,
  withProcessEnv,
  type Census,
} from './cli-writer-census-fixture.ts';

const origin = 'http://127.0.0.1:43211';

export async function exerciseReview(census: Census, env: Record<string, string>) {
  const { runCli, exercise, now, nextTick } = census;
  // comment (--from-review & --close), record, correction, and ledger on a full current fixture
  const fullCurDir = realpathSync(fixture(p => {
    p.stage = 'direction-review';
    p.signoffs = (p.signoffs as JsonObject[]).filter(s => String(s.stage) !== 'direction-review');
    p.advances = (p.advances as JsonObject[]).filter(a => String(a.stage) !== 'accepted');
    delete p.corrections_contract;
    p.versions = [{
      n: 1,
      kind: 'post',
      pre_interview: true,
      original_n: 1,
      original_verdicts: ['bounced'],
      at: '2026-11-01T00:00:00.000Z',
      built_by: 'agent',
      built_with: {},
      outputs: [],
      verdicts: [{
        by: 'owner',
        at: '2026-11-01T00:00:00.000Z',
        review: 'direction-review',
        verdict: 'bounced',
        verbatim: 'Hold the camera move slightly longer.',
        source: 'synthetic review',
        on_items: [],
        as_recorded: 'bounced',
      }],
    }];
  }, 'example-current/project.json'));
  const fullCurRepo: Repo = { dir: fullCurDir, env };
  git(fullCurRepo, 'init', '-q');
  git(fullCurRepo, 'add', '--', '.');
  seedCommit(fullCurRepo, 'Seed full current repo');
  mkdirSync(join(fullCurDir, 'scratch'), { recursive: true });

  await exercise('record', fullCurRepo, () => {
    cpSync(join(fullCurDir, 'outputs/direction'), join(fullCurDir, 'outputs/direction.next'), { recursive: true });
    // Keep the timing verdict open for the owner withdrawal exercised next.
    runCli(fullCurRepo, 'record', 'direction', fullCurDir, '--from', 'outputs/direction.next', '--direction', 'specs/direction/direction.json',
      '--leaves-feedback', '1:0=owner:Confirm whether to change the camera timing.');
  })();

  writeFileSync(join(fullCurDir, 'scratch/withdraw-fb.txt'), 'Never mind that timing note; keep this take.\n');
  await exercise('feedback', fullCurRepo, () => {
    runCli(fullCurRepo, 'feedback', 'withdraw', '1:0', fullCurDir, '--by', 'owner', '--owner-chat', 'scratch/withdraw-fb.txt', '--said-at', new Date(now()).toISOString(), '--relayed-by', 'agent');
  })();

  writeFileSync(join(fullCurDir, 'scratch/corr.txt'), 'Adjust camera settle at seam.\n');
  await exercise('correction', fullCurRepo, () => {
    runCli(fullCurRepo, 'correction', '--adopt', fullCurDir);
    runCli(fullCurRepo, 'correction', 'record', fullCurDir, '--id', 'c-dir-1', '--path', 'described', '--stage', 'direction-review', '--by', 'owner', '--verbatim-file', 'scratch/corr.txt');
  })();
  await exercise('ledger', fullCurRepo, () => {
    runCli(fullCurRepo, 'ledger', 'add', 'L1', fullCurDir, '--by', 'agent', '--check', 'seam', '--bar', 'delta <= 8', '--note', 'corrections[c-dir-1]', '--verbatim-file', 'scratch/corr.txt');
    runCli(fullCurRepo, 'ledger', 'retire', 'L1', fullCurDir, '--by', 'owner', '--reason-file', 'scratch/corr.txt');
  })();

  // comment ingest & close
  const jobId = 'census-job-1';
  const identity = currentJobIdentity({
    root: fullCurDir,
    stateDir: join(tempDir(), 'census-state'),
    fingerprint: 'census-fp',
    reviewer: { id: 'owner', role: 'owner' },
  }, fullCurDir);
  const fullProj = JSON.parse(readFileSync(join(fullCurDir, 'project.json'), 'utf8')) as JsonObject;
  fullProj.review_job = { jobId, origin };
  writeFileSync(join(fullCurDir, 'project.json'), `${JSON.stringify(fullProj, null, 2)}\n`);
  git(fullCurRepo, 'add', '--', 'project.json');
  seedCommit(fullCurRepo, 'Bind census job');
  writePrivateJson(join(fullCurDir, JOB_BINDING_FILE), {
    schema: 'rig-create/job-binding@1',
    identity,
    jobId,
    origin,
    fetchCapability: 'cap-fetch',
    listenerIncarnation: 'inc-1',
  }, true);
  const headCommit = git(fullCurRepo, 'rev-parse', 'HEAD').trim();
  const recordHash = jobHash(readFileSync(join(fullCurDir, 'project.json')));
  const modelPath = 'specs/rig/config.json';
  const initialConfigSha = sha256(readFileSync(join(fullCurDir, modelPath)));
  const commentActBytes = JSON.stringify({
    schema: JOB_COMMENT_ONLY_ACT_SCHEMA,
    jobId,
    actId: 'act-comment-1',
    publicationId: 'pub-1',
    at: new Date(now()).toISOString(),
    authority: { actor: 'human', channel: 'review-ui', reviewer: { id: 'owner', role: 'owner' } },
    kind: 'comments',
    source: {
      sourceHash: '1'.repeat(64),
      projectHash: recordHash,
      package: { id: 'pkg', revision: '1' },
      selector: null,
      model: { path: modelPath, sha256: initialConfigSha },
      direction: null,
      optionSet: null,
      appliedResult: null,
      plan: null,
      parts: null,
      commit: headCommit,
    },
    value: { comments: [{ text: 'Check loop transition.' }] },
  });
  await exercise('comment', fullCurRepo, () => withProcessEnv(fullCurRepo.env, () => {
    commentCommand(['--from-review', 'act-comment-1', fullCurDir], nextTick(), {
      fetch: () => ({ bytes: commentActBytes }),
    });
    expect(git(fullCurRepo, 'log', '-1', '--format=%an <%ae>').trim()).toBe(`${FALLBACK_IDENTITY.name} <${FALLBACK_IDENTITY.email}>`);
    writeFileSync(join(fullCurDir, modelPath), `${readFileSync(join(fullCurDir, modelPath), 'utf8').trimEnd()}\n\n`);
    const afterSha = sha256(readFileSync(join(fullCurDir, modelPath)));
    expect(main(['comment', '--close', '0', fullCurDir, '--act-sha256', jobHash(commentActBytes), '--after', `${modelPath}=${afterSha}`, '--reason', 'Addressed', '--by', 'agent'], nextTick())).toBe(0);
  }))();
  return fullCurRepo;
}

export async function exerciseJobs(census: Census, env: Record<string, string>) {
  const { nextIso, exercise, nextTick } = census;
  // job open, job withdraw-act, job close
  const jobOpenDir = realpathSync(fixture(() => {}, 'example-current/project.json'));
  const jobOpenRepo: Repo = { dir: jobOpenDir, env };
  git(jobOpenRepo, 'init', '-q');
  git(jobOpenRepo, 'add', '--', '.');
  seedCommit(jobOpenRepo, 'Seed job open repo');

  await exercise('job open', jobOpenRepo, async () => {
    const { stdout: out } = await runChild(
      [process.execPath, ...jobRuntimeExecArgv(), CLOCKED_CLI, nextIso(), 'job', 'open', jobOpenDir, '--reviewer', 'owner', '--role', 'owner', '--current', 'parts'],
      { cwd: jobOpenDir, env, timeoutMs: TEST_CLI_CHILD_TIMEOUT_MS, stopOnStdout: stdout => stdout.includes('published (publication ') },
    );
    expect(out).toContain('published (publication ');
  })();

  const bindMockJob = (id: string, actId: string) => {
    const mockId = currentJobIdentity({
      root: jobOpenDir,
      stateDir: join(tempDir(), `state-${id}`),
      fingerprint: 'census-fp-2',
      reviewer: { id: 'owner', role: 'owner' },
    }, jobOpenDir);
    const p = JSON.parse(readFileSync(join(jobOpenDir, 'project.json'), 'utf8')) as JsonObject;
    p.review_job = { jobId: id, origin };
    writeFileSync(join(jobOpenDir, 'project.json'), `${JSON.stringify(p, null, 2)}\n`);
    git(jobOpenRepo, 'add', '--', 'project.json');
    seedCommit(jobOpenRepo, `Bind ${id}`);
    writePrivateJson(join(jobOpenDir, JOB_BINDING_FILE), {
      schema: 'rig-create/job-binding@1',
      identity: mockId,
      jobId: id,
      origin,
      fetchCapability: 'cap-fetch',
      listenerIncarnation: `inc-${id}`,
    }, true);
    const act = {
      schema: JOB_COMMENT_ONLY_ACT_SCHEMA,
      jobId: id,
      actId,
      publicationId: 'pub-1',
      at: new Date(TEST_NOW).toISOString(),
      authority: { actor: 'human', channel: 'review-ui', reviewer: { id: 'owner', role: 'owner' } },
      kind: 'comments',
      source: {
        sourceHash: 'a'.repeat(64),
        projectHash: 'b'.repeat(64),
        selector: { kind: 'current', output: 'parts' },
        manifest: { path: 'review-live.json', sha256: 'c'.repeat(64) },
      },
      value: { comments: [{ id: 'c1', text: 'Pending comment.' }] },
    };
    return async () => ({
      reused: true,
      origin,
      stop: () => {},
      session: {
        jobId: id,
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
              value: body.after ? { status: 'timeout', cursor: 'end', events: [] } : { status: 'events', cursor: 'end', events: [{ type: 'act', act }] },
            });
          }
          return Response.json({ ok: true, value: { closed: true } });
        },
      },
    } as unknown as JobOwnerHost);
  };

  mkdirSync(join(jobOpenDir, 'scratch'), { recursive: true });
  writeFileSync(join(jobOpenDir, 'scratch/w.txt'), 'Withdraw comment.\n');
  const hostW = bindMockJob('census-w', 'act-cw');
  await exercise('job withdraw-act', jobOpenRepo, () => withProcessEnv(jobOpenRepo.env, async () => {
    await withdrawCreateJobAct(jobOpenDir, 'act-cw', {
      '--by': 'owner',
      '--owner-chat': join(jobOpenDir, 'scratch/w.txt'),
      '--said-at': new Date(TEST_NOW).toISOString(),
      '--relayed-by': 'agent',
    }, nextTick(), hostW);
  }))();

  const hostC = bindMockJob('census-c', 'act-cc');
  await exercise('job close', jobOpenRepo, () => withProcessEnv(jobOpenRepo.env, async () => {
    await closeCreateJob(jobOpenDir, hostC, false, { '--discard-acts': 'Superseded', '--by': 'agent' }, nextTick());
  }))();
  return jobOpenRepo;
}
