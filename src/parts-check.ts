/**
 * The parts-stage check report that leaving parts for rigging binds
 * (docs/PROJECT.md § Recording forward progress, docs/CHECKS.md § Parts-stage check at the parts → parts-review move).
 *
 * The report is `@rig-c/parts`' `rig-parts check-parts` output, spec `rig-parts-parts-check/1` or `/2`.
 * create reads it bound by the sha256 of its bytes and by its spec, copies `exit_code`, `holes` and
 * `reported` from it, and never runs or recomputes it. Matching the report to the parts on disk hashes
 * the files under the assembled root and compares them with the report's own `inputs` rows; that is a
 * binding, not a measurement. The writer and the check share `partsCheckFindings`.
 */
import { readFileSync, realpathSync, statSync } from './check-reads.ts';
import { resolve, sep } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { asArray, isObject, type Ctx, type Finding } from './check-context.ts';
import { literalFile, sha256 } from './choices.ts';
import { IGNORED_DIRS } from './ignored-dirs.ts';
import { partsCheckStaleness } from './parts-check-inventory.ts';
import { hasOrderedKeys, isReportText, parsePartsCheckReport } from './parts-check-json.ts';
import { containedPartsPath, isFreshPartsCheckDestination, literalPartsPath } from './parts-check-paths.ts';
import { partsCheckRowsShape, partsCheckV2Shape } from './parts-check-shape.ts';
import { PROJECT_STAGE_ORDER } from './stages.ts';
import type { Json, JsonObject } from './templates.ts';

export const PARTS_CHECK_SPEC = 'rig-parts-parts-check/1';
export const PARTS_CHECK_SPEC_V2 = 'rig-parts-parts-check/2';
export const PARTS_CHECK_FILE = 'parts-check.json';
export const CURRENT_PARTS_CHECK_ROOT = 'outputs/parts/rig';

export interface PendingPartsCheck {
  path: string;
  bytes: Buffer;
}

/** Dates the parts-check requirement by the advance's own `at`. */
export const PARTS_CHECK_SINCE = '2026-11-08T00:00:00Z';

const REPORT_KEYS = ['spec', 'stage', 'inputs', 'parts', 'refusals', 'reported', 'holes', 'exit_code'];
const REPORT_KEYS_V2 = ['spec', 'stage', 'inputs', 'parts', 'route', 'refusals', 'reported', 'holes', 'not_applicable', 'exit_code'];
const RECORD_KEYS = ['path', 'sha256', 'spec', 'parts', 'exit_code', 'holes', 'reported'];
const UNDECIDED_KEYS = ['partial-top', 'depth-tie', 'mixed-source-states'];
/**
 * Report-only `reported` rows other than the source-cover row, each with its closed key order as the
 * producer writes it (@rig-c/parts 2.53.0 docs/STABILITY.md, src/partscheck.ts). create carries them
 * verbatim and neither gates nor warns on them; any other `reported` row keeps the source-cover keys.
 */
const REPORTED_KEYS: Record<string, { keys: readonly string[]; optional?: string; nested: Record<string, readonly string[]> }> = {
  PARTS_INVENTED_MATERIAL: { keys: ['code', 'set', 'part', 'occluded_px', 'undecided_px'], nested: { undecided_px: UNDECIDED_KEYS } },
  PARTS_DRAW_ORDER_INVERTED: {
    keys: ['code', 'set', 'part', 'front', 'source_layers', 'overlap_px', 'inverted_px', 'agreeing_px', 'unordered_px', 'undecided_px', 'unrecorded_px'],
    optional: 'native_samples',
    nested: { undecided_px: UNDECIDED_KEYS, native_samples: ['overlap_px', 'inverted_px'] },
  },
};
const pixelCount = (value: unknown): boolean => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;

