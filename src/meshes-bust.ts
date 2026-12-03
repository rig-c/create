/**
 * The bust at `meshes` (docs/CRAFT.md M2, docs/CHECKS.md § The bust at meshes):
 * the bust is meshed with its own regions by default, and the interview asks
 * only whether to leave it out. The `x_deform` value records that as
 * `bust: "default"` or `bust: { "excluded": true, "reason": "<non-empty>" }`;
 * an absent `bust` is the default. An exclusion without a reason is refused,
 * since the agent passes it to parts as the opt-out (rig-c/parts#986) and a
 * reason nobody wrote cannot be reviewed.
 *
 * Read on the `meshes` guide's value, the agent's decision on a delegation, and
 * every `additions[].value`, since a later sentence can carry the exclusion.
 * A value that is not an object is not read: free-text values predate this shape.
 */
import { asArray, isObject, itemFor, type Ctx, type Finding } from './check.ts';
import { refuse } from './refusal.ts';
import { INTERVIEW_DECISION_VALUE_SINCE } from './rig-version.ts';
import { STEP_PLAN_SOURCE } from './stages.ts';
import type { Json, JsonObject } from './templates.ts';

/** The waypoint whose guide carries the `x_deform` value. */
export const MESHES_WAYPOINT = 'meshes';

/** The one value of `bust` that is not an exclusion. */
export const BUST_DEFAULT = 'default';

/** Keys that Create's code actually reads from a `meshes` value (`checkMeshesBust`). */
export const MESHES_READ_KEYS = ['bust'] as const;

function valuesOf(ctx: Ctx): { value: Json | undefined; path: string }[] {
  const item = itemFor(ctx, MESHES_WAYPOINT);
  if (item === undefined) return [];
  const s = item.state;
  const out: { value: Json | undefined; path: string }[] = [];
  if (s.state === 'user') out.push({ value: s.answer.value, path: `${item.path}.value` });
  else if (s.state !== 'delegated') return [];
  // A user sentence that left part open carries the agent's choice beside it
  // (docs/INTERVIEW.md), so the decision is read on both states.
  if (isObject(s.answer.agent_decision)) {
    out.push({ value: s.answer.agent_decision.value, path: `${item.path}.agent_decision.value` });
  }
  asArray(s.answer.additions).forEach((add, i) => {
    if (isObject(add)) out.push({ value: add.value, path: `${item.path}.additions[${i}].value` });
  });
  return out;
}

/** Findings for a step-plan (`--value-file`) `meshes` answer whose value is not an object or carries unread keys. */
export function meshesStepPlanKeyFindings(answer: JsonObject, itemPath: string): { finding: Finding; at: Json | undefined }[] {
  if (answer.source !== STEP_PLAN_SOURCE && !isObject(answer.step_plan)) return [];
  const candidates: { value: Json | undefined; path: string; at: Json | undefined }[] = [];
  if ('value' in answer) candidates.push({ value: answer.value, path: `${itemPath}.value`, at: answer.at });
  if (isObject(answer.agent_decision) && 'value' in answer.agent_decision) {
    candidates.push({ value: answer.agent_decision.value, path: `${itemPath}.agent_decision.value`, at: answer.agent_decision.at ?? answer.at });
  }
  asArray(answer.additions).forEach((add, i) => {
    if (isObject(add) && 'value' in add) candidates.push({ value: add.value, path: `${itemPath}.additions[${i}].value`, at: 'at' in add ? add.at : answer.at });
  });
  const readKeys = MESHES_READ_KEYS.join(', ');
  const findings: { finding: Finding; at: Json | undefined }[] = [];
  for (const { value, path, at } of candidates) {
    if (!isObject(value)) {
      findings.push({
        at,
        finding: {
          code: 'MESHES_KEY_UNKNOWN',
          path,
          message: `${path}: meshes value must be an object (got ${JSON.stringify(value ?? null)}); read keys: ${readKeys} (record {} for the default bust, or { "bust": "${BUST_DEFAULT}" | { "excluded": true, "reason": "…" } })`,
        },
      });
      continue;
    }
    const unknown = Object.keys(value).filter(key => !(MESHES_READ_KEYS as readonly string[]).includes(key));
    if (unknown.length === 0) continue;
    findings.push({
      at,
      finding: {
        code: 'MESHES_KEY_UNKNOWN',
        path,
        message: `${path}: unknown key ${unknown.map(key => JSON.stringify(key)).join(', ')} in meshes value; read keys: ${readKeys} (record {} for the default bust, or { "bust": "${BUST_DEFAULT}" | { "excluded": true, "reason": "…" } })`,
      },
    });
  }
  return findings;
}

/** Writers refuse a non-object or unknown-key step-plan `meshes` value before writing, whatever the clock. */
export function assertStepPlanMeshesValue(itemId: string, answer: JsonObject, itemPath: string): void {
  if (itemId !== MESHES_WAYPOINT) return;
  const first = meshesStepPlanKeyFindings(answer, itemPath)[0];
  if (first) refuse(first.finding.code, first.finding.message);
}

/** Refuses a `bust` that is neither the default nor an exclusion with a non-empty reason, and unknown keys on step-plan `meshes` values. */
export function checkMeshesBust(ctx: Ctx): void {
  const item = itemFor(ctx, MESHES_WAYPOINT);
  const answer = item === undefined ? null
    : item.state.state === 'user' || item.state.state === 'delegated' ? item.state.answer
    : isObject(item.raw) ? item.raw : null;
  if (item !== undefined && answer !== null) {
    for (const { finding, at } of meshesStepPlanKeyFindings(answer, item.path)) {
      const time = typeof at === 'string' ? Date.parse(at) : NaN;
      if (Number.isFinite(time) && time < Date.parse(INTERVIEW_DECISION_VALUE_SINCE)) {
        ctx.warnings.push({ ...finding, message: `${finding.message}; record dated ${String(at)} predates ${INTERVIEW_DECISION_VALUE_SINCE}, so preserve it and record a valid meshes value with the next decision` });
      } else ctx.refusals.push(finding);
    }
  }
  for (const { value, path } of valuesOf(ctx)) {
    if (!isObject(value) || !('bust' in value)) continue;
    const bust = value.bust;
    const at = `${path}.bust`;
    if (bust === BUST_DEFAULT) continue;
    if (isObject(bust) && bust.excluded === true) {
      if (typeof bust.reason === 'string' && bust.reason.trim() !== '') continue;
      ctx.refusals.push({
        code: 'BUST_EXCLUSION_UNREASONED',
        path: at,
        message: `${at}: the bust is excluded with no reason; write the user's reason (a rigid breastplate, say) in \`reason\`, or record the default ("${BUST_DEFAULT}")`,
      });
      continue;
    }
    ctx.refusals.push({
      code: 'BUST_VALUE_UNKNOWN',
      path: at,
      message: `${at}: ${JSON.stringify(bust ?? null)} is neither "${BUST_DEFAULT}" nor { "excluded": true, "reason": "…" }`,
    });
  }
}
