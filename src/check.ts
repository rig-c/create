import { checkCandidateReceipts } from './candidate-check.ts';
import { shellWord } from './shell-word.ts';
import { derivedPlanFields, derivedStatusReader, derivedStepKind, usesDerivedPlan, type StepStatusReader } from './derived-plan.ts';
import { ownerChatFinding } from './owner-chat.ts';
import { ownerLanguageFinding } from './owner-language.ts';
import { agentGuideWarnings, createPinWarning, packageUpgradeFindings, packageUpgradeWarnings } from './package-upgrades.ts';
import { checkScratchBindings } from './scratch-bindings.ts';
import { checkPublicationGenerations } from './job-publication.ts';
import { collectBarAmendments, effectiveBar, producerBarFinding } from './plan-bar-amendments.ts';
import { partsReadFindings, latestPartsVerdictFinding, PARTS_VERDICT_LATEST_SINCE, recordedPartsVerdict, recordedPartsFinding } from './parts-verdict-record.ts';
import { partsActFindings } from './parts-act.ts';
import { isDiscardReceipt, reviewActFindings, type VerifiedInterviewPick } from './review-act.ts';
import { checkCommentClosures, isOpenOutputCommentFinding, openOutputCommentFinding, projectCommentViews, type NextComment } from './comment-closures.ts';
import { checkStandingReviewComments } from './check-review-comments.ts';
import { checkInterviewCommentClosures } from './interview-comment-closures.ts';
import { checkCheckpointEvidence } from './checkpoint-evidence.ts';
import { checkAcceptedAdvance, checkAdvances, checkDirectionReviewAdvances, checkPauses, checkProgressLinkage, checkRiggingInterviewPainting, checkStepStatusHistory, isUnsignedCurrentPause, STEP_STATUS_SCHEMA } from './stage-progress.ts';
import { checkPartsChecks, type PendingPartsCheck } from './parts-check.ts';
import { pendingPublicationHoles } from './job-outbox.ts';
import { checkSignoffAnswers } from './signoff-answers.ts';
import { checkSignoffTarget, isCurrentPartsSignoff, signoffTargetFormat } from './signoff-target.ts';
import { checkOverrides } from './overrides.ts';
import { intakeWarnings } from './intake.ts';
import { checkDirections } from './direction.ts';
import { checkCurrentDirectionCamera, checkCurrentDirectionMotionSeams } from './current-direction.ts';
import { checkScenes } from './scene.ts';
import { checkCorrections } from './corrections.ts';
import { partEditHoles } from './part-edit-coverage.ts';
import type { PartImageIdentity } from './edited-part-inputs.ts';
import { amendmentSummaries, collectAmendments, liveRecordedSignoff, stepLapseEvents, type AmendmentSummary } from './amend.ts';
/**
 * `interview --check`: reads a project's `project.json` and reports, by name,
 * every place the record breaks the contract in docs/INTERVIEW.md and
 * docs/PROJECT.md — every refusal it finds, not the first. The codes and what
 * clears each are listed in docs/CHECKS.md; a code added here is added there.
 *
 * The waypoint set is not a hand list: it is derived from the installed
 * `@rig-c/parts` sections (src/parts-sections.ts) through the placement table
 * (src/waypoints.ts). The stage order comes from src/stages.ts.
 *
 * Later cards plug in as further `check*` functions over the same `Ctx`:
 * provenance per config section (src/provenance.ts, over `versions[].provenance`), the
 * review order and post hand-off (src/review.ts, with src/stages.ts), feedback
 * answered by the next version (#9, over `versions[].verdicts` and
 * `answers_feedback`), collection pins (#7, over `collection.json`), and the
 * CG gates a full-screen scene's rig versions declare (src/cg-gates.ts), and the
 * bust's default or reasoned exclusion at `meshes` (src/meshes-bust.ts).
 */
import { existsSync, readFileSync, recordCheckReads, type CheckRead } from './check-reads.ts';
import { basename, join, resolve } from 'node:path';
import { checkCollectionBinding, loadCollectionForDir, withCandidateProject } from './collection-binding-reader.ts';

import { PartsUnreadable, readPartsSections, type PartsSections } from './parts-sections.ts';
import { checkRiggingContext } from './structure.ts';
import { checkDrafts, draftVersionFindings } from './drafts.ts';
import { checkFixLedger, type LedgerSummary } from './fix-ledger.ts';
import { checkCgGates } from './cg-gates.ts';
import { checkFigureMask } from './figure-mask.ts';
import { checkSetupPainting } from './setup-painting.ts';
import { checkChoices, hasPendingOther, pendingInterviewOptions } from './choices.ts';
import { translateInvariants, type InvariantsDocument } from './invariants.ts';
import { checkAskCoverage } from './ask-coverage.ts';
import { checkAgentBounces } from './agent-bounce.ts';
import { checkInputs } from './inputs.ts';
import { paintingBorderWarning } from './painting-opacity.ts';
import { checkPreparedInputs } from './prepared-inputs.ts';
import { checkMeshesBust } from './meshes-bust.ts';
import { checkComposeValues } from './compose-value.ts';
import { checkProvenance, formatProvenance, type ProvenanceSummary } from './provenance.ts';
import { checkFeedback, formatFeedback, type FeedbackSummary } from './feedback.ts';
import { checkDiffMap } from './diff-map.ts';
import { checkReviews, latestAccepted, readVersions } from './review.ts';
import { checkAppliedReview } from './applied-review.ts';
import { checkReviewPackages } from './review-package.ts';
import { checkTurnValue, rigRegistrationFindings } from './rig-version.ts';
import { currentFindings, hasNumberedOutputs, hasRecordedMotionRender, isCurrentProject, outputRoot, PHYSICS_PLAN_STEP, plannedRigPhysicsFinding, PLANNED_RIG_PHYSICS_MISSING, RIG_PARTS_MEMBERSHIP_CHANGED, unplannedRigPhysicsWarning, type CurrentFindingInfo, type CurrentKind, type RigPartsMembership } from './current.ts';
import { checkPreInterview } from './pre-interview.ts';
import { checkStepPlans } from './step-plans.ts';
import { checkAcceptedPlans, hasAcceptedPlanStamp, latestPlanAcceptance, pendingAcceptedPlanOutputs } from './accepted-plan-evidence.ts';
import { boundAdvanceOutputFinding, currentAdvanceOutputFinding } from './job-advance.ts';
import { latestPostMotionAmendment, recordedMotionAfterAmendment } from './post-timing.ts';
import { withProjectRestore } from './project-carry.ts';
import {
  HISTORICAL_STAGE_VALUES,
  PARTS_REVIEW,
  PARTS_REVIEW_SINCE,
  PARTS_STEPS,
  PAUSED_STAGE,
  PROJECT_STAGE_ORDER,
  approvalStageOfStep,
  approvalStageOfGuide,
  canonicalProjectStage,
  coveredByStepPlan,
  currentStepPlan,
  hasStageOrder,
  interviewStageOfGuide,
  isProjectStage,
  LEGACY_STAGES,
  LEGACY_STAGE_VALUES,
  matchesStageValues,
  silentInterviewItems,
  SKIPPED_WHEN_NO_POST,
  STAGE_VALUES,
  STAGES,
  stageIndex,
  stageOfStep,
  stepPlanValue,
  type ProjectStage,
} from './stages.ts';
import { generatorProvenanceNotice } from './generator-provenance.ts';
import type { Json, JsonObject } from './templates.ts';
import { collectReopens, liveSignoff } from './reopen.ts';
import { reopenLapseWarnings } from './reopen-lapses.ts';
import { collectPlanReplaced, checkReplacedSignoffs, collectCheckpointWithdrawals,
  completedPlanStepNeedsAmendment, planStepCompleted } from './plan-history.ts';
import { CURRENT_POST_QUESTION, deriveWaypoints, FRAMING_IDS, isRetiredPostQuestion, TURN_QUESTION_SPEC, type DerivedSet } from './waypoints.ts';

export const PROJECT_SCHEMA = 'rig-create/project@0';
export const STAGE_ORDER_LEGACY_FINDING: Finding = { code: 'STAGE_ORDER_LEGACY', path: 'interview.order', message: 'interview.order: legacy interview order; preserve old rig guides as history, not as answers asked after parts; adopt explicitly with a fresh rigging-interview sign-off' };

export const COLLECTION_SCHEMA = 'rig-create/collection@0';
/** Heuristic only: these phrases name appearance calls, not measured step readings. */
export const APPEARANCE_IN_MOTION_PHRASES = [
  'perceived jiggle',
  'perceived motion',
  'looks right in the loop',
  'looks right in loop',
  'looks natural in motion',
  'natural motion',
  'smooth motion',
  'visible at 1x',
  'seen at 1x',
] as const;

/** Numeric prose only: commands/URLs and viewing scales such as 1x are not readings. */
function hasNumericReading(bar: string): boolean {
  const prose = bar.replace(/`[^`]*`/g, ' ').replace(/https?:\/\/\S+/g, ' ');
  const number = String.raw`[+-]?(?:\d+(?:\.\d+)?|\.\d+)`;
  const unit = String.raw`(?:px|pixels?|mm|cm|m|deg|degrees?|rad|radians?|ms|s|seconds?|frames?|world units?|units?)\b|[%°]`;
  return new RegExp(String.raw`(?<![\w.])${number}\s*(?:${unit})`, 'i').test(prose)
    || new RegExp(String.raw`(?:<=|>=|<|>|=|≤|≥)\s*${number}(?![\w.])|(?<![\w.])${number}\s*(?:<=|>=|<|>|=|≤|≥)`).test(prose);
}

/** Warning-only wording lint; it cannot watch motion or certify a numeric clause. */
export function appearanceBarWarnings(project: JsonObject, now = Date.now()): Finding[] {
  const plan = isObject(project.plan) ? project.plan : {};
  const warnings: Finding[] = [];
  for (const raw of asArray(plan.steps)) {
    if (!isObject(raw) || typeof raw.id !== 'string' || (raw.phase !== 'rig' && raw.phase !== 'post') || typeof raw.bar !== 'string') continue;
    const bar = effectiveBar(project, raw, now);
    const text = bar.toLowerCase().replace(/\s+/g, ' ');
    const phrase = APPEARANCE_IN_MOTION_PHRASES.find((p) => new RegExp(String.raw`\b${p}\b`).test(text));
    if (phrase === undefined || hasNumericReading(bar)) continue;
    const path = `plan.steps[${raw.id}].bar`;
    const review = raw.phase === 'rig' ? 'rig-review' : 'direction-review';
    warnings.push({
      code: 'STEP_APPEARANCE_REVIEW', path,
      message: `${path}: "${phrase}" has no numeric reading; move the appearance call to a person's ${review}, with the step's measured readings as context (docs/INTERVIEW.md § Appearance belongs to a person's review)`,
    });
  }
  return warnings;
}

export interface Finding {
  readonly code: string;
  /** The object refused, as a path into project.json: `interview.waypoints[bones].guide`, `plan.steps[assemble]`, `signoffs[2]`, `stage`. */
  readonly path: string;
  readonly message: string;
  /** When present, use this finding-specific remedy in next instead of the code catalogue. */
  readonly remedy?: string;
}

export interface CheckReport {
  readonly ok: boolean;
  readonly project_dir: string;
  readonly stage: string | null;
  /** The stage the checks were applied as, including paused and numbered amendment resume rules. */
  readonly effective_stage: string | null;
  readonly parts: { version: string; read_from: string; dir: string } | null;
  readonly derived: { waypoints: string[]; post_items: string[] } | null;
  /** Current guide translation, not a rig check or a stored project field. */
  readonly invariants: InvariantsDocument | null;
  /** Per version built from a config: whether the config file was read to list its sections (docs/CHECKS.md § Provenance). */
  readonly provenance: ProvenanceSummary[];
  /** Verified numbered co-registration for adopted current motion, including eligible records without a stored marker. */
  readonly current_motion_provenance?: JsonObject;
  /** Project-relative folder verified against the Layers run bound to the painting. */
  readonly bound_layers?: string;
  /** Per human bounced verdict: its items counted by cause, and the versions that answer it (docs/CHECKS.md § Polish feedback). */
  readonly feedback: FeedbackSummary[];
  /** Present only on amended records, preserving the report shape of older projects. */
  readonly amendments?: AmendmentSummary[];
  /** Per draft bound to a ledger report: fixes, known regressions and accepted failures (docs/CHECKS.md § Fix ledger). */
  readonly ledger?: LedgerSummary[];
  /** Current-output comments with their live `current` / `earlier` status and closure flag (#1064). */
  readonly comments?: NextComment[];
  readonly refusals: Finding[];
  readonly warnings: Finding[];
  /** Local delivery gaps, distinct from record-validation refusals. */
  readonly holes?: Finding[];
  /** Present only with `recordReads`: every project file the check read, as `{path, sha256}` sorted by path (src/check-reads.ts). */
  readonly reads?: readonly CheckRead[];
}

