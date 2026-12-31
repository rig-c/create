import { assertCorrectionApproval } from './correction-writers.ts';
import { derivedStatusReader, derivedStepKind } from './derived-plan.ts';
import { assertFigureMaskApproval } from './figure-mask.ts';
import { existsSync, readFileSync } from './check-reads.ts';
import { join, resolve } from 'node:path';
import { checkProject, collectItems, isCurrentPathProject, loadCollection, PLANNED_SEETHROUGH_LAYERS_MISSING, type CheckReport, type Finding } from './check.ts';
import { collectAmendments, historicalStepAmendments } from './amend.ts';
import { agentCommentClosureLines, isCommentClosureWarning, isOpenOutputCommentFinding } from './comment-closures.ts';
import { isStandingReviewCommentFinding } from './check-review-comments.ts';
import { CURRENT_RIG_FILES_CHANGED, currentShapeFindings, DIRECTION_OUTPUT_INTEGRITY, isCurrentInputCoverageWarning, PLANNED_RIG_PHYSICS_UNDECLARED, RIG_PARTS_MEMBERSHIP_CHANGED } from './current.ts';
import { draftVersionFindings } from './drafts.ts';
import { assembleOnlyDraftTarget, assertDraftHasRig, readAssembleOnlyDraftTarget } from './draft-layout.ts';
import { checkPreInterview } from './pre-interview.ts';
import { Refusal, refuse, USAGE_EXIT } from './refusal.ts';
import { collectReopens, liveSignoff, reopenIndex, type Reopen } from './reopen.ts';
import { ADVANCE_ACCEPTED_DIRECTION_UNPUBLISHED } from './stage-progress.ts';
import { PROJECT_STAGE_ORDER, RIG_REVIEW, stageIndex, stageOfStep } from './stages.ts';
import type { Json, JsonObject } from './templates.ts';
import { generatorProvenanceNotice } from './generator-provenance.ts';
import { collectPassingBars, isNotApplicableRow, isUnmeasuredRow, liveUnmeasuredSway, measuredVisibleSway, type MeasuredSway, type NotApplicableRow, type PassingBar, type UnmeasuredRow } from './unmeasured.ts';
import { asArray, isObject, latestAccepted, latestRig, parseVersions, type Acceptance, type ReviewCtx, type RigVersion, type Still, type Versions } from './review-versions.ts';

export { acceptedReviewVerdict, humanReviewVerdicts, latestAccepted, type Acceptance, type PostVersion, type ReviewCtx, type RigVersion, type Still, type Versions } from './review-versions.ts';

/**
 * The two reviews and the hand-off between them (rig-c/create#8,
 * docs/PROJECT.md § Stages, § The rig review,
 * § The hand-off to post-production).
 *
 * On the current path, handoff reads the recorded current.rig after the
 * project advances past rig-review.
 *
 * The numbered path binds post work to the rig version its verdict accepts.
 * What is recorded where:
 *
 * - **Which rig version was accepted** is the human `accepted` verdict with
 *   `review: "rig-review"` on that `versions[]` entry (kind `rig`). The
 *   `{ stage: "rig-review" }` sign-off moves the stage; the verdict names the
 *   version. Both are written in the same turn.
 * - **Historical still evidence** is a `kind: "still"` entry in that
 *   version's `evidence[]`: `path`, `sha256`, `camera: "fixed"`, `frame`.
 * - **Which rig the post work is on** is a post version's `rig_version`, and
 *   `rig-create handoff` is what post tooling asks before it runs.
 *
 * `checkReviews` runs inside `interview --check`; `handoff` is the command.
 * Both read the record only: nothing is rendered or signed here.
 */
export function readVersions(project: JsonObject): Versions {
  const reopens = collectReopens(project, []);
  return parseVersions(project, RIG_REVIEW, (stage, at) => liveSignoff(reopens, stage, at));
}

/**
 * When no live rig is accepted but an older one was: that accepted rig, and the first reopen or amendment after
 * its build that made it history, named by its record path. An acceptance that lapsed this way is not a missing verdict.
 */
