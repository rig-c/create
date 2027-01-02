import { join } from 'node:path';
import type { JobPublishedContext, RecordPicksSubject, RecordPlanSubject } from '@rig-c/review/job-host';
import { existsSync } from './check-reads.ts';
import { asArray, checkProject, collectItems, isObject, loadCollection, type Item } from './check.ts';
import { checkpointEvidenceContext, type CheckpointEvidence } from './checkpoint-evidence.ts';
import { optionContextFiles, optionFile, pendingInterviewOptionsPath, validateContext } from './choices.ts';
import { withCandidateProject } from './collection-binding-reader.ts';
import { jobHash } from './job-outbox.ts';
import { publicationFile } from './job-publication-files.ts';
import { reviewPackageIdentity } from './job-publication-identity.ts';
import { publicationObject } from './job-publication-json.ts';
import { recordClosure, recordCollectionBinding } from './job-publication-record-closure.ts';
import { RecordClosureIncomplete, recordEligibility } from './job-publication-record-eligibility.ts';
import {
  type RecordOptionResult, type RecordPublicationResult, optionPublicationRemedy, optionPublicationStage, recordOptionSets,
} from './job-publication-record-options.ts';
import { recordPartsIdentity, type RecordPartsIdentity } from './job-publication-record-parts.ts';
import { Refusal, refuse } from './refusal.ts';
import { collectReopens, liveSignoff } from './reopen.ts';
import { shellWord } from './shell-word.ts';
import { stepHash } from './step-hash.ts';
import { hasCurrentParts, latestPartsApproval } from './structure.ts';
import type { JsonObject } from './templates.ts';

export { loadedPartsIdentity, type RecordPartsIdentity } from './job-publication-record-parts.ts';
export { type RecordPublicationResult, recordOptionSets, optionPublicationStage, optionPublicationRemedy, RecordClosureIncomplete };

export interface RecordPublicationRequest {
  readonly root: string;
  readonly record: { readonly path: 'project.json'; readonly sha256: string };
  readonly result: RecordPublicationResult;
  readonly phase: 'inventory' | 'retained';
  /** Retained phase only: the `parts` identity the inventory phase returned. */
  readonly parts?: RecordPartsIdentity;
}

type RecordContextBase = {
  readonly label: string;
  readonly parts: RecordPartsIdentity;
  readonly inputs: JobPublishedContext['files'];
  readonly files: JobPublishedContext['files'];
};
export type RecordOptionContext = RecordContextBase & {
  readonly plan: null;
  readonly subjects: readonly RecordPicksSubject[];
};
export type RecordPlanContext = RecordContextBase & {
  readonly checkpointEvidence?: readonly CheckpointEvidence[];
  /** Post stages only: the record's latest post picture, one raster entry of `files` (Review #983). */
  readonly planPicture?: { readonly path: string; readonly sha256: string };
  readonly plan: NonNullable<JobPublishedContext['plan']>;
  readonly subjects: readonly RecordPlanSubject[];
};
export type RecordPublishedContext = RecordOptionContext | RecordPlanContext;

/** The stages whose plan publication names the post picture the owner judges the plan against. */
const PLAN_PICTURE_STAGES: ReadonlySet<string> = new Set(['post', 'direction-review']);
/** Review draws only these rasters as a plan picture (its package page-image rule). */
const PLAN_PICTURE_RASTER = /\.(png|jpe?g|webp)$/i;

