import { resolve } from 'node:path';
import { checkProject, collectItems, interpretProjectStage, isObject, loadCollection, postNotPassed, type CheckReport, type Finding } from './check.ts';
import { recordCheckReads, type CheckRead } from './check-reads.ts';
import { pendingInterviewOptions, pendingInterviewOptionsPath } from './choices.ts';
import { assertCorrectionApproval } from './correction-writers.ts';
import { partsPublicationForSignoff } from './current.ts';
import { acquireBoundJobWrite } from './job-writer.ts';
import { refuseNumberedWriter } from './numbered-retirement.ts';
import { OWNER_CHAT_USAGE, readOwnerChat } from './owner-chat.ts';
import { assertSignoffCandidate } from './parts-signoff.ts';
import { missingPickSignoffSteps, pickSignoffEvidence } from './pick-signoff.ts';
import { readVerbatim } from './record-input.ts';
import { findingKey } from './refusal-baseline.ts';
import { refuse, USAGE_EXIT } from './refusal.ts';
import { SIGNOFF_TARGET_KINDS } from './review-act.ts';
import { readReviewWriteInput } from './review-write-input.ts';
import { assertInterviewRecordSignable } from './signable.ts';
import { selectAnswerHashes, staleSignoffAnswer } from './signoff-answers.ts';
import { signoffOptions } from './signoff-options.ts';
import { signoffPairFinding } from './signoff-pair.ts';
import { signoffSteps } from './signoff-steps.ts';
import { bindRiggingSignoffContext, currentPartsStructureBinding } from './signoff-structure.ts';
import { currentSignoffTimingFinding, selectSignoffTarget } from './signoff-target.ts';
import { writeSignoff } from './signoff-write.ts';
import { hasStageOrder, interviewStageOfGuide, isOpenInterviewStage, PARTS_REVIEW } from './stages.ts';
import { stepHash } from './step-hash.ts';
import type { JsonObject } from './templates.ts';

export { currentPartsStructureBinding } from './signoff-structure.ts';

export const SIGNOFF_HELP = `signoff:
  <stage> [<project dir>]  record a human signature without moving project.stage
  --from-picks            derive a stage signature from recorded owner picks
  --by <who>              the person signing (agent is refused)
  --verbatim-file <file>  UTF-8 words unchanged, or - for stdin (default: stdin)
  --owner-chat <file>     relay exact owner words (excludes --verbatim-file)
                          required when signing current parts, rig or direction
  --said-at <ISO date>    explicit owner clock; at remains the write time
  --relayed-by <who>      operator relaying the owner chat
  --steps <id,id,...>     narrow parts plan, rigging-interview rig steps, or post steps
  --structure-file <path> retained structure decisions snapshot for parts-review
                          current parts default to the snapshot written by structure-snapshot
  --parts-publication <id> bind relayed current.parts words to an acknowledged Review publication
  --json                  print the signature as JSON
  The clock supplies at. With no --steps, signs all steps of the stage's phase.
  Hashes the covered steps. Parts-review validates evidence before recording.`;

export function signoffCommand(args: string[], now: number): { stdout: string; exit: number } {
  const { stage, positional, opts, json } = signoffOptions(args);
  return recordSignoff(stage, positional, opts, json, now);
}

interface PlanResignPreflight {
  readonly clear: readonly Finding[];
  /** The full inventory check, available only on the live project. */
  readonly baseline?: CheckReport;
}

/** Run the candidate gate with a stand-in signature, without writing or inventing an owner act. */
export function assertPlanSignoffCandidate(dir: string, project: JsonObject, stage: string, now: number, resign?: PlanResignPreflight): readonly CheckRead[] {
  return recordSignoff(stage, [stage, dir], { '--by': 'publication-preflight' }, false, now,
    { project: structuredClone(project), resign }).reads ?? [];
}

