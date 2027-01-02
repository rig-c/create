/** Shared candidate walker and contract-date splitter for code-read interview answer values. */
import type { Ctx, Finding } from './check-context.ts';
import type { Json, JsonObject } from './templates.ts';

/** Records dated from this day refuse an unknown `turn` value or step-plan `meshes` key; earlier records WARN (#1322). */
export const INTERVIEW_DECISION_VALUE_SINCE = '2026-12-03T00:00:00Z';

export interface AnswerValueCandidate {
  readonly kind: 'value' | 'agent_decision' | 'addition';
  readonly value: Json | undefined;
  readonly path: string;
  readonly at: Json | undefined;
}

const isRecord = (value: Json | undefined): value is JsonObject =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

/**
 * Walk `value`, `agent_decision.value`, and `additions[].value` on one answer record,
 * pairing each candidate with its JSON path and record timestamp.
 */
export function answerValueCandidates(answer: JsonObject, itemPath: string): AnswerValueCandidate[] {
  const candidates: AnswerValueCandidate[] = [];
  if ('value' in answer) {
    candidates.push({ kind: 'value', value: answer.value, path: `${itemPath}.value`, at: answer.at });
  }
  if (isRecord(answer.agent_decision) && 'value' in answer.agent_decision) {
    candidates.push({
      kind: 'agent_decision',
      value: answer.agent_decision.value,
      path: `${itemPath}.agent_decision.value`,
      at: answer.agent_decision.at,
    });
  }
  const additions = Array.isArray(answer.additions) ? answer.additions : [];
  additions.forEach((add, index) => {
    if (isRecord(add) && 'value' in add) {
      candidates.push({
        kind: 'addition',
        value: add.value,
        path: `${itemPath}.additions[${index}].value`,
        at: 'at' in add ? add.at : answer.at,
      });
    }
  });
  return candidates;
}

/**
 * Route each dated finding to `warnings` before `since` (with the standard pre-cutoff suffix)
 * and to `refusals` at or after `since` (or when `at` is missing/unreadable).
 */
export function pushDatedValueFindings(
  ctx: Pick<Ctx, 'refusals' | 'warnings'>,
  entries: readonly { finding: Finding; at: Json | undefined }[],
  remedy: string,
  since = INTERVIEW_DECISION_VALUE_SINCE,
): void {
  const cutoff = Date.parse(since);
  for (const { finding, at } of entries) {
    const time = typeof at === 'string' ? Date.parse(at) : NaN;
    if (Number.isFinite(time) && time < cutoff) {
      ctx.warnings.push({
        ...finding,
        message: `${finding.message}; record dated ${String(at)} predates ${since}, so preserve it and ${remedy}`,
      });
    } else {
      ctx.refusals.push(finding);
    }
  }
}
