import { afterEach, beforeEach, expect, test } from 'bun:test';
import { PROGRESS_HISTORY_SINCE } from '../src/stage-progress.ts';
import { plantHistoricalAdvance, plantLegacyReopen, arr, bindFixtureAnswers, completeSeethroughAsEarlierRelease, fixture, obj, retainSignoffs, retimeFixture, step } from './fixtures.ts';
import { checkProject, signoffCommand, testClock } from './clock.ts';
import { read, save, codes, words, advance, status, seedLegacyCheckpointCompletion, partsProject, entry } from './progress-writers-fixture.ts';

beforeEach(() => testClock.set(new Date('2026-11-20T00:00:00Z')));
afterEach(() => testClock.reset());

test('an unrelated legacy unreadable date stays history without poisoning the authority snapshot', () => {
  const dir = partsProject(); const p = read(dir);
  arr(p.signoffs).unshift({ ...obj(arr(p.signoffs)[0]), at: 'unreadable legacy date' }); save(dir, p);
  advance(dir);
  expect(codes(dir)).toEqual([]);
  expect(obj(arr(read(dir).signoffs)[0]).at).toBe('unreadable legacy date');
});

test.each([false, true])('historical checkpoint requirement survives reopen and current progress, split=%s', split => {
  const dir = partsProject('parts', split);
  seedLegacyCheckpointCompletion(dir, 'seethrough', false);
  const oldHistory = structuredClone(step(read(dir), 'seethrough').status_history);
  expect(obj(arr(oldHistory)[2]).signoff).toBeNull();
  testClock.set(new Date('2026-11-21T00:00:00Z'));
  plantLegacyReopen(dir, 'plan-approved', { by: 'owner', wordsFile: words(dir) });
  const draft = read(dir);
  step(draft, 'seethrough').checkpoint = { delegated: false, by: 'owner', at: '2026-11-21T00:01:00Z', verbatim: 'Legacy checkpoint inspection.', value: true };
  step(draft, 'seethrough').checkpoint_proposed = true;
  obj(draft.plan).drafted_at = '2026-11-21T00:01:00Z'; save(dir, draft);
  testClock.set(new Date('2026-11-21T00:02:00Z'));
  signoffCommand(['plan-approved', dir, '--by', 'owner', '--verbatim-file', words(dir)]);
  expect(codes(dir)).toEqual([]);
  advance(dir);
  expect(codes(dir)).toEqual([]);
  expect(step(read(dir), 'seethrough').status_history).toEqual(oldHistory);
  expect(obj(arr(oldHistory)[2]).checkpoint_required).toBe(false);
  status(dir, 'seethrough', 'in-progress');
  // This legacy project has no bound Layers; it completes See-through as an earlier release did.
  completeSeethroughAsEarlierRelease(dir, testClock.now());
  expect(codes(dir)).toEqual([]);
  expect(obj(arr(step(read(dir), 'seethrough').status_history).at(-1))).toEqual({ schema: 'rig-create/step-status@2',
    from_status: 'in-progress', status: 'done', by: 'agent', at: testClock.iso() });
});

