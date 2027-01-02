/** Read and verify retained frozen-rig/1 registrations, depth bindings, and turn rules. */
import { lstatSync, readFileSync, readdirSync } from './check-reads.ts';
import { dirname, join, posix } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { asArray, isObject, type Finding } from './check-context.ts';
import { successfulBuildReportGates } from './build-report.ts';
import { literalFile } from './choices-files.ts';
import { checkRigReport, RIG_CHECK_REPORT_FILE } from './rig-check-report.ts';
import { lockedPackage, type ToolchainKind } from './toolchain-lock.ts';
import { rigVersionDateFinding } from './rig-version-date.ts';
import { checkRegisteredRuns } from './run-record.ts';
import { rigPartsApproval } from './structure.ts';
import { type Json, type JsonObject } from './templates.ts';
import { sha, absolute, literal, isValidAdaptedTarget, bytesAt, pointerValue, setPointerValue, type NormalizedAdapterRow, parsePathAdapter, collectConfigAssetRefs, collectRequirementsAssetRefs, requirementsAssetTarget, checkPortable, replayConfigAdapter } from './rig-version-assets.ts';
import { CHECK_MODEL_PATH, depthBindingFindings, depthPlanFindings, turnExtraGroupFindings, turnMissingBodyGroupFindings } from './rig-version-depth.ts';

export { INTERVIEW_DECISION_VALUE_SINCE } from './answer-value-candidates.ts';
export { DEPTH_MAP_BINDING_SINCE, depthPlanMoves, depthPlanFindings, turnExtraGroup, turnExtraGroupMoves, turnMissingBodyGroup, registeredDepthPartsMatch } from './rig-version-depth.ts';
export { TURN_BODY_SINCE, ACCEPTED_TURN_VALUES, isAcceptedTurnValue, turnBodyFindings, turnUnknownValueFindings, assertTurnBody, checkTurnValue } from './rig-version-turn.ts';

const TOOLCHAIN_KINDS = 'npm-lock-v3 (package-lock.json) or bun-lock (bun.lock)';

function lockVersions(bytes: Buffer, found: string, declared?: ToolchainKind): { kind: ToolchainKind; versions: JsonObject } {
  const invalid = (reason: string): Error => Error(`found ${found}: ${reason}; supply ${TOOLCHAIN_KINDS}`);
  const text = bytes.toString();
  let raw: Json;
  let strictJson = false;
  try {
    raw = JSON.parse(text) as Json;
    strictJson = true;
  } catch {
    try { raw = Bun.JSONC.parse(text) as Json; }
    catch { throw invalid('unparseable lock'); }
  }
  if (!isObject(raw) || !isObject(raw.packages)) throw invalid('missing lock package entries');
  const kind = strictJson && raw.lockfileVersion === 3 ? 'npm-lock-v3'
    : (raw.lockfileVersion === 1 || raw.lockfileVersion === 2) && isObject(raw.workspaces) ? 'bun-lock'
    : undefined;
  if (!kind || (declared && kind !== declared)) throw invalid('lock format does not match a supported declaration');
  const versions: JsonObject = {};
  for (const name of ['@rig-c/parts', '@rig-c/core']) {
    const { version, integrity } = lockedPackage(raw, kind, name);
    if (typeof version !== 'string' || !version.trim()) throw invalid(`missing resolved version for ${name}`);
    if (kind === 'bun-lock'
      && (!/^\d+\.\d+\.\d+(?:-[\w.-]+)?(?:\+[\w.-]+)?$/.test(version)
        || typeof integrity !== 'string' || !/^sha(?:1|256|384|512)-[A-Za-z0-9+/]+={0,2}$/.test(integrity))) {
      throw invalid(`missing exact registry version or integrity for ${name}`);
    }
    versions[name] = version;
  }
  return { kind, versions };
}

function utcDate(raw: Json | undefined): raw is string {
  return typeof raw === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,9})?(?:Z|\+00:00)$/.test(raw)
    && rigVersionDateFinding({ kind: 'rig', at: raw }) === null
    && Number(raw.slice(11, 13)) < 24 && Number(raw.slice(14, 16)) < 60 && Number(raw.slice(17, 19)) < 60;
}

const versionDestinations = (n: number): [string, string, string] => [
  `outputs/v${n}`,
  `evidence/v${n}/registration`,
  `derived/review/v${n}`,
];

