import { afterEach, expect, test } from 'bun:test';
import { cpSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { EXAMPLE_NOW } from '../scripts/example-time.ts';
import { checkProject, collectItems, type Finding } from '../src/check.ts';
import { main } from '../src/cli.ts';
import { describeCollectionInit } from '../src/collection.ts';
import { optionPublicationRemedy } from '../src/job-publication.ts';
import { checkPartsChecks, partsCheckFindings } from '../src/parts-check.ts';
import { checkCollection } from '../src/pins-check.ts';
import { Refusal } from '../src/refusal.ts';
import { decodeReviewAct } from '../src/review-act.ts';
import { nextProject } from '../src/next.ts';
import { plantLegacyReopen } from './fixtures.ts';
import { HANDOFF_HELP } from '../src/review-handoff.ts';
import { depthPlanFindings } from '../src/rig-version.ts';
import { signoffCommand } from '../src/signoff.ts';
import type { JsonObject } from '../src/templates.ts';
import { root, cleanup, expectNoRetiredReview5Control } from './remedies-fixture.ts';

afterEach(cleanup);

test('#1157 review-act failure() scopes comment vs pick/checkpoint/signoff suffixes and numbered next signoff/lapse moves resolve via adoption (exit 0)', () => {
  // 1. Scope check on decodeReviewAct failure() for comments, interview-picks (line 427), checkpoint (line 437), and signoff (line 449).
  const baseEnvelope = {
    schema: 'rig-review/act@2',
    actId: 'act-1',
    jobId: 'job-1',
    askId: 'ask-1',
    publicationId: 'pub-1',
    at: '2026-11-20T00:00:00Z',
    authority: { actor: 'human', channel: 'review-ui', reviewer: { id: 'owner', role: 'owner' } },
    source: {
      sourceHash: '1'.repeat(64),
      projectHash: '2'.repeat(64),
      package: { id: 'pkg-1', revision: 'rev-1' },
      parts: { enumeratorVersion: '2.34.0' },
    },
  };

  let commentFail: Refusal | undefined;
  try { decodeReviewAct('{"schema":"rig-review/act@10"}', 'comments'); }
  catch (error) { commentFail = error as Refusal; }
  expect(commentFail?.code).toBe('REVIEW_ACT_INVALID');
  expect(commentFail?.message).toContain('restore the original act evidence, or submit a new comment in the live Review job');

  let pickFail: Refusal | undefined;
  try { decodeReviewAct(JSON.stringify({ ...baseEnvelope, kind: 'interview-picks', value: { questionId: 'camera_depth', note: '', selections: [] } }), 'interview-picks'); }
  catch (error) { pickFail = error as Refusal; }
  expect(pickFail?.code).toBe('REVIEW_ACT_INVALID');
  expect(pickFail?.message).toContain("restore the stored act, or relay the owner's words with rig-create interview-answer --owner-chat");
  expect(pickFail?.message).not.toContain('submit a new comment');
  expectNoRetiredReview5Control(pickFail!.message);

  let checkpointFail: Refusal | undefined;
  try { decodeReviewAct(JSON.stringify({ ...baseEnvelope, kind: 'checkpoint', value: { checkpointId: 'bones', planStepId: 'bones', outcome: 'pass', words: 'ok' } }), 'checkpoint'); }
  catch (error) { checkpointFail = error as Refusal; }
  expect(checkpointFail?.code).toBe('REVIEW_ACT_INVALID');
  expect(checkpointFail?.message).toContain("restore the stored act, or relay the owner's words with rig-create signoff --owner-chat");
  expect(checkpointFail?.message).not.toContain('submit a new comment');
  expectNoRetiredReview5Control(checkpointFail!.message);

  let signoffFail: Refusal | undefined;
  try { decodeReviewAct(JSON.stringify({ ...baseEnvelope, kind: 'signoff', value: { stage: 'plan-approved', decision: 'approved', words: 'ok' } }), 'signoff'); }
  catch (error) { signoffFail = error as Refusal; }
  expect(signoffFail?.code).toBe('REVIEW_ACT_INVALID');
  expect(signoffFail?.message).toContain("restore the stored act, or relay the owner's words with rig-create signoff --owner-chat");
  expect(signoffFail?.message).not.toContain('submit a new comment');
  expectNoRetiredReview5Control(signoffFail!.message);

  // 2. Numbered next.ts human signoff and reopen/amendment lapse moves name Create 1.27.x or adoption, and adopting exits 0.
  const dir = realpathSync(root());
  cpSync(join(import.meta.dir, '../templates/example-chain/checkpoints/4-direction-post'), dir, { recursive: true });
  const projectFile = join(dir, 'project.json');

  // 2a. Numbered open-interview signoff move (unanswered_by_record) and plan-approved signoff move.
  const missingPlanDir = realpathSync(root());
  cpSync(dir, missingPlanDir, { recursive: true });
  const mpProj = JSON.parse(readFileSync(join(missingPlanDir, 'project.json'), 'utf8')) as JsonObject;
  mpProj.stage = 'post-interview';
  mpProj.versions = (mpProj.versions as JsonObject[]).filter(v => v.kind !== 'post');
  mpProj.scenes = [];
  delete mpProj.direction_contract;
  mpProj.signoffs = (mpProj.signoffs as JsonObject[]).filter(s => s.stage !== 'post-interview' && s.stage !== 'post' && s.stage !== 'direction-review' && s.stage !== 'accepted');
  mpProj.advances = (mpProj.advances as JsonObject[]).filter(a => a.stage !== 'post' && a.stage !== 'direction-review' && a.stage !== 'accepted');
  for (const step of ((mpProj.plan as JsonObject).steps as JsonObject[]).filter(s => s.phase === 'post')) {
    step.status = 'pending';
    delete step.status_history;
  }
  (mpProj.plan as JsonObject).steps = ((mpProj.plan as JsonObject).steps as JsonObject[]).filter(s => s.id !== 'composition');
  writeFileSync(join(missingPlanDir, 'project.json'), `${JSON.stringify(mpProj, null, 2)}\n`);
  const mpNext = nextProject(missingPlanDir, EXAMPLE_NOW);
  const mpMove = mpNext.moves.find(m => m.field === 'signoffs' && m.awaits === 'signoffs[stage=post-interview]')!;
  expect(mpMove).not.toHaveProperty('review_act');
  expect(mpMove.act).toContain('numbered stage post-interview signs only on Create 1.27.x');
  expect(mpMove.act).toContain('use Create 1.27.x to keep writing, or adopt (docs/PROJECT.md#adopting-existing-numbered-outputs)');
  expectNoRetiredReview5Control(mpMove.act);
  expect(main(['record', 'rig', missingPlanDir, '--adopt'], EXAMPLE_NOW + 1000)).toBe(0);
  expect(nextProject(missingPlanDir, EXAMPLE_NOW + 2000).moves.some(m => m.review_act?.kind === 'signoff')).toBe(false);

  // 2b. Numbered reopen lapse move (~2305) on post-only cutoff preserves live rig v1, so record rig --adopt exits 0.
  const chainRoot = join(import.meta.dir, '../templates/example-chain');
  const reopenDir = realpathSync(root());
  cpSync(chainRoot, reopenDir, { recursive: true });
  const acceptedWords = join(reopenDir, 'accepted-words.txt');
  writeFileSync(acceptedWords, 'Accepted as numbered release.\n');
  expect(signoffCommand(['accepted', reopenDir, '--by', 'owner', '--verbatim-file', acceptedWords], EXAMPLE_NOW + 4000).exit).toBe(0);
  plantLegacyReopen(reopenDir, 'post-interview', { by: 'owner', at: new Date(EXAMPLE_NOW + 5000).toISOString() });
  const reopenNext = nextProject(reopenDir, EXAMPLE_NOW + 6000);
  const reopenMove = reopenNext.moves.find(m => m.lapse?.code === 'REOPEN_SIGNOFF_LAPSED' && m.awaits === 'signoffs[stage=accepted]')!;
  expect(reopenMove).not.toHaveProperty('review_act');
  expect(reopenMove.act).toContain('numbered stage accepted approval lapsed');
  expect(reopenMove.act).toContain('use Create 1.27.x to keep writing, or adopt (docs/PROJECT.md#adopting-existing-numbered-outputs)');
  expectNoRetiredReview5Control(reopenMove.act);
  expect(main(['record', 'rig', reopenDir, '--adopt'], EXAMPLE_NOW + 7000)).toBe(0);
  expect(nextProject(reopenDir, EXAMPLE_NOW + 8000).moves.some(m => m.lapse?.code === 'REOPEN_SIGNOFF_LAPSED')).toBe(false);

  // 2c. Numbered amendment lapse move (~2406) on post stage preserves upstream live rig v1, so record rig --adopt exits 0.
  const amendDir = realpathSync(root());
  cpSync(chainRoot, amendDir, { recursive: true });
  const amendWords = join(amendDir, 'amend-words.txt');
  writeFileSync(amendWords, 'Adjust post timing track.\n');
  expect(signoffCommand(['accepted', amendDir, '--by', 'owner', '--verbatim-file', amendWords], EXAMPLE_NOW + 8500).exit).toBe(0);
  const changeFile = 'evidence/amend-note.txt';
  writeFileSync(join(amendDir, changeFile), 'Changed post timing note.\n');
  expect(main([
    'amend', 'post', amendDir, '--kind', 'motion-track', '--target', 'idle',
    '--change', changeFile, '--by', 'owner', '--owner-chat', amendWords,
    '--said-at', new Date(EXAMPLE_NOW + 9000).toISOString(), '--relayed-by', 'example-agent',
  ], EXAMPLE_NOW + 10_000)).toBe(0);
  void projectFile;
  const amendNext = nextProject(amendDir, EXAMPLE_NOW + 11_000);
  const amendMove = amendNext.moves.find(m => m.lapse?.code === 'AMENDED_STEP' && m.awaits === 'signoffs[stage=accepted]')!;
  expect(amendMove).not.toHaveProperty('review_act');
  expect(amendMove.act).toContain('numbered stage accepted approval lapsed');
  expect(amendMove.act).toContain('use Create 1.27.x to keep writing, or adopt (docs/PROJECT.md#adopting-existing-numbered-outputs)');
  expectNoRetiredReview5Control(amendMove.act);
  expect(main(['record', 'rig', amendDir, '--adopt'], EXAMPLE_NOW + 12_000)).toBe(0);
  expect(nextProject(amendDir, EXAMPLE_NOW + 13_000).moves.some(m => m.lapse?.code === 'AMENDED_STEP' && m.awaits === 'signoffs[stage=accepted]')).toBe(false);
});

test('#1326 stage remedies, collection init and handoff help name the 3.0.0 stages and steps', () => {
  const collectionOut = describeCollectionInit({
    dir: '/synthetic/collection',
    name: 'group',
    installed: true,
    installError: null,
    committed: ['collection.json'],
    commit: 'abc1234',
    fallbackIdentity: false,
  });
  expect(collectionOut).toContain('put the group painting in inputs/, then start the collection parts stage:');
  expect(collectionOut).not.toContain('hold the collection interview');

  expect(HANDOFF_HELP).toContain('once the stage reaches motion');
  expect(HANDOFF_HELP).not.toContain('after rig-review');

  const curDir = realpathSync(root());
  cpSync(join(import.meta.dir, '../templates/example-current'), curDir, { recursive: true });
  const base = JSON.parse(readFileSync(join(curDir, 'project.json'), 'utf8')) as JsonObject;

  // Rigging stage INTERVIEW_INCOMPLETE names stage rigging and each question's own step plan (rigging vs motion).
  const rigCand = structuredClone(base);
  rigCand.stage = 'rigging';
  (rigCand.interview as JsonObject).step_plans = ((rigCand.interview as JsonObject).step_plans as JsonObject[])
    .filter(plan => plan.step === 'parts');
  for (const wp of ((rigCand.interview as JsonObject).waypoints as JsonObject[])) {
    if (wp.id === 'bones' || wp.id === 'motion') wp.guide = null;
  }
  const rigReport = checkProject(curDir, rigCand, { now: EXAMPLE_NOW, readOnly: true });
  const bonesInc = rigReport.refusals.find(f => f.path === 'interview.waypoints[bones].guide')!;
  expect(bonesInc?.code).toBe('INTERVIEW_INCOMPLETE');
  expect(bonesInc?.message).toContain('not answered yet in stage rigging; propose the rigging step plan with rig-create plan propose rigging');
  const motionInc = rigReport.refusals.find(f => f.path === 'interview.waypoints[motion].guide')!;
  expect(motionInc?.code).toBe('INTERVIEW_INCOMPLETE');
  expect(motionInc?.message).toContain('not answered yet in stage rigging; propose the motion step plan with rig-create plan propose motion');
  expect(motionInc?.message).not.toContain('the interview is incomplete');

  // Direction stage INTERVIEW_INCOMPLETE and accepted POST_ITEM_SILENT name direction.
  const dirCand = structuredClone(base);
  dirCand.stage = 'direction';
  (dirCand.interview as JsonObject).step_plans = ((dirCand.interview as JsonObject).step_plans as JsonObject[])
    .filter(plan => plan.step !== 'direction');
  for (const item of (((dirCand.interview as JsonObject).post as JsonObject).items as JsonObject[])) {
    if (item.id === 'post_composition') item.guide = null;
  }
  const dirReport = checkProject(curDir, dirCand, { now: EXAMPLE_NOW, readOnly: true });
  const postInc = dirReport.refusals.find(f => f.path === 'interview.post.items[post_composition].guide')!;
  expect(postInc?.code).toBe('INTERVIEW_INCOMPLETE');
  expect(postInc?.message).toContain("not answered yet in stage direction; register options with rig-create interview-options post_composition and relay the owner's choice with rig-create interview-answer post_composition --owner-chat");
  expect(postInc?.message).not.toContain('the post interview is incomplete');

  const silentCand = structuredClone(dirCand);
  silentCand.stage = 'accepted';
  for (const wp of ((silentCand.interview as JsonObject).waypoints as JsonObject[])) {
    if (wp.id === 'bones') wp.guide = null;
  }
  ((silentCand.interview as JsonObject).step_plans as JsonObject[]).splice(0);
  const silentReport = checkProject(curDir, silentCand, { now: EXAMPLE_NOW, readOnly: true });
  const wpSilent = silentReport.refusals.find(f => f.path === 'interview.waypoints[bones].guide')!;
  expect(wpSilent?.code).toBe('WAYPOINT_SILENT');
  expect(wpSilent?.message).toContain('after the rigging interview phase');
  expect(wpSilent?.message).not.toContain('yet the stage is past interview');
  const postSilent = silentReport.refusals.find(f => f.path === 'interview.post.items[post_composition].guide')!;
  expect(postSilent?.code).toBe('POST_ITEM_SILENT');
  expect(postSilent?.message).toContain('after the direction interview phase');
  expect(postSilent?.message).not.toContain('yet the stage is past post-interview');

  // Collection INTERVIEW_INCOMPLETE names collection stage parts / motion and the remedy.
  const colDir = realpathSync(root());
  writeFileSync(join(colDir, 'collection.json'), `${JSON.stringify(JSON.parse(readFileSync(join(import.meta.dir, '../templates/collection.json'), 'utf8')), null, 2)}\n`);
  const colParts = JSON.parse(readFileSync(join(colDir, 'collection.json'), 'utf8')) as JsonObject;
  colParts.name = 'group';
  writeFileSync(join(colDir, 'collection.json'), `${JSON.stringify(colParts, null, 2)}\n`);
  const colReport = checkCollection(colDir);
  const colQ = colReport.refusals.find(f => f.path === 'interview.questions[members].answer')!;
  expect(colQ?.code).toBe('INTERVIEW_INCOMPLETE');
  expect(colQ?.message).toContain('not answered yet in collection stage parts; record an answer with rig-create collection answer members --by <who> --value-file <file>');
  const colShared = colReport.refusals.find(f => f.path === 'interview.framing[rig_type].answer')!;
  expect(colShared?.code).toBe('INTERVIEW_INCOMPLETE');
  expect(colShared?.message).toContain('not answered yet in collection stage parts; record the shared answer in collection.json');
  expect(colShared?.message).not.toContain('the collection interview is incomplete');

  // Parts-check remedies name parts -> rigging, and depth plan remedy names rigging without approval.
  const changed = partsCheckFindings(curDir, {
    path: 'evidence/parts-check.json',
    sha256: '0'.repeat(64),
    spec: 'rig-parts-parts-check/1',
    parts: 'outputs/parts/rig',
    exit_code: 0,
    holes: [],
    reported: [],
  }, 'advances[0].parts_check', false, () => Buffer.from('{}'));
  expect(changed[0]?.code).toBe('PARTS_CHECK_CHANGED');
  expect(changed[0]?.message).toContain('a new parts → rigging move');
  expect(changed[0]?.message).not.toContain('parts → parts-review');

  const preCutoffCtx = {
    dir: curDir,
    project: { advances: [{ from_stage: 'parts', stage: 'parts-review', at: '2026-11-01T00:00:00.000Z' }] },
    refusals: [] as Finding[],
    warnings: [] as Finding[],
  } as unknown as Parameters<typeof checkPartsChecks>[0];
  checkPartsChecks(preCutoffCtx);
  expect(preCutoffCtx.warnings[0]?.code).toBe('PARTS_CHECK_MISSING');
  expect(preCutoffCtx.warnings[0]?.message).toContain('the next parts → rigging move binds a report');

  const depthCand = structuredClone(base);
  depthCand.stage = 'rigging';
  (depthCand.plan as JsonObject).steps = [];
  ((depthCand.interview as JsonObject).waypoints as JsonObject[]).find(w => w.id === 'turn')!.guide = {
    delegated: false, by: 'owner', at: '2026-11-30T00:00:00.000Z', verbatim: 'Turn.', value: { mode: 'depth' },
  };
  const depthFindings = depthPlanFindings(depthCand, []);
  expect(depthFindings[0]?.code).toBe('RIG_DEPTH_PLAN_MISSING');
  expect(depthFindings[0]?.message).toContain('in rigging, use plan add turn --phase rig --rests-on turn --order <before the first rigging step> before running rig');
  expect(depthFindings[0]?.message).not.toContain('approve it at rigging-interview');

  const allItems = collectItems(base, { collection: null });
  const bonesItem = allItems.find(item => item.id === 'bones')!;
  const postItem = allItems.find(item => item.id === 'post_composition')!;
  expect(optionPublicationRemedy(curDir, base, bonesItem, 'parts', EXAMPLE_NOW)).toContain('before asking this question in rigging');
  expect(optionPublicationRemedy(curDir, base, postItem, 'parts', EXAMPLE_NOW)).toContain('before asking this question in direction');
});
