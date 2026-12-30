import { afterEach, beforeEach, expect, test } from 'bun:test';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { collectItems } from '../src/check.ts';
import { applicableAsks, optionContext, sha256 } from '../src/choices.ts';
import { advanceArrivalInterviewStage, PROJECT_STAGE_ORDER, STAGE_VALUES } from '../src/stages.ts';
import { signoffIdentity } from '../src/stage-progress.ts';
import { plantHistoricalAdvance, arr, bindFixtureAnswers, completeSeethroughAsEarlierRelease, fixture, obj, retimeFixture, step } from './fixtures.ts';
import { clockedCli, tempDir } from './helpers.ts';
import { directionFixture } from './direction-fixture.ts';
import { withPartsCheck } from './parts-check-fixture.ts';
import { checkProject, advanceCommand, signoffCommand, interviewAnswerCommand, interviewOptionsCommand, testClock } from './clock.ts';
import { read, save, codes, words, advance, status, refused, partsProject, interviewArrival, arrive } from './progress-writers-fixture.ts';

beforeEach(() => testClock.set(new Date('2026-11-20T00:00:00Z')));
afterEach(() => testClock.reset());

test('the forward-advance allowance excludes the initial interview', () => {
  expect(advanceArrivalInterviewStage('parts')).toBeUndefined();
});

test.each([
  [
    'rigging-interview',
    ['bones', 'meshes', 'constraints', 'turn', 'motion'].map(id => `interview.waypoints[${id}].guide`),
    'SIGNOFF_REASK_PENDING',
  ],
  [
    'post-interview',
    ['camera_depth', 'post_timing', 'post_composition'].map(id => `interview.post.items[${id}].guide`),
    'SIGNOFF_ANSWERS_UNANSWERED',
  ],
] as const)('advance admits only target-owned silent items on arrival at %s', (stage, paths, signoffCode) => {
  const dir = interviewArrival(stage);
  const before = read(dir);
  const cursor = arrive(dir, stage);
  const after = read(dir);
  expect(after.stage).toBe(cursor);
  expect(after.stage_values).toEqual([...STAGE_VALUES]);
  expect(after.interview).toEqual(before.interview);
  expect(after.signoffs).toEqual(before.signoffs);
  expect(arr(after.advances).slice(0, -1)).toEqual(arr(before.advances ?? []));
  expect(arr(after.advances).at(-1)).toMatchObject({ stage: cursor, order: PROJECT_STAGE_ORDER });
  expect(checkProject(dir).refusals.map(f => [f.code, f.path])).toEqual(paths.map(path => ['INTERVIEW_INCOMPLETE', path]));
  expect(checkProject(dir).warnings).toEqual([]);
  refused(dir, signoffCode, () => signoffCommand([stage, dir, '--by', 'owner', '--verbatim-file', words(dir)]));
});

test.each(['rigging-interview', 'post-interview'])('arrival at %s preserves unrelated candidate refusals', stage => {
  const dir = interviewArrival(stage);
  const project = read(dir);
  project.schema = 'invalid'; save(dir, project);
  refused(dir, 'SCHEMA_UNKNOWN', () => arrive(dir, stage));
});

test('post-interview arrival refuses a silent item owned by an earlier interview', () => {
  const dir = interviewArrival('post-interview');
  const project = read(dir);
  obj(arr(obj(project.interview).waypoints).find(raw => obj(raw).id === 'bones')).guide = null;
  save(dir, project);
  expect(codes(dir)).toContain('WAYPOINT_SILENT');
  refused(dir, 'SIGNOFF_ANSWERS_STALE', () => arrive(dir, 'post-interview'));
});

test.each([
  ['rigging-interview', 'motion', 'WAYPOINT_SILENT'],
  ['post-interview', 'accepted', 'POST_ITEM_SILENT'],
] as const)('departure from %s refuses silent items', (stage, next, code) => {
  const dir = interviewArrival(stage);
  arrive(dir, stage);
  expect(checkProject(dir, { ...read(dir), stage: next }).refusals.map(f => f.code)).toContain(code);
  // #981: no signoff is needed to depart; the candidate's own silent-item finding refuses the move.
  refused(dir, code, () => advance(dir, next));
});

