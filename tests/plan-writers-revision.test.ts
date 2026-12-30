import { afterEach, expect, test } from 'bun:test';
import { EXAMPLE_NOW } from '../scripts/example-time.ts';
import { STAGE_ORDER_SPEC } from '../src/stages.ts';
import { checkProject, planCommand, testClock } from './clock.ts';
import { arr, fixture, obj, step } from './fixtures.ts';
import { read, save, fields, codes, draft, write, unchanged, reopen, retained, isHashFor } from './plan-writers-fixture.ts';

afterEach(() => testClock.reset());

test('add, partial revise and remove preserve previous full steps, hashes and write order', () => {
  const dir = draft();
  const baseline = checkProject(dir).refusals;
  write(dir, 'add', 'camera', fields);
  const first = read(dir);
  expect(obj(first.plan)).toMatchObject({ drafted_by: null, drafted_at: null });
  expect(obj(first.plan).replaced).toBeUndefined();
  expect(step(first, 'camera')).toMatchObject({ phase: 'post', order: 1, rests_on: ['bones'], status: 'pending' });
  expect(step(first, 'camera').checkpoint_proposed).toBeUndefined();
  expect(step(first, 'camera').checkpoint).toBeUndefined();
  step(first, 'camera').checkpoint_proposed = false;
  step(first, 'camera').checkpoint = null;
  step(first, 'camera')['x-note'] = { text: 'Retain the whole definition.', values: [1, 2] };
  save(dir, first);
  testClock.set('2026-11-20T00:00:01Z');
  write(dir, 'revise', 'camera', ['--does', 'Use the revised framing.']);
  const second = read(dir);
  expect(obj(arr(obj(second.plan).replaced)[0])).toEqual({
    ...retained(step(first, 'camera'), '2026-11-20T00:00:01.000Z'), reason: 'Revise the authored step fields.',
  });
  expect(step(second, 'camera')['x-note']).toEqual(step(first, 'camera')['x-note']);
  expect(step(second, 'camera').checkpoint).toBeNull();
  expect(step(second, 'camera').checkpoint_proposed).toBe(false);
  testClock.set('2026-11-20T00:00:02Z');
  write(dir, 'remove');
  const third = read(dir);
  expect(obj(third.plan).steps).toEqual([]);
  expect(arr(obj(third.plan).replaced)).toEqual([
    ...arr(obj(second.plan).replaced), { ...retained(step(second, 'camera'), '2026-11-20T00:00:02.000Z'), action: 'removed' },
  ]);
  expect(obj(third.plan)).toMatchObject({ drafted_by: null, drafted_at: null });
  expect(checkProject(dir).refusals).toEqual(baseline);
});

test('a second revision appends under the same id, then a clock reversal is refused byte-identically', () => {
  const dir = draft(); write(dir, 'add', 'camera', fields);
  write(dir, 'revise', 'camera', ['--bar', 'First revised bar.']);
  testClock.set('2026-11-20T00:00:01Z');
  write(dir, 'revise', 'camera', ['--bar', 'Second revised bar.']);
  expect(arr(obj(read(dir).plan).replaced).map(entry => obj(obj(entry).step).id)).toEqual(['camera', 'camera']);
  testClock.set('2026-11-19T00:00:00Z');
  unchanged(dir, 'PLAN_REPLACED_ORDER', () => write(dir, 'remove'));
});

test('pre-existing refusals remain allowed, but a new code/path pair is refused without a write', () => {
  const dir = draft();
  expect(checkProject(dir).refusals.length).toBeGreaterThan(0);
  unchanged(dir, 'STEP_BASIS_UNKNOWN', () => write(dir, 'add', 'camera', fields.map(value => value === 'bones' ? 'unknown' : value)));
  write(dir, 'add', 'camera', fields);
  unchanged(dir, 'PLAN_OPTION_INVALID', () => {
    planCommand(['revise', 'camera', dir, '--by', 'agent', '--rests-on', '']);
  });
});