type Phase = 'rig' | 'post';

export type AnswerState =
  | { state: 'silent'; via?: string }
  | { state: 'user'; answer: JsonObject }
  | { state: 'delegated'; answer: JsonObject; decided: boolean }
  | { state: 'not_applicable'; answer: JsonObject }
  | { state: 'malformed'; why: string }
  | { state: 'unresolved'; why: string };

export interface Item {
  readonly id: string;
  readonly path: string;
  readonly kind: 'framing' | 'waypoint' | 'post';
  readonly record: JsonObject;
  readonly raw: Json;
  readonly state: AnswerState;
}

interface Signoff {
  readonly index: number;
  readonly stage: string;
  readonly checkpoint: string | null;
  readonly at: number;
  /** For a plan re-sign: the steps re-approved; `null` means every step. */
  readonly steps: string[] | null;
  /** The record as written, for the fields one stage reads (`parts-review`'s `evidence`). */
  readonly record: JsonObject;
}

export interface Step {
  readonly index: number;
  readonly id: string;
  readonly path: string;
  readonly phase: Phase;
  readonly record: JsonObject;
}

export interface Ctx {
  readonly dir: string;
  readonly project: JsonObject;
  readonly refusals: Finding[];
  readonly warnings: Finding[];
  readonly items: Item[];
  readonly signoffs: Signoff[];
  readonly steps: Step[];
  readonly stage: string;
  readonly effectiveStage: string;
  readonly collection: JsonObject | null;
  /**
   * Set when the project passed `plan-approved` before `parts` and
   * `parts-review` existed (src/stages.ts `PARTS_REVIEW_SINCE`): the date of
   * its first `plan-approved` sign-off. Such a project is warned about, not
   * refused, and its parts steps' checkpoints may name `rigging`, as they were
   * signed then.
   */
  readonly predatesPartsReview: string | null;
}

// ---------------------------------------------------------------- JSON access

export function isObject(v: Json | undefined): v is JsonObject {
  return v !== null && v !== undefined && typeof v === 'object' && !Array.isArray(v);
}
export function asArray(v: Json | undefined): Json[] {
  return Array.isArray(v) ? v : [];
}
export function asString(v: Json | undefined): string | null {
  return typeof v === 'string' ? v : null;
}
function time(v: Json | undefined): number {
  const s = asString(v);
  if (s === null) return Number.NaN;
  return Date.parse(s);
}

type ReadJson = { ok: true; value: JsonObject } | { ok: false; error: string };

export function readJsonObject(file: string): ReadJson {
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(file, 'utf8'));
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return { ok: false, error: 'not a JSON object' };
  return { ok: true, value: parsed as JsonObject };
}

// ------------------------------------------------------------- answer states

/** Looks an answer up in a collection's interview by question id (COLLECTIONS.md § What the collection owns). */
/** The question record a collection answer sits on (its `history[]` lives there), or undefined. */
export function collectionQuestion(collection: JsonObject, question: string): JsonObject | undefined {
  const interview = isObject(collection.interview) ? collection.interview : {};
  const post = isObject(interview.post) ? interview.post : {};
  for (const list of [interview.questions, interview.framing, interview.waypoints, post.items]) {
    for (const q of asArray(list)) if (isObject(q) && q.id === question) return q;
  }
  return undefined;
}

export function collectionAnswer(collection: JsonObject, question: string): Json | undefined {
  const interview = isObject(collection.interview) ? collection.interview : {};
  for (const q of asArray(interview.questions)) if (isObject(q) && q.id === question) return q.answer;
  for (const q of asArray(interview.framing)) if (isObject(q) && q.id === question) return q.answer;
  for (const w of asArray(interview.waypoints)) if (isObject(w) && w.id === question) return w.guide;
  const post = isObject(interview.post) ? interview.post : {};
  for (const p of asArray(post.items)) if (isObject(p) && p.id === question) return p.guide;
  return undefined;
}

export function classify(raw: Json | undefined, ctx: Pick<Ctx, 'collection'>, depth = 0): AnswerState {
  if (raw === null || raw === undefined) return { state: 'silent' };
  if (!isObject(raw)) return { state: 'malformed', why: 'an answer is an object or null' };
  if ('deferred' in raw) return { state: 'malformed', why: 'deferral belongs only to a collection-scope question; record a member answer or delegation' };
  if (raw.basis === 'inherited') {
    const from = isObject(raw.from) ? raw.from : null;
    const collectionName = from === null ? null : asString(from.collection);
    const question = from === null ? null : asString(from.question);
    if (collectionName === null || question === null) return { state: 'malformed', why: 'inherited needs from.collection and from.question' };
    if (ctx.collection === null) {
      return { state: 'unresolved', why: `inherits from collection '${collectionName}', but this project is not under <collection>/members/<name>/ with a collection.json` };
    }
    if (ctx.collection.name !== collectionName) {
      return { state: 'unresolved', why: `inherits from collection '${collectionName}'; the parent collection is '${String(ctx.collection.name)}'` };
    }
    const answer = collectionAnswer(ctx.collection, question);
    if (answer === undefined) return { state: 'unresolved', why: `inherits '${question}', which the collection '${collectionName}' does not ask` };
    if (depth > 2) return { state: 'unresolved', why: 'inheritance chain too deep' };
    if (isObject(answer) && 'deferred' in answer) return { state: 'silent', via: `collection '${collectionName}' deferred '${question}'; this member must answer it` };
    const resolved = classify(answer, { collection: null }, depth + 1);
    if (resolved.state === 'silent') return { state: 'silent', via: `collection '${collectionName}' answer '${question}' is null` };
    if (resolved.state === 'user' && resolved.answer.value === 'per-member') {
      return { state: 'silent', via: `collection '${collectionName}' answered '${question}' per-member; this member must answer it` };
    }
    return resolved;
  }
  if (raw.not_applicable === true) {
    if (asString(raw.because) === null || raw.because === '') return { state: 'malformed', why: 'not applicable needs a reason in `because`' };
    return { state: 'not_applicable', answer: raw };
  }
  if (raw.delegated === true) {
    return { state: 'delegated', answer: raw, decided: isDecision(raw.agent_decision) };
  }
  if (raw.delegated === false) {
    if (!('value' in raw) || !('verbatim' in raw)) return { state: 'malformed', why: 'a user answer carries verbatim and value' };
    return { state: 'user', answer: raw };
  }
  return { state: 'malformed', why: 'neither a user answer (delegated: false), a delegation (delegated: true) nor not applicable' };
}

/**
 * A written agent decision: it carries its choice (`value`) and a non-empty
 * `reasoning`. An empty object is not a decision.
 */
export function isDecision(raw: Json | undefined): boolean {
  return isObject(raw) && 'value' in raw && typeof raw.reasoning === 'string' && raw.reasoning.trim() !== '';
}

export function answered(state: AnswerState): boolean {
  return state.state === 'user' || state.state === 'delegated' || state.state === 'not_applicable';
}

// ------------------------------------------------------------------ loading

export function loadCollection(dir: string, project?: JsonObject): JsonObject | null {
  return loadCollectionForDir(dir, project);
}

export function collectItems(project: JsonObject, ctx: Pick<Ctx, 'collection'>): Item[] {
  const interview = isObject(project.interview) ? project.interview : {};
  const items: Item[] = [];
  for (const q of asArray(interview.framing)) {
    if (!isObject(q) || asString(q.id) === null) continue;
    const id = q.id as string;
    items.push({ id, kind: 'framing', path: `interview.framing[${id}].answer`, record: q, raw: q.answer ?? null, state: classify(q.answer, ctx) });
  }
  for (const w of asArray(interview.waypoints)) {
    if (!isObject(w) || asString(w.id) === null) continue;
    const id = w.id as string;
    items.push({ id, kind: 'waypoint', path: `interview.waypoints[${id}].guide`, record: w, raw: w.guide ?? null, state: classify(w.guide, ctx) });
  }
  const post = isObject(interview.post) ? interview.post : {};
  for (const p of asArray(post.items)) {
    if (!isObject(p) || asString(p.id) === null) continue;
    const id = p.id as string;
    items.push({ id, kind: 'post', path: `interview.post.items[${id}].guide`, record: p, raw: p.guide ?? null, state: classify(p.guide, ctx) });
  }
  return items;
}

function collectSteps(project: JsonObject, refusals: Finding[]): Step[] {
  const plan = isObject(project.plan) ? project.plan : {};
  const steps: Step[] = [];
  asArray(plan.steps).forEach((s, index) => {
    const path = `plan.steps[${index}]`;
    if (!isObject(s) || asString(s.id) === null) {
      refusals.push({ code: 'STEP_MALFORMED', path, message: `${path}: a step is an object with a string id` });
      return;
    }
    const id = s.id as string;
    if (s.phase !== 'rig' && s.phase !== 'post') {
      refusals.push({ code: 'STEP_MALFORMED', path: `plan.steps[${id}]`, message: `plan.steps[${id}]: phase is 'rig' or 'post', got ${JSON.stringify(s.phase ?? null)}` });
      return;
    }
    steps.push({ index, id, path: `plan.steps[${id}]`, phase: s.phase, record: s });
  });
  return steps;
}

export function collectSignoffs(project: JsonObject, refusals: Finding[]): Signoff[] {
  const out: Signoff[] = [];
  asArray(project.signoffs).forEach((s, index) => {
    const path = `signoffs[${index}]`;
    if (!isObject(s)) {
      refusals.push({ code: 'SIGNOFF_MALFORMED', path, message: `${path}: not an object` });
      return;
    }
    const stage = asString(s.stage);
    const missing = ['stage', 'by', 'at', 'verbatim'].filter((k) => asString(s[k]) === null);
    if (missing.length > 0) {
      refusals.push({ code: 'SIGNOFF_MALFORMED', path, message: `${path}: missing ${missing.join(', ')} (a sign-off is stage, checkpoint, by, at, verbatim)` });
      return;
    }
    if ((s.by as string).toLowerCase() === 'agent') {
      refusals.push({ code: 'SIGNOFF_NOT_HUMAN', path, message: `${path} (stage ${stage}): signed by 'agent'; a stage moves only on a human sign-off` });
      return;
    }
    const checkpoint = asString(s.checkpoint);
    const steps = Array.isArray(s.steps) ? s.steps.filter((x): x is string => typeof x === 'string') : null;
    out.push({ index, stage: stage as string, checkpoint, at: time(s.at), steps, record: s });
  });
  return out;
}

// ------------------------------------------------------------------- helpers

function signoffsFor(ctx: Pick<Ctx, 'signoffs'>, stage: string): Signoff[] {
  return ctx.signoffs.filter((s) => s.stage === stage && s.checkpoint === null);
}
function signed(ctx: Ctx, stage: string): boolean {
  return signoffsFor(ctx, stage).length > 0;
}
function effectiveIndex(ctx: Ctx): number {
  return stageIndex(ctx.effectiveStage);
}
function stepFor(ctx: Ctx, id: string): Step | undefined {
  return ctx.steps.find((s) => s.id === id);
}
export function itemFor(ctx: Ctx, id: string): Item | undefined {
  return ctx.items.find((i) => i.id === id);
}
/** Every post item answered not applicable — the project may skip `post` and `direction-review`. */
export function postNotPassed(ctx: Pick<Ctx, 'items'>): boolean {
  const post = ctx.items.filter((i) => i.kind === 'post');
  return post.length > 0 && post.every((i) => i.state.state === 'not_applicable');
}

/**
 * Where a paused project resumes, and what its checks are applied as: the
 * first stage closed by a sign-off that has none, or, before it, a `bar` stage
 * that names its steps (`parts`) while one of them in the plan is not `done`.
 * Amendments resume at unfinished bars only within an amended stage suffix.
 * Ordinary paused records retain their previous resume behavior.
 */
