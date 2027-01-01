/** Historical answers bind the context they showed, including after producer files are replaced. */
import { isDeepStrictEqual as equal } from 'node:util';
import { asArray, isObject } from './review-versions.ts';
import { digest, structureBinding } from './structure-current-source.ts';
import type { Binding } from './structure-files.ts';
import type { Json, JsonObject } from './templates.ts';

type Stale = (why: string) => never;

function historicalBinding(value: Json | undefined): value is Binding {
  return structureBinding(value) && value.path.trim() !== '';
}

function historicalPartsInventory(parts: Json | undefined, filesHash: string,
  { isRunRecordFile, outputSetHash }: PartsEvidence): boolean {
  if (!isObject(parts) || Object.keys(parts).length !== 2 || parts.path !== 'outputs/parts/rig' || !Array.isArray(parts.files) || parts.files.length === 0) return false;
  const files = parts.files.filter(historicalBinding);
  return files.length === parts.files.length && files.every((file, index) => file.path.startsWith('outputs/parts/')
    && !isRunRecordFile(file.path) && (index === 0 || files[index - 1]!.path < file.path)) && outputSetHash(files) === filesHash;
}

interface PartsApproval {
  index: number;
  signoff_at: string;
  target: JsonObject;
  structure: JsonObject;
}

interface PartsEvidence {
  approvalAt: (at: number) => PartsApproval | undefined;
  snapshot: (structure: Binding) => JsonObject;
  builtFromNameAllowed: (path: string) => boolean;
  isRunRecordFile: (path: string) => boolean;
  outputSetHash: (files: readonly Binding[]) => string;
  stale: Stale;
}

export function validateSealedParts(stage: Json | undefined, context: JsonObject, drafted: number, at: number,
  evidence: PartsEvidence): void {
  const { approvalAt, snapshot, builtFromNameAllowed, stale } = evidence;
  const { target, structure, config, run, parts } = context;
  const hasSignoff = context.signoff_at !== undefined;
  if (!Number.isFinite(drafted) || !Number.isFinite(at) || drafted > at || stage !== 'rigging-interview'
    || Object.keys(context).length !== (hasSignoff ? 7 : 6)
    || !isObject(target) || Object.keys(target).length !== 3
    || target.subject !== 'current.parts' || !digest(target.record_sha256) || !digest(target.files_sha256)
    || !historicalBinding(structure) || !historicalBinding(config) || !historicalBinding(run)
    || !builtFromNameAllowed(config.path) || config.path.startsWith('outputs/parts/') || config.path === 'outputs/parts'
    || (run.path !== 'outputs/parts/run.json'
      && !(run.path.startsWith('outputs/parts/rig/') && isObject(parts)
        && asArray(parts.files).some(file => equal(file, run))))) {
    return stale('context: restore the sealed current-parts target, structure, producer run and config shown for this answer');
  }
  if (hasSignoff) {
    const approval = approvalAt(at);
    if (!approval || approvalAt(drafted)?.index !== approval.index
      || context.signoff_at !== approval.signoff_at || !equal(target, approval.target) || !equal(structure, approval.structure)) {
      return stale('context: restore the matching owner-relayed parts approval live when these options were drafted and answered');
    }
  }
  if (!historicalPartsInventory(parts, target.files_sha256, evidence)) {
    return stale('context.parts.files: restore the inventory bound by the current-parts target');
  }
  const retained = snapshot(structure);
  if (!equal(retained.target, target) || !equal(retained.run, run) || !equal(retained.config, config)) {
    return stale('context: restore the current-parts target, producer run and config bound by the retained structure');
  }
}

interface RigApproval {
  index: number;
  record: JsonObject;
}

interface RigEvidence {
  approvalAt: (at: number) => RigApproval | undefined;
  builtFromNameAllowed: (path: string) => boolean;
  stale: Stale;
}

export function validateSealedRig(stage: Json | undefined, context: JsonObject, drafted: number, at: number,
  { approvalAt, builtFromNameAllowed, stale }: RigEvidence): void {
  const { target, config, run } = context;
  const hasSignoff = context.signoff_at !== undefined;
  if (!Number.isFinite(drafted) || !Number.isFinite(at) || drafted > at || stage !== 'post-interview'
    || Object.keys(context).length !== (hasSignoff ? 5 : 4) || !isObject(target) || Object.keys(target).length !== 3
    || target.subject !== 'current.rig' || !digest(target.record_sha256) || !digest(target.files_sha256)
    || !historicalBinding(config) || !builtFromNameAllowed(config.path) || config.path.startsWith('outputs/rig/') || config.path === 'outputs/rig'
    || !historicalBinding(run) || !['outputs/rig/run.json', 'outputs/rig/build-run.json'].includes(run.path)) {
    return stale('context: restore the sealed current-rig target, producer run and config shown for this answer');
  }
  if (hasSignoff) {
    const approval = approvalAt(at);
    if (!approval || approvalAt(drafted)?.index !== approval.index
      || context.signoff_at !== approval.record.at || !equal(target, approval.record.target)) {
      return stale('context: restore the matching owner-relayed rig approval live when these options were drafted and answered');
    }
  }
}

export function validateSealedAdoptedRig(stage: Json | undefined, context: JsonObject, drafted: number, at: number, stale: Stale): void {
  const { target, run } = context;
  if (!Number.isFinite(drafted) || !Number.isFinite(at) || drafted > at || stage !== 'post-interview'
    || Object.keys(context).length !== (run === undefined ? 2 : 3) || !isObject(target) || Object.keys(target).length !== 3
    || (run !== undefined && (!historicalBinding(run) || !/^outputs\/v[1-9]\d*\/out\/(rig|check\/build)\/run\.json$/.test(run.path)))
    || target.subject !== 'current.rig' || !digest(target.record_sha256) || !digest(target.files_sha256)) {
    return stale('context: restore the sealed adopted-rig target shown for this answer');
  }
}