function postPlanPicture(root: string, project: JsonObject): { path: string; sha256: string } | undefined {
  const reopens = collectReopens(project, []);
  const post = asArray(project.versions).filter(isObject).filter(version => {
    if (version.kind !== 'post') return false;
    const at = typeof version.at === 'string' ? Date.parse(version.at) : NaN;
    return Number.isFinite(at) && liveSignoff(reopens, 'post', at);
  }).at(-1);
  if (!post) return undefined;
  const idleFramePath = `outputs/v${String(post.n)}/compose/check/idle_frames/idle/f0000.png`;
  const idleFrames = asArray(post.outputs).filter(entry => isObject(entry) && entry.path === idleFramePath);
  const row = [...asArray(post.evidence), ...idleFrames].filter(isObject).find(entry =>
    typeof entry.path === 'string' && PLAN_PICTURE_RASTER.test(entry.path)
      && typeof entry.sha256 === 'string' && /^[a-f0-9]{64}$/.test(entry.sha256));
  if (!row) return undefined;
  const path = String(row.path);
  if (!existsSync(join(root, path))) return undefined;
  return { path, sha256: String(row.sha256) };
}

/** Reuse check's eligibility and the exact retained evidence of its subject. No writes or locks. */
export function readRecordPublished(input: RecordPublicationRequest & { result: RecordOptionResult }, now?: number): RecordOptionContext;
export function readRecordPublished(input: RecordPublicationRequest & { result: { kind: 'plan' } }, now?: number): RecordPlanContext;
export function readRecordPublished(input: RecordPublicationRequest, now?: number): RecordPublishedContext;
export function readRecordPublished({ root, record, result, phase, parts: sealedParts }: RecordPublicationRequest, now = Date.now()): RecordPublishedContext {
  try {
    if (record.path !== 'project.json') refuse('JOB_PUBLICATION_INVALID', 'project.json: the committed record binding changed; restore its exact sealed bytes');
    const bytes = publicationFile(root, 'project.json');
    if (jobHash(bytes) !== record.sha256) refuse('JOB_PUBLICATION_INVALID', 'project.json: the committed record binding changed; restore its exact sealed bytes');
    const project: JsonObject = publicationObject(bytes, record.path);
    if (phase !== 'inventory' && phase !== 'retained') throw Error('phase must be inventory or retained');
    const collectionBinding = recordCollectionBinding(root, project, phase);
    const parts = recordPartsIdentity(root, phase, sealedParts);
    const closure = recordClosure(root, project, { jobHash, optionContextFiles, reviewPackageIdentity });
    const { seal, list, sealContext } = closure;
    seal({ path: record.path, sha256: record.sha256 });
    const verifiedCollection = collectionBinding(seal);
    const inputs = list(project.inputs);
    const collection = verifiedCollection ?? loadCollection(root, project);
    const items = collectItems(project, { collection });
    const plan = isObject(project.plan) ? project.plan : null;
    const steps = asArray(plan?.steps).filter(isObject);
    const sets = result.kind === 'option-set' ? recordOptionSets(result) : [];
    const ids = result.kind === 'option-set' ? sets.flatMap(set => [set.questionId, set.setId]) : steps.map(step => step.id);
    if (ids.some(id => typeof id !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(id))) {
      refuse('JOB_RECORD_SUBJECT_INVALID', 'project.json: a requested question, set or displayed step id is outside the record publication id domain; retain a representable producer id without aliases');
    }
    const remedyRoot = phase === 'retained' ? '<project dir>' : root;
    let selectedSets: { item: Item; set: JsonObject }[] = [];
    if (result.kind === 'option-set') {
      selectedSets = sets.map(({ questionId }) => {
        const matches = items.filter(item => item.id === questionId);
        if (matches.length !== 1) throw Error('the requested question is absent or ambiguous');
        const item = matches[0];
        const binding = item.record.pending_options;
        if (binding === undefined) {
          const stage = checkProject(root, project, { now, readOnly: true, recordPublication: true, rawStageReport: true }).effective_stage;
          refuse('JOB_RECORD_SUBJECT_INVALID', `project.json.${pendingInterviewOptionsPath(item)}: no pending option set at effective stage ${stage ?? 'unknown'}; ${optionPublicationRemedy(remedyRoot, project, item, stage, now)}`);
        }
        if (!isObject(binding)) {
          refuse('JOB_RECORD_SUBJECT_INVALID', `project.json.${pendingInterviewOptionsPath(item)}: invalid pending option set binding; run rig-create interview --check ${shellWord(remedyRoot)} --json and restore the retained binding`);
        }
        seal(binding);
        const set = optionFile(root, binding).set;
        sealContext(set.context as JsonObject);
        return { item, set };
      });
    } else if (result.kind === 'plan') {
      if (!plan) throw Error('the requested plan is absent');
      const currentParts = hasCurrentParts(project);
      const basis = new Set(steps.flatMap(step => asArray(step.rests_on).filter((value): value is string => typeof value === 'string')));
      for (const item of items.filter(item => basis.has(item.id))) {
        if (item.state.state !== 'user' && item.state.state !== 'delegated') continue;
        const choice = item.state.answer.choice;
        if (!isObject(choice)) continue;
        seal(choice.set!);
        const context = optionFile(root, choice.set).set.context as JsonObject;
        if (context.kind !== 'current-rig' && !(currentParts && context.kind === 'current-parts')) sealContext(context);
      }
      if (!currentParts) {
        const approval = latestPartsApproval(project);
        if (isObject(approval?.evidence)) seal(approval.evidence);
        if (isObject(approval?.structure)) seal(approval.structure);
      }
    } else throw Error('unknown record result');
    const { stage, pausedPlan } = recordEligibility(root, project, now, phase, result, record.sha256, items, steps, seal);
    let label: string;
    if (result.kind === 'option-set') {
      const optionStage = optionPublicationStage(project, stage, now);
      withCandidateProject(root, project, () => {
        for (const [index, { questionId, setId }] of sets.entries()) {
          const { item, set } = selectedSets[index]!;
          if (set.id !== setId || set.question !== questionId || set.stage !== optionStage) {
            refuse('JOB_RECORD_SUBJECT_INVALID', `project.json.${pendingInterviewOptionsPath(item)}: requested set does not match its question, set id and effective stage ${stage ?? 'unknown'}; ${optionPublicationRemedy(remedyRoot, project, item, stage, now, true)}`);
          }
          validateContext(root, project, set, now, true);
        }
      });
      label = result.sets ? `${sets.length} option sets / ${stage}` : `option-set ${result.questionId} / ${result.setId}`;
    } else if (pausedPlan) {
      label = `plan / ${project.stage}`;
    } else if (result.kind === 'plan') {
      if (!plan) throw Error('the requested plan is absent');
      label = `plan / ${stage}`;
    } else throw Error('unknown record result');
    const planPicture = result.kind === 'plan' && stage !== null && PLAN_PICTURE_STAGES.has(stage)
      ? postPlanPicture(root, project) : undefined;
    if (planPicture) seal(planPicture);
    if (!publicationFile(root, record.path).equals(bytes)) throw Error('project.json changed while reading its closure');
    const files = closure.files();
    if (result.kind === 'option-set') {
      return { label, parts, inputs, files, plan: null, subjects: [] };
    }
    const evidence = checkpointEvidenceContext(root, project, files);
    return { label, parts, inputs, files, ...evidence, ...(planPicture ? { planPicture } : {}),
      plan: { steps: steps.map(step => ({ id: String(step.id), hash: stepHash(step) })) }, subjects: [] };
  } catch (error) {
    const failure = error instanceof Refusal && (phase === 'retained' || ['JOB_RECORD_SUBJECT_INVALID', 'JOB_OPTION_SET_DUPLICATE', 'JOB_RECORD_COLLECTION_EXTERNAL', 'JOB_RECORD_PARTS_LOCK_MISSING', 'PLAN_STEP_PREDATES_ANSWER'].includes(error.code))
      ? error
      : new Refusal('JOB_RECORD_INCOMPLETE', `project.json: ${error instanceof Refusal ? `${error.code}: ` : ''}${error instanceof Error ? error.message : String(error)}; restore the requested record and retained evidence, resolve check refusals and reconcile pending publications before publishing`);
    if (phase === 'retained') console.error(`${failure.code}: ${failure.message}`);
    throw failure;
  }
}
