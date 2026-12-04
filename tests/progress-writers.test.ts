import { afterEach, beforeEach, expect, test } from 'bun:test';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { collectItems, isCurrentPathProject, isObject } from '../src/check.ts';
import { applicableAsks, optionContext, sha256 } from '../src/choices.ts';
import { derivedStatusReader } from '../src/derived-plan.ts';
import { recordCommand } from '../src/record.ts';
import { Refusal } from '../src/refusal.ts';
import { renderAgentGuide } from '../src/agent-guide.ts';
import { advanceArrivalInterviewStage, HISTORICAL_STAGE_VALUES, PROJECT_STAGE_ORDER, STAGE_ORDER_SPEC, STAGE_VALUES } from '../src/stages.ts';
import { checkpointRequired } from '../src/plan-history.ts';
import { PROGRESS_HISTORY_SINCE, signoffIdentity } from '../src/stage-progress.ts';
import { stepHash } from '../src/step-hash.ts';
import type { JsonObject } from '../src/templates.ts';
import { plantHistoricalAdvance, plantLegacyReopen, arr, bindFixtureAnswers, completeSeethroughAsEarlierRelease, fixture, obj, rehashSignoffs, retainSignoffs, retimeFixture, step } from './fixtures.ts';
import { cli, clockedCli, gitEnv, run, tempDir } from './helpers.ts';
import { copyWithRunningCreatePin, copyWithRunningPins } from './copied-create-pin.ts';
import { directionFixture } from './direction-fixture.ts';
import { withPartsCheck } from './parts-check-fixture.ts';
import { seedStoredVerdict, seedStoredVersionSignoff } from './historical-review-fixture.ts';
import { checkProject, planCommand, advanceCommand, derivedCommand, handoff, stepStatusCommand, signoffCommand, interviewAnswerCommand, interviewOptionsCommand, testClock } from './clock.ts';

const read = (dir: string): JsonObject => JSON.parse(readFileSync(join(dir, 'project.json'), 'utf8'));
const save = (dir: string, project: JsonObject): void => writeFileSync(join(dir, 'project.json'), JSON.stringify(project, null, 2) + '\n');
const codes = (dir: string): string[] => checkProject(dir).refusals.map(f => f.code);
function words(dir: string): string { const path = join(dir, 'words.txt'); writeFileSync(path, '\uFEFFMove the synthetic project.\r\n'); return path; }
function advance(dir: string, stage = 'parts'): void { advanceCommand([stage, dir, '--source', 'synthetic approval']); }
function status(dir: string, id: string, value: string): void { stepStatusCommand([id, value, dir, '--by', 'agent']); }
function seedLegacyCheckpointCompletion(dir: string, id: string, required: boolean): void {
  const project = read(dir);
  const row = step(project, id);
  const at = testClock.iso();
  const signature = { stage: 'parts', checkpoint: id, by: 'owner', at, verbatim: 'Legacy inspection completed.' };
  if (required) arr(project.signoffs).push(signature);
  row.status = 'done';
  row.status_history = [
    { ...entry('pending', 'in-progress', at), checkpoint_required: required },
    { ...entry('in-progress', 'at-checkpoint', at), checkpoint_required: required },
    { ...entry('at-checkpoint', 'done', at), checkpoint_required: required, signoff: required ? signoffIdentity(signature) : null },
  ];
  save(dir, project);
}
function refused(dir: string, code: string, action: () => unknown): string {
  const before = readFileSync(join(dir, 'project.json'));
  let message = '';
  try { action(); throw new Error('expected planted refusal'); } catch (error) {
    expect(error).toBeInstanceOf(Refusal); expect((error as Refusal).code).toBe(code);
    message = (error as Refusal).message;
  }
  expect(readFileSync(join(dir, 'project.json'))).toEqual(before);
  return message;
}
function partsProject(stage = 'plan-approved', split = false): string {
  return fixture(p => {
    p.stage = stage; p.versions = [];
    p.signoffs = arr(p.signoffs).slice(0, 2);
    retimeFixture(p, Date.parse('2026-11-16T00:00:00Z'));
    for (const raw of arr(obj(p.plan).steps)) obj(raw).status = 'pending';
    if (split) {
      obj(p.interview).order = { spec: STAGE_ORDER_SPEC, adopted_at: '2026-11-07T00:00:00Z' };
      p.stage_values = [...HISTORICAL_STAGE_VALUES];
    }
  });
}