function firstUnsignedStage(signoffs: Signoff[], steps: Step[], predatesPartsReview: boolean, newOrder = false, amendedFrom = Infinity, noPost = false): string {
  const amended = Number.isFinite(amendedFrom);
  for (const s of newOrder ? STAGES : LEGACY_STAGES) {
    if (amended && noPost && SKIPPED_WHEN_NO_POST.includes(s.id)) continue;
    // A project that predates parts-review resumes where it would have before the two stages existed.
    if (predatesPartsReview && (s.id === PARTS_REVIEW || s.id === 'parts')) continue;
    const enforceBar = amended ? stageIndex(s.id) >= amendedFrom : s.steps !== undefined;
    if (s.closed_by === 'bar' && enforceBar) {
      if (steps.some((x) => (amended ? stageOfStep(x.phase, x.id) === s.id : s.steps?.includes(x.id)) && (asString(x.record.status) ?? 'pending') !== 'done')) return s.id;
      continue;
    }
    if (s.closed_by === 'signoff' && !signoffs.some((x) => x.stage === s.id && x.checkpoint === null)) return s.id;
  }
  return STAGES[STAGES.length - 1]?.id ?? 'accepted';
}

function compositionOnlyPostQuestions(project: JsonObject, items: readonly Item[]): boolean {
  const post = items.filter(item => item.kind === 'post');
  return hasStageOrder(project) && post.some(item => item.id === CURRENT_POST_QUESTION)
    && !post.some(item => isRetiredPostQuestion(item.id));
}

export function isCurrentPathProject(project: JsonObject, items: readonly Item[]): boolean {
  // Adoption starts the current walk while retaining numbered evidence.
  if (isCurrentProject(project)) return true;
  if (hasNumberedOutputs(project)) return false;
  if (project.stage === 'parts') return true;
  // A composition-only interview also identifies the current path before
  // the first output, including when an uncovered question has a chat pick.
  if (compositionOnlyPostQuestions(project, items)) return true;
  const usesLegacyRigInterview = items.some(item => item.kind !== 'post'
    && (pendingInterviewOptions(item) !== undefined
      || ((item.state.state === 'user' || item.state.state === 'delegated') && !stepPlanValue(project, item, item.state.answer))));
  return !usesLegacyRigInterview;
}

export const PLANNED_SEETHROUGH_LAYERS_MISSING = 'PLANNED_SEETHROUGH_LAYERS_MISSING';
export const PLANNED_MOTION_RENDER_MISSING = 'PLANNED_MOTION_RENDER_MISSING';
const PLANNED_STEP_INCOMPLETE = 'PLANNED_STEP_INCOMPLETE';
export const PLANNED_STEP_OUTPUTS_SINCE = '2026-12-03T18:00:00Z';
export const ADVANCE_STALE_PARTS_SINCE = '2026-12-04T04:00:00Z';

type DeclaredStepOutput =
  | { id: 'seethrough'; boundLayers: string | undefined }
  | { id: 'motion'; stale: boolean }
  | { id: typeof PHYSICS_PLAN_STEP; step: Pick<Step, 'record'>; requireDeclaration: boolean }
  | { id: 'current'; kind: CurrentKind; steps: readonly JsonObject[]; now: number;
      checked: Pick<CheckReport, 'refusals' | 'warnings' | 'bound_layers'> };

/**
 * Undefined means the declared output meets this row's evidence requirement.
 * Callers supply the verified Layers binding and any motion staleness from the
 * surrounding check. The caller decides when to check and how to date a finding.
 * Current output groups also need a live binding and the evidence for their declared rows.
 */
export function declaredStepOutputFinding(dir: string, project: JsonObject, output: DeclaredStepOutput): Finding | undefined {
  switch (output.id) {
    case 'seethrough': {
      if (output.boundLayers) return;
      const path = 'plan.steps[seethrough]';
      return { code: PLANNED_SEETHROUGH_LAYERS_MISSING, path,
        message: `${path}: the completed step needs a bound layers.json from the registered painting, its verified opaque working copy, or the registered PSD used for export. Restore the recorded folder, prepare See-through layers, or register an authored PSD with rig-create input add <PSD> --origin <origin> and export it with rig-parts layers --export <run-folder> <PSD>. Bind the folder with rig-create derived add --source <actual-layer-source> --file <run-folder>.` };
    }
    case 'motion': {
      if (!output.stale && hasRecordedMotionRender(dir, project)) return;
      const code = PLANNED_MOTION_RENDER_MISSING;
      const path = 'plan.steps[motion]';
      const reason = 'the step needs the verified frame inventory bound by current.motion before done';
      const motion = isObject(project.current) ? project.current.motion : undefined;
      return !output.stale && isObject(motion)
        ? withProjectRestore(code, path, reason, 'If rebuilding, render the rig and run rig-create record motion --from <render-out>.')
        : { code, path, message: output.stale
          ? `${path}: current.motion is stale. Render the current rig and run rig-create record motion --from <render-out> before advancing.`
          : `${path}: ${reason}. Restore the recorded files or render the rig and run rig-create record motion --from <render-out>.` };
    }
    case PHYSICS_PLAN_STEP:
      return plannedRigPhysicsFinding(dir, project, output.step, output.requireDeclaration);
    case 'current': {
      const { kind, steps, checked } = output;
      const path = `current.${kind}`;
      const invalid = checked.refusals.find(finding => finding.path === path
        || finding.path.startsWith(`${path}.`) || finding.path.startsWith(`${outputRoot(kind)}/`));
      if (invalid) return invalid;
      const binding = boundAdvanceOutputFinding(dir, project, kind, 'complete plan work', checked);
      if (binding) return binding;
      for (const step of steps) {
        const policy = producerBarFinding(dir, project, step, output.now);
        if (policy) return policy;
      }
      if (kind === 'parts' && steps.some(step => step.id === 'seethrough')) {
        const inputs = { dir, project, refusals: [], warnings: [] };
        const boundLayers = checked.bound_layers ?? checkPreparedInputs(inputs, true, checkInputs(inputs, true)).boundLayers;
        return declaredStepOutputFinding(dir, project, { id: 'seethrough', boundLayers });
      }
      if (kind === 'motion') return declaredStepOutputFinding(dir, project, { id: 'motion', stale: false });
      const constraints = kind === 'rig' ? steps.find(step => step.id === PHYSICS_PLAN_STEP) : undefined;
      if (constraints) return declaredStepOutputFinding(dir, project, {
        id: PHYSICS_PLAN_STEP, step: { record: constraints }, requireDeclaration: true,
      });
      return;
    }
  }
}

function stepCursorSubstage(project: JsonObject, stage: ProjectStage, items: readonly Item[], statusOf?: StepStatusReader): string {
  const current = isObject(project.current) ? project.current : {};
  const steps = asArray(isObject(project.plan) ? project.plan.steps : undefined).filter(isObject);
  const done = (step: JsonObject) => {
    const kind = derivedStepKind(project, step);
    // Record-only readers interpret the cursor without opening producer files.
    return kind ? (statusOf ? statusOf(step) === 'done' : isObject(current[kind])) : step.status === 'done';
  };
  if (stage === 'parts' && hasStageOrder(project) && !isObject(current.parts)) {
    const partsSteps = steps.filter(step => step.phase === 'rig' && PARTS_STEPS.includes(String(step.id)));
    const completed = partsSteps.some(step => step.id === 'assemble') && partsSteps.every(done);
    const pending = items.some(item => interviewStageOfGuide(item.id, item.kind === 'post', true) === 'interview'
      && pendingInterviewOptions(item) !== undefined);
    if (!completed && (pending || silentInterviewItems(project, items, 'interview').length > 0)) return 'interview';
  }
  if (stage === 'rigging') return 'rigging-interview';
  if (stage === 'motion') {
    return isObject(current.rig) && !steps.some(step => step.phase === 'rig'
      && !(step.id === 'motion' && derivedStepKind(project, step) === 'motion')
      && stageOfStep('rig', String(step.id)) === 'rigging' && !done(step))
      ? 'rig-review' : 'rigging';
  }
  if (stage === 'direction') {
    const currentPath = isCurrentPathProject(project, items);
    const openChoice = items.some(item => item.kind === 'post' && (!currentPath || !isRetiredPostQuestion(item.id))
      && (!answered(item.state) || pendingInterviewOptions(item) !== undefined));
    if (openChoice || (currentPath && currentStepPlan(project, 'direction') === undefined)) return 'post-interview';
    return isObject(current.direction) && !steps.some(step => step.phase === 'post' && !done(step))
      ? 'direction-review' : 'post';
  }
  return stage;
}

/** Interpret the stored cursor for historical phase readers, before pause and amendment handling. */
export function interpretProjectStage(project: JsonObject, items: readonly Item[], statusOf?: StepStatusReader): string | undefined {
  const raw = project.stage;
  if (!canonicalProjectStage(raw) || typeof raw !== 'string') return undefined;
  if (!isProjectStage(raw)) return raw;
  const latest = [...asArray(project.advances), ...asArray(project.reopens), ...asArray(project.pauses)]
    .filter(isObject).filter(entry => typeof entry.stage === 'string' && Number.isFinite(time(entry.at)))
    .sort((a, b) => time(a.at) - time(b.at)).at(-1);
  const currentValues = matchesStageValues(project.stage_values, STAGE_VALUES);
  // A step-status write can translate the cursor without changing its last historical move.
  if (latest && canonicalProjectStage(latest.stage) === raw) {
    if (latest.order === PROJECT_STAGE_ORDER) return stepCursorSubstage(project, raw, items, statusOf);
    if (currentValues) return asString(latest.stage) ?? raw;
  }
  const stepCursor = raw === 'motion' || raw === 'direction' || currentValues;
  return stepCursor ? stepCursorSubstage(project, raw, items, statusOf) : raw;
}

/**
 * The date of the project's first `plan-approved` sign-off when it is before
 * `PARTS_REVIEW_SINCE`, else `null`. Read from the sign-off, not from
 * `stage_values` or a schema mark: leaving `plan-approved` is what put a
 * project past the place the two stages now stand, and that sign-off is the
 * dated, human act that did it. An undated sign-off does not count.
 */
function planApprovedBeforePartsReview(signoffs: Signoff[]): string | null {
  const since = Date.parse(PARTS_REVIEW_SINCE);
  const times = signoffs.filter((s) => s.stage === 'plan-approved' && s.checkpoint === null && !Number.isNaN(s.at)).map((s) => s.at);
  if (times.length === 0) return null;
  const first = Math.min(...times);
  return first < since ? new Date(first).toISOString() : null;
}

/** The stages a step's checkpoint sign-off may name: its stage, and for a parts step of a project that predates `parts`, `rigging` as well. */
function checkpointStages(ctx: Ctx, step: Step): string[] {
  const stage = stageOfStep(step.phase, step.id);
  const legacy = stageOfStep(step.phase, '');
  return ctx.predatesPartsReview !== null && stage !== legacy ? [stage, legacy] : [stage];
}

/** The waypoints and post items a project is checked against at the installed parts (`packages upgrade` regenerates `config[]` from it). */
export function deriveProjectWaypoints(project: JsonObject, parts: PartsSections,
  items = collectItems(project, { collection: null })): DerivedSet {
  const interview = isObject(project.interview) ? project.interview : {};
  const turnInterview = asArray(interview.waypoints).some(w => isObject(w) && w.id === 'turn')
    || interview.turn_question === TURN_QUESTION_SPEC;
  const legacyPost = !compositionOnlyPostQuestions(project, items);
  return deriveWaypoints(parts.sections, turnInterview, legacyPost);
}

// -------------------------------------------------------------------- checks

