import { asArray, isObject } from './check.ts';
import { readFileSync } from './check-reads.ts';
import { literalFile } from './choices.ts';
import { currentFileBinding, outputRoot, sha256, type CurrentKind } from './current.ts';
import { MOTION_SEAMS_REPORT, MOTION_SEAMS_UNMEASURED } from './direction-motion-seams.ts';
import { PARTS_CHECK_SPEC, PARTS_CHECK_SPEC_V2, partsCheckV2Report } from './parts-check.ts';
import { activeOwnerRule, barRuleOutput, readBarPolicy } from './plan-bar-amendments.ts';
import { parseRigCheckReport, RIG_CHECK_REPORT_SPEC } from './rig-check-report.ts';
import { currentVisibleSway, readVisibleSwayRule, type SwayOutput } from './visible-sway.ts';
import type { Json, JsonObject } from './templates.ts';

type ProducerRow<Status extends string> = {
  name: string;
  status: Status;
  reason?: string;
  code?: typeof MOTION_SEAMS_UNMEASURED;
  report: string;
  report_sha256: string;
  field: string;
};

// Stored rows can carry extra fields. Handoff renders detail when it is a string.
export type UnmeasuredRow = ProducerRow<'SKIP' | 'HOLE'> & { detail?: Json };
export type PassingBar = ProducerRow<'PASS'>;
export type MeasuredSway = ProducerRow<'PASS' | 'FAIL'> & {
  excursion_px: number;
  threshold_px: number;
  unit: 'output_px';
  advisory?: true;
  requested_by?: 'agent';
};
const VISIBLE_SWAY_ROW = 'VISIBLE_SWAY';

export function measuredVisibleSway(dir: string, project: JsonObject, includeDirection: boolean, now: number): MeasuredSway[] {
  const steps = asArray(isObject(project.plan) ? project.plan.steps : undefined).filter(isObject);
  const policy = readBarPolicy(project, [], now);
  return (includeDirection ? ['rig', 'direction'] as const : ['rig'] as const).flatMap(kind => {
    const { reading, source } = currentVisibleSway(dir, project, kind);
    if (!source || !reading || reading.status === 'SKIP') return [];
    const required = steps.some(step => barRuleOutput(step) === kind
      && readVisibleSwayRule(activeOwnerRule(project, step, now, policy)?.rule) !== undefined);
    return [{ name: VISIBLE_SWAY_ROW, status: reading.status, field: 'visible_sway', ...source,
      excursion_px: reading.excursion_px, threshold_px: reading.threshold_px, unit: 'output_px',
      ...(required ? {} : { advisory: true, requested_by: 'agent' }) }];
  });
}

function unmeasuredVisibleSway(dir: string, project: JsonObject, kind: SwayOutput): UnmeasuredRow[] {
  const { reading, source } = currentVisibleSway(dir, project, kind);
  return reading?.status === 'SKIP' && source
    ? [{ name: VISIBLE_SWAY_ROW, status: 'SKIP', field: 'visible_sway', ...source, reason: reading.reason }] : [];
}

export function liveUnmeasuredSway(dir: string, project: JsonObject, includeDirection: boolean): UnmeasuredRow[] {
  return (includeDirection ? ['rig', 'direction'] as const : ['rig'] as const)
    .flatMap(kind => unmeasuredVisibleSway(dir, project, kind));
}
export type NotApplicableRow = Pick<UnmeasuredRow, 'name' | 'report' | 'report_sha256' | 'field'> & { reason: string };

function hasProducerRowIdentity(row: JsonObject): boolean {
  return typeof row.name === 'string' && row.name.length > 0
    && typeof row.report === 'string' && typeof row.report_sha256 === 'string' && /^[a-f0-9]{64}$/.test(row.report_sha256)
    && typeof row.field === 'string';
}

export function isNotApplicableRow(row: Json): row is NotApplicableRow {
  return isObject(row) && hasProducerRowIdentity(row) && typeof row.reason === 'string';
}

type BoundReport = {
  data: JsonObject;
  source: Pick<UnmeasuredRow, 'report' | 'report_sha256'>;
};

