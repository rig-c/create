import { CURRENT_DIRECTION_PATH } from './current-direction.ts';
import { currentShapeFindings, sha256 } from './current.ts';
import { DirectionError, directionPath, validateDirectionIdentity } from './direction.ts';
import { sorted } from './step-hash.ts';
import { createHash } from 'node:crypto';
import { lstatSync, readFileSync, readdirSync, realpathSync } from './check-reads.ts';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { isDeepStrictEqual as equal } from 'node:util';
import { draftRigRequired, isAssembleOnlyDraft } from './draft-layout.ts';
import { asArray, isObject, type Finding } from './check.ts';
import type { Json, JsonObject } from './templates.ts';

export const CORRECTIONS_SPEC = 'rig-create/corrections@1';
export const CORRECTION_SPEC = 'rig-create/correction@1';
export const DESCRIBED_DIRECTION_SINCE = '2026-11-06T00:00:00Z';
export const CORRECTION_STAGES = ['parts-review', 'rig-review', 'direction-review'];
// @rig-c/parts 2.16.0, src/check.ts:3094 (CheckStatus), read from the installed producer.
export const PRODUCER_CHECK_STATUSES = new Set(['PASS', 'FAIL', 'SKIP', 'WARN', 'CLEAR', 'REPORTED', 'UNCLASSIFIED']);
export const partNamePattern = /^[A-Za-z0-9_][A-Za-z0-9_.-]*$/;

/** Count retained PASS statuses only; preserve every other named status and the producer line. */
export function correctionCheckCoverage(summary: JsonObject): string {
  const bars = Object.entries(summary.bars as JsonObject);
  const measured = bars.filter(([, status]) => status === 'PASS').length;
  const unmeasured = bars.filter(([, status]) => status !== 'PASS').map(([name, status]) => `${name}=${String(status)}`);
  return `${measured} PASS bar(s) in the summary map; not measured: ${unmeasured.join(', ') || 'none'}; producer: ${String(summary.line)}`;
}

export const correctionHash = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');
export const hex = (v: unknown): v is string => typeof v === 'string' && /^[a-f0-9]{64}$/.test(v);
export const text = (v: unknown): v is string => typeof v === 'string' && v.trim().length > 0;
export const id = (v: unknown): v is string => typeof v === 'string' && /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(v);
export const date = (v: unknown): number => typeof v === 'string' && /^\d{4}-\d\d-\d\dT.*(?:Z|[+-]\d\d:\d\d)$/.test(v) ? Date.parse(v) : NaN;
export const closed = (v: JsonObject, required: string[], optional: string[] = []): boolean => required.every(k => k in v) && Object.keys(v).every(k => required.includes(k) || optional.includes(k));
export class CorrectionError extends Error {
  constructor(readonly code: string, why: string) { super(why); }
}
export function fail(code: string, why: string): never { throw new CorrectionError(code, why); }
export function correctionFinding(code: string, path: string, why: string): Finding {
  return { code, path, message: `${path}: ${why}; retain the original correction evidence, resolve its named source/outcome, or record a human amendment at its review stage before recording again` };
}
export function isLegacyCorrectionIdentity(value: unknown): boolean {
  if (typeof value !== 'object' || value === null || Array.isArray(value) || !('kind' in value)) return false;
  return value.kind === 'draft' || value.kind === 'rig' || value.kind === 'post';
}
/** Every ancestor must be a real directory, including under an otherwise contained symlink. */
export function correctionBytes(dir: string, path: string): Buffer {
  try {
    if (isAbsolute(path) || path.includes('\\') || path.split('/').some(p => !p || p === '.' || p === '..') || ['node_modules', '.git', 'scratch'].includes(path.split('/')[0] as string)) throw Error('expected literal retained project-relative file');
    let current = realpathSync(dir);
    for (const [i, part] of path.split('/').entries()) {
      current = join(current, part);
      const info = lstatSync(current);
      if (info.isSymbolicLink() || (i === path.split('/').length - 1 ? !info.isFile() : !info.isDirectory())) throw Error('nonregular file or symlink');
    }
    const rel = relative(realpathSync(dir), realpathSync(current));
    if (rel.startsWith(`..${sep}`) || rel === '..' || isAbsolute(rel)) throw Error('outside project');
    return readFileSync(current);
  } catch (e) { return fail('CORRECTION_FILE', `${path}: ${e instanceof Error ? e.message : String(e)}`); }
}
export function correctionBinding(dir: string, path: string): JsonObject { return { path, sha256: correctionHash(correctionBytes(dir, path)) }; }
export function correctionFile(dir: string, binding: Json | undefined): Buffer {
  if (!isObject(binding) || !closed(binding, ['path', 'sha256']) || !text(binding.path) || !hex(binding.sha256)) fail('CORRECTION_MALFORMED', 'expected file {path,sha256}');
  const bytes = correctionBytes(dir, binding.path);
  if (correctionHash(bytes) !== binding.sha256) fail('CORRECTION_HASH', `${binding.path}: bytes differ from sha256`);
  return bytes;
}
export function correctionJson(bytes: Buffer): JsonObject {
  try { const v: Json = JSON.parse(bytes.toString('utf8')); if (!isObject(v)) throw Error('expected object'); return v; }
  catch (e) { return fail('CORRECTION_FILE', `invalid retained JSON: ${e instanceof Error ? e.message : String(e)}`); }
}