function treeBindings(dir: string, root: string): JsonObject[] {
  return readdirSync(join(dir, root)).sort().flatMap(name => {
    const path = `${root}/${name}`;
    const stat = lstatSync(join(dir, path));
    if (stat.isSymbolicLink()) throw Error(`${path}: symlinks are unsupported`);
    if (stat.isDirectory()) return treeBindings(dir, path);
    const bytes = readFileSync(literalFile(dir, path));
    return [{ path, sha256: sha(bytes), bytes: bytes.length }];
  });
}

/** Only explicitly registered versions opt in. Older version contracts are unchanged. */
export function rigRegistrationFindings(dir: string, project: JsonObject, warnings: Finding[] = [], collection: JsonObject | null = null): Finding[] {
  const findings: Finding[] = depthPlanFindings(project, warnings, collection);
  turnExtraGroupFindings(dir, project, warnings, collection);
  turnMissingBodyGroupFindings(dir, project, warnings, collection);
  const allVersions = asArray(project.versions).filter(isObject);
  const registeredNumbers = new Set(allVersions.map(v => v.n).filter((n): n is number => typeof n === 'number' && Number.isSafeInteger(n)));
  for (const [index, version] of allVersions.entries()) {
    if (version.registration === undefined) {
      if (version.kind === 'rig' && version.pre_interview !== true && isObject(version.provenance)) {
        try {
          const config: Json = JSON.parse(bytesAt(dir, version.provenance.config).toString('utf8'));
          if (isObject(config)) findings.push(...depthBindingFindings(dir, version, config, undefined, warnings));
        } catch { /* Existing provenance checks own unreadable config evidence. */ }
      }
      continue;
    }
    const path = `versions[v${String(version.n)}]`;
    const add = (code: string, field: string, why: string): void => { findings.push({ code, path: `${path}.${field}`, message: `${path}.${field}: ${why}; numbered rig registrations are read-only — restore the retained registration inputs, or record current rig and motion outputs with rig-create record rig --from <dir> --config <file> and rig-create record motion --from <dir>` }); };
    const record = version.registration;
    if (version.kind !== 'rig' || !isObject(record) || record.kind !== 'frozen-rig/1' || !utcDate(record.at)
      || !isObject(record.toolchain) || (record.toolchain.kind !== 'npm-lock-v3' && record.toolchain.kind !== 'bun-lock') || version.at_basis !== 'not-after') {
      add('RIG_REGISTRATION_INVALID', 'registration', `expected frozen-rig/1, a UTC registration date and ${TOOLCHAIN_KINDS} declaration`); continue;
    }
    const prevMax = Math.max(0, ...allVersions.slice(0, index).map(v => typeof v.n === 'number' && Number.isSafeInteger(v.n) ? v.n : 0));
    const versionN = typeof version.n === 'number' && Number.isSafeInteger(version.n) ? version.n : 0;
    if (versionN <= prevMax || allVersions.filter(v => v.n === versionN).length !== 1) {
      add('RIG_REGISTRATION_INVALID', 'registration', 'version number must strictly follow prior registered versions');
    } else {
      const expectedSkipped: number[] = [];
      for (let k = prevMax + 1; k < versionN; k++) expectedSkipped.push(k);
      if (expectedSkipped.length === 0) {
        if (record.skipped !== undefined) add('RIG_REGISTRATION_INVALID', 'registration.skipped', 'no version numbers were skipped before this version');
      } else if (!Array.isArray(record.skipped) || record.skipped.length !== expectedSkipped.length) {
        add('RIG_REGISTRATION_INVALID', 'registration.skipped', `expected skipped records for v${expectedSkipped.join(', v')}`);
      } else {
        for (const [i, raw] of record.skipped.entries()) {
          const k = expectedSkipped[i]!;
          const allowed = versionDestinations(k);
          if (!isObject(raw) || Object.keys(raw).length !== 2 || raw.n !== k || registeredNumbers.has(k)
            || !Array.isArray(raw.destinations) || !raw.destinations.length
            || raw.destinations.some(d => typeof d !== 'string' || !allowed.includes(d))
            || !isDeepStrictEqual(raw.destinations, allowed.filter(d => (raw.destinations as Json[]).includes(d)))) {
            add('RIG_REGISTRATION_INVALID', `registration.skipped[${i}]`, `expected unregistered v${k} occupying destinations`);
          }
        }
      }
    }
    // Versions registered before #981 may bind a parts approval; that recorded binding must still resolve.
    if (version.accepted_parts !== undefined && !rigPartsApproval(project, version)) {
      findings.push({ code: 'RIG_PARTS_APPROVAL_INVALID', path: `${path}.accepted_parts`, message: `${path}.accepted_parts: no unique bound parts approval was live at registration; restore its signoff and evidence` });
    }
    const runPaths = checkRegisteredRuns(dir, path, record, findings, warnings);
    try {
      const { versions } = lockVersions(bytesAt(dir, record.toolchain.source), record.toolchain.kind, record.toolchain.kind);
      if (!isDeepStrictEqual(versions, version.built_with)) add('RIG_TOOLCHAIN_MISMATCH', 'built_with', 'declared versions disagree with the retained toolchain lock');
    } catch (error) { add('RIG_TOOLCHAIN_LOCK_INVALID', 'registration.toolchain.source', `declared ${record.toolchain.kind}: ${String(error)}; retain ${TOOLCHAIN_KINDS}`); }
    try {
      const source = version.at_source;
      const raw = JSON.parse(bytesAt(dir, source).toString()) as Json;
      const at = pointerValue(raw, isObject(source) ? source.pointer : undefined);
      if (!utcDate(at) || at !== version.at) throw Error('the cited pointer must equal at and contain a valid UTC instant');
      if (Date.parse(at) > Date.parse(String(record.at))) throw Error('the cited not-after instant is later than registration');
    } catch (error) { add('RIG_AT_SOURCE_INVALID', 'at_source', String(error)); }
    let adapterRows: NormalizedAdapterRow[] | null = null;
    try { adapterRows = parsePathAdapter(JSON.parse(bytesAt(dir, record.path_adapter).toString())); }
    catch (error) { add('RIG_PATH_ADAPTER_INVALID', 'registration.path_adapter', String(error)); }
    try {
      const files = asArray(record.files);
      if (!files.length || files.some(f => !isObject(f))) throw Error('missing retained input inventory');
      for (const file of files) if (!isObject(file) || typeof file.path !== 'string' || !runPaths.has(file.path)) bytesAt(dir, file);
      const config = isObject(version.provenance) ? version.provenance.config : undefined;
      for (const binding of [record.toolchain.source, version.at_source, record.compile, record.config_source, record.path_adapter, config]) {
        if (!isObject(binding) || !files.some(f => isObject(f) && f.path === binding.path && f.sha256 === binding.sha256)) throw Error('a declared input is absent from the retained inventory');
        bytesAt(dir, binding);
      }
      const configSourceRaw = JSON.parse(bytesAt(dir, record.config_source).toString()) as Json;
      const portable = JSON.parse(bytesAt(dir, config).toString()) as Json;
      if (!isObject(configSourceRaw) || !isObject(portable)) throw Error('config-source and portable config must be JSON objects');
      findings.push(...depthBindingFindings(dir, version, configSourceRaw, record, warnings));
      checkPortable(portable, String((config as JsonObject).path));
      const evidenceRoot = dirname(String((config as JsonObject).path));
      const reqAdapters = (adapterRows ?? []).filter(r => r.doc === 'requirements');
      const hasPointerAdapters = (adapterRows ?? []).some(r => r.kind === 'pointer');
      const hasReqBindings = record.requirements_source !== undefined || record.requirements !== undefined || reqAdapters.length > 0;
      const adapterFormat = isObject(record.path_adapter) ? record.path_adapter.format : undefined;
      if (adapterFormat !== undefined && adapterFormat !== 'json-pointer/1') throw Error('unsupported registration.path_adapter.format');
      const isPointerAdaptedRecord = adapterFormat === 'json-pointer/1' || hasPointerAdapters || hasReqBindings;
      const sourceConfigRefs = collectConfigAssetRefs(dir, configSourceRaw, isPointerAdaptedRecord);
      if (adapterRows !== null) {
        const expectedConfig = replayConfigAdapter(dir, configSourceRaw, sourceConfigRefs, adapterRows, isPointerAdaptedRecord, why => {
          add('RIG_PATH_ADAPTER_INVALID', 'registration.path_adapter', why);
          throw Error(why);
        });
        if (!isDeepStrictEqual(expectedConfig, portable)) {
          throw Error('the retained runtime config differs from config-source outside declared path_adapter substitutions');
        }
      }
      const adaptedPointersForCheck = new Set(
        (adapterRows ?? []).filter(r => r.doc === 'config' && r.pointer).map(r => r.pointer),
      );
      for (const ref of collectConfigAssetRefs(dir, portable, isPointerAdaptedRecord)) {
        if (!isPointerAdaptedRecord && !ref.pre394 && !adaptedPointersForCheck.has(ref.pointer)) continue;
        if (!isValidAdaptedTarget(ref.value)) throw Error(`config.${ref.dotPath}: expected literal retained path`);
        const targetPath = `${evidenceRoot}/${ref.value}`;
        const fileBinding = files.find(f => isObject(f) && f.path === targetPath);
        const dirBinding = files.some(f => isObject(f) && typeof f.path === 'string' && f.path.startsWith(`${targetPath}/`));
        if (isPointerAdaptedRecord && ref.kind === 'dir' && isObject(fileBinding)) throw Error(`${targetPath} must be a retained directory`);
        if (ref.kind === 'file' || ref.declaredSha256 !== undefined) {
          if (!isObject(fileBinding)) throw Error(`${targetPath} is absent from the retained inventory`);
          const bytes = bytesAt(dir, fileBinding);
          if (ref.declaredSha256 !== undefined && sha(bytes) !== ref.declaredSha256) {
            throw Error(`${targetPath} sha256 differs from config.${ref.dotPath} declaration`);
          }
        } else if (ref.kind === 'file-or-dir' && !isObject(fileBinding) && !dirBinding) {
          throw Error(`${targetPath} is absent from the retained inventory`);
        }
      }
      if (typeof portable.requirements !== 'string') {
        if (hasReqBindings) throw Error('requirements bindings or adapter entries present without config.requirements');
      } else {
        const runtimeReqPath = `${evidenceRoot}/${portable.requirements}`;
        const runtimeReqInFiles = files.find(f => isObject(f) && f.path === runtimeReqPath);
        if (!isObject(runtimeReqInFiles)) throw Error(`${runtimeReqPath} is absent from the retained inventory`);
        const runtimeReqObj = JSON.parse(bytesAt(dir, runtimeReqInFiles).toString()) as Json;
        if (!isObject(runtimeReqObj)) throw Error('retained requirements must be a JSON object');
        if (isPointerAdaptedRecord) checkPortable(runtimeReqObj, runtimeReqPath, true);
        if (isPointerAdaptedRecord) {
          if (!isObject(record.requirements_source) || !isObject(record.requirements)) {
            throw Error('both requirements_source and requirements bindings are required when requirements are adapted');
          }
          for (const binding of [record.requirements_source, record.requirements]) {
            if (!files.some(f => isObject(f) && f.path === binding.path && f.sha256 === binding.sha256)) {
              throw Error('declared requirements input is absent from the retained inventory');
            }
            bytesAt(dir, binding);
          }
          if (record.requirements.path !== runtimeReqPath) throw Error('registration.requirements.path disagrees with config.requirements');
          if (record.requirements_source.source_path !== undefined
            && (typeof record.requirements_source.source_path !== 'string' || !literal(record.requirements_source.source_path))) {
            throw Error('invalid registration.requirements_source.source_path');
          }
          const reqSourceObj = JSON.parse(bytesAt(dir, record.requirements_source).toString()) as Json;
          if (!isObject(reqSourceObj)) throw Error('requirements-source must be a JSON object');
          const sourceReqRefs = collectRequirementsAssetRefs(reqSourceObj, portable.requirements, true);
          if (adapterRows !== null) {
            const expectedReq = structuredClone(reqSourceObj);
            for (const row of reqAdapters) {
              const ref = sourceReqRefs.find(r => r.pointer === row.pointer);
              if (!ref || pointerValue(reqSourceObj, row.pointer) !== row.originalString) {
                add('RIG_PATH_ADAPTER_INVALID', 'registration.path_adapter', `requirements ${row.pointer}: adapter does not match requirements-source`);
                throw Error(`requirements ${row.pointer}: adapter does not match requirements-source`);
              }
              setPointerValue(expectedReq, row.pointer, row.adaptedString);
            }
            if (!isDeepStrictEqual(expectedReq, runtimeReqObj)) {
              throw Error('the retained runtime requirements differs from requirements-source outside declared path_adapter substitutions');
            }
          }
        }
        const reqParent = dirname(portable.requirements);
        for (const ref of collectRequirementsAssetRefs(runtimeReqObj, portable.requirements, isPointerAdaptedRecord)) {
          if (!isPointerAdaptedRecord && !ref.pre394) continue;
          const relInEvidence = posix.normalize(requirementsAssetTarget(reqParent, ref.value));
          if (absolute(ref.value) || (isPointerAdaptedRecord && !isValidAdaptedTarget(ref.value)) || !isValidAdaptedTarget(relInEvidence)) {
            throw Error(`requirements.${ref.dotPath}: expected literal retained path`);
          }
          const assetTargetPath = `${evidenceRoot}/${relInEvidence}`;
          const assetBinding = files.find(f => isObject(f) && f.path === assetTargetPath);
          if (!isObject(assetBinding)) throw Error(`${assetTargetPath} is absent from the retained inventory`);
          const assetBytes = bytesAt(dir, assetBinding);
          if (ref.declaredSha256 !== undefined && sha(assetBytes) !== ref.declaredSha256) {
            throw Error(`${assetTargetPath} sha256 differs from requirements.${ref.dotPath} declaration`);
          }
        }
      }
      if (!isObject(record.idle) || record.idle.path !== `outputs/v${String(version.n)}/idle/frames.json`) throw Error('idle manifest must be in the version output');
      const manifest = JSON.parse(bytesAt(dir, record.idle, true).toString()) as Json;
      if (!isObject(manifest) || manifest.spec !== 'rigc-frames/1' || !Array.isArray(manifest.sets)
        || !manifest.sets.some(set => isObject(set) && set.animation === 'idle' && typeof set.fps === 'number' && set.fps > 0)) throw Error('idle requires the producer rigc-frames/1 manifest and an idle set');
      if (!asArray(version.outputs).length) throw Error('empty output inventory');
      for (const output of asArray(version.outputs)) {
        if (!isObject(output) || typeof output.path !== 'string' || !literal(output.path) || !output.path.startsWith(`outputs/v${String(version.n)}/`)
          || typeof output.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(output.sha256)) throw Error('invalid frozen output binding');
        const bytes = readFileSync(literalFile(dir, output.path));
        if (sha(bytes) !== output.sha256 || bytes.length !== output.bytes) throw Error(`${output.path} changed`);
      }
      const actual = treeBindings(dir, `outputs/v${String(version.n)}`).sort((a, b) => String(a.path).localeCompare(String(b.path), 'en'));
      const expected = [...asArray(version.outputs)].sort((a, b) => String(isObject(a) ? a.path : '').localeCompare(String(isObject(b) ? b.path : ''), 'en'));
      if (!isDeepStrictEqual(actual, expected)) throw Error('the frozen output tree differs from its complete inventory');
      if (!isObject(record.copied) || record.copied.files !== actual.length || record.copied.bytes !== actual.reduce((sum, f) => sum + Number(f.bytes), 0)) throw Error('copied totals disagree with the frozen output inventory');
      for (const [path, spec] of [['rig/rig.json', 'rigc-rig/1'], ['rig/motion.json', 'rigc-motion/1'], [CHECK_MODEL_PATH, 'rigc-compiled/3']]) {
        const document = JSON.parse(readFileSync(literalFile(dir, `outputs/v${String(version.n)}/out/${path}`), 'utf8')) as Json;
        if (!isObject(document) || document.spec !== spec) throw Error(`${path}: expected producer spec ${spec}`);
      }
      const frozenModel = actual.find(f => f.path === `outputs/v${String(version.n)}/out/${CHECK_MODEL_PATH}`);
      findings.push(...checkRigReport(record, `${path}.registration.check_report`, `${versionDestinations(versionN)[1]}/${RIG_CHECK_REPORT_FILE}`,
        frozenModel?.sha256, binding => bytesAt(dir, binding), warnings));
      const idleRoot = isObject(record.idle) ? dirname(String(record.idle.path)) : '';
      for (const set of manifest.sets.filter(isObject)) {
        if (set.animation !== 'idle') continue;
        if (typeof set.dir !== 'string' || !literal(set.dir) || !Number.isSafeInteger(set.written) || Number(set.written) < 1) throw Error('invalid idle set directory or written count');
        const frames = asArray(version.outputs).filter(f => isObject(f) && typeof f.path === 'string'
          && dirname(f.path) === `${idleRoot}/${set.dir}` && /^f\d+\.png$/.test(f.path.split('/').at(-1)!));
        if (frames.length !== set.written) throw Error('idle frame inventory differs from the producer written count');
      }
      successfulBuildReportGates(bytesAt(dir, record.compile));
    } catch (error) { add('RIG_REGISTRATION_FILE_INVALID', 'registration.files', String(error)); }
  }
  return findings;
}
