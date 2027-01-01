import { checkNoDuplicateKeys } from './packages-upgrade-json.ts';
import type { Json } from './templates.ts';

export const PHYSICS_PLAN_STEP = 'constraints';
export const PHYSICS_PLAN_PATH = `plan.steps[${PHYSICS_PLAN_STEP}].physics_required`;
export const PLANNED_RIG_PHYSICS_UNDECLARED = 'PLANNED_RIG_PHYSICS_UNDECLARED';
export const PLANNED_RIG_PHYSICS_MISSING = 'PLANNED_RIG_PHYSICS_MISSING';
export const PLANNED_RIG_PHYSICS_UNAVAILABLE = 'PLANNED_RIG_PHYSICS_UNAVAILABLE';

/** Only a single successful packed gate can attest a count. */
export function packedPhysicsCount(
  bytes: Buffer, successfulBuildReportGates: typeof import('./build-report.ts').successfulBuildReportGates,
): number | undefined {
  try {
    const gates = successfulBuildReportGates(bytes);
    checkNoDuplicateKeys(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
    const [gate, ...others] = gates.filter(gate => gate.atlas === 'packed');
    const stats = gate?.stats;
    if (others.length || stats === null || typeof stats !== 'object' || Array.isArray(stats)) return;
    const count = stats.physicsConstraints;
    if (typeof count === 'number' && Number.isSafeInteger(count) && count >= 0) return count;
  } catch { return undefined; }
}

export function physicsPlanFinding(
  required: Json | undefined, requireDeclaration: boolean, readCount: () => number | undefined,
): import('./check-context.ts').Finding | undefined {
  const path = PHYSICS_PLAN_PATH;
  if (requireDeclaration && typeof required !== 'boolean') {
    return { code: PLANNED_RIG_PHYSICS_UNDECLARED, path,
      message: `${path}: the completed constraints step needs an explicit boolean. Use rig-create plan revise constraints with --physics-required or --no-physics-required to match the plan.` };
  }
  if (required !== true) return;
  const count = readCount();
  if (count === undefined && requireDeclaration) {
    return { code: PLANNED_RIG_PHYSICS_UNAVAILABLE, path,
      message: `${path}: the recorded rig has no verifiable physics constraint count in its successful packed Core build report. Check and record a rig with that report.` };
  }
  if (count !== 0) return;
  return { code: PLANNED_RIG_PHYSICS_MISSING, path,
    message: `${path}: the recorded rig's packed Core build report counts zero physics constraints. Build and record the rig with physics constraints, or use rig-create plan revise constraints --no-physics-required if the plan changes.` };
}
