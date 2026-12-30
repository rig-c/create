import { expect, test } from 'bun:test';
import { cpSync, mkdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { withExampleReviewJob } from '../scripts/example-current-review.ts';
import { asArray, isObject } from '../src/check.ts';
import { JOB_BINDING_FILE, acknowledgedDirectionCitation, writePrivateJson } from '../src/job-outbox.ts';
import { PROJECT_STAGE_ORDER, stageIndex } from '../src/stages.ts';
import { readTemplate, type JsonObject } from '../src/templates.ts';
import { advanceCommand, planCommand, signoffCommand, testClock } from './clock.ts';
import { fixture, obj, plantLegacyReopen, retainSignoffs } from './fixtures.ts';
import { ownerChatArgs, tempDir } from './helpers.ts';
import { CONFIG, put, staleFixture, readProject, next, freshPost, rebuildTargets } from './next-stale-fixture.ts';

function bindReviewWriter(dir: string): void {
  writePrivateJson(join(dir, JOB_BINDING_FILE), {
    schema: 'rig-create/job-binding@1', identity: { root: realpathSync(dir) },
    jobId: 'synthetic-job', origin: 'http://127.0.0.1', fetchCapability: 'synthetic', listenerIncarnation: '',
  }, true);
}

function expectCurrentReview(dir: string, stage: 'rig-review' | 'direction-review'): void {
  const report = next(dir);
  const awaits = `signoffs[stage=${stage}]`;
  expect(report).toMatchObject({ effective_stage: stage === 'rig-review' ? 'motion' : 'direction', refusals: [] });
  expect(report.awaits).not.toContain(awaits);
  expect(report.awaits.some(field => field.startsWith('versions['))).toBe(false);
  expect(report.moves.some(move => move.review_act?.kind === 'review-verdict')).toBe(false);
  expect(report.moves.filter(move => move.awaits === awaits)).toEqual([]);
}

test('next guides current rigging through motion toward direction without a numbered verdict or a signoff prompt', () => {
  const unstartedPost = (readTemplate('project.json').interview as JsonObject).post!;
  const dir = staleFixture(project => {
    project.stage = 'rigging';
    project.versions = asArray(project.versions).filter(v => isObject(v) && v.kind === 'rig');
    for (const version of asArray(project.versions).filter(isObject)) {
      version.verdicts = asArray(version.verdicts).filter(verdict => isObject(verdict) && verdict.verdict !== 'accepted');
    }
    (project.direction_contract as JsonObject).grandfathered_posts = [];
    // No post options or scene have been authored against the still-unsigned rig.
    (project.interview as JsonObject).post = unstartedPost;
    project.scenes = [];
    const plan = project.plan as JsonObject;
    plan.steps = asArray(plan.steps).filter(step => isObject(step) && step.phase === 'rig');
    retainSignoffs(project, row => stageIndex(String(row.stage)) < stageIndex('rig-review'));
    project.advances = asArray(project.advances).filter(row => isObject(row) && stageIndex(String(row.stage)) <= stageIndex('rigging'));
  });
  put(dir, 'project.json', freshPost(dir, readProject(dir)));
  bindReviewWriter(dir);
  const rigging = next(dir);
  expect(rigging.refusals).toEqual([]);
  expect(rigging.moves).toContainEqual(expect.objectContaining({ command: `rig-create advance motion ${dir}` }));
  expect(advanceCommand(['motion', dir])).toMatchObject({ exit: 0 });
  expectCurrentReview(dir, 'rig-review');
  const words = join(dir, 'owner-rig-approval.txt');
  writeFileSync(words, 'The synthetic rig is approved.\n');
  expect(signoffCommand(['rig-review', dir, '--by', 'owner', ...ownerChatArgs(words)])).toMatchObject({ exit: 0 });
  expect(asArray(readProject(dir).signoffs).at(-1)).toMatchObject({ target: { subject: 'current.rig' } });
  expect(next(dir).moves).toContainEqual(expect.objectContaining({ command: `rig-create advance direction ${dir}` }));
});

test('a bound current direction advances, signs in owner chat and reaches accepted without a numbered post', async () => {
  // Rewind the producer-backed example at its recorded motion arrival. Keep
  // the complete direction tree and its original model, spec and input seals.
  const dir = fixture(project => {
    const history = asArray(project.advances).filter(isObject);
    const motion = history.findIndex(move => move.order === PROJECT_STAGE_ORDER && move.stage === 'motion');
    expect(motion).toBeGreaterThanOrEqual(0);
    project.stage = 'motion';
    project.advances = history.slice(0, motion + 1);
    retainSignoffs(project, signoff => signoff.stage !== 'direction-review');
    expect(asArray(project.versions).filter(isObject).some(version => version.kind === 'post')).toBe(false);
  }, 'example-current/project.json');
  const freshRecord = readProject(dir);

  await withExampleReviewJob(dir, async publish => {
    await publish('rig', testClock.now());
    const bound = next(dir);
    expect(bound).toMatchObject({ effective_stage: 'motion', refusals: [] });
    expect(bound.moves.filter(move => move.field === 'stage')).toEqual([{
      role: 'agent', field: 'stage', awaits: 'project.stage',
      command: `rig-create advance direction ${dir}`, act: 'advance stage from motion to direction',
    }]);
    expect(bound.awaits).toContain('project.stage');
    expect(bound.awaits.some(field => field.startsWith('versions['))).toBe(false);
    expect(bound.moves.some(move => move.command?.startsWith('rig-create direction write '))).toBe(false);

    const config = join(dir, CONFIG);
    const configBytes = readFileSync(config);
    writeFileSync(config, Buffer.concat([configBytes, Buffer.from('\n')]));
    try {
      const stale = next(dir);
      expect(stale.moves.map(move => move.field)).toEqual([...rebuildTargets, 'interview.step_plans[2].feedback']);
      expect(stale.awaits).not.toContain('project.stage');
    } finally {
      writeFileSync(config, configBytes);
    }

    expect(advanceCommand(['direction', dir])).toMatchObject({ exit: 0 });
    expectCurrentReview(dir, 'direction-review');
    const output = join(dir, 'outputs/direction');
    const moved = join(dir, 'unavailable-direction');
    renameSync(output, moved);
    expect(next(dir).awaits).not.toContain('project.stage');
    const directionBytes = readFileSync(join(dir, 'project.json'));
    expect(() => advanceCommand(['accepted', dir])).toThrow(expect.objectContaining({ code: 'ADVANCE_ACCEPTED_INCOMPLETE' }));
    expect(readFileSync(join(dir, 'project.json'))).toEqual(directionBytes);
    renameSync(moved, output);

    expectCurrentReview(dir, 'direction-review');
    renameSync(output, moved);
    expect(next(dir).awaits).not.toContain('signoffs[stage=direction-review]');
    renameSync(moved, output);

    const words = join(dir, 'owner-direction-approval.txt');
    writeFileSync(words, 'The synthetic direction is approved.\n');
    expect(signoffCommand(['direction-review', dir, '--by', 'owner', ...ownerChatArgs(words)])).toMatchObject({ exit: 0 });
    expect(asArray(readProject(dir).signoffs).at(-1)).toMatchObject({ target: { subject: 'current.direction' } });
    const planPath = 'plans/revised-direction.md';
    mkdirSync(join(dir, 'plans'), { recursive: true });
    writeFileSync(join(dir, planPath), 'Keep the recorded camera and timing for the synthetic take.\n');
    expect(planCommand(['propose', 'direction', dir, '--file', planPath, '--by', 'agent'])).toMatchObject({ exit: 0 });
    await publish('direction', testClock.now());
    const publication = acknowledgedDirectionCitation(dir, readProject(dir));
    expect(publication).toBeDefined();
    expect(next(dir).moves).toContainEqual(expect.objectContaining({ command: `rig-create advance accepted ${dir}` }));
    expect(advanceCommand(['accepted', dir])).toMatchObject({ exit: 0 });
    expect(next(dir)).toMatchObject({ stage: 'accepted', accepted: true, refusals: [] });
    const accepted = readProject(dir);
    expect(accepted.versions).toEqual(freshRecord.versions!);
    expect(obj(asArray(accepted.advances).at(-1)).direction_publication).toEqual(publication!);
  });
}, 105_000);

test('next gives numbered rig migration guidance for a project without current', () => {
  const dir = tempDir('rig-create-next-legacy-');
  cpSync(join(import.meta.dir, '../templates/example-chain/checkpoints/3-rig-review'), dir, { recursive: true });
  expect(readProject(dir).current).toBeUndefined();
  const report = next(dir);
  const awaits = 'versions[n=1].verdicts[review=rig-review]';
  expect(report.awaits).toContain(awaits);
  expect(report.moves.filter(move => move.awaits === awaits)).toMatchObject([{
    role: 'human', command: null, act: expect.stringContaining('NUMBERED_ACT_RETIRED'),
  }]);
  expect(report.moves.some(move => move.review_act?.kind === 'review-verdict')).toBe(false);
});

test('a lapsed numbered direction verdict stays visible without a re-signoff gate', () => {
  const dir = staleFixture();
  put(dir, 'project.json', freshPost(dir, readProject(dir)));
  plantLegacyReopen(dir, 'direction-review', { at: new Date(testClock.now() - 1_000).toISOString() });
  const report = next(dir);
  expect(report).toMatchObject({ effective_stage: 'direction', refusals: [] });
  expect(report.warnings).toContainEqual(expect.objectContaining({ code: 'REOPEN_VERDICT_LAPSED' }));
  expect(report.moves.some(move => move.field === 'signoffs')).toBe(false);
  expect(report.moves.filter(move => move.field === 'current.direction')).toEqual([{
    role: 'agent',
    field: 'current.direction',
    awaits: 'current.direction',
    command: null,
    act: expect.stringMatching(/current\.direction does not bind specs\/direction\/direction\.json\..*rig-create record direction/s),
  }]);
  expect(report.moves.some(move => /^rig-create job open .* --current direction(?:\s|$)/.test(move.command ?? ''))).toBe(false);
});