/** Grammar only. Pointer resolution, JSON Patch replay, route computation and producer measurements are forbidden. */
export function validateCorrectionPatch(v: JsonObject): void {
  const bad = (why: string): never => fail('CORRECTION_PATCH_INVALID', why);
  if (!closed(v, ['schema', 'config_sha256', 'ops', 'producer', 'op']) || v.schema !== 'rig-review-config-patch/1' || !hex(v.config_sha256)) bad('expected exact config-patch/1 fields');
  const producer = v.producer;
  const command = v.op;
  if (!isObject(producer) || !closed(producer, ['name', 'version']) || !text(producer.name) || !text(producer.version)) bad('producer requires name/version');
  if (!isObject(command) || !closed(command, ['cmd', 'args']) || !['rig', 'remesh'].includes(String(command.cmd)) || !Array.isArray(command.args) || command.args.some(a => typeof a !== 'string')) bad('invalid patch command');
  const cmd = command as JsonObject;
  const args = cmd.args as string[];
  const allowed: Record<string, string[]> = { '--idle-keys': ['ctl', 'direct'], '--page-edges': ['pot', 'free'], '--pack-shape': ['rect', 'polygon'] };
  const seen = new Set<string>();
  for (let i = 0; i < args.length; i += 2) {
    const flag = args[i] as string; const value = args[i + 1];
    if (seen.has(flag) || !value || (flag === '--part' ? cmd.cmd !== 'remesh' || !/^[A-Za-z0-9_][A-Za-z0-9_.-]*$/.test(value) : !allowed[flag]?.includes(value))) bad(`invalid/duplicate non-path arg ${flag}`);
    seen.add(flag);
  }
  if (cmd.cmd === 'remesh' && !seen.has('--part')) bad('remesh needs --part');
  if (!Array.isArray(v.ops) || v.ops.length < 1 || v.ops.length > 256) bad('ops must hold 1–256 entries');
  for (const raw of v.ops as Json[]) {
    if (!isObject(raw) || !['add', 'replace', 'remove'].includes(String(raw.op)) || !closed(raw, raw.op === 'remove' ? ['op', 'path'] : ['op', 'path', 'value'], ['name']) || !text(raw.path) || !raw.path.startsWith('/') || /~(?![01])/.test(raw.path) || (raw.name !== undefined && !text(raw.name))) bad('invalid patch operation/pointer');
    const op = raw as JsonObject;
    if (String(op.path).split('/').slice(1).some(s => /^\d+$/.test(s) && s.length > 1 && s.startsWith('0') || s === '-' && op.op !== 'add')) bad('invalid array index or append');
  }
}