function checkDerived(ctx: Ctx, parts: PartsSections, derived: DerivedSet): void {
  const interview = isObject(ctx.project.interview) ? ctx.project.interview : {};
  for (const section of derived.unplaced) {
    ctx.refusals.push({
      code: 'SECTION_UNPLACED',
      path: `@rig-c/parts ${parts.version} section '${section}'`,
      message: `@rig-c/parts ${parts.version} has section '${section}', which the placement table does not place; decide whether it is a waypoint, a post item or not a direction call (src/waypoints.ts, docs/INTERVIEW.md § Waypoints)`,
    });
  }
  for (const section of derived.retired) {
    ctx.warnings.push({ code: 'SECTION_RETIRED', path: `src/waypoints.ts '${section}'`, message: `the placement table places '${section}', which @rig-c/parts ${parts.version} no longer has` });
  }
  const questionSet = asString(interview.question_set) ?? '';
  if (!questionSet.includes(`@rig-c/parts ${parts.version}`)) {
    ctx.warnings.push({
      code: 'QUESTION_SET_STALE',
      path: 'interview.question_set',
      message: `interview.question_set is ${JSON.stringify(questionSet)}; the installed @rig-c/parts is ${parts.version}; run rig-create packages upgrade --by <operator> to record the move`,
    });
  }
  const recordWaypoints = ctx.items.filter((i) => i.kind === 'waypoint');
  for (const d of derived.waypoints) {
    const w = recordWaypoints.find((i) => i.id === d.id);
    if (w === undefined) {
      ctx.refusals.push({ code: 'WAYPOINT_MISSING', path: `interview.waypoints[${d.id}]`, message: `interview.waypoints has no '${d.id}', which @rig-c/parts ${parts.version} passes (sections ${d.config.join(', ')}); the question was never asked` });
      continue;
    }
    const listed = asArray(w.record.config).filter((c): c is string => typeof c === 'string').sort();
    const expected = [...d.config].sort();
    if (listed.join(',') !== expected.join(',')) {
      ctx.warnings.push({ code: 'WAYPOINT_CONFIG_STALE', path: `interview.waypoints[${d.id}].config`, message: `interview.waypoints[${d.id}].config lists [${listed.join(', ')}]; @rig-c/parts ${parts.version} places [${expected.join(', ')}] there; run rig-create packages upgrade --by <operator> to regenerate it` });
    }
  }
  for (const w of recordWaypoints) {
    if (!derived.waypoints.some((d) => d.id === w.id)) {
      ctx.warnings.push({ code: 'WAYPOINT_UNKNOWN', path: `interview.waypoints[${w.id}]`, message: `interview.waypoints[${w.id}] is not derived from @rig-c/parts ${parts.version}; no section is placed there` });
    }
  }
  const recordPost = ctx.items.filter((i) => i.kind === 'post');
  for (const d of derived.post_items) {
    if (!recordPost.some((i) => i.id === d.id)) {
      ctx.refusals.push({ code: 'POST_ITEM_MISSING', path: `interview.post.items[${d.id}]`, message: `interview.post.items has no '${d.id}'${d.config.length > 0 ? ` (sections ${d.config.join(', ')})` : ''}` });
    }
  }
  for (const id of FRAMING_IDS) {
    if (!ctx.items.some((i) => i.kind === 'framing' && i.id === id)) {
      ctx.refusals.push({ code: 'FRAMING_MISSING', path: `interview.framing[${id}]`, message: `interview.framing has no '${id}'` });
    }
  }
}

function checkAnswers(ctx: Ctx, currentPath: boolean): void {
  const cur = effectiveIndex(ctx);
  const interviewIdx = stageIndex('interview');
  const postInterviewIdx = stageIndex('post-interview');
  for (const item of ctx.items) {
    const { state, path } = item;
    const interviewStage = interviewStageOfGuide(item.id, item.kind === 'post', hasStageOrder(ctx.project));
    const ownInterview = stageIndex(interviewStage);
    if (state.state === 'malformed') {
      ctx.refusals.push({ code: 'ANSWER_MALFORMED', path, message: `${path}: ${state.why}` });
      continue;
    }
    if (state.state === 'unresolved') {
      ctx.refusals.push({ code: 'INHERITED_UNRESOLVED', path, message: `${path}: ${state.why}` });
      continue;
    }
    if (state.state === 'silent') {
      if (currentPath && item.kind === 'post' && isRetiredPostQuestion(item.id)) continue;
      if (hasStageOrder(ctx.project) && cur < ownInterview) continue;
      // A proposed step plan answers its step's questions as a whole (INTERVIEW.md § Step plans).
      if (coveredByStepPlan(ctx.project, item)) continue;
      const via = state.via === undefined ? '' : ` (${state.via})`;
      if (item.kind === 'post') {
        if (cur < postInterviewIdx) continue;
        const postRemedy = `register options with rig-create interview-options ${item.id} and relay the owner's choice with rig-create interview-answer ${item.id} --owner-chat`;
        if (cur === postInterviewIdx) {
          ctx.refusals.push({ code: 'INTERVIEW_INCOMPLETE', path, message: `${path}: not answered yet${via} in stage direction; ${postRemedy}` });
        } else {
          ctx.refusals.push({ code: 'POST_ITEM_SILENT', path, message: `${path}: no guide and no delegation${via} after the direction interview phase; ${postRemedy}` });
        }
        continue;
      }
      const stageName = canonicalProjectStage(interviewStage) ?? 'parts';
      const planStep = path === 'interview.waypoints[motion].guide' ? 'motion' : interviewStageOfGuide(item.id, false, true) === 'interview' ? 'parts' : 'rigging';
      const guideRemedy = `propose the ${planStep} step plan with rig-create plan propose ${planStep} (and record any code-read value with rig-create interview-decision ${item.id}) or relay an owner choice with rig-create interview-answer ${item.id} --owner-chat`;
      if (cur <= (hasStageOrder(ctx.project) ? ownInterview : interviewIdx)) {
        ctx.refusals.push({ code: 'INTERVIEW_INCOMPLETE', path, message: `${path}: not answered yet${via} in stage ${stageName}; ${guideRemedy}` });
      } else {
        const code = item.kind === 'framing' ? 'FRAMING_SILENT' : 'WAYPOINT_SILENT';
        ctx.refusals.push({ code, path, message: `${path}: no guide and no delegation${via} after the ${stageName} interview phase; ${guideRemedy}` });
      }
      continue;
    }
    if (item.kind !== 'framing' && state.state === 'user' && 'agent_decision' in state.answer) {
      const decision = state.answer.agent_decision;
      const covers = isObject(decision) ? asString(decision.covers) : null;
      if (covers === null || covers.trim() === '') {
        ctx.refusals.push({ code: 'GUIDE_PARTIAL_UNMARKED', path, message: `${path}: a partial guide's agent_decision needs nonempty covers naming the remainder delegated to the agent` });
      }
      const approvedBy = approvalStageOfGuide(item.id, item.kind === 'post', hasStageOrder(ctx.project));
      if (signed(ctx, approvedBy) && !isDecision(decision)) {
        ctx.refusals.push({ code: 'DELEGATION_UNDECIDED', path, message: `${path}: the partially delegated remainder needs agent_decision.value and nonempty reasoning before ${approvedBy} is signed` });
      }
    }
    if (state.state === 'delegated' && !state.decided) {
      const approvedBy = approvalStageOfGuide(item.id, item.kind === 'post', hasStageOrder(ctx.project));
      if (signed(ctx, approvedBy)) {
        ctx.refusals.push({ code: 'DELEGATION_UNDECIDED', path, message: `${path}: delegated, but agent_decision is missing and ${approvedBy} is signed; the agent's decision is written before the plan is signed` });
      }
    }
  }
}

const curStageIndex = (ctx: Ctx): number => stageIndex(ctx.effectiveStage);

export const PLAN_STEP_ANSWER_SINCE = '2026-11-22T00:00:00Z';

export function priorPlanAnswerDates(item: Item): number[] {
  return asArray(item.record.history).flatMap(raw => {
    const state = classify(raw, { collection: null });
    if (!('answer' in state) || hasPendingOther({ ...item, raw, state })) return [];
    const at = time(state.answer.at);
    return Number.isFinite(at) ? [at] : [];
  });
}

function checkPlanAnswerOrder(ctx: Ctx, step: Step, restsOn: string[], approval: string, previousEdit: JsonObject | undefined, now: number, currentPath: boolean): void {
  if ((approval !== 'rigging-interview' && approval !== 'post-interview') || curStageIndex(ctx) < stageIndex(approval)) return;
  let latest: { path: string; at: number; historical: boolean } | undefined;
  for (const id of restsOn) {
    const item = itemFor(ctx, id);
    const state = item?.state;
    if (!item || item.kind === 'framing' || !state || !('answer' in state) || hasPendingOther(item)) continue;
    const currentAt = time(state.answer.at);
    // On the current path check still enforces answer-before-draft. A later pick
    // prompts replanning at next and direction write without invalidating stored work.
    const at = currentPath ? Math.min(currentAt, ...priorPlanAnswerDates(item)) : currentAt;
    if (Number.isFinite(at) && (!latest || at > latest.at)) latest = { path: item.path, at, historical: at < currentAt };
  }
  if (!latest) return;
  const stamp = time(step.record.drafted_at);
  const revision = previousEdit?.action === 'revised' ? time(previousEdit.at) : NaN;
  const plan = isObject(ctx.project.plan) ? ctx.project.plan : undefined;
  const rigging = approval === 'rigging-interview' ? time(plan?.rigging_drafted_at) : NaN;
  const known = Number.isFinite(stamp) ? stamp : revision;
  const at = Number.isFinite(known) ? known : rigging;
  if (Number.isFinite(known) && at >= latest.at) return;
  const proof = Number.isFinite(stamp) ? `${step.path}.drafted_at`
    : Number.isFinite(revision) ? 'last same-id plan.replaced revision'
    : 'plan.rigging_drafted_at (latest rigging plan edit)';
  const basis = `${latest.path}${latest.historical ? ' first recorded answer at' : '.at'} ${new Date(latest.at).toISOString()}`;
  const remedy = planStepCompleted(ctx.project, step.record)
    ? `review the recorded answer, ${!currentPath && completedPlanStepNeedsAmendment(ctx.project, step.record, now)
      ? `record an owner amendment at ${approval} or earlier after completion, ` : ''}then use plan replace ${step.id} with the same phase and the reviewed definition`
    : `record the answer, then use plan revise ${step.id}`;
  if (at < latest.at) {
    const findings = latest.at >= Date.parse(PLAN_STEP_ANSWER_SINCE) ? ctx.refusals : ctx.warnings;
    findings.push({ code: 'PLAN_STEP_PREDATES_ANSWER', path: step.path,
      message: `${step.path}: ${proof} at ${new Date(at).toISOString()} precedes ${basis}; ${remedy}` });
  } else {
    const evidence = Number.isFinite(rigging) ? `${proof} at ${new Date(rigging).toISOString()} does not date this step`
      : 'no per-step draft or revision date is recorded';
    ctx.warnings.push({ code: 'PLAN_STEP_DRAFT_DATE_UNKNOWN', path: step.path,
      message: `${step.path}: ${evidence} to compare with ${basis}; ${remedy}` });
  }
}

