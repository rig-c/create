/** Correction inventory reads retained producer evidence; it never applies a patch or builds a rig. */
import { type PartImageIdentity } from './edited-part-inputs.ts';
import { retainedReviewRead, reviewReadLegacy, reviewSessionSource, selectedReviewFeedback, ReviewReadError } from './review-read.ts';
import { configInputBindings, configInputsLegacy } from './config-inputs.ts';
import { CURRENT_DIRECTION_PATH } from './current-direction.ts';
import { DIRECTION_CORRECTION_SPEC, directionPatchLegacyFinding } from './direction.ts';
import { realpathSync, statSync } from './check-reads.ts';
import { isAbsolute, posix, relative, resolve, sep } from 'node:path';
import { isDeepStrictEqual as equal } from 'node:util';
import { asArray, collectItems, collectSignoffs, interpretProjectStage, isObject, loadCollection, type Ctx, type Finding } from './check.ts';
import { collectReopens, liveSignoff, reopenTime } from './reopen.ts';
import { collectAmendments } from './amend.ts';
import { RunRecordError, validateRunRecord } from './run-record.ts';
import { stageIndex } from './stages.ts';
import type { Json, JsonObject } from './templates.ts';
import { reviewConfigInputs, reviewHandoffInputs } from './review-package.ts';
import { CORRECTIONS_SPEC, CORRECTION_SPEC, DESCRIBED_DIRECTION_SINCE, CORRECTION_STAGES, PRODUCER_CHECK_STATUSES, hex, text, id, date, closed, CorrectionError, fail, correctionFinding, isLegacyCorrectionIdentity, correctionFile, correctionJson, validateCorrectionPatch, versionRecord, draftRecord, bindings, sameHash, validateCorrectionIdentity } from './corrections-identity.ts';
import { draftPartBinding, validatePartImageArtifact, partImageResolvingDraft, checkUnrecordedPartRepaints } from './corrections-images.ts';

export { CORRECTIONS_SPEC, CORRECTION_SPEC, DESCRIBED_DIRECTION_SINCE, CORRECTION_STAGES, correctionCheckCoverage, correctionHash, CorrectionError, correctionFinding, isLegacyCorrectionIdentity, correctionBytes, correctionBinding, correctionFile, correctionJson, validateCorrectionPatch, versionRecord, currentDirectionIdentity, validateCurrentDirectionIdentity, validateCorrectionIdentity } from './corrections-identity.ts';
export { draftPartBinding, validatePartImageArtifact, partImageResolvingDraft, checkUnrecordedPartRepaints } from './corrections-images.ts';
export { CORRECTION_LEGACY_VIEW_SINCE } from './correction-legacy-view.ts';