export function versionRecord(project: JsonObject, n: Json | undefined): JsonObject {
  const matches = asArray(project.versions).filter(v => isObject(v) && v.n === n);
  if (!Number.isSafeInteger(n) || matches.length !== 1 || !isObject(matches[0])) return fail('CORRECTION_SOURCE', 'version must exist uniquely');
  return matches[0];
}
export function draftRecord(project: JsonObject, value: Json | undefined): JsonObject {
  const matches = asArray(project.drafts).filter(v => isObject(v) && v.id === value);
  if (matches.length !== 1 || !isObject(matches[0])) return fail('CORRECTION_SOURCE', 'draft must exist uniquely');
  return matches[0];
}
export function bindings(v: Json | undefined): JsonObject[] { return asArray(v).filter(isObject); }
export function sameHash(a: Json | undefined, b: Json | undefined): boolean { return isObject(a) && isObject(b) && hex(a.sha256) && a.sha256 === b.sha256; }
function partsIdentity(dir: string, value: JsonObject): void {
  if (!(value.kind === 'parts' ? closed(value, ['kind', 'manifest', 'files']) : closed(value, ['manifest', 'files'])) || !isObject(value.manifest) || !String(value.manifest.path).endsWith('/parts.json') || !Array.isArray(value.files) || value.files.length === 0) fail('CORRECTION_SOURCE', 'parts identity needs manifest and complete files');
  correctionJson(correctionFile(dir, value.manifest));
  const files = bindings(value.files);
  if (files.length !== value.files.length || files.some((f, i) => !text(f.path) || (i > 0 && String(files[i - 1]?.path) >= f.path))) fail('CORRECTION_SOURCE', 'parts files must be unique and sorted');
  for (const f of files) correctionFile(dir, f);
  const root = dirname(String(value.manifest.path));
  const actual: string[] = [String(value.manifest.path)];
  const walk = (path: string): void => {
    for (const name of readdirSync(resolve(dir, path)).sort()) {
      const p = `${path}/${name}`; const info = lstatSync(resolve(dir, p));
      if (info.isSymbolicLink()) fail('CORRECTION_FILE', `${p}: symlink`);
      if (info.isDirectory()) walk(p); else { correctionBytes(dir, p); actual.push(p); }
    }
  };
  try { walk(`${root}/parts`); } catch (e) { if (e instanceof CorrectionError) throw e; fail('CORRECTION_FILE', `${root}/parts: missing/unreadable inventory`); }
  // The raster parts.json declares under painting_in_rig belongs to the inventory when the identity carries it (drafts.ts partsInventory).
  const painting = correctionJson(correctionFile(dir, value.manifest)).painting_in_rig;
  const declared = isObject(painting) && typeof painting.path === 'string' ? `${root}/${painting.path}` : null;
  if (declared !== null && files.some(f => f.path === declared)) actual.push(declared);
  if (!equal(actual.sort(), files.map(f => f.path))) fail('CORRECTION_SOURCE', 'parts manifest/tree inventory is incomplete');
  if (!files.some(f => equal(f, value.manifest))) fail('CORRECTION_SOURCE', 'manifest missing from inventory');
}
/**
 * `partImage`: a part-image correction edits one part file at parts-review, so its draft
 * identity binds the parts manifest and files with `model: null` (drafts recorded from a
 * standalone `parts rig` output bind no compiled model). A non-null model is still read
 * and must match the draft. Every other draft identity requires its retained model.
 */