/**
 * A current-example Parts project whose See-through and Assemble rows are pending
 * and whose See-through Layers are bound through `derived add`, so the real
 * step-status writer can record See-through done.
 */
function currentPartsProject(): string {
  testClock.reset();
  const dir = fixture(project => {
    // The explicit cohort predates the compact plan's creation marker.
    delete project.created_at;
    project.stage = 'parts';
    delete project.current;
    project.advances = []; project.signoffs = []; project.derived = [];
    // No rig exists yet, so no option set bound to a rig record is offered.
    const interview = obj(project.interview);
    for (const raw of arr(obj(interview.post).items)) if (obj(raw).id === 'post_composition') obj(raw).guide = null;
    interview.step_plans = arr(interview.step_plans).filter(entry => obj(entry).step !== 'direction');
    obj(project.plan).steps = arr(obj(project.plan).steps)
      .filter(raw => ['seethrough', 'assemble'].includes(String(obj(raw).id)))
      .map(raw => { const { status_history: _history, ...row } = obj(raw); return { ...row, status: 'pending' }; });
  }, 'example-current/project.json');
  expect(derivedCommand(['add', dir, '--source', 'inputs/painting.png', '--file', 'derived/layers']).exit).toBe(0);
  return dir;
}

function interviewArrival(stage: string): string {
  const dir = join(tempDir(), 'project');
  const checkpoint = stage === 'rigging-interview' ? '2-rigging-answers' : '3-rig-review';
  copyWithRunningPins(join(import.meta.dir, '../templates/example-chain/checkpoints', checkpoint), dir);
  if (stage === 'rigging-interview') {
    const project = read(dir);
    project.stage = 'parts-review';
    project.advances = arr(project.advances ?? []).filter(raw => obj(raw).stage !== stage);
    save(dir, project);
  } else {
    seedStoredVerdict(dir, 1, { review: 'rig-review', verdict: 'accepted', by: 'user', at: testClock.now(), verbatim: readFileSync(words(dir), 'utf8'), source: 'synthetic approval' });
    seedStoredVersionSignoff(dir, 'rig-review', 1, { by: 'user', at: testClock.now(), verbatim: readFileSync(words(dir), 'utf8') });
    const project = read(dir);
    const complete = JSON.parse(readFileSync(join(import.meta.dir, '../templates/example-chain/project.json'), 'utf8')) as JsonObject;
    obj(project.plan).steps = [...arr(obj(project.plan).steps), ...arr(obj(complete.plan).steps)
      .filter(raw => obj(raw).phase === 'post').map(raw => ({ ...obj(raw), status: 'pending' }))];
    save(dir, project);
  }
  return dir;
}

function arrive(dir: string, stage: string): 'rigging' | 'direction' {
  if (stage === 'rigging-interview') {
    const boundary = obj(arr(read(dir).advances).find(raw => obj(raw).stage === 'parts-review'));
    const receipt = obj(boundary.parts_check);
    advanceCommand(['rigging', dir, '--parts-check', String(receipt.path), '--parts', String(receipt.parts)]);
    return 'rigging';
  }
  advance(dir, 'direction');
  return 'direction';
}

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

test('a reviewed baseline preserves a dirty legacy stage list before step-status reconciles it', () => {
  const dir = partsProject('parts');
  const env = gitEnv({ name: 'Synthetic Operator', email: 'operator@example.test' });
  for (const command of [
    ['git', 'init', '-q'], ['git', 'add', 'project.json'], ['git', 'commit', '-qm', 'Seed synthetic record'],
  ]) {
    const git = run(command, dir, env);
    expect(git.code, git.stderr).toBe(0);
  }
  const record = read(dir);
  record.stage_values = ['interview'];
  save(dir, record);
  const file = join(dir, 'project.json');
  const dirty = readFileSync(file, 'utf8');
  const args = ['step-status', 'assemble', 'in-progress', dir, '--by', 'agent'];
  const blocked = cli(args, dir, env);
  expect(blocked.code).toBe(1);
  expect(blocked.stderr).toContain('PROJECT_COMMIT_DIRTY:');
  expect(readFileSync(file, 'utf8')).toBe(dirty);

  const baseline = cli(['history', 'baseline', dir, '--by', 'operator'], dir, env);
  expect(baseline.code, baseline.stderr).toBe(0);
  expect(run(['git', 'show', 'HEAD:project.json'], dir, env).stdout).toBe(dirty);
  const written = cli(args, dir, env);
  expect(written.code, written.stderr).toBe(0);
  expect(read(dir).stage_values).toEqual([...STAGE_VALUES]);
});

