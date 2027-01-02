import { COMPOSE_WIND_GUIDANCE, DIRECTION_PHYSICS_CLIP_UNDECLARED, readComposeWind } from './compose-wind.ts';
import {
  ChoiceError,
  expectedRigContextKind,
  hasPendingOther,
  isUndecidedDelegation,
  optionContext,
  pendingInterviewOptions,
} from './choices.ts';
import { rigVerdictIngestible } from './signable.ts';
import {
  isCurrentInputCoverageWarning,
  OUTPUT_CONFIG_UNAFFECTED,
  PLANNED_RIG_PHYSICS_MISSING,
  PLANNED_RIG_PHYSICS_UNAVAILABLE,
  PLANNED_RIG_PHYSICS_UNDECLARED,
  RIG_PARTS_MANIFEST_REBUILT,
  RIG_PARTS_MEMBERSHIP_CHANGED,
} from './current.ts';
import { eligibleRigDraftModel } from './job-publication.ts';
import { latestRigDraftVerdict } from './rig-draft-verdict.ts';
import { asArray, isObject, type CheckReport, type Finding, type Item } from './check-context.ts';
import { PLANNED_MOTION_RENDER_MISSING, PLANNED_SEETHROUGH_LAYERS_MISSING } from './check-planned-outputs.ts';
import { INPUT_PAINTING_BORDER_TRANSPARENT } from './painting-opacity.ts';
import { Refusal } from './refusal.ts';
import { collectReopens, liveSignoff } from './reopen.ts';
import { humanReviewVerdicts, latestAccepted, readVersions } from './review.ts';
import { commentChestAct, decodeReviewAct } from './review-act.ts';
import { bustLandmarkCommands, currentUsesBustVersion } from './review-bust.ts';
import {
  coveredByStepPlan,
  hasStageOrder,
  interviewStageOfGuide,
  matchesStageValues,
  PAUSED_STAGE,
  STAGE_VALUES,
  stageIndex,
} from './stages.ts';
import type { JsonObject } from './templates.ts';
import { CURRENT_POST_QUESTION, isRetiredPostQuestion } from './waypoints.ts';
import type { NextMove, NextRefusal, NextReport } from './next-report.ts';
import { optionCommand } from './next-layers-parts.ts';
import { postCompositionOtherFollowUp } from './next-derive-questions.ts';
import { stepPlanQuestions, interviewPlanMoves } from './next-derive-plans.ts';

export const POST_CONTEXT_REMEDY_SOURCE = ' (from rig-create next)';

