/** Route composition wind findings for pending sets and picks at their recorded clocks. */
import { asArray, isObject } from './review-versions.ts';
import type { PhysicsOnlyClip } from './compose-wind-values.ts';
import type { Json, JsonObject } from './templates.ts';

interface WindFinding {
  code: string;
  path: string;
  message: string;
  remedy?: string;
}

interface InvalidMotion {
  path: string;
  diagnostic: string;
}

interface WindPolicy {
  readForSet: (dir: string, project: JsonObject, set: JsonObject) => {
    clips?: readonly PhysicsOnlyClip[];
    invalidMotion?: InvalidMotion;
  } | undefined;
  enforced: (at: number) => boolean;
  optionFindings: (set: JsonObject, clips: readonly PhysicsOnlyClip[] | undefined, path: string,
    context: { dir: string; project: JsonObject; retainedPaths?: Set<string> }) => WindFinding[];
  declaration: (value: Json | undefined, clips: readonly PhysicsOnlyClip[], path: string) => WindFinding | undefined;
  unavailable: (path: string, invalidMotion?: InvalidMotion) => WindFinding;
}

interface WindContext {
  dir: string;
  project: JsonObject;
  stage: string;
  warnings: WindFinding[];
  refusals: WindFinding[];
}

function time(value: Json | undefined): number {
  return typeof value === 'string' ? Date.parse(value) : NaN;
}

export function pendingWindFindings(dir: string, project: JsonObject, set: JsonObject, path: string,
  at: number, retainedPaths: Set<string> | undefined, policy: WindPolicy): WindFinding[] {
  if (set.question !== 'post_composition') return [];
  const wind = policy.readForSet(dir, project, set);
  if (wind?.invalidMotion || (wind?.clips === undefined && policy.enforced(at))) return [policy.unavailable(path, wind?.invalidMotion)];
  return policy.optionFindings(set, wind?.clips, path, { dir, project, retainedPaths });
}

export function checkWindChoice(ctx: WindContext, itemPath: string, answer: JsonObject, set: JsonObject, policy: WindPolicy): void {
  const decision = answer.delegated === true && isObject(answer.agent_decision) ? answer.agent_decision : undefined;
  const pickEnforced = policy.enforced(time(decision?.at ?? answer.at));
  const setEnforced = policy.enforced(time(set.drafted_at));
  const legacyAccepted = ctx.stage === 'accepted' && !pickEnforced;
  const optionPath = isObject(answer.choice) && isObject(answer.choice.set) ? String(answer.choice.set.path) : itemPath;
  const wind = policy.readForSet(ctx.dir, ctx.project, set);
  if (wind?.invalidMotion || (wind && !wind.clips && (setEnforced || pickEnforced))) {
    (setEnforced || pickEnforced ? ctx.refusals : ctx.warnings).push(policy.unavailable(optionPath, wind.invalidMotion));
    return;
  }
  const clips = wind?.clips;
  if (clips === undefined) return;
  if (!legacyAccepted || setEnforced) {
    (setEnforced ? ctx.refusals : ctx.warnings).push(...policy.optionFindings(set, clips, optionPath, { dir: ctx.dir, project: ctx.project }));
  }
  const value = decision ? decision.value : answer.value;
  if (value === undefined || legacyAccepted) return;
  if (value === null && !decision
    && asArray(answer.asks).some(ask => isObject(ask) && ask.state === 'other-pending')) return;
  const path = `${itemPath}${decision ? '.agent_decision' : ''}.value`;
  const finding = policy.declaration(value, clips, path);
  if (finding) (pickEnforced ? ctx.refusals : ctx.warnings).push(finding);
}
