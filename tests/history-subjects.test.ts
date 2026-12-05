import { expect, test } from 'bun:test';
import { cpSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { JOB_COMMENT_ONLY_ACT_SCHEMA, type JobOwnerHost } from '@rig-c/review/job-host';
import { collectItems, isObject } from '../src/check.ts';
import { OPTIONS_SPEC, optionContext, sha256 } from '../src/choices.ts';
import { main } from '../src/cli.ts';
import { commentCommand } from '../src/comment-act.ts';
import { shortHistoryId, toolListSubject, toolSubject } from '../src/history-subjects.ts';
import { freshProjectRecord, GITIGNORE } from '../src/init.ts';
import { closeCreateJob, withdrawCreateJobAct } from '../src/job-close.ts';
import { JOB_BINDING_FILE, jobHash, readWriterBinding, writePrivateJson } from '../src/job-outbox.ts';
import { currentJobIdentity } from '../src/job-publication.ts';
import { jobRuntimeExecArgv } from '../src/job-writer.ts';
import { runningCreateVersion } from '../src/pins.ts';
import { HISTORICAL_STAGE_VALUES } from '../src/stages.ts';
import type { JsonObject } from '../src/templates.ts';
import { TEST_NOW } from './clock.ts';
import { checkpointWorkspace } from './checkpoint-evidence-fixture.ts';
import { fixture } from './fixtures.ts';
import { gitEnv, run, stagedCreateRegistry, tempDir } from './helpers.ts';

const CLOCKED_CLI = join(import.meta.dir, 'cli-at.ts');
const SENTINEL = 'UNSTRUCTURED_FREE_TEXT_SENTINEL';

type Repo = { dir: string; env: Record<string, string>; repoRoot?: string };
type HistoryEntry = { sha: string; short_sha: string; at: string; subject: string; command?: string };

function git(repo: Repo, ...args: string[]): string {
  const cwd = repo.repoRoot ?? repo.dir;
  const r = run(['git', '--literal-pathspecs', ...args], cwd, repo.env);
  if (r.code !== 0) throw new Error(`git ${args.join(' ')} failed (${r.code}): ${r.stderr}`);
  return r.stdout;
}

function put(dir: string, rel: string, content: string | Buffer): string {
  const full = join(dir, rel);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, content);
  return rel;
}