test('historical no-post advance survives reopened applicable post answers', () => {
  const dir = fixture(p => {
    p.stage = 'post-interview'; p.versions = arr(p.versions).filter(v => obj(v).kind === 'rig');
    retainSignoffs(p, s => !['post-interview', 'direction-review'].includes(String(s.stage)));
    obj(p.plan).steps = arr(obj(p.plan).steps).filter(s => obj(s).phase === 'rig');
    for (const raw of arr(obj(obj(p.interview).post).items)) obj(raw).guide = { not_applicable: true, because: 'No post work applies.', by: 'owner', at: '2026-11-20T00:00:00Z' };
    for (const raw of arr(p.signoffs)) delete obj(raw).answer_hashes;
    bindFixtureAnswers(p);
  });
  signoffCommand(['post-interview', dir, '--by', 'owner', '--verbatim-file', words(dir)]);
  const signed = read(dir);
  plantHistoricalAdvance(dir, signed, 'accepted', testClock.now());
  save(dir, signed);
  const oldAdvanceIndex = arr(read(dir).advances).length - 1;
  const oldAdvance = structuredClone(arr(read(dir).advances)[oldAdvanceIndex]);
  testClock.set(new Date('2026-11-21T00:00:00Z'));
  plantLegacyReopen(dir, 'post-interview', { by: 'owner', wordsFile: words(dir) });
  const draft = read(dir);
  const camera = obj(arr(obj(obj(draft.interview).post).items).find(raw => obj(raw).id === 'camera_depth'));
  camera.history = [...arr(camera.history ?? []), camera.guide!];
  camera.guide = { delegated: false, value: 'A small camera move.', verbatim: 'A small camera move.', by: 'owner', at: '2026-11-21T00:01:00Z' };
  const postStep = { id: 'camera', phase: 'post', order: 1, does: 'Author the camera move', produces: 'A direction document',
    rests_on: ['camera_depth'], bar: 'the direction keys validate', checkpoint_proposed: false, checkpoint: null, status: 'pending' };
  arr(obj(draft.plan).steps).push(postStep); save(dir, draft);
  testClock.set(new Date('2026-11-21T00:02:00Z'));
  signoffCommand(['interview', dir, '--by', 'owner', '--verbatim-file', words(dir)]);
  expect(codes(dir)).toEqual([]);
  signoffCommand(['post-interview', dir, '--by', 'owner', '--verbatim-file', words(dir)]);
  expect(codes(dir)).toEqual([]);
  advance(dir, 'direction');
  expect(codes(dir)).toEqual([]);
  expect(arr(read(dir).advances)[oldAdvanceIndex]).toEqual(oldAdvance);
  expect(obj(oldAdvance).post_not_passed).toBe(true);
  expect(obj(arr(read(dir).advances).at(-1)).post_not_passed).toBe(false);
  const malformed = read(dir);
  // #981: false is a readable flag on a skipping move; only a missing or non-boolean flag is malformed.
  for (const invalid of [undefined, 'yes']) {
    const entry = obj(arr(malformed.advances)[oldAdvanceIndex]);
    if (invalid === undefined) delete entry.post_not_passed; else entry.post_not_passed = invalid;
    save(dir, malformed); expect(codes(dir)).toContain('ADVANCE_MALFORMED');
  }
});


test('historical required checkpoint approval survives a later disabled checkpoint', () => {
  const dir = partsProject('parts');
  seedLegacyCheckpointCompletion(dir, 'assemble', true);
  const original = structuredClone(step(read(dir), 'assemble').status_history);
  testClock.set(new Date('2026-11-21T00:00:00Z'));
  plantLegacyReopen(dir, 'plan-approved', { by: 'owner', wordsFile: words(dir) });
  const draft = read(dir); step(draft, 'assemble').checkpoint = null; step(draft, 'assemble').checkpoint_proposed = false; save(dir, draft);
  testClock.set(new Date('2026-11-21T00:01:00Z'));
  signoffCommand(['plan-approved', dir, '--by', 'owner', '--verbatim-file', words(dir)]);
  advance(dir);
  expect(codes(dir)).toEqual([]);
  expect(step(read(dir), 'assemble').status_history).toEqual(original);
});

test('historical status entries require an explicit boolean checkpoint snapshot', () => {
  const dir = partsProject('parts'); seedLegacyCheckpointCompletion(dir, 'seethrough', false);
  const malformed = read(dir);
  for (const invalid of [undefined, 'yes']) {
    const entry = obj(arr(step(malformed, 'seethrough').status_history)[0]);
    if (invalid === undefined) delete entry.checkpoint_required; else entry.checkpoint_required = invalid;
    save(dir, malformed); expect(codes(dir)).toContain('STEP_STATUS_TRANSITION');
  }
  const first = obj(arr(step(malformed, 'seethrough').status_history)[0]);
  delete first.checkpoint_required;
  delete first.signoff;
  save(dir, malformed); expect(codes(dir)).toContain('STEP_STATUS_TRANSITION');
});

const linkage = (dir: string, list: 'refusals' | 'warnings' = 'refusals'): string[][] => checkProject(dir)[list]
  .filter(f => f.code.endsWith('_UNLINKED')).map(f => [f.code, f.path]);