function lapsedAcceptance(project: JsonObject, versions: Versions): string | null {
  const rig = versions.rigs.filter(r => !r.live && r.accepted !== null).reduce<RigVersion | null>((a, r) => (a === null || r.n > a.n ? r : a), null);
  if (rig === null || rig.accepted === null) return null;
  const built = Date.parse(rig.at ?? '');
  const cutoff = collectReopens(project, []).filter(r => stageIndex(r.stage) <= stageIndex(RIG_REVIEW) && !(built > r.at))
    .reduce<Reopen | null>((a, r) => (a === null || r.at < a.at ? r : a), null);
  if (cutoff === null) return null;
  const when = new Date(cutoff.at).toISOString();
  // collectReopens appends amendment cutoffs, which carry their amendments[] index.
  const amendment = 'index' in cutoff && typeof cutoff.index === 'number' ? cutoff.index : -1;
  const reopen = reopenIndex(project, cutoff);
  const by = amendment >= 0 ? `the amendment at ${when} (amendments[${amendment}])`
    : `the reopen to ${cutoff.stage} at ${when} (reopens[${reopen}])`;
  return `${rig.path}.verdicts[${rig.accepted.verdict}]: rig v${rig.n} was accepted at ${rig.accepted.at}, but ${by} made it history; numbered rig versions and verdicts are read-only, so handoff has no live accepted numbered rig`;
}

// ------------------------------------------------------- interview --check

/** Append structural findings for version records and historical still evidence. */
export function checkReviews(ctx: ReviewCtx): void {
  const versions = readVersions(ctx.project);
  const push = (code: string, path: string, message: string): void => {
    ctx.refusals.push({ code, path, message });
  };
  for (const m of versions.malformed) push('VERSION_MALFORMED', m.path, `${m.path}: ${m.why}`);

  for (const rig of versions.rigs) {
    for (const m of rig.malformedStills) {
      const path = `${rig.path}.evidence[${m.index}]`;
      push('STILL_MALFORMED', path, `${path}: a still-frame record is { kind: "still", path, sha256, camera: "fixed", frame }; ${m.why}`);
    }
  }
}

// ------------------------------------------------------------------ handoff

interface NumberedHandoff {
  readonly ok: true;
  readonly project_dir: string;
  readonly rig_version: number;
  readonly pre_interview: boolean;
  readonly accepted: Acceptance;
  readonly still?: Still;
  readonly outputs_lost?: readonly { readonly version: number; readonly note: string; readonly source: string }[];
}

interface CurrentHandoff {
  readonly ok: true;
  readonly project_dir: string;
  readonly record: 'current.rig';
  readonly at: string;
  readonly files: readonly { readonly path: string; readonly sha256: string }[];
  readonly warnings?: readonly Finding[];
  readonly measured?: readonly (PassingBar | MeasuredSway)[];
  readonly unmeasured?: readonly UnmeasuredRow[];
  readonly not_applicable?: readonly NotApplicableRow[];
}

export type Handoff = (NumberedHandoff & { readonly record?: undefined }) |
  (CurrentHandoff & { readonly rig_version?: undefined });

class HandoffCheckRefusal extends Refusal {
  constructor(readonly report: CheckReport, first: Finding) {
    super(first.code, first.message);
  }
}

function activeAcceptance(project: JsonObject): JsonObject | undefined {
  if (project.stage !== 'accepted') return;
  const move = asArray(project.advances).findLast(entry => isObject(entry) && entry.stage === 'accepted');
  if (!isObject(move) || move.order !== PROJECT_STAGE_ORDER || typeof move.at !== 'string') return;
  const at = Date.parse(move.at);
  if (!Number.isFinite(at) || !liveSignoff(collectReopens(project, []), 'accepted', at)) return;
  return move;
}

