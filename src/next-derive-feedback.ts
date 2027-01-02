import { pendingInterviewOptions } from './choices.ts';
import { optionPublicationStage } from './job-publication.ts';
import { asArray, isObject } from './check-context.ts';
import { shellWord } from './job-acts.ts';
import { latestRiggingDraftFeedback } from './parts-verdict-record.ts';
import { assertPartsActSource } from './parts-act.ts';
import { Refusal } from './refusal.ts';
import { liveSignoff } from './reopen.ts';
import { missingDirectionStepApprovals } from './direction.ts';
import type { NextReport } from './next-report.ts';
import { OWNER_CHAT_COMMAND_FLAGS, partsDraftEvidenceMoves } from './next-layers-parts.ts';
import { interviewQuestionMoves, runnableNextMoves } from './next-derive-questions.ts';
import type { DerivationContext, StageWork } from './next-derive-context.ts';

export function partsReviewReport(context: DerivationContext, work: StageWork): NextReport | undefined {
  const { dir, project, effectiveStage, now, partsEditHoles, NEXT_SCHEMA, stage, refusals, warningFields } = context;
  const { moves, awaitsList, addAwait } = work;
  if (effectiveStage === 'parts-review') {
    const draftState = partsDraftEvidenceMoves(dir, project, effectiveStage, now);
    if (partsEditHoles.length > 0 || (!draftState.hasApprovedPartsVerdict && draftState.moves.length > 0)) {
      if (draftState.retouching) {
        return {
          schema: NEXT_SCHEMA,
          project_id: String(project.name ?? ''),
          stage,
          effective_stage: effectiveStage,
          accepted: false,
          refusals,
          ...warningFields,
          awaits: [...new Set(draftState.moves.map(move => move.awaits))],
          moves: draftState.moves,
        };
      }
      const runnableDraftMoves = [...draftState.moves];
      if (partsEditHoles.length > 0 && (draftState.hasApprovedPartsVerdict || runnableDraftMoves.length === 0)) {
        for (const hole of partsEditHoles) runnableDraftMoves.push({
          role: 'agent', field: hole.path, awaits: hole.path, command: null,
          act: `${hole.message}. For a current Parts record, use the checked Parts assemble output (normally outputs/parts.next) for --from and the assembly config named by its run.json for --config, not a later rig-only config. See rig-create record parts --help. If the stage is already signed, record the owner's amendment before continuing with a replacement.`,
        });
      }
      for (const move of runnableDraftMoves) addAwait(move.awaits);
      return {
        schema: NEXT_SCHEMA,
        project_id: String(project.name ?? ''),
        stage,
        effective_stage: effectiveStage,
        accepted: false,
        refusals,
        ...warningFields,
        awaits: awaitsList,
        moves: [...moves, ...runnableDraftMoves],
      };
    }
  }
}

export function feedbackReport(context: DerivationContext, work: StageWork, rigN: number | null): NextReport | undefined {
  const { dir, project, report, now, currentPath, allItems, compositionReady, NEXT_SCHEMA,
    stage, effectiveStage, numberedReadOnly, liveQuestion, versions, reopens, warningFields, refusals,
    riggingDraft, compiledDraftId, compiledVerdict } = context;
  const { moves, awaitsList, addAwait } = work;
  if (effectiveStage === 'rigging') {
    const feedback = compiledDraftId === undefined && typeof riggingDraft?.id === 'string'
      ? latestRiggingDraftFeedback(project, riggingDraft.id) : undefined;
    const currentRig = isObject(project.current) ? project.current.rig : undefined;
    if (compiledVerdict?.value.verdict === 'changes-requested' && (numberedReadOnly ? rigN === null
      : !isObject(currentRig) || Date.parse(String(currentRig.at)) <= Date.parse(compiledVerdict.at))) {
      const field = `drafts[${compiledVerdict.source.selector.id}]`;
      const source = `review act ${compiledVerdict.jobId}/${compiledVerdict.actId}`;
      const revision = asArray(project.corrections).filter(isObject)
        .findLast(row => row.source === source && isObject(row.outcome) && row.outcome.kind === 'mesh-delta')?.outcome;
      addAwait(field);
      moves.push({ role: 'agent', field, awaits: field,
        command: null,
        act: `Read the retained comments in ${source} and prepare the replacement rig output${isObject(revision) ? ` using the retained Parts revision ${String(revision.revision)}` : ''}. Preserve ${field} and its verdict.` });
      return { schema: NEXT_SCHEMA, project_id: String(project.name ?? ''), stage, effective_stage: effectiveStage,
        accepted: false, refusals, ...warningFields, awaits: awaitsList, moves };
    }
    if (feedback?.act.value.verdict === 'changes-requested' && liveSignoff(reopens, 'rigging', Date.parse(feedback.act.at))) {
      const id = feedback.act.source.selector.id;
      const field = `drafts[${id}]`;
      addAwait(field);
      try {
        assertPartsActSource(dir, project, feedback.act, { comparePlan: false });
        moves.push({
          role: 'agent', field, awaits: field,
          command: null,
          act: `Rigging draft ${id} requests changes. Read the owner's exact comments in ${String(feedback.evidence.path)} (sha256 ${String(feedback.evidence.sha256)}), and apply them to the replacement rig output. Preserve the reviewed draft and evidence.`,
        });
      } catch (error) {
        if (!(error instanceof Refusal)) throw error;
        moves.push({ role: 'agent', field, awaits: field, command: null, act: `${error.code} ${error.message}. For a current Parts record, use the checked Parts assemble output (normally outputs/parts.next) for --from and the assembly config named by its run.json for --config, not a later rig-only config. See rig-create record parts --help.` });
      }
      return { schema: NEXT_SCHEMA, project_id: String(project.name ?? ''), stage, effective_stage: effectiveStage,
        accepted: false, refusals, ...warningFields, awaits: awaitsList, moves };
    }
  }
  // The check owns bounce/withdrawal/answer logic; consume its open findings.
  const openPostFeedback = !numberedReadOnly && report.warnings.some(finding => finding.code === 'FEEDBACK_OPEN'
    && report.feedback.some(summary => summary.verdict === finding.path
      && versions.find(version => version.n === summary.version)?.kind === 'post'));
  if (openPostFeedback) {
    const previousMoves = moves.length;
    if (compositionReady && effectiveStage === 'direction-review' && optionPublicationStage(project, effectiveStage, now) === 'post-interview') {
      const pendingPostItems = allItems.filter(item => item.kind === 'post' && liveQuestion(item) && pendingInterviewOptions(item));
      const questions = interviewQuestionMoves(dir, pendingPostItems, effectiveStage);
      for (const question of questions) addAwait(question.awaits);
      moves.push(...questions);
    }
    if (moves.length === previousMoves && !currentPath) {
      const missingApprovals = missingDirectionStepApprovals(project, allItems);
      if (missingApprovals.length > 0) {
        const target = 'signoffs[stage=post-interview]';
        const ids = missingApprovals.join(',');
        addAwait(target);
        moves.push({ role: 'human', field: 'signoffs', awaits: target,
          command: `rig-create signoff post-interview ${shellWord(dir)} --steps ${ids} ${OWNER_CHAT_COMMAND_FLAGS}`,
          act: `Re-approve the post-interview steps ${missingApprovals.join(', ')} before writing the replacement post.` });
      }
    }
    if (moves.length > previousMoves) return { schema: NEXT_SCHEMA, project_id: String(project.name ?? ''), stage, effective_stage: effectiveStage, accepted: false, refusals, ...warningFields, awaits: awaitsList, moves: runnableNextMoves(dir, project, effectiveStage, moves) };
  }
}
