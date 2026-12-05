import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';

import { asArray, isObject, type Finding } from './check.ts';
import { PHYSICS_PLAN_PATH, PHYSICS_PLAN_STEP } from './current.ts';
import { stepPlanProposalHash } from './motion-plan.ts';
import { shellWord } from './shell-word.ts';
import { currentStepPlan, STEP_PLAN_SCHEMA } from './stages.ts';
import { sorted } from './step-hash.ts';
import { feedbackFinding } from './step-plans.ts';
import type { Json, JsonObject } from './templates.ts';

export const STEP_PLAN_PHYSICS_REQUIRED_INVALID = 'STEP_PLAN_PHYSICS_REQUIRED_INVALID';
export const STEP_PLAN_PHYSICS_FEEDBACK_UNTYPED = 'STEP_PLAN_PHYSICS_FEEDBACK_UNTYPED';
export const STEP_PLAN_PHYSICS_FEEDBACK_INVALID = 'STEP_PLAN_PHYSICS_FEEDBACK_INVALID';
export const PLAN_PHYSICS_FEEDBACK_REQUIRED = 'PLAN_PHYSICS_FEEDBACK_REQUIRED';
export const PLAN_PHYSICS_FEEDBACK_UNRECORDED = 'PLAN_PHYSICS_FEEDBACK_UNRECORDED';
export const PLAN_PHYSICS_DECLARATION_MISMATCH = 'PLAN_PHYSICS_DECLARATION_MISMATCH';
export const PLAN_PHYSICS_BINDING_INVALID = 'PLAN_PHYSICS_BINDING_INVALID';

const ROW_BINDING = `plan.steps[${PHYSICS_PLAN_STEP}].physics_plan`;
const PLAN_BINDING = 'plan.rig_physics_declaration';
export const physicsFlag = (required: boolean): string => required ? '--physics-required' : '--no-physics-required';

export function physicsProposalCommand(dir: string, required: boolean): string {
  return `rig-create plan propose rigging ${shellWord(dir)} --file '<rigging-plan.md>' --by agent ${physicsFlag(required)}`;
}

export function physicsFeedbackCommand(dir: string, locator: string): string {
  return `rig-create plan feedback rigging ${shellWord(dir)} --proposal ${locator} --owner-chat '<words file>' --by '<owner>' --said-at '<ISO date>' --relayed-by '<operator>'`;
}

export function physicsRowCommand(dir: string, required: boolean): string {
  return `rig-create plan revise constraints ${shellWord(dir)} --by agent ${physicsFlag(required)}`;
}

const rowDeclaration = (row: JsonObject | undefined): boolean | undefined =>
  typeof row?.physics_required === 'boolean' ? row.physics_required : undefined;

type TypedProposal = { index: number; sha256: string; required: boolean; entry: JsonObject };
type FeedbackReference = { index: number; sha256: string };
type ConfirmedProposal = { proposal: TypedProposal; feedback: FeedbackReference };

function planEntries(project: JsonObject): Json[] {
  return isObject(project.interview) ? asArray(project.interview.step_plans) : [];
}

export function hasRigPhysicsIntent(project: JsonObject): boolean {
  return planEntries(project).some(entry => isObject(entry) && entry.schema === STEP_PLAN_SCHEMA
    && entry.step === 'rigging' && typeof entry.physics_required === 'boolean')
    || (isObject(project.plan) && asArray(project.plan.steps).some(row =>
      isObject(row) && row.id === PHYSICS_PLAN_STEP && row.phase === 'rig' && rowDeclaration(row) !== undefined));
}

function proposalAt(plans: Json[], index: number): TypedProposal | undefined {
  const entry = plans[index];
  if (!isObject(entry) || entry.schema !== STEP_PLAN_SCHEMA || entry.step !== 'rigging' || typeof entry.physics_required !== 'boolean') return;
  return { index, sha256: stepPlanProposalHash(entry), required: entry.physics_required, entry };
}

