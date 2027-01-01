import { asArray, isObject } from './check-context.ts';
import { isPublishAdvanceStage } from './job-advance.ts';
import { numberedVerdictUnavailable, OWNER_CHAT_COMMAND_FLAGS } from './next-layers-parts.ts';
import { reopenLapseWarnings } from './reopen-lapses.ts';
import type { NextLapse, NextMove, NextReviewAct } from './next-report.ts';
import type { JsonObject } from './templates.ts';
import { numberedReviewKind, signoffAt, type historicalApprovals } from './next-derive-lapses-history.ts';
import { isCurrentProject } from './current.ts';
import { correctionApprovalFindings } from './corrections.ts';
import { shellWord } from './shell-word.ts';
import { Refusal } from './refusal.ts';
import { selectSignoffTarget } from './signoff-target.ts';
import type { DerivationContext, StageWork } from './next-derive-context.ts';

export function currentReviewKind(stage: 'rig-review' | 'direction-review'): 'rig' | 'direction' {
  return stage === 'rig-review' ? 'rig' : 'direction';
}

function currentReviewOutput(dir: string, project: JsonObject, stage: 'rig-review' | 'direction-review'): boolean {
  try { return selectSignoffTarget(dir, project, stage) !== undefined; }
  catch (error) {
    if (!(error instanceof Refusal)) throw error;
    return false;
  }
}

export function ownerChatSignoffCommand(dir: string, project: JsonObject, act: NextReviewAct, writer: string): string | undefined {
  if (act.kind !== 'signoff') return;
  if (isCurrentProject(project) && isPublishAdvanceStage(act.stage)) {
    if (!currentReviewOutput(dir, project, act.stage) || correctionApprovalFindings(project, act.stage).length > 0) return;
    return `rig-create ${writer} ${shellWord(dir)} ${OWNER_CHAT_COMMAND_FLAGS}`;
  }
  if (['interview', 'plan-approved', 'rigging-interview', 'post-interview'].includes(act.stage)) {
    return `rig-create ${writer} ${shellWord(dir)} ${OWNER_CHAT_COMMAND_FLAGS}`;
  }
}

export function numberedStageSignoffMove(dir: string, stage: string, effectiveStage: string, move: NextMove): NextMove {
  if (stage !== effectiveStage || move.unanswered_by_record
    || !['interview', 'plan-approved', 'rigging-interview', 'post-interview'].includes(stage)) return move;
  return { ...move, command: `rig-create signoff ${stage} ${shellWord(dir)} ${OWNER_CHAT_COMMAND_FLAGS}`,
    act: 'Relay the owner chat signoff with exact words, owner date and relay identity.' };
}

interface ReopenRoutes extends ReturnType<typeof historicalApprovals> {
  recordedLapseTargets: Set<string>;
  stageHasPendingOptions: boolean;
  withdrawnCheckpoint: (id: string) => boolean;
  addCurrentReviewSignoff: (stage: string, field?: string, lapse?: NextLapse) => void;
}

