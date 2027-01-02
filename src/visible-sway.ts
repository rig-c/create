import { readFileSync } from './check-reads.ts';
import { literalFile } from './choices.ts';
import { currentFileBinding, currentRigFileBinding, outputRoot, sha256 } from './current.ts';
import { COMPOSE_MODEL_PATH } from './direction-loop-seam.ts';
import { parseRigCheckReport, RIG_CHECK_REPORT_SPEC } from './rig-check-report.ts';
import { isObject, type Finding } from './check-context.ts';
import type { Json, JsonObject } from './templates.ts';

export const VISIBLE_SWAY_SPEC = 'rig-parts-visible-sway/1';
const METRIC = 'peak_to_peak_tip_minus_root_x';
const UNIT = 'output_px';
const COMPARATOR = 'gte';
const SKIP_REASONS = ['missing_idle', 'missing_link', 'attachment_not_drawn', 'no_visible_regions'];

type Subject = { character?: string; part: string; slot: string; attachment: string };
type Basis = { subject: Subject; threshold_px: number };
type Reading = Basis & ({ status: 'PASS' | 'FAIL'; excursion_px: number } | { status: 'SKIP'; reason: string });
export type VisibleSwayRule = Basis & { spec: typeof VISIBLE_SWAY_SPEC; metric: typeof METRIC; unit: typeof UNIT; comparator: typeof COMPARATOR };

function finite(value: Json | undefined): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function nonblank(value: Json | undefined): value is string {
  return typeof value === 'string' && value.trim().length !== 0;
}

function digest(value: Json | undefined): value is string {
  return typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
}

function basis(value: JsonObject): Basis | undefined {
  const { subject, threshold_px } = value;
  if (!isObject(subject) || !nonblank(subject.part) || !nonblank(subject.slot) || !nonblank(subject.attachment)
    || (subject.character !== undefined && !nonblank(subject.character))
    || Object.keys(subject).some(key => !['character', 'part', 'slot', 'attachment'].includes(key))
    || !finite(threshold_px) || threshold_px <= 0.5) return;
  const { character, part, slot, attachment } = subject;
  return { subject: { ...(character === undefined ? {} : { character }), part, slot, attachment }, threshold_px };
}

function declaredMetric(value: JsonObject): boolean {
  return value.spec === VISIBLE_SWAY_SPEC && value.metric === METRIC && value.unit === UNIT && value.comparator === COMPARATOR;
}

export function readVisibleSwayRule(value: Json | undefined): VisibleSwayRule | undefined {
  if (!isObject(value) || !declaredMetric(value)
    || Object.keys(value).sort().join(',') !== 'comparator,metric,spec,subject,threshold_px,unit') return;
  const selection = basis(value);
  if (selection) return { spec: VISIBLE_SWAY_SPEC, metric: METRIC, unit: UNIT, comparator: COMPARATOR, ...selection };
}

/**
 * Parts publishes the reading as a closed object in one key order (measureVisibleSway and finishVisibleSway in
 * @rig-c/parts src/check.ts; the subject is normalized by its requirements reader). The order is held the way
 * src/parts-check.ts and src/plate-receipt.ts hold their producer reports: by comparing the joined key lists.
 */
const READING_KEYS = ['spec', 'clip', 'metric', 'unit', 'comparator', 'subject', 'threshold_px', 'model_sha256',
  'sampling', 'frames_measured', 'frames_excluded', 'status'] as const;
const SUBJECT_KEYS = ['part', 'slot', 'attachment'] as const;
const SAMPLING_KEYS = ['start_s', 'end_s', 'fps', 'viewport', 'physics', 'preroll', 'frames_sha256'] as const;
const VIEWPORT_KEYS = ['x', 'y', 'width', 'height', 'scale', 'pixelWidth', 'pixelHeight'] as const;

function ordered(value: JsonObject, keys: readonly string[]): boolean {
  return Object.keys(value).join(',') === keys.join(',');
}

function publishedShape(raw: JsonObject): boolean {
  const { subject, sampling } = raw;
  return ordered(raw, [...READING_KEYS, raw.status === 'SKIP' ? 'reason' : 'excursion_px'])
    && isObject(subject) && ordered(subject, [...('character' in subject ? ['character'] : []), ...SUBJECT_KEYS])
    && (sampling === null || (isObject(sampling) && ordered(sampling, SAMPLING_KEYS)
      && isObject(sampling.viewport) && ordered(sampling.viewport, VIEWPORT_KEYS)));
}

function validSampling(raw: Json | undefined): boolean {
  if (!isObject(raw) || !isObject(raw.viewport)) return false;
  const { start_s, end_s, fps, viewport, physics, preroll, frames_sha256 } = raw;
  return finite(start_s) && start_s >= 0 && finite(end_s) && end_s >= start_s && finite(fps) && fps > 0
    && (physics === 'on' || physics === 'off') && finite(preroll) && preroll >= 0 && digest(frames_sha256)
    && finite(viewport.x) && finite(viewport.y)
    && [viewport.width, viewport.height, viewport.scale].every(value => finite(value) && value > 0)
    && [viewport.pixelWidth, viewport.pixelHeight].every(value => finite(value) && Number.isSafeInteger(value) && value > 0);
}

export function visibleSwayFinding(code: string, path: string, detail: string): Finding {
  return { code, path, message: `${path}: ${detail}; restore the bound Parts check or rerun rig-parts check with the matching visible_sway requirement and record the output again` };
}

