import { join, posix } from 'node:path';
import { lstatSync, readFileSync, realpathSync } from './check-reads.ts';
import { literalFile } from './choices.ts';
import {
  DIRECTION_MOTION_SEAMS_SINCE, missingComposeRunError, missingDirectionMotionSeamsError, readDirectionOutput,
} from './current-direction.ts';
import { directionLoopSeamFindings } from './direction-loop-seam.ts';
import { currentHash, sha256, treeFiles } from './current.ts';
import { readMotionLoopSeamPolicy } from './motion-loop-seam.ts';
import { isAtOrUnder, type RecordDetails } from './record-inputs.ts';
import { projectPath, type parseRecordOptions } from './record-options.ts';
import { partsReportRel, readPartsCheck, recordPartsOrRig, recordMotion } from './record-outputs.ts';
import { readPartsReplacement } from './record-replacement.ts';
import { refuse } from './refusal.ts';
import type { JsonObject } from './templates.ts';

/** The output parent may be missing too. An existing parent must itself be a directory. */
function literalOutputParent(dir: string, from: string): boolean {
  try { return lstatSync(join(dir, posix.dirname(from))).isDirectory(); }
  catch (error) { return (error as NodeJS.ErrnoException).code === 'ENOENT'; }
}

export function readRecordSource(request: ReturnType<typeof parseRecordOptions>, project: JsonObject, now: number) {
  const { dir, root, from, config, options, proposal, replacementFlag, kind } = request;
  // The producer's tree, read in place: every regular file, recorded at its path after the rename.
  let fromIsDir = false;
  const fromPath = join(dir, from);
  let fromStat: ReturnType<typeof lstatSync> | undefined;
  try { fromStat = lstatSync(fromPath); }
  catch (error) {
    if (kind === 'direction' && (error as NodeJS.ErrnoException).code === 'ENOENT' && literalOutputParent(dir, from)) {
      throw missingComposeRunError(from);
    }
  }
  try { fromIsDir = fromStat?.isDirectory() === true && realpathSync(fromPath) === join(realpathSync(dir), from); }
  catch { /* The folder must still be literal when resolved. */ }
  if (!fromIsDir) refuse('RECORD_FROM_INVALID', `record ${kind} --from ${from}: expected a real folder inside the project, with no symlink on the way`);
  let files: { path: string; sha256: string; bytes: number }[];
  try { files = treeFiles(dir, from, root); }
  catch (error) { return refuse('RECORD_FROM_INVALID', `record ${kind} --from ${from}: ${error instanceof Error ? error.message : String(error)}; keep only regular files in the producer output`); }
  const byPath = new Map(files.map(f => [f.path, f.sha256]));

  const at = new Date(now).toISOString();
  const replacementPath = replacementFlag
    ? projectPath(dir, replacementFlag, '--replacement-record', 'RECORD_REPLACEMENT_INVALID', kind) : undefined;
  const replacement = replacementPath ? readPartsReplacement(dir, project, from, replacementPath) : undefined;
  const snapshots = new Map<string, Buffer>();
  let details: RecordDetails;
  if (replacement && replacementPath) {
    const receipt = `${root}${replacementPath.slice(from.length)}`;
    const report = `${root}/${partsReportRel}`;
    const reportHash = readPartsCheck(dir, from);
    if (byPath.get(receipt) !== replacement.sha256 || byPath.get(report) !== reportHash) {
      refuse('RECORD_SOURCE_CHANGED', `${from}: the replacement receipt or Parts check changed during validation; let the producer finish and record again`);
    }
    details = {
      built_with: {}, built_from: [],
      run: { path: receipt, sha256: replacement.sha256 },
      report: { path: report, sha256: reportHash },
    };
  } else if (kind === 'direction') {
    const { policy, binding: seamBinding, finding } = readMotionLoopSeamPolicy(dir);
    const direction = readDirectionOutput(dir, project, from, options['--direction']!, byPath, snapshots, now);
    const seamProblem = finding ?? (policy && directionLoopSeamFindings(dir, policy, byPath, from, direction.report, direction.takeDuration)[0]);
    if (seamProblem) refuse(seamProblem.code, seamProblem.message);
    if (direction.motion_seams === undefined && now >= Date.parse(DIRECTION_MOTION_SEAMS_SINCE)) {
      throw missingDirectionMotionSeamsError();
    }
    details = { ...direction, ...(seamBinding ? { extra_bound: [seamBinding] } : {}) };
  } else {
    details = kind === 'motion' ? recordMotion(dir, project, from, byPath, now)
      : recordPartsOrRig(dir, project, kind, from, config!, at, files, byPath, proposal);
  }

  const requireHash = (path: string, expected: string): void => {
    let actual: string | undefined;
    try {
      const absolute = join(dir, path);
      if (lstatSync(absolute).isDirectory() && realpathSync(absolute) === join(realpathSync(dir), path)) {
        actual = currentHash(dir, path);
      } else actual = sha256(readFileSync(literalFile(dir, path)));
    } catch { /* Refuse below. */ }
    if (actual !== expected) {
      refuse('RECORD_SOURCE_CHANGED', `${path}: changed while record ${kind} was validating (sha256 ${actual ?? 'missing'}, expected ${expected}); restore the source and record again`);
    }
  };
  const verifyBoundInputs = (afterMove = false): void => {
    const locate = (path: string): string =>
      afterMove && isAtOrUnder(path, from) ? `${root}${path.slice(from.length)}` : path;
    for (const binding of details.built_from) requireHash(locate(binding.path), binding.sha256);
    for (const binding of details.extra_bound ?? []) requireHash(locate(binding.path), binding.sha256);
    for (const [path, bytes] of snapshots) requireHash(locate(path), sha256(bytes));
  };
  return { at, files, byPath, details, replacement, replacementPath, verifyBoundInputs };
}