test('step-status records the sequence and preserves signed content', () => {
  const dir = partsProject('parts'); const hash = stepHash(step(read(dir), 'assemble'));
  const p = read(dir); delete step(p, 'assemble').status; save(dir, p);
  status(dir, 'assemble', 'in-progress');
  status(dir, 'assemble', 'done');
  const done = step(read(dir), 'assemble');
  expect(stepHash(done)).toBe(hash); expect(codes(dir)).toEqual([]);
  expect(arr(done.status_history)).toEqual([
    { schema: 'rig-create/step-status@2', from_status: 'pending', status: 'in-progress', by: 'agent', at: testClock.iso() },
    { schema: 'rig-create/step-status@2', from_status: 'in-progress', status: 'done', by: 'agent', at: testClock.iso() },
  ]);
});

test('steps complete and then permit the bar-stage exit', () => {
  const dir = partsProject('parts');
  status(dir, 'seethrough', 'in-progress');
  completeSeethroughAsEarlierRelease(dir, testClock.now());
  status(dir, 'assemble', 'in-progress');
  status(dir, 'assemble', 'done');
  advanceCommand(['rigging', dir, ...withPartsCheck(dir)]); expect(codes(dir)).toEqual([]);
  expect(obj(arr(read(dir).advances).at(-1)).signoff).toEqual(signoffIdentity(obj(arr(read(dir).signoffs)[1])));
});

test('status skip, reversal and an unrelated candidate refusal preserve bytes', () => {
  const dir = partsProject('parts');
  refused(dir, 'STEP_STATUS_TRANSITION', () => status(dir, 'assemble', 'done'));
  status(dir, 'assemble', 'in-progress');
  refused(dir, 'STEP_STATUS_TRANSITION', () => status(dir, 'assemble', 'pending'));
  refused(dir, 'STEP_STATUS_TRANSITION', () => status(dir, 'assemble', 'at-checkpoint'));
  const p = read(dir); p.schema = 'invalid'; save(dir, p);
  refused(dir, 'SCHEMA_UNKNOWN', () => status(dir, 'assemble', 'done'));
});

test('#981 after a reopen a checkpointed step completes again and history remains readable', () => {
  const dir = partsProject('parts');
  seedLegacyCheckpointCompletion(dir, 'assemble', true);
  const before = arr(step(read(dir), 'assemble').status_history);
  testClock.set(new Date('2026-11-21T00:00:00Z'));
  plantLegacyReopen(dir, 'parts', { by: 'owner', wordsFile: words(dir) });
  expect(codes(dir)).toEqual([]);
  status(dir, 'assemble', 'in-progress');
  status(dir, 'assemble', 'done');
  expect(arr(step(read(dir), 'assemble').status_history).slice(0, -2)).toEqual(before);
  expect(codes(dir)).toEqual([]);
});

test('four-step guide names progress writers and stays under 10000 bytes', () => {
  const guide = renderAgentGuide();
  expect(Buffer.byteLength(guide)).toBeLessThan(10_000);
  expect(guide).toContain('advance <stage>'); expect(guide).toContain('step-status <id>');
});

test('an earlier re-signature leaves the furthest live target unchanged', () => {
  const dir = fixture(p => { p.stage = 'post-interview'; p.signoffs = arr(p.signoffs).filter(s => !['post-interview', 'direction-review'].includes(String(obj(s).stage))); for (const raw of arr(obj(p.plan).steps)) if (obj(raw).phase === 'post') obj(raw).status = 'pending'; });
  expect(codes(dir)).toEqual([]);
  signoffCommand(['plan-approved', dir, '--by', 'owner', '--verbatim-file', words(dir)]);
  expect(read(dir).stage).toBe('post-interview'); expect(codes(dir)).toEqual([]);
});

