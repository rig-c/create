import { expect, test } from 'bun:test';
import { cpSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { JOB_COMMENT_ONLY_ACT_SCHEMA, type JobOwnerHost } from '@rig-c/review/job-host';
import { collectItems, isObject } from '../src/check.ts';
import { optionContext, sha256 } from '../src/choices.ts';
import { main } from '../src/cli.ts';
import { commentCommand } from '../src/comment-act.ts';
import { closeCreateJob, withdrawCreateJobAct } from '../src/job-close.ts';
import { JOB_BINDING_FILE, jobHash, readWriterBinding, writePrivateJson } from '../src/job-outbox.ts';
import { currentJobIdentity } from '../src/job-publication.ts';
import { runningCreateVersion } from '../src/pins.ts';
import { jobRuntimeExecArgv } from '../src/job-writer.ts';
import type { JsonObject } from '../src/templates.ts';
import { TEST_NOW } from './clock.ts';
import { fixture } from './fixtures.ts';
import { gitEnv, run, stagedCreateRegistry, tempDir } from './helpers.ts';
import { CLOCKED_CLI, SENTINEL, type Repo, type HistoryEntry, git, put } from './history-subjects-fixture.ts';

test('#1177 representative walk produces distinct, field-specific subjects across workflow writers with zero free text or update project.json', async () => {
  const env = gitEnv({ name: 'Walk Runner', email: 'walk@example.test' });
  const registry = stagedCreateRegistry();
  let clock = TEST_NOW;
  const nextIso = () => new Date((clock += 1_000)).toISOString();

  const runCli = (repo: Repo, ...args: string[]): string => {
    const r = run([process.execPath, ...jobRuntimeExecArgv(), CLOCKED_CLI, nextIso(), ...args], repo.dir, repo.env);
    expect({ cmd: args.slice(0, 2).join(' '), code: r.code, stderr: r.code === 0 ? '' : r.stderr })
      .toEqual({ cmd: args.slice(0, 2).join(' '), code: 0, stderr: '' });
    return r.stdout;
  };

  const historyRows = (repo: Repo): HistoryEntry[] =>
    JSON.parse(runCli(repo, 'history', repo.dir, '--json')) as HistoryEntry[];

  // Seed a clean clone at `accepted` whose manifest lacks @rig-c/review so `packages upgrade` records a real pin move.
  const walkDir = realpathSync(fixture(p => {
    delete p.corrections_contract;
    const interview = p.interview as JsonObject;
    interview.step_plans = (interview.step_plans as JsonObject[]).filter(plan => plan.step !== 'direction');
    p.signoffs = (p.signoffs as JsonObject[]).filter(s => String(s.stage) !== 'direction-review');
    const advances = p.advances as JsonObject[];
    const prev = advances[advances.length - 2]!;
    advances[advances.length - 1] = {
      ...advances[advances.length - 1]!,
      signoffs_before: prev.signoffs_before!,
      signoff: prev.signoff!,
    };
  }, 'example-current/project.json'));
  const walkRepo: Repo = { dir: walkDir, env: { ...env, ...registry } };
  const rootPkg = JSON.parse(readFileSync(join(import.meta.dir, '../package.json'), 'utf8')) as { dependencies: Record<string, string> };
  const expectedReviewVersion = rootPkg.dependencies['@rig-c/review']!;
  const pkgManifest = JSON.parse(readFileSync(join(walkDir, 'package.json'), 'utf8')) as JsonObject;
  (pkgManifest.dependencies as JsonObject)['@rig-c/create'] = runningCreateVersion();
  delete (pkgManifest.dependencies as JsonObject)['@rig-c/review'];
  writeFileSync(join(walkDir, 'package.json'), `${JSON.stringify(pkgManifest, null, 2)}\n`);
  expect(run([process.execPath, 'install', '--ignore-scripts'], walkDir, walkRepo.env).code).toBe(0);

  rmSync(join(walkDir, 'specs/direction/scene.json'), { force: true });
  const commentTarget = put(walkDir, 'evidence/loop-note.json', '{"loop":"needs review"}\n');
  git(walkRepo, 'init', '-q');
  git(walkRepo, 'config', '--local', 'user.name', 'Walk Runner');
  git(walkRepo, 'config', '--local', 'user.email', 'walk@example.test');
  git(walkRepo, 'add', '--', '.');
  git(walkRepo, 'commit', '-qm', 'Seed accepted synthetic project');

  // 1. packages upgrade, owner-language set, input add
  const reasonRel = put(walkDir, 'scratch/reason.txt', `${SENTINEL} owner directive.\n`);
  const quoteRel = put(walkDir, 'scratch/quote.txt', `${SENTINEL} exact owner words.\n`);
  const barRel = put(walkDir, 'scratch/bar.txt', `${SENTINEL} 0check refusals = 0.`);
  runCli(walkRepo, 'packages', 'upgrade', walkDir, '--by', 'operator');
  runCli(walkRepo, 'owner-language', 'set', 'ko', walkDir);
  put(walkDir, 'inputs/plate-fg.png', readFileSync(join(walkDir, 'inputs/background.png')));
  runCli(walkRepo, 'input', 'add', 'inputs/plate-fg.png', walkDir, '--origin', `${SENTINEL} foreground plate`);

  // 2. plan propose + plan feedback
  const dirPlanRel = put(walkDir, 'plans/direction.md', 'Keep the camera steady on the painted subject for four seconds.\n');
  const dirPlanSha8 = sha256(readFileSync(join(walkDir, dirPlanRel))).slice(0, 8);
  runCli(walkRepo, 'plan', 'propose', 'direction', walkDir, '--file', dirPlanRel, '--by', 'agent');
  const fbRel = put(walkDir, 'scratch/feedback.txt', `${SENTINEL} keep the framing centered.\n`);
  runCli(walkRepo, 'plan', 'feedback', 'direction', walkDir, '--words-file', fbRel, '--by', 'owner', '--said-at', nextIso(), '--relayed-by', 'agent');

  // 3. interview-options + interview-answer (post_composition = orbit_zoom (relayed))
  const baseSet = JSON.parse(readFileSync(join(walkDir, 'evidence/interview/post_composition.json'), 'utf8')) as JsonObject;
  const currentProject = (): JsonObject => JSON.parse(readFileSync(join(walkDir, 'project.json'), 'utf8')) as JsonObject;
  const askObj = ((baseSet.asks as JsonObject[])[0]!) as JsonObject;
  const firstOpt = ((askObj.options as JsonObject[])[0]!) as JsonObject;
  const orbitSet = {
    ...baseSet,
    id: 'orbit-post-composition',
    drafted_at: nextIso(),
    context: optionContext(currentProject(), 'post-interview', clock, walkDir),
    asks: [{
      ...askObj,
      options: [
        { ...firstOpt, id: 'orbit_zoom', label: `${SENTINEL} Orbit zoom`, effect: `${SENTINEL} Subtle orbit.` },
        ...(askObj.options as JsonObject[]).slice(1),
      ],
    }],
  };
  const orbitSetBytes = `${JSON.stringify(orbitSet, null, 2)}\n`;
  const orbitSetRel = put(walkDir, 'evidence/interview/post_composition_orbit.json', orbitSetBytes);
  runCli(walkRepo, 'interview-options', 'post_composition', walkDir, '--file', orbitSetRel);
  const pickWords = put(walkDir, 'scratch/pick.txt', `${SENTINEL} Use orbit_zoom.\n`);
  runCli(
    walkRepo, 'interview-answer', 'post_composition', walkDir,
    '--set', orbitSetRel, '--sha256', sha256(Buffer.from(orbitSetBytes)),
    '--pick', 'post_composition=orbit_zoom',
    '--by', 'owner', '--owner-chat', pickWords, '--said-at', nextIso(), '--relayed-by', 'agent',
  );

  // Revise the existing composition row after the new answer, then return to motion.
  runCli(walkRepo, 'plan', 'revise', 'composition', walkDir, '--by', 'agent', '--reason', `${SENTINEL} re-date composition.`);
  runCli(walkRepo, 'advance', 'motion', walkDir);
  runCli(walkRepo, 'correction', '--adopt', walkDir);
  runCli(walkRepo, 'correction', 'record', walkDir, '--id', 'c-seam', '--path', 'described', '--stage', 'direction-review', '--by', 'owner', '--verbatim-file', quoteRel);
  runCli(walkRepo, 'ledger', 'add', 'L-seam', walkDir, '--by', 'agent', '--check', 'seam', '--bar', `${SENTINEL} delta <= 8`, '--note', 'corrections[c-seam]', '--verbatim-file', quoteRel);

  // 4. plan add / replace / bar-amend / signoff (--steps) / remove
  runCli(
    walkRepo, 'plan', 'add', 'orbit', walkDir, '--by', 'agent', '--phase', 'post', '--order', '10',
    '--does', `${SENTINEL} Draft orbit pass.`, '--produces', `${SENTINEL} Orbit frames.`,
    '--rests-on', 'post_composition', '--bar', `${SENTINEL} 0check refusals <= 0.`,
  );
  runCli(
    walkRepo, 'plan', 'replace', 'orbit', walkDir, '--by', 'agent', '--phase', 'post', '--order', '10',
    '--does', `${SENTINEL} Replaced orbit pass.`, '--produces', `${SENTINEL} Orbit take.`,
    '--rests-on', 'post_composition', '--bar', `${SENTINEL} 0check refusals <= 0.`,
  );
  runCli(walkRepo, 'signoff', 'post-interview', walkDir, '--steps', 'orbit', '--by', 'owner', '--owner-chat', quoteRel, '--said-at', nextIso(), '--relayed-by', 'agent');
  runCli(walkRepo, 'plan', 'bar-amend', 'orbit', walkDir, '--by', 'operator', '--reason-file', reasonRel, '--quote-file', quoteRel, '--bar-file', barRel);

  runCli(
    walkRepo, 'plan', 'add', 'scratch-row', walkDir, '--by', 'agent', '--phase', 'post', '--order', '11',
    '--does', `${SENTINEL} Temporary row.`, '--produces', `${SENTINEL} None.`,
    '--rests-on', 'post_composition', '--bar', `${SENTINEL} 0check refusals <= 0.`,
  );
  runCli(walkRepo, 'plan', 'remove', 'scratch-row', walkDir, '--by', 'agent');

  // 5. step-status, pause, resume, scene write, direction write, record direction, advance
  runCli(walkRepo, 'step-status', 'orbit', 'in-progress', walkDir, '--by', 'agent', '--note-file', reasonRel);
  runCli(walkRepo, 'pause', walkDir, '--by', 'owner', '--verbatim-file', quoteRel);
  runCli(walkRepo, 'resume', 'motion', walkDir, '--by', 'owner', '--verbatim-file', quoteRel);

  runCli(walkRepo, 'scene', 'write', walkDir, '--compose-scene', 'specs/direction/compose-scene.json');
  const cite = (guide: string): JsonObject => {
    const answer = collectItems(currentProject(), { collection: null }).find(item => item.id === guide)?.raw;
    if (!isObject(answer) || typeof answer.verbatim !== 'string') throw new Error(`missing ${guide}`);
    return { guide, asks: [guide], quote: answer.verbatim };
  };
  put(walkDir, 'specs/direction/intent.json', `${JSON.stringify({
    take: { duration: 4, loop: true },
    citations: { composition: cite('post_composition') },
  }, null, 2)}\n`);
  runCli(walkRepo, 'direction', 'write', walkDir, '--file', 'specs/direction/intent.json');
  cpSync(join(walkDir, 'outputs/direction'), join(walkDir, 'outputs/direction.next'), { recursive: true });
  runCli(walkRepo, 'record', 'direction', walkDir, '--from', 'outputs/direction.next', '--direction', 'specs/direction/direction.json');
  runCli(walkRepo, 'step-status', 'orbit', 'done', walkDir, '--by', 'agent');
  runCli(walkRepo, 'advance', 'direction', walkDir);

  // 6. job open --current direction (binding commit + current manifest publish commit)
  const child = Bun.spawn(
    [process.execPath, ...jobRuntimeExecArgv(), CLOCKED_CLI, nextIso(), 'job', 'open', walkDir, '--reviewer', 'owner', '--role', 'owner', '--current', 'direction'],
    { cwd: walkDir, env: walkRepo.env, stdout: 'pipe', stderr: 'pipe' },
  );
  const reader = child.stdout.getReader();
  const decoder = new TextDecoder();
  let openOut = '';
  let boundJobId: string;
  let publishedProjectBytes: Buffer;
  try {
    while (!openOut.includes('published (publication ')) {
      const chunk = await reader.read();
      if (chunk.done) break;
      openOut += decoder.decode(chunk.value, { stream: true });
    }
    expect(openOut).toContain('published (publication ');
    boundJobId = readWriterBinding(walkDir)!.jobId;

    // 7. comment ingest & close, correction adopt/record/resolve, ledger add/retire, signoff, advance accepted
    const commentActId = '8a1b2c3d-1111-4222-8333-444455556666';
    const headCommit = git(walkRepo, 'rev-parse', 'HEAD^').trim();
    publishedProjectBytes = Buffer.from(git(walkRepo, 'show', `${headCommit}:project.json`), 'utf8');
    const targetPath = join(walkDir, commentTarget);
    const beforeTargetSha = sha256(readFileSync(targetPath));
    const commentActBytes = JSON.stringify({
      schema: JOB_COMMENT_ONLY_ACT_SCHEMA,
      jobId: boundJobId,
      actId: commentActId,
      publicationId: 'pub-walk-1',
      at: nextIso(),
      authority: { actor: 'human', channel: 'review-ui', reviewer: { id: 'owner', role: 'owner' } },
      kind: 'comments',
      source: {
        sourceHash: '1'.repeat(64),
        projectHash: jobHash(publishedProjectBytes),
        package: { id: 'pkg', revision: '1' },
        selector: null,
        model: { path: commentTarget, sha256: beforeTargetSha },
        direction: null,
        optionSet: null,
        appliedResult: null,
        plan: null,
        parts: null,
        commit: headCommit,
      },
      value: { comments: [{ text: `${SENTINEL} check loop settle.` }] },
    });
    expect(commentCommand(['--from-review', commentActId, walkDir], (clock += 1_000), {
      fetch: () => ({ bytes: commentActBytes }),
    }).exit).toBe(0);

    writeFileSync(targetPath, `${readFileSync(targetPath, 'utf8').trimEnd()}\n\n`);
    const afterTargetSha = sha256(readFileSync(targetPath));
    expect(main([
      'comment', '--close', '0', walkDir, '--act-sha256', jobHash(commentActBytes),
      '--after', `${commentTarget}=${afterTargetSha}`, '--reason', `${SENTINEL} settled.`, '--by', 'agent',
    ], (clock += 1_000))).toBe(0);

    runCli(walkRepo, 'correction', 'resolve', 'c-seam', walkDir, '--by', 'agent', '--reasoning-file', reasonRel);
    runCli(walkRepo, 'ledger', 'retire', 'L-seam', walkDir, '--by', 'owner', '--reason-file', reasonRel);
    runCli(walkRepo, 'signoff', 'direction-review', walkDir, '--by', 'owner', '--owner-chat', quoteRel, '--said-at', nextIso(), '--relayed-by', 'agent');
    runCli(walkRepo, 'advance', 'accepted', walkDir);
  } finally {
    reader.releaseLock();
    child.kill('SIGTERM');
    await child.exited;
  }
  const shortBoundJob = boundJobId.slice(0, 8);

  // 8. job withdraw-act and job close --discard-acts against the bound jobId
  const withdrawActId = '7f3a19c0-2222-4333-8444-555566667777';
  const discardActId = '9d4e21a8-3333-4444-8555-666677778888';
  const origin = (currentProject().review_job as { origin: string }).origin;
  const mockHostForAct = (actId: string) => {
    const identity = currentJobIdentity({
      root: walkDir, stateDir: join(tempDir(), `state-${actId}`), fingerprint: 'rig-create/live-review/1',
      reviewer: { id: 'owner', role: 'owner' }, publicationMode: 'record-and-package',
    }, walkDir);
    writePrivateJson(join(walkDir, JOB_BINDING_FILE), {
      schema: 'rig-create/job-binding@1', identity, jobId: boundJobId, origin,
      fetchCapability: 'cap-fetch', listenerIncarnation: `inc-${actId}`,
    }, true);
    const act = {
      schema: JOB_COMMENT_ONLY_ACT_SCHEMA, jobId: boundJobId, actId, publicationId: 'pub-2',
      at: new Date(TEST_NOW).toISOString(),
      authority: { actor: 'human', channel: 'review-ui', reviewer: { id: 'owner', role: 'owner' } },
      kind: 'comments',
      source: {
        sourceHash: 'a'.repeat(64), projectHash: 'b'.repeat(64),
        selector: { kind: 'current', output: 'direction' },
        manifest: { path: 'review-live.json', sha256: 'c'.repeat(64) },
      },
      value: { comments: [{ id: 'c1', text: `${SENTINEL} pending.` }] },
    };
    return async () => ({
      reused: true, origin, stop: () => {},
      session: {
        jobId: boundJobId, authorize: () => {}, status: () => ({ generation: 1 }),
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

  await withdrawCreateJobAct(walkDir, withdrawActId, {
    '--by': 'owner', '--owner-chat': join(walkDir, quoteRel),
    '--said-at': nextIso(), '--relayed-by': 'agent',
  }, (clock += 1_000), mockHostForAct(withdrawActId));

  await closeCreateJob(walkDir, mockHostForAct(discardActId), false, {
    '--discard-acts': `${SENTINEL} superseded act`, '--by': 'agent',
  }, (clock += 1_000));

  const entries = historyRows(walkRepo);
  const subjects = entries.map(entry => entry.subject);
  const textHistory = runCli(walkRepo, 'history', walkDir);

  // Every line in the representative walk is distinct, carries no free text, and never says "update project.json".
  expect(entries.length).toBeGreaterThanOrEqual(33);
  expect(new Set(subjects).size).toBe(subjects.length);
  for (const subject of subjects) {
    expect(subject.length).toBeLessThanOrEqual(72);
    expect(subject).not.toContain('update project.json');
    expect(subject).not.toContain(SENTINEL);
  }
  expect(textHistory).not.toContain('update project.json');
  expect(textHistory).not.toContain(SENTINEL);

  // Verify the exact issue #1177 examples and each step's subject field.
  expect(subjects).toContain(`packages upgrade: @rig-c/review ${expectedReviewVersion}`);
  expect(subjects).toContain('owner-language set: ko');
  expect(subjects).toContain('input add: inputs/plate-fg.png');
  expect(subjects).toContain(`plan propose: direction (${dirPlanRel} ${dirPlanSha8})`);
  expect(subjects).toContain(`plan feedback: direction ${dirPlanSha8} (relayed)`);
  expect(subjects).toContain('interview-options: post_composition (orbit-post-composition)');
  expect(subjects).toContain('interview-answer: post_composition = orbit_zoom (relayed)');
  expect(subjects).toContain('plan revise: row composition');
  expect(subjects).toContain('advance: accepted -> motion');
  expect(subjects).toContain('plan add: row orbit');
  expect(subjects).toContain('plan replace: row orbit');
  expect(subjects).toContain('plan bar-amend: row orbit');
  expect(subjects).toContain('signoff: post-interview (orbit) (relayed)');
  expect(subjects).toContain('plan add: row scratch-row');
  expect(subjects).toContain('plan remove: row scratch-row');
  expect(subjects).toContain('step-status: orbit pending -> in-progress');
  expect(subjects).toContain('pause: motion -> paused');
  expect(subjects).toContain('resume: paused -> motion');
  expect(subjects).toContain('scene: write specs/direction/scene.json');
  expect(subjects).toContain('direction: write specs/direction/direction.json');
  expect(subjects.some(s => s.startsWith('direction: rebuild'))).toBe(true);
  expect(subjects).toContain('step-status: orbit in-progress -> done');
  expect(subjects).toContain('advance: motion -> direction');
  expect(subjects).toContain(`job open: bind job ${shortBoundJob}`);
  expect(subjects).toContain(`publish: current direction ${jobHash(publishedProjectBytes).slice(0, 12)}`);
  expect(subjects).toContain('comment ingest: comments[0] (8a1b2c3d)');
  expect(subjects).toContain(`comment close: comments[0] (${commentTarget})`);
  expect(subjects).toContain('correction: adopt rig-create/corrections@1');
  expect(subjects).toContain('correction: record c-seam (direction-review)');
  expect(subjects).toContain('ledger add: L-seam (seam)');
  expect(subjects).toContain('correction: resolve c-seam (direction-review)');
  expect(subjects).toContain('ledger retire: L-seam');
  expect(subjects).toContain('signoff: direction-review (relayed)');
  expect(subjects).toContain('advance: direction -> accepted');
  expect(subjects).toContain('job withdraw-act: act 7f3a19c0');
  expect(subjects).toContain(`job close: job ${shortBoundJob} discard 9d4e21a8`);
}, 90_000);
