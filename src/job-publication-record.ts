import { withdrawnDirectionVerdicts } from './feedback.ts';
import { existsSync, readFileSync } from './check-reads.ts';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { type JobPublishedContext, type PublishResultV3, type RecordPicksSubject, type RecordPlanSubject } from '@rig-c/review/job-host';
import { stepHash } from './step-hash.ts';
import { checkpointEvidenceContext, type CheckpointEvidence } from './checkpoint-evidence.ts';
import { locateParts, PARTS_PACKAGE } from './parts-sections.ts';
import { asArray, checkProject, collectItems, isObject, loadCollection, type Finding, type Item } from './check.ts';
import { COLLECTION_BINDING_SPEC, isLiveMemberRoot, isValidCollectionBindingPath, projectUsesCollection, verifyCollectionBinding, withCandidateProject } from './collection-binding-reader.ts';
import { choiceAdoption, optionContextFiles, optionFile, pendingInterviewOptionsPath, validateContext } from './choices.ts';
import { canonicalProjectStage, hasStageOrder, interviewStageOfGuide, isOpenInterviewStage, isUnansweredCodeReadValue, PAUSED_STAGE, silentInterviewItems, stageIndex, stepCoveredByApproval } from './stages.ts';
import { guideSignoffMatcher, staleSignoffAnswer } from './signoff-answers.ts';
import { collectReopens, liveSignoff } from './reopen.ts';
import { humanReviewVerdicts } from './review.ts';
import { hasCurrentParts, latestPartsApproval } from './structure.ts';
import { shellWord } from './job-acts.ts';
import { jobHash, pendingPublications, isRecordResult } from './job-outbox.ts';
import { PLAN_BOUND_SIGNOFF_STAGES } from './review-act.ts';
import { Refusal, refuse } from './refusal.ts';
import { lockedPackage } from './toolchain-lock.ts';
import type { Json, JsonObject } from './templates.ts';
import { reviewPackageIdentity } from './job-publication-identity.ts';
import { publicationFile } from './job-publication-files.ts';

/** The parts the check loads: its name and version, and its integrity from the governing lockfiles. */
export interface RecordPartsIdentity { readonly name: string; readonly version: string; readonly integrity: string }

type OptionSetRef = Pick<RecordPicksSubject, 'questionId' | 'setId'>;
type RecordOptionResult = Extract<PublishResultV3, { kind: 'option-set' }>;
export type RecordPublicationResult = RecordOptionResult | Extract<PublishResultV3, { kind: 'plan' }>;

export function recordOptionSets(result: RecordOptionResult): readonly OptionSetRef[] {
  return result.sets ?? [{ questionId: result.questionId, setId: result.setId }];
}

/** The live direction bounce reopens post questions without moving the project stage. */
export function optionPublicationStage(project: JsonObject, stage: string | null, now: number): string | null {
  if (stage !== 'direction-review' || project.stage === PAUSED_STAGE) return stage;
  const reopens = collectReopens(project, []).filter(reopen => reopen.at <= now);
  const post = asArray(project.versions).findLast(version => {
    if (!isObject(version) || version.kind !== 'post') return false;
    const at = Date.parse(String(version.at));
    return at <= now && liveSignoff(reopens, 'post', at);
  });
  if (!isObject(post)) return stage;
  const verdict = humanReviewVerdicts(post.verdicts, stage).findLast(({ record }) => {
    const at = Date.parse(String(record.at));
    return at <= now && liveSignoff(reopens, stage, at);
  });
  if (verdict?.record.verdict !== 'bounced') return stage;
  return withdrawnDirectionVerdicts(project, now).has(`${String(post.n)}:${verdict.index}`) ? stage : 'post-interview';
}

