import { join } from 'node:path';
import { lstatSync, realpathSync } from './check-reads.ts';
import { asArray, isObject } from './review-versions.ts';
import { refuse, USAGE_EXIT } from './refusal.ts';
import type { Json, JsonObject } from './templates.ts';

export type CurrentTargetKind = 'parts' | 'rig' | 'direction';

export function signoffTargetFormat(target: Json | undefined): 'current' | 'numbered' | 'mixed' | undefined {
  if (!isObject(target)) return;
  const numbered = 'version' in target || 'verdict' in target;
  if ('subject' in target || 'record_sha256' in target || 'files_sha256' in target) return numbered ? 'mixed' : 'current';
  if (numbered) return 'numbered';
}

/** Parts receipts are historical evidence unless the signature explicitly selects current.parts. */
export function isCurrentPartsSignoff(signoff: JsonObject): boolean {
  return signoff.stage === 'parts-review' && isObject(signoff.target) && signoff.target.subject === 'current.parts';
}

/** Reject aliases below the project root before hashing the output inventory. */
export function literalOutputDirectory(dir: string, root: string): boolean {
  try {
    const absolute = join(dir, root);
    return realpathSync(absolute) === join(realpathSync(dir), root) && lstatSync(absolute).isDirectory();
  } catch { return false; }
}

/** Explain an output hash mismatch using the same inventory that produced the hash. */
export function outputSetDrift(
  root: string, node: JsonObject, files: readonly { path: string; sha256: string }[], isRunRecordFile: (path: string) => boolean,
): string | undefined {
  const actual = new Map(files.filter(file => !isRunRecordFile(file.path)).map(file => [file.path, file.sha256]));
  const changed: string[] = [];
  const missing: string[] = [];
  for (const file of asArray(node.files).filter(isObject)) {
    const name = String(file.path);
    if (isRunRecordFile(name)) continue;
    const sha = actual.get(name);
    if (sha === undefined) missing.push(name);
    else if (sha !== file.sha256) changed.push(name);
    actual.delete(name);
  }
  const differences = [
    ['changed recorded files', changed],
    ['missing recorded files', missing],
    ['extra files', [...actual.keys()]],
  ] as const;
  const details = differences.filter(([, paths]) => paths.length > 0)
    .map(([label, paths]) => `${label} [${paths.map(path => JSON.stringify(path)).join(', ')}]`);
  if (details.length) return `${root} output set drifted (${details.join(', ')})`;
}

export const hex64 = (value: Json | undefined): value is string => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);

export function currentRemedy(kind: CurrentTargetKind, stage: string): string {
  return `restore the reviewed current.${kind} record and its outputs or record them with rig-create record ${kind}, then sign ${stage} again`;
}

/** A current signature binds an exact three-field envelope. */
export function validateCurrentSignoffTarget(
  target: Json, signoff: JsonObject, kind: CurrentTargetKind, historical: boolean,
  resolve: (signedAt?: number) => JsonObject,
): void {
  if (!isObject(target) || target.subject !== `current.${kind}` || Object.keys(target).length !== 3
    || !hex64(target.record_sha256) || !hex64(target.files_sha256)) {
    throw Error(`expected subject current.${kind}, record_sha256 and files_sha256`);
  }
  if (kind === 'parts' && (signoff.draft_id !== undefined || signoff.evidence !== undefined || signoff.checkpoint !== null)) {
    throw Error('current.parts needs a stage signature without a draft, verdict receipt or checkpoint');
  }
  if (historical) return;
  const expected = resolve(kind === 'parts' ? Date.parse(String(signoff.at)) : undefined);
  if (target.record_sha256 !== expected.record_sha256) throw Error(`current.${kind} record changed since signing`);
  if (target.files_sha256 !== expected.files_sha256) throw Error(`current.${kind} output hash differs from the signed target`);
}

export function selectCurrentSignoffTarget(
  project: JsonObject, kind: CurrentTargetKind, stage: string, requested: string | undefined, root: string,
  resolve: () => JsonObject,
): JsonObject {
  const path = `signoffs[${asArray(project.signoffs).length}].target`;
  if (requested !== undefined) refuse('SIGNOFF_OPTION_INVALID', `${path}: current.${kind} selects the target; remove --version`, USAGE_EXIT);
  const node = isObject(project.current) ? project.current[kind] : undefined;
  if (isObject(node) && 'adopted' in node) {
    const source = kind === 'direction' ? '--direction specs/direction/direction.json' : '--config <rig config>';
    refuse('SIGNOFF_TARGET_MISSING', `${path}: current.${kind} is an adopted output; rebuild it and run rig-create record ${kind} --from ${root} ${source}, then sign ${stage} again`);
  }
  try { return resolve(); }
  catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    return refuse('SIGNOFF_TARGET_STALE', `${path}: ${reason}; ${currentRemedy(kind, stage)}`);
  }
}