test('adopted signoff retains its existing candidate refusal without changing bytes', () => {
  const dir = partsProject('plan-approved', true); const p = read(dir); p.signoffs = arr(p.signoffs).slice(0, 1); p.schema = 'invalid'; save(dir, p);
  refused(dir, 'SCHEMA_UNKNOWN', () => signoffCommand(['plan-approved', dir, '--by', 'owner', '--verbatim-file', words(dir)]));
});

test('pre-parts history keeps its rigging checkpoint and bar exit through the writer', () => {
  const dir = fixture(p => {
    Object.assign(p, JSON.parse(JSON.stringify(p).replace(/\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z/g,
      value => new Date(Date.parse(value) - 30 * 86_400_000).toISOString())));
    p.stage = 'rigging'; p.versions = [];
    p.signoffs = arr(p.signoffs).filter(s => ['interview', 'plan-approved', 'parts', 'rigging'].includes(String(obj(s).stage)));
    for (const raw of arr(p.signoffs)) {
      const signature = obj(raw); if (signature.stage === 'parts') signature.stage = 'rigging'; delete signature.answer_hashes;
    }
    for (const raw of arr(obj(p.plan).steps)) if (obj(raw).phase === 'post') obj(raw).status = 'pending';
    step(p, 'assemble').status = 'pending'; rehashSignoffs(p); bindFixtureAnswers(p);
  });
  expect(codes(dir)).toEqual([]);
  status(dir, 'assemble', 'in-progress'); status(dir, 'assemble', 'done');
  const project = read(dir);
  const historic = plantHistoricalAdvance(dir, project, 'rig-review', testClock.now());
  save(dir, project);
  expect(codes(dir)).toEqual([]);
  expect(historic).toMatchObject({ order: 'pre-parts', from_stage: 'rigging', stage: 'rig-review' });
  advance(dir, 'motion'); expect(codes(dir)).toEqual([]);
  expect(arr(read(dir).advances).slice(-2)).toEqual([
    historic, expect.objectContaining({ order: PROJECT_STAGE_ORDER, from_stage: 'rigging', stage: 'motion' }),
  ]);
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


test('stable stage and checkpoint identities survive reordering and unrelated signature insertion', () => {
  const dir = partsProject(); advance(dir);
  seedLegacyCheckpointCompletion(dir, 'assemble', true);
  const p = read(dir); const advanceIdentity = obj(arr(p.advances).at(-1)).signoff;
  const checkpointIdentity = obj(arr(step(p, 'assemble').status_history)[2]).signoff;
  p.signoffs = [...arr(p.signoffs)].reverse();
  arr(p.signoffs).unshift({ stage: 'interview', checkpoint: null, by: 'owner', at: '2026-11-01T00:00:00Z', verbatim: 'Unrelated history' });
  save(dir, p); expect(codes(dir)).toEqual([]);
  expect(obj(arr(read(dir).advances).at(-1)).signoff).toEqual(advanceIdentity);
  expect(obj(arr(step(read(dir), 'assemble').status_history)[2]).signoff).toEqual(checkpointIdentity);
  p.signoffs = arr(p.signoffs).filter(raw => obj(raw).checkpoint !== 'assemble'); save(dir, p);
  expect(codes(dir)).toContain('STEP_STATUS_SIGNOFF');
  p.signoffs = arr(p.signoffs).filter(raw => obj(raw).at !== obj(advanceIdentity).at); save(dir, p);
  expect(codes(dir)).toContain('ADVANCE_MALFORMED');
});


test('synthetic setup cleanup removes only audit entries dependent on removed signatures', () => {
  const dir = partsProject(); advance(dir);
  seedLegacyCheckpointCompletion(dir, 'assemble', true);
  const p = read(dir);
  p.advances = [arr(p.advances).at(-1)!];
  retainSignoffs(p, signature => signature.stage !== 'plan-approved');
  expect(p.advances).toEqual([]);
  expect(arr(step(p, 'assemble').status_history)).toHaveLength(3);
  retainSignoffs(p, signature => signature.checkpoint !== 'assemble');
  expect(arr(step(p, 'assemble').status_history)).toHaveLength(2);
});

test('step-status CLI records the same validated transition and JSON audit', () => {
  testClock.reset();
  const dir = partsProject('parts');
  const p = read(dir); retimeFixture(p, testClock.now()); save(dir, p);
  const started = testClock.now();
  const result = Bun.spawnSync([process.execPath, ...clockedCli(), 'step-status', 'seethrough', 'in-progress', dir, '--by', 'agent', '--json'], { stdout: 'pipe', stderr: 'pipe' });
  const finished = testClock.now();
  expect(result.stderr.toString()).toBe(''); expect(result.exitCode).toBe(0);
  const audit = JSON.parse(result.stdout.toString());
  expect(audit).toEqual({ schema: 'rig-create/step-status@2', from_status: 'pending', status: 'in-progress', by: 'agent', at: audit.at });
  expect(Date.parse(audit.at)).toBeGreaterThanOrEqual(started);
  expect(Date.parse(audit.at)).toBeLessThanOrEqual(finished);
  expect(arr(step(read(dir), 'seethrough').status_history)).toEqual([audit]);
  expect(codes(dir)).toEqual([]);
});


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
const entry = (from: string, to: string, at: string): JsonObject => ({ from_status: from, status: to, by: 'agent', at, checkpoint_required: false, signoff: null });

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

// #221: each refusal names the code of its cause and the writer that clears it.

test('a rig acceptance lapsed by a reopen is named with the reopen, not reported as missing', () => {
  const dir = join(tempDir(), 'project');
  copyWithRunningCreatePin(join(import.meta.dir, '../templates/example-chain'), dir);
  plantLegacyReopen(dir, 'rig-review', { by: 'owner', wordsFile: words(dir) });
  testClock.set(new Date('2026-11-20T00:01:00Z'));
  refused(dir, 'NUMBERED_WRITER_REMOVED', () => signoffCommand(['rig-review', dir, '--by', 'owner', '--verbatim-file', words(dir)]));
  // A signature recorded before #243 is not refused at rig-review; handoff still stops on it (#981: advance does not).
  const reviewed = read(dir);
  const earlier = arr(reviewed.signoffs).map(obj).find(s => s.stage === 'rig-review')!;
  const carried = codes(dir);
  arr(reviewed.signoffs).push({ ...earlier, by: 'owner', at: '2026-11-20T00:01:00.000Z', verbatim: 'Sign the synthetic rig.' });
  save(dir, reviewed);
  // No rig refusal at rig-review (#981: nor a lagging-stage finding).
  expect(codes(dir)).toEqual(carried);
  expect(checkProject(dir).warnings.map(f => f.code)).not.toContain('RIG_VERSION_UNACCEPTED');
  const message = refused(dir, 'RIG_VERSION_UNACCEPTED', () => handoff(dir, null));
  expect(message).toContain('versions[v1].verdicts[0]');
  expect(message).toContain('(reopens[0])');
  expect(message).toContain('numbered rig versions and verdicts are read-only, so handoff has no live accepted numbered rig');
});

test('a skipped or finished step status names the next writer call', () => {
  const dir = currentPartsProject();
  expect(refused(dir, 'STEP_STATUS_TRANSITION', () => status(dir, 'seethrough', 'done'))).toContain('use step-status to record in-progress');
  status(dir, 'assemble', 'in-progress');
  expect(refused(dir, 'STEP_STATUS_TRANSITION', () => status(dir, 'assemble', 'at-checkpoint'))).toContain('use step-status to record done');
  status(dir, 'seethrough', 'in-progress'); status(dir, 'seethrough', 'done');
  // #981: a done step runs again through in-progress, with no amendment.
  expect(refused(dir, 'STEP_STATUS_TRANSITION', () => status(dir, 'seethrough', 'done'))).toContain('use step-status to record in-progress');
});

test('#1450 a derived Parts step directs the operator to record the output', () => {
  testClock.reset();
  const dir = fixture(project => {
    project.stage = 'parts';
    project.current = {};
    project.advances = [];
    project.signoffs = [];
    obj(project.plan).steps = [step(project, 'seethrough'), step(project, 'assemble')];
  }, 'example-current/project.json');
  const before = read(dir);
  const row = step(before, 'seethrough');
  expect(derivedStatusReader(dir, before, testClock.now())(row)).toBe('pending');

  const message = refused(dir, 'STEP_STATUS_TRANSITION', () => status(dir, 'seethrough', 'in-progress'));
  expect(message).toContain('plan.steps[seethrough]');
  expect(message).toContain('rig-create record parts');
  expect(message).not.toContain('step-status turn');

  expect(recordCommand(['parts', dir, '--from', 'outputs/parts', '--config', 'specs/rig/assemble.json'], testClock.now()).exit).toBe(0);
  const after = read(dir);
  expect(step(after, 'seethrough')).toEqual(row);
  expect(derivedStatusReader(dir, after, testClock.now())(step(after, 'seethrough'))).toBe('done');
});

test('#1450 a derived turn step offers the note-based exception and accepts it', () => {
  testClock.reset();
  const dir = fixture(project => {
    project.stage = 'rigging';
    project.current = { parts: obj(project.current).parts };
    project.advances = arr(project.advances).slice(0, 1);
    project.signoffs = [];
    obj(project.plan).steps = arr(obj(project.plan).steps).filter(row => obj(row).phase === 'rig');
  }, 'example-current/project.json');
  expect(planCommand(['add', 'turn', dir, '--by', 'agent', '--phase', 'rig', '--order', '8',
    '--does', 'Inspect the synthetic turn.', '--produces', 'A turn note.', '--rests-on', 'turn', '--bar', 'Record the exception.']).exit).toBe(0);

  const message = refused(dir, 'STEP_STATUS_TRANSITION', () => status(dir, 'turn', 'in-progress'));
  expect(message).toContain('rig-create record rig');
  expect(message).toContain('rig-create step-status turn <next status> --by <operator> --note-file <file>');
  const note = join(dir, 'turn-note.txt');
  writeFileSync(note, 'Inspect the synthetic turn separately.');
  expect(stepStatusCommand(['turn', 'in-progress', dir, '--by', 'agent', '--note-file', note]).exit).toBe(0);
  expect(step(read(dir), 'turn')).toMatchObject({ status: 'in-progress', status_history: [
    expect.objectContaining({ note: 'Inspect the synthetic turn separately.' }),
  ] });
});

test('#681 a stored checkpoint-required event must still include the historical hop', () => {
  const dir = partsProject('parts');
  seedLegacyCheckpointCompletion(dir, 'assemble', true);
  expect(codes(dir)).toEqual([]);
  const planted = read(dir);
  const assemble = step(planted, 'assemble');
  const [start, , done] = arr(assemble.status_history).map(obj);
  assemble.status_history = [start!, { ...done!, from_status: 'in-progress' }];
  save(dir, planted);
  expect(codes(dir)).toContain('STEP_STATUS_TRANSITION');
});

test.each(['in-progress', 'at-checkpoint'])('a current step with a legacy enabled checkpoint completes from %s', from => {
  testClock.reset();
  const dir = fixture(project => {
    const row = step(project, 'assemble');
    // Carry the old checkpoint on an explicit row in a new current record.
    const historical = JSON.parse(readFileSync(join(import.meta.dir, 'fixtures/legacy-current-example/project.json'), 'utf8')) as JsonObject;
    const { does, produces, bar } = step(historical, 'assemble');
    Object.assign(row, { does, produces, bar });
    const at = new Date(Date.parse(String(row.drafted_at)) + 1000).toISOString();
    row.checkpoint_proposed = true;
    row.checkpoint = { delegated: false, by: 'owner', at, value: true, verbatim: 'Inspect the assembled parts.' };
    for (const signoff of arr(project.signoffs).filter(isObject)) {
      if (isObject(signoff.step_hashes) && 'assemble' in signoff.step_hashes) signoff.step_hashes.assemble = stepHash(row);
    }
    row.status = from;
    row.status_history = [{ ...entry('pending', 'in-progress', at), checkpoint_required: true }];
    if (from === 'at-checkpoint') arr(row.status_history).push({ ...entry('in-progress', from, at), checkpoint_required: true });
    project.stage = 'parts';
    project.advances = arr(project.advances).slice(0, arr(project.advances).findIndex(move => obj(move).stage === 'parts') + 1);
  }, 'example-current/project.json');
  const before = read(dir);
  const original = step(before, 'assemble');
  expect(isCurrentPathProject(before, collectItems(before, { collection: null }))).toBe(true);
  expect(checkpointRequired(before, original, testClock.now())).toBe(true);
  expect(codes(dir)).toEqual([]);
  status(dir, 'assemble', 'done');
  const after = read(dir);
  const completed = step(after, 'assemble');
  expect(completed.status).toBe('done');
  expect(stepHash(completed)).toBe(stepHash(original));
  expect(arr(completed.status_history).slice(0, -1)).toEqual(arr(original.status_history));
  expect(after.signoffs).toEqual(before.signoffs);
  expect(obj(after.plan).checkpoint_withdrawals).toEqual(obj(before.plan).checkpoint_withdrawals);
  expect(codes(dir)).toEqual([]);
});

test('the retired withdrawal route refuses before reading policy files or writing', () => {
  const dir = partsProject('parts');
  const reason = join(dir, 'reason.txt'); const quote = join(dir, 'quote.txt');
  const args = ['checkpoint-withdraw', 'assemble', dir, '--by', 'operator', '--reason-file', reason, '--quote-file', quote];
  expect(refused(dir, 'PLAN_OPTION_INVALID', () => planCommand(args))).toContain('continue the step with step-status');
});


test('step-status note round-trips verbatim without changing signed content; old entries omit both keys', () => {
  const dir = currentPartsProject();
  const hash = stepHash(step(read(dir), 'seethrough'));
  const note = '\uFEFF  Synthetic execution note.\n다음 단계에서 확인.\n';
  const path = join(dir, 'note.txt'); writeFileSync(path, note);
  const result = stepStatusCommand(['seethrough', 'in-progress', dir, '--by', 'agent', '--note-file', path, '--json']);
  const entry = obj(arr(step(read(dir), 'seethrough').status_history).at(-1));
  expect(entry.note).toBe(note);
  expect(entry.note_sha256).toBe(sha256(readFileSync(path)));
  expect(JSON.parse(result.stdout)).toEqual(entry);
  expect(stepHash(step(read(dir), 'seethrough'))).toBe(hash);
  expect(codes(dir)).toEqual([]);
  status(dir, 'seethrough', 'done');
  const old = obj(arr(step(read(dir), 'seethrough').status_history).at(-1));
  expect('note' in old).toBe(false); expect('note_sha256' in old).toBe(false);
  expect(codes(dir)).toEqual([]);
});

test('invalid note files refuse before writing any project bytes', () => {
  const dir = partsProject('parts'); const path = join(dir, 'note.txt');
  const run = (): unknown => stepStatusCommand(['seethrough', 'in-progress', dir, '--by', 'agent', '--note-file', path]);
  refused(dir, 'PROGRESS_OPTION_INVALID', run);
  for (const content of ['', 'é'.repeat(501), 'tab\there', 'carriage\rreturn', 'nul\0here', '\u0085', Buffer.from([0xff])]) {
    writeFileSync(path, content); refused(dir, 'PROGRESS_OPTION_INVALID', run);
  }
  writeFileSync(path, 'é'.repeat(500)); run(); expect(codes(dir)).toEqual([]);
});

test('check refuses mismatched or incomplete status-history notes', () => {
  const dir = partsProject('parts'); status(dir, 'seethrough', 'in-progress');
  const original = read(dir);
  for (const note of [{ note: 'synthetic', note_sha256: '0'.repeat(64) }, { note: 'synthetic' },
    { note_sha256: '0'.repeat(64) }, { note: null, note_sha256: null }]) {
    const planted = structuredClone(original);
    Object.assign(obj(arr(step(planted, 'seethrough').status_history)[0]), note); save(dir, planted);
    expect(codes(dir)).toContain('PROGRESS_OPTION_INVALID');
  }
  save(dir, original); expect(codes(dir)).toEqual([]);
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
