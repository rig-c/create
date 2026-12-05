import { isAbsolute, sep } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { asArray, isObject, type CheckReport, type Finding } from './check.ts';
import { readFileSync } from './check-reads.ts';
import { literalFile, sha256 } from './choices.ts';
import { currentDirectionRun, currentPartsRun, currentRigRun, readBoundFileBytes, type CurrentKind } from './current.ts';
import { boundAdvanceOutputFinding } from './job-advance.ts';
import { stepPlanProposalHash, validMotionPlanFacts } from './motion-plan.ts';
import { validateRunRecord } from './run-record.ts';
import { shellWord } from './shell-word.ts';
import { currentStepPlan, PLAN_STEPS, STEP_PLAN_SCHEMA, type PlanStep } from './stages.ts';
import type { Json, JsonObject } from './templates.ts';

export const ACCEPTED_PLAN_STALE = 'ADVANCE_ACCEPTED_PLAN_STALE';
export const ACCEPTED_PLAN_REVISED = 'ADVANCE_ACCEPTED_PLAN_REVISED';
export const ACCEPTED_PLAN_EVIDENCE_INVALID = 'ADVANCE_ACCEPTED_PLAN_EVIDENCE_INVALID';
export const ACCEPTED_PLAN_OUTPUT_STALE = 'ADVANCE_ACCEPTED_PLAN_OUTPUT_STALE';
const PLAN_OUTPUT: Record<PlanStep, CurrentKind> = { parts: 'parts', rigging: 'rig', motion: 'motion', direction: 'direction' };

export function latestPlanAcceptance(project: JsonObject, except?: JsonObject): JsonObject | undefined {
  return asArray(project.advances).filter(isObject).findLast(entry => entry.stage === 'accepted' && entry !== except);
}

export function hasAcceptedPlanStamp(advance: JsonObject | undefined): boolean {
  return !!advance && ('plan_evidence_stamp' in advance || 'plan_evidence' in advance);
}

function proposalHistory(project: JsonObject): Json[] {
  return isObject(project.interview) ? asArray(project.interview.step_plans) : [];
}

function selectedPlans(history: Json[]) {
  return PLAN_STEPS.flatMap(step => {
    const index = history.findLastIndex(entry => isObject(entry) && entry.schema === STEP_PLAN_SCHEMA && entry.step === step);
    return index < 0 ? [] : [{ step, index, record: history[index] as JsonObject }];
  });
}

function references(plans: ReturnType<typeof selectedPlans>): JsonObject[] {
  return plans.map(({ step, index, record }) => ({ step, index, sha256: stepPlanProposalHash(record) }));
}

function evidenceHash(proposalCount: number, evidence: JsonObject[]): string {
  return sha256(Buffer.from(JSON.stringify([proposalCount, evidence])));
}

/** Record the proposals already attested by their writer. Acceptance validates their files separately. */
export function stampAcceptedPlans(project: JsonObject, advance: JsonObject): void {
  if (advance.stage !== 'accepted') return;
  const history = proposalHistory(project);
  const evidence = references(selectedPlans(history));
  advance.plan_evidence = evidence;
  advance.plan_evidence_stamp = { proposal_count: history.length, sha256: evidenceHash(history.length, evidence) };
}

function sealedPlans(advance: JsonObject, history: Json[]) {
  if (!hasAcceptedPlanStamp(advance)) return undefined;
  const stamp = advance.plan_evidence_stamp;
  if (!isObject(stamp) || typeof stamp.proposal_count !== 'number' || !Number.isSafeInteger(stamp.proposal_count)
    || stamp.proposal_count < 0 || stamp.proposal_count > history.length) return null;
  const plans = selectedPlans(history.slice(0, stamp.proposal_count));
  if (plans.some(({ record }) => {
    const inputs = asArray(record.inputs).flatMap(fileBinding);
    return fileBinding(record).length !== 1 || !Array.isArray(record.inputs)
      || inputs.length !== record.inputs.length || new Set(inputs.map(input => input.path)).size !== inputs.length;
  })) return null;
  const evidence = references(plans);
  return stamp.sha256 === evidenceHash(stamp.proposal_count, evidence)
    && isDeepStrictEqual(advance.plan_evidence, evidence) ? plans : null;
}