test('the refusal delta counts duplicate findings at the same code and path', () => {
  const dir = draft(); write(dir, 'add', 'camera', fields);
  const project = read(dir); step(project, 'camera').rests_on = ['unknown']; save(dir, project);
  expect(checkProject(dir).refusals.filter(f => f.code === 'STEP_BASIS_UNKNOWN' && f.path === 'plan.steps[camera]')).toHaveLength(1);
  unchanged(dir, 'STEP_BASIS_UNKNOWN', () => write(dir, 'revise', 'camera', ['--rests-on', 'unknown,other-unknown']));
});

test('#981 a live signed revise records, including legacy approvals without hashes; removal meets the structural waypoint rule', () => {
  testClock.set('2026-11-20T00:00:00Z');
  const dir = fixture(project => {
    step(project, 'bones').status = 'pending';
    for (const signature of arr(project.signoffs)) delete obj(signature).step_hashes;
  });
  write(dir, 'revise', 'bones', ['--bar', 'Revised bar.']);
  expect(obj(arr(obj(read(dir).plan).replaced).at(-1)).action).toBe('revised');
  testClock.set('2026-11-20T00:00:01Z');
  unchanged(dir, 'STEP_MISSING_FOR_WAYPOINT', () => write(dir, 'remove', 'bones'));
});

test('the exact reopen cutoff releases a pending signed step and retained hashes still resolve', () => {
  testClock.set('2026-11-20T00:00:00Z');
  const dir = fixture(project => { step(project, 'bones').status = 'pending'; });
  reopen(dir);
  const before = read(dir);
  write(dir, 'revise', 'bones', ['--bar', 'A new measurable rig bar.']);
  const next = read(dir);
  expect(obj(arr(obj(next.plan).replaced)[0]).step).toEqual(step(before, 'bones'));
  expect(next.signoffs).toEqual(before.signoffs);
  expect(codes(dir)).toEqual([]);
  const historical = arr(next.signoffs).find(signature => isHashFor(signature, 'bones'))!;
  obj(obj(historical).step_hashes).bones = '0'.repeat(64);
  save(dir, next);
  expect(codes(dir)).toContain('PLAN_REPLACED_SIGNOFF');
});

test('#981 a currently done step can be revised and the history retains its status', () => {
  const dir = draft(); write(dir, 'add', 'camera', fields);
  const project = read(dir); step(project, 'camera').status = 'done'; save(dir, project);
  write(dir, 'revise', 'camera', ['--bar', 'Changed.']);
  expect(obj(obj(arr(obj(read(dir).plan).replaced)[0]).step).status).toBe('done');
});

test.each(['legacy-example-project.json', 'example-numbered/example-project.json'])('post re-plan after post-interview reopen preserves both plan dates in %s', template => {
  testClock.set(EXAMPLE_NOW);
  const dir = fixture(project => {
    step(project, 'camera').status = 'pending';
    step(project, 'camera').status_history = [];
    if (obj(project.plan).rigging_drafted_at === undefined) obj(project.plan).rigging_drafted_at = obj(project.plan).drafted_at;
  }, template);
  reopen(dir, 'post-interview');
  const expected = read(dir);
  const plan = obj(expected.plan);
  const camera = step(expected, 'camera');
  const at = testClock.iso();
  const bar = 'Changed.';
  plan.replaced = [...(plan.replaced === undefined ? [] : arr(plan.replaced)),
    { ...retained(camera, at), reason: 'Revise the authored step fields.' }];
  Object.assign(camera, { bar, drafted_at: at });
  const baseline = checkProject(dir).refusals;
  write(dir, 'revise', 'camera', ['--bar', bar]);
  expect(read(dir)).toEqual(expected);
  expect(checkProject(dir).refusals).toEqual(baseline);
  expect(baseline).toEqual([]);
});

