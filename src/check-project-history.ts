import type { RecordFinding } from './check-project-record.ts';

interface HistoricalSignoff {
  index: number;
  stage: string;
  at: number;
  checkpoint: string | null;
}

export function historicalSignoffs<S extends HistoricalSignoff>(
  records: S[], stages: readonly string[], refusals: RecordFinding[],
): S[] {
  return records.filter(s => {
    if (stages.includes(s.stage)) return true;
    const path = `signoffs[${s.index}]`;
    refusals.push({ code: 'SIGNOFF_UNKNOWN_STAGE', path, message: `${path}: unknown stage ${s.stage}; use a known stage` });
    return false;
  });
}

/** Validate superseded checkpoints and date the first bar against the same set of steps. */
export function firstCheckpointTime(
  historySignoffs: HistoricalSignoff[], live: HistoricalSignoff[],
  knownSteps: { id: string; phase: 'rig' | 'post' }[], planApprovedAt: string | null,
  stageOfStep: (phase: 'rig' | 'post', id: string) => string, refusals: RecordFinding[],
): number {
  let firstBarAt = Infinity;
  for (const s of historySignoffs) {
    if (s.checkpoint === null) continue;
    const found = knownSteps.some(step => step.id === s.checkpoint
      && (s.stage === stageOfStep(step.phase, step.id) || (planApprovedAt !== null && s.stage === stageOfStep(step.phase, ''))));
    if (found && Number.isFinite(s.at)) firstBarAt = Math.min(firstBarAt, s.at);
    if (!found && !live.includes(s)) {
      const path = `signoffs[${s.index}]`;
      refusals.push({ code: 'SIGNOFF_UNKNOWN_CHECKPOINT', path, message: `${path}: historical checkpoint ${s.checkpoint} names no step in ${s.stage}; restore the original signature` });
    }
  }
  return firstBarAt;
}