interface FileBinding {
  path: string;
  sha256: string;
}

function fileBinding(value: Json | undefined): FileBinding[] {
  if (!isObject(value) || typeof value.path !== 'string' || !value.path.trim() || isAbsolute(value.path)
    || value.path.includes('\0') || (sep === '\\' && /\\|^[a-z]:/i.test(value.path))
    || value.path.split('/').some(segment => !segment || ['.', '..', '.git'].includes(segment.toLowerCase()))
    || typeof value.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(value.sha256)) return [];
  return [{ path: value.path, sha256: value.sha256 }];
}

function planFiles(plan: JsonObject | undefined): FileBinding[] {
  return [...fileBinding(plan), ...asArray(plan?.inputs).flatMap(fileBinding)];
}

function revisedFiles(before: FileBinding[], after: FileBinding[]): string[] {
  const absent = (file: FileBinding, files: FileBinding[]) => !files.some(other => other.path === file.path && other.sha256 === file.sha256);
  return [...before.filter(file => absent(file, after)), ...after.filter(file => absent(file, before))].map(file => file.path);
}

function laterProposal(before: JsonObject | undefined, after: JsonObject | undefined, acceptedAt: number): boolean {
  // With an intact stamp, a different latest proposal must follow the stamped
  // prefix. Its append order disambiguates writes in the same millisecond.
  return after !== undefined && after !== before && Date.parse(String(after.at)) >= acceptedAt;
}

function readPlanFile(dir: string, path: string): Buffer | undefined {
  try { return readFileSync(literalFile(dir, path)); } catch { return undefined; }
}

function registeredInputs(project: JsonObject): FileBinding[] {
  return asArray(project.inputs).flatMap(fileBinding);
}

/** Only a previously bound, explicit input can join an accepted proposal repair as a work tree edit. */
export function acceptedPlanRebindableInputs(project: JsonObject, step: PlanStep): Set<string> {
  const active = project.stage === 'accepted' ? latestPlanAcceptance(project) : undefined;
  const plan = active && sealedPlans(active, proposalHistory(project))?.find(plan => plan.step === step)?.record;
  const registered = new Set(registeredInputs(project).map(input => input.path));
  return new Set(asArray(plan?.inputs).flatMap(fileBinding).filter(input => !registered.has(input.path)).map(input => input.path));
}

export function acceptedPlanProposalCommand(dir: string, project: JsonObject, step: PlanStep): string | undefined {
  const plan = currentStepPlan(project, step);
  const [file] = fileBinding(plan);
  if (!file) return;
  const bytes = readPlanFile(dir, file.path);
  if (!bytes?.toString('utf8').trim()) return;
  // plan propose incorporates registered inputs itself. Pass the additional writer-bound inputs.
  const registered = registeredInputs(project);
  const explicit = asArray(plan?.inputs).flatMap(fileBinding)
    .filter(input => !registered.some(file => file.path === input.path && file.sha256 === input.sha256));
  const bindings = explicit.map(input => ({ input, bytes: readPlanFile(dir, input.path) }));
  if (bindings.some(binding => !binding.bytes)) return;
  if (sha256(bytes) === file.sha256 && !bindings.some(({ input, bytes }) => bytes && sha256(bytes) !== input.sha256)) return;
  const argument = (path: string) => shellWord(path.startsWith('-') ? `./${path}` : path);
  const flags = explicit.map(input => `--input ${argument(input.path)}`);
  if (step === 'motion' && validMotionPlanFacts(plan?.motion_facts)) {
    const facts = plan.motion_facts;
    if (facts.idle_fps !== undefined) flags.push(`--idle-fps ${facts.idle_fps}`);
    if (facts.idle_period_seconds) {
      flags.push(`--idle-period-min ${facts.idle_period_seconds.min}`, `--idle-period-max ${facts.idle_period_seconds.max}`);
    }
  }
  return [`rig-create plan propose ${step} ${shellWord(dir)} --file ${argument(file.path)} --by agent`, ...flags].join(' ');
}

