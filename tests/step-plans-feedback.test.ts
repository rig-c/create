import { afterEach, expect, test } from 'bun:test';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { checkProject } from '../src/check.ts';
import { nextProject } from '../src/next.ts';
import { STEP_PLAN_SCHEMA } from '../src/stages.ts';
import type { JsonObject } from '../src/templates.ts';
import { planCommand, testClock } from './clock.ts';
import { arr, obj } from './fixtures.ts';
import { tempDir } from './helpers.ts';
import { CHAIN_DIR, PLAN_TEXT, freshProject, stepPlans, refusalOf, proposeParts } from './step-plans-fixture.ts';

afterEach(() => testClock.reset());

test('next on a fresh project offers the parts plan and the uncovered chat questions', () => {
  const dir = freshProject();
  const report = nextProject(dir, testClock.now());
  const optionMoves = report.moves.filter(move => move.command?.startsWith('rig-create interview-options '));
  expect(optionMoves.map(move => move.command!.split(' ')[2])).toEqual(['rig_type', 'reference', 'seethrough', 'assemble']);
  expect(optionMoves.every(move => move.act.includes("owner's pick in chat"))).toBe(true);
  expect(report.moves.some(move => move.command?.includes('interview-answer'))).toBe(false);
  const move = report.moves.find(move => move.field === 'interview.step_plans');
  expect(move).toMatchObject({ role: 'agent', awaits: 'interview.step_plans[step=parts]' });
  expect(move?.command).toStartWith('rig-create plan propose parts ');
  expect(report.moves.filter(move => move.field === 'interview.step_plans')).toHaveLength(1);
});

test('plan propose binds the plan and inputs by sha256 and answers the step questions', () => {
  const dir = freshProject();
  mkdirSync(join(dir, 'plans'));
  writeFileSync(join(dir, 'plans/parts.md'), PLAN_TEXT);
  const before = checkProject(dir, undefined, { now: testClock.now() });
  expect(before).toMatchObject({ stage: 'parts', effective_stage: 'parts' });
  expect(checkProject(dir, undefined, { now: testClock.now(), rawStageReport: true }).effective_stage).toBe('interview');
  expect(before.refusals.filter(r => r.code === 'INTERVIEW_INCOMPLETE').length).toBeGreaterThan(0);
  const result = planCommand(['propose', 'parts', dir, '--file', join(dir, 'plans/parts.md'), '--by', 'agent']);
  expect(result.exit).toBe(0);
  const [entry] = stepPlans(dir);
  const painting = readFileSync(join(dir, 'inputs/painting.png'));
  expect(entry).toMatchObject({
    schema: STEP_PLAN_SCHEMA, step: 'parts', path: 'plans/parts.md', bytes: Buffer.byteLength(PLAN_TEXT),
    sha256: createHash('sha256').update(PLAN_TEXT).digest('hex'), by: 'agent', feedback: [],
    inputs: [{ path: 'inputs/painting.png', sha256: createHash('sha256').update(painting).digest('hex') }],
  });
  const report = checkProject(dir, undefined, { now: testClock.now() });
  expect(report.refusals.filter(r => r.code === 'INTERVIEW_INCOMPLETE')).toEqual([]);
  expect(report.refusals.filter(r => r.code.startsWith('STEP_PLAN_'))).toEqual([]);
  expect(checkProject(dir, undefined, { now: testClock.now(), rawStageReport: true }).effective_stage).toBe('parts');
  // The same bytes again are a no-op; next no longer asks for the parts plan.
  const bytes = readFileSync(join(dir, 'project.json'));
  expect(planCommand(['propose', 'parts', dir, '--file', join(dir, 'plans/parts.md'), '--by', 'agent']).exit).toBe(0);
  expect(readFileSync(join(dir, 'project.json'))).toEqual(bytes);
  expect(nextProject(dir, testClock.now()).moves.some(move => move.field === 'interview.step_plans')).toBe(false);

  // Editing the plan leaves feedback bound to the old bytes; check warns until it is proposed again.
  writeFileSync(join(dir, 'plans/parts.md'), `${PLAN_TEXT}Hands stay one rigid piece.\n`);
  expect(checkProject(dir, undefined, { now: testClock.now() }).warnings.map(w => w.code)).toContain('STEP_PLAN_STALE');
  testClock.set(testClock.now() + 60_000);
  expect(planCommand(['propose', 'parts', dir, '--file', join(dir, 'plans/parts.md'), '--by', 'agent']).exit).toBe(0);
  expect(stepPlans(dir)).toHaveLength(2);
  expect(checkProject(dir, undefined, { now: testClock.now() }).warnings.map(w => w.code)).not.toContain('STEP_PLAN_STALE');
});