function identityTime(project: JsonObject, v: JsonObject): number {
  if (v.kind === 'current.direction') return date(v.at);
  return v.kind === 'rig' || v.kind === 'post' ? date(versionRecord(project, v.n).at) : v.kind === 'draft' ? date(draftRecord(project, v.id).at) : -Infinity;
}
function changed(a: JsonObject, b: JsonObject): boolean {
  const inventory = (v: JsonObject): Json[] => bindings(v.kind === 'draft' && isObject(v.parts) ? v.parts.files : v.files).map(f => f.sha256).sort();
  if (a.kind === 'parts' || b.kind === 'parts') return !equal(inventory(a), inventory(b));
  // A part-image draft identity binds no model (null); its parts inventory alone says whether the draft changed.
  if (a.kind === 'draft' && b.kind === 'draft') return (a.model !== null && b.model !== null && !sameHash(a.model, b.model)) || !equal(inventory(a), inventory(b));
  return !sameHash(a.model, b.model);
}
export function correctionApplied(dir: string, artifact: JsonObject): { feedback: JsonObject; item: JsonObject; applied: JsonObject } {
  const binding = artifact.feedback;
  if (!isObject(binding) || !closed(binding, ['file', 'item_id']) || !text(binding.item_id)) return fail('CORRECTION_APPLIED_INVALID', 'feedback requires file and item_id');
  let feedback: JsonObject;
  try { feedback = retainedReviewRead(dir, artifact.review_read, binding.file); }
  catch (error) { if (error instanceof ReviewReadError) return fail(error.code,error.message); throw error; }
  const matches = selectedReviewFeedback(feedback, binding.item_id as string);
  const item = matches[0];
  if (reviewSessionSource(feedback) === null || matches.length !== 1 || !isObject(item) || !text(item.summary) || !isObject(item.context) || !isObject(item.context.applied)) return fail('CORRECTION_APPLIED_INVALID', 'expected one session feedback item with context.applied');
  const applied = item.context.applied;
  if (applied.schema !== 'rig-review-applied/2' || !hex(applied.configHash) || !hex(applied.modelHash) || !hex(applied.patchSha256) || !hex(applied.buildId) || !isObject(applied.patch) || !isObject(applied.producer) || !text(applied.producer.package) || !text(applied.producer.version) || !isObject(applied.compiler) || !text(applied.compiler.package) || !text(applied.compiler.version) || !(applied.line === null || typeof applied.line === 'string') || !isObject(applied.diff)) fail('CORRECTION_APPLIED_INVALID', 'expected complete published applied/2 identity');
  if (!closed(applied, ['schema','buildId','patch','patchSha256','configHash','producer','compiler','line','check','diff','modelHash'], ['op','files','mesh','cloth','assembled','environment','stageInputHash'])) fail('CORRECTION_APPLIED_INVALID', 'unknown or missing applied/2 fields');
  if (applied.stageInputHash !== undefined && !hex(applied.stageInputHash)) fail('CORRECTION_APPLIED_INVALID', 'stageInputHash must be a 64-lowercase-hex sha256');
  if (!Number.isSafeInteger(applied.diff.count) || Number(applied.diff.count) < 0 || !Array.isArray(applied.diff.paths) || applied.diff.paths.length > 200 || applied.diff.paths.some(p => typeof p !== 'string') || applied.diff.paths.length > Number(applied.diff.count)) fail('CORRECTION_APPLIED_INVALID', 'malformed retained diff');
  const summary = applied.check;
  if (summary !== null && (!isObject(summary) || !closed(summary, ['schema','pass','exitCode','line','bars','gate'], ['source']) || summary.schema !== 'rig-review-check-summary/1' || ![true,false,null].includes(summary.pass as boolean|null) || !(summary.exitCode === null || Number.isInteger(summary.exitCode)) || typeof summary.line !== 'string' || !isObject(summary.bars) || Object.values(summary.bars).some(v => typeof v !== 'string') || typeof summary.gate !== 'boolean')) fail('CORRECTION_APPLIED_INVALID', 'malformed retained check summary');
  if (applied.files !== undefined && applied.files !== null) {
    const f = applied.files;
    if (!isObject(f) || !closed(f,['documents','images']) || !Array.isArray(f.documents) || !isObject(f.images) || !closed(f.images,['changed','unchanged','names']) || !Number.isSafeInteger(f.images.changed) || Number(f.images.changed)<0 || !Number.isSafeInteger(f.images.unchanged) || Number(f.images.unchanged)<0 || !Array.isArray(f.images.names) || f.images.names.length>200 || f.images.names.some(n=>typeof n!=='string')) fail('CORRECTION_APPLIED_INVALID','malformed retained files report');
    const names = new Set<string>();
    for (const d of (f as JsonObject).documents as Json[]) {
      if (!isObject(d) || !closed(d,['file','count','paths']) || !['rig.json','motion.json','sets.json','mesh_report.json'].includes(String(d.file)) || names.has(String(d.file)) || !Number.isSafeInteger(d.count) || Number(d.count)<0 || !Array.isArray(d.paths) || d.paths.length>200 || d.paths.some(p=>typeof p!=='string')) fail('CORRECTION_APPLIED_INVALID','malformed retained document diff');
      names.add(String((d as JsonObject).file));
    }
  }
  if (applied.environment !== undefined && (!isObject(applied.environment) || !closed(applied.environment,['sha256','steps']) || !hex(applied.environment.sha256) || !Number.isSafeInteger(applied.environment.steps) || Number(applied.environment.steps)<1)) fail('CORRECTION_APPLIED_INVALID','malformed retained environment');
  validateCorrectionPatch(applied.patch);
  if (!isObject(applied.patch.producer) || applied.patch.config_sha256 !== applied.configHash || applied.producer.package !== applied.patch.producer.name || applied.producer.version !== applied.patch.producer.version) fail('CORRECTION_APPLIED_INVALID', 'patch/config/producer mismatch');
  if (applied.op !== undefined && !['rig', 'retune', 'remesh', 'cloth', 'build'].includes(String(applied.op))) fail('CORRECTION_APPLIED_INVALID', 'unknown executed operation');
  const command = applied.patch.op as JsonObject;
  if (command.cmd === 'remesh' && applied.op !== undefined && applied.op !== 'remesh' || command.cmd === 'rig' && applied.op === 'remesh') fail('CORRECTION_APPLIED_INVALID','requested and executed operations disagree');
  if (applied.op === 'cloth' && (!isObject(applied.cloth) || !['build','rig'].includes(String(applied.cloth.route)) || !isObject(applied.cloth.keypoints) || !hex(applied.cloth.keypoints.sha256) || typeof applied.cloth.keypoints.path !== 'string' || !isObject(applied.cloth.written))) fail('CORRECTION_APPLIED_INVALID','cloth route needs published context');
  if ((applied.op === 'build' || isObject(applied.cloth) && applied.cloth.route === 'build') && (!isObject(applied.assembled) || typeof applied.assembled.wallMs !== 'number' || !isObject(applied.assembled.recomposite) || !Array.isArray(applied.assembled.partsChanged) || !Array.isArray(applied.assembled.seamPairs))) fail('CORRECTION_APPLIED_INVALID','build route needs published assembled context');
  if (applied.mesh !== undefined) {
    const mesh=applied.mesh;
    if (!isObject(mesh) || typeof mesh.part!=='string' || !isObject(mesh.before) || !isObject(mesh.after) || ['before','after'].some(side=>['vertices','triangles','hull'].some(k=>!Number.isSafeInteger((mesh[side] as JsonObject)[k]) || Number((mesh[side] as JsonObject)[k])<0)) || command.cmd!=='remesh' || (command.args as string[])[(command.args as string[]).indexOf('--part')+1]!==mesh.part) fail('CORRECTION_APPLIED_INVALID','malformed or mismatched retained mesh counts');
  }
  return { feedback, item, applied };
}
const outsideProject = (p: string): boolean => p === '..' || p.startsWith('../') || posix.isAbsolute(p);
/**
 * Review's input contract, @rig-c/review 2.7.0 src/manifest.ts:89-92 (`loadReview`):
 * a directory input is the package, and any other input is a manifest file whose
 * folder is the package. create reads which one a retained input was from its
 * `.json` suffix; the writer refuses an input whose kind on disk disagrees.
 */
const manifestInput = (input: string): boolean => posix.extname(input) === '.json';
/**
 * The `rig-review feedback` input as it is retained. Review runs with the project
 * as its working directory (review-read.ts `runReview`), so an absolute input inside
 * the project names the same package as its project-relative form, which survives
 * the project being moved. A draft route's input must say by its form alone whether
 * it is the package directory or its manifest file, since check reads it that way.
 */
export function feedbackPackageInput(dir: string, input: string, draft: boolean): string {
  let value = input;
  if (isAbsolute(input)) for (const root of [resolve(dir), realpathSync(dir)]) {
    const rel = relative(root, resolve(input)).split(sep).join('/');
    if (!outsideProject(rel)) { value = rel || '.'; break; }
  }
  if (draft) {
    let directory: boolean | null = null;
    try { directory = statSync(resolve(dir, value)).isDirectory(); } catch { /* Review refuses a missing input by name. */ }
    if (directory !== null && directory === manifestInput(value)) fail('CORRECTION_APPLIED_INVALID', `--feedback-file ${value} is a ${directory ? 'directory named .json' : 'manifest file without a .json suffix'}; pass the package directory, or its manifest as a .json file`);
  }
  return value;
}
/**
 * Review writes handoff paths relative to the package it opened (`../../config.json`
 * for a package at `<draft>/out/check`). The package is the retained input of the
 * `rig-review feedback <input>` read, or the folder of a manifest file opened
 * directly, read from the input's form and never from the current filesystem. Each
 * path is rebased onto it to the project-relative form create binds; one that leaves
 * the project is refused by name.
 */