function readBoundReport(dir: string, project: JsonObject, kind: CurrentKind, ...specs: string[]): BoundReport | undefined {
  const node = isObject(project.current) ? project.current[kind] : undefined;
  return readBoundProducerReport(dir, project, kind, isObject(node) ? node.report : undefined, ...specs);
}

function readBoundProducerReport(dir: string, project: JsonObject, kind: CurrentKind, report: Json | undefined,
  ...specs: string[]): BoundReport | undefined {
  if (!isObject(report) || typeof report.path !== 'string') return;
  const binding = currentFileBinding(project, kind, report.path);
  if (!binding || binding.sha256 !== report.sha256) return;
  try {
    const bytes = readFileSync(literalFile(dir, binding.path));
    if (sha256(bytes) !== binding.sha256) return;
    const data = parseRigCheckReport(bytes);
    if (typeof data.spec === 'string' && specs.includes(data.spec)) {
      return { data, source: { report: binding.path, report_sha256: binding.sha256 } };
    }
  } catch { /* Report binding and integrity findings are owned by the current-output checks. */ }
}

function barRows<Status extends 'PASS' | 'SKIP'>({ data, source }: BoundReport, perCharacter: boolean, status: Status) {
  const rows: (ProducerRow<Status> & { detail?: string })[] = [];
  const characterBars = new Set<string>();
  let complete = true;
  const collect = (entry: Json, field: string, character: boolean) => {
    const bars = isObject(entry) ? entry.bar_outcomes : undefined;
    if (!isObject(bars) || Object.keys(bars).length === 0) { complete = false; return; }
    for (const [name, bar] of Object.entries(bars)) {
      if (name === '' || !isObject(bar) || (bar.status !== 'PASS' && bar.status !== 'FAIL' && bar.status !== 'SKIP')) {
        complete = false;
        continue;
      }
      if (character) characterBars.add(name);
      if (bar.status === status && (character || !characterBars.has(name))) {
        const tip = name === 'TIP_OVER_ROOT' && isObject(entry) ? entry.TIP_OVER_ROOT : undefined;
        const detail = status === 'SKIP' && bar.reason === 'no-reading' && isObject(tip)
          && tip.status === 'SKIP' && typeof tip.reason === 'string' ? { detail: tip.reason } : {};
        rows.push({ name, status, ...reasonOf(bar), ...detail, ...source, field: `${field}.${name}` });
      }
    }
  };
  if (perCharacter && isObject(data.characters)) {
    for (const [id, entry] of Object.entries(data.characters)) {
      collect(entry, `characters.${id}.bar_outcomes`, true);
    }
  }
  collect(data, 'bar_outcomes', false);
  return { rows, complete };
}

/** Return the direction checks for which Parts reports missing stage-owned output. */
export function missingDirectionProducerChecks(dir: string, project: JsonObject): UnmeasuredRow[] {
  const bound = readBoundReport(dir, project, 'direction', RIG_CHECK_REPORT_SPEC);
  if (!bound) return [];
  const { rows } = barRows(bound, true, 'SKIP');
  if (isObject(bound.data.characters)) {
    return rows.filter(row => row.field.startsWith('characters.') && row.reason === 'no-parts');
  }
  // Before character outcomes, the motion seam bar distinguishes missing Parts from the older fallback.
  const motionSeam = isObject(bound.data.bar_outcomes) ? bound.data.bar_outcomes.SEAM_OVER_MOTION : undefined;
  if (!isObject(motionSeam) || motionSeam.status !== 'SKIP' || motionSeam.reason !== 'no-parts') return [];
  return rows.filter(row => row.reason === 'no-parts');
}

/** Read the passing bars from the current outputs' bound producer reports. */
export function collectPassingBars(dir: string, project: JsonObject, includeDirection: boolean): PassingBar[] {
  return (includeDirection ? ['rig', 'direction'] as const : ['rig'] as const).flatMap(kind => {
    const bound = readBoundReport(dir, project, kind, RIG_CHECK_REPORT_SPEC);
    const seam = kind === 'direction' ? recordedDirectionMotionSeam(dir, project) : undefined;
    const rows = bound ? barRows(bound, kind === 'direction', 'PASS').rows
      .filter(row => seam === undefined || row.name !== 'SEAM_OVER_MOTION') : [];
    if (seam?.status === 'PASS') rows.push({ ...seam, status: 'PASS' });
    return rows;
  });
}