const proposalRef = ({ index, sha256 }: TypedProposal): JsonObject => ({ index, sha256 });
const feedbackDigest = (entry: JsonObject): string => createHash('sha256').update(JSON.stringify(sorted(entry))).digest('hex');
export const physicsPlanLocator = ({ index, sha256 }: TypedProposal): string => `${index}:${sha256}`;

function matchingFeedback(proposal: TypedProposal, index: number): FeedbackReference | undefined {
  const entry = asArray(proposal.entry.feedback)[index];
  if (!isObject(entry) || entry.physics_plan_sha256 !== proposal.sha256
    || feedbackFinding(entry, `interview.step_plans[${proposal.index}].feedback[${index}]`) !== undefined
    || !(Date.parse(String(entry.said_at)) >= Date.parse(String(proposal.entry.at)))
    || !(Date.parse(String(entry.said_at)) <= Date.parse(String(entry.at)))) return;
  return { index, sha256: feedbackDigest(entry) };
}

export function rigPhysicsPolicy(project: JsonObject): {
  current?: TypedProposal; confirmed?: ConfirmedProposal; hasFeedback: boolean;
} {
  const plans = planEntries(project);
  const current = proposalAt(plans, plans.indexOf(currentStepPlan(project, 'rigging') ?? null));
  let confirmed: ConfirmedProposal | undefined;
  const plan = isObject(project.plan) ? project.plan : {};
  const retained = [plan.rig_physics_declaration, ...asArray(plan.steps).filter(isObject)
    .filter(row => row.id === PHYSICS_PLAN_STEP && row.phase === 'rig').map(row => row.physics_plan)]
    .filter(isObject).filter(binding => Object.hasOwn(binding, 'feedback'));
  // A lost feedback entry cannot turn an already feedback-bound declaration
  // back into an initial no-feedback row, even if this is the only receipt left.
  let hasFeedback = retained.length > 0;
  for (const [i, entry] of plans.entries()) {
    if (!isObject(entry) || entry.schema !== STEP_PLAN_SCHEMA || entry.step !== 'rigging') continue;
    const feedback = asArray(entry.feedback);
    if (feedback.length === 0) continue;
    hasFeedback = true;
    const proposal = proposalAt(plans, i);
    if (!proposal) continue;
    for (const index of feedback.keys()) {
      const ref = matchingFeedback(proposal, index);
      if (ref) confirmed = { proposal, feedback: ref };
    }
  }
  if (confirmed && retained.some(binding => isObject(binding.proposal) && typeof binding.proposal.index === 'number'
    && binding.proposal.index > confirmed!.proposal.index)) confirmed = undefined;
  return { current, confirmed, hasFeedback };
}

function writeBinding(plan: JsonObject, row: JsonObject, proposal: TypedProposal, feedback?: FeedbackReference): void {
  const ref = { proposal: proposalRef(proposal), ...(feedback ? { feedback } : {}) };
  row.physics_plan = ref;
  plan.rig_physics_declaration = ref;
}

/** A new relay can cover a matching declaration authored earlier without feedback. */
export function attachRigPhysicsFeedbackToDeclaration(project: JsonObject, target: JsonObject): void {
  if (!isObject(project.plan)) return;
  const { confirmed } = rigPhysicsPolicy(project);
  if (!confirmed || confirmed.proposal.entry !== target) return;
  const row = asArray(project.plan.steps).filter(isObject).find(step => step.id === PHYSICS_PLAN_STEP && step.phase === 'rig');
  if (row && row.physics_required === confirmed.proposal.required) writeBinding(project.plan, row, confirmed.proposal, confirmed.feedback);
}

type PhysicsPolicy = ReturnType<typeof rigPhysicsPolicy>;
export function physicsChoices(policy: PhysicsPolicy, flags = [true, false]): boolean[] {
  if (!policy.current) return policy.hasFeedback ? [] : flags;
  return flags.filter(required => required === policy.current?.required);
}

