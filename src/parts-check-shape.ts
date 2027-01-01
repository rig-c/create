import { hasOrderedKeys, isJsonObject, isReportText } from './parts-check-json.ts';
import { literalPartsPath } from './parts-check-paths.ts';
import type { JsonObject } from './templates.ts';

const PLATE_CODES = ['PARTS_PLATE_GHOST', 'PARTS_PLATE_STRUCTURE', 'PARTS_PLATE_SMEAR', 'PARTS_PLATE_STEPS'];
const HOLE_KEYS = ['code', 'object', 'reason', 'line'];
const ROW_KEYS: Record<string, readonly string[]> = {
  inputs: ['path', 'status', 'sha256'],
  refusals: ['code', 'object', 'found', 'required', 'detail'],
  reported: ['code', 'set', 'part', 'source', 'count', 'spans'],
  holes: HOLE_KEYS,
};
const STATUSES = ['read', 'missing', 'unreadable', 'absent'];

export function partsCheckRowsShape(
  report: JsonObject,
  reportedRowShape: (row: JsonObject, coverKeys: readonly string[]) => string | null,
): string | null {
  for (const [key, keys] of Object.entries(ROW_KEYS)) {
    const rows = report[key];
    if (!Array.isArray(rows)) return `${key} must be a list`;
    for (const [index, row] of rows.entries()) {
      if (key === 'reported' && isJsonObject(row)) {
        const why = reportedRowShape(row, keys);
        if (why !== null) return `${key}[${index}]${why.startsWith('.') ? '' : ' '}${why}`;
      } else if (!isJsonObject(row) || !hasOrderedKeys(row, keys)) return `${key}[${index}] must have ${keys.join(', ')}`;
      if (key !== 'inputs' && (typeof row.code !== 'string' || !/^[A-Z][A-Z0-9_]*$/.test(row.code))) {
        return `${key}[${index}].code must be a SCREAMING_SNAKE_CASE code`;
      }
    }
  }
  const paths = new Set<string>();
  for (const [index, row] of (report.inputs as JsonObject[]).entries()) {
    if (!literalPartsPath(row.path) || paths.has(row.path)) return `inputs[${index}].path must be a unique relative POSIX path`;
    paths.add(row.path);
    if (typeof row.status !== 'string' || !STATUSES.includes(row.status)) return `inputs[${index}].status must be ${STATUSES.join(', ')}`;
    if (row.status === 'read' ? !(typeof row.sha256 === 'string' && /^[a-f0-9]{64}$/.test(row.sha256)) : row.sha256 !== null) {
      return `inputs[${index}].sha256 must be a sha256 for a read file and null otherwise`;
    }
  }
  for (const [index, row] of (report.holes as JsonObject[]).entries()) {
    if (['object', 'reason', 'line'].some(key => !isReportText(row[key]))) return `holes[${index}] needs text object, reason and line`;
  }
  return null;
}

/** The v2 route and exclusion rows are declarations. */
export function partsCheckV2Shape(report: JsonObject): string | null {
  const route = report.route;
  if (!isJsonObject(route) || !hasOrderedKeys(route, ['value', 'source'])) return 'route must have value, source in that order';
  if (route.value !== 'unknown' && route.value !== 'see-through' && route.value !== 'layered-file') {
    return 'route.value must be see-through, layered-file or unknown';
  }
  if (route.value === 'unknown' ? route.source !== null : !literalPartsPath(route.source)
    || !(report.inputs as JsonObject[]).some(input => input.path === route.source && input.status === 'read')) {
    return 'route.source must be null for unknown or name a SHA-256-bound read input for a declared route';
  }
  const exclusions = report.not_applicable;
  if (!Array.isArray(exclusions)) return 'not_applicable must be a list';
  if (route.value !== 'layered-file') return exclusions.length ? 'not_applicable must be empty outside the layered-file route' : null;
  if (exclusions.length !== PLATE_CODES.length) return 'not_applicable must list the four plate rows for layered-file';
  for (const [index, row] of exclusions.entries()) {
    if (!isJsonObject(row) || !hasOrderedKeys(row, HOLE_KEYS)) return `not_applicable[${index}] must have ${HOLE_KEYS.join(', ')}`;
    if (row.code !== PLATE_CODES[index] || row.object !== 'parts' || !isReportText(row.reason) || !isReportText(row.line)) {
      return `not_applicable[${index}] must be ${PLATE_CODES[index]} for parts with text reason and line`;
    }
  }
  if ((report.holes as JsonObject[]).some(row => typeof row.code === 'string' && PLATE_CODES.includes(row.code))) {
    return 'holes must exclude the four not_applicable plate rows for layered-file';
  }
  return null;
}