test('plan propose refuses a file outside the project and leaves the record unchanged', () => {
  const dir = freshProject();
  const outside = join(tempDir(), 'plan.md');
  writeFileSync(outside, PLAN_TEXT);
  const bytes = readFileSync(join(dir, 'project.json'));
  expect(refusalOf(() => planCommand(['propose', 'parts', dir, '--file', outside, '--by', 'agent'])).code).toBe('STEP_PLAN_FILE_INVALID');
  expect(refusalOf(() => planCommand(['propose', 'bones', dir, '--file', outside, '--by', 'agent'])).code).toBe('PLAN_OPTION_INVALID');
  expect(readFileSync(join(dir, 'project.json'))).toEqual(bytes);
});

test('plan feedback attaches relayed chat and Review comments to the plan it was made about', () => {
  const dir = freshProject();
  mkdirSync(join(dir, 'plans'));
  writeFileSync(join(dir, 'plans/parts.md'), PLAN_TEXT);
  const words = join(dir, 'evidence/words.txt');
  writeFileSync(words, 'Keep the sleeves separate from the arms.');
  expect(refusalOf(() => planCommand(['feedback', 'parts', dir, '--words-file', words, '--by', 'owner',
    '--said-at', testClock.iso(), '--relayed-by', 'synthetic-relay'])).code).toBe('STEP_PLAN_MISSING');
  planCommand(['propose', 'parts', dir, '--file', join(dir, 'plans/parts.md'), '--by', 'agent']);
  const firstSha = stepPlans(dir)[0]!.sha256 as string;
  const saidAt = testClock.iso();
  testClock.set(testClock.now() + 1_000);
  expect(planCommand(['feedback', 'parts', dir, '--words-file', words, '--by', 'owner', '--said-at', saidAt, '--relayed-by', 'synthetic-relay']).exit).toBe(0);
  expect(stepPlans(dir)[0]!.feedback).toEqual([{ source: 'owner chat, relayed', owner_words: 'Keep the sleeves separate from the arms.',
    by: 'owner', said_at: saidAt, relayed_by: 'synthetic-relay', at: testClock.iso(), relay_chronology_checked: true }]);

  // A comment on the earlier plan stays with it after a new proposal.
  writeFileSync(join(dir, 'plans/parts.md'), `${PLAN_TEXT}Sleeves are their own parts.\n`);
  testClock.set(testClock.now() + 1_000);
  planCommand(['propose', 'parts', dir, '--file', join(dir, 'plans/parts.md'), '--by', 'agent']);
  testClock.set(testClock.now() + 1_000);
  expect(planCommand(['feedback', 'parts', dir, '--words-file', words, '--by', 'owner', '--said-at', saidAt,
    '--relayed-by', 'synthetic-relay', '--comment-id', 'comment-1', '--sha256', firstSha]).exit).toBe(0);
  const [first, second] = stepPlans(dir);
  expect(arr(first!.feedback).map(entry => obj(entry).source)).toEqual(['owner chat, relayed', 'review comment']);
  expect(obj(arr(first!.feedback)[1]).comment_id).toBe('comment-1');
  expect(second!.feedback).toEqual([]);
  expect(checkProject(dir, undefined, { now: testClock.now() }).refusals.filter(r => r.code.startsWith('STEP_PLAN_') || r.code.startsWith('OWNER_CHAT_'))).toEqual([]);

  // A said-at after the write is refused before any byte moves.
  const bytes = readFileSync(join(dir, 'project.json'));
  expect(refusalOf(() => planCommand(['feedback', 'parts', dir, '--words-file', words, '--by', 'owner',
    '--said-at', new Date(testClock.now() + 3_600_000).toISOString(), '--relayed-by', 'synthetic-relay', '--comment-id', 'comment-2'])).code).toBe('STEP_PLAN_FEEDBACK_INVALID');
  expect(readFileSync(join(dir, 'project.json'))).toEqual(bytes);
});

test('plan feedback always enforces owner chat chronology against the selected plan', () => {
  const since = Date.parse('2026-12-04T04:00:00Z');
  testClock.set(since - 30 * 60_000);
  const dir = freshProject();
  proposeParts(dir, PLAN_TEXT);
  const firstSha = String(stepPlans(dir)[0]!.sha256);
  const beforeFirst = new Date(testClock.now() - 1).toISOString();

  testClock.set(since - 60_000);
  proposeParts(dir, `${PLAN_TEXT}Keep the sleeves separate from the arms.\n`);
  const currentAt = testClock.iso();
  const early = new Date(testClock.now() - 15 * 60_000).toISOString();
  const words = join(dir, 'evidence/words.txt');
  writeFileSync(words, 'Keep the joints visible.');
  const feedback = ['feedback', 'parts', dir, '--words-file', words, '--by', 'owner', '--relayed-by', 'operator'];

  const file = join(dir, 'project.json');
  const bytes = readFileSync(file);
  for (const recordedAt of [since - 1, since]) {
    testClock.set(recordedAt);
    expect(refusalOf(() => planCommand([...feedback, '--said-at', early])).code).toBe('STEP_PLAN_FEEDBACK_PREDATES_PLAN');
    expect(readFileSync(file)).toEqual(bytes);
    expect(refusalOf(() => planCommand([...feedback, '--said-at', beforeFirst, '--sha256', firstSha])).code).toBe('STEP_PLAN_FEEDBACK_PREDATES_PLAN');
    expect(readFileSync(file)).toEqual(bytes);
  }

  expect(planCommand([...feedback, '--said-at', early, '--sha256', firstSha]).exit).toBe(0);
  expect(planCommand([...feedback, '--said-at', currentAt]).exit).toBe(0);
  expect(planCommand([...feedback, '--said-at', testClock.iso()]).exit).toBe(0);
  expect(planCommand([...feedback, '--said-at', early, '--comment-id', 'comment-1']).exit).toBe(0);
  const [first, current] = stepPlans(dir);
  expect(first!.feedback).toMatchObject([{ said_at: early }]);
  expect(current!.feedback).toMatchObject([
    { said_at: currentAt }, { said_at: testClock.iso() }, { said_at: early, comment_id: 'comment-1' },
  ]);
  expect(checkProject(dir, undefined, { now: testClock.now() }).warnings.map(w => w.code)).not.toContain('STEP_PLAN_FEEDBACK_PREDATES_PLAN');
});