/** Why a `reported` row does not match its producer shape, or null when it does. */
function reportedRowShape(row: JsonObject, coverKeys: readonly string[]): string | null {
  const shape = typeof row.code === 'string' && Object.hasOwn(REPORTED_KEYS, row.code) ? REPORTED_KEYS[row.code]! : null;
  if (shape === null) {
    if (!hasOrderedKeys(row, coverKeys)) return `must have ${coverKeys.join(', ')}`;
    if (!isReportText(row.source)) return '.source must be text';
    if (!pixelCount(row.count)) return '.count must be a non-negative safe integer';
    if (!Array.isArray(row.spans)) return '.spans must be a list';
  } else {
    const expected = shape.optional !== undefined && Object.keys(row).length === shape.keys.length + 1
      ? [...shape.keys, shape.optional] : shape.keys;
    if (!hasOrderedKeys(row, expected)) {
      return `with code ${String(row.code)} must have ${shape.keys.join(', ')}${shape.optional === undefined ? '' : ` and optional ${shape.optional}`}`;
    }
    for (const [key, nested] of Object.entries(shape.nested)) {
      if (!Object.hasOwn(row, key)) continue;
      const value = row[key];
      if (!isObject(value) || !hasOrderedKeys(value, nested)) return `.${key} must have ${nested.join(', ')}`;
      if (!nested.every(field => pixelCount(value[field]))) return `.${key} must contain non-negative safe integers`;
    }
    if (shape.keys.some(key => key.endsWith('_px') && key !== 'undecided_px' && !pixelCount(row[key]))) {
      return 'pixel counts must be non-negative safe integers';
    }
    if (row.code === 'PARTS_DRAW_ORDER_INVERTED' && (!isReportText(row.front) || !Array.isArray(row.source_layers)
      || !Array.from(row.source_layers).every(isReportText))) {
      return 'needs text front and a list of text source_layers';
    }
  }
  if (!isReportText(row.part) || (row.set !== null && !isReportText(row.set))) return 'needs text part and text or null set';
  return null;
}
/** The roots a clone does not carry. */
const isIgnoredRoot = (root: string): boolean => [...IGNORED_DIRS, 'node_modules', '.git'].includes(root);
const RUN = 'run rig-parts check-parts --parts <assembled dir> --out <project>/evidence and advance with --parts-check evidence/parts-check.json --parts <assembled dir>; a clone does not carry derived/, outputs/ or scratch/, and every later check rereads the bound report';

/** The move whose arrival needs a passing parts-stage check. */
export function isPartsCheckMove(entry: JsonObject): boolean {
  return entry.from_stage === 'parts' && entry.stage === (entry.order === PROJECT_STAGE_ORDER ? 'rigging' : 'parts-review');
}

const finding = (code: string, path: string, why: string, remedy: string): Finding => ({ code, path, message: `${path}: ${why}; ${remedy}` });

/** Read the report recorded by record parts, without treating its ignored output path as retained evidence. */
export function recordedPartsCheck(dir: string, project: JsonObject): Buffer | Finding {
  const path = 'current.parts.report';
  const reportPath = `outputs/parts/check/${PARTS_CHECK_FILE}`;
  const parts = isObject(project.current) ? project.current.parts : undefined;
  const report = isObject(parts) ? parts.report : undefined;
  if (!isObject(report) || report.path !== reportPath || typeof report.sha256 !== 'string') {
    return finding('PARTS_CHECK_UNREAD', path, 'there is no recorded current Parts check at the standard path', RUN);
  }
  let bytes: Buffer;
  try { bytes = readFileSync(literalFile(dir, reportPath)); }
  catch { return finding('PARTS_CHECK_UNREAD', path, `${reportPath} cannot be read as a regular file`, RUN); }
  if (sha256(bytes) !== report.sha256) {
    return finding('PARTS_CHECK_CHANGED', path, `${reportPath} no longer hashes to current.parts.report.sha256`, RUN);
  }
  return bytes;
}

/** Only fresh paths in the same evidence namespace that next uses for checks. */
export function newPartsCheckDestination(dir: string, path: string): boolean {
  return isFreshPartsCheckDestination(dir, path);
}