test('#1177 history subject formatters clamp cleanly at 72 chars, preserve prefixes/suffixes, and shorten UUID/hex ids', () => {
  expect(shortHistoryId('062f0e71-4a2b-41d4-a716-446655440000')).toBe('062f0e71');
  expect(shortHistoryId('aa036e01'.repeat(8))).toBe('aa036e01');
  expect(shortHistoryId('act-comment-1')).toBe('act-comment-1');
  expect(shortHistoryId('custom-identifier-longer-than-sixteen')).toBe('custom-identi...');

  expect(() => toolSubject('advance', '  \n\t  ')).toThrow(/missing history subject detail/);
  expect(toolSubject('interview-answer', 'post_composition = orbit_zoom', ' (relayed)'))
    .toBe('interview-answer: post_composition = orbit_zoom (relayed)');

  const clamped = toolSubject('interview-options', `post_composition (${'very-long-option-set-id-'.repeat(4)}\uD83D\uDE00)`, ' (relayed)');
  expect(clamped.length).toBeLessThanOrEqual(72);
  expect(clamped.startsWith('interview-options: ')).toBe(true);
  expect(clamped.endsWith(' (relayed)')).toBe(true);

  const list = toolListSubject(
    'packages upgrade',
    '',
    ['@rig-c/core 3.11.0', '@rig-c/create 2.2.0', '@rig-c/parts 2.63.1', '@rig-c/review 5.0.0'],
    ' (rehearsal)',
  );
  expect(list.length).toBeLessThanOrEqual(72);
  expect(list.startsWith('packages upgrade: @rig-c/core 3.11.0')).toBe(true);
  expect(list.endsWith('(+3) (rehearsal)')).toBe(true);
});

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
    const accepted = advances[advances.length - 1]!;
    // Seed an earlier release's acceptance before the direction plan and plan stamp existed.
    delete accepted.plan_evidence;
    delete accepted.plan_evidence_stamp;
    advances[advances.length - 1] = {
      ...accepted,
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

test('#1177 remaining converted writers (input painting, interview-decision, intake-report, diff-classes, checkpoint-evidence, derived add, amend, collection-binding, record/direction adopt, restart) carry distinct field-specific subjects', () => {
  const env = gitEnv({ name: 'Walk Runner', email: 'walk@example.test' });
  let clock = TEST_NOW;
  const nextIso = () => new Date((clock += 1_000)).toISOString();

  const runCli = (repo: Repo, ...args: string[]): string => {
    const r = run([process.execPath, ...jobRuntimeExecArgv(), CLOCKED_CLI, nextIso(), ...args], repo.dir, repo.env);
    expect({ cmd: args.slice(0, 2).join(' '), code: r.code, stderr: r.code === 0 ? '' : r.stderr })
      .toEqual({ cmd: args.slice(0, 2).join(' '), code: 0, stderr: '' });
    return r.stdout;
  };

  const historySubjects = (repo: Repo): string[] =>
    (JSON.parse(runCli(repo, 'history', repo.dir, '--json')) as HistoryEntry[]).map(entry => entry.subject);

  // 1. Fresh init: input add, input painting, plan propose, interview-decision (step plan & auto)
  const initDir = join(tempDir(), 'subjects-init');
  expect(run([process.execPath, ...jobRuntimeExecArgv(), CLOCKED_CLI, nextIso(), 'init', initDir, '--no-install'], tempDir(), env).code).toBe(0);
  const initRepo: Repo = { dir: initDir, env };
  git(initRepo, 'config', '--local', 'user.name', 'Walk Runner');
  git(initRepo, 'config', '--local', 'user.email', 'walk@example.test');

  put(initDir, 'inputs/painting.png', readFileSync(join(import.meta.dir, '../templates/example-current/inputs/painting.png')));
  runCli(initRepo, 'input', 'add', 'inputs/painting.png', initDir, '--origin', `${SENTINEL} source`);
  runCli(initRepo, 'input', 'painting', 'inputs/painting.png', initDir);

  const partsPlanRel = put(initDir, 'plans/parts.md', 'Use core projection.\n');
  const partsPlanSha8 = sha256(readFileSync(join(initDir, partsPlanRel))).slice(0, 8);
  runCli(initRepo, 'plan', 'propose', 'parts', initDir, '--file', partsPlanRel, '--by', 'agent');
  const reasonRel = put(initDir, 'scratch/reason.txt', `${SENTINEL} follow plan.\n`);
  const valRel = put(initDir, 'scratch/assemble.json', '{"project":"core"}\n');
  const quoteRel = put(initDir, 'scratch/quote.txt', 'Use core projection.');
  runCli(initRepo, 'interview-decision', 'assemble', initDir, '--by', 'agent', '--reasoning-file', reasonRel, '--value-file', valRel, '--plan-quote-file', quoteRel);

  const projNow = JSON.parse(readFileSync(join(initDir, 'project.json'), 'utf8')) as JsonObject;
  const autoSet = {
    schema: OPTIONS_SPEC,
    id: 'set-rig-type-auto',
    question: 'rig_type',
    stage: 'interview',
    drafted_by: 'agent',
    drafted_at: nextIso(),
    context: optionContext(projNow, 'interview', clock, initDir),
    assembly: { rule: 'single' },
    asks: [{
      id: 'rig_type',
      prompt: `${SENTINEL} Choose rig type.`,
      options: [
        { id: 'idle', kind: 'value', label: 'Idle', effect: 'Idle.', fragment: 'character.idle', recommended: true, reason: 'Default.' },
        { id: 'bust', kind: 'value', label: 'Bust', effect: 'Bust.', fragment: 'character.bust', recommended: false },
        { id: 'other', kind: 'other', label: 'Other', effect: 'Other.', recommended: false },
        { id: 'auto', kind: 'auto', label: 'Auto', effect: 'Auto.', recommended: false },
      ],
    }],
  };
  const autoSetBytes = `${JSON.stringify(autoSet, null, 2)}\n`;
  const autoSetRel = put(initDir, 'evidence/interview/rig_type.json', autoSetBytes);
  runCli(initRepo, 'interview-options', 'rig_type', initDir, '--file', autoSetRel);
  const wordsRel = put(initDir, 'scratch/words.txt', `${SENTINEL} delegate.\n`);
  runCli(initRepo, 'interview-answer', 'rig_type', initDir, '--set', autoSetRel, '--sha256', sha256(Buffer.from(autoSetBytes)), '--pick', 'rig_type=auto', '--by', 'owner', '--owner-chat', wordsRel, '--said-at', nextIso(), '--relayed-by', 'agent');
  const fragRel = put(initDir, 'scratch/frag.json', '"character.idle"\n');
  runCli(initRepo, 'interview-decision', 'rig_type', initDir, '--by', 'agent', '--reasoning-file', reasonRel, '--fragment', `rig_type=${fragRel}`);

  const initSubjects = historySubjects(initRepo);
  expect(new Set(initSubjects).size).toBe(initSubjects.length);
  expect(initSubjects).toEqual([
    'interview-decision: rig_type (auto)',
    'interview-answer: rig_type = auto (relayed)',
    'interview-options: rig_type (set-rig-type-auto)',
    `interview-decision: assemble (parts plan ${partsPlanSha8})`,
    `plan propose: parts (${partsPlanRel} ${partsPlanSha8})`,
    'input painting: inputs/painting.png',
    'input add: inputs/painting.png',
  ]);
  for (const s of initSubjects) expect(s).not.toContain(SENTINEL);

  // 2. Numbered/parts-stage fixture: intake-report, diff-classes, derived add (into gitignored derived/), amend, record --adopt, direction --adopt, restart
  const numDir = realpathSync(fixture(p => {
    p.stage = 'parts';
    delete p.diff_map;
    delete p.direction_contract;
    const stamp = new Date(TEST_NOW).toISOString();
    for (const raw of (p.inputs as JsonObject[])) raw.at = stamp;
  }, 'example-numbered/example-project.json'));
  const numRepo: Repo = { dir: numDir, env };
  put(numDir, '.gitignore', GITIGNORE);
  git(numRepo, 'init', '-q');
  git(numRepo, 'config', '--local', 'user.name', 'Walk Runner');
  git(numRepo, 'config', '--local', 'user.email', 'walk@example.test');
  git(numRepo, 'add', '--', '.');
  git(numRepo, 'commit', '-qm', 'Seed numbered project');

  const preflight = readFileSync(join(import.meta.dir, 'fixtures/intake/preflight.json'));
  put(numDir, 'evidence/preflight.json', preflight);
  runCli(numRepo, 'intake-report', numDir, '--id', 'pf-1', '--report', 'evidence/preflight.json', '--sha256', sha256(preflight), '--parts-version', '2.16.0', '--by', 'agent');

  const diffRel = 'evidence/diff-check.json';
  cpSync(join(import.meta.dir, '../templates/example-numbered/evidence/diff-components.json'), join(numDir, diffRel));
  const classes = JSON.parse(runCli(numRepo, 'diff-classes', numDir, '--diff-report', diffRel)) as {
    id: string; key: { coverage_band: string; border_parts: string[] };
  }[];
  const triage = Object.fromEntries(classes.map(c => [
    c.id,
    { status: 'in-painting', why: `${SENTINEL} ${c.key.coverage_band} border ${c.key.border_parts[0] ?? 'covered'}.` },
  ]));
  const triageRel = put(numDir, 'scratch/triage.json', `${JSON.stringify({ classes: triage })}\n`);
  runCli(numRepo, 'diff-classes', numDir, '--diff-report', diffRel, '--triage-file', triageRel, '--by', 'agent');

  // Derived output inside gitignored derived/ commits only project.json, yet names source -> output!
  put(numDir, 'derived/matte.png', 'synthetic matte bytes');
  runCli(numRepo, 'derived', 'add', numDir, '--source', 'inputs/painting.png', '--file', 'derived/matte.png', '--operation', `${SENTINEL} matte`);

  put(numDir, 'inputs/amend-panel.svg', '<svg xmlns="http://www.w3.org/2000/svg"/>\n');
  const amendWords = put(numDir, 'scratch/amend.txt', `${SENTINEL} amend panel.\n`);
  runCli(numRepo, 'amend', 'parts', numDir, '--kind', 'part', '--target', 'panel', '--change', 'inputs/amend-panel.svg', '--by', 'owner', '--owner-chat', amendWords, '--said-at', nextIso(), '--relayed-by', 'agent');

  runCli(numRepo, 'direction', '--adopt', numDir);

  const preRestartSha8 = sha256(readFileSync(join(numDir, 'project.json'))).slice(0, 8);
  runCli(numRepo, 'restart', numDir, '--by', 'owner', '--owner-chat', amendWords, '--said-at', nextIso(), '--relayed-by', 'agent');

  const numSubjects = historySubjects(numRepo);
  expect(new Set(numSubjects).size).toBe(numSubjects.length);
  expect(numSubjects).toContain('intake-report: pf-1 (hit)');
  expect(numSubjects.some(s => /^diff-classes: evidence\/diff-check\.json \(\d+ components?\)$/.test(s))).toBe(true);
  expect(numSubjects).toContain('derived add: inputs/painting.png -> derived/matte.png');
  expect(numSubjects).toContain('amend: parts part panel (relayed)');
  expect(numSubjects).toContain('direction adopt: rig-create/direction-contract@1 (posts v3, v4)');
  expect(numSubjects).toContain(`restart: from ${preRestartSha8} (relayed)`);
  for (const s of numSubjects) {
    expect(s).not.toContain('update project.json');
    expect(s).not.toContain(SENTINEL);
  }

  // 2b. Legacy versions: record parts|rig|motion|direction --adopt
  const adoptDir = join(tempDir(), 'subjects-adopt');
  mkdirSync(adoptDir, { recursive: true });
  const adoptRepo: Repo = { dir: adoptDir, env };
  put(adoptDir, '.gitignore', GITIGNORE);
  const writeLegacy = (path: string, body: string) => {
    put(adoptDir, path, body);
    return { path, sha256: sha256(Buffer.from(body)), bytes: Buffer.byteLength(body) };
  };
  const adoptRecord: JsonObject = {
    ...freshProjectRecord('subjects-adopt', TEST_NOW),
    stage: 'parts',
    stage_values: [...HISTORICAL_STAGE_VALUES],
  };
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
  put(adoptDir, 'project.json', `${JSON.stringify(adoptRecord, null, 2)}\n`);
  git(adoptRepo, 'init', '-q');
  git(adoptRepo, 'config', '--local', 'user.name', 'Walk Runner');
  git(adoptRepo, 'config', '--local', 'user.email', 'walk@example.test');
  git(adoptRepo, 'add', '--', '.');
  git(adoptRepo, 'commit', '-qm', 'Seed legacy adopt project');
  for (const kind of ['parts', 'rig', 'motion', 'direction'] as const) {
    runCli(adoptRepo, 'record', kind, adoptDir, '--adopt');
  }
  expect(historySubjects(adoptRepo)).toEqual([
    'record direction adopt: v7',
    'record motion adopt: v4',
    'record rig adopt: v4',
    'record parts adopt: v4',
  ]);

  // 3. Clear retained checkpoint evidence and record collection binding.
  const cw = checkpointWorkspace();
  const cpRepo: Repo = { dir: cw.root, env };
  put(cw.root, '.gitignore', GITIGNORE);
  git(cpRepo, 'init', '-q');
  git(cpRepo, 'config', '--local', 'user.name', 'Walk Runner');
  git(cpRepo, 'config', '--local', 'user.email', 'walk@example.test');
  git(cpRepo, 'add', '--', '.');
  git(cpRepo, 'commit', '-qm', 'Seed checkpoint workspace');
  cw.attach();
  git(cpRepo, 'add', '--', 'project.json');
  git(cpRepo, 'commit', '-qm', `checkpoint-evidence: ${cw.packet.checkpointId}`, '-m',
    `writer: rig-create checkpoint-evidence --file evidence/checkpoint/packets.json\ncommand: checkpoint-evidence\nchanged: project.json ${jobHash(readFileSync(join(cw.root, 'project.json'))).slice(0, 12)}\nstale: none\ncreate: @rig-c/create 2.8.0`);
  runCli(cpRepo, 'checkpoint-evidence', cw.root, '--clear');
  const cpSubjects = historySubjects(cpRepo);
  expect(cpSubjects).toEqual([
    'checkpoint-evidence: clear',
    `checkpoint-evidence: ${cw.packet.checkpointId}`,
  ]);

  const colRoot = join(tempDir(), 'subjects-col');
  expect(run([process.execPath, ...jobRuntimeExecArgv(), CLOCKED_CLI, nextIso(), 'init', '--collection', colRoot, '--no-install'], tempDir(), env).code).toBe(0);
  const colRepo: Repo = { dir: colRoot, env };
  git(colRepo, 'config', '--local', 'user.name', 'Walk Runner');
  git(colRepo, 'config', '--local', 'user.email', 'walk@example.test');
  const memberDir = join(colRoot, 'members/alpha');
  cpSync(join(import.meta.dir, '../templates/example-current'), memberDir, { recursive: true });
  const mRec = JSON.parse(readFileSync(join(memberDir, 'project.json'), 'utf8')) as JsonObject;
  mRec.name = 'alpha';
  delete mRec.collection;
  writeFileSync(join(memberDir, 'project.json'), `${JSON.stringify(mRec, null, 2)}\n`);
  const cRec = JSON.parse(readFileSync(join(colRoot, 'collection.json'), 'utf8')) as JsonObject;
  cRec.members = [{ name: 'alpha', project: 'members/alpha/project.json', input: null, note: null }];
  writeFileSync(join(colRoot, 'collection.json'), `${JSON.stringify(cRec, null, 2)}\n`);
  git(colRepo, 'add', '--', '.');
  git(colRepo, 'commit', '-qm', 'Seed collection member');
  const memberRepo: Repo = { dir: memberDir, env, repoRoot: colRoot };
  runCli(memberRepo, 'collection-binding', memberDir);
  const memberSubjects = historySubjects(memberRepo);
  expect(memberSubjects).toHaveLength(1);
  expect(memberSubjects[0]).toMatch(/^collection-binding: subjects-col\/alpha \([0-9a-f]{8}\)$/);
}, 60_000);