export function currentDirectionIdentity(project: JsonObject, code = 'CORRECTION_SOURCE'): JsonObject {
  if (!isObject(project.current) || project.current.direction === undefined) {
    fail(code, 'current.direction: record current direction before binding a direction correction');
  }
  const node = project.current.direction;
  if (!isObject(node) || currentShapeFindings('direction', node, project).length > 0) {
    fail(code, 'current.direction: current direction record is malformed');
  }
  const expectedPath = isObject(node.adopted) && typeof node.adopted.version === 'number'
    ? directionPath(node.adopted.version)
    : CURRENT_DIRECTION_PATH;
  const matches = bindings(node.built_from).filter(entry => entry.path === expectedPath && hex(entry.sha256));
  if (matches.length !== 1) fail(code, `current.direction.built_from: expected one ${expectedPath} binding`);
  return {
    kind: 'current.direction',
    at: String(node.at),
    record_sha256: sha256(JSON.stringify(sorted(node))),
    direction: { path: expectedPath, sha256: String(matches[0]!.sha256) },
  };
}
export function validateCurrentDirectionIdentity(project: JsonObject, value: JsonObject, anchorAt?: number): JsonObject {
  if (!closed(value, ['kind', 'at', 'record_sha256', 'direction'])
    || value.kind !== 'current.direction'
    || typeof value.at !== 'string' || !Number.isFinite(Date.parse(value.at)) || new Date(value.at).toISOString() !== value.at
    || !hex(value.record_sha256)
    || !isObject(value.direction) || !closed(value.direction, ['path', 'sha256']) || !hex(value.direction.sha256)
    || (value.direction.path !== CURRENT_DIRECTION_PATH && !/^evidence\/direction\/v[1-9][0-9]*\.json$/.test(String(value.direction.path)))) {
    fail('DIRECTION_CORRECTION_OUTCOME', 'expected exact bound current.direction identity');
  }
  const live = currentDirectionIdentity(project, 'CORRECTION_SOURCE');
  if (Date.parse(value.at) > Date.parse(String(live.at))) fail('DIRECTION_CORRECTION_OUTCOME', 'expected exact bound current.direction identity');
  const sameEpoch = anchorAt !== undefined && Number.isFinite(anchorAt)
    && (Date.parse(String(live.at)) < anchorAt || (value.at === live.at && equal(value.direction, live.direction)));
  if ((live.record_sha256 === value.record_sha256 || sameEpoch) && !equal(value, live)) {
    fail('DIRECTION_CORRECTION_OUTCOME', 'expected exact bound current.direction identity');
  }
  return value;
}
export function validateCorrectionIdentity(dir: string, project: JsonObject, value: Json | undefined, stage: string, direction = false, partImage = false, draftMesh = false, anchorAt?: number): JsonObject {
  if (direction) {
    if (stage !== "direction-review" || !isObject(value)) fail("DIRECTION_CORRECTION_OUTCOME", "direction identity requires post or current.direction at direction-review");
    if (value.kind === 'current.direction') return validateCurrentDirectionIdentity(project, value, anchorAt);
    try { validateDirectionIdentity(dir, project, value); } catch (e) { if (e instanceof DirectionError) fail(e.code,e.message); throw e; }
    return value;
  }
  if (!isObject(value)) return fail('CORRECTION_SOURCE', 'missing source/outcome identity');
  if (value.kind === 'parts') {
    if (stage !== 'parts-review') fail('CORRECTION_SOURCE', 'parts identity belongs to parts-review');
    partsIdentity(dir, value); return value;
  }
  if (value.kind === 'draft') {
    if (stage !== (draftMesh ? 'rig-review' : 'parts-review') || !closed(value, ['kind', 'id', 'config', 'parts', 'model'])) fail('CORRECTION_SOURCE', 'draft identity must match its parts or mesh review stage');
    const draft = draftRecord(project, value.id);
    if (!sameHash(value.config, draft.config) || !isObject(value.parts) || !isObject(draft.parts)) fail('CORRECTION_SOURCE', 'draft config/parts do not match inventory');
    const modelless = partImage && value.model === null;
    if (!modelless && isAssembleOnlyDraft(draft)) {
      const finding = draftRigRequired(`drafts[${String(draft.id)}]`, draft.id);
      fail(finding.code, finding.message);
    }
    correctionJson(correctionFile(dir, value.config)); if (!modelless) correctionFile(dir, value.model);
    partsIdentity(dir, value.parts);
    const wanted = bindings(draft.parts.files).map(f => f.sha256).sort();
    if (!equal(bindings(value.parts.files).map(f => f.sha256).sort(), wanted) || !modelless && !bindings(draft.files).some(f => sameHash(f, value.model) && String(f.path).endsWith('/skeleton.model.json'))) fail('CORRECTION_SOURCE', 'draft parts/model hashes differ from inventory');
    return value;
  }
  if (!['rig', 'post'].includes(String(value.kind)) || !closed(value, ['kind', 'n', 'config', 'model'])) fail('CORRECTION_SOURCE', 'unknown version identity');
  const version = versionRecord(project, value.n);
  if (version.kind !== value.kind || (value.kind === 'rig' ? stage !== 'rig-review' : stage !== 'direction-review')) fail('CORRECTION_SOURCE', 'review stage and version kind differ');
  if (!isObject(version.provenance) || !sameHash(value.config, version.provenance.config)) fail('CORRECTION_SOURCE', 'config differs from version provenance');
  correctionJson(correctionFile(dir, value.config)); correctionFile(dir, value.model);
  if (value.kind === 'post') {
    if (!bindings(version.outputs).some(f => sameHash(f, value.model) && isObject(value.model) && f.path === value.model.path)) fail('CORRECTION_SOURCE', 'post model must name a declared retained output');
  } else {
    const pkg = version.review_package;
    if (!isObject(pkg) || !sameHash(pkg.config, value.config) || !bindings(pkg.files).some(f => f.path === 'out/check/build/skeleton.model.json' && sameHash(f, value.model))) fail('CORRECTION_SOURCE', 'rig identity differs from review package');
  }
  return value;
}