export function deriveReopenLapses(context: DerivationContext, work: StageWork, routes: ReopenRoutes): void {
  const { dir, project, effectiveStage, currentPath, numberedReadOnly } = context;
  const { moves, addAwait, hasStaleApprovalStep } = work;
  const { recordedLapseTargets, stageHasPendingOptions, withdrawnCheckpoint, addCurrentReviewSignoff,
    isHistoryVersion, hasHistorySignoffTarget } = routes;
  for (const warning of reopenLapseWarnings(project)) {
    // The warning names its source after the checkpoint label and before the remedy.
    const reopenMatch = [...warning.message.matchAll(/\(reopens\[(\d+)\]\);/g)].at(-1);
    if (!reopenMatch) continue;
    const reopenIdx = Number(reopenMatch[1]);
    const reopenEntry = asArray(project.reopens)[reopenIdx];
    const reopenId = isObject(reopenEntry) && typeof reopenEntry.id === 'string' ? reopenEntry.id : undefined;
    const reopenField = `reopens[${reopenIdx}]`;

    if (warning.code === 'REOPEN_SIGNOFF_LAPSED') {
      const signoffEntry = signoffAt(project, warning.path);
      const lapsedStage = typeof signoffEntry?.stage === 'string' ? signoffEntry.stage : effectiveStage;
      const checkpoint = typeof signoffEntry?.checkpoint === 'string' ? signoffEntry.checkpoint : null;
      if (currentPath) continue;
      if (hasStaleApprovalStep(lapsedStage, checkpoint)) continue;
      if (checkpoint !== null && withdrawnCheckpoint(checkpoint)) continue;
      if (checkpoint === null && lapsedStage === effectiveStage && stageHasPendingOptions) continue;
      if (!numberedReadOnly && checkpoint === null && isPublishAdvanceStage(lapsedStage)) {
        addCurrentReviewSignoff(lapsedStage, reopenField, { code: warning.code, source_field: reopenField,
          target_field: warning.path, ...(reopenId ? { reopen_id: reopenId } : {}), message: warning.message });
        continue;
      }
      if (checkpoint === null && hasHistorySignoffTarget(lapsedStage, signoffEntry)) continue;
      const awaitTarget = checkpoint
        ? `signoffs[checkpoint=${checkpoint}]`
        : `signoffs[stage=${lapsedStage}]`;
      addAwait(awaitTarget);
      recordedLapseTargets.add(awaitTarget);
      const lapse = {
        code: warning.code,
        source_field: reopenField,
        target_field: warning.path,
        ...(reopenId ? { reopen_id: reopenId } : {}),
        message: warning.message,
      };
      if (checkpoint !== null) {
        moves.push({
          role: 'human',
          field: reopenField,
          awaits: awaitTarget,
          command: null,
          act: `${warning.code}: ${warning.message}`,
          lapse,
        });
      } else if (numberedReadOnly && (lapsedStage === 'parts-review' || numberedReviewKind(lapsedStage) !== undefined)) {
        const detail = `The ${lapsedStage} signoff at ${warning.path} lapsed after ${reopenField}${reopenId ? ` (${reopenId})` : ''} (${warning.code}).`;
        moves.push({
          ...numberedVerdictUnavailable(reopenField, awaitTarget, detail),
          lapse: { ...lapse, message: detail },
        });
      } else {
        moves.push(numberedStageSignoffMove(dir, lapsedStage, effectiveStage, {
          role: 'human',
          field: reopenField,
          awaits: awaitTarget,
          command: null,
          act: `numbered stage ${lapsedStage} approval lapsed (${warning.path}, lapsed by ${reopenField}${reopenId ? ` ${reopenId}` : ''}: ${warning.code}); use Create 1.27.x to keep writing, or adopt (docs/PROJECT.md#adopting-existing-numbered-outputs)`,
          lapse,
        }));
      }
    } else if (numberedReadOnly && warning.code === 'REOPEN_VERDICT_LAPSED') {
      const vMatch = /^versions\[v(\d+)\]\.verdicts\[(\d+)\]$/.exec(warning.path);
      if (!vMatch) continue;
      const n = Number(vMatch[1]);
      // A warning locates its version by number. Never guess v1 or choose
      // whichever of two conflicting rows appeared first.
      if (!Number.isSafeInteger(n) || n < 1) continue;
      const matches = asArray(project.versions).filter(isObject).filter(v => v.n === n);
      const version = matches[0];
      if (matches.length !== 1 || !version || isHistoryVersion(n)) continue;
      const verdict = asArray(version.verdicts)[Number(vMatch[2])];
      if (!isObject(verdict) || typeof verdict.review !== 'string') continue;
      const reviewStage = verdict.review;
      const awaitTarget = `versions[n=${n}].verdicts[review=${reviewStage}]`;
      addAwait(awaitTarget);
      recordedLapseTargets.add(awaitTarget);
      const detail = `The ${reviewStage} verdict at ${warning.path} lapsed after ${reopenField}${reopenId ? ` (${reopenId})` : ''} (${warning.code}).`;
      moves.push({
        ...numberedVerdictUnavailable(reopenField, awaitTarget, detail),
        lapse: {
          code: warning.code,
          source_field: reopenField,
          target_field: warning.path,
          ...(reopenId ? { reopen_id: reopenId } : {}),
          message: detail,
        },
      });
    }
  }
}
