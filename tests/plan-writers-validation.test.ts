import { afterEach, expect, test } from 'bun:test';
import { readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { collectPlanReplaced } from '../src/plan-history.ts';
import type { Json, JsonObject } from '../src/templates.ts';
import { checkProject, planCommand, testClock } from './clock.ts';
import { obj, step } from './fixtures.ts';
import { cli, gitEnv, tempDir } from './helpers.ts';
import { read, save, fields, codes, draft, write, unchanged, retained } from './plan-writers-fixture.ts';

afterEach(() => testClock.reset());

test.each([
  ['PLAN_REPLACED_INVALID', null],
  ['PLAN_REPLACED_INVALID', [null]],
  ['PLAN_REPLACED_INVALID', [{ step: { id: 'camera', phase: 'post' }, by: '', at: 'bad' }]],
] as [string, Json][])('history shape reports %s through checkProject', (code, value) => {
  const dir = draft(); const project = read(dir); obj(project.plan).replaced = value; save(dir, project);
  expect(codes(dir)).toContain(code);
});

test.each([
  ['PLAN_REPLACED_HASH', (entry: JsonObject) => { entry.sha256 = '0'.repeat(64); }],
  ['PLAN_REPLACED_ACTION', (entry: JsonObject) => { entry.action = 'added'; }],
  ['PLAN_REPLACED_INVALID', (entry: JsonObject) => { entry.at = '2026-11-20'; }],
] as [string, (entry: JsonObject) => void][])('history validates %s through its collector and checkProject', (code, edit) => {
  const dir = draft(); write(dir, 'add', 'camera', fields);
  const project = read(dir); const entry = retained(step(project, 'camera')); edit(entry);
  const findings: import('../src/check.ts').Finding[] = [];
  collectPlanReplaced({ plan: { replaced: [entry] } }, findings);
  expect(findings.map(f => f.code)).toContain(code);
  obj(project.plan).replaced = [entry]; save(dir, project);
  expect(codes(dir)).toContain(code);
});

test('history has nondecreasing dates and unique id/at identities, while different ids may share a date', () => {
  const dir = draft(); write(dir, 'add', 'camera', fields);
  const first = retained(step(read(dir), 'camera'));
  const findings: import('../src/check.ts').Finding[] = [];
  collectPlanReplaced({ plan: { replaced: [first, first] } }, findings);
  expect(findings.map(f => f.code)).toEqual(['PLAN_REPLACED_DUPLICATE']);
  const second = retained({ ...step(read(dir), 'camera'), id: 'timing' });
  expect(collectPlanReplaced({ plan: { replaced: [first, second] } }, [])).toHaveLength(2);
  unchanged(dir, 'PLAN_STEP_INVALID', () => write(dir, 'add', 'camera', fields));
  write(dir, 'revise', 'camera', ['--bar', 'New bar.']);
  unchanged(dir, 'PLAN_REPLACED_DUPLICATE', () => write(dir, 'remove'));
});

test.each([
  ['revise', 'missing', '--by', 'agent', '--bar', 'Changed.'],
  ['add', 'camera', '--by', 'agent'],
  ['remove', 'camera', '--by', 'agent', '--bar', 'Changed.'],
  ['add', 'camera', '--by', 'agent', ...fields, '--phase', 'post'],
  ['add', 'camera', '--by', 'agent', ...fields, '--checkpoint-proposed', 'false'],
  ['revise', 'camera', '--by', 'agent', '--checkpoint-proposed=true'],
  ['checkpoint-withdraw', 'camera', '--by', 'agent'],
  ['replace', 'camera', '--by', 'agent', '--phase', 'post', '--order', '1', '--does', '<describe the step for the new pick>', '--produces', 'Result.', '--rests-on', 'camera_depth', '--bar', 'Bar.'],
  ['replace', 'camera', '--by', 'agent', '--phase', 'post', '--order', '1', '--does', 'Work.', '--produces', '<describe the output for the new pick>', '--rests-on', 'camera_depth', '--bar', 'Bar.'],
  ['replace', 'camera', '--by', 'agent', '--phase', 'post', '--order', '1', '--does', 'Work.', '--produces', 'Result.', '--rests-on', 'camera_depth', '--bar', '<acceptance bar for the new pick>'],
  ['revise', 'camera', '--by', 'agent', '--reason', '<why the revised row fits the current answer>'],
])('invalid %s command leaves bytes unchanged', (...args: string[]) => {
  const dir = draft();
  unchanged(dir, args[1] === 'missing' ? 'PLAN_STEP_INVALID' : 'PLAN_OPTION_INVALID', () => planCommand([...args, dir]));
});

test('normal CLI entry adds, revises and removes, returning JSON and named usage errors', () => {
  const dir = draft(); const env = gitEnv();
  const added = cli(['plan', 'add', 'camera', dir, '--by', 'agent', ...fields, '--json'], dir, env);
  expect(added.code).toBe(0); expect(added.stderr).toBe('');
  expect(obj(JSON.parse(added.stdout) as JsonObject).drafted_by).toBeNull();
  testClock.set('2026-11-20T00:00:01Z');
  expect(cli(['plan', 'revise', 'camera', dir, '--by', 'agent', '--bar', 'Revised through CLI.'], dir, env).code).toBe(0);
  testClock.set('2026-11-20T00:00:02Z');
  expect(cli(['plan', 'remove', 'camera', dir, '--by', 'agent'], dir, env).code).toBe(0);
  const before = readFileSync(join(dir, 'project.json'));
  const invalid = cli(['plan', 'add', 'camera', dir], dir, env);
  expect(invalid.code).toBe(2); expect(invalid.stderr).toContain('PLAN_OPTION_INVALID');
  expect(readFileSync(join(dir, 'project.json'))).toEqual(before);
  expect(cli(['--help'], dir, env).stdout).toContain('plan add|revise|remove');
});

test.each(['text', 'json'])('plan add composition advises on a pending answer with %s stdout', format => {
  const root = tempDir();
  const dir = join(root, 'project');
  const env = gitEnv({ name: 'Synthetic agent', email: 'agent@example.test' });
  expect(cli(['init', dir, '--no-install', '--owner-language', 'en'], root, env).code).toBe(0);
  const args = ['plan', 'add', 'composition', dir, '--by', 'agent', ...(format === 'json' ? ['--json'] : [])];
  const added = cli(args, root, env);
  expect(added.code).toBe(0);
  expect(added.stderr).toContain('WARN PLAN_STEP_ANSWER_PENDING: plan.steps[composition]: interview.post.items[post_composition].guide is unanswered');
  expect(added.stderr).toContain('rig-create plan revise composition --by <drafter> --reason <text>');
  const saved = read(dir);
  expect(step(saved, 'composition')).toMatchObject({ drafted_at: testClock.iso(), rests_on: ['post_composition'] });
  if (format === 'json') expect(JSON.parse(added.stdout)).toEqual(saved.plan);
  else expect(added.stdout).toBe(`plan: add composition by agent at ${testClock.iso()}\n`);
  expect(checkProject(dir).warnings.map(finding => finding.code)).not.toContain('PLAN_STEP_ANSWER_PENDING');

  const duplicate = cli(args, root, env);
  expect(duplicate.code).toBe(1);
  expect(duplicate.stderr).toContain('PLAN_STEP_INVALID:');
  expect(duplicate.stderr).not.toContain('PLAN_STEP_ANSWER_PENDING');
});

test('competing plan writes refuse byte-identically and successful writes release their lock and temporary file', () => {
  const dir = draft();
  const lock = join(dir, '.plan.lock'); writeFileSync(lock, 'An active plan writer owns this lock.');
  unchanged(dir, 'PLAN_WRITE_CONFLICT', () => write(dir, 'add', 'camera', fields));
  expect(readFileSync(lock, 'utf8')).toBe('An active plan writer owns this lock.');
  rmSync(lock);
  write(dir, 'add', 'camera', fields);
  unchanged(dir, 'STEP_BASIS_UNKNOWN', () => write(dir, 'revise', 'camera', ['--rests-on', 'unknown']));
  expect(readdirSync(dir).filter(name => name.startsWith('.plan'))).toEqual([]);
});

test('the plan writer is refused on a record whose stage check stopped early', () => {
  const dir = draft();
  const project = read(dir); project.stage = 'no-such-stage'; save(dir, project);
  expect(codes(dir)).toEqual(['STAGE_UNKNOWN']);
  unchanged(dir, 'STAGE_UNKNOWN', () => planCommand(['add', 'camera', dir, '--by', 'agent', ...fields]));
});

test.each(['1e309', 'NaN'])('#1696 revising order to %s cannot corrupt an existing step', order => {
  const dir = draft();
  write(dir, 'add', 'camera', fields);
  unchanged(dir, 'PLAN_OPTION_INVALID', () => planCommand(['revise', 'camera', dir, '--by', 'agent', '--order', order]));
});
