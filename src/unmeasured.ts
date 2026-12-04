import { isObject } from './check.ts';
import { readFileSync } from './check-reads.ts';
import { literalFile } from './choices.ts';
import { currentFileBinding, sha256, type CurrentKind } from './current.ts';
import { MOTION_SEAMS_UNMEASURED } from './direction-motion-seams.ts';
import { PARTS_CHECK_SPEC } from './parts-check.ts';
import { parseRigCheckReport, RIG_CHECK_REPORT_SPEC } from './rig-check-report.ts';
import type { Json, JsonObject } from './templates.ts';

export type UnmeasuredRow = {
  name: string;
  status: 'SKIP' | 'HOLE';
  reason?: string;
  code?: typeof MOTION_SEAMS_UNMEASURED;
  report: string;
  report_sha256: string;
  field: string;
};

function readBoundReport(dir: string, project: JsonObject, kind: CurrentKind, spec: string) {
  const node = isObject(project.current) ? project.current[kind] : undefined;
  const report = isObject(node) ? node.report : undefined;
  if (!isObject(report) || typeof report.path !== 'string') return;
  const binding = currentFileBinding(project, kind, report.path);
  if (!binding || binding.sha256 !== report.sha256) return;
  try {
    const bytes = readFileSync(literalFile(dir, binding.path));
    if (sha256(bytes) !== binding.sha256) return;
    const data = parseRigCheckReport(bytes);
    if (data.spec === spec) return { data, source: { report: binding.path, report_sha256: binding.sha256 } };
  } catch { /* Missing or unsupported evidence does not block acceptance. */ }
}

/** Copy the producer's named outcomes in source order and in report order within each source. */
export function collectUnmeasured(dir: string, project: JsonObject, noPost: boolean): UnmeasuredRow[] | undefined {
  const rows: UnmeasuredRow[] = [];
  let complete = true;
  const parts = readBoundReport(dir, project, 'parts', PARTS_CHECK_SPEC);
  if (!parts || parts.data.stage !== 'parts' || !Array.isArray(parts.data.holes)) complete = false;
  else {
    for (const [index, hole] of parts.data.holes.entries()) {
      if (!isObject(hole) || typeof hole.code !== 'string' || hole.code.length === 0) { complete = false; continue; }
      rows.push({ name: hole.code, status: 'HOLE', ...reasonOf(hole), ...parts.source, field: `holes[${index}]` });
    }
  }

  for (const kind of noPost ? ['rig'] as const : ['rig', 'direction'] as const) {
    const bound = readBoundReport(dir, project, kind, RIG_CHECK_REPORT_SPEC);
    if (!bound || !isObject(bound.data.bar_outcomes)) { complete = false; continue; }
    const bars = Object.entries(bound.data.bar_outcomes);
    const seam = kind === 'direction' ? recordedDirectionMotionSeam(project) : undefined;
    if (bars.length === 0) complete = false;
    for (const [name, bar] of bars) {
      if (seam && name === 'SEAM_OVER_MOTION') continue;
      if (name === '' || !isObject(bar) || (bar.status !== 'PASS' && bar.status !== 'FAIL' && bar.status !== 'SKIP')) {
        complete = false;
        continue;
      }
      if (bar.status === 'SKIP') rows.push({ name, status: 'SKIP', ...reasonOf(bar), ...bound.source, field: `bar_outcomes.${name}` });
    }
    if (seam?.verdict.status === 'SKIP') {
      rows.push({ name: 'SEAM_OVER_MOTION', status: 'SKIP', ...reasonOf(seam.verdict),
        code: MOTION_SEAMS_UNMEASURED, report: String(seam.report.path), report_sha256: String(seam.report.sha256), field: 'verdict' });
    }
  }
  // A known empty result means every applicable source was read.
  return rows.length > 0 || complete ? rows : undefined;
}

function recordedDirectionMotionSeam(project: JsonObject) {
  const node = isObject(project.current) ? project.current.direction : undefined;
  const seam = isObject(node) ? node.motion_seams : undefined;
  if (isObject(seam) && isObject(seam.report) && isObject(seam.verdict)) {
    return { report: seam.report, verdict: seam.verdict };
  }
}

function reasonOf(row: JsonObject): { reason?: string } {
  return typeof row.reason === 'string' ? { reason: row.reason } : {};
}

export function isUnmeasuredRow(row: Json): row is UnmeasuredRow {
  return isObject(row) && typeof row.name === 'string' && row.name.length > 0
    && (row.status === 'SKIP' || row.status === 'HOLE') && (row.reason === undefined || typeof row.reason === 'string')
    && (row.code === undefined || row.code === MOTION_SEAMS_UNMEASURED)
    && typeof row.report === 'string' && typeof row.report_sha256 === 'string' && /^[a-f0-9]{64}$/.test(row.report_sha256)
    && typeof row.field === 'string';
}