test.each([
  ['rigging-interview', 'motion', 'motion', 'WAYPOINT_SILENT'],
  ['post-interview', 'accepted', 'composition', 'POST_ITEM_SILENT'],
] as const)('departure from %s with valid authority still refuses a silent guide', (stage, next, unboundStep, code) => {
  const dir = interviewArrival(stage);
  const project = read(dir);
  // This step rests on another guide, leaving its own guide outside the answer hashes.
  step(project, unboundStep).rests_on = [stage === 'rigging-interview' ? 'bones' : 'camera_depth'];
  save(dir, project);
  arrive(dir, stage);
  const ids = stage === 'rigging-interview' ? ['bones', 'meshes', 'constraints', 'motion'] : ['camera_depth', 'post_timing', 'post_composition'];
  for (const id of ids) {
    const current = read(dir);
    const item = collectItems(current, { collection: null }).find(item => item.id === id)!;
    const set = JSON.parse(readFileSync(join(import.meta.dir, '../templates/example-chain/evidence/interview', `${id}.json`), 'utf8'));
    set.id = `departure-${id}`; set.drafted_at = testClock.iso();
    set.context = optionContext(current, stage, testClock.now());
    const path = `evidence/interview/departure-${id}.json`;
    const bytes = JSON.stringify(set); writeFileSync(join(dir, path), bytes);
    interviewOptionsCommand([id, dir, '--file', path]);
    interviewAnswerCommand([id, dir, '--set', path, '--sha256', sha256(Buffer.from(bytes)), '--by', 'user',
      ...applicableAsks(current, item, set).flatMap(ask => ['--pick', `${ask}=keep`])]);
  }
  signoffCommand([stage, dir, '--by', 'owner', '--verbatim-file', words(dir)]);
  const approved = read(dir);
  const item = collectItems(approved, { collection: null }).find(item => item.id === ids.at(-1))!;
  expect(obj(obj(arr(approved.signoffs).at(-1)).answer_hashes)[item.id]).toBeUndefined();
  item.record.guide = null; save(dir, approved);
  refused(dir, code, () => advance(dir, next));
});

test.each([false, true])('lag control becomes green only through advance, split=%s', split => {
  const dir = partsProject('plan-approved', split);
  expect(codes(dir)).toEqual([]);
  const before = read(dir);
  advance(dir);
  const after = read(dir);
  expect(after.stage).toBe('parts'); expect(codes(dir)).toEqual([]);
  expect(after.signoffs).toEqual(before.signoffs);
  expect(after.stage_values).toEqual([...STAGE_VALUES]);
  const entry = obj(arr(after.advances).at(-1));
  expect(entry).toMatchObject({ from_stage: 'parts', stage: 'parts', order: PROJECT_STAGE_ORDER,
    at: '2026-11-20T00:00:00.000Z', source: 'synthetic approval', signoff: signoffIdentity(obj(arr(before.signoffs)[1])) });
  // The move rests on the person's signoff; it records no words or mover of its own.
  expect('by' in entry).toBe(false); expect('verbatim' in entry).toBe(false);
});

test('advance refuses a mover and words of its own with bytes identical', () => {
  const dir = partsProject('plan-approved');
  for (const flags of [['--by', 'owner'], ['--verbatim-file', words(dir)], ['--by', 'agent', '--verbatim-file', words(dir)]]) {
    refused(dir, 'ADVANCE_WORDS_REMOVED', () => advanceCommand(['parts', dir, ...flags]));
  }
});

test('an advance written with by and verbatim still checks clean; half of the pair does not', () => {
  const dir = partsProject('plan-approved');
  const original = read(dir);
  plantHistoricalAdvance(dir, original, 'parts', testClock.now());
  save(dir, original); expect(codes(dir)).toEqual([]);
  const warnings = checkProject(dir).warnings;
  const p = read(dir); const entry = obj(arr(p.advances).at(-1));
  Object.assign(entry, { by: 'owner', verbatim: '\uFEFFMove the synthetic project.\r\n' }); save(dir, p);
  expect(codes(dir)).toEqual([]); expect(checkProject(dir).warnings).toEqual(warnings);
  delete entry.verbatim; save(dir, p);
  expect(codes(dir)).toEqual(['ADVANCE_MALFORMED']);
});

test.each([false, true])('signoff then advance uses the public CLI and reconciles stale stage_values, split=%s', split => {
  testClock.reset();
  const dir = partsProject('plan-approved', split); const p = read(dir);
  p.signoffs = arr(p.signoffs).slice(0, 1); p.stage_values = ['interview'];
  retimeFixture(p, testClock.now()); save(dir, p);
  signoffCommand(['plan-approved', dir, '--by', 'owner', '--verbatim-file', words(dir)]);
  const result = Bun.spawnSync([process.execPath, ...clockedCli(), 'advance', 'parts', dir, '--json'], { stdout: 'pipe', stderr: 'pipe' });
  expect(result.exitCode).toBe(0); expect(result.stderr.toString()).toBe('');
  expect(JSON.parse(result.stdout.toString()).signoff).toEqual(signoffIdentity(obj(arr(read(dir).signoffs)[1])));
  expect(codes(dir)).toEqual([]); expect(checkProject(dir).warnings.map(f => f.code)).not.toContain('STAGE_VALUES_STALE');
  for (const stage of ['parts-review', 'post', 'direction-review']) refused(dir, 'STAGE_UNKNOWN', () => advance(dir, stage));
});