function revisedPlans(project: JsonObject, advance: JsonObject | undefined, now: number) {
  if (!advance) return [];
  const sealed = sealedPlans(advance, proposalHistory(project));
  if (sealed === null) return [];
  const at = Date.parse(String(advance.at));
  return PLAN_STEPS.flatMap(step => {
    const before = sealed === undefined ? currentStepPlan(project, step, at) : sealed.find(plan => plan.step === step)?.record;
    const after = currentStepPlan(project, step, now);
    if (!after) return [];
    const revised = sealed === undefined ? Date.parse(String(after.at)) > at
      && revisedFiles(planFiles(before), planFiles(after)).length > 0 : laterProposal(before, after, at);
    return revised ? [{ step, plan: after }] : [];
  });
}

export function acceptedPlanRevisions(project: JsonObject, advance: JsonObject | undefined, now: number): PlanStep[] {
  return revisedPlans(project, advance, now).map(({ step }) => step);
}

function outputProducerRun(dir: string, project: JsonObject, kind: CurrentKind, output: JsonObject): JsonObject | undefined {
  if (kind === 'parts') return currentPartsRun(dir, output)?.record;
  if (kind === 'rig') return currentRigRun(dir, project)?.record;
  if (kind === 'direction') return currentDirectionRun(dir, output)?.record;
  const run = output.run;
  if (!isObject(run) || run.path !== 'outputs/motion/render-run.json') return;
  const bytes = readBoundFileBytes(dir, run.path, run.sha256);
  if (!bytes) return;
  try {
    const { record } = validateRunRecord(bytes, run.path, { specs: ['rigc-run/2'] });
    if (record.command === 'render') return record;
  } catch { return undefined; }
}

/** A later record alone can still point to the old producer run. Require the scoped producer evidence too. */
export function pendingAcceptedPlanOutputs(
  dir: string, project: JsonObject, previous: JsonObject | undefined, now: number, noPost: boolean,
  checked: Pick<CheckReport, 'refusals' | 'warnings'>,
): (Finding & { kind: CurrentKind })[] {
  if (!hasAcceptedPlanStamp(previous)) return [];
  return revisedPlans(project, previous, Infinity).flatMap(({ step, plan }) => {
    if (noPost && step === 'direction') return [];
    const kind = PLAN_OUTPUT[step];
    const output = isObject(project.current) ? project.current[kind] : undefined;
    const run = isObject(output) ? outputProducerRun(dir, project, kind, output) : undefined;
    const proposedAt = Date.parse(String(plan.at));
    const recordedAt = isObject(output) ? Date.parse(String(output.at)) : NaN;
    const startedAt = Date.parse(String(run?.started_at));
    const finishedAt = Date.parse(String(run?.finished_at));
    const fresh = startedAt > proposedAt && finishedAt >= startedAt && recordedAt >= finishedAt && recordedAt <= now;
    const invalid = fresh && boundAdvanceOutputFinding(dir, project, kind, 'accepted', checked);
    if (fresh && !invalid) return [];
    const path = `current.${kind}`;
    const root = shellWord(dir);
    return [{ code: ACCEPTED_PLAN_OUTPUT_STALE, kind, path,
      message: `${path}: the revised ${step} plan needs a valid output backed by a producer run started after its proposal. Run rig-create next ${root} and follow its rebuild and record moves before running rig-create advance accepted ${root}.` }];
  });
}

export function acceptedPlanFindingStep(finding: Finding): PlanStep | undefined {
  return finding.code === ACCEPTED_PLAN_STALE || finding.code === ACCEPTED_PLAN_REVISED
    ? PLAN_STEPS.find(step => finding.path.endsWith(`.plan_evidence[${step}]`)) : undefined;
}

function restoreAcceptedFiles(dir: string, paths: readonly string[]): string {
  const root = shellWord(dir);
  return `git -C ${root} restore --source='<accepted-commit>' -- ${paths.map(shellWord).join(' ')} && rig-create interview --check ${root}`;
}