/** Read the retained report bytes at a project-relative path, the way both the writer and the check do. */
export function readPartsCheckBytes(dir: string, path: Json | undefined, at: string): Buffer | Finding {
  const unread = (why: string): Finding => finding('PARTS_CHECK_UNREAD', at, why, RUN);
  if (!literalPartsPath(path)) return unread('the report needs a literal project-relative path');
  // Contained as the parts verdict is: as written, and with every link on its way followed.
  let file: string;
  let rel: string;
  try {
    const root = realpathSync(dir);
    file = realpathSync(resolve(dir, path));
    const contained = containedPartsPath(root, file);
    if (contained === null) return unread(`${path} leaves the project through a link`);
    rel = contained;
    if (!statSync(file).isFile()) return unread(`${path} is not a regular file`);
  } catch { return unread(`${path} is not there`); }
  if (isIgnoredRoot(path.split('/')[0]!) || isIgnoredRoot(rel.split(sep)[0]!)) {
    return unread(`${path} is under an ignored root and would not survive a clone`);
  }
  try {
    return readFileSync(file);
  } catch (error) {
    return unread(`${path} cannot be read (${error instanceof Error ? error.message : String(error)})`);
  }
}

/** The staged writer can supply already bound bytes before the evidence file exists. */
function partsCheckBytesFor(dir: string, path: Json | undefined, at: string, read?: () => Buffer): Buffer | Finding {
  if (read === undefined) return readPartsCheckBytes(dir, path, at);
  if (!literalPartsPath(path)) return finding('PARTS_CHECK_UNREAD', at, 'the report needs a literal project-relative path', RUN);
  return read();
}

/** Closed producer shapes. The v2 route and exclusion rows are declarations. */
function reportShape(report: JsonObject): string | null {
  const v2 = report.spec === PARTS_CHECK_SPEC_V2;
  if (report.spec !== PARTS_CHECK_SPEC && !v2) return `spec is ${JSON.stringify(report.spec ?? null)}, not ${PARTS_CHECK_SPEC} or ${PARTS_CHECK_SPEC_V2}`;
  if (report.stage !== 'parts') return `stage is ${JSON.stringify(report.stage ?? null)}, not parts`;
  const topKeys = v2 ? REPORT_KEYS_V2 : REPORT_KEYS;
  if (!hasOrderedKeys(report, topKeys)) return `top-level keys must be ${topKeys.join(', ')} in that order`;
  if (!isObject(report.parts)) return 'parts must be an object';
  if (!Number.isSafeInteger(report.exit_code)) return 'exit_code must be an integer';
  return partsCheckRowsShape(report, reportedRowShape) ?? (v2 ? partsCheckV2Shape(report) : null);
}

/** Read v2 exclusions only from a report that matches the producer contract. */
export function partsCheckV2Report(report: JsonObject): { holes: JsonObject[]; notApplicable: JsonObject[] } | undefined {
  if (report.spec !== PARTS_CHECK_SPEC_V2 || reportShape(report) !== null || report.exit_code !== 0
    || (report.refusals as Json[]).length !== 0) return;
  return { holes: report.holes as JsonObject[], notApplicable: report.not_applicable as JsonObject[] };
}

/**
 * Validate one recorded `parts_check`. Always: the closed shape, the retained bytes hashing to `sha256`,
 * the report's spec and shape, the copied fields, and a passing report. At the move only: the report
 * matches the parts under `parts` on disk now. The first failing rule is the finding.
 */
