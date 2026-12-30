import { afterEach, expect, test } from 'bun:test';
import { readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { checkProject, PLAN_STEP_ANSWER_SINCE } from '../src/check.ts';
import { readRecordPublished } from '../src/job-publication.ts';
import { stageIndex } from '../src/stages.ts';
import { nextProject, type NextReport } from '../src/next.ts';
import { planCommand, stepStatusCommand, testClock } from './clock.ts';
import { arr, fixture, obj, retimeFixture, retainSignoffs, waypoint } from './fixtures.ts';
import { ownerChatArgs } from './helpers.ts';
import { stepHash } from '../src/step-hash.ts';
import type { JsonObject } from '../src/templates.ts';
import { CHAIN_NOW, sha256, runMainCapture, printedArgs, expectOwnerChatSignoff, postInterviewPlan } from './next-test-helpers.ts';

afterEach(() => testClock.reset());

test('P1 withdrawn checkpoint next offers executable done through the normal entry', () => {
  testClock.set('2026-11-20T00:00:00Z');
  const dir = fixture(project => {
    project.stage = 'parts'; project.versions = [];
    project.signoffs = arr(project.signoffs).slice(0, 2);
    retimeFixture(project, Date.parse('2026-11-16T00:00:00Z'));
    for (const raw of arr(obj(project.plan).steps)) obj(raw).status = 'pending';
  });
  stepStatusCommand(['assemble', 'in-progress', dir, '--by', 'agent']);
  const file = join(dir, 'project.json');
  const project = JSON.parse(readFileSync(file, 'utf8')) as JsonObject;
  const plan = obj(project.plan);
  const step = arr(plan.steps).map(obj).find(step => step.id === 'assemble')!;
  step.checkpoint_proposed = true;
  obj(step.checkpoint).value = true;
  for (const signoff of arr(project.signoffs).map(obj)) {
    if (signoff.step_hashes && obj(signoff.step_hashes).assemble !== undefined) obj(signoff.step_hashes).assemble = stepHash(step);
  }
  step.status = 'at-checkpoint';
  step.status_history = [...arr(step.status_history), { from_status: 'in-progress', status: 'at-checkpoint',
    by: 'agent', at: testClock.iso(), checkpoint_required: true, signoff: null }];
  plan.checkpoint_withdrawals = [{ schema: 'rig-create/checkpoint-withdrawal@1', step: structuredClone(step),
    sha256: stepHash(step), generation: 0, by: 'operator', at: testClock.iso(), reason: 'Retire the synthetic checkpoint.',
    verbatim: 'Keep this evidence for parts review.' }];
  writeFileSync(file, JSON.stringify(project));
  const bytes = readFileSync(file);
  const result = runMainCapture(['next', dir, '--json'], testClock.now());
  expect({ code: result.code, stderr: result.stderr }).toEqual({ code: 0, stderr: '' });
  const after = JSON.parse(result.stdout) as NextReport;
  expect(after.refusals).toEqual([]);
  expect(after.moves.some(move => move.field === 'plan.steps[assemble].checkpoint')).toBe(false);
  expect(after.awaits).not.toContain('signoffs[checkpoint=assemble]');
  const done = after.moves.find(move => move.command?.startsWith('rig-create step-status assemble done'));
  expect(done).toBeDefined();
  expect(readFileSync(join(dir, 'project.json'))).toEqual(bytes);
  const executed = runMainCapture(printedArgs(done!.command!).slice(1), testClock.now());
  expect({ code: executed.code, stderr: executed.stderr }).toEqual({ code: 0, stderr: '' });
});

test('#478 answered rigging guides request plan steps before the publishable sign-off', () => {
  testClock.set(new Date(CHAIN_NOW));
  const ids = ['bones', 'meshes', 'constraints', 'motion'];
  const dir = realpathSync(fixture(project => {
    project.stage = 'rigging-interview';
    project.versions = [];
    project.scenes = [];
    delete project.direction_contract;
    retainSignoffs(project, signature => stageIndex(String(signature.stage)) < stageIndex('rigging-interview'));
    project.advances = arr(project.advances).filter(value => stageIndex(String(obj(value).stage)) <= stageIndex('rigging-interview'));
    for (const item of arr(obj(obj(project.interview).post).items).map(obj)) item.guide = null;
    obj(project.plan).steps = arr(obj(project.plan).steps).filter(value => ['seethrough', 'assemble'].includes(String(obj(value).id)));
  }, 'example-numbered/example-project.json'));
  const beforeBytes = readFileSync(join(dir, 'project.json'));
  const before = nextProject(dir, CHAIN_NOW);
  expect(before.refusals).toEqual([]);
  expect(before.moves.map(move => move.role)).toEqual(['agent', 'agent', 'agent', 'agent', 'human']);
  for (const [index, id] of ids.entries()) {
    expect(before.moves[index]).toMatchObject({
      role: 'agent', field: 'plan.steps', awaits: 'plan.steps', unanswered_by_record: 'plan.steps',
      command: `rig-create plan add ${id} ${dir} --by agent --phase rig --order ${index + 3} --does '<work>' --produces '<result>' --rests-on ${id} --bar '<acceptance bar>'`,
      act: `author the ${id} plan step at rigging-interview; replace the work, result and acceptance bar placeholders`,
    });
  }
  expect(before.moves.at(-1)).toMatchObject({
    role: 'human', unanswered_by_record: 'plan.steps',
    awaits: 'signoffs[stage=rigging-interview]',
  });
  expect(readFileSync(join(dir, 'project.json'))).toEqual(beforeBytes);
  for (const [index, id] of ids.entries()) {
    const current = nextProject(dir, CHAIN_NOW);
    const move = current.moves.find(move => move.command?.startsWith(`rig-create plan add ${id} `))!;
    expect(planCommand(printedArgs(move.command!).slice(2).map(arg =>
      arg === '<work>' ? `Implement the approved ${id} guide.` : arg === '<result>' ? `The ${id} result.`
        : arg === '<acceptance bar>' ? `The ${id} result matches the approved guide.` : arg)).exit).toBe(0);
    expect(nextProject(dir, CHAIN_NOW).moves.filter(move => move.command?.startsWith('rig-create plan add')).length).toBe(ids.length - index - 1);
  }
  const after = nextProject(dir, CHAIN_NOW);
  expect(after.refusals).toEqual([]);
  expect(after.moves).toHaveLength(1);
  expectOwnerChatSignoff(after.moves, 'rigging-interview', dir);
  expect(after.moves[0]!.unanswered_by_record).toBeUndefined();
  expect(after.awaits).toEqual(['signoffs[stage=rigging-interview]']);
  const context = readRecordPublished({ root: dir,
    record: { path: 'project.json', sha256: sha256(readFileSync(join(dir, 'project.json'))) },
    result: { kind: 'plan' }, phase: 'inventory' }, CHAIN_NOW);
  expect(context.subjects).toEqual([]);
});

test('#561 tower shows rig repair at post-interview and gates only covered approval', () => {
  const dir = postInterviewPlan();
  const file = join(dir, 'project.json');
  const project = JSON.parse(readFileSync(file, 'utf8')) as JsonObject;
  const now = Date.parse(PLAN_STEP_ANSWER_SINCE) + 3_600_000;
  const answeredAt = new Date(now + 1000).toISOString();
  const rigApproval = arr(project.signoffs).map(obj).find(row => row.stage === 'rigging-interview')!;
  // The earlier approval binds the old guide, but does not cover the pending definition.
  rigApproval.steps = arr(rigApproval.steps).filter(id => id !== 'bones');
  const laterApproval: JsonObject = { ...structuredClone(rigApproval), at: answeredAt };
  delete obj(laterApproval.answer_hashes).bones;
  project.signoffs = [...arr(project.signoffs), laterApproval];
  arr(obj(project.plan).steps).map(obj).find(step => step.id === 'bones')!.status = 'pending';
  writeFileSync(file, JSON.stringify(project));
  expect(checkProject(dir, undefined, { now }).refusals).toEqual([]);

  const guide = obj(waypoint(project, 'bones').guide);
  const set = obj(obj(guide.choice).set);
  const path = String(set.path);
  const words = join(dir, 'correction.txt');
  writeFileSync(words, 'Use the synthetic alternate chains, placement, and length.');
  expect(runMainCapture(['interview-options', 'bones', dir, '--file', path], now)).toMatchObject({ code: 0, stderr: '' });
  const picks = arr(obj(guide.choice).picks).flatMap(pick => ['--pick', `${String(obj(pick).ask)}=alternative`]);
  expect(runMainCapture(['interview-answer', 'bones', dir, '--set', path, '--sha256', String(set.sha256), '--by', 'user',
    ...ownerChatArgs(words, answeredAt), ...picks], now + 1000)).toMatchObject({ code: 0, stderr: '' });
  const corrected = JSON.parse(readFileSync(file, 'utf8')) as JsonObject;
  const bones = waypoint(corrected, 'bones');
  expect(bones.guide).toMatchObject({ at: answeredAt });
  expect(arr(bones.history)).toContainEqual(guide);

  const result = runMainCapture(['next', dir, '--json'], now + 2000);
  expect(result).toMatchObject({ code: 0, stderr: '' });
  const report = JSON.parse(result.stdout) as NextReport;
  const stale = { code: 'PLAN_STEP_PREDATES_ANSWER', field: 'plan.steps[bones]' };
  const repair = { field: 'plan.steps[bones]', awaits: 'plan.steps[bones]', command: expect.stringContaining('plan revise bones ') };
  expect(report.effective_stage).toBe('motion');
  expect(report.refusals).toContainEqual(expect.objectContaining(stale));
  expect(report.refusals.map(finding => finding.code)).toContain('SIGNOFF_ANSWERS_STALE');
  expect(report.moves).toContainEqual(expect.objectContaining(repair));
  expect(report.awaits).toContain(repair.awaits);
  expect(report.moves.some(move => move.awaits === 'signoffs[stage=rigging-interview]')).toBe(false);

  // Isolate the plan refusal to exercise the ordinary post-interview return as well.
  const previous = arr(corrected.signoffs).map(obj).find(row => row.stage === 'rigging-interview')!;
  delete obj(previous.answer_hashes).bones;
  writeFileSync(file, JSON.stringify(corrected));
  const scoped = nextProject(dir, now + 2000);
  expect(scoped.refusals).toEqual([expect.objectContaining(stale)]);
  expect(scoped.moves).toContainEqual(expect.objectContaining(repair));
  expect(scoped.awaits).toContain(repair.awaits);
  expectOwnerChatSignoff(scoped.moves, 'post-interview', dir);
});

test('#561 tower shows stale bones repair and missing answered meshes before rig approval', () => {
  const dir = realpathSync(fixture(project => {
    project.stage = 'rigging-interview';
    project.versions = []; project.scenes = [];
    delete project.direction_contract;
    retainSignoffs(project, row => stageIndex(String(row.stage)) < stageIndex('rigging-interview'));
    project.advances = arr(project.advances).filter(row => stageIndex(String(obj(row).stage)) <= stageIndex('rigging-interview'));
    for (const item of arr(obj(obj(project.interview).post).items).map(obj)) item.guide = null;
    const plan = obj(project.plan);
    plan.steps = arr(plan.steps).filter(row => obj(row).phase === 'rig' && obj(row).id !== 'meshes');
    for (const step of arr(plan.steps).map(obj)) {
      if (['seethrough', 'assemble'].includes(String(step.id))) continue;
      step.status = 'pending'; delete step.status_history;
      if (step.id === 'bones') step.drafted_at = PLAN_STEP_ANSWER_SINCE;
    }
  }, 'example-numbered/example-project.json'));
  const before = readFileSync(join(dir, 'project.json'));
  const report = nextProject(dir, CHAIN_NOW);
  expect(report.effective_stage).toBe('rigging');
  expect(report.refusals).toEqual([expect.objectContaining({ code: 'PLAN_STEP_PREDATES_ANSWER', field: 'plan.steps[bones]' })]);
  expect(report.moves.map(move => printedArgs(move.command!).slice(1, 4))).toEqual([
    ['plan', 'revise', 'bones'], ['plan', 'add', 'meshes'],
  ]);
  expect(report.moves[1]).toMatchObject({ role: 'agent', unanswered_by_record: 'plan.steps' });
  expect(report.moves[1]?.command).toContain('--rests-on meshes');
  expect(report.awaits).toEqual(['plan.steps[bones]', 'plan.steps']);
  expect(readFileSync(join(dir, 'project.json'))).toEqual(before);
  const argv = printedArgs(report.moves[1]!.command!).slice(1);
  const values: Record<string, string> = { '<work>': 'Implement the approved synthetic meshes.',
    '<result>': 'Synthetic meshes with the requested topology.', '<acceptance bar>': 'Match the recorded meshes guide.' };
  expect(argv.slice(0, 3)).toEqual(['plan', 'add', 'meshes']);
  expect(runMainCapture(argv.map(arg => values[arg] ?? arg), CHAIN_NOW))
    .toMatchObject({ code: 0, stdout: expect.stringContaining('plan: add meshes'), stderr: '' });
  const after = nextProject(dir, CHAIN_NOW);
  expect(after.refusals).toEqual(report.refusals);
  expect(after.moves).toEqual([report.moves[0]!]);
});