/** Copy the producer's named outcomes in source order and in report order within each source. */
export function collectAcceptanceOutcomes(dir: string, project: JsonObject, noPost: boolean): {
  unmeasured?: UnmeasuredRow[];
  notApplicable: NotApplicableRow[];
} {
  const rows: UnmeasuredRow[] = [];
  let complete = true;
  const parts = readBoundReport(dir, project, 'parts', PARTS_CHECK_SPEC, PARTS_CHECK_SPEC_V2);
  const v2 = parts && partsCheckV2Report(parts.data);
  const holes = parts?.data.spec === PARTS_CHECK_SPEC ? parts.data.holes : v2?.holes;
  const notApplicable = parts && v2 ? v2.notApplicable.map((row, index) => ({
    name: String(row.code), reason: String(row.reason), ...parts.source, field: `not_applicable[${index}]`,
  })) : [];
  if (!parts || parts.data.stage !== 'parts' || !Array.isArray(holes)) complete = false;
  else {
    for (const [index, hole] of holes.entries()) {
      if (!isObject(hole) || typeof hole.code !== 'string' || hole.code.length === 0) { complete = false; continue; }
      rows.push({ name: hole.code, status: 'HOLE', ...reasonOf(hole), ...parts.source, field: `holes[${index}]` });
    }
  }

  for (const kind of noPost ? ['rig'] as const : ['rig', 'direction'] as const) {
    const bound = readBoundReport(dir, project, kind, RIG_CHECK_REPORT_SPEC);
    if (!bound) { complete = false; continue; }
    const skips = barRows(bound, kind === 'direction', 'SKIP');
    const seam = kind === 'direction' ? recordedDirectionMotionSeam(dir, project) : undefined;
    rows.push(...skips.rows.filter(row => seam === undefined || row.name !== 'SEAM_OVER_MOTION'), ...unmeasuredVisibleSway(dir, project, kind));
    complete &&= skips.complete && seam !== null;
    if (seam?.status === 'SKIP') rows.push({ ...seam, status: 'SKIP', code: MOTION_SEAMS_UNMEASURED });
  }
  // A known empty result means every applicable source was read.
  return { unmeasured: rows.length > 0 || complete ? rows : undefined, notApplicable };
}

/** A present but invalid claim suppresses the superseded legacy row without supplying a verdict. */
function recordedDirectionMotionSeam(dir: string, project: JsonObject): ProducerRow<'PASS' | 'SKIP'> | null | undefined {
  const node = isObject(project.current) ? project.current.direction : undefined;
  if (!isObject(node) || node.adopted !== undefined || !Object.hasOwn(node, 'motion_seams')) return;
  const seam = node.motion_seams;
  const spec = 'rig-parts-motion-seams/1';
  if (!isObject(seam) || !isObject(seam.report) || seam.report.spec !== spec
    || seam.report.path !== `${outputRoot('direction')}/${MOTION_SEAMS_REPORT}` || !isObject(seam.verdict)) return null;
  const bound = readBoundProducerReport(dir, project, 'direction', seam.report, spec);
  const verdict = bound?.data.verdict;
  if (!bound || !isObject(verdict)) return null;
  const { status, reason } = verdict;
  if (seam.verdict.status !== status || seam.verdict.reason !== reason) return null;
  if (!(status === 'PASS' && reason === 'COMPLETE')
    && !(status === 'SKIP' && (reason === 'NO_DECLARED_PAIRS' || reason === 'INCOMPLETE'))) return null;
  return { name: 'SEAM_OVER_MOTION', status, reason, ...bound.source, field: 'verdict' };
}

function reasonOf(row: JsonObject): { reason?: string } {
  return typeof row.reason === 'string' ? { reason: row.reason } : {};
}

export function isUnmeasuredRow(row: Json): row is UnmeasuredRow {
  return isObject(row) && hasProducerRowIdentity(row)
    && (row.status === 'SKIP' || row.status === 'HOLE') && (row.reason === undefined || typeof row.reason === 'string')
    && (row.code === undefined || row.code === MOTION_SEAMS_UNMEASURED);
}