export function optionPublicationRemedy(root: string, project: JsonObject, item: Item, stage: string | null, now: number, registered = false): string {
  const split = hasStageOrder(project);
  const post = item.kind === 'post';
  const interview = interviewStageOfGuide(item.id, post, split);
  const dir = shellWord(root);
  const question = shellWord(item.id);
  const check = `rig-create interview --check ${dir} --json`;
  const publicationStage = optionPublicationStage(project, stage, now);
  if (interview === publicationStage) {
    if (!registered && !Number.isFinite(choiceAdoption(project, item))) {
      return `run ${check} and confirm the project's interview choice adoption before registering options`;
    }
    const publish = `rig-create job open ${dir} --reviewer '<owner>' --role owner --question ${question}`;
    const ask = registered ? `publish the current registered set with ${publish}`
      : `register a fresh set with rig-create interview-options ${question} ${dir} --file '<option-set.json>', then run ${publish}`;
    if (stage !== 'direction-review') return ask;
    const answer = `rig-create interview-answer ${question} ${dir} --set '<path>' --sha256 '<sha>' --by '<owner>' --pick '<ask>=<option>' --owner-chat '<words file>' --said-at '<ISO>' --relayed-by '<operator>'`;
    const amend = `rig-create amend post-interview ${dir} --kind interview-answer --target ${question} --change '<project-relative change>' --by '<owner>' --verbatim-file '<words file>'`;
    return `${ask}. On this direction bounce, record the owner's new pick with ${answer}, then record the owner's amendment with ${amend}, replan the affected steps and re-sign post-interview`;
  }
  const publicationIndex = publicationStage === null ? -1 : stageIndex(publicationStage);
  const interviewIndex = stageIndex(interview);
  if (publicationIndex > interviewIndex) {
    const register = `rig-create interview-options ${question} ${dir} --file '<option-set.json>'`;
    const answer = `rig-create interview-answer ${question} ${dir} --set '<path>' --sha256 '<sha>' --by '<owner>' --pick '<ask>=<option>' --owner-chat '<words file>' --said-at '<ISO>' --relayed-by '<operator>'`;
    const chat = `Review publication is not available at this stage. For an owner-chat correction, register a fresh set with ${register}, show it to the owner in chat, record their pick with ${answer}, then re-sign the approvals named by rig-create next ${dir}`;
    return `run ${check} to inspect the current record and its stage requirements. ${chat}`;
  }
  if (publicationIndex >= 0 && publicationIndex < interviewIndex) {
    const targetStage = post ? 'direction' : canonicalProjectStage(interview) ?? interview;
    return `run ${check} and complete the current stage before asking this question in ${targetStage}`;
  }
  return `run ${check} to inspect the current record and its stage requirements`;
}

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

export class RecordClosureIncomplete extends Refusal {
  constructor(readonly details: readonly { code: string; path: string }[]) {
    super('JOB_RECORD_CLOSURE_INCOMPLETE', 'project.json: the retained check refuses while its sealed files match, so the retained root lacks or changed a file of the inventory closure; restore the complete inventory closure before finalization');
  }
}

/** Read each lockfile present at this root, using the actual path to the selected install. */
function lockedParts(base: string, installed: string): { file: string; version: unknown; integrity: unknown }[] {
  const entries: { file: string; version: unknown; integrity: unknown }[] = [];
  const installPath = relative(base, installed).split(sep).join('/');
  const bun = join(base, 'bun.lock');
  if (existsSync(bun)) {
    let raw: unknown;
    try { raw = Bun.JSONC.parse(readFileSync(bun, 'utf8')); } catch { raw = undefined; }
    entries.push({ file: 'bun.lock', ...lockedPackage(raw, 'bun-lock', PARTS_PACKAGE, installPath) });
  }
  const npm = join(base, 'package-lock.json');
  if (existsSync(npm)) {
    let raw: unknown;
    try { raw = JSON.parse(readFileSync(npm, 'utf8')); } catch { raw = undefined; }
    entries.push({ file: 'package-lock.json', ...lockedPackage(raw, 'npm-lock-v3', PARTS_PACKAGE, installPath) });
  }
  return entries;
}

/**
 * The identity of the parts `checkProject(dir)` loads (`locateParts`): the installed version and the
 * integrity every lockfile in the nearest enclosing lockfile root records for that install.
 */
export function loadedPartsIdentity(dir: string, who: 'project' | 'host'): RecordPartsIdentity {
  const missing = (why: string): never => refuse('JOB_RECORD_PARTS_LOCK_MISSING', `project.json: the ${who}'s ${PARTS_PACKAGE} ${why}; install it from a lockfile that records its integrity and publish again`);
  const installed = locateParts(dir);
  if (installed === null) return missing('is not installed');
  let version: unknown;
  try { version = (JSON.parse(readFileSync(join(installed, 'package.json'), 'utf8')) as { version?: unknown }).version; } catch { version = undefined; }
  if (typeof version !== 'string') return missing(`at ${installed} has no readable version`);
  let base = dirname(dirname(dirname(resolve(installed))));
  let entries = lockedParts(base, installed);
  while (!entries.length && dirname(base) !== base) {
    base = dirname(base);
    entries = lockedParts(base, installed);
  }
  if (!entries.length) return missing(`${version} has no lockfile governing its install`);
  const integrities = new Set<string>();
  for (const entry of entries) {
    if (entry.version !== version || typeof entry.integrity !== 'string' || !/^sha(?:256|384|512)-\S+$/.test(entry.integrity)) {
      return missing(`${version} has no matching ${entry.file} entry with an integrity`);
    }
    integrities.add(entry.integrity);
  }
  if (integrities.size !== 1) return missing(`${version} has different integrities in bun.lock and package-lock.json`);
  return { name: PARTS_PACKAGE, version, integrity: [...integrities][0]! };
}

