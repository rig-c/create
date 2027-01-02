import { literalFile } from './choices.ts';
import { readFileSync } from './check-reads.ts';
import { RUN_RECORD_NAME } from './current.ts';
import { posix } from 'node:path';
import { asArray, isObject } from './check-context.ts';
import { PARTS_CHECK_FILE, partsCheckFindings, partsCheckRecord } from './parts-check.ts';
import type { Json, JsonObject } from './templates.ts';
import { checkRigReport, parseRigCheckReport, RIG_CHECK_REPORT_FILE } from './rig-check-report.ts';
import { validateRunRecord } from './run-record.ts';
import { producerHashMatches } from './next-move-commands.ts';
import { retouchPathExists } from './next-parts-evidence.ts';

export function stagedBuild(dir: string, kind: 'parts' | 'rig', from: string): { config: string; packed: boolean } | undefined {
  const runPath = `${from}/${RUN_RECORD_NAME}`;
  const buildPath = `${from}/build-run.json`;
  const packed = kind === 'rig' && retouchPathExists(dir, buildPath);
  if (packed && retouchPathExists(dir, runPath)) return;
  const path = packed ? buildPath : runPath;
  try {
    const { spec, record } = validateRunRecord(readFileSync(literalFile(dir, path)), path, { allowAssembleInputs: kind === 'parts' });
    const command = kind === 'parts' ? 'assemble' : packed ? 'build' : 'rig';
    if (record.command !== command || (packed ? spec !== 'rig-run/2' && spec !== 'rig-run/3' : spec !== 'rig-run/1')
      || (kind === 'parts' && !Array.isArray(record.inputs))
      || !isObject(record.config) || typeof record.config.path !== 'string') return;
    const marker = kind === 'parts' ? 'rig/parts.json' : packed ? 'rig/rig.json' : 'rig.json';
    const product = asArray(record.outputs).filter(isObject).find(file => file.path === marker);
    if (!product || !producerHashMatches(dir, `${from}/${marker}`, product.sha256)) return;
    const { path: named, sha256 } = record.config;
    const config = [posix.join(from, named), named].find(candidate =>
      !candidate.startsWith('outputs/') && producerHashMatches(dir, candidate, sha256));
    if (config) return { config, packed };
  } catch { /* The record writer owns validation and refusal reporting. */ }
}

export function hasStagedBuildCheck(dir: string, kind: 'parts' | 'rig', from: string, now: number): boolean {
  const path = `${from}/check/${kind === 'parts' ? PARTS_CHECK_FILE : RIG_CHECK_REPORT_FILE}`;
  try {
    const bytes = readFileSync(literalFile(dir, path));
    if (kind === 'parts') {
      const checked = partsCheckRecord(dir, path, `${from}/rig`, path, () => bytes);
      return !('refusal' in checked) && partsCheckFindings(dir, checked.record, path, true, () => bytes).length === 0;
    }
    const report = parseRigCheckReport(bytes);
    const modelPath = `${from}/check/build/skeleton.model.json`;
    return report.spec === 'rig-parts-check/1' && report.PASS === true && isObject(report.build)
      && producerHashMatches(dir, modelPath, report.build.model_sha256)
      && checkRigReport({ at: new Date(now).toISOString(), check_report: { path, spec: report.spec } },
        path, path, report.build.model_sha256, () => bytes, []).length === 0;
  } catch { return false; }
}

export function projectConfig(dir: string, path: string): JsonObject | undefined {
  try {
    const value: Json = JSON.parse(readFileSync(literalFile(dir, path), 'utf8'));
    if (isObject(value)) return value;
  } catch { /* Ask the operator for a readable spec. */ }
}