function checkPlan(ctx: Ctx, replaced: JsonObject[], now: number, currentPath: boolean): void {
  const planSigned = signed(ctx, 'plan-approved') || signed(ctx, 'rigging-interview');
  if (planSigned && ctx.steps.length === 0) {
    ctx.refusals.push({ code: 'PLAN_EMPTY', path: 'plan.steps', message: 'plan-approved is signed, but plan.steps is empty' });
  }
  const recordWaypointIds = new Set(ctx.items.filter((i) => i.kind === 'waypoint').map((i) => i.id));
  const seen = new Set<string>();
  const events = collectReopens(ctx.project, []);
  const history = collectSignoffs(ctx.project, []);
  const previousEdits = new Map(replaced.map(entry => [(entry.step as JsonObject).id, entry]));
  for (const step of ctx.steps) {
    const { path, record } = step;
    const derived = derivedPlanFields(ctx.project, step.id);
    if (derived && record.does === undefined && record.produces === undefined
      && Object.entries(derived).some(([key, value]) => JSON.stringify(record[key]) !== JSON.stringify(value))) {
      ctx.refusals.push({ code: 'PLAN_STEP_INVALID', path, message: `${path}: restore the derived row with plan replace and record any owner policy with plan bar-amend` });
    }
    // An interview-answer amendment cuts only the approvals of steps resting on the changed answer.
    const stepEvents = stepLapseEvents(events, record.rests_on);
    const approving: Ctx = stepEvents.length === events.length ? ctx
      : { ...ctx, signoffs: history.filter(s => HISTORICAL_STAGE_VALUES.includes(s.stage) && liveRecordedSignoff(stepEvents, s)) };
    if (seen.has(step.id)) ctx.refusals.push({ code: 'STEP_MALFORMED', path, message: `${path}: id '${step.id}' is used by more than one step` });
    seen.add(step.id);
    if (step.phase === 'rig' && !recordWaypointIds.has(step.id)) {
      ctx.refusals.push({ code: 'STEP_NOT_A_WAYPOINT', path, message: `${path}: a rig step's id is the waypoint's; '${step.id}' is no waypoint of this interview` });
    }
    const laterDraft = hasStageOrder(ctx.project) && stageIndex(stageOfStep(step.phase, step.id)) > curStageIndex(ctx)
      && (record.status === undefined || record.status === 'pending');
    const restsOn = asArray(record.rests_on).filter((x): x is string => typeof x === 'string');
    if (restsOn.length === 0) {
      ctx.refusals.push({ code: 'STEP_NO_BASIS', path, message: `${path}: rests_on is empty; a step never rests on nothing` });
    }
    for (const id of restsOn) {
      const item = itemFor(ctx, id);
      if (item === undefined) {
        ctx.refusals.push({ code: 'STEP_BASIS_UNKNOWN', path, message: `${path}: rests on '${id}', which is no framing, waypoint or post item of this interview` });
      } else if (!answered(item.state) && !laterDraft && !coveredByStepPlan(ctx.project, item)) {
        ctx.refusals.push({ code: 'STEP_BASIS_SILENT', path, message: `${path}: rests on '${id}', which has no answer (${item.path} is ${item.state.state})` });
      }
    }
    const approvedBy = approvalStageOfStep(step.phase, step.id, hasStageOrder(ctx.project));
    const approval = latestSignoff(approving, approvedBy, step.id);
    if (currentPath || approval === undefined) checkPlanAnswerOrder(ctx, step, restsOn, approvedBy, previousEdits.get(step.id), now, currentPath);
    const status = record.status === undefined ? 'pending' : record.status;
    if (typeof status !== 'string' || !['pending', 'in-progress', 'at-checkpoint', 'done'].includes(status)) {
      ctx.refusals.push({ code: 'STEP_STATUS_UNKNOWN', path: `${path}.status`, message: `${path}.status: unknown status ${JSON.stringify(status)}; use pending before approval, then in-progress, at-checkpoint or done` });
      continue;
    }
    const checkpoint = classify(record.checkpoint, { collection: null });
    if (
      signed(approving, approvedBy) &&
      checkpoint.state === 'delegated' &&
      (!checkpoint.decided || typeof (checkpoint.answer.agent_decision as JsonObject).value !== 'boolean')
    ) {
      ctx.refusals.push({ code: 'DELEGATION_UNDECIDED', path: `${path}.checkpoint`, message: `${path}.checkpoint: delegated, but agent_decision has no boolean value and reasoning, and ${approvedBy} is signed` });
    }
    if (checkpoint.state === 'malformed') {
      ctx.refusals.push({ code: 'ANSWER_MALFORMED', path: `${path}.checkpoint`, message: `${path}.checkpoint: ${checkpoint.why}` });
    }
  }
  if (planSigned) {
    for (const item of ctx.items) {
      if (item.kind !== 'waypoint' || item.id === 'turn' || !signed(ctx, approvalStageOfStep('rig', item.id, hasStageOrder(ctx.project)))) continue;
      if ((item.state.state === 'user' || item.state.state === 'delegated') && !ctx.steps.some((s) => s.phase === 'rig' && s.id === item.id)) {
        ctx.refusals.push({ code: 'STEP_MISSING_FOR_WAYPOINT', path: `plan.steps[${item.id}]`, message: `waypoint '${item.id}' has a guide but the signed plan has no rig step '${item.id}'; one step per waypoint the plan passes` });
      }
    }
  }
}

function checkStages(ctx: Ctx): void {
  for (const s of ctx.signoffs) {
    const path = `signoffs[${s.index}]`;
    if (stageIndex(s.stage) === -1 && s.stage !== PAUSED_STAGE) {
      ctx.refusals.push({ code: 'SIGNOFF_UNKNOWN_STAGE', path, message: `${path}: stage '${s.stage}' is not a stage (${HISTORICAL_STAGE_VALUES.join(', ')})` });
      continue;
    }
    if (s.checkpoint !== null) {
      const step = stepFor(ctx, s.checkpoint);
      if (step === undefined || !checkpointStages(ctx, step).includes(s.stage)) {
        ctx.refusals.push({ code: 'SIGNOFF_UNKNOWN_CHECKPOINT', path, message: `${path}: checkpoint '${s.checkpoint}' names no plan step of the '${s.stage}' phase` });
      }
    }
  }
  const pause = asArray(ctx.project.pauses).at(-1);
  if (ctx.stage === PAUSED_STAGE && !(isObject(pause) && isUnsignedCurrentPause(ctx, pause))
    && !ctx.signoffs.some((s) => s.stage === PAUSED_STAGE)) {
    ctx.refusals.push({ code: 'PAUSED_UNSIGNED', path: 'stage', message: 'stage is paused without a current pause entry or a paused sign-off; restore the pause history' });
  }
  checkPartsStages(ctx);
}

/**
 * The parts are made and reviewed before any rig is built (rig-c/create#48):
 * past `parts`, every step it runs is `done` (its bar met); no step of
 * `rigging` has run before `parts-review` is signed; and a project that passed
 * `plan-approved` before the two stages existed is reported, not refused.
 *
 * Once rigging has started (the stage is past `parts-review`, or a rigging
 * step is past `pending`) and until a rig version is accepted at rig-review
 * (while the stage is at most `rigging`, or no rig version is accepted yet),
 * the latest numbered `parts-review` sign-off binds its retained API response (src/parts-verdict-record.ts). An in-flight
 * project keeps the warning above and is not asked for one.
 */
function checkPartsStages(ctx: Ctx): void {
  const cur = effectiveIndex(ctx);
  const reviewIdx = stageIndex(PARTS_REVIEW);
  if (ctx.predatesPartsReview !== null) {
    if (cur > reviewIdx && !signed(ctx, PARTS_REVIEW)) {
      const name = asString(ctx.project.name) ?? basename(ctx.dir);
      ctx.warnings.push({
        code: 'PARTS_REVIEW_PREDATES_STAGE',
        path: 'signoffs',
        message: `project '${name}' passed plan-approved at ${ctx.predatesPartsReview}, before the parts and parts-review stages existed (${PARTS_REVIEW_SINCE}); its parts were not reviewed before rigging, and no sign-off is assumed for them`,
      });
    }
    // A legacy project may omit a map, but a map it does carry is checked in full.
    if (latestSignoff(ctx, PARTS_REVIEW)?.record.diff_map !== undefined || ctx.project.diff_map !== undefined) checkPartsReviewEvidence(ctx);
    return;
  }
  checkPartsReviewEvidence(ctx);
}

function checkPartsReviewEvidence(ctx: Ctx): void {
  const cur = effectiveIndex(ctx);
  const reviewIdx = stageIndex(PARTS_REVIEW);
  const riggingStarted =
    cur > reviewIdx || ctx.steps.some((s) => stageOfStep(s.phase, s.id) === 'rigging' && (asString(s.record.status) ?? 'pending') !== 'pending');
  // The parts gate rigging until a rig version is accepted at rig-review; after that a numbered part change is a new
  // rig version, which RIG_VERSION_UNACCEPTED refuses (src/review.ts), and derived/ need not survive a clone. On the
  // current path, handoff refuses a missing or changed recorded rig file with CURRENT_RIG_FILES_CHANGED.
  const gating = cur <= stageIndex('rigging') || latestAccepted(readVersions(ctx.project)) === null;
  if (!riggingStarted || !gating) return;
  const latest = latestSignoff(ctx, PARTS_REVIEW);
  if (latest === undefined || isCurrentPartsSignoff(latest.record)) return;
  const at = `signoffs[${latest.index}]`;
  let partsFile: string | undefined;
  if (!recordedPartsFinding(ctx.dir, ctx.project, latest.record, at)) partsFile = recordedPartsVerdict(ctx.dir, ctx.project, latest.record.draft_id, latest.record.evidence, { requireAvailable: false }).partsFile;
  checkDiffMap(ctx.dir, latest.record, at, partsFile, ctx.refusals, ctx.warnings, ctx.project);
}

/**
 * Every numbered parts-review signature, reopened ones included, binds a retained API receipt.
 * Legacy saved-file bindings WARN without opening their files.
 */
function checkPartsVerdictDrafts(ctx: Ctx, history: readonly Signoff[]): void {
  for (const s of history) {
    if (s.stage !== PARTS_REVIEW || isCurrentPartsSignoff(s.record)) continue;
    const finding = recordedPartsFinding(ctx.dir, ctx.project, s.record, `signoffs[${s.index}]`);
    if (finding) (finding.code === 'PARTS_VERDICT_FILE_LEGACY' ? ctx.warnings : ctx.refusals).push(finding);
  }
}

/** The latest stage-level sign-off, optionally covering a step, by date then array position. Undated counts as earliest. */
function latestSignoff(ctx: Pick<Ctx, 'signoffs'>, stage: string, stepId?: string): Signoff | undefined {
  let best: Signoff | undefined;
  for (const s of signoffsFor(ctx, stage)) {
    if (stepId !== undefined && s.steps !== null && !s.steps.includes(stepId)) continue;
    const at = Number.isNaN(s.at) ? -Infinity : s.at;
    const bestAt = best === undefined || Number.isNaN(best.at) ? -Infinity : best.at;
    if (best === undefined || at >= bestAt) best = s;
  }
  return best;
}

function currentTargetSignoffs(signoffs: Signoff[]): Signoff[] {
  return signoffs.filter(s => signoffTargetFormat(s.record.target) === 'current');
}

/** The exact binding that a normal record of this output can invalidate. */
export function activeCurrentSignoffTargetPath(project: JsonObject, kind: 'parts' | 'rig' | 'direction'): string | undefined {
  const stage = kind === 'parts' ? PARTS_REVIEW : kind === 'rig' ? 'rig-review' : 'direction-review';
  const reopens = collectReopens(project, []);
  const signoffs = collectSignoffs(project, []).filter(s => s.stage === stage && liveSignoff(reopens, s.stage, s.at));
  const active = latestSignoff({ signoffs: currentTargetSignoffs(signoffs) }, stage);
  const target = active?.record.target;
  if (active && isObject(target) && target.subject === `current.${kind}`) {
    return `signoffs[${active.index}].target`;
  }
}

// ---------------------------------------------------------------------- entry

interface CheckOptions {
  now: number;
  onGeneratorProvenance?: (notice: string) => void;
  forwardWrite?: boolean;
  /** Report bytes to publish with the final advance after candidate validation. */
  pendingPartsCheck?: PendingPartsCheck;
  readOnly?: boolean;
  /** Reader entry points can check pending comments on the accepted project's bound Review job. */
  includeLiveReviewComments?: boolean;
  /** The stored record before a new acceptance, which is what the job reader can verify. */
  beforeAcceptance?: JsonObject;
  recordReads?: boolean;
  recordPublication?: boolean;
  /** Internal phase readers need the stored identity and the interpreted historical effective stage. */
  rawStageReport?: boolean;
  /** Forward producer guidance can use the verified opaque working copy without exposing it in the report. */
  onFlattenedPainting?: (path: string) => void;
  /** Supply next with the verified member paths of a bound inputs/layers run. */
  onLayerInputPaths?: (paths: readonly string[]) => void;
  /** Supply next with the retained Parts comparison after publication clears it. */
  onPartsDisplayNotice?: (finding: Finding) => void;
  onPartsMembership?: (membership: RigPartsMembership) => void;
  /** Exact target selected by the resume writer when validating the pause exit. */
  resumeStage?: string;
  includeRoutedAnswerWarnings?: boolean;
  /** Candidate `comment_closures[]` index whose `after` hashes must match disk at write time. */
  verifyingCommentClosure?: number;
  /** Test-only override for the running Create version; never set by any CLI path. */
  runningCreateVersion?: string;
}

/**
 * With a candidate record, validate the would-be write against the same project files without writing it.
 * `options.now` is the instant the check runs at (ms since the epoch); see docs/CLOCK.md "The clock".
 * With `options.recordReads`, the report also lists every project file the check read (`reads`).
 * `recordPublication` checks the decision record and its answer/approval evidence,
 * without revalidating producer artifacts. Stage resolution and record predicates
 * are shared; the default remains the full project check.
 * `includeRoutedAnswerWarnings` adds informational Review answer comments for next.
 */
export function checkProject(projectDirArg: string, candidate: JsonObject | undefined, options: CheckOptions): CheckReport {
  const run = (): CheckReport => candidate === undefined
    ? checkProjectOnce(projectDirArg, candidate, options)
    : withCandidateProject(projectDirArg, candidate, () => checkProjectOnce(projectDirArg, candidate, options));
  if (!options.recordReads) return run();
  const { value, reads } = recordCheckReads(projectDirArg, run);
  return { ...value, reads };
}