test('check keys plan feedback chronology on the writer stamp', () => {
  const since = Date.parse('2026-12-04T04:00:00Z');
  testClock.set(since - 1);
  const dir = freshProject();
  proposeParts(dir, PLAN_TEXT);
  const words = join(dir, 'evidence/words.txt');
  writeFileSync(words, 'Keep the joints visible.');
  const saidAt = new Date(testClock.now() - 15 * 60_000).toISOString();
  expect(planCommand(['feedback', 'parts', dir, '--words-file', words, '--by', 'owner',
    '--said-at', testClock.iso(), '--relayed-by', 'operator']).exit).toBe(0);
  const file = join(dir, 'project.json');
  const bytes = readFileSync(file);
  const code = 'STEP_PLAN_FEEDBACK_PREDATES_PLAN';
  const path = 'interview.step_plans[0].feedback[0]';
  testClock.set(since + 1_000);
  const imported = obj(JSON.parse(bytes.toString('utf8')));
  const plan = obj(arr(obj(imported.interview).step_plans)[0]);
  const feedback = obj(arr(plan.feedback)[0]);
  feedback.said_at = saidAt;
  expect(feedback.relay_chronology_checked).toBe(true);
  delete feedback.relay_chronology_checked;
  feedback.at = testClock.iso();
  const legacy = checkProject(dir, imported, { now: testClock.now() });
  expect(legacy.warnings.filter(w => w.code === code)).toMatchObject([{ code, path }]);
  expect(legacy.refusals.map(r => r.code)).not.toContain(code);
  expect(readFileSync(file)).toEqual(bytes);

  feedback.relay_chronology_checked = true;
  const report = checkProject(dir, imported, { now: testClock.now() });
  expect(report.refusals.filter(r => r.code === code)).toMatchObject([{ code, path }]);
  expect(report.warnings.map(w => w.code)).not.toContain(code);
});

test('check refuses a malformed step plan by code', () => {
  const dir = freshProject();
  const file = join(dir, 'project.json');
  const project = JSON.parse(readFileSync(file, 'utf8')) as JsonObject;
  obj(project.interview).step_plans = [{ schema: STEP_PLAN_SCHEMA, step: 'parts', path: '../plan.md', sha256: 'x', bytes: 1, inputs: [], by: 'agent', at: testClock.iso(), feedback: [] },
    { schema: STEP_PLAN_SCHEMA, step: 'rigging', path: 'plans/rigging.md', sha256: 'a'.repeat(64), bytes: 1, inputs: [], by: 'agent', at: testClock.iso(), feedback: [{ source: 'review comment', words: 'x' }] }];
  const codes = checkProject(dir, project, { now: testClock.now() }).refusals.map(r => [r.code, r.path]);
  expect(codes).toContainEqual(['STEP_PLAN_INVALID', 'interview.step_plans[0]']);
  expect(codes).toContainEqual(['STEP_PLAN_FEEDBACK_INVALID', 'interview.step_plans[1].feedback[0]']);
});

test('an old project with answered option sets checks as before and next asks no step plan', () => {
  const report = checkProject(CHAIN_DIR, undefined, { now: testClock.now() });
  expect(report.refusals).toEqual([]);
  expect(report.warnings.filter(w => w.code.startsWith('STEP_PLAN_'))).toEqual([]);
  for (const name of ['0a-interview-options', '0b-plan-pending', '2-rigging-answers']) {
    const dir = join(CHAIN_DIR, 'checkpoints', name);
    expect(checkProject(dir, undefined, { now: testClock.now() }).refusals.filter(r => r.code.startsWith('STEP_PLAN_'))).toEqual([]);
    expect(nextProject(dir, testClock.now()).moves.some(move => move.field === 'interview.step_plans')).toBe(false);
  }
});