export function readVisibleSway(report: JsonObject, path: string, modelSha: Json | undefined, required = false):
  { reading?: Reading; finding?: Finding } {
  const raw = report.visible_sway;
  if (raw === undefined) return required
    ? { finding: visibleSwayFinding('VISIBLE_SWAY_REQUIRED', path, 'the recording requires a visible_sway reading') } : {};
  if (isObject(raw) && raw.spec !== VISIBLE_SWAY_SPEC) {
    return { finding: visibleSwayFinding('VISIBLE_SWAY_SPEC_UNSUPPORTED', path, `expected ${VISIBLE_SWAY_SPEC}, got ${JSON.stringify(raw.spec)}`) };
  }
  const invalid = (): { finding: Finding } => ({ finding: visibleSwayFinding('VISIBLE_SWAY_INVALID', path, 'the Parts reading is malformed') });
  if (!isObject(raw) || !publishedShape(raw) || !declaredMetric(raw) || raw.clip !== 'idle' || !digest(raw.model_sha256)) return invalid();
  const selection = basis(raw);
  if (!selection || ![raw.frames_measured, raw.frames_excluded].every(n => finite(n) && Number.isSafeInteger(n) && n >= 0)) return invalid();
  const { status, reason, excursion_px, frames_measured, frames_excluded, sampling } = raw;
  if (status === 'SKIP') {
    if (frames_measured !== 0 || typeof reason !== 'string' || !SKIP_REASONS.includes(reason) || excursion_px !== undefined
      || (reason === 'missing_idle' ? sampling !== null || frames_excluded !== 0 : !validSampling(sampling))) return invalid();
  } else if ((status !== 'PASS' && status !== 'FAIL') || frames_measured === 0 || !validSampling(sampling)
    || !finite(excursion_px) || excursion_px < 0 || reason !== undefined) return invalid();
  if (!isObject(report.build) || raw.model_sha256 !== modelSha || raw.model_sha256 !== report.build.model_sha256) {
    return { finding: visibleSwayFinding('VISIBLE_SWAY_STALE', path, 'the reading cites a different model SHA-256') };
  }
  return { reading: status === 'SKIP' ? { ...selection, status, reason: reason as string }
    : { ...selection, status, excursion_px: excursion_px as number } };
}

export function evaluateVisibleSway(rule: VisibleSwayRule, reading: Reading | undefined, path: string): Finding | undefined {
  const fail = (code: string, detail: string) => visibleSwayFinding(code, path, detail);
  if (!reading) return fail('VISIBLE_SWAY_REQUIRED', 'the owner bar requires a bound reading');
  if (JSON.stringify(reading.subject) !== JSON.stringify(rule.subject)) return fail('VISIBLE_SWAY_SUBJECT_MISMATCH', 'the Parts reading names a different subject');
  if (reading.threshold_px !== rule.threshold_px) return fail('VISIBLE_SWAY_THRESHOLD_MISMATCH', 'the Parts reading uses a different threshold');
  if (reading.status === 'SKIP') return fail('VISIBLE_SWAY_UNMEASURED', `the producer reported SKIP (${reading.reason})`);
  if (reading.status === 'FAIL') return {
    code: 'VISIBLE_SWAY_FAILED', path,
    message: `${path}: the producer reported FAIL at ${reading.excursion_px} output px. Correct the output, rerun the Parts check with the matching visible_sway requirement, and record the passing output. If the owner changes or withdraws the rule, record their exact words through plan bar-amend with --supersedes naming the active rule. Use --rule-file for replacement or --withdraw for withdrawal.`,
  };
}

export type SwayOutput = 'rig' | 'direction';

export function currentVisibleSway(dir: string, project: JsonObject, kind: SwayOutput):
  ReturnType<typeof readVisibleSway> & { source?: { report: string; report_sha256: string } } {
  const node = isObject(project.current) ? project.current[kind] : undefined;
  if (!isObject(node)) return {};
  const path = `current.${kind}.report.visible_sway`;
  const stamp = node.visible_sway_required;
  if (stamp !== undefined && stamp !== true) {
    return { finding: visibleSwayFinding('VISIBLE_SWAY_INVALID', path, 'expected a true writer requirement stamp') };
  }
  const unavailable = (): { finding?: Finding } => stamp === true
    ? { finding: visibleSwayFinding('VISIBLE_SWAY_STALE', path, 'the required Parts report is missing, unbound or has different bytes') } : {};
  if (!isObject(node.report) || typeof node.report.path !== 'string') return unavailable();
  const report = currentFileBinding(project, kind, node.report.path);
  if (!report || report.sha256 !== node.report.sha256) return unavailable();
  try {
    const bytes = readFileSync(literalFile(dir, report.path));
    if (sha256(bytes) !== report.sha256) return unavailable();
    const parsed = parseRigCheckReport(bytes);
    if (parsed.spec !== RIG_CHECK_REPORT_SPEC) return unavailable();
    if (parsed.visible_sway === undefined && stamp === undefined) return {};
    const model = kind === 'rig' ? currentRigFileBinding(project, COMPOSE_MODEL_PATH)
      : currentFileBinding(project, kind, `${outputRoot(kind)}/${COMPOSE_MODEL_PATH}`);
    const resolved = readVisibleSway(parsed, path, model?.sha256, stamp === true);
    if (resolved.reading && model) {
      let matches = false;
      try { matches = sha256(readFileSync(literalFile(dir, model.path))) === model.sha256; } catch { /* Missing model. */ }
      if (!matches) return { finding: visibleSwayFinding('VISIBLE_SWAY_STALE', path, 'the model bytes differ from the recorded binding') };
    }
    return { ...resolved, source: { report: report.path, report_sha256: report.sha256 } };
  } catch {
    return unavailable();
  }
}