/** Validate retained evidence, and compare bytes and live revisions for the active acceptance. */
export function checkAcceptedPlans(
  dir: string, project: JsonObject, active: JsonObject | undefined, { refusals, warnings }: Pick<CheckReport, 'refusals' | 'warnings'>,
): boolean {
  const history = proposalHistory(project);
  const hashes = new Map<string, string | undefined>();
  let checked = false;
  asArray(project.advances).forEach((advance, index) => {
    if (!isObject(advance) || advance.stage !== 'accepted') return;
    const sealed = sealedPlans(advance, history);
    const path = `advances[${index}].plan_evidence`;
    if (sealed === undefined) return;
    if (sealed === null) {
      const remedy = `Choose a preserved commit with the intact acceptance and all owner evidence to retain as <accepted-commit>. Back up the working record first. Restore the exact evidence with ${restoreAcceptedFiles(dir, ['project.json'])}.`;
      const message = `${path}: the acceptance's plan evidence is missing, incomplete or does not match its stamp and retained proposals. ${remedy}`;
      refusals.push({ code: ACCEPTED_PLAN_EVIDENCE_INVALID, path, message, remedy });
      return;
    }
    if (advance !== active) return;
    checked = true;
    for (const step of PLAN_STEPS) {
      const acceptedPlan = sealed.find(plan => plan.step === step)?.record;
      const currentPlan = currentStepPlan(project, step);
      const accepted = planFiles(acceptedPlan);
      const current = planFiles(currentPlan);
      const revised = revisedFiles(accepted, current);
      const later = laterProposal(acceptedPlan, currentPlan, Date.parse(String(advance.at)));
      const changedFile = (file: FileBinding) => {
        if (!hashes.has(file.path)) {
          const bytes = readPlanFile(dir, file.path);
          hashes.set(file.path, bytes && sha256(bytes));
        }
        return hashes.get(file.path) !== file.sha256;
      };
      const acceptedChanged = accepted.filter(changedFile);
      const currentChanged = current.filter(changedFile);
      const unexplained = acceptedChanged.filter(file => !later
        || !current.some(binding => binding.path === file.path && !changedFile(binding)));
      if (!later && revised.length === 0 && unexplained.length === 0 && currentChanged.length === 0) continue;
      const field = `${path}[${step}]`;
      if (later && unexplained.length === 0 && currentChanged.length === 0) {
        const remedy = `Run rig-create next ${shellWord(dir)} for the rebuild, record and fresh acceptance moves.`;
        warnings.push({ code: ACCEPTED_PLAN_REVISED, path: field,
          message: `${field}: the acceptance no longer covers the current ${step} plan. ${remedy}`, remedy });
        continue;
      }
      const files = [...new Set([...unexplained, ...currentChanged].map(file => file.path)
        .concat(later ? [] : revised))].map(file => JSON.stringify(file)).join(', ');
      const command = acceptedPlanProposalCommand(dir, project, step);
      const propose = command ? `run ${command}`
        : `put the intended plan and inputs inside the project and bind their paths with rig-create plan propose ${step}`;
      const acceptedRestore = [...new Set(unexplained.filter(file => !later
        || !current.some(binding => binding.path === file.path)).map(file => file.path))];
      const restore = acceptedRestore.length > 0
        ? ` To restore the stamped files from the preserved acceptance commit, substitute <accepted-commit> in ${restoreAcceptedFiles(dir, acceptedRestore)}.` : '';
      const binding = later && currentChanged.length > 0 ? 'the exact bytes bound by the latest proposal' : 'the exact accepted bytes and plan bindings';
      const remedy = `Restore ${binding}, or ${propose}. Then run rig-create next ${shellWord(dir)}.${restore}`;
      refusals.push({ code: ACCEPTED_PLAN_STALE, path: field, message: `${field}: ${files} no longer match the recorded plan evidence. ${remedy}`, remedy });
    }
  });
  return checked;
}
