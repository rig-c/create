/** Comment-only act receipt validation inside `reviewActFindings`. */
import { asArray, isObject } from './check.ts';
import { commentEntryFinding, commentSource } from './comment-record.ts';
import { decodeReviewAct } from './review-act-decode.ts';
import { assertCommentMeshCorrections, reviewActBy } from './review-act-evidence.ts';
import { commentChestAct, commentMeshAct, failure, file, object } from './review-act-model.ts';
import { unambiguousActJson } from './review-act-receipt.ts';
import { bustConfigPath, editableBustConfigPath, frozenBustConfigHash } from './review-bust.ts';
import type { JsonObject } from './templates.ts';

export function checkCommentReceipt(project: JsonObject, entry: JsonObject, seen: Set<string>): void {
  const act = decodeReviewAct(entry.bytes as string, 'comments');
  if (!unambiguousActJson(entry.bytes as string)) failure('REVIEW_ACT_INVALID', 'act is not a JSON object', 'comments');
  if (entry.jobId !== act.jobId || entry.actId !== act.actId) failure('REVIEW_ACT_LEDGER_INVALID', 'receipt identity differs from its act', 'comments');
  const key = JSON.stringify([act.jobId, act.actId]);
  if (seen.has(key)) failure('REVIEW_ACT_REPLAY_CONFLICT', 'duplicate act receipt', 'comments');
  seen.add(key);
  const comments = asArray(project.comments);
  const at = Number.isSafeInteger(entry.comment) && Number(entry.comment) >= 0 ? comments[Number(entry.comment)] : undefined;
  if (Object.keys(entry).some(field => !['schema', 'kind', 'jobId', 'actId', 'bytes', 'sha256', 'comment', 'bust_config'].includes(field))
    || !object(at) || asArray(project.comments).filter(object).filter(row => row.source === commentSource(act)).length !== 1) {
    failure('REVIEW_ACT_LEDGER_INVALID', 'comment receipt must name exactly one comments[] entry made from its act', 'comments');
  }
  const problem = commentEntryFinding(at as JsonObject, act, reviewActBy(act));
  if (problem) failure('REVIEW_ACT_LEDGER_INVALID', `comments[${String(entry.comment)}]: ${problem}`, 'comments');
  if (Object.hasOwn(entry, 'bust_config')) {
    const chest = commentChestAct(act);
    if (!chest || !file(entry.bust_config) || !bustConfigPath(entry.bust_config.path)) {
      failure('REVIEW_ACT_LEDGER_INVALID', 'comment working bust config must record an editable path and its pre-edit SHA-256', 'comments');
    }
    const selector = chest.source.selector;
    if (selector.kind === 'current') {
      if (!editableBustConfigPath(entry.bust_config.path)) {
        failure('REVIEW_ACT_LEDGER_INVALID', 'current rig bust config must be outside the output trees', 'comments');
      }
    } else {
      const version = asArray(project.versions).filter(isObject)
        .find(row => row.kind === 'rig' && row.n === selector.version);
      if (!version || entry.bust_config.sha256 !== frozenBustConfigHash(version)) {
        failure('REVIEW_ACT_LEDGER_INVALID', 'comment working bust config binding differs from the rig registration', 'comments');
      }
    }
  }
  const mesh = commentMeshAct(act);
  if (mesh) assertCommentMeshCorrections(project, mesh);
}