export function deriveContext(dir: string, project: JsonObject, report: CheckReport, now: number,
  steps: JsonObject[], currentPath: boolean, allItems: Item[], compositionReady: boolean,
  NEXT_SCHEMA: NextReport['schema'], remedyForFinding: (code: string, message: string) => string) {
  const stage = String(project.stage ?? '');
  const rawEffectiveStage = String(report.effective_stage ?? stage);
  // Numbered records still supply review history and adoption inputs.
  const numberedReadOnly = !currentPath;
  const warnings = report.warnings.filter(w => w.code === 'REVIEW_ANSWER_COMMENT_ROUTED'
    || w.code === INPUT_PAINTING_BORDER_TRANSPARENT
    || w.code === 'INTERVIEW_VALUE_UNANSWERED'
    || w.code === 'OUTPUT_STALE' || w.code === 'DIRECTION_FEEDBACK_OPEN_AT_ACCEPTED'
    || w.code === OUTPUT_CONFIG_UNAFFECTED
    || w.code === DIRECTION_PHYSICS_CLIP_UNDECLARED
    || w.code === PLANNED_RIG_PHYSICS_MISSING
    || w.code === PLANNED_RIG_PHYSICS_UNAVAILABLE
    || w.code === PLANNED_RIG_PHYSICS_UNDECLARED
    || w.code === PLANNED_MOTION_RENDER_MISSING
    || w.code === PLANNED_SEETHROUGH_LAYERS_MISSING
    || w.code === RIG_PARTS_MANIFEST_REBUILT
    || w.code === RIG_PARTS_MEMBERSHIP_CHANGED
    || isCurrentInputCoverageWarning(w)
    || (!numberedReadOnly && ['FEEDBACK_OPEN', 'REOPEN_SIGNOFF_LAPSED', 'REOPEN_VERDICT_LAPSED'].includes(w.code)));
  const splitOrder = hasStageOrder(project);
  const partsItems = allItems.filter(item => interviewStageOfGuide(item.id, item.kind === 'post', splitOrder) === 'interview');
  const riggingItems = allItems.filter(item => interviewStageOfGuide(item.id, item.kind === 'post', splitOrder) === 'rigging-interview');
  const interviewWorkRemains = (items: Item[], phase: 'interview' | 'rigging-interview'): boolean =>
    stepPlanQuestions(dir, project, items, currentPath, compositionReady).moves.length > 0
    || items.some(item => pendingInterviewOptions(item) !== undefined || hasPendingOther(item) || isUndecidedDelegation(item))
    || interviewPlanMoves(dir, project, items, phase, steps, currentPath).missingPlanIds.length > 0;
  const needsPartsInterview = currentPath && stage === 'parts' && rawEffectiveStage === 'parts'
    && matchesStageValues(project.stage_values, STAGE_VALUES)
    && interviewWorkRemains(partsItems, 'interview');
  const needsRiggingInterview = currentPath && stage === 'rigging' && rawEffectiveStage === 'rigging'
    && matchesStageValues(project.stage_values, STAGE_VALUES) && splitOrder
    && interviewWorkRemains(riggingItems, 'rigging-interview');
  const effectiveStage = needsPartsInterview ? 'interview' : needsRiggingInterview ? 'rigging-interview' : rawEffectiveStage;
  const liveQuestion = (item: Item) => !currentPath || item.kind !== 'post' || !isRetiredPostQuestion(item.id);
  const stageItems = allItems.filter(item => liveQuestion(item)
    && interviewStageOfGuide(item.id, item.kind === 'post', splitOrder) === effectiveStage);
  const needsQuestion = (item: Item) => !currentPath || !coveredByStepPlan(project, item)
    || (item.kind === 'post' && item.id === CURRENT_POST_QUESTION);
  const answers = allItems.flatMap(item => {
    const answer = item.state.state === 'user' || item.state.state === 'delegated' || item.state.state === 'not_applicable'
      ? item.state.answer : isObject(item.raw) ? item.raw : null;
    if (!answer) return [];
    return [{ question_id: item.id, field: item.path, by: answer.by ?? null, at: answer.at ?? null,
      picks: asArray(isObject(answer.choice) ? answer.choice.picks : undefined).filter(isObject).map(pick => ({
        ask: pick.ask ?? null, option_id: pick.option_id ?? null, label: isObject(pick.shown) ? pick.shown.label ?? null : null,
      })),
      ...(liveQuestion(item) && needsQuestion(item)
        && (!currentPath || item.id !== CURRENT_POST_QUESTION || compositionReady)
        && interviewStageOfGuide(item.id, item.kind === 'post', splitOrder) === effectiveStage
        ? { command: optionCommand(item.id, dir) } : {}) }];
  });
  const versions = asArray(project.versions).filter(isObject);
  const parsedVersions = readVersions(project);
  const reopens = collectReopens(project, []);
  const latestRig = parsedVersions.rigs.at(-1);
  let bustCommands: string[] | undefined;
  const bustRefusals: Finding[] = [];
  if (stage !== PAUSED_STAGE && rigVerdictIngestible(effectiveStage) && latestRig?.live) {
    const version = versions.find(v => v.kind === 'rig' && v.n === latestRig.n)!;
    const verdict = humanReviewVerdicts(version.verdicts, 'rig-review').at(-1);
    const receipts = asArray(project.review_acts);
    let index = -1;
    if (verdict?.record.verdict === 'bounced' && liveSignoff(reopens, 'rig-review', Date.parse(String(verdict.record.at)))) {
      // Resolve the active verdict's receipt before touching any working files.
      index = receipts.findLastIndex((receipt, i) => isObject(receipt)
        && receipt.schema === 'rig-create/review-act@1' && receipt.kind === undefined
        && receipt.version === latestRig.n && receipt.verdict === verdict.index && isObject(receipt.bust_config)
        && !report.refusals.some(finding => finding.path === `review_acts[${i}]`));
    }
    let newest = verdict ? Date.parse(String(verdict.record.at)) : -Infinity;
    receipts.forEach((receipt, i) => {
      if (!isObject(receipt) || receipt.kind !== 'comments' || !isObject(receipt.bust_config)
        || typeof receipt.bytes !== 'string' || report.refusals.some(finding => finding.path === `review_acts[${i}]`)) return;
      const chest = commentChestAct(decodeReviewAct(receipt.bytes, 'comments'));
      if (chest?.source.selector.kind !== 'rig' || chest.source.selector.version !== latestRig.n || !currentUsesBustVersion(project, latestRig.n)) return;
      const at = Date.parse(chest.at);
      if (at < newest || !liveSignoff(reopens, 'rig-review', at)) return;
      newest = at;
      index = i;
    });
    const receipt = receipts[index];
    if (isObject(receipt) && isObject(receipt.bust_config)
      && typeof receipt.bust_config.path === 'string' && typeof receipt.sha256 === 'string') {
      try {
        bustCommands = bustLandmarkCommands(dir, project, version, receipt.bust_config.path, receipt.sha256, true);
      } catch (error) {
        if (!(error instanceof Refusal)) throw error;
        bustRefusals.push({ code: error.code, path: `review_acts[${index}]`, message: error.message });
      }
    }
  }
  let postOptionContext: JsonObject | undefined;
  const hasCurrentRig = isObject(project.current) && isObject(project.current.rig);
  if (hasCurrentRig) {
    try { postOptionContext = optionContext(project, 'post-interview', now, dir); }
    catch (error) { if (!(error instanceof ChoiceError)) throw error; }
  }
  const clips = stageIndex(effectiveStage) >= stageIndex('post-interview')
    ? readComposeWind(dir, project, undefined, hasCurrentRig ? undefined : latestAccepted(parsedVersions)?.n)
    : undefined;
  const physicsClips = clips?.map(clip => ({ ...clip, constraint_count: clip.constraints.length }));
  const warningFields = { ...(warnings.length ? { warnings } : {}), answers,
    ...(bustCommands ? { bust_landmark_commands: bustCommands } : {}),
    ...(postOptionContext ? { post_option_context: postOptionContext } : {}),
    ...(physicsClips?.length ? { post_composition_physics_clips: physicsClips, post_composition_physics_guidance: COMPOSE_WIND_GUIDANCE } : {}) };
  const holes = report.holes ?? [];
  const partsEditHoles = holes.filter(hole => hole.code === 'PART_EDIT_UNCOVERED');
  const canRepairPartsEdit = stage !== PAUSED_STAGE && (effectiveStage === 'parts' || effectiveStage === 'parts-review');
  const blockingHoles = canRepairPartsEdit ? holes.filter(hole => hole.code !== 'PART_EDIT_UNCOVERED') : holes;

  const pendingOtherFindings: Finding[] = allItems
    .filter(item => hasPendingOther(item) && !report.refusals.some(r => r.code === 'INTERVIEW_CHOICE_REQUIRED' && r.path === item.path))
    .map(item => {
      const composition = item.id === CURRENT_POST_QUESTION;
      const followUp = composition ? postCompositionOtherFollowUp(dir, item)
        : 'redraft with a tailored value option and have the person explicitly pick it before approval';
      return {
        code: 'INTERVIEW_CHOICE_REQUIRED',
        path: item.path,
        message: `${item.path}: Other is pending; ${followUp}`,
        ...(composition ? { remedy: followUp } : {}),
      };
    });
  const allRefusalFindings: Finding[] = [...report.refusals, ...bustRefusals, ...pendingOtherFindings, ...holes];
  const postContextKind = postOptionContext && typeof postOptionContext.kind === 'string'
    ? postOptionContext.kind
    : expectedRigContextKind(project);
  const refusals: NextRefusal[] = allRefusalFindings.map(r => ({
    code: r.code,
    field: r.path,
    message: r.message,
    fix: r.remedy ?? (r.code === 'INTERVIEW_OPTIONS_STALE' && r.path.startsWith('interview.post.') && isObject(project.current)
      ? `restore the named bindings and redraft against the live ${postContextKind} context${POST_CONTEXT_REMEDY_SOURCE} with interview-options`
      : remedyForFinding(r.code, r.message)),
  }));

  const riggingDraft = effectiveStage === 'rigging' ? asArray(project.drafts).filter(isObject).at(-1) : undefined;
  const compiledDraftId = riggingDraft && typeof riggingDraft.id === 'string' && eligibleRigDraftModel(riggingDraft)
    ? riggingDraft.id : undefined;
  const compiledVerdict = compiledDraftId === undefined ? undefined : latestRigDraftVerdict(project, compiledDraftId, now);
  return {
    dir, project, report, now, steps, currentPath, allItems, compositionReady, NEXT_SCHEMA,
    stage, effectiveStage, numberedReadOnly, warnings, partsItems, needsPartsInterview,
    liveQuestion, stageItems, needsQuestion, versions, parsedVersions, reopens,
    warningFields, holes, partsEditHoles, blockingHoles, refusals, riggingDraft, compiledDraftId, compiledVerdict,
  };
}

export type DerivationContext = ReturnType<typeof deriveContext>;

/** Stage work appends moves and records distinct wait targets in first-seen order. */
export interface StageWork {
  moves: NextMove[];
  awaitsList: string[];
  addAwait: (target: string) => void;
  allowPostOptions: boolean;
  hasStaleApprovalStep: (stage: string, checkpoint?: string | null) => boolean;
}