export function partsCheckFindings(dir: string, record: Json | undefined, path: string, atMove: boolean, read?: () => Buffer): Finding[] {
  const invalid = (why: string): Finding[] => [finding('PARTS_CHECK_INVALID', path, why, `record the report through advance; ${RUN}`)];
  if (!isObject(record) || Object.keys(record).length !== RECORD_KEYS.length || !RECORD_KEYS.every(key => Object.hasOwn(record, key))) {
    return invalid(`must have exactly ${RECORD_KEYS.join(', ')}`);
  }
  if (!literalPartsPath(record.parts)) return invalid('parts must be the literal project-relative assembled root');
  if (typeof record.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(record.sha256)) return invalid('sha256 must be the report bytes\' sha256');
  const bytes = partsCheckBytesFor(dir, record.path, `${path}.path`, read);
  if (!Buffer.isBuffer(bytes)) return [bytes];
  if (sha256(bytes) !== record.sha256) {
    return [finding('PARTS_CHECK_CHANGED', `${path}.sha256`, `${String(record.path)} no longer hashes to the recorded sha256`, 'restore the retained report bytes the move recorded; a new check is recorded by a new parts → rigging move')];
  }
  const report = parsePartsCheckReport(bytes);
  if (report === null) return [finding('PARTS_CHECK_UNREAD', `${path}.path`, `${String(record.path)} is not a JSON object`, RUN)];
  const shape = reportShape(report);
  if (shape !== null) return invalid(`${String(record.path)}: ${shape}`);
  if (record.spec !== report.spec || record.exit_code !== report.exit_code || !isDeepStrictEqual(record.holes, report.holes) || !isDeepStrictEqual(record.reported, report.reported)) {
    return invalid('spec, exit_code, holes and reported must be copied verbatim from the retained report');
  }
  const refusals = asArray(report.refusals).filter(isObject);
  if (report.exit_code !== 0 || refusals.length > 0) {
    const codes = refusals.map(row => String(row.code));
    return [finding('PARTS_CHECK_FAILED', path, `the report records exit_code ${String(report.exit_code)}${codes.length === 0 ? '' : ` and refusals ${codes.join(', ')}`}`, 'fix the refused parts, rerun rig-parts check-parts and advance with the passing report')];
  }
  if (atMove) {
    const reasons = partsCheckStaleness(dir, record.parts, report.inputs as JsonObject[]);
    if (reasons !== null) {
      const shown = reasons.slice(0, 3).join('; ') + (reasons.length > 3 ? `; and ${reasons.length - 3} more` : '');
      return [finding('PARTS_CHECK_STALE', path, `the report does not match the parts under ${record.parts}: ${shown}`, 'rerun rig-parts check-parts on the assembled parts as they are now and advance with that report')];
    }
  }
  return [];
}

/** The writer's copy of the report: path and sha256 of its bytes, and spec, exit_code, holes and reported as written. */
export function partsCheckRecord(dir: string, reportPath: string, partsRoot: string, path: string, read?: () => Buffer): { record: JsonObject } | { refusal: Finding } {
  const bytes = partsCheckBytesFor(dir, reportPath, `${path}.path`, read);
  if (!Buffer.isBuffer(bytes)) return { refusal: bytes };
  const report = parsePartsCheckReport(bytes);
  if (report === null) return { refusal: finding('PARTS_CHECK_UNREAD', `${path}.path`, `${reportPath} is not a JSON object`, RUN) };
  const copy = (value: Json | undefined): Json => value === undefined ? null : structuredClone(value);
  return { record: { path: reportPath, sha256: sha256(bytes), spec: copy(report.spec), parts: partsRoot,
    exit_code: copy(report.exit_code), holes: copy(report.holes), reported: copy(report.reported) } };
}

/**
 * Each parts exit to rigging, or historical `parts` → `parts-review` advance, binds a passing report. Missing on a move dated from
 * `PARTS_CHECK_SINCE`, or on the move being written, is refused; on an earlier move it WARNs.
 * A `parts_check` on any other move is refused. Staleness is judged only for the move being written.
 */