test('no-post approval permits the explicit post-interview to accepted route', () => {
  const dir = fixture(p => {
    p.stage = 'post-interview'; p.versions = arr(p.versions).filter(v => obj(v).kind === 'rig');
    p.signoffs = arr(p.signoffs).filter(s => !['post-interview', 'direction-review'].includes(String(obj(s).stage)));
    obj(p.plan).steps = arr(obj(p.plan).steps).filter(s => obj(s).phase === 'rig');
    for (const raw of arr(obj(obj(p.interview).post).items)) obj(raw).guide = { not_applicable: true, because: 'No post work applies.', by: 'owner', at: '2026-11-20T00:00:00Z' };
    for (const raw of arr(p.signoffs)) delete obj(raw).answer_hashes;
    bindFixtureAnswers(p);
  });
  expect(codes(dir)).toEqual([]);
  signoffCommand(['post-interview', dir, '--by', 'owner', '--verbatim-file', words(dir)]);
  expect(codes(dir)).toEqual([]);
  advance(dir, 'accepted'); expect(codes(dir)).toEqual([]);
});

test('existing post-only direction fixture keeps the legacy scoped signoff contract', () => {
  const dir = join(tempDir(), 'authored');
  const existing = directionFixture(dir);
  expect(arr(existing.load().signoffs)).toHaveLength(2);
  expect(codes(dir)).toContain('WAYPOINT_MISSING');
});

test('#514 explicit fresh turn-question adoption refuses a removed required waypoint', () => {
  const dir = fixture(p => {
    const interview = obj(p.interview);
    interview.date = '2026-11-14T01:00:00Z';
    interview.waypoints = arr(interview.waypoints).filter(w => obj(w).id !== 'turn');
  }, 'project.json');
  expect(checkProject(dir).refusals).toContainEqual(expect.objectContaining({ code: 'WAYPOINT_MISSING', path: 'interview.waypoints[turn]' }));
});

test('#514 a later date alone does not retrofit the new question into historical interviews', () => {
  const dir = fixture(p => { obj(p.interview).date = '2026-11-14T01:00:00Z'; });
  expect(checkProject(dir).refusals).not.toContainEqual(expect.objectContaining({ code: 'WAYPOINT_MISSING', path: 'interview.waypoints[turn]' }));
});

test('#1327 advance text prints the recorded legacy stage on the left while canonical and --json stay unchanged', () => {
  const legacyDir = partsProject('plan-approved');
  const cliResult = Bun.spawnSync([process.execPath, ...clockedCli(), 'advance', 'parts', legacyDir], { stdout: 'pipe', stderr: 'pipe' });
  expect({ exitCode: cliResult.exitCode, stdout: cliResult.stdout.toString(), stderr: cliResult.stderr.toString() }).toEqual({
    exitCode: 0, stdout: 'advance: plan-approved -> parts\n', stderr: '',
  });
  const storedLegacy = obj(arr(read(legacyDir).advances).at(-1));
  expect(storedLegacy).toMatchObject({ from_stage: 'parts', stage: 'parts', order: PROJECT_STAGE_ORDER });
  expect(codes(legacyDir)).toEqual([]);

  const arrivalDir = interviewArrival('rigging-interview');
  const boundary = obj(arr(read(arrivalDir).advances).find(raw => obj(raw).stage === 'parts-review'));
  const receipt = obj(boundary.parts_check);
  const arrivalText = advanceCommand(['rigging', arrivalDir, '--parts-check', String(receipt.path), '--parts', String(receipt.parts)]);
  expect(arrivalText.exit).toBe(0);
  expect(arrivalText.stdout.split('\n')[0]).toBe('advance: parts-review -> rigging');
  expect(arrivalText.stdout.split('\n')[1]).toContain('parts check ');

  const legacyJsonDir = partsProject('plan-approved');
  const legacyJson = advanceCommand(['parts', legacyJsonDir, '--json']);
  expect(legacyJson.exit).toBe(0);
  expect(JSON.parse(legacyJson.stdout)).toEqual(obj(arr(read(legacyJsonDir).advances).at(-1)));
  expect(Object.keys(JSON.parse(legacyJson.stdout))).toEqual([
    'stage', 'from_stage', 'at', 'post_not_passed', 'order', 'signoffs_before', 'signoff', 'steps_before',
  ]);
  expect(codes(legacyJsonDir)).toEqual([]);

  const canonicalDir = partsProject('parts');
  expect(advanceCommand(['parts', canonicalDir])).toEqual({ stdout: 'advance: parts -> parts', exit: 0 });
  status(canonicalDir, 'seethrough', 'in-progress');
  completeSeethroughAsEarlierRelease(canonicalDir, testClock.now());
  status(canonicalDir, 'assemble', 'in-progress');
  status(canonicalDir, 'assemble', 'done');
  const canonicalExit = advanceCommand(['rigging', canonicalDir, ...withPartsCheck(canonicalDir)]);
  expect(canonicalExit.exit).toBe(0);
  expect(canonicalExit.stdout.split('\n')[0]).toBe('advance: parts -> rigging');
  expect(codes(canonicalDir)).toEqual([]);
});