function draftHandoffFiles(artifact: JsonObject, raw: Json[]): { base: string; files: JsonObject[] } {
  const input = String(((artifact.review_read as JsonObject).argv as Json[])[2]);
  if (isAbsolute(input) || input.includes('\\')) fail('CORRECTION_APPLIED_INVALID', `feedback package ${input} is not project-relative; record the correction again with --feedback-file relative to the project`);
  const base = posix.normalize(manifestInput(input) ? posix.dirname(input) : input).replace(/\/+$/, '') || '.';
  if (outsideProject(base)) fail('CORRECTION_APPLIED_INVALID', `feedback package ${input} is outside the project; read the review feedback from the package inside the project`);
  return { base, files: bindings(raw).map(f => {
    if (!text(f.path) || f.path.includes('\\') || posix.isAbsolute(f.path)) fail('CORRECTION_APPLIED_INVALID', `handoff path ${JSON.stringify(f.path)} is not a literal package-relative path`);
    const path = posix.normalize(posix.join(base, f.path));
    if (outsideProject(path)) fail('CORRECTION_APPLIED_INVALID', `handoff path ${f.path} resolves outside the project from package ${base}`);
    return { ...f, path };
  }) };
}
function validateApplied(dir: string, project: JsonObject, record: JsonObject, artifact: JsonObject, on: JsonObject, warnings: Finding[], path: string): void {
  const { feedback, item, applied } = correctionApplied(dir, artifact);
  if (record.verbatim !== item.summary || record.by !== 'user') fail('CORRECTION_APPLIED_INVALID', 'made human fields must retain summary and by:user');
  if (!isObject(on.config) || on.config.sha256 !== applied.configHash || !isObject(on.model)) fail('CORRECTION_APPLIED_INVALID', 'Apply does not bind source config/model');
  const reviewed = feedback.reviewedSource as JsonObject;
  const handoff = reviewed.handoff;
  if (!isObject(reviewed.rig) || reviewed.rig.sha256 !== on.model.sha256 || reviewed.motion !== null || !isObject(handoff) || !sameHash(handoff.config, on.config) || !Array.isArray(handoff.files) || !Array.isArray(handoff.missing) || handoff.missing.length !== 0) fail('CORRECTION_APPLIED_INVALID', 'feedback reviewed source/handoff differs');
  const requireNamed = (named: JsonObject[], files: JsonObject[], from = ''): void => {
    for (const input of named) {
      const matches = files.filter(f => f.path === input.path);
      if (matches.length && (!hex(input.sha256) || matches.length !== 1 || matches[0]!.sha256 !== input.sha256)) fail('CORRECTION_APPLIED_INVALID', `config-named input ${String(input.path)} has an altered hash`);
      if (!matches.length) {
        const reason = `config-named input ${String(input.path)} is missing from handoff${from}`;
        if (!configInputsLegacy(record.at)) fail('CORRECTION_APPLIED_INVALID', reason);
        warnings.push(correctionFinding('CORRECTION_APPLIED_INVALID', path, `${reason}; legacy input omission`));
      }
    }
  };
  if (on.kind === 'rig') {
    const version = versionRecord(project, on.n);
    const pkg = version.review_package as JsonObject;
    const packageIssue = (reason: string, at: unknown): void => {
      if (!configInputsLegacy(at)) fail('CORRECTION_APPLIED_INVALID', reason);
      warnings.push(correctionFinding('CORRECTION_APPLIED_INVALID', path, reason));
    };
    const named = reviewConfigInputs(pkg, dir, Number(on.n), name => packageIssue(`config-named input ${name} is missing from source package`, version.at), error => packageIssue(error.message, record.at));
    const inputs = reviewHandoffInputs(pkg, dir, Number(on.n), named);
    const files: JsonObject[] = bindings(handoff.files).map(f => ({ ...f, path: posix.normalize(`out/check/${String(f.path)}`) }));
    requireNamed(named.filter(f => hex(f.sha256)), files);
    for (const input of named.filter(f => !hex(f.sha256))) if (files.some(f => f.path === input.path)) fail('CORRECTION_APPLIED_INVALID', `config-named input ${String(input.path)} has no frozen package hash`);
    const required = inputs.filter(f => !named.some(n => n.path === f.path));
    if (files.length !== handoff.files.length || !required.every(f => files.some(h => h.path === f.path && h.sha256 === f.sha256)) || !files.every(h => inputs.some(f => f.path === h.path && f.sha256 === h.sha256)) || new Set(files.map(f => f.path)).size !== files.length) fail('CORRECTION_APPLIED_INVALID', 'feedback input inventory differs from source package');
  } else if (on.kind === 'draft') {
    const draft = draftRecord(project, on.id);
    const named = configInputBindings(dir, String((draft.config as JsonObject).path), true, error => {
      if (!configInputsLegacy(record.at)) fail('CORRECTION_APPLIED_INVALID', error.message);
      warnings.push(correctionFinding('CORRECTION_APPLIED_INVALID', path, error.message));
    }).map(input => {
      // A missing directory input names its directory; its binding is the receipt that stands for it.
      const bound = bindings(draft.config_inputs).find(f => f.path === input.path || f.directory === input.path);
      if (bound && input.sha256 === null) return bound;
      return input;
    });
    for (const input of bindings(draft.config_inputs)) {
      if (!named.some(f => f.path === input.path && f.sha256 === input.sha256)) fail('CORRECTION_APPLIED_INVALID', `config-named input ${String(input.path)} differs from draft binding`);
    }
    const { base, files } = draftHandoffFiles(artifact, handoff.files);
    requireNamed(named, files, ` (handoff paths read relative to package ${base})`);
    const expected = [draft.config, ...bindings(isObject(draft.parts) ? draft.parts.files : undefined), ...bindings(draft.files), ...named];
    const required = expected.filter(x => isObject(x) && (x === draft.config || String(x.path).endsWith('/parts.json') || String(x.path).includes('/parts/') || /\/(rig|motion|mesh_report)\.json$/.test(String(x.path))));
    if (!required.every(x=>files.some(f=>sameHash(x,f))) || !files.every(f => expected.some(x => sameHash(x, f)))) fail('CORRECTION_APPLIED_INVALID', 'draft handoff contains foreign inputs');
  } else fail('CORRECTION_APPLIED_INVALID', 'config patch Apply requires rig or reviewed draft');
  const summary = applied.check;
  if (artifact.state === 'applied-and-checked') {
    if (!isObject(summary) || summary.schema !== 'rig-review-check-summary/1' || summary.pass !== true || summary.exitCode !== 0 || summary.gate !== true || !text(summary.line) || !isObject(summary.bars) || (summary.source !== undefined && !['remesh', 'retune', 'check'].includes(String(summary.source)))) fail('CORRECTION_APPLIED_INVALID', 'claimed checked Apply lacks a passing producer check summary');
    const bars = summary.bars as JsonObject;
    for (const [name, status] of Object.entries(bars)) {
      if (status === 'FAIL' || typeof status !== 'string' || !PRODUCER_CHECK_STATUSES.has(status)) fail('CORRECTION_APPLIED_INVALID', `check bar ${name} has invalid status ${String(status)}`);
    }
    if (!Object.values(bars).includes('PASS')) fail('CORRECTION_APPLIED_INVALID', `check bars ${Object.keys(bars).join(', ') || '(empty)'} contain no PASS bar`);
    // parts 2.16.0 src/check.ts:3069–3071 prints coverage's skipped names.
    // Report-only SKIPs need not appear there, so compare only names the line supplies.
    const coverage = /\b\d+ of \d+ bar\(s\) measured, \d+ skipped \(([^)]*)\)/.exec(String(summary.line));
    for (const name of coverage?.[1]?.split(', ') ?? []) {
      if (Object.hasOwn(bars, name) && bars[name] === 'PASS') fail('CORRECTION_APPLIED_INVALID', `check bar ${name} is PASS but the producer line names it skipped`);
    }
    if (!isObject(record.outcome) || !sameHash(record.outcome.model, { sha256: applied.modelHash })) fail('CORRECTION_OUTCOME', 'checked Apply outcome differs from applied.modelHash');
  }
}

