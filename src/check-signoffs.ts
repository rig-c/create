import { PARTS_REVIEW, PARTS_REVIEW_SINCE, LEGACY_STAGES, SKIPPED_WHEN_NO_POST, STAGES, stageIndex, stageOfStep } from './stages.ts';
import type { JsonObject } from './templates.ts';
import { type Finding, type Signoff, type Step, type Ctx, isObject, asArray, asString, time } from './check-context.ts';

export function collectSignoffs(project: JsonObject, refusals: Finding[]): Signoff[] {
  const out: Signoff[] = [];
  asArray(project.signoffs).forEach((s, index) => {
    const path = `signoffs[${index}]`;
    if (!isObject(s)) {
      refusals.push({ code: 'SIGNOFF_MALFORMED', path, message: `${path}: not an object` });
      return;
    }
    const stage = asString(s.stage);
    const missing = ['stage', 'by', 'at', 'verbatim'].filter((k) => asString(s[k]) === null);
    if (missing.length > 0) {
      refusals.push({ code: 'SIGNOFF_MALFORMED', path, message: `${path}: missing ${missing.join(', ')} (a sign-off is stage, checkpoint, by, at, verbatim)` });
      return;
    }
    if ((s.by as string).toLowerCase() === 'agent') {
      refusals.push({ code: 'SIGNOFF_NOT_HUMAN', path, message: `${path} (stage ${stage}): signed by 'agent'; a stage moves only on a human sign-off` });
      return;
    }
    const checkpoint = asString(s.checkpoint);
    const steps = Array.isArray(s.steps) ? s.steps.filter((x): x is string => typeof x === 'string') : null;
    out.push({ index, stage: stage as string, checkpoint, at: time(s.at), steps, record: s });
  });
  return out;
}

// ------------------------------------------------------------------- helpers

function signoffsFor(ctx: Pick<Ctx, 'signoffs'>, stage: string): Signoff[] {
  return ctx.signoffs.filter((s) => s.stage === stage && s.checkpoint === null);
}
export function signed(ctx: Ctx, stage: string): boolean {
  return signoffsFor(ctx, stage).length > 0;
}

/** The latest stage-level sign-off, optionally covering a step, by date then array position. Undated counts as earliest. */
export function latestSignoff(ctx: Pick<Ctx, 'signoffs'>, stage: string, stepId?: string): Signoff | undefined {
  let best: Signoff | undefined;
  for (const s of signoffsFor(ctx, stage)) {
    if (stepId !== undefined && s.steps !== null && !s.steps.includes(stepId)) continue;
    const at = Number.isNaN(s.at) ? -Infinity : s.at;
    const bestAt = best === undefined || Number.isNaN(best.at) ? -Infinity : best.at;
    if (best === undefined || at >= bestAt) best = s;
  }
  return best;
}

/**
 * Where a paused project resumes, and what its checks are applied as: the
 * first stage closed by a sign-off that has none, or, before it, a `bar` stage
 * that names its steps (`parts`) while one of them in the plan is not `done`.
 * Amendments resume at unfinished bars only within an amended stage suffix.
 * Ordinary paused records retain their previous resume behavior.
 */
export function firstUnsignedStage(signoffs: Signoff[], steps: Step[], predatesPartsReview: boolean, newOrder = false, amendedFrom = Infinity, noPost = false): string {
  const amended = Number.isFinite(amendedFrom);
  for (const s of newOrder ? STAGES : LEGACY_STAGES) {
    if (amended && noPost && SKIPPED_WHEN_NO_POST.includes(s.id)) continue;
    // A project that predates parts-review resumes where it would have before the two stages existed.
    if (predatesPartsReview && (s.id === PARTS_REVIEW || s.id === 'parts')) continue;
    const enforceBar = amended ? stageIndex(s.id) >= amendedFrom : s.steps !== undefined;
    if (s.closed_by === 'bar' && enforceBar) {
      if (steps.some((x) => (amended ? stageOfStep(x.phase, x.id) === s.id : s.steps?.includes(x.id)) && (asString(x.record.status) ?? 'pending') !== 'done')) return s.id;
      continue;
    }
    if (s.closed_by === 'signoff' && !signoffs.some((x) => x.stage === s.id && x.checkpoint === null)) return s.id;
  }
  return STAGES[STAGES.length - 1]?.id ?? 'accepted';
}

/**
 * The date of the project's first `plan-approved` sign-off when it is before
 * `PARTS_REVIEW_SINCE`, else `null`. Read from the sign-off, not from
 * `stage_values` or a schema mark: leaving `plan-approved` is what put a
 * project past the place the two stages now stand, and that sign-off is the
 * dated, human act that did it. An undated sign-off does not count.
 */
export function planApprovedBeforePartsReview(signoffs: Signoff[]): string | null {
  const since = Date.parse(PARTS_REVIEW_SINCE);
  const times = signoffs.filter((s) => s.stage === 'plan-approved' && s.checkpoint === null && !Number.isNaN(s.at)).map((s) => s.at);
  if (times.length === 0) return null;
  const first = Math.min(...times);
  return first < since ? new Date(first).toISOString() : null;
}

/** The stages a step's checkpoint sign-off may name: its stage, and for a parts step of a project that predates `parts`, `rigging` as well. */
export function checkpointStages(ctx: Ctx, step: Step): string[] {
  const stage = stageOfStep(step.phase, step.id);
  const legacy = stageOfStep(step.phase, '');
  return ctx.predatesPartsReview !== null && stage !== legacy ? [stage, legacy] : [stage];
}