test.each([
  { newOrder: false, id: 'bones', phase: 'rig', ownership: 'parts' },
  { newOrder: true, id: 'assemble', phase: 'rig', ownership: 'parts' },
  { newOrder: true, id: 'bones', phase: 'rig', ownership: 'rigging' },
  { newOrder: true, id: 'camera', phase: 'post', ownership: 'post' },
])('add, revise and remove date their $ownership owner for $id', ({ newOrder, id, phase, ownership }) => {
  const dir = draft(); const project = read(dir);
  const partsDate = '2026-11-10T00:00:00.000Z';
  const riggingDate = '2026-11-11T00:00:00.000Z';
  Object.assign(obj(project.plan), { drafted_by: 'earlier drafter', drafted_at: partsDate, rigging_drafted_at: riggingDate });
  if (newOrder) obj(project.interview).order = { spec: STAGE_ORDER_SPEC, adopted_at: partsDate };
  save(dir, project);
  const actions = ['add', 'revise', 'remove'];
  for (const [index, action] of actions.entries()) {
    const at = `2026-11-20T00:00:0${index}.000Z`;
    testClock.set(at);
    write(dir, action, id, action === 'add' ? fields.map(value => value === 'post' ? phase : value)
      : action === 'revise' ? ['--bar', 'Revised owner bar.'] : []);
    expect(obj(read(dir).plan)).toMatchObject({
      drafted_by: ownership === 'parts' ? 'agent' : 'earlier drafter',
      drafted_at: ownership === 'parts' ? at : partsDate,
      rigging_drafted_at: ownership === 'rigging' ? at : riggingDate,
    });
    expect(obj(read(dir).plan).rigging_drafted_by).toBeUndefined();
    expect(obj(read(dir).plan).post_drafted_at).toBeUndefined();
  }
});

test.each([
  { newOrder: true, id: 'assemble', from: 'rig', to: 'post', parts: true, rigging: false },
  { newOrder: true, id: 'assemble', from: 'post', to: 'rig', parts: true, rigging: false },
  { newOrder: true, id: 'bones', from: 'rig', to: 'post', parts: false, rigging: true },
  { newOrder: true, id: 'bones', from: 'post', to: 'rig', parts: false, rigging: true },
  { newOrder: false, id: 'bones', from: 'rig', to: 'post', parts: true, rigging: false },
  { newOrder: false, id: 'bones', from: 'post', to: 'rig', parts: true, rigging: false },
])('phase revision from $from to $to dates both ownerships for $id', ({ newOrder, id, from, to, parts, rigging }) => {
  const dir = draft(); const project = read(dir);
  if (newOrder) obj(project.interview).order = { spec: STAGE_ORDER_SPEC, adopted_at: '2026-11-10T00:00:00Z' };
  save(dir, project);
  write(dir, 'add', id, fields.map(value => value === 'post' ? from : value));
  const before = obj(read(dir).plan);
  const at = '2026-11-20T00:00:01.000Z'; testClock.set(at);
  write(dir, 'revise', id, ['--phase', to]);
  const after = obj(read(dir).plan);
  expect(after.drafted_at).toEqual(parts ? at : before.drafted_at);
  expect(after.drafted_by).toEqual(parts ? 'agent' : before.drafted_by);
  expect(after.rigging_drafted_at).toEqual(rigging ? at : before.rigging_drafted_at);
  expect(after.rigging_drafted_by).toBeUndefined();
  expect(after.post_drafted_at).toBeUndefined();
});

test('#981 done work can be removed with checkpoint history and added again under its id', () => {
  testClock.set('2026-11-20T00:00:00Z');
  const dir = fixture();
  reopen(dir);
  const before = read(dir);
  write(dir, 'remove', 'camera');
  const next = read(dir);
  expect(obj(arr(obj(next.plan).replaced)[0]).step).toEqual(step(before, 'camera'));
  expect(codes(dir)).toEqual([]);
  write(dir, 'add', 'camera', fields);
  expect(step(read(dir), 'camera').status).toBe('pending');
});