export function checkPartsChecks(ctx: Ctx, forwardWrite = false, pending?: PendingPartsCheck): void {
  const advances = asArray(ctx.project.advances);
  const since = Date.parse(PARTS_CHECK_SINCE);
  for (const [index, entry] of advances.entries()) {
    if (!isObject(entry)) continue;
    const path = `advances[${index}].parts_check`;
    const atMove = forwardWrite && index === advances.length - 1;
    const boundary = entry.order === PROJECT_STAGE_ORDER ? 'parts → rigging' : 'parts → parts-review';
    if (entry.parts_check === undefined) {
      if (!isPartsCheckMove(entry)) continue;
      if (atMove || entry.order === PROJECT_STAGE_ORDER || !(Date.parse(String(entry.at)) < since)) {
        ctx.refusals.push(finding('PARTS_CHECK_MISSING', path, `a ${boundary} move needs a passing parts-stage check report`, RUN));
      } else {
        ctx.warnings.push(finding('PARTS_CHECK_MISSING', path, `the move predates ${PARTS_CHECK_SINCE} and binds no parts-stage check report`, 'preserve the historical move; the next parts → rigging move binds a report'));
      }
      continue;
    }
    if (!isPartsCheckMove(entry)) {
      ctx.refusals.push(finding('PARTS_CHECK_INVALID', path, `a parts-stage check report is recorded only on a ${boundary} move`, 'restore the move as advance wrote it'));
      continue;
    }
    const read = atMove && pending && isObject(entry.parts_check) && pending.path === entry.parts_check.path
      ? () => pending.bytes : undefined;
    ctx.refusals.push(...partsCheckFindings(ctx.dir, entry.parts_check, path, atMove, read));
  }
}

/** Read the producer's input seals for a retained Parts boundary, keyed by its exact manifest. */
export function retainedPartsInputs(dir: string, project: JsonObject, manifestSha: string): Map<string, string> | undefined {
  for (const move of asArray(project.advances).filter(isObject).reverse()) {
    if (!isPartsCheckMove(move) || !isObject(move.parts_check) || move.parts_check.parts !== 'outputs/parts/rig') continue;
    const receipt = move.parts_check;
    const bytes = readPartsCheckBytes(dir, receipt.path, 'advances.parts_check.path');
    if (!Buffer.isBuffer(bytes) || partsCheckFindings(dir, receipt, 'advances.parts_check', false, () => bytes).length) continue;
    const report = parsePartsCheckReport(bytes);
    if (!report) continue;
    const inputs = new Map(asArray(report.inputs).flatMap(input => isObject(input) && input.status === 'read'
      && typeof input.path === 'string' && typeof input.sha256 === 'string' ? [[input.path, input.sha256] as const] : []));
    if (inputs.get('parts.json') === manifestSha) return inputs;
  }
}

/** The producer's own fields of one reported row, as written; nothing is derived from them. */
function reportedSummary(row: JsonObject): string {
  const set = row.set === null || row.set === undefined ? '' : `set ${String(row.set)}, `;
  if (row.code === 'PARTS_INVENTED_MATERIAL') return `${set}part ${String(row.part)}, occluded_px ${String(row.occluded_px)}`;
  if (row.code === 'PARTS_DRAW_ORDER_INVERTED') {
    const native = isObject(row.native_samples) ? `, native_samples inverted_px ${String(row.native_samples.inverted_px)} of overlap_px ${String(row.native_samples.overlap_px)}` : '';
    return `${set}part ${String(row.part)} behind ${String(row.front)}, inverted_px ${String(row.inverted_px)} of overlap_px ${String(row.overlap_px)}${native}`;
  }
  return `part ${String(row.part)}, source ${String(row.source)}, count ${String(row.count)}`;
}

/** One named line per HOLE and per reported row, for the advance output. */
export function partsCheckLines(record: JsonObject, path: string): string[] {
  const holes = asArray(record.holes).filter(isObject);
  const reported = asArray(record.reported).filter(isObject);
  return [
    `  parts check ${String(record.path)}: exit_code ${String(record.exit_code)}, ${holes.length} HOLE, ${reported.length} reported; a HOLE is not a pass`,
    ...holes.map((row, index) => `  ${String(row.line)} (${path}.holes[${index}])`),
    ...reported.map((row, index) => `  REPORTED ${String(row.code)}: ${reportedSummary(row)} (${path}.reported[${index}])`),
  ];
}
