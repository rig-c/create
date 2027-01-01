import { stepCursorSubstage } from './check-stage-cursor.ts';
import { asArray, isObject } from './review-versions.ts';
import type { JsonObject } from './templates.ts';

interface CursorOrder<S extends string> {
  paused: string;
  order: string;
  partsReview: string;
  isProjectStage(stage: unknown): stage is S;
  canonical(stage: unknown): S | undefined;
  index(stage: string): number;
}

interface CursorEvidence<S extends string> {
  stage: string;
  cursor: S;
  interpretedStage: string;
  planApprovedAt: string | null;
  resumeUnsigned?: () => string;
}

export function checkEffectiveCursor<S extends string>(project: JsonObject, readers: Parameters<typeof stepCursorSubstage>[0],
  evidence: CursorEvidence<S>, order: CursorOrder<S>) {
  const { stage, cursor, interpretedStage, planApprovedAt, resumeUnsigned } = evidence;
  const { paused, index } = order;
  const pause = asArray(project.pauses).at(-1);
  const pauseOrigin = stage === paused && isObject(pause) && pause.stage === paused
    && pause.order === order.order && order.isProjectStage(pause.from_stage) ? pause.from_stage : undefined;
  const resumeStage = pauseOrigin !== undefined ? stepCursorSubstage(readers, project, pauseOrigin)
    : resumeUnsigned?.() ?? interpretedStage;
  const resumed = stage === paused || index(resumeStage) < index(interpretedStage);
  const effectiveStage = resumed ? resumeStage : interpretedStage;
  const effectiveCursor = pauseOrigin ?? (resumed ? order.canonical(effectiveStage) ?? cursor : cursor);
  // Only a project already past Parts review when the stage arrived is exempt.
  const predatesPartsReview = planApprovedAt !== null && index(effectiveStage) > index(order.partsReview) ? planApprovedAt : null;
  return { effectiveStage, effectiveCursor, predatesPartsReview };
}
