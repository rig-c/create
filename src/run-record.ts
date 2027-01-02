/** Bind producer run records by raw SHA-256 and spec shape without re-running or recomputing producer measurements. */
import { createHash } from 'node:crypto';
import { readFileSync } from './check-reads.ts';
import { asArray, isObject, type Finding } from './check-context.ts';
import { literalFile } from './choices.ts';
import { structurePathIsIgnored } from './structure-bound-paths.ts';
import type { JsonObject } from './templates.ts';
import { fail, FROZEN_RUN_SPECS, hex64, isFrozenRunSpec, literal, RUN_RECORD_SINCE, RunRecordError } from './run-record-spec.ts';
import { validateRunRecord } from './run-record-validate.ts';

export {
  FROZEN_RUN_SPECS, isFrozenRunSpec, isRunSpec, RUN_RECORD_SINCE, RUN_SPECS, runArgvProblem, RunRecordError,
  RIGC_INPUT_ROLES, RIGC_REQUIRED_ROLES, RIGC_RENDER_INPUT_ROLES, RIGC_RENDER_REQUIRED_ROLES,
  type FrozenRunSpec, type RunSpec,
} from './run-record-spec.ts';
export { validateRunRecord } from './run-record-validate.ts';
export { assembleInputPaths, assembleWrapperPngBindings } from './run-record-assemble.ts';

const sha = (bytes: Buffer): string => createHash('sha256').update(bytes).digest('hex');

export function checkRegisteredRuns(
  dir: string,
  versionPath: string,
  record: JsonObject,
  refusals: Finding[],
  warnings: Finding[],
): Set<string> {
  const runPaths = new Set<string>();
  const runsPath = `${versionPath}.registration.runs`;
  if (record.runs === undefined) {
    const finding: Finding = {
      code: 'RUN_RECORD_REQUIRED',
      path: runsPath,
      message: `${runsPath}: version registered from the toolchain lock alone; numbered rig registrations are read-only — record current rig and motion outputs with rig-create record rig --from <dir> --config <file> and rig-create record motion --from <dir>`,
    };
    const at = Date.parse(String(record.at));
    if (Number.isFinite(at) && at < Date.parse(RUN_RECORD_SINCE)) warnings.push(finding);
    else refusals.push(finding);
    return runPaths;
  }
  if (!Array.isArray(record.runs) || record.runs.length === 0) {
    refusals.push({
      code: 'RUN_RECORD_MALFORMED',
      path: runsPath,
      message: `${runsPath}: expected a nonempty list of bound producer run records; numbered rig registrations are read-only — restore registration.runs, or record current rig and motion outputs with rig-create record rig --from <dir> --config <file> and rig-create record motion --from <dir>`,
    });
    return runPaths;
  }
  const files = asArray(record.files);
  const seenSpecs = new Set<string>();
  for (const [i, entry] of record.runs.entries()) {
    const entryPath = `${runsPath}[${i}]`;
    if (isObject(entry) && isObject(entry.source) && typeof entry.source.path === 'string') {
      runPaths.add(entry.source.path);
    }
    if (!isObject(entry) || !('spec' in entry) || !('source' in entry) || Object.keys(entry).length !== 2) {
      refusals.push({
        code: 'RUN_RECORD_MALFORMED',
        path: entryPath,
        message: `${entryPath}: expected { spec, source }; numbered rig registrations are read-only — restore the retained registration inputs, or record current rig and motion outputs with rig-create record rig --from <dir> --config <file> and rig-create record motion --from <dir>`,
      });
      continue;
    }
    if (!isFrozenRunSpec(entry.spec)) {
      refusals.push({
        code: 'RUN_RECORD_SPEC_UNKNOWN',
        path: `${entryPath}.spec`,
        message: `${entryPath}.spec: unknown producer run spec ${JSON.stringify(entry.spec ?? null)}; numbered rig registrations are read-only — restore the retained rig-run/1 or rigc-run/1 run.json, or record current rig and motion outputs with rig-create record rig --from <dir> --config <file> and rig-create record motion --from <dir>`,
      });
      continue;
    }
    if (seenSpecs.has(entry.spec)) {
      refusals.push({
        code: 'RUN_RECORD_MALFORMED',
        path: `${entryPath}.spec`,
        message: `${entryPath}.spec: duplicate run record for spec ${entry.spec}; numbered rig registrations are read-only — restore at most one run record per spec in registration.runs`,
      });
      continue;
    }
    seenSpecs.add(entry.spec);
    const source = entry.source;
    let bytes: Buffer;
    try {
      if (!isObject(source) || typeof source.path !== 'string' || !literal(source.path)
        || !hex64(source.sha256) || (source.bytes !== undefined && (typeof source.bytes !== 'number' || !Number.isSafeInteger(source.bytes) || source.bytes < 0))) {
        throw Error('expected literal retained path, sha256 and byte count');
      }
      if (structurePathIsIgnored(dir, source.path)) throw Error('run record is under an ignored root');
      const file = literalFile(dir, source.path);
      bytes = readFileSync(file);
      if (sha(bytes) !== source.sha256 || (typeof source.bytes === 'number' && bytes.length !== source.bytes)) {
        throw Error(`${source.path} bytes differ from bound sha256`);
      }
      if (!files.some(f => isObject(f) && f.path === source.path && f.sha256 === source.sha256)) {
        throw Error(`${source.path} is absent from registration.files or its sha256 disagrees`);
      }
    } catch (error) {
      refusals.push({
        code: 'RUN_RECORD_HASH_MISMATCH',
        path: `${entryPath}.source`,
        message: `${entryPath}.source: ${error instanceof Error ? error.message : String(error)}; numbered rig registrations are read-only — restore the retained registration inputs, or record current rig and motion outputs with rig-create record rig --from <dir> --config <file> and rig-create record motion --from <dir>`,
      });
      continue;
    }
    try {
      const validated = validateRunRecord(bytes, entryPath, { specs: FROZEN_RUN_SPECS });
      if (validated.spec !== entry.spec) {
        fail('RUN_RECORD_MALFORMED', `${entryPath}.spec`, `declared spec ${entry.spec} disagrees with retained record spec ${validated.spec}`);
      }
    } catch (error) {
      if (error instanceof RunRecordError) {
        refusals.push({ code: error.code, path: error.path, message: error.message });
      } else {
        refusals.push({
          code: 'RUN_RECORD_MALFORMED',
          path: entryPath,
          message: `${entryPath}: ${error instanceof Error ? error.message : String(error)}; numbered rig registrations are read-only — restore the retained registration inputs, or record current rig and motion outputs with rig-create record rig --from <dir> --config <file> and rig-create record motion --from <dir>`,
        });
      }
    }
  }
  return runPaths;
}
