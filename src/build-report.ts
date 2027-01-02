import { isObject } from './check-context.ts';
import type { Json, JsonObject } from './templates.ts';

/** Read the gates of a successful Core build without recomputing their measurements. */
export function successfulBuildReportGates(bytes: Buffer): JsonObject[] {
  const report = JSON.parse(bytes.toString('utf8')) as Json;
  if (!isObject(report) || report.spec !== 'build-report/1' || report.command !== 'build' || !Array.isArray(report.gates)
    || report.gates.length === 0 || !report.gates.every((gate): gate is JsonObject =>
      isObject(gate) && Array.isArray(gate.failures) && gate.failures.length === 0)) {
    throw Error('retain the successful producer build-report/1');
  }
  return report.gates;
}