/** Current rig readiness from live bindings and recorded step resets. */
function currentRigHandoffFinding(dir: string, project: JsonObject, report: CheckReport, now: number): (Finding & { fix: string }) | undefined {
  const path = 'current.rig';
  const stale = report.warnings.find(finding => finding.code === 'OUTPUT_STALE' && finding.path === path);
  if (stale) return { ...stale, fix: 'rebuild upstream outputs first and record the rig with rig-create record rig' };

  const amendments = collectAmendments(project, []).filter(amendment => amendment.target.kind === 'interview-answer');
  if (amendments.length === 0) return;
  const steps = asArray(isObject(project.plan) ? project.plan.steps : undefined).filter(isObject);
  const statusOf = derivedStatusReader(dir, project, now, { checked: report });
  for (const step of steps) {
    const status = statusOf(step) ?? step.status;
    const kind = derivedStepKind(project, step);
    if (status === 'done' || kind === 'motion' || step.phase !== 'rig' || typeof step.id !== 'string'
      || stageIndex(stageOfStep(step.phase, step.id)) > stageIndex('rigging')) continue;
    const reset = historicalStepAmendments(project, step, amendments)[0];
    if (!reset) continue;
    const fix = kind ? `rebuild the affected output and run rig-create record ${kind}`
      : `finish the step and use rig-create step-status ${step.id} <next-status> --by agent through done`;
    return { code: 'HANDOFF_RIG_STEP_PENDING', path, fix,
      message: `${path}: plan.steps[${step.id}].status is ${String(status ?? 'pending')} after the interview-answer reset in amendments[${reset.index}]; ${fix}` };
  }
}

function currentHandoff(dir: string, project: JsonObject, now: number, checked: CheckReport,
  includeInputCoverageWarnings: boolean): CurrentHandoff {
  const node = isObject(project.current) ? project.current.rig : undefined;
  if (!isObject(node)) refuse('RIG_VERSION_UNACCEPTED', 'current.rig: record the rig with rig-create record rig and advance to motion before handoff');
  const stage = String(project.stage);
  if (stage !== 'motion' && stage !== 'direction' && stageIndex(stage) <= stageIndex(RIG_REVIEW)) {
    refuse('RIG_VERSION_UNACCEPTED', 'current.rig: advance to motion before handoff');
  }
  const invalid = currentShapeFindings('rig', node, project)[0];
  if (invalid) refuse(invalid.code, invalid.message);
  const finding = currentRigHandoffFinding(dir, project, checked, now);
  if (finding) refuse(finding.code, finding.message);
  const changed = checked.warnings.find(warning => warning.code === CURRENT_RIG_FILES_CHANGED);
  if (changed) refuse(changed.code, changed.message);
  const files = (node.files as JsonObject[]).map(file => ({ path: file.path as string, sha256: file.sha256 as string }));
  const warnings = checked.warnings.filter(warning => isOpenOutputCommentFinding(warning) || isStandingReviewCommentFinding(warning)
    || warning.code === PLANNED_RIG_PHYSICS_UNDECLARED
    || warning.code === PLANNED_SEETHROUGH_LAYERS_MISSING
    || warning.code.startsWith('VISIBLE_SWAY_')
    || warning.code === 'DIRECTION_MOTION_SEAMS_MISSING'
    || warning.code === RIG_PARTS_MEMBERSHIP_CHANGED
    || warning.code === DIRECTION_OUTPUT_INTEGRITY
    || isCommentClosureWarning(warning)
    || warning.code === 'POST_COMPOSITION_PICK_CHRONOLOGY'
    || warning.code === 'SIGNOFF_PREDATES_OUTPUT'
    || warning.code === 'INTERVIEW_PICK_PREDATES_OPTIONS'
    || warning.code === 'INTERVIEW_PICK_PREDATES_PUBLICATION'
    || warning.code === 'STEP_PLAN_FEEDBACK_PREDATES_PLAN'
    || warning.code === ADVANCE_ACCEPTED_DIRECTION_UNPUBLISHED
    || (includeInputCoverageWarnings && isCurrentInputCoverageWarning(warning)));
  const acceptance = activeAcceptance(project);
  const recordedUnmeasured = acceptance?.unmeasured;
  const stored = Array.isArray(recordedUnmeasured) && recordedUnmeasured.every(isUnmeasuredRow) ? recordedUnmeasured : undefined;
  const exclusions = acceptance?.not_applicable;
  const notApplicable = Array.isArray(exclusions) && exclusions.length > 0 && exclusions.every(isNotApplicableRow) ? exclusions : undefined;
  const includeDirection = acceptance !== undefined && acceptance.post_not_passed !== true;
  const swaySkips = liveUnmeasuredSway(dir, project, includeDirection);
  const visibleRow = (row: UnmeasuredRow) => row.name === 'VISIBLE_SWAY' && row.field === 'visible_sway';
  const matchesSway = (a: UnmeasuredRow, b: UnmeasuredRow) => a.report === b.report
    && a.report_sha256 === b.report_sha256 && a.reason === b.reason && visibleRow(a);
  const storedRows = stored?.filter(row => !visibleRow(row) || swaySkips.some(skip => matchesSway(row, skip)));
  const newSkips = swaySkips.filter(skip => !storedRows?.some(row => matchesSway(row, skip)));
  const unmeasured = newSkips.length === 0 ? storedRows : [...(storedRows ?? []), ...newSkips];
  const measured = [...collectPassingBars(dir, project, includeDirection), ...measuredVisibleSway(dir, project, includeDirection)];
  return { ok: true, project_dir: dir, record: 'current.rig', at: node.at as string, files,
    ...(warnings.length ? { warnings } : {}), ...(measured.length ? { measured } : {}), ...(unmeasured === undefined ? {} : { unmeasured }),
    ...(notApplicable === undefined ? {} : { not_applicable: notApplicable }) };
}

