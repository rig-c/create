import { latestPostMotionAmendment, recordedMotionAfterAmendment } from './post-timing.ts';
import { activePostRebuild } from './post-rebuild.ts';
import { derivedStatusReader, derivedStepKind, usesDerivedPlan } from './derived-plan.ts';
import { pendingInterviewOptions } from './choices.ts';
import { CURRENT_KINDS, type CurrentKind } from './current.ts';
import { asArray, collectItems, interpretProjectStage, isCurrentPathProject, isObject, loadCollection, postNotPassed, type CheckReport, type Finding } from './check.ts';
import { supersededPlanAnswerRepairs } from './plan-answer-repairs.ts';
import { openDirectionFeedback } from './feedback.ts';
import { canonicalProjectStage, isProjectStage, PAUSED_STAGE, PROJECT_STAGE_ORDER, stageIndex } from './stages.ts';
import type { JsonObject } from './templates.ts';

export { readCheckedNextProject as readNextProject } from './next-project-input.ts';

export function nextProjectState(dir: string, project: JsonObject, report: CheckReport, now: number) {
  const steps = asArray(isObject(project.plan) ? project.plan.steps : undefined).filter(isObject);
  const staleSteps = report.refusals.flatMap(finding => {
    if (finding.code !== 'PLAN_STEP_PREDATES_ANSWER') return [];
    const step = steps.find(step => finding.path === `plan.steps[${String(step.id)}]`);
    return step ? [{ finding, step }] : [];
  });
  const collection = loadCollection(dir);
  const items = collectItems(project, { collection });
  const statusOf = usesDerivedPlan(project) ? derivedStatusReader(dir, project, now, { items, checked: report }) : undefined;
  const projectStage = canonicalProjectStage(project.stage)!;
  const pause = asArray(project.pauses).at(-1);
  const pauseOrigin = projectStage === PAUSED_STAGE && isObject(pause) && pause.stage === PAUSED_STAGE
    && pause.order === PROJECT_STAGE_ORDER && isProjectStage(pause.from_stage) ? pause.from_stage : undefined;
  const reportStages = {
    stage: projectStage,
    effective_stage: pauseOrigin ?? (report.effective_stage === interpretProjectStage(project, items, statusOf) ? projectStage
      : canonicalProjectStage(report.effective_stage) ?? projectStage),
  };
  const currentPath = isCurrentPathProject(project, items);
  const needsPost = !postNotPassed({ items });
  const progressWarnings: Finding[] = [];
  const incompleteOutputs = new Set<CurrentKind>();
  if (statusOf && isObject(project.current)) for (const kind of CURRENT_KINDS) {
    // A routine turn shares the bones output. A manual turn event cannot make that output stale.
    if (!isObject(project.current[kind]) || !steps.some(step => step.id !== 'turn' && derivedStepKind(project, step) === kind && statusOf(step) === 'pending')) continue;
    incompleteOutputs.add(kind);
    const path = `current.${kind}`;
    if (!report.warnings.some(w => w.code === 'OUTPUT_STALE' && w.path === path)) {
      progressWarnings.push({ code: 'OUTPUT_STALE', path, message: `${path}: does not complete the current plan; rebuild and record ${kind}` });
    }
  }
  const outputFindings = [...report.warnings, ...progressWarnings];
  const stale = (kind: CurrentKind) => outputFindings.some(warning => warning.code === 'OUTPUT_STALE' && warning.path === `current.${kind}`);
  const motionAmendment = currentPath && report.stage !== PAUSED_STAGE
    && (project.stage === 'motion' || stageIndex(report.effective_stage ?? '') >= stageIndex('post-interview')) && needsPost
    ? latestPostMotionAmendment(project, now) : undefined;
  const rebuiltMotion = motionAmendment && !stale('parts') && !stale('rig') && !stale('motion')
    && !report.refusals.some(finding => finding.code.startsWith('MOTION_LOOP_SEAM_'))
    ? recordedMotionAfterAmendment(dir, project, motionAmendment, now) : undefined;
  const compositionReady = isObject(project.current) && isObject(project.current.motion) && !stale('motion')
    && (motionAmendment === undefined || rebuiltMotion !== undefined);
  const rebuild = activePostRebuild(dir, project, items, now, report,
    motionAmendment && { amendment: motionAmendment, motion: rebuiltMotion });
  const canComposeRebuild = rebuild && ![...rebuild.choices.values()].some(choice => choice.reask) ? rebuild : undefined;
  // A stale pending set stays in the project as evidence while next uses the carried answer.
  const allItems = rebuild ? items.map(item => {
    const choice = rebuild.choices.get(item.id);
    if (!choice || choice.reask || !pendingInterviewOptions(item)) return item;
    const record = { ...item.record };
    delete record.pending_options;
    return { ...item, record };
  }) : items;
  const answerRepairs = supersededPlanAnswerRepairs(dir, project, allItems);
  const openVerdicts = new Set(report.warnings.filter(warning => warning.code === 'FEEDBACK_OPEN').map(warning => warning.path));
  const openDirectionVerdicts = openDirectionFeedback(report);
  const openComments = (report.comments ?? []).filter(comment => comment.status === 'current' && !comment.closed);
  return {
    dir, project, report, now, steps, staleSteps, collection, projectStage, reportStages, currentPath, needsPost,
    progressWarnings, incompleteOutputs, outputFindings, stale, motionAmendment, rebuiltMotion, compositionReady,
    rebuild, canComposeRebuild, allItems, answerRepairs, openVerdicts, openDirectionVerdicts, openComments,
  };
}

export type NextProjectState = ReturnType<typeof nextProjectState>;
