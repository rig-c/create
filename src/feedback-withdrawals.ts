import { isHuman, type FeedbackFinding, type FeedbackReaders, type VersionRec } from './feedback-references.ts';
import type { Json, JsonObject } from './templates.ts';

interface WithdrawalChecks extends FeedbackReaders {
  readonly isCurrentPath: () => boolean;
  readonly ownerChatAuthorityFinding: (record: JsonObject, path: string, words: Json) => FeedbackFinding | undefined;
}

export const FEEDBACK_WITHDRAWALS_FIELD = 'feedback_withdrawals';
const FEEDBACK_WITHDRAWAL_KEYS = new Set(['version', 'verdict', 'by', 'at', 'owner_words', 'said_at', 'relayed_by', 'source']);

export function collectFeedbackWithdrawals(
  project: JsonObject,
  versions: readonly VersionRec[],
  answeredBy: ReadonlyMap<string, number[]>,
  currentRefs: ReadonlyMap<string, string>,
  directionAt: number,
  refusals: FeedbackFinding[],
  now: number,
  { asArray, asString, isObject, isCurrentPath, ownerChatAuthorityFinding }: WithdrawalChecks,
): Set<string> {
  const valid = new Set<string>();
  const rawList = project[FEEDBACK_WITHDRAWALS_FIELD];
  if (rawList === undefined) return valid;
  const push = (code: string, path: string, message: string): void => {
    refusals.push({ code, path, message });
  };
  const remedy = 'record withdrawals with rig-create feedback withdraw <N>:<K> --by <owner> --owner-chat <words file> --said-at <ISO> --relayed-by <operator>';
  if (!Array.isArray(rawList)) {
    push('FEEDBACK_WITHDRAWAL_INVALID', FEEDBACK_WITHDRAWALS_FIELD, `${FEEDBACK_WITHDRAWALS_FIELD}: expected an array; ${remedy}`);
    return valid;
  }
  const currentPath = isCurrentPath();
  if (rawList.length > 0 && !currentPath) {
    push('FEEDBACK_WITHDRAW_NOT_CURRENT', `${FEEDBACK_WITHDRAWALS_FIELD}[0]`, `${FEEDBACK_WITHDRAWALS_FIELD}[0]: feedback withdraw applies only to current-path projects; adopt current outputs before withdrawing a direction verdict`);
  }
  const seen = new Map<string, number>();
  for (const [index, raw] of rawList.entries()) {
    const path = `${FEEDBACK_WITHDRAWALS_FIELD}[${index}]`;
    if (!isObject(raw)) {
      push('FEEDBACK_WITHDRAWAL_INVALID', path, `${path}: expected an object; ${remedy}`);
      continue;
    }
    const chatFinding = ownerChatAuthorityFinding(raw, path, raw.owner_words);
    if (chatFinding) {
      push(chatFinding.code, chatFinding.path, chatFinding.message);
      continue;
    }
    if (Object.keys(raw).some(key => !FEEDBACK_WITHDRAWAL_KEYS.has(key))
      || typeof raw.version !== 'number' || !Number.isSafeInteger(raw.version) || raw.version < 1
      || typeof raw.verdict !== 'number' || !Number.isSafeInteger(raw.verdict) || raw.verdict < 0) {
      push('FEEDBACK_WITHDRAWAL_INVALID', path, `${path}: expected { version, verdict } with a positive version, zero-based verdict index and relayed owner chat; ${remedy}`);
      continue;
    }
    const withdrawnAt = Date.parse(String(raw.at));
    if (!Number.isFinite(withdrawnAt) || withdrawnAt > now) {
      push('FEEDBACK_WITHDRAWAL_INVALID', path, `${path}: withdrawal timestamp ${JSON.stringify(raw.at)} cannot be in the future; ${remedy}`);
      continue;
    }
    if (!currentPath) continue;
    const targetVersionNum = raw.version;
    const targetVerdictIdx = raw.verdict;
    const key = `${targetVersionNum}:${targetVerdictIdx}`;
    const targetLabel = `versions[v${targetVersionNum}].verdicts[${targetVerdictIdx}]`;
    const prior = seen.get(key);
    if (prior !== undefined) {
      push('FEEDBACK_NOT_OPEN', path, `${path}: ${targetLabel} is already withdrawn at ${FEEDBACK_WITHDRAWALS_FIELD}[${prior}]; withdraw each open direction verdict once`);
      continue;
    }
    const matchingVersions = versions.filter(v => v.n === targetVersionNum);
    const targetVersion = matchingVersions.length === 1 ? matchingVersions[0] : undefined;
    const targetVerdict = targetVersion ? asArray(targetVersion.record.verdicts)[targetVerdictIdx] : undefined;
    if (!targetVersion || !isObject(targetVerdict)) {
      push('FEEDBACK_NOT_OPEN', path, `${path}: ${targetLabel} does not exist; withdrawal is only for retained open numbered direction-review verdicts. Name one with <N>:<K>`);
      continue;
    }
    if (targetVersion.record.kind !== 'post' || targetVerdict.review !== 'direction-review') {
      push('FEEDBACK_NOT_OPEN', path, `${path}: ${targetLabel} is not a direction-review verdict on a post version; parts and rig feedback are out of scope`);
      continue;
    }
    if (targetVerdict.verdict !== 'bounced' || !isHuman(asString(targetVerdict.by))) {
      push('FEEDBACK_NOT_OPEN', path, `${path}: ${targetLabel} is not a human bounced verdict; only an open human direction bounce can be withdrawn`);
      continue;
    }
    const laterAccepted = asArray(targetVersion.record.verdicts)
      .slice(targetVerdictIdx + 1)
      .some(later => isObject(later) && later.review === 'direction-review' && later.verdict === 'accepted' && isHuman(asString(later.by)));
    if (laterAccepted) {
      push('FEEDBACK_NOT_OPEN', path, `${path}: ${targetLabel} was already withdrawn by a later acceptance on v${targetVersionNum}`);
      continue;
    }
    const verdictAt = Date.parse(asString(targetVerdict.at) ?? '');
    const answeredVersions = answeredBy.get(key) ?? [];
    const answeredInCurrent = currentRefs.has(key) && verdictAt <= directionAt;
    if (answeredVersions.length > 0 || answeredInCurrent) {
      const who = answeredVersions.length > 0 ? answeredVersions.map(n => `v${n}`).join(', ') : 'current.direction';
      push('FEEDBACK_ALREADY_ANSWERED', path, `${path}: ${targetLabel} is already answered by ${who}; keep the recorded answer instead of withdrawing the verdict`);
      continue;
    }
    if (versions.some(x => x.n > targetVersionNum)) {
      push('FEEDBACK_NOT_OPEN', path, `${path}: ${targetLabel} is no longer open because a later numbered version was built without answering it`);
      continue;
    }
    if (Number.isFinite(verdictAt) && withdrawnAt < verdictAt) {
      push('FEEDBACK_WITHDRAWAL_INVALID', path, `${path}: withdrawal at ${String(raw.at)} precedes ${targetLabel} at ${String(targetVerdict.at)}; ${remedy}`);
      continue;
    }
    seen.set(key, index);
    valid.add(key);
  }
  return valid;
}
