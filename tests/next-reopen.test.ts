import { afterEach, expect, test } from 'bun:test';
import { cpSync, existsSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { checkProject } from '../src/check.ts';
import { optionContext } from '../src/choices.ts';
import { nextProject } from '../src/next.ts';
import { USAGE_EXIT } from '../src/refusal.ts';
import { stepStatusCommand, signoffCommand, testClock } from './clock.ts';
import { readHistoricalRigV1Approval, seedStoredVerdict, seedStoredVersionSignoff, selectHistoricalSignoffTarget } from './historical-review-fixture.ts';
import { plantLegacyReopen, arr, obj } from './fixtures.ts';
import { tempDir } from './helpers.ts';
import { seedRetainedDirectionPost, seedRetainedDraft, seedRetainedRigVersion, seedRetainedScene } from './numbered-seed.ts';
import type { JsonObject } from '../src/templates.ts';
import { REPO, CHAIN_DIR, CHECKPOINTS_DIR, CHAIN_NOW, historicalAdvance, sha256, runMainCapture, printedArgs, expectRetiredVerdict, expectNumberedPostReadOnly } from './next-test-helpers.ts';

afterEach(() => testClock.reset());

function retainChainRigV1Approval(file: string, { verdict, signoff } = readHistoricalRigV1Approval()): void {
  const project = JSON.parse(readFileSync(file, 'utf8')) as JsonObject;
  arr(obj(arr(project.versions)[0]).verdicts).push(verdict);
  arr(project.signoffs).push(signoff);
  writeFileSync(file, `${JSON.stringify(project, null, 2)}\n`);
}

test('#579 after a rig-review reopen, next omits history rig versions and lapsed rig-review signoff, keeps numbered registrations read-only, and keeps post stages free of history rigs', () => {
  const dir = join(tempDir(), 'reopen-rig-review');
  cpSync(join(CHECKPOINTS_DIR, '3-rig-review'), dir, { recursive: true });
  const file = join(dir, 'project.json');

  // Control: a project without a reopen keeps today's next output.
  const unreopened = nextProject(dir, CHAIN_NOW);
  expect(unreopened.refusals).toEqual([]);
  expect(unreopened.awaits).toEqual(['versions[n=1].verdicts[review=rig-review]']);
  expectRetiredVerdict(unreopened, 'versions[n=1].verdicts[review=rig-review]');

  // Step 1: Rig v1 is accepted and rig-review is signed on it.
  const approvalWords = readFileSync(join(dir, 'evidence/approval.txt'), 'utf8');
  testClock.set(new Date(CHAIN_NOW));
  const historical = readHistoricalRigV1Approval();
  expect(historical.verdict.verbatim).toBe(approvalWords);
  expect(historical.signoff.verbatim).toBe(approvalWords);
  retainChainRigV1Approval(file, historical);

  // Prepare the synthetic registration source cohort for v2 (pre-reopen) and v3 (post-reopen).
  cpSync(join(REPO, 'tests/fixtures/rig-registration'), join(dir, 'rebuild-source'), { recursive: true });
  const putSource = (path: string, value: unknown): void =>
    writeFileSync(
      join(dir, 'rebuild-source', path),
      typeof value === 'string' || Buffer.isBuffer(value) ? value : JSON.stringify(value),
    );
  putSource('config.json', { key: 'synthetic', requirements: 'requirements.json' });
  putSource('requirements.json', {
    spec: 'spine-parts-requirements/1',
    fps: 4,
    requirements: [],
    setup_painting: { required: true },
  });
  putSource('adapter.json', []);
  cpSync(join(dir, 'derived/drafts/chain/input'), join(dir, 'rebuild-source/parts'), { recursive: true });
  cpSync(join(dir, 'outputs/v1/out/check/build/skeleton.model.json'), join(dir, 'rebuild-source/build/skeleton.model.json'));
  putSource('check.json', { spec: 'rig-parts-check/1', bar_outcomes: { gate: { status: 'PASS' } },
    build: { model_sha256: sha256(readFileSync(join(dir, 'rebuild-source/build/skeleton.model.json'))) } });
  const setBuildTime = (iso: string): void => {
    putSource('at-source.json', { finished_at: iso });
    putSource('run.json', {
      spec: 'rigc-run/1',
      package: { name: 'rig-c', version: '3.4.1' },
      command: 'build',
      started_at: iso,
      finished_at: iso,
      inputs: [
        { role: 'rig', path: '../rig/rig.json', sha256: '1'.repeat(64) },
        { role: 'motion', path: '../rig/motion.json', sha256: '2'.repeat(64) },
      ],
      outputs: [
        { path: '../compile-report.json', sha256: '3'.repeat(64) },
        { path: 'skeleton.model.json', sha256: '4'.repeat(64) },
      ],
    });
  };
  const bindings: Record<string, string> = {
    '--parts': 'parts',
    '--rig': 'rig',
    '--build': 'build',
    '--idle': 'idle',
    '--config': 'config.json',
    '--path-adapter': 'adapter.json',
    '--compile-report': 'compile-report.json',
    '--toolchain-lock': 'package-lock.json',
    '--run-record': 'run.json',
    '--at-source': 'at-source.json',
  };
  const registerRig = (n: number, builtIso: string, regNow: number): void => {
    setBuildTime(builtIso);
    const res = seedRetainedRigVersion(
      [
        String(n),
        dir,
        ...Object.entries(bindings).flatMap(([flag, rel]) => [flag, `rebuild-source/${rel}`]),
        '--at-pointer',
        '/finished_at',
        '--by',
        'registrant',
      ],
      regNow,
    );
    expect(res.exit).toBe(0);
  };

  // Register Rig v2 (built before any reopen).
  const v2At = CHAIN_NOW + 1000;
  registerRig(2, new Date(v2At).toISOString(), v2At);

  // Step 2: Reopen rig-review.
  const reopenAt = CHAIN_NOW + 2000;
  const reopenWords = join(dir, 'reopen-words.txt');
  writeFileSync(reopenWords, 'Reopen rig-review to rebuild the synthetic rig.\n');
  testClock.set(new Date(reopenAt));
  plantLegacyReopen(dir, 'rig-review', { by: 'owner', wordsFile: reopenWords });

  // Attempting to sign rig-review on the history acceptance refuses: the CLI writer is retired (exit 2)
  // and target selection refuses with RIG_VERSION_UNACCEPTED, leaving project.json byte-identical.
  const beforeRefusedSign = readFileSync(file);
  const refusedSign = runMainCapture(
    ['signoff', 'rig-review', dir, '--by', 'user', '--verbatim-file', join(dir, 'evidence/approval.txt')],
    reopenAt,
  );
  expect(refusedSign.code).toBe(USAGE_EXIT);
  expect(refusedSign.stderr).toContain('NUMBERED_WRITER_REMOVED');
  expect(() => selectHistoricalSignoffTarget(dir, JSON.parse(readFileSync(file, 'utf8')) as JsonObject, 'rig-review', undefined, reopenAt))
    .toThrow(expect.objectContaining({ code: 'RIG_VERSION_UNACCEPTED' }));
  expect(readFileSync(file)).toEqual(beforeRefusedSign);

  const staleProject = JSON.parse(readFileSync(file, 'utf8')) as JsonObject;
  expect(() => optionContext(staleProject, 'post-interview', reopenAt, dir))
    .toThrow(expect.objectContaining({ code: 'INTERVIEW_OPTIONS_STALE' }));

  const beforePostReopenRig = nextProject(dir, reopenAt);
  expect(beforePostReopenRig.refusals).toEqual([]);
  expect(beforePostReopenRig.moves).toContainEqual(expect.objectContaining({
    role: 'agent', field: 'versions', awaits: 'versions', command: null,
    act: expect.stringContaining('Numbered rig registrations are read-only.'),
  }));
  expect(beforePostReopenRig.moves.some(move => move.field.startsWith('current.') || /\brig-version\b/.test(move.command ?? ''))).toBe(false);
  expect(checkProject(dir, undefined, { now: reopenAt, readOnly: true }).warnings).toContainEqual({
    code: 'RIG_CHECK_REPORT_MISSING', path: 'versions[v2].registration.check_report',
    message: expect.stringContaining('rig-parts check --rig <rig dir> --parts <parts dir> --source <painting> --requirements <requirements file> --out <check dir>'),
  });
  expect(beforePostReopenRig.moves.some(m => m.lapse !== undefined)).toBe(false);
  expect(beforePostReopenRig.moves.some(m => m.review_act?.version_id === 'v1' || m.review_act?.version_id === 'v2')).toBe(false);
  expect(beforePostReopenRig.moves.some(m => m.review_act?.kind === 'signoff')).toBe(false);

  const v3At = reopenAt + 1000;
  setBuildTime(new Date(v3At).toISOString());
  const postReopenBindings = { ...bindings, '--check-report': 'check.json' };
  expect(seedRetainedRigVersion([
    '3', dir, ...Object.entries(postReopenBindings).flatMap(([flag, path]) => [flag, `rebuild-source/${path}`]),
    '--at-pointer', '/finished_at', '--by', 'registrant',
  ], v3At).exit).toBe(0);
  const reboundProject = JSON.parse(readFileSync(file, 'utf8')) as JsonObject;
  // #981: rig-version no longer binds a parts approval.
  expect(arr(reboundProject.versions).map(obj).find(v => v.n === 3)?.accepted_parts).toBeUndefined();

  // After registration, the live replacement rig carries the pending verdict gate.
  const afterPostReopenRig = nextProject(dir, v3At);
  expect(afterPostReopenRig.refusals).toEqual([]);
  expect(afterPostReopenRig.awaits.filter(field => !field.startsWith('current.'))).toEqual(['versions[n=3].verdicts[review=rig-review]']);
  expect(afterPostReopenRig.moves.some(m => m.lapse !== undefined)).toBe(false);
  expect(afterPostReopenRig.moves.some(m => m.review_act?.version_id === 'v1' || m.review_act?.version_id === 'v2')).toBe(false);
  expect(afterPostReopenRig.moves.some(m => m.command?.includes('--rig 1') || m.command?.includes('--rig 2'))).toBe(false);
  expect(afterPostReopenRig.moves.some(m => m.review_act?.kind === 'signoff')).toBe(false);
  expectRetiredVerdict(afterPostReopenRig, 'versions[n=3].verdicts[review=rig-review]');

  // Post stages after such a reopen (post and direction-review) must not list history rig versions (v1 or v2).
  // Record a still frame on v3, accept v3 at rig-review, sign rig-review on v3, and advance through post-interview to post via writers.
  const v3StillPath = 'outputs/v3/idle/idle@4fps/f0000.png';
  const v3StillSha = sha256(readFileSync(join(dir, v3StillPath)));
  const withStill = JSON.parse(readFileSync(file, 'utf8')) as JsonObject;
  const v3Entry = arr(withStill.versions).map(obj).find(v => v.n === 3)!;
  v3Entry.evidence = [{ kind: 'still', path: v3StillPath, sha256: v3StillSha, camera: 'fixed', frame: 0 }];
  writeFileSync(file, `${JSON.stringify(withStill, null, 2)}\n`);

  const acceptAt = v3At + 1000;
  testClock.set(new Date(acceptAt));
  seedStoredVerdict(dir, 3, {
    review: 'rig-review',
    verdict: 'accepted',
    by: 'user',
    at: acceptAt,
    verbatim: approvalWords,
    source: 'synthetic example',
  });
  seedStoredVersionSignoff(dir, 'rig-review', 3, { by: 'user', at: acceptAt, verbatim: approvalWords });
  historicalAdvance(dir, 'post-interview', acceptAt + 1000);
  for (const q of ['camera_depth', 'post_timing', 'post_composition']) {
    const optProject = JSON.parse(readFileSync(file, 'utf8')) as JsonObject;
    const set = JSON.parse(readFileSync(join(CHAIN_DIR, `evidence/interview/${q}.json`), 'utf8')) as JsonObject;
    set.id = `printed-${q}`;
    set.drafted_at = new Date(acceptAt + 1000).toISOString();
    set.context = optionContext(optProject, String(set.stage), acceptAt + 1000, dir);
    const setRel = `evidence/printed-${q}.json`;
    const setBytes = JSON.stringify(set);
    writeFileSync(join(dir, setRel), setBytes);
    expect(runMainCapture(['interview-options', q, dir, '--file', setRel], acceptAt + 1000)).toMatchObject({ code: 0, stderr: '' });
    expect(
      runMainCapture(
        ['interview-answer', q, dir, '--set', setRel, '--sha256', sha256(setBytes), '--by', 'user', '--pick', `${q}=keep`],
        acceptAt + 1000,
      ),
    ).toMatchObject({ code: 0, stderr: '' });
  }
  for (const id of ['camera', 'timing', 'composition']) {
    const planMove = nextProject(dir, acceptAt + 1000).moves.find(m => m.command?.startsWith(`rig-create plan add ${id} `))!;
    expect(runMainCapture(printedArgs(planMove.command!).slice(1), acceptAt + 1000)).toMatchObject({ code: 0, stderr: '' });
  }
  testClock.set(new Date(acceptAt + 2000));
  signoffCommand(['post-interview', dir, '--by', 'user', '--verbatim-file', join(dir, 'evidence/approval.txt')]);
  historicalAdvance(dir, 'post', acceptAt + 3000);
  testClock.set(new Date(acceptAt + 3000));
  for (const id of ['camera', 'timing', 'composition']) {
    stepStatusCommand([id, 'in-progress', dir, '--by', 'agent']);
    stepStatusCommand([id, 'done', dir, '--by', 'agent']);
  }
  expect(runMainCapture(['direction', '--adopt', dir], acceptAt + 3000)).toMatchObject({ code: 0, stderr: '' });

  // At post stage after the rig-review reopen, next omits both the live and historical numbered writers.
  const atPost = nextProject(dir, acceptAt + 3000);
  expect(atPost.refusals).toEqual([]);
  expect(atPost.moves.some(m => m.lapse !== undefined)).toBe(false);
  expect(atPost.moves.some(m => m.review_act?.version_id === 'v1' || m.review_act?.version_id === 'v2')).toBe(false);
  expectNumberedPostReadOnly(atPost);

  // Seed the retained scene on rig v3 to exercise the historical post reader.
  const composition = arr(obj(obj(JSON.parse(readFileSync(file, 'utf8')).interview).post).items).map(obj)
    .find(item => item.id === 'post_composition')!;
  const guide = obj(composition.guide);
  const background = String(obj(obj(obj(guide.value).scene).background).path);
  if (!existsSync(join(dir, background))) {
    cpSync(join(CHAIN_DIR, 'inputs/background.png'), join(dir, background));
    expect(runMainCapture(['input', 'add', background, dir, '--origin', 'synthetic prepared scene plate'], acceptAt + 3000))
      .toMatchObject({ code: 0, stderr: '' });
  }
  const citationsPath = 'evidence/printed-scene-citations.json';
  writeFileSync(join(dir, citationsPath), JSON.stringify({ background: {
    guide: 'post_composition', asks: ['post_composition'], quote: guide.verbatim,
  } }));
  const sceneArgs = ['write', dir, '--rig', '3', '--background', background, '--citations-file', citationsPath];
  expect(seedRetainedScene(sceneArgs, acceptAt + 3000).exit).toBe(0);
  expectNumberedPostReadOnly(nextProject(dir, acceptAt + 3000));
  const afterSceneProject = JSON.parse(readFileSync(file, 'utf8')) as JsonObject;
  const latestScene = obj(arr(afterSceneProject.scenes).at(-1));
  const v3ModelPath = 'derived/review/v3/out/check/build/skeleton.model.json';
  const dirDoc = JSON.parse(readFileSync(join(CHAIN_DIR, 'evidence/direction-input.json'), 'utf8')) as JsonObject;
  dirDoc.scene = { n: latestScene.n!, path: latestScene.path!, sha256: latestScene.sha256! };
  dirDoc.rig = { version: 3, model: { path: v3ModelPath, sha256: sha256(readFileSync(join(dir, v3ModelPath))) } };
  for (const section of ['camera', 'timing'] as const) {
    const guideId = section === 'camera' ? 'camera_depth' : 'post_timing';
    const guide = obj(arr(obj(obj(afterSceneProject.interview).post).items).map(obj).find(i => i.id === guideId)!.guide);
    obj(obj(dirDoc.citations)[section]).quote = guide.verbatim!;
  }
  writeFileSync(join(dir, 'evidence/direction-input.json'), JSON.stringify(dirDoc));
  expect(
    seedRetainedDirectionPost(
      ['write', '4', dir, '--file', 'evidence/direction-input.json', '--rig', '3'],
      acceptAt + 4000,
    ).exit,
  ).toBe(0);
  historicalAdvance(dir, 'direction-review', acceptAt + 5000);

  const atDirectionReview = nextProject(dir, acceptAt + 5000);
  expect(atDirectionReview.refusals).toEqual([]);
  expect(atDirectionReview.moves.some(m => m.lapse !== undefined)).toBe(false);
  expect(atDirectionReview.moves.some(m => m.review_act?.version_id === 'v1' || m.review_act?.version_id === 'v2' || m.review_act?.version_id === 'v3')).toBe(false);
  expect(atDirectionReview.moves.some(m => m.command?.includes('--rig 1') || m.command?.includes('--rig 2') || m.command?.includes('--rig 3'))).toBe(false);
  expectNumberedPostReadOnly(atDirectionReview);

  // Consumer-clone shape: post v4 is reviewed and signed at direction-review, then rig-review is reopened,
  // a new rig v5 is registered, accepted and signed, and a new unreviewed post v6 reaches direction-review.
  testClock.set(new Date(acceptAt + 5500));
  seedStoredVerdict(dir, 4, {
    review: 'direction-review',
    verdict: 'accepted',
    by: 'user',
    at: acceptAt + 5500,
    verbatim: approvalWords,
    source: 'synthetic example',
  });
  seedStoredVersionSignoff(dir, 'direction-review', 4, { by: 'user', at: acceptAt + 5500, verbatim: approvalWords });

  const reopen2At = acceptAt + 6000;
  testClock.set(new Date(reopen2At));
  plantLegacyReopen(dir, 'rig-review', { by: 'owner', wordsFile: reopenWords });

  const v5At = reopen2At + 1000;
  registerRig(5, new Date(v5At).toISOString(), v5At);
  const v5StillPath = 'outputs/v5/idle/idle@4fps/f0000.png';
  const v5StillSha = sha256(readFileSync(join(dir, v5StillPath)));
  const withV5Still = JSON.parse(readFileSync(file, 'utf8')) as JsonObject;
  const v5Entry = arr(withV5Still.versions).map(obj).find(v => v.n === 5)!;
  v5Entry.evidence = [{ kind: 'still', path: v5StillPath, sha256: v5StillSha, camera: 'fixed', frame: 0 }];
  writeFileSync(file, `${JSON.stringify(withV5Still, null, 2)}\n`);

  const acceptV5At = v5At + 1000;
  testClock.set(new Date(acceptV5At));
  seedStoredVerdict(dir, 5, {
    review: 'rig-review',
    verdict: 'accepted',
    by: 'user',
    at: acceptV5At,
    verbatim: approvalWords,
    source: 'synthetic example',
  });
  seedStoredVersionSignoff(dir, 'rig-review', 5, { by: 'user', at: acceptV5At, verbatim: approvalWords });
  historicalAdvance(dir, 'post-interview', acceptV5At + 1000);
  testClock.set(new Date(acceptV5At + 2000));
  signoffCommand(['post-interview', dir, '--by', 'user', '--verbatim-file', join(dir, 'evidence/approval.txt')]);
  historicalAdvance(dir, 'post', acceptV5At + 3000);
  testClock.set(new Date(acceptV5At + 3000));
  for (const id of ['camera', 'timing', 'composition']) {
    stepStatusCommand([id, 'in-progress', dir, '--by', 'agent']);
    stepStatusCommand([id, 'done', dir, '--by', 'agent']);
  }
  expect(
    seedRetainedScene(
      ['write', dir, '--rig', '5', '--background', 'inputs/background.png', '--citations-file', 'evidence/printed-scene-citations.json'],
      acceptV5At + 3000,
    ).exit,
  ).toBe(0);
  const afterV5SceneProject = JSON.parse(readFileSync(file, 'utf8')) as JsonObject;
  const latestV5Scene = obj(arr(afterV5SceneProject.scenes).at(-1));
  const v5ModelPath = 'derived/review/v5/out/check/build/skeleton.model.json';
  dirDoc.scene = { n: latestV5Scene.n!, path: latestV5Scene.path!, sha256: latestV5Scene.sha256! };
  dirDoc.rig = { version: 5, model: { path: v5ModelPath, sha256: sha256(readFileSync(join(dir, v5ModelPath))) } };
  writeFileSync(join(dir, 'evidence/direction-input.json'), JSON.stringify(dirDoc));
  expect(
    seedRetainedDirectionPost(
      ['write', '6', dir, '--file', 'evidence/direction-input.json', '--rig', '5'],
      acceptV5At + 4000,
    ).exit,
  ).toBe(0);
  historicalAdvance(dir, 'direction-review', acceptV5At + 5000);

  const afterSignedPostReopen = nextProject(dir, acceptV5At + 5000);
  expect(afterSignedPostReopen.refusals).toEqual([]);
  expectNumberedPostReadOnly(afterSignedPostReopen);
  expect(afterSignedPostReopen.moves.some(m => m.lapse !== undefined)).toBe(false);
}, 30_000);

test('#587 after a parts-review reopen, next reports the retired verdict gate on a retained draft', () => {
  const dir = join(realpathSync(tempDir()), 'reopen-parts-review-draft-verdict');
  cpSync(join(CHECKPOINTS_DIR, '3-rig-review'), dir, { recursive: true });
  const file = join(dir, 'project.json');
  const words = join(dir, 'words.txt');
  writeFileSync(words, 'Synthetic owner words.\n');

  // Record accepted rig v1, register rig v2, and bounce rig v2 so both REOPEN_VERDICT_LAPSED and FEEDBACK_OPEN are live warnings after reopen.
  const ownerWords = readFileSync(words, 'utf8');
  testClock.set(new Date(CHAIN_NOW));
  retainChainRigV1Approval(file);

  cpSync(join(REPO, 'tests/fixtures/rig-registration'), join(dir, 'rebuild-source'), { recursive: true });
  const putSource = (path: string, value: unknown): void =>
    writeFileSync(
      join(dir, 'rebuild-source', path),
      typeof value === 'string' || Buffer.isBuffer(value) ? value : JSON.stringify(value),
    );
  putSource('config.json', { key: 'synthetic', requirements: 'requirements.json' });
  putSource('requirements.json', {
    spec: 'spine-parts-requirements/1',
    fps: 4,
    requirements: [],
    setup_painting: { required: true },
  });
  putSource('adapter.json', []);
  cpSync(join(dir, 'derived/drafts/chain/input'), join(dir, 'rebuild-source/parts'), { recursive: true });
  cpSync(join(dir, 'outputs/v1/out/check/build/skeleton.model.json'), join(dir, 'rebuild-source/build/skeleton.model.json'));
  const v2Iso = new Date(CHAIN_NOW + 1000).toISOString();
  putSource('at-source.json', { finished_at: v2Iso });
  putSource('run.json', {
    spec: 'rigc-run/1',
    package: { name: 'rig-c', version: '3.4.1' },
    command: 'build',
    started_at: v2Iso,
    finished_at: v2Iso,
    inputs: [
      { role: 'rig', path: '../rig/rig.json', sha256: '1'.repeat(64) },
      { role: 'motion', path: '../rig/motion.json', sha256: '2'.repeat(64) },
    ],
    outputs: [
      { path: '../compile-report.json', sha256: '3'.repeat(64) },
      { path: 'skeleton.model.json', sha256: '4'.repeat(64) },
    ],
  });
  expect(
    seedRetainedRigVersion(
      [
        '2',
        dir,
        '--parts',
        'rebuild-source/parts',
        '--rig',
        'rebuild-source/rig',
        '--build',
        'rebuild-source/build',
        '--idle',
        'rebuild-source/idle',
        '--config',
        'rebuild-source/config.json',
        '--path-adapter',
        'rebuild-source/adapter.json',
        '--compile-report',
        'rebuild-source/compile-report.json',
        '--toolchain-lock',
        'rebuild-source/package-lock.json',
        '--run-record',
        'rebuild-source/run.json',
        '--at-source',
        'rebuild-source/at-source.json',
        '--at-pointer',
        '/finished_at',
        '--by',
        'registrant',
      ],
      CHAIN_NOW + 1000,
    ).exit,
  ).toBe(0);

  testClock.set(new Date(CHAIN_NOW + 2000));
  seedStoredVerdict(dir, 2, {
    review: 'rig-review',
    verdict: 'bounced',
    by: 'user',
    at: CHAIN_NOW + 2000,
    verbatim: ownerWords,
    source: 'synthetic bounce',
    on_items: [{ id: 'rig_type', answer_was: 'user' }],
  });

  // Reopen parts-review, seed the retained draft, then record its structure and diff evidence.
  const reopenAt = CHAIN_NOW + 3000;
  testClock.set(new Date(reopenAt));
  plantLegacyReopen(dir, 'parts-review', { by: 'user', wordsFile: words });

  const draftId = 'chain-reopened';
  cpSync(join(dir, 'derived/drafts/chain'), join(dir, `derived/drafts/${draftId}`), { recursive: true });
  expect(
    seedRetainedDraft(
      [
        draftId,
        dir,
        '--config',
        `derived/drafts/${draftId}/config.json`,
        '--from',
        `derived/drafts/${draftId}/out`,
        '--parts',
        `derived/drafts/${draftId}/input`,
      ],
      reopenAt + 1000,
    ).exit,
  ).toBe(0);
  expect(
    runMainCapture(
      ['structure-snapshot', dir, '--draft', draftId, '--out', `evidence/structure-${draftId}.json`],
      reopenAt + 2000,
    ),
  ).toMatchObject({ code: 0, stderr: '' });
  const diffReport = JSON.parse(readFileSync(join(dir, 'evidence/diff-components.json'), 'utf8')) as {
    components: { id: string }[];
  };
  const triagePath = join(dir, 'evidence/diff-triage.json');
  writeFileSync(
    triagePath,
    `${JSON.stringify(
      {
        components: Object.fromEntries(
          diffReport.components.map(c => [c.id, { status: 'in-painting', why: 'synthetic component' }]),
        ),
      },
      null,
      2,
    )}\n`,
  );
  expect(
    runMainCapture(
      ['diff-classes', dir, '--diff-report', 'evidence/diff-components.json', '--triage-file', 'evidence/diff-triage.json', '--by', 'agent'],
      reopenAt + 3000,
    ),
  ).toMatchObject({ code: 0, stderr: '' });

  const checked = checkProject(dir, undefined, { now: reopenAt + 4000, readOnly: true });
  expect(checked.refusals).toEqual([]);
  expect(checked.warnings.map(w => w.code)).toContain('FEEDBACK_OPEN');
  expect(checked.warnings.map(w => w.code)).toContain('REOPEN_VERDICT_LAPSED');

  const beforeNext = readFileSync(file);
  for (const withFeedbackOpen of [true, false]) {
    if (!withFeedbackOpen) {
      const current = JSON.parse(beforeNext.toString('utf8')) as JsonObject;
      current.versions = arr(current.versions).filter(v => obj(v).n !== 2);
      writeFileSync(file, `${JSON.stringify(current, null, 2)}\n`);
    }
    const snapshot = readFileSync(file);
    const report = nextProject(dir, reopenAt + 4000);
    expect(readFileSync(file)).toEqual(snapshot);
    expect(report.stage).toBe('parts');
    expect(report.effective_stage).toBe('parts');
    expect(report.refusals).toEqual([]);
    expect(report.awaits).toEqual([`review_acts[kind=parts-verdict,draft_id=${draftId}]`]);
    expect(report.moves.some(m => m.command?.includes('rig-version'))).toBe(false);
    expect(report.moves).toHaveLength(1);
    expectRetiredVerdict(report, `review_acts[kind=parts-verdict,draft_id=${draftId}]`);
  }
});

test('#656 after a reopen to rigging-interview with a lapsed post-interview signoff, next shows post-interview as future work without job open --plan', () => {
  const dir = join(realpathSync(tempDir()), 'reopen-rigging-interview-lapsed-post');
  cpSync(join(CHECKPOINTS_DIR, '4-direction-post'), dir, { recursive: true });
  const words = join(dir, 'words.txt');
  writeFileSync(words, 'Reopen to rigging-interview.\n');
  const reopenAt = Date.parse('2026-11-06T02:00:00Z');
  testClock.set(new Date(reopenAt));
  plantLegacyReopen(dir, 'rigging-interview', { by: 'owner', wordsFile: words });

  const report = nextProject(dir, reopenAt);
  expect(report.stage).toBe('rigging');
  expect(report.effective_stage).toBe('rigging');
  expect(report.refusals).toEqual([]);

  const postMoves = report.moves.filter(m => m.awaits === 'signoffs[stage=post-interview]');
  expect(postMoves).toHaveLength(1);
  expect(postMoves[0]).toMatchObject({
    role: 'human',
    field: 'reopens[0]',
    awaits: 'signoffs[stage=post-interview]',
    command: null,
    lapse: expect.objectContaining({ code: 'REOPEN_SIGNOFF_LAPSED' }),
  });

  expect(postMoves[0]).not.toHaveProperty('review_act');
  const rigMoves = report.moves.filter(m => m.awaits === 'signoffs[stage=rigging-interview]');
  expect(rigMoves.some(m => m.command?.includes('--plan'))).toBe(false);
  expect(rigMoves.some(m => m.role === 'human' && m.command?.includes('signoff rigging-interview') && m.command.includes('--owner-chat'))).toBe(true);
});

test.each([
  { label: 'an unmet motion bar', motion: 'in-progress', advance: false },
  { label: 'every bar met', motion: 'done', advance: true },
])('#754 next at rigging with $label does not offer job open --rig', ({ motion, advance }) => {
  const dir = join(tempDir(), 'rigging-rig-open');
  cpSync(join(CHECKPOINTS_DIR, '3-rig-review'), dir, { recursive: true });
  const file = join(dir, 'project.json');
  const project = JSON.parse(readFileSync(file, 'utf8')) as JsonObject;
  project.stage = 'rigging';
  project.advances = arr(project.advances).filter(entry => obj(entry).stage !== 'rig-review');
  arr(obj(project.plan).steps).map(obj).find(step => step.id === 'motion')!.status = motion;
  writeFileSync(file, `${JSON.stringify(project, null, 2)}\n`);
  const report = nextProject(dir, CHAIN_NOW);
  expect(report.effective_stage).toBe('rigging');
  expect(report.moves.some(move => (move.command ?? '').includes('job open') && (move.command ?? '').includes('--rig'))).toBe(false);
  expect(report.moves.some(move => move.command === `rig-create advance motion ${dir}`)).toBe(advance);
  // #681: motion has no checkpoint, so it goes from in-progress straight to done.
  if (!advance) expect(report.moves.map(move => move.command)).toContain(`rig-create step-status motion done ${dir} --by agent`);
});

test('#773 a reopened rigging reports retired draft review and registration without suggesting current writes', () => {
  const dir = join(tempDir(), 'reopen-draft');
  cpSync(join(CHECKPOINTS_DIR, '3-rig-review'), dir, { recursive: true });
  testClock.set(new Date(CHAIN_NOW));
  const file = join(dir, 'project.json');
  retainChainRigV1Approval(file);
  const reopenAt = CHAIN_NOW + 2000;
  const reopenWords = join(dir, 'reopen-words.txt');
  writeFileSync(reopenWords, 'Reopen rigging to rebuild the synthetic rig.\n');
  testClock.set(new Date(reopenAt));
  plantLegacyReopen(dir, 'rigging', { by: 'owner', wordsFile: reopenWords });
  // Finish the reopened rig steps so only the draft decides which registration moves show.
  const reopened = JSON.parse(readFileSync(file, 'utf8')) as JsonObject;
  for (const step of arr(obj(reopened.plan).steps).map(obj)) if (step.phase === 'rig') step.status = 'done';
  writeFileSync(file, `${JSON.stringify(reopened, null, 2)}\n`);

  // A compiled draft built after the reopen, with no verdict yet.
  const draftId = 'reopened';
  const draft = `derived/drafts/${draftId}`;
  cpSync(join(dir, 'derived/drafts/chain/input'), join(dir, draft, 'out'), { recursive: true });
  for (const file of ['config.json', 'interview-requirements.json']) cpSync(join(dir, 'derived/drafts/chain', file), join(dir, draft, file));
  cpSync(join(REPO, 'tests/fixtures/rig-registration/rig'), join(dir, draft, 'out/rig'), { recursive: true });
  cpSync(join(REPO, 'tests/fixtures/rig-registration/build'), join(dir, draft, 'out/check/build'), { recursive: true });
  expect(seedRetainedDraft([draftId, dir, '--config', `${draft}/config.json`, '--from', `${draft}/out`,
    '--parts', `${draft}/out`], reopenAt + 500).exit).toBe(0);

  const report = nextProject(dir, reopenAt + 1000);
  expect(report.refusals).toEqual([]);
  expectRetiredVerdict(report, `drafts[${draftId}]`);
  expect(report.moves).toContainEqual(expect.objectContaining({
    role: 'agent', field: 'versions', awaits: 'versions', command: null,
    act: expect.stringContaining('Numbered rig registrations are read-only.'),
  }));
  const project = JSON.parse(readFileSync(file, 'utf8')) as JsonObject;
  writeFileSync(file, JSON.stringify({ ...project, current: {} }));
  const withCurrent = nextProject(dir, reopenAt + 1000);
  expect(withCurrent.refusals).toEqual([]);
  expect(withCurrent.moves.some(move => move.review_act?.kind === 'review-verdict')).toBe(false);
  expect(withCurrent.awaits).not.toContain(`drafts[${draftId}]`);
  expect(withCurrent.moves).toContainEqual(expect.objectContaining({
    field: 'current.rig', role: 'producer', command: expect.stringContaining('rig-parts rig --config'),
    act: expect.stringContaining('Draft bones, meshes, regions, motion with rig-parts propose'),
  }));
  expect(withCurrent.moves.find(move => move.field === 'current.rig')?.act)
    .toContain('include all four sections (bones, meshes, regions and motion) in a separate rig config');
  expect(withCurrent.moves.some(move => move.command?.startsWith('rig-create rig-version '))).toBe(false);
});