test('writer-made status and advance history links through historical same-clock reopen resets', () => {
  const dir = partsProject(); advance(dir);
  status(dir, 'assemble', 'in-progress');
  status(dir, 'assemble', 'done');
  plantLegacyReopen(dir, 'parts', { by: 'owner', wordsFile: words(dir) });
  status(dir, 'assemble', 'in-progress');
  expect(codes(dir)).toEqual([]);
  expect(linkage(dir, 'warnings')).toEqual([]);
});

test('a planted status gap is refused by check, and a carried gap does not block another step', () => {
  const dir = partsProject('parts');
  status(dir, 'assemble', 'in-progress');
  const gap = read(dir); step(gap, 'assemble').status = 'at-checkpoint'; save(dir, gap);
  expect(linkage(dir)).toEqual([['STEP_STATUS_UNLINKED', 'plan.steps[assemble].status']]);
  status(dir, 'seethrough', 'in-progress');
  expect(linkage(dir)).toEqual([['STEP_STATUS_UNLINKED', 'plan.steps[assemble].status']]);
  save(dir, gap);
  // The writer reads the hand-set status, so its next entry carries the gap into history.
  const hidden = read(dir); arr(step(hidden, 'assemble').status_history).push(entry('at-checkpoint', 'done', '2026-11-20T00:00:00Z'));
  step(hidden, 'assemble').status = 'done'; save(dir, hidden);
  expect(linkage(dir)).toEqual([['STEP_STATUS_UNLINKED', 'plan.steps[assemble].status_history[1]']]);
});

test.each(['2026-11-20T00:00:00Z', '2026-11-20T00:05:00Z'])('a reordered status entry is refused, second entry at %s', second => {
  const dir = partsProject('parts'); const p = read(dir);
  step(p, 'assemble').status_history = [entry('in-progress', 'at-checkpoint', second), entry('pending', 'in-progress', '2026-11-20T00:00:00Z')];
  step(p, 'assemble').status = 'at-checkpoint'; save(dir, p);
  expect(linkage(dir).map(([, path]) => path)).toContain('plan.steps[assemble].status_history[0]');
  expect(linkage(dir).map(([, path]) => path)).toContain('plan.steps[assemble].status_history[1]');
});

test('a planted advance gap and a reordered advance are refused', () => {
  const dir = partsProject('parts'); const p = read(dir);
  const recorded = structuredClone(arr(p.advances));
  expect(recorded.map(raw => [obj(raw).from_stage, obj(raw).stage])).toEqual([['interview', 'plan-approved'], ['plan-approved', 'parts']]);
  p.advances = [recorded[1]!]; save(dir, p);
  expect(linkage(dir)).toEqual([['STAGE_MOVE_UNLINKED', 'advances[0]']]);
  p.advances = [recorded[1]!, recorded[0]!]; save(dir, p);
  expect(linkage(dir)).toEqual([['STAGE_MOVE_UNLINKED', 'advances[1]']]);
  p.advances = recorded; save(dir, p);
  expect(codes(dir)).toEqual([]);
});

test('a link break warns when its latest preceding event predates PROGRESS_HISTORY_SINCE and refuses from it', () => {
  testClock.reset();
  const dir = partsProject('parts'); const p = read(dir);
  retimeFixture(p, Date.parse('2026-11-07T12:00:00Z'));
  const recorded = structuredClone(arr(p.advances));
  p.advances = [recorded[1]!];
  step(p, 'assemble').status_history = [entry('pending', 'in-progress', '2026-11-07T13:00:00Z')];
  step(p, 'assemble').status = 'at-checkpoint'; save(dir, p);
  expect(linkage(dir)).toEqual([]);
  expect(linkage(dir, 'warnings')).toEqual([['STAGE_MOVE_UNLINKED', 'advances[0]'], ['STEP_STATUS_UNLINKED', 'plan.steps[assemble].status']]);
  step(p, 'assemble').status_history = [entry('pending', 'in-progress', PROGRESS_HISTORY_SINCE)]; save(dir, p);
  expect(linkage(dir)).toEqual([['STEP_STATUS_UNLINKED', 'plan.steps[assemble].status']]);
});