export function stepPlanPhysicsFeedbackFinding(dir: string, entry: JsonObject, feedback: JsonObject, path: string): Finding | undefined {
  if (feedback.physics_plan_sha256 === undefined && (entry.step !== 'rigging' || typeof entry.physics_required !== 'boolean')) return;
  if (entry.step === 'rigging' && typeof entry.physics_required === 'boolean'
    && feedback.physics_plan_sha256 === stepPlanProposalHash(entry)
    && Date.parse(String(feedback.said_at)) >= Date.parse(String(entry.at))) return;
  const field = `${path}.physics_plan_sha256`;
  return { code: STEP_PLAN_PHYSICS_FEEDBACK_INVALID, path: field,
    message: `${field}: feedback must bind the exact typed rigging proposal shown to the owner and cannot predate it. Restore the intact proposal and feedback from the retained record. To relay new words, use ${physicsFeedbackCommand(dir, "'<index>:<sha256>'")} against the proposal they answer.` };
}

/** The retained plan receipt makes deletion of the live declaration or its row binding observable. */
export function rigPhysicsDeclarationFindings(dir: string, project: JsonObject, refusals: Finding[], warnings?: Finding[]): void {
  if (!isObject(project.plan)) return;
  const plan = project.plan;
  const row = asArray(plan.steps).filter(isObject).find(step => step.id === PHYSICS_PLAN_STEP && step.phase === 'rig');
  const required = rowDeclaration(row);
  const receipt = plan.rig_physics_declaration;
  const rowRef = row?.physics_plan;
  if (receipt !== undefined || rowRef !== undefined) {
    const proposal = isObject(receipt) && isObject(receipt.proposal) && typeof receipt.proposal.index === 'number'
      ? proposalAt(planEntries(project), receipt.proposal.index) : undefined;
    const feedback = proposal && isObject(receipt) && isObject(receipt.feedback) && typeof receipt.feedback.index === 'number'
      ? matchingFeedback(proposal, receipt.feedback.index) : undefined;
    const expected = proposal && { proposal: proposalRef(proposal), ...(feedback ? { feedback } : {}) };
    const intact = expected !== undefined && isDeepStrictEqual(receipt, expected);
    const field = !intact ? PLAN_BINDING : rowRef === undefined || !isDeepStrictEqual(rowRef, receipt) ? ROW_BINDING : PHYSICS_PLAN_PATH;
    if (!intact || !isDeepStrictEqual(rowRef, receipt) || required !== proposal?.required) {
      refusals.push({ code: PLAN_PHYSICS_BINDING_INVALID, path: field,
        message: `${field}: the constraints declaration, its binding and its retained proposal or feedback no longer agree. Restore the intact record, or run rig-create next ${shellWord(dir)} to re-author the row against the matching proposal and actual owner feedback, if required.` });
    }
  }
  const { current, confirmed, hasFeedback } = rigPhysicsPolicy(project);
  const currentFeedback = current && confirmed?.proposal.index === current.index ? confirmed : undefined;
  if (row && currentFeedback && required !== currentFeedback.proposal.required) {
    refusals.push({ code: PLAN_PHYSICS_DECLARATION_MISMATCH, path: PHYSICS_PLAN_PATH,
      message: `${PHYSICS_PLAN_PATH}: the current declaration does not match the latest typed rigging proposal with bound owner feedback; run ${physicsRowCommand(dir, currentFeedback.proposal.required)} to match it.` });
  } else if (row && currentFeedback && receipt === undefined && rowRef === undefined) {
    refusals.push({ code: PLAN_PHYSICS_BINDING_INVALID, path: ROW_BINDING,
      message: `${ROW_BINDING}: a declaration covered by typed feedback must retain its proposal and feedback binding; run ${physicsRowCommand(dir, currentFeedback.proposal.required)} to bind the row.` });
  } else if (current && hasFeedback && !currentFeedback && isObject(receipt) && isObject(receipt.proposal)
    && receipt.proposal.index === current.index && receipt.feedback === undefined) {
    warnings?.push({ code: PLAN_PHYSICS_FEEDBACK_UNRECORDED, path: PLAN_BINDING,
      message: `${PLAN_BINDING}: the current declaration binds the new proposal. Earlier feedback stays on the plan it answered. Continue the work; if the owner replies to the new plan, relay their actual words with ${physicsFeedbackCommand(dir, physicsPlanLocator(current))}.` });
  }
}

