import { isDeepStrictEqual as equal } from 'node:util';
import type { Json, JsonObject } from './templates.ts';
import { isObject, CORRECTION_SPEC, hex, text, date, closed, fail, correctionFile, correctionJson, validateCorrectionPatch } from './corrections-evidence.ts';

export function validateAppliedReport(applied: JsonObject): void {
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
      if (!isObject(d) || !closed(d,['file','count','paths']) || typeof d.file !== 'string' || !['rig.json','motion.json','sets.json','mesh_report.json'].includes(d.file) || names.has(d.file) || !Number.isSafeInteger(d.count) || Number(d.count)<0 || !Array.isArray(d.paths) || d.paths.length>200 || d.paths.some(p=>typeof p!=='string')) fail('CORRECTION_APPLIED_INVALID','malformed retained document diff');
      names.add(d.file);
    }
  }
  if (applied.environment !== undefined && (!isObject(applied.environment) || !closed(applied.environment,['sha256','steps']) || !hex(applied.environment.sha256) || !Number.isSafeInteger(applied.environment.steps) || Number(applied.environment.steps)<1)) fail('CORRECTION_APPLIED_INVALID','malformed retained environment');
  validateCorrectionPatch(applied.patch);
  if (!isObject(applied.patch.producer) || applied.patch.config_sha256 !== applied.configHash || applied.producer.package !== applied.patch.producer.name || applied.producer.version !== applied.patch.producer.version) fail('CORRECTION_APPLIED_INVALID', 'patch/config/producer mismatch');
  if (applied.op !== undefined && (typeof applied.op !== 'string' || !['rig', 'retune', 'remesh', 'cloth', 'build'].includes(applied.op))) fail('CORRECTION_APPLIED_INVALID', 'unknown executed operation');
  const command = applied.patch.op as JsonObject;
  if (command.cmd === 'remesh' && applied.op !== undefined && applied.op !== 'remesh' || command.cmd === 'rig' && applied.op === 'remesh') fail('CORRECTION_APPLIED_INVALID','requested and executed operations disagree');
  if (applied.op === 'cloth' && (!isObject(applied.cloth) || typeof applied.cloth.route !== 'string' || !['build','rig'].includes(applied.cloth.route) || !isObject(applied.cloth.keypoints) || !hex(applied.cloth.keypoints.sha256) || typeof applied.cloth.keypoints.path !== 'string' || !isObject(applied.cloth.written))) fail('CORRECTION_APPLIED_INVALID','cloth route needs published context');
  if ((applied.op === 'build' || isObject(applied.cloth) && applied.cloth.route === 'build') && (!isObject(applied.assembled) || !Number.isFinite(applied.assembled.wallMs) || !isObject(applied.assembled.recomposite) || !Array.isArray(applied.assembled.partsChanged) || !Array.isArray(applied.assembled.seamPairs))) fail('CORRECTION_APPLIED_INVALID','build route needs published assembled context');
  if (applied.mesh !== undefined) {
    const mesh=applied.mesh;
    if (!isObject(mesh) || typeof mesh.part!=='string' || !isObject(mesh.before) || !isObject(mesh.after) || ['before','after'].some(side=>['vertices','triangles','hull'].some(k=>!Number.isSafeInteger((mesh[side] as JsonObject)[k]) || Number((mesh[side] as JsonObject)[k])<0)) || command.cmd!=='remesh' || (command.args as string[])[(command.args as string[]).indexOf('--part')+1]!==mesh.part) fail('CORRECTION_APPLIED_INVALID','malformed or mismatched retained mesh counts');
  }
}

export function validateMeshDeltaOutcome(dir: string, record: JsonObject, art: JsonObject, now: number): JsonObject {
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