export function correctionsAdopted(project: JsonObject): boolean { return isObject(project.corrections_contract) && project.corrections_contract.schema === CORRECTIONS_SPEC; }
export function correctionIsLive(project: JsonObject, r: JsonObject): boolean {
  return date(r.at) > reopenTime(collectReopens(project, []), String(r.stage));
}

export function meshDeltaKey(artifact: JsonObject): string {
  return JSON.stringify([artifact.actId, artifact.skin, artifact.slot, artifact.attachment]);
}

function validateMeshDeltaOutcome(dir: string, record: JsonObject, art: JsonObject, now: number): JsonObject {
  const invalid = (detail: string): never => fail('CORRECTION_MESH_DELTA_INVALID', detail);
  const outcome = record.outcome;
  const closure = record.closure;
  if (record.schema !== CORRECTION_SPEC || record.path !== 'made' || record.stage !== 'rig-review'
    || record.by !== 'user' && record.by !== 'delegate'
    || !closed(art, ['kind', 'actId', 'sourceHash', 'payloadSha256', 'skin', 'slot', 'attachment'])
    || !text(art.actId) || !hex(art.sourceHash) || !hex(art.payloadSha256)
    || art.skin !== 'default' || !text(art.slot) || art.slot !== art.attachment
    || !isObject(closure) || !closed(closure, ['by', 'at', 'reasoning']) || closure.by !== 'agent' || !text(closure.reasoning)
    || !Number.isFinite(date(closure.at)) || date(closure.at) < date(record.at) || date(closure.at) > now) {
    return invalid('mesh delta requires a finalized rig-review identity and a dated agent closure');
  }
  if (!isObject(outcome) || !closed(outcome, ['kind', 'revision', 'code', 'object', 'provenance', 'written'])
    || outcome.kind !== 'mesh-delta' || !text(outcome.revision) || outcome.code !== null || outcome.object !== null
    || !isObject(outcome.provenance) || !Array.isArray(outcome.written)) {
    return invalid('expected a completed Parts result, its revision, provenance, and written files');
  }
  const provenance = outcome.provenance;
  const request = provenance.request;
  if (provenance.spec !== 'rig-parts-remesh/1' || !isObject(request) || !isObject(request.edit)
    || request.act_id !== art.actId || request.act_source_hash !== art.sourceHash || request.payload_sha256 !== art.payloadSha256
    || request.part !== art.attachment || request.edit.skin !== art.skin || request.edit.slot !== art.slot || request.edit.attachment !== art.attachment
    || !Array.isArray(provenance.revision)) {
    return invalid('Parts provenance does not bind the act, payload and attachment');
  }
  const receiptPath = `${outcome.revision}/remesh.json`;
  const expected = new Map<string, { sha256: string; bytes: number }>();
  for (const row of provenance.revision) {
    if (!isObject(row) || !text(row.path) || !hex(row.sha256) || typeof row.bytes !== 'number'
      || !Number.isSafeInteger(row.bytes) || row.bytes < 0 || row.path === 'remesh.json' || expected.has(row.path)) {
      return invalid('invalid Parts revision file binding');
    }
    expected.set(row.path, { sha256: row.sha256, bytes: row.bytes });
  }
  if (!expected.has('rig.json') || !expected.has('motion.json') || outcome.written.length !== expected.size + 1) return invalid('written files must cover the Parts revision and remesh.json');
  let receipt: JsonObject | undefined;
  for (const binding of outcome.written) {
    if (!isObject(binding) || typeof binding.path !== 'string' || !binding.path.startsWith(`${outcome.revision}/`)) {
      return invalid('written file is outside the retained revision');
    }
    const bytes = correctionFile(dir, binding);
    if (binding.path === receiptPath) {
      if (receipt || !equal(correctionJson(bytes), provenance)) return invalid('retained remesh.json differs from returned Parts provenance');
      receipt = binding;
      continue;
    }
    const path = binding.path.slice(outcome.revision.length + 1);
    const row = expected.get(path);
    if (!row || row.sha256 !== binding.sha256 || row.bytes !== bytes.length) return invalid(`${binding.path}: written file differs from the Parts revision inventory`);
    expected.delete(path);
  }
  if (!receipt || expected.size) return invalid('written files omit the Parts receipt or revision files');
  return receipt;
}

/** The last applied edit per live source version is the head of its Parts revision chain. */
function meshDeltaTargets(project: JsonObject): Map<number, { record: JsonObject; revision: string; written: JsonObject[] }> {
  const targets = new Map<number, { record: JsonObject; revision: string; written: JsonObject[] }>();
  for (const record of bindings(project.corrections)) {
    if (record.verdict === 'withdrawn' || !isObject(record.artifact) || record.artifact.kind !== 'mesh-delta'
      || !isObject(record.on) || typeof record.on.n !== 'number' || !isObject(record.outcome)
      || record.outcome.kind !== 'mesh-delta' || !text(record.outcome.revision) || !correctionIsLive(project, record)) continue;
    targets.set(record.on.n, { record, revision: record.outcome.revision, written: bindings(record.outcome.written) });
  }
  return targets;
}

