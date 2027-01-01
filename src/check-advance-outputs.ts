import type { RecordFinding } from './check-project-record.ts';
import { asArray, isObject } from './review-versions.ts';
import { shellWord } from './shell-word.ts';
import type { JsonObject } from './templates.ts';

export const ADVANCE_STALE_PARTS_SINCE = '2026-12-04T04:00:00Z';

interface AdvanceContext {
  dir: string;
  project: JsonObject;
  stage: string;
  refusals: RecordFinding[];
}

interface OutputEvidence {
  forwardWrite?: boolean;
  order: string;
  advanceAt: number;
  current: JsonObject;
  incompleteCode: string;
  physicsStep: string;
  partsRoot: string;
  needsOutput?: (kind: 'parts' | 'motion', pendingOnly?: boolean) => boolean;
  directionFinding: () => RecordFinding | undefined;
  partsFinding: () => RecordFinding | undefined;
  motionNeedsRender: () => boolean;
  hasNumberedOutputs: (project: JsonObject) => boolean;
  checkAcceptance: (from: string, acceptance: JsonObject | undefined) => void;
}

/** Recheck current output obligations when crossing a stage boundary or reading acceptance. */
export function checkAdvanceOutputs(ctx: AdvanceContext, evidence: OutputEvidence): void {
  const { dir, project, stage, refusals } = ctx;
  const { advanceAt, current, needsOutput, forwardWrite } = evidence;
  if (forwardWrite && stage === 'direction') {
    const move = asArray(project.advances).at(-1);
    if (isObject(move) && move.order === evidence.order && move.stage === stage) {
      const finding = evidence.directionFinding();
      if (needsOutput && move.from_stage === 'motion' && advanceAt >= Date.parse(ADVANCE_STALE_PARTS_SINCE)) {
        const incomplete = refusals.findIndex(row => row.code === evidence.incompleteCode
          && (row.path === `plan.steps[${evidence.physicsStep}].status` || row.path === 'plan.steps[motion].status'));
        const parts = current.parts;
        // Compact rig and motion rows become pending when their recorded Parts are stale.
        if (incomplete >= 0 && isObject(parts) && parts.adopted === undefined
          && needsOutput('parts', true)
          && evidence.partsFinding()?.code === 'JOB_PUBLICATION_INVALID') {
          refusals.splice(incomplete, 0, { code: 'OUTPUT_STALE', path: 'current.parts',
            message: `current.parts: ${evidence.partsRoot} is stale. Run rig-create next ${shellWord(dir)} and follow its Parts rebuild: rig-parts assemble, rig-parts check-parts, then rig-create record parts.` });
        }
      }
      if (finding && !refusals.includes(finding)) refusals.push(finding);
      if (!finding && evidence.motionNeedsRender()) {
        refusals.push({ code: 'JOB_PUBLICATION_INVALID', path: 'current.motion',
          message: 'current.motion: render and record motion after the amendment before advancing to direction' });
      }
    }
  }
  if (needsOutput && forwardWrite) {
    const move = asArray(project.advances).at(-1);
    const kind = stage === 'rigging' ? 'parts' : stage === 'direction' ? 'motion' : undefined;
    if (kind && isObject(move) && move.order === evidence.order && move.stage === stage
      && needsOutput(kind)
      && !refusals.some(finding => finding.code === 'JOB_PUBLICATION_INVALID' && finding.path === `current.${kind}`)) {
      refusals.push({ code: 'JOB_PUBLICATION_INVALID', path: `current.${kind}`,
        message: `current.${kind}: the plan needs fresh valid output before advancing to ${stage}; rebuild and run rig-create record ${kind}` });
    }
  }
  if (stage === 'accepted') {
    const move = asArray(project.advances).findLast(entry => isObject(entry) && entry.stage === 'accepted');
    const acceptance = isObject(move) ? move : undefined;
    // Adopted outputs keep their numbered build dates, so they do not date the current path.
    const acceptedAt = Date.parse(String(acceptance?.at));
    const hadCurrentOutputs = isObject(project.current) && Object.values(project.current)
      .some(output => isObject(output) && output.adopted === undefined && Date.parse(String(output.at)) <= acceptedAt);
    if (forwardWrite || hadCurrentOutputs || !evidence.hasNumberedOutputs(project)) {
      evidence.checkAcceptance(typeof acceptance?.from_stage === 'string' ? acceptance.from_stage : stage, acceptance);
    }
  }
}
