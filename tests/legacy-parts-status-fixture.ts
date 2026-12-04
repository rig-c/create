import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DERIVED_PLAN_SINCE, usesDerivedPlan } from '../src/derived-plan.ts';
import { derivedCommand } from '../src/prepared-inputs.ts';
import type { JsonObject } from '../src/templates.ts';
import { arr, copyLegacyCurrentExample, obj, step } from './fixtures.ts';

/** Restore the retained writer-built record to its Parts arrival in a test copy. */
export function copyLegacyPartsStatusFixture(dir: string): void {
  copyLegacyCurrentExample(dir);
  const file = join(dir, 'project.json');
  const project = JSON.parse(readFileSync(file, 'utf8')) as JsonObject;
  const advances = arr(project.advances).map(obj);
  const arrivalIndex = advances.findIndex(move => move.stage === 'parts');
  const arrival = advances[arrivalIndex];
  const at = Date.parse(String(arrival?.at));
  if (!arrival || !(at < Date.parse(DERIVED_PLAN_SINCE)) || usesDerivedPlan(project)) {
    throw new Error('expected a retained Parts arrival before derived plan status');
  }

  const byArrival = (entry: JsonObject) => Date.parse(String(entry.at)) <= at;
  project.stage = 'parts';
  project.advances = advances.slice(0, arrivalIndex + 1);
  project.signoffs = arr(project.signoffs).map(obj).filter(byArrival);
  project.current = { parts: obj(obj(project.current).parts) };
  const interview = obj(project.interview);
  delete interview.rigging_context;
  interview.step_plans = arr(interview.step_plans).map(obj).filter(byArrival);
  for (const item of arr(obj(interview.post).items).map(obj)) item.guide = null;
  for (const item of arr(interview.waypoints).map(obj)) {
    if (item.id === 'turn' || item.id === 'meshes') item.guide = null;
  }

  obj(project.plan).steps = arr(arrival.steps_before).map(raw => {
    const snapshot = obj(raw);
    const row = step(project, String(snapshot.id));
    return { ...row, status: snapshot.status!, status_history: arr(row.status_history).map(obj).filter(byArrival) };
  });
  writeFileSync(file, `${JSON.stringify(project, null, 2)}\n`);
  const layers = derivedCommand(['add', dir, '--source', 'inputs/painting.png', '--file', 'inputs/layers'], at + 1);
  if (layers.exit !== 0) throw new Error('expected the stored Parts fixture to bind its retained Layers');
}