function recordSignoff(stage: string, positional: string[], opts: Record<string, string>, json: boolean, now: number, preview?: { project: JsonObject; resign?: PlanResignPreflight }): { stdout: string; exit: number; stderr?: string; reads?: readonly CheckRead[] } {
  let by = opts['--by'] ?? '';
  if (opts['--by'] === undefined && !opts['--from-picks']) refuse('SIGNOFF_OPTION_INVALID', 'signoff needs --by', USAGE_EXIT);
  if (by.toLowerCase() === 'agent') refuse('SIGNOFF_NOT_HUMAN', `stage ${stage}: signed by agent`);
  const dir = resolve(positional[1] ?? process.cwd());
  // Preserve input refusal precedence, then read the authoritative record under the lock.
  if (!preview) readReviewWriteInput(dir);
  const release = preview ? () => {} : acquireBoundJobWrite(dir, undefined, true);
  try {
    const input = preview ? undefined : readReviewWriteInput(dir);
    const project = input?.project ?? preview!.project;
    const isReviewStage = stage === PARTS_REVIEW || Object.hasOwn(SIGNOFF_TARGET_KINDS, stage);
    if (isReviewStage && project.current === undefined) {
      if (stage === PARTS_REVIEW) {
        refuseNumberedWriter(`signoff ${stage}`, `record current.parts with rig-create record parts --from <producer out> --config <rig config>, run rig-create structure-snapshot, and relay any owner chat signoff with rig-create signoff parts-review ${OWNER_CHAT_USAGE}`);
      }
      if (stage === 'rig-review') {
        refuseNumberedWriter(`signoff ${stage}`, `record current.rig with rig-create record rig --from <producer out> --config <rig config> and relay any owner chat signoff with rig-create signoff rig-review ${OWNER_CHAT_USAGE}`);
      }
      refuseNumberedWriter(`signoff ${stage}`, 'project.json has no current outputs (current.direction requires recorded current.rig, current.motion and post scene/direction) and numbered direction-review sign-offs are read-only');
    }
    const currentPartsTarget = stage === PARTS_REVIEW && project.current !== undefined;
    const partsPublicationId = opts['--parts-publication'];
    if (partsPublicationId !== undefined && !currentPartsTarget) {
      refuse('SIGNOFF_OPTION_INVALID', '--parts-publication requires signoff parts-review on current.parts', USAGE_EXIT);
    }
    const currentTarget = project.current !== undefined && (currentPartsTarget || Object.hasOwn(SIGNOFF_TARGET_KINDS, stage));
    const chat = readOwnerChat(opts, by, now, currentPartsTarget ? 'project.json.signoffs.parts-review' : 'project.json.signoffs', currentPartsTarget);
    if (currentTarget && !chat) {
      refuse('OWNER_CHAT_REQUIRED', `project.json.signoffs.${stage}: signing a current output requires the owner's relayed words; use ${OWNER_CHAT_USAGE}`, USAGE_EXIT);
    }
    // A plan publication may still display the record while its questions are pending.
    if ((preview === undefined || preview.resign) && isOpenInterviewStage(stage)) {
      const split = hasStageOrder(project);
      const pending = collectItems(project, { collection: loadCollection(dir) }).find(item =>
        interviewStageOfGuide(item.id, item.kind === 'post', split) === stage && pendingInterviewOptions(item));
      if (pending) refuse('SIGNOFF_REASK_PENDING', `project.json.${pendingInterviewOptionsPath(pending)}: ${stage} has a pending option set for ${pending.id}; ask the owner in chat (optionally showing images with rig-create job open --question ${pending.id}) and relay the owner's pick with rig-create interview-answer ${pending.id} --owner-chat before signing`);
    }
    // The record as read: its refusals are the baseline the candidate is judged against below.
    const asRead = preview?.resign?.baseline ?? checkProject(dir, project, { now, readOnly: preview !== undefined, rawStageReport: true });
    const picks = opts['--from-picks'] ? pickSignoffEvidence(dir, project, stage, now) : null;
    if (opts['--from-picks']) {
      const items = collectItems(project, { collection: loadCollection(dir) });
      if (!picks || interpretProjectStage(project, items) !== stage || asRead.effective_stage !== stage) {
        refuse('SIGNOFF_PICKS_REQUIRED', `project.json.review_acts: ${stage} needs a current ingested owner pick for every interview answer; record the picks before signing`);
      }
      by = picks.by;
      const missing = missingPickSignoffSteps(project, stage);
      if (missing.length) refuse('SIGNOFF_PICKS_PLAN_INCOMPLETE', `project.json.plan.steps: add the required steps ${missing.join(', ')} before signing ${stage}`);
    }
    if (picks && stage === 'interview') assertInterviewRecordSignable(project, asRead);
    if (!Array.isArray(project.signoffs)) refuse('SIGNOFF_MALFORMED', 'signoffs must be a list');
    if (opts['--structure-file'] !== undefined && stage !== PARTS_REVIEW) refuse('SIGNOFF_OPTION_INVALID', '--structure-file requires parts-review', USAGE_EXIT);
    const { phase, requested, covered, ids } = signoffSteps(project, stage, opts['--steps'],
      () => postNotPassed({ items: collectItems(project, { collection: loadCollection(dir) }) }));
    const verbatim = preview ? 'Publication preflight stand-in.' : chat ? String(chat.owner_words) : picks ? picks.verbatim : readVerbatim(opts['--verbatim-file'] ?? '-');
    const at = new Date(now).toISOString();
    const hashes: JsonObject = Object.create(null) as JsonObject;
    for (const step of covered) hashes[step.id as string] = stepHash(step);
    const signoff: JsonObject = { stage, checkpoint: null, by, at, verbatim };
    if (picks) signoff.evidence = picks.evidence;
    if (chat) { signoff.source = chat.source!; signoff.said_at = chat.said_at!; signoff.relayed_by = chat.relayed_by!; }
    if (partsPublicationId !== undefined) {
      const selected = partsPublicationForSignoff(dir, project, partsPublicationId, String(chat?.said_at));
      if ('reason' in selected) refuse('SIGNOFF_PARTS_PUBLICATION_INVALID', `signoffs.parts-review.parts_publication: ${selected.reason}`);
      signoff.parts_publication = selected.binding;
    }
    if (phase !== undefined) {
      signoff.steps = ids;
      signoff.step_hashes = hashes;
    }
    const prepare = () => {
      const answerHashes = selectAnswerHashes(dir, project, signoff, picks?.questions);
      if (answerHashes !== undefined) signoff.answer_hashes = answerHashes;
      if (stage === 'rigging-interview') bindRiggingSignoffContext(dir, project, signoff, at);
      assertCorrectionApproval(dir, project, stage, now, signoff);
      const target = selectSignoffTarget(dir, project, stage);
      if (target !== undefined) signoff.target = target;
      if (currentPartsTarget && target !== undefined) {
        signoff.structure = currentPartsStructureBinding(dir, project, target, opts['--structure-file'], now);
      }
      return target;
    };
    // Capture signing evidence, while keeping unrelated producer-output validation outside the record closure.
    const prepared = preview ? recordCheckReads(dir, prepare) : { value: prepare(), reads: [] };
    const timing = currentSignoffTimingFinding(dir, project, signoff, `signoffs[${project.signoffs.length}]`);
    if (timing) refuse(timing.code, timing.message);
    if (chat && currentTarget) signoff.relay_chronology_checked = true;
    project.signoffs.push(signoff);
    const pair = signoffPairFinding(project, signoff, `signoffs[${project.signoffs.length - 1}]`, true);
    if (pair) refuse(pair.code, pair.message);
    const candidateRefusals = assertSignoffCandidate(dir, asRead, project, signoff, covered, now);
    if (preview?.resign) {
      const clear = preview.resign.clear ?? asRead.refusals.filter(finding => {
        const stale = staleSignoffAnswer(finding);
        const prior = stale && (project.signoffs as JsonObject[])[stale.index];
        return isObject(prior) && prior.stage === stage;
      });
      const keys = new Set(clear.map(findingKey));
      const remaining = preview.resign.baseline ? candidateRefusals[0] : candidateRefusals.find(finding => keys.has(findingKey(finding)));
      if (remaining) refuse(remaining.code, remaining.message);
    }
    if (!input) return { stdout: '', exit: 0, reads: prepared.reads };
    writeSignoff(dir, input, signoff, stage, requested, picks !== null, chat, opts['--owner-chat']);
    return {
      stdout: json ? JSON.stringify(signoff, null, 2) : `signoff: recorded ${stage} by ${by} at ${at}; stage unchanged`,
      exit: 0,
    };
  } finally {
    release();
  }
}