function meshDeltaSuccessor(project: JsonObject, n: number): JsonObject | undefined {
  return bindings(project.versions).filter(v => v.kind === 'rig' && Number(v.n) > n).sort((a, b) => Number(a.n) - Number(b.n))[0];
}

function versionUsesMeshDelta(version: JsonObject, target: { revision: string; written: JsonObject[] }): boolean {
  const files = new Map(bindings(version.outputs).map(row => [row.path, row.sha256]));
  const root = `outputs/v${String(version.n)}/out/rig/`;
  return target.written.length > 0 && target.written.every(row => typeof row.path === 'string'
    && row.path.startsWith(`${target.revision}/`) && hex(row.sha256)
    && files.get(`${root}${row.path.slice(target.revision.length + 1)}`) === row.sha256);
}

function versionBuiltMeshDelta(dir: string, version: JsonObject): boolean {
  const registration = version.registration;
  const runs = isObject(registration) ? bindings(registration.runs) : [];
  const source = runs.find(run => run.spec === 'rigc-run/1')?.source;
  if (!isObject(source) || !text(source.path) || !hex(source.sha256)) return false;
  const root = `outputs/v${String(version.n)}/out`;
  const outputs = new Map(bindings(version.outputs).map(row => [row.path, row.sha256]));
  const rig = outputs.get(`${root}/rig/rig.json`);
  const motion = outputs.get(`${root}/rig/motion.json`);
  const model = outputs.get(`${root}/check/build/skeleton.model.json`);
  if (!hex(rig) || !hex(motion) || !hex(model)) return false;
  try {
    const { spec, record } = validateRunRecord(correctionFile(dir, { path: source.path, sha256: source.sha256 }), source.path);
    const inputs = bindings(record.inputs);
    return spec === 'rigc-run/1'
      && inputs.some(row => row.role === 'rig' && row.sha256 === rig)
      && inputs.some(row => row.role === 'motion' && row.sha256 === motion)
      && bindings(record.outputs).some(row => typeof row.path === 'string' && posix.basename(row.path) === 'skeleton.model.json' && row.sha256 === model);
  } catch (error) {
    if (error instanceof CorrectionError || error instanceof RunRecordError) return false;
    throw error;
  }
}

export function pendingMeshDeltaRevision(project: JsonObject): { sourceVersion: number; revision: string } | null {
  for (const [sourceVersion, target] of meshDeltaTargets(project)) {
    const successor = meshDeltaSuccessor(project, sourceVersion);
    if (!successor || !versionUsesMeshDelta(successor, target)) return { sourceVersion, revision: target.revision };
  }
  return null;
}

export function correctionApprovalFindings(project: JsonObject, stage: string, signoff?: JsonObject): Finding[] {
  const out: Finding[] = [];
  if (!correctionsAdopted(project)) return out;
  const records = bindings(project.corrections);
  const relevant = records.filter(r => r.stage === stage && r.verdict !== 'withdrawn' && correctionIsLive(project, r) && date(r.at) >= date((project.corrections_contract as JsonObject).adopted_at));
  if (stage === 'rig-review') {
    for (const [n, target] of meshDeltaTargets(project)) {
      const successor = meshDeltaSuccessor(project, n);
      const registeredAt = successor && date(isObject(successor.registration) ? successor.registration.at : successor.at);
      if (!successor || !versionUsesMeshDelta(successor, target) || signoff && registeredAt !== undefined && registeredAt > date(signoff.at)) {
        out.push(correctionFinding('CORRECTION_PENDING', `corrections[${String(target.record.id)}]`, `register a new rig version using Parts revision ${target.revision} before approving rig-review`));
      }
    }
  }
  for (const r of relevant) {
    if (isObject(r.artifact) && r.artifact.kind === 'direction-patch') continue;
    const replacement = relevant.find(next => next.resolves === r.id && (next.outcome !== null || partImageResolvingDraft(project, next) !== null));
    if (replacement) continue;
    const path = `corrections[${String(r.id)}]`;
    if (isObject(r.artifact) && r.artifact.kind === 'mesh-delta') continue;
    if (isObject(r.artifact) && r.artifact.kind === 'part-image') {
      const resolving = partImageResolvingDraft(project, r);
      const resolvedAt = isObject(r.closure) ? date(r.closure.at) : resolving ? date(resolving.at) : Infinity;
      if (!resolving || (signoff && resolvedAt > date(signoff.at))) {
        out.push(correctionFinding('CORRECTION_PENDING', path, `resolve active correction before approving ${stage}`));
        continue;
      }
      if (stage === 'parts-review' && signoff) {
        const signedDraft = bindings(project.drafts).find(d => d.id === signoff.draft_id);
        const signedPart = signedDraft ? draftPartBinding(signedDraft, String(r.artifact.part)) : null;
        if (!signedDraft || (isObject(r.outcome) && r.outcome.id !== signoff.draft_id) || !signedPart || !isObject(r.artifact.after) || signedPart.sha256 !== r.artifact.after.sha256) {
          out.push(correctionFinding('CORRECTION_OUTCOME', path, 'approved draft does not bind the repainted part image'));
        }
      }
      continue;
    }
    if (!isObject(r.outcome) || signoff && (!isObject(r.closure) || date(r.closure.at) > date(signoff.at))) { out.push(correctionFinding('CORRECTION_PENDING', path, `resolve active correction before approving ${stage}`)); continue; }
    if (stage === 'parts-review' && signoff) {
      const outcome = r.outcome;
      if (outcome.kind === 'draft' && outcome.id !== signoff.draft_id) out.push(correctionFinding('CORRECTION_OUTCOME', path, 'approved draft is not the corrected draft'));
      else if (outcome.kind === 'parts') {
        const draft = bindings(project.drafts).find(d => d.id === signoff.draft_id);
        if (!draft || !isObject(draft.parts) || !equal(bindings(draft.parts.files).map(f => f.sha256).sort(), bindings(outcome.files).map(f => f.sha256).sort())) out.push(correctionFinding('CORRECTION_OUTCOME', path, 'approved draft does not use corrected parts'));
      }
    }
    if (stage === 'direction-review' && signoff && isObject(signoff.target) && signoff.target.subject === 'current.direction'
      && isObject(r.on) && r.on.kind === 'current.direction' && signoff.target.record_sha256 === r.on.record_sha256) {
      out.push(correctionFinding('CORRECTION_OUTCOME', path, 'approved current.direction is the uncorrected source'));
    }
  }
  return out;
}

