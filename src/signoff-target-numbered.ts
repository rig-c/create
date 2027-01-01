import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { hex64 } from './signoff-target-current.ts';
import { refuse } from './refusal.ts';
import { acceptedReviewVerdict, asArray, isObject, type ReviewCtx } from './review-versions.ts';
import { sorted } from './step-hash.ts';
import type { Json, JsonObject } from './templates.ts';

type Finding = ReviewCtx['refusals'][number];

interface NumberedReader {
  assembleOnlyVersionFinding(dir: string, project: JsonObject, version: JsonObject, path: string): Finding | undefined;
  directionBinding(dir: string, path: string): JsonObject;
}

interface NumberedSelector extends NumberedReader {
  history: ReadonlySet<number>;
  signed: readonly { record: JsonObject }[];
  checkPackage(ctx: { dir: string; project: JsonObject; refusals: Finding[]; warnings: Finding[] }): void;
}

export function outputsHash(outputs: Json[]): string {
  return createHash('sha256').update(JSON.stringify(sorted(outputs))).digest('hex');
}

export function reviewPackageHash(record: JsonObject): string {
  return createHash('sha256').update(JSON.stringify(sorted({ config: record.config, files: record.files }))).digest('hex');
}

function validBinding(value: Json | undefined): value is JsonObject {
  return isObject(value) && typeof value.path === 'string' && value.path.length > 0 && hex64(value.sha256);
}

function validVersion(value: Json | undefined): boolean {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 1;
}

function targetFor(directionBinding: NumberedReader['directionBinding'], dir: string, project: JsonObject, stage: string, version: JsonObject, index: number, verdict: number): JsonObject {
  const target: JsonObject = { version: version.n, verdict: `versions[${index}].verdicts[${verdict}]` };
  if (stage === 'rig-review' && version.pre_interview === true) {
    if (version.outputs_lost !== undefined) throw Error('outputs lost: nothing to bind');
    if (!Array.isArray(version.outputs) || version.outputs.length === 0) throw Error('outputs missing: nothing to bind');
    target.outputs = { path: `versions[${index}].outputs`, sha256: outputsHash(version.outputs) };
  } else if (stage === 'rig-review') {
    if (!isObject(version.review_package) || !isObject(version.review_package.config) || !Array.isArray(version.review_package.files)) throw Error('review_package missing or malformed');
    target.review_package = { path: `versions[${index}].review_package`, sha256: reviewPackageHash(version.review_package) };
  } else {
    const provenance = isObject(version.provenance) ? version.provenance : {};
    if (project.direction_contract !== undefined && provenance.direction !== undefined) {
      if (!validBinding(provenance.direction)) throw Error('direction binding missing or malformed');
      const actual = directionBinding(dir, provenance.direction.path as string);
      if (!isDeepStrictEqual(actual, provenance.direction)) throw Error('direction file hash differs from recorded binding');
      target.direction = actual;
    } else {
      if (!validBinding(provenance.config)) throw Error('post config binding missing or malformed');
      target.post_config = provenance.config;
    }
  }
  return target;
}

/** Validate the stored target and its retained reference, without selecting a new version. */
export function checkNumberedSignoffTarget(
  dir: string, project: JsonObject, stage: string, versionKind: 'rig' | 'post',
  target: Json, path: string, readers: NumberedReader,
): Finding | undefined {
  if (!isObject(target) || !validVersion(target.version)) throw Error('target version missing or malformed');
  const versions = asArray(project.versions);
  const matches = versions.map((v, i) => ({ v, i })).filter(({ v }) => isObject(v) && v.n === target.version);
  if (matches.length !== 1) throw Error('target version does not exist uniquely');
  const { v, i } = matches[0] as { v: JsonObject; i: number };
  const draftProblem = readers.assembleOnlyVersionFinding(dir, project, v, `${path}.target`);
  if (draftProblem) return draftProblem;
  if (v.kind !== versionKind) throw Error('target version belongs to another stage kind');
  const match = typeof target.verdict === 'string' ? /^versions\[(\d+)\]\.verdicts\[(\d+)\]$/.exec(target.verdict) : null;
  if (!match || Number(match[1]) !== i) throw Error('verdict path does not resolve to the target version');
  const verdictIndex = Number(match[2]);
  const verdict = asArray(v.verdicts)[verdictIndex];
  if (!isObject(verdict) || verdictIndex !== acceptedReviewVerdict(v, stage)) throw Error('named verdict is missing, not accepted or belongs to another review stage');
  const expected = targetFor(readers.directionBinding, dir, project, stage, v, i, verdictIndex);
  if (!isDeepStrictEqual(target, expected)) throw Error(expected.outputs ? 'outputs changed since signing' : stage === 'rig-review' ? 'review_package changed since signing' : expected.direction ? 'direction changed since signing' : 'post config changed since signing');
}