interface HandoffOptions {
  includeInputCoverageWarnings?: boolean;
  includeLiveReviewComments?: boolean;
  onGeneratorProvenance?: (notice: string) => void;
}

/**
 * Read the current or numbered rig post work may run on.
 * A numbered caller can require a particular version with `rig`.
 */
export function handoff(projectDirArg: string, rig: number | null, now: number, options: HandoffOptions = {}): Handoff {
  return readHandoff(projectDirArg, rig, now, options);
}

function readHandoff(projectDirArg: string, rig: number | null, now: number,
  { includeInputCoverageWarnings = false, includeLiveReviewComments = true, onGeneratorProvenance }: HandoffOptions,
  onCurrentProject?: (project: JsonObject) => void): Handoff {
  const dir = resolve(projectDirArg);
  const file = join(dir, 'project.json');
  if (!existsSync(file)) refuse('PROJECT_JSON_MISSING', `${file} does not exist; run in a project folder or name one`);
  let project: unknown;
  try {
    project = JSON.parse(readFileSync(file, 'utf8'));
  } catch (e) {
    refuse('PROJECT_JSON_INVALID', `${file}: ${e instanceof Error ? e.message : String(e)}`);
  }
  if (!isObject(project as Json)) refuse('PROJECT_JSON_INVALID', `${file}: not a JSON object`);
  const record = project as JsonObject;
  const generatorNotice = onGeneratorProvenance && generatorProvenanceNotice(record);
  if (generatorNotice) onGeneratorProvenance?.(generatorNotice);
  if (isCurrentPathProject(record, collectItems(record, { collection: loadCollection(dir, record) }))) {
    if (rig !== null) refuse('HANDOFF_RIG_INVALID', 'current.rig: omit --rig to hand off the current rig', USAGE_EXIT);
    const checked = checkProject(dir, record, { now, readOnly: true, includeLiveReviewComments });
    const first = checked.refusals[0];
    if (first) throw new HandoffCheckRefusal(checked, first);
    const result = currentHandoff(dir, record, now, checked, includeInputCoverageWarnings);
    onCurrentProject?.(record);
    return result;
  }
  assertDraftHasRig(assembleOnlyDraftTarget(record, rig), 'project.json.versions');
  assertCorrectionApproval(dir, record, RIG_REVIEW, now);
  const historyRefusals: ReviewCtx['refusals'] = draftVersionFindings(dir, record);
  checkPreInterview({ dir, project: record, refusals: historyRefusals, warnings: [] });
  const first = historyRefusals[0];
  if (first !== undefined) refuse(first.code, first.message);

  collectReopens(record, historyRefusals);
  if (historyRefusals[0] !== undefined) refuse(historyRefusals[0].code, historyRefusals[0].message);
  const versions = readVersions(record);
  const accepted = latestAccepted(versions);
  const latest = latestRig(versions);
  if (accepted === null || accepted.accepted === null) {
    const lapsed = lapsedAcceptance(record, versions);
    refuse('RIG_VERSION_UNACCEPTED', lapsed !== null ? `rig-review is signed on a lapsed acceptance: ${lapsed} before post work runs`
      : `rig-review is signed, but no rig version has an accepted rig-review verdict naming it`);
  }
  if (latest !== null && latest.n !== accepted.n) {
    refuse(
      'RIG_VERSION_UNACCEPTED',
      `${latest.path}: rig v${latest.n} was built after rig v${accepted.n} was accepted and has no rig-review acceptance of its own; review it before post work runs`,
    );
  }
  if (accepted.configLost !== undefined) {
    refuse('PRE_INTERVIEW_CONFIG_LOST', `${accepted.path}.config_lost: ${accepted.configLost.note}; source: ${accepted.configLost.source}; build and accept a new rig with its retained config before post work`);
  }
  if (accepted.outputsLost !== undefined) {
    refuse('PRE_INTERVIEW_OUTPUTS_LOST', `${accepted.path}.outputs_lost: ${accepted.outputsLost.note}; source: ${accepted.outputsLost.source}; build and accept a new rig with surviving frozen outputs before post work`);
  }
  const still = accepted.stills[0];

  if (rig !== null && rig !== accepted.n) {
    const named = versions.rigs.find((r) => r.n === rig);
    if (named !== undefined && named.accepted !== null) {
      refuse('POST_ON_SUPERSEDED_RIG', `versions[v${rig}]: rig v${rig} was accepted, but rig v${accepted.n} was accepted since; post work runs on v${accepted.n}`);
    }
    refuse('POST_ON_UNACCEPTED_RIG', `versions[v${rig}]: ${named === undefined ? 'no rig version has that number' : `rig v${rig} has no accepted rig-review verdict`}; post work runs on rig v${accepted.n}`);
  }
  assertFigureMaskApproval(dir, record, accepted.n);
  const losses = asArray(record.versions).flatMap((v) => isObject(v) && v.pre_interview === true && isObject(v.outputs_lost)
    ? [{ version: v.n as number, note: v.outputs_lost.note as string, source: v.outputs_lost.source as string }] : []);
  return { ...(losses.length > 0 ? { outputs_lost: losses } : {}), ok: true, project_dir: dir, rig_version: accepted.n, pre_interview: accepted.preInterview, accepted: accepted.accepted, ...(still ? { still } : {}) };
}

