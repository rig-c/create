import { asArray, isObject, type Ctx, type Finding } from './check-context.ts';
import { itemFor } from './check-interview.ts';
import { answerValueCandidates, pushDatedValueFindings } from './answer-value-candidates.ts';
import { refuse } from './refusal.ts';
import { type Json, type JsonObject } from './templates.ts';

/** Records dated from this day refuse an invalid turn `body`; earlier records WARN (#1000, #1003). */
export const TURN_BODY_SINCE = '2026-11-25T00:00:00Z';

/** Every `turn` value that Create's readers accept (`depthAnswer`, `turnBodyFindings`, `TURN_OPTIONS`). */
export const ACCEPTED_TURN_VALUES = [
  { mode: 'fixed' },
  { mode: 'depth' },
  { mode: 'depth', body: true },
] as const;

export function isAcceptedTurnValue(value: Json | undefined): boolean {
  if (!isObject(value)) return false;
  const keys = Object.keys(value);
  if (keys.length === 1 && keys[0] === 'mode') return value.mode === 'fixed' || value.mode === 'depth';
  return keys.length === 2 && Object.hasOwn(value, 'mode') && Object.hasOwn(value, 'body')
    && value.mode === 'depth' && value.body === true;
}

function turnValueCandidates(answer: JsonObject, itemPath: string) {
  const pendingOther = answer.value === null && isObject(answer.choice)
    && asArray(answer.asks).some(ask => isObject(ask) && ask.state === 'other-pending');
  return answerValueCandidates(answer, itemPath).filter(candidate => !(pendingOther && candidate.kind === 'value'));
}

function isBodyOnlyMismatch(value: Json | undefined): boolean {
  return isObject(value) && Object.hasOwn(value, 'body') && !(value.body === true && value.mode === 'depth')
    && Object.keys(value).every(key => key === 'mode' || key === 'body')
    && (!Object.hasOwn(value, 'mode') || value.mode === 'fixed' || value.mode === 'depth');
}

/** Invalid `body` findings on one `turn` answer, each with the `at` of the record that carries it. */
export function turnBodyFindings(answer: JsonObject, itemPath: string): { finding: Finding; at: Json | undefined }[] {
  const findings: { finding: Finding; at: Json | undefined }[] = [];
  for (const { value, path, at } of turnValueCandidates(answer, itemPath)) {
    if (!isObject(value) || !Object.hasOwn(value, 'body')) continue;
    if (value.body === true && value.mode === 'depth') continue;
    const bodyPath = `${path}.body`;
    findings.push({ at, finding: {
      code: 'TURN_BODY_VALUE_INVALID',
      path: bodyPath,
      message: `${bodyPath}: turn value accepts body only as true together with mode "depth" (got body ${JSON.stringify(value.body ?? null)} with mode ${JSON.stringify(value.mode ?? null)}); record { "mode": "depth", "body": true } for head and body, { "mode": "depth" } for head-only, or { "mode": "fixed" } for a fixed view`,
    } });
  }
  return findings;
}

/** Unknown `turn` value findings on one `turn` answer, each with the `at` of the record that carries it. */
export function turnUnknownValueFindings(answer: JsonObject, itemPath: string): { finding: Finding; at: Json | undefined }[] {
  const accepted = ACCEPTED_TURN_VALUES.map(entry => JSON.stringify(entry)).join(', ');
  const findings: { finding: Finding; at: Json | undefined }[] = [];
  for (const { value, path, at } of turnValueCandidates(answer, itemPath)) {
    if (isAcceptedTurnValue(value) || isBodyOnlyMismatch(value)) continue;
    findings.push({ at, finding: {
      code: 'TURN_VALUE_UNKNOWN',
      path,
      message: `${path}: value ${JSON.stringify(value ?? null)} is none of ${accepted}; record { "mode": "fixed" } for a fixed view, { "mode": "depth" } for a head-only turn, or { "mode": "depth", "body": true } for a head-and-body turn`,
    } });
  }
  return findings;
}

/** Writers refuse an invalid or unknown `turn` value they are about to record, whatever the clock: a new write is always current. */
export function assertTurnBody(itemId: string, answer: JsonObject, itemPath: string): void {
  if (itemId !== 'turn') return;
  const first = [...turnUnknownValueFindings(answer, itemPath), ...turnBodyFindings(answer, itemPath)][0];
  if (first) refuse(first.finding.code, first.finding.message);
}

/**
 * Validate the `turn` guide value, delegated decision, and additions against the accepted values and `body` rule.
 * Each value is dated by its own record (`at` of the answer, the agent decision, or the addition, falling back to the answer's).
 * From the corresponding `*_SINCE` date, or with no readable date, the finding refuses; earlier records WARN with the same code.
 */
export function checkTurnValue(ctx: Ctx): void {
  const item = itemFor(ctx, 'turn');
  if (item === undefined) return;
  const answer = item.state.state === 'user' || item.state.state === 'delegated'
    ? item.state.answer
    : isObject(item.raw) ? item.raw : null;
  if (answer === null) return;
  const remedy = 'record a valid turn value with the next answer or decision';
  pushDatedValueFindings(ctx, turnBodyFindings(answer, item.path), remedy, TURN_BODY_SINCE);
  pushDatedValueFindings(ctx, turnUnknownValueFindings(answer, item.path), remedy);
}