export function selectNumberedSignoffTarget(
  dir: string, project: JsonObject, stage: string, versionKind: 'rig' | 'post',
  requested: string | undefined, readers: NumberedSelector,
): JsonObject {
  const kind = versionKind === 'rig' ? 'rig' : 'direction';
  const versions = asArray(project.versions);
  const { history, signed } = readers;
  const candidates = versions.filter((v): v is JsonObject => isObject(v) && v.kind === versionKind
    && acceptedReviewVerdict(v, stage) >= 0 && !history.has(v.n as number)
    && !signed.some(s => isObject(s.record.target) && s.record.target.version === v.n));
  const fail = (reason: string): never => refuse('SIGNOFF_TARGET_STALE', `signoffs[${asArray(project.signoffs).length}].target: ${reason}; candidates [${candidates.map(v => String(v.n)).join(', ')}]; numbered ${stage} targets are read-only and current.${kind} is absent, so no signable ${stage} target resolves`);
  let version: JsonObject;
  if (requested === undefined) {
    if (candidates.length !== 1) fail('exactly one unsigned accepted candidate is required');
    version = candidates[0]!;
    if (!validVersion(version.n)) fail('target version missing or malformed');
    if (versions.filter(entry => isObject(entry) && entry.n === version.n).length !== 1) fail('target version does not exist uniquely');
  } else {
    const matches = versions.filter((v): v is JsonObject => isObject(v) && v.n === Number(requested));
    if (!/^[1-9][0-9]*$/.test(requested) || !validVersion(Number(requested)) || matches.length !== 1 || matches[0]?.kind !== versionKind) fail('requested version does not exist uniquely with this stage kind');
    version = matches[0]!;
  }
  const draftProblem = readers.assembleOnlyVersionFinding(dir, project, version, 'project.json.signoffs.target');
  if (draftProblem) refuse(draftProblem.code, draftProblem.message);
  if (history.has(version.n as number)) fail('rig version is history since a reopen or amendment of rig-review or an earlier stage');
  const verdictIndex = acceptedReviewVerdict(version, stage);
  if (verdictIndex < 0) fail('version has no accepted verdict');
  let target: JsonObject;
  try { target = targetFor(readers.directionBinding, dir, project, stage, version, versions.indexOf(version), verdictIndex); }
  catch (error) { return fail(error instanceof Error ? error.message : String(error)); }
  if (stage === 'rig-review' && version.pre_interview !== true) {
    // Ledger reads need every version, including verdicts retained as history.
    const ctx = { dir, project: { ...project, versions: versions.map(v => v === version ? { ...version, pre_interview: false } : v) }, refusals: [] as Finding[], warnings: [] as Finding[] };
    readers.checkPackage(ctx);
    const targetPath = `versions[v${String(version.n)}]`;
    const onTarget = (f: Finding): boolean => f.path === targetPath || f.path.startsWith(`${targetPath}.`);
    const refusals = ctx.refusals.filter(onTarget);
    const mask = refusals.find(f => f.code.startsWith('FIGURE_MASK_')
      || f.code === 'RIG_VERSION_AT_INVALID');
    if (mask) refuse(mask.code, mask.message);
    if (refusals.length || ctx.warnings.some(w => onTarget(w) && w.code === 'REVIEW_PACKAGE_MISSING')) fail('review package is missing or differs from its recorded binding');
  }
  // The writer validates the actual dated signature after attaching its immutable receipt.
  return target;
}