export const HANDOFF_HELP = `handoff:
  [<project dir>]  the project folder (default: the current directory)
  --rig <n>        on numbered projects, require rig version <n>
  --json           print the handoff as JSON
  Current projects hand off the recorded current.rig files once the stage reaches motion.
  Numbered projects hand off the accepted rig version. Exit 1 is a named refusal
  (RIG_VERSION_UNACCEPTED, POST_ON_UNACCEPTED_RIG, POST_ON_SUPERSEDED_RIG).`;

export function handoffCommand(args: string[], now: number): { stdout: string; exit: number; stderr?: string } {
  let json = false;
  let requested: string | undefined;
  const positional: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i] as string;
    if (arg === '--json') json = true;
    else if (arg === '--rig') {
      const value = args[++i];
      if (value === undefined) refuse('HANDOFF_RIG_INVALID', '--rig takes a rig version number, got nothing', USAGE_EXIT);
      requested = value;
    } else if (arg.startsWith('-')) refuse('UNKNOWN_OPTION', `handoff does not take ${arg}`, USAGE_EXIT);
    else positional.push(arg);
  }
  if (positional.length > 1) refuse('HANDOFF_TOO_MANY_ARGUMENTS', `handoff takes one folder, got ${positional.join(' ')}`, USAGE_EXIT);
  const dir = positional[0] ?? process.cwd();
  const rig = requested === undefined ? null : Number(requested.replace(/^v/, ''));
  if (rig !== null && (!Number.isInteger(rig) || rig < 1)) {
    assertDraftHasRig(readAssembleOnlyDraftTarget(dir, requested), 'project.json.versions');
    refuse('HANDOFF_RIG_INVALID', `--rig takes a rig version number, got ${requested}`, USAGE_EXIT);
  }
  let h: Handoff;
  let currentProject: JsonObject | undefined;
  const diagnostics: string[] = [];
  try {
    h = readHandoff(dir, rig, now,
      { includeInputCoverageWarnings: json, onGeneratorProvenance: notice => diagnostics.push(notice) },
      json ? undefined : project => { currentProject = project; });
  } catch (error) {
    if (!(error instanceof HandoffCheckRefusal)) throw error;
    const { project_dir, refusals, warnings } = error.report;
    const stderr = [
      ...diagnostics,
      ...refusals.map(finding => `rig-create: ${finding.code}: ${finding.message}\n  path: ${finding.path}`),
      ...warnings.map(warning => `  WARN ${warning.code}: ${warning.message}`),
    ].join('\n');
    return { stdout: json ? JSON.stringify({ ok: false, project_dir, refusals, warnings }, null, 2) : '', stderr, exit: error.exitCode };
  }
  const notice = diagnostics.length ? { stderr: diagnostics.join('\n') } : {};
  if (json) return { stdout: JSON.stringify(h, null, 2), exit: 0, ...notice };
  if (h.record) return {
    ...notice,
    stdout: [`handoff: post work is on ${h.record} recorded at ${h.at}`,
      `  recorded files: ${h.files.length} (use --json for paths and SHA-256 hashes)`,
      ...(h.warnings ?? []).map(warning => `  WARN ${warning.code}: ${warning.message}`),
      ...[...(h.measured ?? []), ...(h.unmeasured ?? [])].map(row => {
        const reason = row.reason === undefined ? '' : ` — ${row.reason}`;
        const detail = 'excursion_px' in row ? ` — ${row.excursion_px} output px (threshold ${row.threshold_px})`
          : row.status === 'SKIP' && typeof row.detail === 'string' ? ` — ${row.detail}` : '';
        return `  ${row.name}: ${row.status}${reason}${detail} (${row.report}#${row.field})${row.code ? ` [${row.code}]` : ''}`;
      }),
      ...(h.not_applicable ? ['  Not applicable:', ...h.not_applicable.map(row =>
        `  ${row.name}: NOT APPLICABLE — ${row.reason} (${row.report}#${row.field})`)] : []),
      ...(currentProject ? agentCommentClosureLines(currentProject) : [])].join('\n'),
    exit: 0,
  };
  const still = h.still;
  return {
    ...notice,
    stdout: [
      `handoff: post work is on rig v${h.rig_version}${h.pre_interview ? ' (pre-interview)' : ''}`,
      `  accepted at rig-review by ${h.accepted.by} at ${h.accepted.at}: ${h.accepted.verbatim === null ? `record of the user: ${h.accepted.note}` : `"${h.accepted.verbatim}"`}`,
      ...(h.pre_interview ? [`  source: ${h.accepted.source}`] : []),
      ...(h.outputs_lost ?? []).map((loss) => `  v${loss.version} (pre-interview) outputs lost: ${loss.note}; source: ${loss.source}`),
      ...(still ? [`  still frame ${still.path} (sha256 ${still.sha256}, fixed camera, ${still.frame === 'setup' ? 'setup pose' : `${still.frame} s`})`] : []),
    ].join('\n'),
    exit: 0,
  };
}