/** The stages whose plan publication names the post picture the owner judges the plan against. */
const PLAN_PICTURE_STAGES: ReadonlySet<string> = new Set(['post', 'direction-review']);
/** Review draws only these rasters as a plan picture (its package page-image rule). */
const PLAN_PICTURE_RASTER = /\.(png|jpe?g|webp)$/i;

/**
 * The latest picture the record already holds for its live post work: the newest live `kind: "post"`
 * version's first raster in `evidence` (newest first, as verdict ingestion keeps it), or its
 * first checked idle frame in `outputs`.
 * The path and sha256 are the record's own; nothing is re-derived from a producer. A record without
 * one, or whose named file is not on disk, publishes no picture.
 */
function postPlanPicture(root: string, project: JsonObject): { path: string; sha256: string } | undefined {
  const reopens = collectReopens(project, []);
  const post = asArray(project.versions).filter(isObject).filter(version => version.kind === 'post'
    && liveSignoff(reopens, 'post', Date.parse(String(version.at)))).at(-1);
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

function planResignScope(project: JsonObject, refusals: readonly Finding[]): { stage: string | null; blocking: readonly Finding[] } {
  const signoffs = asArray(project.signoffs);
  const guides = new Set<string>();
  const stages = new Set<string | null>();
  for (const finding of refusals) {
    const stale = staleSignoffAnswer(finding);
    if (!stale) continue;
    guides.add(stale.id);
    const signoff = signoffs[stale.index];
    stages.add(isObject(signoff) && typeof signoff.stage === 'string' && typeof signoff.checkpoint !== 'string'
      ? signoff.stage : null);
  }
  const [stage] = stages;
  const singleStage = stages.size === 1 && typeof stage === 'string' && PLAN_BOUND_SIGNOFF_STAGES.includes(stage);
  const affected = guideSignoffMatcher(guides);
  const blocking = refusals.filter(finding => !affected(finding));
  // Prefer an unrelated finding even when stale signatures precede it in check order.
  if (blocking.length) return { stage: null, blocking };
  return singleStage ? { stage, blocking } : { stage: null, blocking: refusals };
}

/** Reuse check's eligibility and the exact retained evidence of its subject. No writes or locks. */
export function readRecordPublished(input: RecordPublicationRequest & { result: RecordOptionResult }, now?: number): RecordOptionContext;
export function readRecordPublished(input: RecordPublicationRequest & { result: { kind: 'plan' } }, now?: number): RecordPlanContext;
export function readRecordPublished(input: RecordPublicationRequest, now?: number): RecordPublishedContext;
export function readRecordPublished({ root, record, result, phase, parts: sealedParts }: RecordPublicationRequest, now = Date.now()): RecordPublishedContext {
  try {
    const bytes = publicationFile(root, record.path);
    if (record.path !== 'project.json' || jobHash(bytes) !== record.sha256) refuse('JOB_PUBLICATION_INVALID', 'project.json: the committed record binding changed; restore its exact sealed bytes');
    const project: JsonObject = JSON.parse(bytes.toString('utf8'));
    if (phase !== 'inventory' && phase !== 'retained') throw Error('phase must be inventory or retained');
    const needsCollectionBinding = isLiveMemberRoot(root) || project.collection_binding !== undefined || projectUsesCollection(project);
    let verifiedCollection: JsonObject | null = null;
    if (phase === 'inventory' && needsCollectionBinding) {
      const verified = verifyCollectionBinding(root, project, { requireBindingWhenExternal: true });
      if (!verified.valid) {
        refuse(
          'JOB_RECORD_COLLECTION_EXTERNAL',
          verified.finding?.message ??
            "project.json: a member record's inherited answers depend on ../../collection.json, which the project-relative closure cannot seal; bind ../../collection.json with rig-create collection-binding <member dir>",
        );
      }
      verifiedCollection = verified.boundCollection;
    }
    // The check's waypoints come from the parts it loads, which no project file seals.
    let parts = loadedPartsIdentity(root, phase === 'inventory' ? 'project' : 'host');
    if (phase === 'retained') {
      if (!isObject(sealedParts as Json | undefined) || typeof sealedParts!.name !== 'string' || typeof sealedParts!.version !== 'string' || typeof sealedParts!.integrity !== 'string') {
        refuse('JOB_PUBLICATION_INVALID', 'project.json: the retained phase needs the parts identity the inventory phase returned; pass it unchanged');
      }
      if (sealedParts!.name !== parts.name || sealedParts!.version !== parts.version || sealedParts!.integrity !== parts.integrity) {
        refuse('JOB_RECORD_PARTS_MISMATCH', `project.json: the project was checked with ${sealedParts!.name} ${sealedParts!.version} (${sealedParts!.integrity}), but the host loads ${parts.name} ${parts.version} (${parts.integrity}); rebuild the project on the host's ${parts.name} ${parts.version}, or run the check where ${sealedParts!.version} is installed`);
      }
      parts = { name: sealedParts!.name, version: sealedParts!.version, integrity: sealedParts!.integrity };
    }
    const seals = new Map<string, string>();
    const seal = (raw: Json): { path: string; sha256: string } => {
      if (!isObject(raw) || typeof raw.path !== 'string' || typeof raw.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(raw.sha256)) refuse('JOB_PUBLICATION_INVALID', 'project.json: retained file identity is malformed; restore its literal path and sha256');
      const { path, sha256 } = raw;
      if (seals.has(path) && seals.get(path) !== sha256) refuse('JOB_PUBLICATION_INVALID', `project.json: ${path} has conflicting hashes; restore one immutable identity`);
      if (jobHash(publicationFile(root, path)) !== sha256) refuse('JOB_PUBLICATION_INVALID', `project.json: ${path} differs from its retained bytes; restore its sealed bytes`);
      seals.set(path, sha256);
      return { path, sha256 };
    };
    const list = (raw: Json | undefined): { path: string; sha256: string }[] => {
      if (!Array.isArray(raw)) refuse('JOB_PUBLICATION_INVALID', 'project.json: retained file list is missing; restore its declared identities');
      const paths = new Set<string>();
      return raw.map(value => {
        const identity = seal(value);
        if (paths.has(identity.path)) refuse('JOB_PUBLICATION_INVALID', `project.json: ${identity.path} is declared twice in one list; retain a single declaration`);
        paths.add(identity.path);
        return identity;
      });
    };
    const sealContext = (context: JsonObject): void => {
      if (context.kind === 'inputs') list(context.files);
      if (isObject(context.parts)) list(context.parts.files);
      for (const binding of optionContextFiles(context)) seal(binding);
      if (context.kind !== 'rig') return;
      const rig = asArray(project.versions).filter(isObject).find(version => version.n === context.rig_version);
      if (!rig || typeof rig.n !== 'number' || !isObject(rig.review_package)) return;
      const version = rig.n;
      const buildFiles = asArray(rig.review_package.files).filter(isObject)
        .filter(row => typeof row.path === 'string' && row.path.startsWith('out/check/build/'));
      list(buildFiles.map(row => reviewPackageIdentity(version, row)));
    };
    seal({ path: record.path, sha256: record.sha256 });
    if (project.collection_binding !== undefined) {
      if (
        !isObject(project.collection_binding) ||
        project.collection_binding.spec !== COLLECTION_BINDING_SPEC ||
        typeof project.collection_binding.path !== 'string' ||
        !isValidCollectionBindingPath(project.collection_binding.path) ||
        typeof project.collection_binding.sha256 !== 'string' ||
        !/^[a-f0-9]{64}$/.test(project.collection_binding.sha256) ||
        typeof project.collection_binding.collection_sha256 !== 'string' ||
        !/^[a-f0-9]{64}$/.test(project.collection_binding.collection_sha256)
      ) {
        refuse('JOB_PUBLICATION_INVALID', 'project.json: retained collection_binding identity is malformed; restore its path, sha256, spec, and collection_sha256');
      }
      if (phase === 'inventory' || existsSync(join(root, project.collection_binding.path))) {
        seal({ path: project.collection_binding.path, sha256: project.collection_binding.sha256 });
        if (phase === 'retained') {
          const verified = verifyCollectionBinding(root, project, { requireBindingWhenExternal: true });
          if (!verified.valid) {
            refuse(
              isLiveMemberRoot(root) ? 'JOB_RECORD_COLLECTION_EXTERNAL' : 'JOB_PUBLICATION_INVALID',
              verified.finding?.message ?? 'project.json: retained collection_binding is invalid',
            );
          }
          verifiedCollection = verified.boundCollection;
        }
      }
    } else if (phase === 'retained' && needsCollectionBinding) {
      refuse(
        'JOB_RECORD_COLLECTION_EXTERNAL',
        "project.json: a member record's inherited answers depend on ../../collection.json, which the project-relative closure cannot seal without collection_binding",
      );
    }
    const inputs = list(project.inputs);
    const collection = verifiedCollection ?? loadCollection(root, project);
    const items = collectItems(project, { collection });
    const plan = isObject(project.plan) ? project.plan : null;
    const steps = asArray(plan?.steps).filter(isObject);
    const sets = result.kind === 'option-set' ? recordOptionSets(result) : [];
    if (result.kind === 'option-set' && result.sets && (sets.length < 2 || sets.length > 64
      || sets[0]?.questionId !== result.questionId || sets[0]?.setId !== result.setId)) {
      refuse('JOB_RECORD_SUBJECT_INVALID', 'project.json: an option-set publication must name 1 to 64 sets and lead with its primary set; select the current sets with --questions or --question');
    }
    const ids = result.kind === 'option-set' ? sets.flatMap(set => [set.questionId, set.setId]) : steps.map(step => step.id);
    if (ids.some(id => typeof id !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(id))) {
      refuse('JOB_RECORD_SUBJECT_INVALID', 'project.json: a requested question, set or displayed step id is outside the record publication id domain; retain a representable producer id without aliases');
    }
    const remedyRoot = phase === 'retained' ? '<project dir>' : root;
    let selectedSets: { item: Item; set: JsonObject }[] = [];
    if (result.kind === 'option-set') {
      const seen = new Set<string>();
      for (const { questionId, setId } of sets) {
        const key = JSON.stringify([questionId, setId]);
        if (seen.has(key)) refuse('JOB_OPTION_SET_DUPLICATE', `project.json: option set ${questionId}/${setId} is named twice; select each pending set once`);
        seen.add(key);
      }
      selectedSets = sets.map(({ questionId }) => {
        const matches = items.filter(item => item.id === questionId);
        if (matches.length !== 1) throw Error('the requested question is absent or ambiguous');
        const item = matches[0];
        const binding = item.record.pending_options;
        // A question whose pick is already recorded has no pending set to publish.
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
      // Seal current answer evidence for every displayed step before checking eligibility.
      const basis = new Set(steps.flatMap(step => asArray(step.rests_on).map(String)));
      for (const item of items.filter(item => basis.has(item.id))) {
        if (item.state.state !== 'user' && item.state.state !== 'delegated') continue;
        const choice = item.state.answer.choice;
        if (!isObject(choice)) continue;
        seal(choice.set!);
        const context = optionFile(root, choice.set).set.context as JsonObject;
        // The record check validates answered current contexts against their retained approvals.
        if (context.kind !== 'current-rig' && !(currentParts && context.kind === 'current-parts')) sealContext(context);
      }
      if (!currentParts) {
        const approval = latestPartsApproval(project);
        if (isObject(approval?.evidence)) seal(approval.evidence);
        if (isObject(approval?.structure)) seal(approval.structure);
      }
    } else throw Error('unknown record result');
    // Seal the decision record and every file its record check reads, rather than
    // revalidating all producer artifacts from earlier versions and drafts.
    const pausedPlan = result.kind === 'plan' && project.stage === PAUSED_STAGE;
    const report = checkProject(root, project, { now, readOnly: true, recordReads: true, recordPublication: true, rawStageReport: true });
    for (const { path, sha256 } of report.reads ?? []) seal({ path, sha256 });
    // Picks and read-only paused plans can show unfinished work. Only silent
    // questions of the current interview may remain open.
    const openQuestions = (result.kind === 'option-set' || pausedPlan)
      && isOpenInterviewStage(report.effective_stage)
      ? new Set(silentInterviewItems(project, items, report.effective_stage).map(item => item.path))
      : new Set<string>();
    const coversPlanDate = (finding: Finding, stage: string | null): boolean => finding.code !== 'PLAN_STEP_PREDATES_ANSWER'
      || (result.kind === 'plan' && steps.some(step => finding.path === `plan.steps[${String(step.id)}]`
        && stepCoveredByApproval(project, step, stage)));
    // A question page can collect a choice before the current stage's plan has
    // all of its code-read values. Earlier stages' missing values still block.
    const openValues = new Set<string>();
    const splitOrder = hasStageOrder(project);
    if (result.kind === 'option-set' && isOpenInterviewStage(report.effective_stage)) {
      for (const item of items) {
        if (interviewStageOfGuide(item.id, item.kind === 'post', splitOrder) === report.effective_stage
          && isUnansweredCodeReadValue(project, item)) openValues.add(item.path);
      }
    }
    const scopedRefusals = report.refusals.filter(finding => coversPlanDate(finding, report.effective_stage)
      && (finding.code !== 'INTERVIEW_INCOMPLETE' || !openQuestions.has(finding.path))
      && (finding.code !== 'INTERVIEW_VALUE_UNANSWERED' || !openValues.has(finding.path)));
    const stalePlan = scopedRefusals.find(finding => finding.code === 'PLAN_STEP_PREDATES_ANSWER');
    if (stalePlan) refuse(stalePlan.code, stalePlan.message);
    const canResign = result.kind === 'plan' && !pausedPlan
      && scopedRefusals.some(finding => staleSignoffAnswer(finding) !== undefined);
    // Inventory sees the live project. A re-sign may only repair the scoped findings,
    // even when another refusal depends on producer files outside the retained plan.
    const baseline = canResign && phase === 'inventory' ? checkProject(root, project, { now, readOnly: true }) : undefined;
    const refusals = baseline?.refusals.filter(finding => coversPlanDate(finding, report.effective_stage)) ?? scopedRefusals;
    const { stage: resignStage, blocking } = canResign ? planResignScope(project, refusals) : { stage: null, blocking: refusals };
    // A re-sign can approve an earlier stage's plan while execution stays at the current stage.
    if (resignStage !== null) {
      const stale = (baseline?.refusals ?? report.refusals).find(finding =>
        finding.code === 'PLAN_STEP_PREDATES_ANSWER' && coversPlanDate(finding, resignStage));
      if (stale) refuse(stale.code, stale.message);
    }
    if (blocking.length && phase === 'retained') {
      throw new RecordClosureIncomplete(blocking.map(({ code, path }) => ({ code, path })));
    }
    // Reconcile publishes the record before queued drafts on the same record and job.
    // Their transport holes do not invalidate the record. Stale and malformed receipts
    // still have their own findings, and an unrelated publication still blocks.
    const pending = phase === 'inventory' ? pendingPublications(root) : [];
    const ownPending = pending.find(entry => entry.phase === 'pending'
      && entry.recordHash === record.sha256 && isRecordResult(entry.result) && isDeepStrictEqual(entry.result, result));
    const sameBatch = ownPending && pending.every(entry => entry.phase === 'pending'
      && entry.recordHash === ownPending.recordHash && entry.jobId === ownPending.jobId
      && entry.origin === ownPending.origin && isDeepStrictEqual(entry.identity, ownPending.identity)
      && (isDeepStrictEqual(entry.result, result) || entry.result.selector?.kind === 'draft'));
    const holes = sameBatch ? report.holes?.filter(hole => hole.code !== 'JOB_PUBLISH_PENDING') : report.holes;
    const finding = blocking[0] ?? holes?.[0];
    if (finding) throw Error(`${finding.code} at ${finding.path}`);
    const stage = resignStage ?? report.effective_stage;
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
    // #665: a post-stage plan names its picture by the record's own identity, sealed into the closure.
    const planPicture = result.kind === 'plan' && stage !== null && PLAN_PICTURE_STAGES.has(stage)
      ? postPlanPicture(root, project) : undefined;
    if (planPicture) seal(planPicture);
    // Detect record changes during closure reads as well as changes before entry.
    if (!publicationFile(root, record.path).equals(bytes)) throw Error('project.json changed while reading its closure');
    const files = [...seals].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([path, sha256]) => ({ path, sha256 }));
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
    // Review returns only a safe producer token. Its retained root is private and may
    // be removed on refusal, so report here in the host terminal before it is lost.
    if (phase === 'retained') console.error(`${failure.code}: ${failure.message}`);
    throw failure;
  }
}