function checkProjectOnce(projectDirArg: string, candidate: JsonObject | undefined, options: CheckOptions): CheckReport {
  const dir = resolve(projectDirArg);
  const refusals: Finding[] = [];
  const warnings: Finding[] = [];
  const holes = pendingPublicationHoles(dir, options.readOnly);
  const fail = (partial: Partial<CheckReport> = {}): CheckReport => ({
    ok: false,
    project_dir: dir,
    stage: null,
    effective_stage: null,
    parts: null,
    derived: null,
    invariants: null,
    provenance: [],
    feedback: [],
    refusals,
    warnings,
    ...(holes.length ? { holes } : {}),
    ...partial,
  });

  const file = join(dir, 'project.json');
  if (candidate === undefined && !existsSync(file)) {
    refusals.push({ code: 'PROJECT_JSON_MISSING', path: file, message: `${file} does not exist; run the check in a project folder or name one` });
    return fail();
  }
  const read = candidate === undefined ? readJsonObject(file) : { ok: true as const, value: candidate };
  if (!read.ok) {
    refusals.push({ code: 'PROJECT_JSON_INVALID', path: file, message: `${file}: ${read.error}` });
    return fail();
  }
  const project = read.value;
  const generatorNotice = options.onGeneratorProvenance && generatorProvenanceNotice(project);
  if (generatorNotice) options.onGeneratorProvenance?.(generatorNotice);
  if (project.schema !== PROJECT_SCHEMA) {
    refusals.push({ code: 'SCHEMA_UNKNOWN', path: 'schema', message: `schema is ${JSON.stringify(project.schema ?? null)}; this check reads ${PROJECT_SCHEMA}` });
    return fail();
  }
  const stage = asString(project.stage);
  const cursor = canonicalProjectStage(stage);
  if (stage === null || cursor === undefined) {
    refusals.push({ code: 'STAGE_UNKNOWN', path: 'stage', message: `stage is ${JSON.stringify(project.stage ?? null)}; the stages are ${STAGE_VALUES.join(', ')}` });
    return fail();
  }
  const invariants = translateInvariants(project);
  if (![STAGE_VALUES, HISTORICAL_STAGE_VALUES, LEGACY_STAGE_VALUES].some(values => matchesStageValues(project.stage_values, values))) {
    warnings.push({ code: 'STAGE_VALUES_STALE', path: 'stage_values', message: `stage_values is [${asArray(project.stage_values).join(', ')}]; the order in src/stages.ts is [${STAGE_VALUES.join(', ')}]; the next advance or step-status write regenerates it` });
  }

  refusals.push(...packageUpgradeFindings(project));
  warnings.push(...packageUpgradeWarnings(project));
  checkScratchBindings(project, refusals, warnings);
  checkCollectionBinding(dir, project, refusals);
  const collection = loadCollection(dir, project);
  const items = collectItems(project, { collection });
  const currentPath = isCurrentPathProject(project, items);
  if (!options.recordPublication) {
    const createPin = createPinWarning(dir, collection, options.runningCreateVersion, currentPath);
    if (createPin) warnings.push(createPin);
    warnings.push(...agentGuideWarnings(dir, collection, currentPath));
  }
  const reopens = collectReopens(project, refusals, warnings);
  const historySignoffs = collectSignoffs(project, refusals).filter(s => {
    if (HISTORICAL_STAGE_VALUES.includes(s.stage)) return true;
    const path = `signoffs[${s.index}]`;
    refusals.push({ code: 'SIGNOFF_UNKNOWN_STAGE', path, message: `${path}: unknown stage ${s.stage}; use a known stage` });
    return false;
  });
  const signoffs = historySignoffs.filter(s => liveRecordedSignoff(reopens, s));
  const currentSignoffs = currentTargetSignoffs(signoffs);
  const activeReviewSignoffs = new Set([PARTS_REVIEW, 'rig-review', 'direction-review'].map(review => latestSignoff({ signoffs: currentSignoffs }, review)));
  for (const s of historySignoffs) {
    // Mixed records keep the legacy rule that only the active signature binds the current tree.
    if (!currentPath && signoffTargetFormat(s.record.target) === 'current' && !activeReviewSignoffs.has(s)) continue;
    checkSignoffTarget(dir, project, s.record, `signoffs[${s.index}]`, refusals, warnings);
  }
  const steps = collectSteps(project, refusals);
  collectCheckpointWithdrawals(project, refusals, options.now);
  collectBarAmendments(project, refusals, options.now, warnings);
  const replaced = collectPlanReplaced(project, refusals);
  checkReplacedSignoffs(project, replaced, refusals);
  const previousSteps = collectSteps({ plan: { steps: replaced.map(entry => entry.step) } }, []);
  const planApprovedAt = planApprovedBeforePartsReview(historySignoffs);
  // Superseded signatures grant no authority, but malformed checkpoint history is still reported.
  for (const s of historySignoffs) {
    if (s.checkpoint === null || liveRecordedSignoff(reopens, s)) continue;
    const found = [...steps, ...previousSteps].some(step => step.id === s.checkpoint
      && (s.stage === stageOfStep(step.phase, step.id) || (planApprovedAt !== null && s.stage === stageOfStep(step.phase, ''))));
    if (!found) {
      const path = `signoffs[${s.index}]`;
      refusals.push({ code: 'SIGNOFF_UNKNOWN_CHECKPOINT', path, message: `${path}: historical checkpoint ${s.checkpoint} names no step in ${s.stage}; restore the original signature` });
    }
  }
  const amendments = collectAmendments(project, []);
  const postItems = items.filter(i => i.kind === 'post');
  const noPost = postItems.length > 0 && postItems.every(i => i.state.state === 'not_applicable');
  const amendedFrom = Math.min(...amendments.map(a => stageIndex(a.stage)));
  const statusOf = !options.recordPublication && usesDerivedPlan(project)
    ? derivedStatusReader(dir, project, options.now, { items, reopens }) : undefined;
  const interpretedStage = interpretProjectStage(project, items, statusOf) ?? stage;
  const pause = asArray(project.pauses).at(-1);
  const pauseOrigin = stage === PAUSED_STAGE && isObject(pause) && pause.stage === PAUSED_STAGE
    && pause.order === PROJECT_STAGE_ORDER && isProjectStage(pause.from_stage) ? pause.from_stage : undefined;
  const resumeStage = pauseOrigin !== undefined ? stepCursorSubstage(project, pauseOrigin, items, statusOf)
    : stage === PAUSED_STAGE || (!currentPath && amendments.length > 0)
    ? firstUnsignedStage(signoffs, steps, planApprovedAt !== null, hasStageOrder(project), amendedFrom, noPost)
    : interpretedStage;
  const resumed = stage === PAUSED_STAGE || stageIndex(resumeStage) < stageIndex(interpretedStage);
  const effectiveStage = resumed ? resumeStage : interpretedStage;
  const effectiveCursor = pauseOrigin ?? (resumed ? canonicalProjectStage(effectiveStage) ?? cursor : cursor);
  // Only a project already past `parts-review` when the stage arrived is exempt; one still at or before it goes through it.
  const predatesPartsReview = planApprovedAt !== null && stageIndex(effectiveStage) > stageIndex(PARTS_REVIEW) ? planApprovedAt : null;
  const ctx: Ctx = { dir, project, refusals, warnings, items, signoffs, steps, stage, effectiveStage, collection, predatesPartsReview };

  for (const s of signoffs) checkSignoffAnswers(ctx, s.record, `signoffs[${s.index}]`, currentPath, replaced);

  let parts: PartsSections | null = null;
  let derived: DerivedSet | null = null;
  try {
    parts = readPartsSections(dir);
    derived = deriveProjectWaypoints(project, parts, items);
    checkDerived(ctx, parts, derived);
  } catch (e) {
    if (!(e instanceof PartsUnreadable)) throw e;
    refusals.push({ code: e.code, path: '@rig-c/parts', message: e.message });
  }
  if (!options.recordPublication) checkDrafts(dir, project, refusals, warnings);
  const ledger = options.recordPublication ? [] : checkFixLedger(dir, project, refusals, warnings, options.now);
  if (!options.recordPublication) refusals.push(...draftVersionFindings(dir, project));
  checkRiggingContext(dir, project, effectiveStage, refusals, warnings);
  if (!options.recordPublication) checkPartsVerdictDrafts(ctx, historySignoffs);
  checkAdvances(ctx);
  checkAnswers(ctx, currentPath);
  checkOverrides(project, collection, refusals, warnings);
  checkAskCoverage(ctx);
  const needsStepOutputs = currentPath && (isCurrentProject(project) || matchesStageValues(project.stage_values, STAGE_VALUES));
  const numberedOutputs = hasNumberedOutputs(project);
  const derivedKind = (step: Step) => statusOf ? derivedStepKind(project, step.record) : undefined;
  const stepStatus = (step: Step) => statusOf?.(step.record) ?? step.record.status;
  const outputSteps = needsStepOutputs ? steps.filter(step => {
    if (step.phase !== 'rig' || !['seethrough', 'motion', PHYSICS_PLAN_STEP].includes(step.id)) return false;
    const transition = asArray(step.record.status_history).at(-1);
    // Adopting or rebuilding a numbered output does not rewrite its old step history.
    return derivedKind(step) !== undefined || !numberedOutputs || (isObject(transition) && transition.schema === STEP_STATUS_SCHEMA)
      || replaced.some(entry => entry.action === 'removed' && isObject(entry.step) && entry.step.id === step.id && entry.at === step.record.drafted_at);
  }) : [];
  const explicitDone = (id: string): Step | undefined => outputSteps.find(step => step.id === id
    && derivedKind(step) === undefined && step.record.status === 'done');
  const move = options.forwardWrite ? asArray(project.advances).at(-1) : undefined;
  const from = !options.recordPublication && isObject(move) && move.order === PROJECT_STAGE_ORDER && move.stage === stage
    && isProjectStage(move.from_stage) && move.from_stage !== PAUSED_STAGE ? STAGE_VALUES.indexOf(move.from_stage) : -1;
  const advanceAt = isObject(move) ? time(move.at) : NaN;
  const since = Date.parse(PLANNED_STEP_OUTPUTS_SINCE);
  const crosses = (stepId: string): boolean => {
    const boundary = STAGE_VALUES.indexOf(stepId === 'seethrough' ? 'rigging' : 'direction');
    return from >= 0 && from < boundary && cursor !== PAUSED_STAGE && STAGE_VALUES.indexOf(cursor) >= boundary;
  };
  const explicitDoneAt = (step: Step | undefined): number => {
    const completion = asArray(step?.record.status_history).findLast(event => isObject(event) && event.status === 'done');
    return isObject(completion) ? time(completion.at) : NaN;
  };
  const current = isObject(project.current) ? project.current : {};
  const plannedOutput = (id: 'seethrough' | 'motion', kind: 'parts' | 'motion') => {
    const explicit = explicitDone(id);
    if (explicit) return { step: explicit, at: explicitDoneAt(explicit) };
    const step = outputSteps.find(step => step.id === id && derivedKind(step) === kind);
    if (!step) return;
    const bound = current[kind];
    const draftedAt = time(step.record.drafted_at);
    const inGeneration = (at: number) => at >= draftedAt && at <= options.now;
    const snapshotSaysDone = (entry: JsonObject) => asArray(entry.steps_before).some(row => isObject(row)
      && row.id === step.id && row.phase === step.phase && row.status === 'done');
    const boundAt = isObject(bound) ? time(bound.at) : NaN;
    let at = inGeneration(boundAt) ? boundAt : -Infinity;
    // The live derived status already depends on this evidence check. Use the
    // recorded output and earlier advance snapshots to date its obligation.
    for (const entry of asArray(project.advances)) {
      if (!isObject(entry) || entry === move || entry.order !== PROJECT_STAGE_ORDER) continue;
      const snapshotAt = time(entry.at);
      if (inGeneration(snapshotAt) && snapshotSaysDone(entry)) at = Math.max(at, snapshotAt);
    }
    const claimsDoneAtAdvance = crosses(id) && (step.record.status === 'done' || (isObject(move) && snapshotSaysDone(move)));
    if (isObject(bound) || Number.isFinite(at) || claimsDoneAtAdvance) return { step, at };
  };
  const outputFindings = (completed: Step | undefined, doneAt = explicitDoneAt(completed)): Finding[] => {
    if (!completed) return warnings;
    // A status candidate carries its own completion event. A new boundary crossing
    // rechecks the live output, including for a row completed before the contract.
    return doneAt >= since || (advanceAt >= since && crosses(completed.id)) ? refusals : warnings;
  };
  for (const step of outputSteps) {
    if (!crosses(step.id)) continue;
    const status = stepStatus(step) ?? 'pending';
    if (status === 'done') continue;
    const path = `${step.path}.status`;
    const kind = derivedKind(step);
    const finish = kind === 'motion'
      ? `Render the current rig and run rig-create record motion ${shellWord(dir)} --from <render-out> before advancing.`
      : kind === 'parts'
        ? `Use rig-create next ${shellWord(dir)} to prepare missing Layers or run the Parts assemble/check/record chain it prints before advancing.`
      : kind ? `Complete the declared evidence and record current.${kind} before advancing.`
      : `Record its bound output and finish the step with rig-create step-status ${step.id} <next-status> --by agent before advancing.`;
    (advanceAt >= since ? refusals : warnings).push({ code: PLANNED_STEP_INCOMPLETE, path,
      message: `${path}: ${step.id} is ${String(status)}. ${finish}` });
  }
  const rigWork = needsStepOutputs && !numberedOutputs && effectiveCursor === 'motion';
  const layersOutput = plannedOutput('seethrough', 'parts');
  const derivedLayers = outputSteps.find(step => step.id === 'seethrough' && derivedKind(step) === 'parts');
  // The Layers gate needs the verified painting up front. Keep input findings
  // in their existing position in the report.
  const inputFindings: Pick<Ctx, 'dir' | 'project' | 'refusals' | 'warnings'> = { dir, project, refusals: [], warnings: [] };
  const transparent = checkInputs(inputFindings, !options.recordPublication);
  const { flattenedPainting, boundLayers, layerInputPaths } = options.recordPublication ? {}
    : checkPreparedInputs(ctx, layersOutput !== undefined || derivedLayers !== undefined || (needsStepOutputs && effectiveCursor === 'parts'),
      transparent, options.onLayerInputPaths !== undefined);
  if (layerInputPaths) options.onLayerInputPaths?.(layerInputPaths);
  if (!options.recordPublication && layersOutput) {
    const finding = declaredStepOutputFinding(dir, project, { id: 'seethrough', boundLayers });
    if (finding) {
      const completion = asArray(layersOutput.step.record.status_history).at(-1);
      const stamped = isObject(completion) && Object.hasOwn(completion, 'bound_layers_required');
      if (derivedKind(layersOutput.step) !== undefined || stamped) refusals.push(finding);
      else warnings.push({ ...finding, message: `${finding.path}: the See-through completion was written by an earlier release, which did not record a Layers binding. The completion stands. To bind one, use an authored PSD registered with rig-create input add <PSD> --origin <origin>, run rig-parts layers --export <run-folder> <PSD>, then run rig-create derived add --source <PSD> --file <run-folder>.` });
    }
  } else if (!options.recordPublication && cursor === 'parts' && derivedLayers && !boundLayers) {
    const path = 'plan.steps[seethrough]';
    warnings.push({ code: PLANNED_SEETHROUGH_LAYERS_MISSING, path,
      message: `${path}: the planned step still needs a verified Layers folder. Prepare the layers or restore the recorded folder, then bind it with rig-create derived add --source <actual-layer-source> --file <run-folder>.` });
  }
  checkAgentBounces(ctx);
  checkPlan(ctx, replaced, options.now, currentPath);
  checkCheckpointEvidence(dir, project, refusals);
  warnings.push(...appearanceBarWarnings(project, options.now));
  checkStages(ctx);
  checkRiggingInterviewPainting(ctx);
  checkStepStatusHistory(ctx);
  checkProgressLinkage(ctx);
  checkPauses(ctx);
  if (!options.recordPublication) checkPartsChecks(ctx, options.forwardWrite, options.pendingPartsCheck);
  if (!options.recordPublication) checkDirectionReviewAdvances(ctx, options.forwardWrite);
  if (!options.recordPublication) checkPreInterview(ctx);
  if (!options.recordPublication) checkReviews(ctx);
  if (!options.recordPublication) checkPublicationGenerations(dir, project, refusals);
  if (!options.recordPublication) checkReviewPackages(ctx);
  if (!options.recordPublication) refusals.push(...rigRegistrationFindings(dir, project, warnings, collection));
  const currentInfo: CurrentFindingInfo = {
    now: options.now,
    onPartsDisplayNotice: options.onPartsDisplayNotice,
  };
  if (!options.recordPublication) {
    refusals.push(...currentFindings(dir, project, warnings, currentInfo));
    for (const step of steps) {
      const finding = producerBarFinding(dir, project, step.record, options.now);
      // An unavailable reading is already the current output's own finding at the same path.
      if (!finding || [...refusals, ...warnings].some(seen => seen.code === finding.code && seen.path === finding.path)) continue;
      const stageBound = step.phase === 'post' ? 'direction' : step.id === 'motion' ? 'motion' : 'rigging';
      const crossed = cursor !== undefined && cursor !== PAUSED_STAGE && STAGE_VALUES.indexOf(cursor) > STAGE_VALUES.indexOf(stageBound);
      if (step.record.status === 'done' || crossed) refusals.push(finding);
      else warnings.push(finding);
    }
    if (currentInfo.partsMembership) options.onPartsMembership?.(currentInfo.partsMembership);
    const membership = warnings.findIndex(finding => finding.code === RIG_PARTS_MEMBERSHIP_CHANGED);
    if (membership >= 0) {
      const last = options.forwardWrite ? asArray(project.advances).at(-1) : undefined;
      const from = isObject(last) && isProjectStage(last.from_stage) ? STAGE_VALUES.indexOf(last.from_stage) : -1;
      const advancing = isObject(last) && last.stage === cursor && from >= 0 && STAGE_VALUES.indexOf(cursor) > from;
      const rig = isObject(project.current) && isObject(project.current.rig) ? project.current.rig : undefined;
      if (advancing || (rig && Object.hasOwn(rig, 'parts_publication_required'))) {
        refusals.push(...warnings.splice(membership, 1));
      } else {
        const finding = warnings[membership]!;
        warnings[membership] = { ...finding,
          message: `${finding.message} This rig was written by an earlier release, so check and handoff only warn; advancing the project is refused until the repair above.` };
      }
    }
    const motionOutput = plannedOutput('motion', 'motion');
    const recordedMotionNeedsCheck = rigWork && current.motion !== undefined
      && steps.some(step => step.id === 'motion' && step.phase === 'rig');
    if (motionOutput || recordedMotionNeedsCheck) {
      const stale = motionOutput !== undefined && crosses('motion')
        && warnings.some(finding => finding.code === 'OUTPUT_STALE' && finding.path === 'current.motion');
      const finding = declaredStepOutputFinding(dir, project, { id: 'motion', stale });
      if (finding) outputFindings(motionOutput?.step, motionOutput?.at).push(finding);
    }
    const constraints = steps.find(step => step.id === PHYSICS_PLAN_STEP && step.phase === 'rig');
    const boundPhysicsCount = isObject(current.rig) && Object.hasOwn(current.rig, 'physics_constraint_count_required');
    if (boundPhysicsCount) {
      const finding = plannedRigPhysicsFinding(dir, project, constraints, true, true);
      if (finding) refusals.push(finding);
    } else if (constraints) {
      const constraintsDone = explicitDone(PHYSICS_PLAN_STEP);
      const transition = asArray(constraints.record.status_history).at(-1);
      const reopened = constraints.record.status === 'in-progress' && isObject(transition) && transition.from_status === 'done';
      const boundDerivedRig = derivedKind(constraints) === 'rig' && isObject(current.rig);
      const completed = constraintsDone !== undefined || boundDerivedRig;
      const stamped = isObject(transition) && Object.hasOwn(transition, 'physics_declaration_required');
      const legacy = constraintsDone !== undefined && !stamped && !Object.hasOwn(constraints.record, 'physics_required');
      const finding = declaredStepOutputFinding(dir, project, {
        id: PHYSICS_PLAN_STEP, step: constraints,
        requireDeclaration: completed || reopened || (rigWork && current.rig !== undefined),
      });
      if (finding) {
        if (legacy) warnings.push({ ...finding, message: `${finding.path}: the constraints completion was written by an earlier release, which did not record a physics declaration. The completion stands. To record one, run rig-create plan revise constraints --physics-required --by agent if the plan requires physics and the recorded rig attests to it. If the plan does not call for physics, use rig-create plan revise constraints --no-physics-required --by agent.` });
        else if (!completed && finding.code === PLANNED_RIG_PHYSICS_MISSING) {
          warnings.push({ ...finding, message: `${finding.message} The rig was recorded by an earlier release without the count requirement; the recording stands.` });
        }
        else (completed ? refusals : warnings).push(finding);
      }
    }
    if (constraints?.record.physics_required === false) {
      const warning = unplannedRigPhysicsWarning(dir, project);
      if (warning) warnings.push(warning);
    }
  }
  if (!options.recordPublication && options.forwardWrite && currentPath && stage === 'direction') {
    const move = asArray(project.advances).at(-1);
    if (isObject(move) && move.order === PROJECT_STAGE_ORDER && move.stage === stage) {
      const finding = currentAdvanceOutputFinding(dir, project, stage, { refusals, warnings });
      if (statusOf && move.from_stage === 'motion' && advanceAt >= Date.parse(ADVANCE_STALE_PARTS_SINCE)) {
        const incomplete = refusals.findIndex(row => row.code === PLANNED_STEP_INCOMPLETE
          && (row.path === `plan.steps[${PHYSICS_PLAN_STEP}].status` || row.path === 'plan.steps[motion].status'));
        const parts = current.parts;
        // Compact rig and motion rows become pending when their recorded Parts are stale.
        if (incomplete >= 0 && isObject(parts) && parts.adopted === undefined
          && steps.some(step => derivedKind(step) === 'parts' && statusOf(step.record) === 'pending')
          && boundAdvanceOutputFinding(dir, project, 'parts', stage, { refusals, warnings })?.code === 'JOB_PUBLICATION_INVALID') {
          refusals.splice(incomplete, 0, { code: 'OUTPUT_STALE', path: 'current.parts',
            message: `current.parts: ${outputRoot('parts')} is stale. Run rig-create next ${shellWord(dir)} and follow its Parts rebuild: rig-parts assemble, rig-parts check-parts, then rig-create record parts.` });
        }
      }
      if (finding && !refusals.includes(finding)) refusals.push(finding);
      const amendment = !finding ? latestPostMotionAmendment(project, options.now) : undefined;
      if (amendment && !recordedMotionAfterAmendment(dir, project, amendment, options.now)) {
        refusals.push({ code: 'JOB_PUBLICATION_INVALID', path: 'current.motion',
          message: 'current.motion: render and record motion after the amendment before advancing to direction' });
      }
    }
  }
  if (statusOf && options.forwardWrite && currentPath) {
    const move = asArray(project.advances).at(-1);
    const kind = stage === 'rigging' ? 'parts' : stage === 'direction' ? 'motion' : undefined;
    if (kind && isObject(move) && move.order === PROJECT_STAGE_ORDER && move.stage === stage
      && steps.some(({ record }) => derivedStepKind(project, record) === kind && statusOf(record) !== 'done')
      && !refusals.some(finding => finding.code === 'JOB_PUBLICATION_INVALID' && finding.path === `current.${kind}`)) {
      refusals.push({ code: 'JOB_PUBLICATION_INVALID', path: `current.${kind}`,
        message: `current.${kind}: the plan needs fresh valid output before advancing to ${stage}; rebuild and run rig-create record ${kind}` });
    }
  }
  if (!options.recordPublication && currentPath && stage === 'accepted') {
    const move = asArray(project.advances).findLast(entry => isObject(entry) && entry.stage === 'accepted');
    const acceptance = isObject(move) ? move : undefined;
    // Adopted outputs keep their numbered build dates, so they do not date the current path.
    const acceptedAt = Date.parse(String(acceptance?.at));
    const hadCurrentOutputs = isObject(project.current) && Object.values(project.current)
      .some(output => isObject(output) && output.adopted === undefined && Date.parse(String(output.at)) <= acceptedAt);
    if (options.forwardWrite || hadCurrentOutputs || !hasNumberedOutputs(project)) {
      checkAcceptedAdvance(ctx, asString(acceptance?.from_stage) ?? stage, acceptance, reopens, options.forwardWrite === true);
    }
  }
  if (!options.recordPublication) checkAppliedReview(ctx);
  const provenance = options.recordPublication ? [] : checkProvenance(ctx, parts);
  const feedback = options.recordPublication ? [] : checkFeedback(ctx, options.now);
  const picks: VerifiedInterviewPick[] | undefined = project.interview_comment_closures === undefined ? undefined : [];
  refusals.push(
    ...reviewActFindings(project, warnings, options.includeRoutedAnswerWarnings ? warnings : undefined, picks),
    ...partsActFindings(dir, project),
    ...(options.recordPublication ? [] : partsReadFindings(dir, project)),
  );
  const closures = picks && checkInterviewCommentClosures(dir, project, picks, options.now);
  if (closures) refusals.push(...closures.findings);
  const commentClosures = checkCommentClosures(dir, project, options.now, options.verifyingCommentClosure);
  refusals.push(...commentClosures.findings);
  warnings.push(...commentClosures.warnings);
  const comments = options.recordPublication ? []
    : projectCommentViews(dir, project, commentClosures.closed, currentPath);
  const open = openOutputCommentFinding(dir, comments, commentClosures.repairable);
  if (open) {
    if (stage === 'accepted') {
      const acceptance = asArray(project.advances).findLast(entry => isObject(entry) && entry.stage === 'accepted');
      if (options.forwardWrite || (isObject(acceptance) && 'comment_dispositions' in acceptance)) refusals.unshift(open);
      else warnings.push({ ...open,
        message: `project.json.${open.path}: an earlier release recorded this acceptance with comment dispositions optional, so check and handoff only warn; a new rig-create advance accepted is refused until each open comment has a disposition.` });
    } else warnings.push(open);
  }
  if (currentPath && stage === 'accepted' && (options.includeLiveReviewComments || options.beforeAcceptance)) {
    checkStandingReviewComments(dir, options.beforeAcceptance ?? project, refusals, warnings, options.beforeAcceptance !== undefined);
  }
  const draftAmendments = amendments.filter(amendment => amendment.target.kind === 'draft');
  for (const [index, raw] of asArray(project.signoffs).entries()) {
    if (!isObject(raw) || raw.stage !== PARTS_REVIEW || isCurrentPartsSignoff(raw) || typeof raw.draft_id !== 'string') continue;
    const at = typeof raw.at === 'string' ? Date.parse(raw.at) : NaN;
    if (!liveSignoff(draftAmendments, PARTS_REVIEW, at)) continue;
    const finding = latestPartsVerdictFinding(project, raw.draft_id, `signoffs[${index}].draft_id`);
    if (finding) (at < Date.parse(PARTS_VERDICT_LATEST_SINCE) ? warnings : refusals).push(finding);
  }
  checkCgGates(ctx, options.recordPublication);
  if (!options.recordPublication) checkSetupPainting(ctx);
  if (!options.recordPublication) checkFigureMask(ctx);
  checkMeshesBust(ctx);
  checkTurnValue(ctx);
  if (!hasStageOrder(project)) warnings.push(STAGE_ORDER_LEGACY_FINDING);
  refusals.push(...inputFindings.refusals);
  warnings.push(...inputFindings.warnings);
  if (transparent) {
    if (flattenedPainting !== undefined) options.onFlattenedPainting?.(flattenedPainting);
    else warnings.push(paintingBorderWarning(dir, transparent.path));
  }
  checkChoices(ctx);
  if (!options.recordPublication && !options.recordReads) checkCandidateReceipts(ctx);
  const acceptedPlanMove = !options.recordPublication && currentPath && stage === 'accepted'
    ? latestPlanAcceptance(project) : undefined;
  const checkedAcceptedPlans = !options.recordPublication && checkAcceptedPlans(dir, project,
    acceptedPlanMove && (options.forwardWrite || liveSignoff(reopens, 'accepted', Date.parse(String(acceptedPlanMove.at))))
      ? acceptedPlanMove : undefined, { refusals, warnings });
  if (options.forwardWrite && acceptedPlanMove) {
    refusals.unshift(...pendingAcceptedPlanOutputs(dir, project, latestPlanAcceptance(project, acceptedPlanMove),
      options.now, acceptedPlanMove.post_not_passed === true, { refusals, warnings }));
  }
  checkStepPlans(dir, project, refusals, warnings, ctx.items, effectiveStage, checkedAcceptedPlans,
    acceptedPlanMove !== undefined && !hasAcceptedPlanStamp(acceptedPlanMove));
  checkComposeValues(ctx);
  const checkChat = (value: Json | undefined, path: string): void => {
    if (Array.isArray(value)) value.forEach((entry, index) => checkChat(entry, `${path}[${index}]`));
    else if (isObject(value)) {
      // These records validate their own relay fields, including any date-gated findings.
      const checked = value.from === 'picks' && /^project\.json\.signoffs\[\d+\]\.evidence$/.test(path)
        || /^project\.json\.(reopens|restarts)\[\d+\]$/.test(path)
        || /^project\.json\.amendments\[\d+\]$/.test(path)
        || /^project\.json\.feedback_withdrawals\[\d+\]$/.test(path)
        || /^project\.json\.comment_closures\[\d+\]$/.test(path)
        || /^project\.json\.plan\.bar_amendments\[\d+\]$/.test(path)
        || /^project\.json\.interview\.step_plans\[\d+\]\.feedback\[\d+\]$/.test(path)
        || /^project\.json\.review_acts\[\d+\]$/.test(path) && isDiscardReceipt(value);
      const finding = checked ? undefined : ownerChatFinding(value, path);
      if (finding) ctx.refusals.push(finding);
      for (const [key, entry] of Object.entries(value)) checkChat(entry, `${path}.${key}`);
    }
  };
  checkChat(project, 'project.json');
  if (!options.recordPublication) {
    const correctionImages: PartImageIdentity[] = [];
    checkCorrections(ctx, options.now, correctionImages);
    let firstBarAt = Infinity;
    for (const signoff of historySignoffs) {
      if (signoff.checkpoint !== null && Number.isFinite(signoff.at) && [...steps, ...previousSteps].some(step =>
        step.id === signoff.checkpoint && (signoff.stage === stageOfStep(step.phase, step.id)
          || planApprovedAt !== null && signoff.stage === stageOfStep(step.phase, '')))) {
        firstBarAt = Math.min(firstBarAt, signoff.at);
      }
    }
    holes.push(...partEditHoles(ctx, firstBarAt, correctionImages));
  }
  if (!options.recordPublication) checkScenes(ctx);
  if (!options.recordPublication) checkDirections(ctx, options.now);
  if (!options.recordPublication) {
    checkCurrentDirectionCamera(dir, project, refusals, warnings);
    checkCurrentDirectionMotionSeams(dir, project, refusals, warnings);
  }
  if (!options.recordPublication) warnings.push(...intakeWarnings(dir, project, refusals));
  warnings.push(...reopenLapseWarnings(project));
  const language = ownerLanguageFinding(project);
  if (language) warnings.push(language);

  return {
    ok: refusals.length === 0 && holes.length === 0,
    project_dir: dir,
    stage: options.rawStageReport ? stage : cursor,
    effective_stage: options.rawStageReport ? effectiveStage : effectiveCursor,
    parts: parts === null ? null : { version: parts.version, read_from: parts.read_from, dir: parts.dir },
    derived: derived === null ? null : { waypoints: derived.waypoints.map((w) => w.id), post_items: derived.post_items.map((p) => p.id) },
    invariants,
    provenance,
    ...(currentInfo.motionProvenance ? { current_motion_provenance: currentInfo.motionProvenance } : {}),
    ...(boundLayers ? { bound_layers: boundLayers } : {}),
    feedback,
    ...(amendments.length === 0 ? {} : { amendments: amendmentSummaries(project, amendments, reopens) }),
    ...(ledger.length === 0 ? {} : { ledger }),
    ...(comments.length === 0 ? {} : { comments }),
    refusals,
    warnings: closures?.closed.size
      ? warnings.filter(warning => warning.code !== 'REVIEW_ANSWER_COMMENT_ROUTED' || !closures.closed.has(warning.path))
      : warnings,
    ...(holes.length ? { holes } : {}),
  };
}