/** Stamped by this release's correction record writer; earlier releases did not apply the retired-view rule. */
export const CORRECTION_VIEW_STAMP = 'legacy_view_checked';

function checkPendingLegacyView(record: JsonObject, on: JsonObject, path: string, warnings: Finding[]): void {
  if (!isLegacyCorrectionIdentity(on)) return;
  const view = String(on.kind);
  if (record[CORRECTION_VIEW_STAMP] === true) {
    fail('CORRECTION_LEGACY_VIEW_READ_ONLY', `${view} is a retired correction view for new captures. Use the current output workflow and preserve the original request`);
  }
  const remedy = view === 'post' && record.schema === DIRECTION_CORRECTION_SPEC && record.path === 'described'
    ? `write the requested revision with rig-create direction write --file <intent.json>, record the compose output with rig-create record direction --from <compose-out> --direction ${CURRENT_DIRECTION_PATH}, then run rig-create correction resolve ${String(record.id)} --by agent --reasoning-file <file>`
    : `run rig-create next to continue on current outputs, carry forward the exact request, and use a supported correction response or relay an actual owner amendment at ${String(record.stage)}`;
  const evidence = record.verbatim === null ? 'its evidence' : "its evidence and owner's words";
  warnings.push({ code: 'CORRECTION_LEGACY_PENDING', path,
    message: `${path}: correction ${String(record.id)} was captured by an earlier release and remains open on a retired ${view} view; it stays readable. Preserve ${evidence} and ${remedy}.` });
}

