import { asArray, checkProject, isObject } from './check.ts';
import { derivedStepKind } from './derived-plan.ts';
import { producerBarFinding } from './plan-bar-amendments.ts';
import { currentShapeFindings } from './current.ts';
import { refuse } from './refusal.ts';
import { baselineOf, newFindings } from './refusal-baseline.ts';
import { type JsonObject } from './templates.ts';
import { type RecordableKind } from './record-inputs.ts';

export function requireProducerBarsForOutput(dir: string, candidate: JsonObject, kind: RecordableKind, now: number): void {
  const steps = asArray(isObject(candidate.plan) ? candidate.plan.steps : undefined).filter(isObject);
  for (const step of steps) {
    // A motion bar consumes the rig's reading when motion is recorded.
    if (derivedStepKind(candidate, step) !== kind) continue;
    const policy = producerBarFinding(dir, candidate, step, now);
    if (policy) refuse(policy.code, policy.message);
  }
}

export function validateCandidate(dir: string, project: JsonObject, kind: RecordableKind, node: JsonObject, now: number): JsonObject {
  const current = isObject(project.current) ? project.current : {};
  const candidate: JsonObject = { ...project, current: { ...current, [kind]: node } };
  const shape = currentShapeFindings(kind, node, candidate)[0];
  if (shape) refuse(shape.code, shape.message);
  requireProducerBarsForOutput(dir, candidate, kind, now);
  const baseline = baselineOf(checkProject(dir, undefined, { now }));
  const [fresh, ...more] = newFindings(baseline, checkProject(dir, candidate, { now }).refusals);
  if (fresh) refuse(fresh.code, [fresh.message, ...more.map(f => `${f.code}: ${f.message}`)].join('\n  '));
  return candidate;
}
