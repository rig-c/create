/** Item-level option/delegation state predicates shared across check and next. */
import { type Item } from './check-context.ts';
import { isDecision } from './check-interview.ts';
import { asArray, isObject } from './review-versions.ts';
import type { JsonObject } from './templates.ts';

export function pendingInterviewOptions(item: Item): JsonObject | undefined {
  const binding = item.record.pending_options;
  return isObject(binding) ? binding : undefined;
}

export function pendingInterviewOptionsPath(item: Item): string {
  return item.path.replace(/\.(answer|guide)$/, '.pending_options');
}

export function hasPendingOther(item: Item): boolean {
  const answer = item.state.state === 'user' || item.state.state === 'delegated'
    ? item.state.answer
    : isObject(item.raw) ? item.raw : null;
  return answer !== null && asArray(answer.asks).some(ask => isObject(ask) && ask.state === 'other-pending');
}

export function isUndecidedDelegation(item: Item): boolean {
  if (item.state.state === 'delegated') return !item.state.decided;
  if (item.state.state === 'user') {
    return (Object.hasOwn(item.state.answer, 'agent_decision')
      || asArray(item.state.answer.asks).some(a => isObject(a) && a.state === 'delegated'))
      && !isDecision(item.state.answer.agent_decision);
  }
  return false;
}
