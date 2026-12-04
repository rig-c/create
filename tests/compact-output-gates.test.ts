import { expect, test } from 'bun:test';
import { join } from 'node:path';
import { EXAMPLE_NOW } from '../scripts/example-time.ts';
import { checkProject } from '../src/check.ts';
import { advanceStepSnapshot, derivedStepKind } from '../src/derived-plan.ts';
import { readTemplate, TEMPLATES_DIR, type JsonObject } from '../src/templates.ts';
import { arr, obj } from './fixtures.ts';

const dir = join(TEMPLATES_DIR, 'example-current');
const project = () => readTemplate('example-current/project.json');
const report = (record: JsonObject, forwardWrite = false) =>
  checkProject(dir, record, { now: EXAMPLE_NOW, readOnly: true, forwardWrite });
const row = (record: JsonObject, id: string) => obj(arr(obj(record.plan).steps).find(step => obj(step).id === id));

const gates = [
  { id: 'seethrough', kind: 'parts', target: 'rigging', code: 'PLANNED_SEETHROUGH_LAYERS_MISSING' },
  { id: 'motion', kind: 'motion', target: 'direction', code: 'PLANNED_MOTION_RENDER_MISSING' },
] as const;

test('#1423 accepted compact rows check with stored pending status or no status', () => {
  const record = project();
  const steps = arr(obj(record.plan).steps).map(obj);
  expect(steps.map(step => step.id)).toEqual(['seethrough', 'assemble', 'bones', 'meshes', 'constraints', 'motion', 'composition']);
  for (const step of steps) delete step.status;
  const statusless = report(record);
  expect(statusless).toMatchObject({ ok: true, stage: 'accepted', effective_stage: 'accepted', refusals: [], warnings: [] });
  for (const step of steps) step.status = 'pending';
  expect(report(record)).toEqual(statusless);
  expect(advanceStepSnapshot(dir, record, EXAMPLE_NOW, true)).toEqual(steps.map(({ id, phase }) => ({ id, phase, status: 'done' })));

  row(record, 'motion').status = 'unknown';
  expect(report(record).refusals).toContainEqual(expect.objectContaining({ code: 'STEP_STATUS_UNKNOWN', path: 'plan.steps[motion].status' }));
});

test.each(gates)('compact $id refuses a broken output binding before its first completed advance', ({ id, kind, target, code }) => {
  const record = project();
  const advances = arr(record.advances).map(obj);
  const crossing = advances.findIndex(move => move.stage === target);
  expect(crossing).toBeGreaterThanOrEqual(0);
  record.stage = advances[crossing]!.from_stage;
  record.advances = advances.slice(0, crossing);
  expect(derivedStepKind(record, row(record, id))).toBe(kind);
  delete row(record, id).status;
  const gate = expect.objectContaining({ code, path: `plan.steps[${id}]` });
  const intact = report(record);
  expect([...intact.refusals, ...intact.warnings]).not.toContainEqual(gate);

  const files = kind === 'parts'
    ? arr(obj(arr(record.derived).find(entry => obj(entry).path === 'inputs/layers')).members)
    : arr(obj(obj(record.current).motion).files);
  const path = kind === 'parts' ? 'layers.json' : 'outputs/motion/frames.json';
  obj(files.find(file => obj(file).path === path)).sha256 = '0'.repeat(64);
  expect(report(record).refusals).toContainEqual(gate);
});

test.each(gates)('compact $id still needs its output after a retained advance recorded it done', ({ id, kind, target, code }) => {
  const record = project();
  const crossing = obj(arr(record.advances).find(move => obj(move).stage === target));
  expect(crossing.steps_before).toContainEqual({ id, phase: 'rig', status: 'done' });
  delete obj(record.current)[kind];
  if (kind === 'parts') record.derived = [];
  expect(report(record).refusals).toContainEqual(expect.objectContaining({ code, path: `plan.steps[${id}]` }));
});

test.each(gates)('walk 3 refuses to advance compact $id claiming done without its output', ({ id, kind, target, code }) => {
  const record = project();
  const advances = arr(record.advances).map(obj);
  const crossing = advances.findIndex(move => move.stage === target);
  expect(crossing).toBeGreaterThanOrEqual(0);
  const move = advances[crossing]!;
  record.stage = move.from_stage;
  record.advances = advances.slice(0, crossing);
  delete obj(record.current)[kind];
  if (kind === 'parts') record.derived = [];
  const step = row(record, id);
  expect(derivedStepKind(record, step)).toBe(kind);
  step.status = 'done';
  expect(report(record).refusals.map(finding => finding.code)).not.toContain(code);

  // The writer snapshots the live derived status before validating the advance candidate.
  const snapshot = advanceStepSnapshot(dir, record, EXAMPLE_NOW, false);
  expect(snapshot).toContainEqual({ id, phase: 'rig', status: 'pending' });
  record.stage = target;
  record.advances.push({ ...move, at: new Date(EXAMPLE_NOW).toISOString(), steps_before: snapshot });
  const checked = report(record, true);
  expect(checked.ok).toBe(false);
  expect(checked.refusals).toContainEqual(expect.objectContaining({ code: 'PLANNED_STEP_INCOMPLETE', path: `plan.steps[${id}].status` }));
  expect(checked.refusals).toContainEqual(expect.objectContaining({ code, path: `plan.steps[${id}]` }));
});
