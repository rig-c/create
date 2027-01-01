import { asArray, isObject } from './review-versions.ts';
import type { Json, JsonObject } from './templates.ts';

interface CursorReaders {
  derivedStepKind: (project: JsonObject, step: JsonObject) => string | undefined;
  inPartsInterview: () => boolean;
  inPostInterview: () => boolean;
  stageOfStep: (phase: 'rig', id: string) => string;
  partsSteps: readonly string[];
  hasStageOrder: (project: JsonObject) => boolean;
  statusOf?: (step: JsonObject) => string | undefined;
}

export function stepCursorSubstage(readers: CursorReaders, project: JsonObject, stage: string): string {
  const { derivedStepKind, stageOfStep, hasStageOrder, statusOf } = readers;
  const current = isObject(project.current) ? project.current : {};
  const steps = asArray(isObject(project.plan) ? project.plan.steps : undefined).filter(isObject);
  const done = (step: JsonObject) => {
    const kind = derivedStepKind(project, step);
    // Record-only readers interpret the cursor without opening producer files.
    return kind ? (statusOf ? statusOf(step) === 'done' : isObject(current[kind])) : step.status === 'done';
  };
  if (stage === 'parts' && hasStageOrder(project) && !isObject(current.parts)) {
    const partsSteps = steps.filter(step => step.phase === 'rig' && readers.partsSteps.includes(String(step.id)));
    const completed = partsSteps.some(step => step.id === 'assemble') && partsSteps.every(done);
    if (!completed && readers.inPartsInterview()) return 'interview';
  }
  if (stage === 'rigging') return 'rigging-interview';
  if (stage === 'motion') {
    return isObject(current.rig) && !steps.some(step => step.phase === 'rig'
      && !(step.id === 'motion' && derivedStepKind(project, step) === 'motion')
      && stageOfStep('rig', String(step.id)) === 'rigging' && !done(step))
      ? 'rig-review' : 'rigging';
  }
  if (stage === 'direction') {
    if (readers.inPostInterview()) return 'post-interview';
    return isObject(current.direction) && !steps.some(step => step.phase === 'post' && !done(step))
      ? 'direction-review' : 'post';
  }
  return stage;
}

interface CursorOrder {
  canonicalProjectStage: (stage: unknown) => string | undefined;
  isProjectStage: (stage: unknown) => boolean;
  currentValues: boolean;
  order: string;
  time: (input: Json | undefined) => number;
}

/** Interpret the stored cursor before pause and amendment handling. */
export function storedStage(readers: CursorReaders, project: JsonObject, order: CursorOrder): string | undefined {
  const { canonicalProjectStage, isProjectStage, currentValues, time } = order;
  const raw = project.stage;
  if (!canonicalProjectStage(raw) || typeof raw !== 'string') return undefined;
  if (!isProjectStage(raw)) return raw;
  const latest = [...asArray(project.advances), ...asArray(project.reopens), ...asArray(project.pauses)]
    .filter(isObject).filter(entry => typeof entry.stage === 'string' && Number.isFinite(time(entry.at)))
    .sort((a, b) => time(a.at) - time(b.at)).at(-1);
  // A step-status write can translate the cursor without changing its last historical move.
  if (latest && canonicalProjectStage(latest.stage) === raw) {
    if (latest.order === order.order) return stepCursorSubstage(readers, project, raw);
    if (currentValues) return typeof latest.stage === 'string' ? latest.stage : raw;
  }
  const stepCursor = raw === 'motion' || raw === 'direction' || currentValues;
  return stepCursor ? stepCursorSubstage(readers, project, raw) : raw;
}