export function checkCorrections(
  ctx: Pick<Ctx, 'dir' | 'project' | 'refusals' | 'warnings'> & Partial<Pick<Ctx, 'items'>>,
  now: number,
  partImages?: PartImageIdentity[],
): void {
  const { dir, project, refusals, warnings } = ctx;
  const contract = project.corrections_contract;
  const validContract = isObject(contract) && closed(contract, ['schema', 'adopted_at']) && contract.schema === CORRECTIONS_SPEC
    && Number.isFinite(date(contract.adopted_at)) && date(contract.adopted_at) <= now;
  if (contract === undefined) warnings.push(correctionFinding('CORRECTION_PATH_LEGACY', 'corrections_contract', 'correction paths are not adopted; adopt explicitly without rewriting history'));
  else if (!validContract) refusals.push(correctionFinding('CORRECTION_CONTRACT_INVALID', 'corrections_contract', 'invalid explicit adoption'));
  if (project.corrections === undefined) { if (contract !== undefined) refusals.push(correctionFinding('CORRECTION_MALFORMED', 'corrections', 'adopted contract needs an explicit list')); return; }
  if (!Array.isArray(project.corrections)) { refusals.push(correctionFinding('CORRECTION_MALFORMED', 'corrections', 'expected list')); return; }
  if (!correctionsAdopted(project) && project.corrections.length) refusals.push(correctionFinding('CORRECTION_CONTRACT_INVALID', 'corrections_contract', 'records require explicit adoption'));
  const seen = new Map<string, JsonObject>();
  const meshKeys = new Set<string>();
  const meshReceipts = new Map<number | string, JsonObject>();
  for (const [index, raw] of project.corrections.entries()) {
    const path = `corrections[${index}]`;
    if (isObject(raw) && isObject(raw.artifact) && raw.artifact.kind === 'direction-patch') {
      if (typeof raw.id === 'string') seen.set(raw.id, raw);
      warnings.push(directionPatchLegacyFinding(`${path}.artifact.patch`));
      continue;
    }
    try {
      const partImage = isObject(raw) && isObject(raw.artifact) && raw.artifact.kind === 'part-image';
      const meshDelta = isObject(raw) && isObject(raw.artifact) && raw.artifact.kind === 'mesh-delta';
      if (!isObject(raw) || !closed(raw, ['schema', 'id', 'path', 'by', 'at', 'verbatim', 'stage', 'on', 'artifact', 'outcome', 'resolves'], ['source', 'closure', 'verdict', CORRECTION_VIEW_STAMP]) || ![CORRECTION_SPEC,DIRECTION_CORRECTION_SPEC].includes(String(raw.schema)) || !id(raw.id) || seen.has(raw.id) || !['described', 'made'].includes(String(raw.path)) || (partImage ? raw.by !== 'agent' || raw.verbatim !== null : !text(raw.by) || raw.by.toLowerCase() === 'agent' || !(text(raw.verbatim) || meshDelta && raw.verbatim === null)) || !Number.isFinite(date(raw.at)) || date(raw.at) > now || !CORRECTION_STAGES.includes(String(raw.stage)) || (raw.source !== undefined && typeof raw.source !== 'string') || (raw.verdict !== undefined && raw.verdict !== 'withdrawn') || (raw[CORRECTION_VIEW_STAMP] !== undefined && raw[CORRECTION_VIEW_STAMP] !== true)) fail('CORRECTION_MALFORMED', 'invalid common fields, duplicate id or human timestamp');
      const record = raw as JsonObject;
      if (record.resolves !== null) {
        const prior = seen.get(String(record.resolves));
        if (!prior || prior.stage !== record.stage || date(prior.at) >= date(record.at)) fail('CORRECTION_MALFORMED', 'replacement must name an earlier same-stage record');
      }
      seen.set(String(record.id), record);
      const direction = record.schema === DIRECTION_CORRECTION_SPEC;
      const currentDirection = isObject(record.on) && record.on.kind === 'current.direction';
      const describedDirection = record.path === 'described' && record.stage === 'direction-review' && isObject(record.on) && (record.on.kind === 'post' || currentDirection);
      if (direction && (!describedDirection || partImage)) fail('CORRECTION_MALFORMED', 'correction@2 requires a direction description');
      if (!direction && currentDirection) fail('CORRECTION_MALFORMED', 'current.direction binding requires correction@2');
      if (!direction && describedDirection) {
        const version = versionRecord(project, (record.on as JsonObject).n);
        if (isObject(version.provenance) && isObject(version.provenance.direction)) {
          if (date(record.at) >= Date.parse(DESCRIBED_DIRECTION_SINCE)) fail('DESCRIBED_DIRECTION_REQUIRED', 'authored direction description requires correction@2 and exact direction identity');
          warnings.push(correctionFinding('DESCRIBED_DIRECTION_LEGACY', path, 'historical description lacks the exact direction identity; preserve it and capture a new correction@2 request'));
        }
      }
      const on = validateCorrectionIdentity(dir, project, record.on, String(record.stage), direction, partImage,
        meshDelta && isObject(record.on) && record.on.kind === 'draft', date(record.at));
      if (identityTime(project, on) > date(record.at)) fail('CORRECTION_SOURCE', 'correction predates its source');
      if (record.resolves !== null && (on.kind === 'rig' || on.kind === 'post') && bindings(project.versions).some(v => v.kind === on.kind && Number(v.n) > Number(on.n) && date(v.at) <= date(record.at))) fail('CORRECTION_SOURCE', 'correction must name the latest reviewed version at capture');
      const artifact = record.artifact;
      if (!isObject(artifact)) fail('CORRECTION_MALFORMED', 'missing artifact');
      const art = artifact as JsonObject;
      if (meshDelta) {
        const receipt = validateMeshDeltaOutcome(dir, record, art, now);
        const key = meshDeltaKey(art);
        if (meshKeys.has(key)) fail('CORRECTION_MESH_DELTA_INVALID', 'act and attachment already have a completed mesh delta');
        const sourceVersion = on.kind === 'draft' ? String(on.id) : Number(on.n);
        const previous = meshReceipts.get(sourceVersion);
        if (previous) {
          const outcome = record.outcome as JsonObject;
          const provenance = outcome.provenance as JsonObject;
          const input = provenance.input;
          const parent = isObject(input) && bindings(input.provenance).find(row => row.source === 'remesh.json' && row.sha256 === previous.sha256);
          if (!parent || !bindings(outcome.written).some(row => row.path === `${String(outcome.revision)}/${String(parent.path)}` && sameHash(row, previous))) {
            fail('CORRECTION_MESH_DELTA_INVALID', 'Parts revision does not carry the previous applied mesh delta');
          }
        }
        meshKeys.add(key);
        meshReceipts.set(sourceVersion, receipt);
        continue;
      }
      const apiArtifact = record.path === 'made' && !direction && !partImage;
      const legacyRead = apiArtifact && art.review_read === undefined && reviewReadLegacy(record.at);
      if (legacyRead) warnings.push(correctionFinding('REVIEW_READ_LEGACY', path, 'historical correction has no CLI response receipt; preserve history and capture new results through Review feedback'));
      if (legacyRead) {
        if(record.by !== 'user') fail('CORRECTION_MALFORMED','made requires by:user');
        if(art.kind === 'unsupported') {
          if(!closed(art,['kind','operation','reason','files','producer_schema']) || !['mesh-delta','retarget','keyed-animation','other'].includes(String(art.operation)) || !text(art.reason) || !text(art.producer_schema) || !Array.isArray(art.files) || !art.files.length) fail('CORRECTION_MALFORMED','invalid historical unsupported artifact');
          if(record.outcome !== null) fail('CORRECTION_UNSUPPORTED_OUTCOME','unsupported operations cannot claim completion');
        } else if(art.kind !== 'config-patch' || !closed(art,['kind','state','feedback'],['patch']) || !['preview/pending','applied-and-checked'].includes(String(art.state)) || on.kind === 'post' || on.kind === 'parts' || record.outcome !== null && art.state !== 'applied-and-checked') fail('CORRECTION_MALFORMED','invalid historical config patch artifact');
      }
      if (apiArtifact && !legacyRead) {
        try { retainedReviewRead(dir,art.review_read,art.kind === 'unsupported' ? asArray(art.files)[0] : isObject(art.feedback) ? art.feedback.file : undefined); }
        catch(error) { if(error instanceof ReviewReadError) fail(error.code,error.message); throw error; }
      }
      if (record.path === 'described') {
        if (!closed(art, ['kind']) || art.kind !== 'description') fail('CORRECTION_MALFORMED', 'described artifact is description');
      } else if (partImage) {
        if (record.path !== 'made') fail('CORRECTION_MALFORMED', 'part-image requires made path');
        validatePartImageArtifact(dir, project, record, art, on);
        if (correctionsAdopted(project)) {
          const after = art.after as JsonObject;
          partImages?.push({ name: String(art.part), path: String(after.path), sha256: String(after.sha256) });
        }
      } else if (!legacyRead) {
        if (record.by !== 'user') fail('CORRECTION_MALFORMED', 'made requires by:user');
        if (art.kind === 'unsupported') {
          if (!closed(art, ['kind', 'operation', 'reason', 'files', 'producer_schema'], ['review_read']) || !['mesh-delta', 'retarget', 'keyed-animation', 'other'].includes(String(art.operation)) || !text(art.reason) || !text(art.producer_schema) || !Array.isArray(art.files) || art.files.length!==1) fail('CORRECTION_MALFORMED', 'invalid unsupported artifact');
          if (record.outcome !== null) fail('CORRECTION_UNSUPPORTED_OUTCOME', 'unsupported operations cannot claim completion');
        } else {
          if (art.kind !== 'config-patch' || !closed(art, ['kind', 'state', 'feedback','review_read']) || !['preview/pending', 'applied-and-checked'].includes(String(art.state)) || on.kind === 'post' || on.kind === 'parts') fail('CORRECTION_MALFORMED', 'config patch needs rig/draft and known state');
          if (art.feedback !== null) {
            try { validateApplied(dir, project, record, art, on, warnings, path); }
            catch (error) { if (error instanceof CorrectionError) throw error; fail('CORRECTION_APPLIED_INVALID', `config-named inputs unreadable: ${error instanceof Error ? error.message : String(error)}`); }
          }
          else fail('CORRECTION_APPLIED_INVALID', 'missing preview patch or checked session');
          if (record.outcome !== null && art.state !== 'applied-and-checked') fail('CORRECTION_APPLIED_INVALID', 'pending preview cannot claim completed outcome');
        }
      }
      if (record.outcome !== null) {
        const closure = record.closure;
        let outcome: JsonObject;
        try { outcome = validateCorrectionIdentity(dir, project, record.outcome, String(record.stage), direction, partImage, false, isObject(closure) ? date(closure.at) : undefined); } catch (e) { if (e instanceof CorrectionError && e.code === 'CORRECTION_SOURCE') fail('CORRECTION_OUTCOME', e.message); throw e; }
        const directionChanged = on.kind === 'post' && outcome.kind === 'post'
          ? (record.path === 'described' || sameHash(on.model, outcome.model)) && !sameHash(on.direction, outcome.direction) && Number(outcome.n) > Number(on.n)
          : on.kind === 'current.direction' && outcome.kind === 'current.direction'
            ? on.record_sha256 !== outcome.record_sha256 && !sameHash(on.direction, outcome.direction)
            : on.kind === 'post' && outcome.kind === 'current.direction'
              ? !sameHash(on.direction, outcome.direction)
              : false;
        if (!isObject(closure) || !closed(closure, ['by', 'at', 'reasoning']) || closure.by !== 'agent' || !text(closure.reasoning) || !Number.isFinite(date(closure.at)) || date(closure.at) < date(record.at) || date(closure.at) > now || outcome.kind !== 'parts' && identityTime(project, outcome) < date(record.at) || identityTime(project, outcome) > date(closure.at) || !(direction ? directionChanged : changed(on, outcome)) || equal(on, outcome) || !direction && (on.kind === 'rig' || on.kind === 'post') && (outcome.kind !== on.kind || Number(outcome.n) <= Number(on.n)) || on.kind === 'draft' && outcome.kind === 'draft' && on.id === outcome.id) fail('CORRECTION_OUTCOME', 'outcome must be distinct/later/changed with one labelled agent closure');
        if (partImage && (outcome.kind !== 'draft' || !partImageResolvingDraft(project, record))) {
          fail('CORRECTION_OUTCOME', 'part-image outcome must be a later draft whose bound part file equals after');
        }
        if (record.path === 'made' && !legacyRead && on.kind === 'rig' && outcome.kind === 'rig') {
          const target = versionRecord(project, outcome.n); const { applied } = correctionApplied(dir, art);
          const origin = target.review_origin;
          if (!isObject(origin) || origin.source_version !== on.n || !equal(origin.applied, applied) || !isObject(art.feedback) || !equal(origin.feedback, art.feedback.file) || origin.feedback_id !== art.feedback.item_id) fail('CORRECTION_OUTCOME', 'result version must preserve the same review_origin');
        }
      } else if (record.closure !== undefined) fail('CORRECTION_MALFORMED', 'open record cannot carry closure');
      // Complete stored rows keep normal validation. The writer dates a new closure or first receipt.
      // checkUnrecordedPartRepaints still checks the use of withdrawn after bytes.
      if (record.outcome !== null || record.verdict === 'withdrawn' || !correctionIsLive(project, record)) continue;
      const replacement = bindings(project.corrections).some(r => r.resolves === record.id && r.verdict !== 'withdrawn' && (r.outcome !== null || partImageResolvingDraft(project, r) !== null) && correctionIsLive(project, r));
      if (replacement) continue;
      if (partImage) {
        if (partImageResolvingDraft(project, record)) continue;
        const laterDraftExists = bindings(project.drafts).some(d => d.id !== art.draft && Number.isFinite(date(d.at)) && date(d.at) >= date(record.at));
        if (laterDraftExists) refusals.push(correctionFinding('CORRECTION_PENDING', path, 'open part-image correction has no resolving draft binding its after bytes'));
        else warnings.push(correctionFinding('CORRECTION_OPEN', path, 'part-image correction awaits its resolving draft'));
      } else {
        warnings.push(correctionFinding(art.kind === 'unsupported' ? 'CORRECTION_UNSUPPORTED' : 'CORRECTION_OPEN', path, art.kind === 'unsupported' ? 'operation has no checked adapter' : 'correction awaits its outcome'));
      }
      if (validContract) checkPendingLegacyView(record, on, path, warnings);
    } catch (e) {
      if (!(e instanceof CorrectionError)) throw e;
      refusals.push(correctionFinding(e.code, path, e.message));
    }
  }
  for (const [n, target] of meshDeltaTargets(project)) {
    const successor = meshDeltaSuccessor(project, n);
    if (successor && (!versionUsesMeshDelta(successor, target) || !versionBuiltMeshDelta(dir, successor))) {
      refusals.push(correctionFinding('CORRECTION_MESH_DELTA_REVISION', `versions[v${String(successor.n)}]`, `register the next rig version from Parts revision ${target.revision} with the rigc-run/1 receipt binding its rig, motion and compiled model`));
    }
  }
  checkUnrecordedPartRepaints(dir, project, refusals, warnings);
  const reopens = collectReopens(project, []);
  for (const signoff of collectSignoffs(project, []).filter(s => s.checkpoint === null && liveSignoff(reopens, s.stage, s.at))) {
    if (!CORRECTION_STAGES.includes(signoff.stage) || !isObject(contract) || signoff.at <= date(contract.adopted_at)) continue;
    refusals.push(...correctionApprovalFindings(project, signoff.stage, signoff.record));
  }
  for (const version of bindings(project.versions)) for (const verdict of bindings(version.verdicts)) {
    if (verdict.verdict === 'accepted' && CORRECTION_STAGES.includes(String(verdict.review)) && liveSignoff(reopens, String(verdict.review), date(verdict.at)) && isObject(contract) && date(verdict.at) > date(contract.adopted_at)) refusals.push(...correctionApprovalFindings(project, String(verdict.review), verdict));
  }
  // Accepted verdicts and downstream stages also cannot use an unresolved current correction.
  const amendments = collectAmendments(project, []);
  const items = ctx.items ?? collectItems(project, { collection: loadCollection(dir, project) });
  const phase = interpretProjectStage(project, items) ?? String(project.stage);
  const phaseIndex = stageIndex(phase);
  for (const stage of CORRECTION_STAGES) {
    const accepted = bindings(project.versions).some(v => bindings(v.verdicts).some(d => d.review === stage && d.verdict === 'accepted' && date(d.at) > date(isObject(contract) ? contract.adopted_at : undefined) && liveSignoff(reopens, stage, date(d.at))));
    const awaitsReapproval = amendments.some(a => stageIndex(a.stage) <= stageIndex(stage))
      && !collectSignoffs(project, []).some(s => s.stage === stage && s.checkpoint === null && liveSignoff(reopens, stage, s.at));
    if (accepted || (phaseIndex > stageIndex(stage) && !awaitsReapproval)) {
      for (const f of correctionApprovalFindings(project, stage)) if (!refusals.some(x => x.code === f.code && x.path === f.path)) refusals.push(f);
    }
  }
}