/** The human-readable report: one line per finding, then a summary. */
export function formatReport(report: CheckReport): string {
  const lines = [`interview --check: ${report.project_dir}`];
  if (report.parts !== null && report.derived !== null) {
    lines.push(
      `  @rig-c/parts ${report.parts.version} (${report.parts.read_from}): ${report.derived.waypoints.length} waypoints (${report.derived.waypoints.join(', ')}), ${report.derived.post_items.length} post items`,
    );
  }
  if (report.stage !== null) {
    lines.push(`  stage ${report.stage}${report.effective_stage !== report.stage ? ` (checked as ${report.effective_stage})` : ''}`);
  }
  lines.push(...formatProvenance(report.provenance));
  if (report.current_motion_provenance) {
    const code = 'CURRENT_MOTION_PROVENANCE_VERIFIED';
    lines.push(`  INFO ${code}: current.motion.provenance is verified against ${String(report.current_motion_provenance.registration)} and its bound idle frames`);
  }
  lines.push(...formatFeedback(report.feedback));
  for (const amendment of report.amendments ?? []) {
    lines.push(`  ${amendment.path} ${String(amendment.target.stage)} ${String(amendment.target.kind)} ${String(amendment.target.id)}`);
    lines.push(`    lapsed (${amendment.lapsed.length})`);
    for (const a of amendment.lapsed) lines.push(`      ${a.path} ${a.stage}${a.checkpoint === undefined ? '' : ` checkpoint ${a.checkpoint}`}: ${a.reason} (${a.gap})`);
    lines.push(`    upstream live (${amendment.upstream.length})`);
    for (const a of amendment.upstream) lines.push(`      ${a.path} ${a.stage}: ${a.reason}`);
    lines.push(`    keep-by-binding (${amendment.keep_by_binding.length})`);
  }
  for (const entry of report.ledger ?? []) {
    lines.push(`  drafts[${entry.draft}] fixes [${entry.fixes.join(', ')}]${entry.known_regressions.length ? `; known regressions [${entry.known_regressions.join(', ')}]` : ''}`);
    for (const failure of entry.accepted_failures ?? []) {
      const measured = failure.measured === undefined ? '' : ` (measured ${JSON.stringify(failure.measured)})`;
      lines.push(`    ${failure.id} FAIL${measured} (accepted failure): ${failure.reason}`);
    }
  }
  for (const comment of report.comments ?? []) {
    lines.push(`  comments[${comment.comment}] ${comment.status}${comment.closed ? ' (closed)' : ''}: ${comment.comments.length} comment(s)`);
  }
  for (const r of report.refusals) lines.push(`  REFUSED ${r.code}: ${r.message}`);
  for (const w of report.warnings) lines.push(`  warning ${w.code}: ${w.message}`);
  for (const hole of report.holes ?? []) lines.push(`  HOLE ${hole.code}: ${hole.message}`);
  const n = (count: number, word: string): string => `${count} ${word}${count === 1 ? '' : 's'}`;
  const gradedStage = report.effective_stage ?? report.stage;
  const storedStage = gradedStage !== report.stage ? ` (recorded stage ${report.stage})` : '';
  const warningCount = n(report.warnings.length, 'warning');
  const staleRig = report.warnings.some(warning => warning.code === 'OUTPUT_STALE' && warning.path === 'current.rig');
  if (!report.ok) {
    lines.push(`not clear: ${n(report.refusals.length, 'refusal')}, ${warningCount}${report.holes?.length ? `, ${n(report.holes.length, 'hole')}` : ''}${storedStage ? `; checked as ${gradedStage}${storedStage}` : ''}`);
  } else if (staleRig) {
    lines.push(`stale outputs: ${warningCount}; recorded stage ${report.stage}${storedStage ? `; checked as ${gradedStage}` : ''}; handoff will refuse until the stale rig is rebuilt and recorded`);
  } else if (report.warnings.some(warning => isOpenOutputCommentFinding(warning) || warning.code === 'OUTPUT_COMMENT_UNINGESTED')) {
    lines.push(`open output comments: ${warningCount}; recorded stage ${report.stage}${storedStage ? `; checked as ${gradedStage}` : ''}`);
  } else if (report.stage === 'accepted' && report.warnings.some(warning => warning.code === 'OUTPUT_STALE')) {
    lines.push(`stale outputs: ${warningCount}; recorded stage ${report.stage}${storedStage ? `; checked as ${gradedStage}` : ''}`);
  } else {
    lines.push(`clean: ${warningCount}; the record is complete for stage ${gradedStage}${storedStage}`);
  }
  return lines.join('\n');
}
