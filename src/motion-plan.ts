import { asArray, isObject, type Finding } from './check.ts';
import { ChoiceError } from './choices.ts';
import { readBoundFileBytes, sha256 } from './current.ts';
import { sourceIdlePeriod } from './post-timing.ts';
import { currentStepPlan, STEP_PLAN_SCHEMA } from './stages.ts';
import { sorted } from './step-hash.ts';
import type { Json, JsonObject } from './templates.ts';

export const MOTION_PLAN_FACTS_SINCE = '2026-12-04T04:00:00.000Z';

type MotionPlanFacts = {
  idle_fps?: number;
  idle_period_seconds?: { min: number; max: number };
};

function positive(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0;
}

export function validMotionPlanFacts(value: Json | undefined): value is MotionPlanFacts {
  if (!isObject(value) || Object.keys(value).some(key => key !== 'idle_fps' && key !== 'idle_period_seconds')) return false;
  const fps = value.idle_fps;
  if ('idle_fps' in value && (!positive(fps) || fps < 1)) return false; // The Core render CLI requires at least 1 fps.
  if (!('idle_period_seconds' in value)) return fps !== undefined;
  const period = value.idle_period_seconds;
  return isObject(period) && Object.keys(period).length === 2 && positive(period.min) && positive(period.max) && period.min <= period.max;
}

export function motionPlanFactsAt(project: JsonObject, at: number): MotionPlanFacts | undefined {
  const facts = currentStepPlan(project, 'motion', at)?.motion_facts;
  return validMotionPlanFacts(facts) ? facts : undefined;
}

export type MotionPlanReference = { index: number; sha256: string };

function stepPlans(project: JsonObject): Json[] {
  return isObject(project.interview) ? asArray(project.interview.step_plans) : [];
}

export function stepPlanProposalHash(proposal: JsonObject): string {
  const fields = ['schema', 'step', 'path', 'sha256', 'bytes', 'inputs', 'by', 'at', 'motion_facts'];
  if (proposal.step === 'rigging' && Object.hasOwn(proposal, 'physics_required')) fields.push('physics_required');
  const identity = Object.fromEntries(fields.map(key => [key, proposal[key]]));
  return sha256(JSON.stringify(sorted(identity)));
}

export function motionPlanForRecording(project: JsonObject, at: number): { facts: MotionPlanFacts; reference: MotionPlanReference } | undefined {
  const proposal = currentStepPlan(project, 'motion', at);
  if (!proposal || !validMotionPlanFacts(proposal.motion_facts)) return;
  return {
    facts: proposal.motion_facts,
    reference: { index: stepPlans(project).indexOf(proposal), sha256: stepPlanProposalHash(proposal) },
  };
}

/** New motion records identify one retained proposal even when later proposals share the same timestamp. */
export function recordedMotionPlanFacts(project: JsonObject, motion: JsonObject): { facts?: MotionPlanFacts; finding?: Finding } {
  const at = Date.parse(String(motion.at));
  const invalid = (why: string): { finding: Finding } => {
    const path = 'current.motion.motion_plan';
    return { finding: { code: 'MOTION_PLAN_BINDING_INVALID', path,
      message: `${path}: ${why}. Restore the exact retained proposal and binding, or record motion again` } };
  };
  const reference = motion.motion_plan;
  if (reference === undefined) {
    if (at < Date.parse(MOTION_PLAN_FACTS_SINCE)) return { facts: motionPlanFactsAt(project, at) };
    if (motion.adopted !== undefined) return {};
    return motionPlanFactsAt(project, at)
      ? invalid('the recording has a typed motion proposal but no generation binding') : {};
  }
  if (motion.adopted !== undefined || !isObject(reference) || Object.keys(reference).length !== 2
    || typeof reference.index !== 'number' || !Number.isSafeInteger(reference.index) || reference.index < 0) {
    return invalid('expected {index, sha256} on a producer-backed recording');
  }
  const entry = stepPlans(project)[reference.index];
  if (!isObject(entry) || entry.schema !== STEP_PLAN_SCHEMA || entry.step !== 'motion'
    || !validMotionPlanFacts(entry.motion_facts) || !(Date.parse(String(entry.at)) <= at) || reference.sha256 !== stepPlanProposalHash(entry)) {
    return invalid('the index and digest do not identify a retained typed motion proposal at or before the recording');
  }
  return { facts: entry.motion_facts };
}

type FrameIndex = { path: string; sha256: string | undefined };

/** Compare the producer's bound literals with the motion proposal for this output. */
export function compareMotionPlanFacts(
  dir: string, project: JsonObject, facts: MotionPlanFacts, frames?: FrameIndex, comparePeriod = true,
): { findings: Finding[]; periodBinding?: { path: string; sha256: string } } {
  const findings: Finding[] = [];
  const add = (code: string, path: string, why: string, remedy: string): void => {
    findings.push({ code, path, message: `${path}: ${why}; ${remedy}` });
  };
  if (frames && facts.idle_fps !== undefined) {
    let report: Json | undefined;
    try {
      const bytes = frames.sha256 === undefined ? undefined : readBoundFileBytes(dir, frames.path, frames.sha256);
      if (bytes) report = JSON.parse(bytes.toString('utf8')) as Json;
    } catch { /* Report missing or unbound evidence below. */ }
    const remedy = 'restore the bound frame index or render one idle set at the proposed rate and record motion again';
    const idle = isObject(report) && report.spec === 'rigc-frames/1' && Array.isArray(report.sets)
      ? report.sets.filter(set => isObject(set) && set.animation === 'idle') : [];
    const set = idle[0];
    if (idle.length > 1) {
      add('MOTION_PLAN_IDLE_SET_AMBIGUOUS', frames.path, 'the bound frame index identifies more than one idle set', remedy);
    } else if (!isObject(set) || !positive(set.fps)) {
      add('MOTION_PLAN_FPS_UNBOUND', frames.path, 'expected a SHA-256-bound rigc-frames/1 report with one idle set and a positive fps', remedy);
    } else if (set.fps !== facts.idle_fps) {
      add('MOTION_PLAN_FPS_MISMATCH', frames.path, `the bound idle set reports ${set.fps} fps and the motion plan specifies ${facts.idle_fps} fps`, remedy);
    }
  }

  const period = facts.idle_period_seconds;
  if (!comparePeriod || !period) return { findings };
  try {
    const { path, duration, binding } = sourceIdlePeriod(dir, project);
    if (duration < period.min || duration > period.max) {
      add('MOTION_PLAN_PERIOD_MISMATCH', 'current.motion.built_from',
        `${path} reports ${duration} s and the motion plan specifies ${period.min} to ${period.max} s inclusive`,
        'record the rig with an idle duration in the proposed range, then render and record motion again');
    }
    return { findings, periodBinding: binding };
  } catch (error) {
    if (!(error instanceof ChoiceError)) throw error;
    findings.push({ code: 'MOTION_PLAN_PERIOD_UNBOUND', path: 'current.motion.built_from',
      message: `current.motion.built_from: ${error.message}, then render and record motion again` });
    return { findings };
  }
}
