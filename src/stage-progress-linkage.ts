import { isObject } from './review-versions.ts';
import type { ProgressStep } from './stage-progress-history.ts';
import { eventTime } from './stage-move-linkage.ts';
import { RECORDED_STEP_STATUSES, type RecordedStepStatus } from './stage-step-transition.ts';
import type { Json, JsonObject } from './templates.ts';

interface StepEvents {
  reopenResets: readonly { index: number; at: number }[];
  amendResets: readonly number[];
  allowedResets: readonly number[];
  arrivals: readonly number[];
}

/** Replay one validated step journal, including snapshots at each reopen. */
export function checkStepLinkage(
  step: ProgressStep, history: JsonObject[], reopens: Json[], compact: boolean,
  { reopenResets, amendResets, allowedResets, arrivals }: StepEvents,
  push: (code: string, path: string, why: string, after: number) => void,
): void {
  const resetsExcept = (reopen: number): number[] =>
    [...reopenResets.filter(r => r.index !== reopen).map(r => r.at), ...amendResets].filter(Number.isFinite);
  const resets = resetsExcept(-1);
  const after = (until: number, previous: number, events = resets): number => Math.max(previous, ...[...events, ...arrivals].filter(t => t <= until));
  // A reset strictly between two entries forces pending; one tied with an entry may fall on either side.
  const reset = (possible: Set<string>, from: number, to: number, events = resets): Set<string> => {
    const between = events.filter(r => r >= from && r <= to);
    if (between.some(r => r > from && r < to)) return new Set(['pending']);
    return between.length > 0 || allowedResets.some(r => r >= from && r <= to) ? new Set([...possible, 'pending']) : possible;
  };
  let possible = new Set(['pending']);
  let previous = -Infinity;
  for (const [index, entry] of history.entries()) {
    const path = `${step.path}.status_history[${index}]`;
    const at = eventTime(entry.at);
    if (at < previous) push('STEP_STATUS_UNLINKED', path, `is dated before status_history[${index - 1}]`, previous);
    else {
      possible = reset(possible, previous, at);
      if (!possible.has(String(entry.from_status))) push('STEP_STATUS_UNLINKED', path, `from_status ${String(entry.from_status)} does not follow ${[...possible].join(' or ')}, the status before it`, after(at, previous));
    }
    possible = new Set([String(entry.status)]);
    previous = Math.max(previous, at);
  }
  possible = reset(possible, previous, Infinity);
  const { status } = step.record;
  const current = status === undefined && !compact ? 'pending' : status;
  if (typeof current === 'string' && RECORDED_STEP_STATUSES.includes(current as RecordedStepStatus) && !possible.has(current)) {
    push('STEP_STATUS_UNLINKED', `${step.path}.status`, `${current} is not the status its last status_history entry recorded (${[...possible].join(' or ')})`, after(Infinity, previous));
  }
  // A reordered history has no single status at a given time; its break is already reported above.
  if (history.some((raw, index) => index > 0 && eventTime(raw.at) < eventTime(history[index - 1]!.at))) return;
  for (const { index: reopen, at } of reopenResets) {
    const steps = (reopens[reopen] as JsonObject).steps_before;
    if (!Number.isFinite(at) || !Array.isArray(steps)) continue;
    // The reopen writer copies the current, possibly hand-set status, so the reopen itself is not a dating event.
    const events = resetsExcept(reopen);
    for (const [index, raw] of steps.entries()) {
      if (!isObject(raw) || raw.id !== step.id) continue;
      const claimed = raw.status === undefined ? 'pending' : raw.status;
      if (typeof claimed !== 'string' || !RECORDED_STEP_STATUSES.includes(claimed as RecordedStepStatus)) continue;
      // A step with no history before the reopen had no recorded chain then, as #186 leaves a step with no history unjudged.
      // Judging it once a later redo adds history would block that redo with no writer remedy.
      const earlier = history.filter(entry => eventTime(entry.at) < at).at(-1);
      if (earlier === undefined) continue;
      // The chain at the reopen is the last earlier entry's status, then any reset after it.
      const last = eventTime(earlier.at);
      const chained = reset(new Set([String(earlier.status)]), last, at, events);
      // An entry tied in time with the reopen may fall on either side of it.
      const tied = history.filter(entry => eventTime(entry.at) === at);
      for (const entry of tied) chained.add(String(entry.status));
      if (!chained.has(claimed)) {
        push('REOPEN_STEP_UNLINKED', `reopens[${reopen}].steps_before[${index}]`,
          `${step.id} status ${claimed} is not the status its history held at the reopen (${[...chained].join(' or ')})`,
          after(at, last, events));
      }
    }
  }
}
