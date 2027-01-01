export const PLAN_STEP_ANSWER_SINCE = '2026-11-22T00:00:00Z';

/** An undated current answer cannot erase dated history. Both may be absent in old records. */
export function firstPlanAnswerDate(current: number, prior: readonly number[]): number {
  let first = Number.isFinite(current) ? current : Infinity;
  for (const at of prior) {
    if (at < first) first = at;
  }
  return first;
}

/** A shared rigging edit date can prove staleness, but it cannot date one step. */
export function draftOrderFinding(path: string, latest: { path: string; at: number; historical: boolean },
  { stamp, revision, rigging }: { stamp: number; revision: number; rigging: number }) {
  const known = Number.isFinite(stamp) ? stamp : revision;
  const at = Number.isFinite(known) ? known : rigging;
  if (Number.isFinite(known) && at >= latest.at) return;
  const proof = Number.isFinite(stamp) ? `${path}.drafted_at`
    : Number.isFinite(revision) ? 'last same-id plan.replaced revision'
    : 'plan.rigging_drafted_at (latest rigging plan edit)';
  const basis = `${latest.path}${latest.historical ? ' first recorded answer at' : '.at'} ${new Date(latest.at).toISOString()}`;
  if (at < latest.at) {
    return {
      warning: latest.at < Date.parse(PLAN_STEP_ANSWER_SINCE),
      code: 'PLAN_STEP_PREDATES_ANSWER',
      message: `${path}: ${proof} at ${new Date(at).toISOString()} precedes ${basis}`,
    };
  }
  const evidence = Number.isFinite(rigging) ? `${proof} at ${new Date(rigging).toISOString()} does not date this step`
    : 'no per-step draft or revision date is recorded';
  return {
    warning: true,
    code: 'PLAN_STEP_DRAFT_DATE_UNKNOWN',
    message: `${path}: ${evidence} to compare with ${basis}`,
  };
}