/** Guard the transition as well as the final shape: legacy feedback cannot authorize a new declaration. */
export function applyRigPhysicsDeclaration(
  dir: string, project: JsonObject, plan: JsonObject, previous: JsonObject | undefined, updated: JsonObject | undefined,
): Finding | undefined {
  const before = rowDeclaration(previous);
  const after = rowDeclaration(updated);
  const { current, confirmed, hasFeedback } = rigPhysicsPolicy(project);
  if (hasFeedback && !confirmed) {
    const existing: Finding[] = [];
    rigPhysicsDeclarationFindings(dir, project, existing);
    const broken = existing.find(finding => finding.code === PLAN_PHYSICS_BINDING_INVALID);
    if (broken) return broken;
  }
  // If a later draft exists, an unchanged row may still need its existing binding repaired.
  const bindingFindings: Finding[] = [];
  if (confirmed && before === confirmed.proposal.required && after === before && current?.index !== confirmed.proposal.index) {
    rigPhysicsDeclarationFindings(dir, project, bindingFindings);
  }
  const restoreConfirmed = confirmed !== undefined && after === confirmed.proposal.required
    && bindingFindings.some(finding => finding.code === PLAN_PHYSICS_BINDING_INVALID);
  const target = restoreConfirmed ? confirmed.proposal : current;
  const covered = target !== undefined && confirmed?.proposal.index === target.index;
  if (before !== after) {
    if (after === undefined && hasFeedback) {
      return { code: PLAN_PHYSICS_FEEDBACK_REQUIRED, path: PHYSICS_PLAN_PATH,
        message: `${PHYSICS_PLAN_PATH}: removing this declaration would drop a value covered by rigging plan feedback. Retain the row with ${physicsRowCommand(dir, before!)}. To change the value, propose a typed revision, tell the owner the plan once, and revise the row to match.` };
    }
    if (after !== undefined && hasFeedback && !target) {
      const row = updated && previous ? physicsRowCommand(dir, after)
        : `rig-create plan add constraints ${shellWord(dir)} --by agent ${physicsFlag(after)}`;
      return { code: PLAN_PHYSICS_FEEDBACK_REQUIRED, path: PHYSICS_PLAN_PATH,
        message: `${PHYSICS_PLAN_PATH}: earlier feedback did not bind a typed physics proposal. Run ${physicsProposalCommand(dir, after)}, tell the owner the new plan once, then run ${row}. Relay the owner's words only if they reply.` };
    }
    if (after !== undefined && target && target.required !== after) {
      return { code: PLAN_PHYSICS_DECLARATION_MISMATCH, path: PHYSICS_PLAN_PATH,
        message: `${PHYSICS_PLAN_PATH}: the requested declaration disagrees with the typed rigging proposal. Run ${physicsRowCommand(dir, target.required)} on an existing row, or rig-create plan add constraints ${shellWord(dir)} --by agent ${physicsFlag(target.required)} if the row is absent. To change the plan, run ${physicsProposalCommand(dir, after)} and tell the owner the revised plan once before updating the row.` };
    }
  }
  if (after === undefined) {
    if (before !== undefined && !hasFeedback) delete plan.rig_physics_declaration;
    return;
  }
  if (updated && target?.required === after) {
    writeBinding(plan, updated, target, covered ? confirmed?.feedback : undefined);
  } else if (updated && previous?.physics_plan !== undefined) {
    updated.physics_plan = previous.physics_plan;
  }
}
