/** Draft identity is create-owned inventory, never producer provenance or a measurement. */
import { latestPartsVerdictStatus } from './parts-verdict-record.ts';
import { ConfigInputsUnavailable, configInputReferences, DIRECTORY_INPUT_RECEIPT, DRAFT_CONFIG_INPUTS_SINCE, draftUnboundInputs, receiptSpec, resolveConfigInput } from './config-inputs.ts';
import { readFileSync, realpathSync } from './check-reads.ts';
import { relative, resolve, sep } from 'node:path';
import { asArray, isObject, type Finding } from './check-context.ts';
import { diffStackCandidates } from './diff-map.ts';
import { binding, bindingAt, draftFileUnavailable, draftInputUnavailable, fileAt, inside, partsInventory, readDraftJson, sha } from './drafts-files.ts';
import { checkDraftReuse, DRAFT_ID as idPattern } from './draft-reuse.ts';
import { assembleOnlyVersionFinding, isAssembleOnlyDraft } from './draft-layout.ts';
import { RunRecordError, validateRunRecord } from './run-record.ts';
import { checkUnrecordedPartRepaints } from './corrections.ts';
import { EDITED_PART_INPUTS_SINCE, editedPartInputFindings } from './edited-part-inputs.ts';
import type { Json, JsonObject } from './templates.ts';

export { draftFileUnavailable, draftInputUnavailable } from './drafts-files.ts';

export const DRAFT_STACK_BINDING_SINCE = '2026-11-19T00:00:00Z';

function hasPartsInventory(files: Json[], from: string, requireImages = false): boolean {
  return files.some(f => binding(f) && f.path === `${from}/parts.json`)
    && files.some(f => binding(f) && String(f.path).startsWith(`${from}/parts/`)
      && (!requireImages || String(f.path).endsWith('.png')));
}

function isBuildInventory(files: Json[], from: string): boolean {
  return hasPartsInventory(files, from)
    && files.some(f => binding(f) && f.path === `${from}/rig/rig.json`);
}

const rigArtifact = (path: string): boolean => /\/(rig|motion|mesh_report|skeleton\.model)\.json$/.test(path);

function assembleStamps(files: JsonObject[], parts: string): JsonObject[] {
  const paths = [`${parts}/run.json`];
  if (parts.endsWith('/rig')) paths.push(`${parts.slice(0, -'/rig'.length)}/run.json`);
  return files.filter(f => paths.includes(String(f.path)));
}

/** parts' rig-run/1 stamp sits beside the rig.json it names: `<out>/run.json` of `rig --out`, which is `<root>/rig/run.json` in a build root. */
const stampBeside = (rigJson: string): string => rigJson.replace(/rig\.json$/, 'run.json');

/** The producer a rig-run/1 stamp names, read from its record and never recomputed; any other spec is not parts' rig stamp. */
function stampProducer(bytes: Buffer, path: string, assembleOnly: boolean): JsonObject {
  const { spec, record } = validateRunRecord(bytes, path, { allowAssembleInputs: assembleOnly });
  if (spec !== 'rig-run/1') throw new RunRecordError('RUN_RECORD_SPEC_UNKNOWN', `${path}.spec`, `expected the rig-run/1 stamp parts writes ${assembleOnly ? 'at the assemble output root' : 'beside rig.json'}, found ${spec}`);
  if (assembleOnly && record.command !== 'assemble') throw new RunRecordError('RUN_RECORD_MALFORMED', `${path}.command`, 'expected assemble for an assemble-only draft');
  const pkg = record.package as JsonObject;
  return { name: pkg.name as string, version: pkg.version as string };
}

type DraftFinding = (code: string, path: string, why: string) => void;

function checkDraftFiles(dir: string, all: Json[], inputs: Set<Json>, root: string, path: string, add: DraftFinding): Set<string> {
  const unavailable = new Set<string>();
  for (const entry of all) {
    if (!binding(entry)) continue;
    const file = String(entry.path);
    try {
      const input = inputs.has(entry);
      if (input ? draftInputUnavailable(dir, file, root) : draftFileUnavailable(dir, file, root)) { unavailable.add(file); continue; }
      const bytes = readFileSync(bindingAt(dir, file, root, input));
      if (sha(bytes) !== entry.sha256) throw new Error(`${file} changed`);
      // A directory input's receipt is read, not re-verified: its declared spec must be the one recorded.
      if (input && entry.directory !== undefined && receiptSpec(bytes) !== entry.spec) throw new Error(`${file} declares spec ${JSON.stringify(receiptSpec(bytes))}, not the recorded ${JSON.stringify(entry.spec)}`);
    } catch (error) { add('DRAFT_RIG_FILE', path, error instanceof Error ? error.message : String(error)); }
  }
  return unavailable;
}

function checkDraftConfigInputs(dir: string, raw: JsonObject, configBinding: JsonObject, root: string, path: string,
  currentKind: 'parts' | 'rig', editedInputs: Set<string>, refusals: Finding[], warnings: Finding[], add: DraftFinding): void {
  const unbound = draftUnboundInputs(raw);
  const unrecorded = (why: string): void => { warnings.push({ code: 'DRAFT_CONFIG_INPUTS_UNRECORDED', path: `${path}.config_inputs`, message: `${path}.config_inputs: ${why}; the draft was recorded before ${DRAFT_CONFIG_INPUTS_SINCE} with no config_inputs key, so the parts install that recorded it could not declare its config-named inputs; drafts[] is read-only, so the historical record is kept; record current outputs with rig-create record ${currentKind} --from <dir> --config <file> to bind config-named inputs` }); };
  const configPath = String(configBinding.path);
  try {
    if (!draftFileUnavailable(dir, configPath, root)) {
      const bytes = readFileSync(fileAt(dir, configPath, root));
      if (sha(bytes) !== configBinding.sha256) return;
      const config = readDraftJson(bytes, configPath);
      for (const ref of configInputReferences(dir, config)) {
        const named = relative(resolve(dir), resolve(dir, configPath, '..', ref.value)).split(sep).join('/');
        // Receipt-file omissions use their own dated contract, including when a newer loader declares them.
        if (editedInputs.has(named) || (ref.at.startsWith('assemble.edited_parts.') && [...editedInputs].some(file => named === file || named.endsWith(`/${file}`)))) continue;
        // A directory input (an occluder plate) is bound by its receipt and names the directory it stands for.
        const binds = (input: string): boolean => asArray(raw.config_inputs).some(f => binding(f) && (f.directory === undefined ? f.path === input : f.directory === input));
        if (binds(named)) continue;
        if (unbound === 'refused') {
          try {
            if (binds(resolveConfigInput(dir, configPath, ref).path)) continue;
          } catch (error) {
            add('DRAFT_RIG_FILE', path, error instanceof Error ? error.message : String(error));
            continue;
          }
        }
        if (unbound === 'unrecorded') { unrecorded(`config.${ref.at} names ${named}`); continue; }
        const finding = { code: 'DRAFT_RIG_FILE', path, message: `${path}.config_inputs: missing config.${ref.at} input ${named}; drafts[] is read-only — restore the recorded config_inputs binding or record new outputs with rig-create record ${currentKind} --from <dir> --config <file>` };
        (unbound === 'legacy' ? warnings : refusals).push(finding);
      }
    }
  } catch (error) {
    if (error instanceof ConfigInputsUnavailable && unbound === 'legacy') warnings.push({ code: 'DRAFT_RIG_FILE', path, message: `${path}: ${error.message}` });
    else if (error instanceof ConfigInputsUnavailable && unbound === 'unrecorded') unrecorded(error.message);
    else add('DRAFT_RIG_FILE', path, error instanceof Error ? error.message : String(error));
  }
}

export function checkDrafts(dir: string, project: JsonObject, refusals: Finding[], warnings: Finding[] = []): void {
  const add = (code: string, path: string, why: string): void => { refusals.push({ code, path, message: `${path}: ${why}; retain a labelled draft with its original config, parts and files` }); };
  if (project.drafts !== undefined && !Array.isArray(project.drafts)) { add('DRAFT_RIG_MALFORMED', 'drafts', 'expected a list'); return; }
  const ids = new Set<string>();
  for (const [index, raw] of asArray(project.drafts).entries()) {
    const path = `drafts[${index}]`;
    if (!isObject(raw) || typeof raw.id !== 'string' || !idPattern.test(raw.id) || ids.has(raw.id) || raw.kind !== 'draft-rig'
      || typeof raw.at !== 'string' || !Number.isFinite(Date.parse(raw.at)) || !isObject(raw.producer)
      || typeof raw.producer.name !== 'string' || !raw.producer.name || typeof raw.producer.version !== 'string' || !raw.producer.version
      || !binding(raw.config) || !isObject(raw.parts) || typeof raw.parts.path !== 'string'
      || !Array.isArray(raw.parts.files) || !Array.isArray(raw.files)) { add('DRAFT_RIG_MALFORMED', path, 'invalid or duplicate draft identity'); continue; }
    ids.add(raw.id);
    const root = `derived/drafts/${raw.id}`;
    const parts = raw.parts;
    const assembleOnly = isAssembleOnlyDraft(raw);
    if (raw.layout !== undefined && !assembleOnly) { add('DRAFT_RIG_MALFORMED', `${path}.layout`, 'unknown draft layout'); continue; }
    const all = [raw.config, ...asArray(parts.files), ...asArray(raw.files), ...asArray(raw.config_inputs)];
    const inputs = new Set(asArray(raw.config_inputs));
    const manifestPath = `${String(parts.path)}/parts.json`;
    if (raw.config_inputs !== undefined && (!Array.isArray(raw.config_inputs) || raw.config_inputs.some(f => !binding(f)))) { add('DRAFT_RIG_MALFORMED', path, 'config_inputs must bind paths and sha256 hashes'); continue; }
    if (asArray(raw.config_inputs).some(f => isObject(f) && f.directory !== undefined && (typeof f.directory !== 'string' || f.path !== `${f.directory}/${DIRECTORY_INPUT_RECEIPT}` || typeof f.spec !== 'string' || !f.spec))) { add('DRAFT_RIG_MALFORMED', path, `a config_inputs directory binding must bind <directory>/${DIRECTORY_INPUT_RECEIPT} and its receipt spec`); continue; }
    if (raw.files.length === 0 || asArray(parts.files).length === 0 || all.some(f => !binding(f))
      || !asArray(parts.files).some(f => binding(f) && f.path === manifestPath)) { add('DRAFT_RIG_MALFORMED', path, 'file inventories must bind config, parts.json and output'); continue; }
    const files = raw.files.filter(binding);
    const rigs = files.filter(f => String(f.path).endsWith('/rig.json'));
    const rigPath = String(rigs[0]?.path);
    const partFiles = asArray(parts.files).filter(binding);
    const stamps = assembleOnly ? assembleStamps(files, String(parts.path)) : [];
    if (assembleOnly) {
      const outputHashes = new Map(files.map(f => [f.path, f.sha256]));
      if (stamps.length > 1 || files.some(f => rigArtifact(String(f.path)))
        || !hasPartsInventory(partFiles, String(parts.path), true)
        || partFiles.some(f => outputHashes.get(f.path) !== f.sha256)) {
        add('DRAFT_RIG_MALFORMED', path, 'assemble-only must bind its parts.json and parts images in its output with no rig output and at most one assemble run stamp'); continue;
      }
    } else if (rigs.length !== 1 || !['motion.json', 'mesh_report.json'].every(name => files.some(f => f.path === rigPath.replace(/rig\.json$/, name)))) {
      add('DRAFT_RIG_MALFORMED', path, 'expected one complete rig output layout'); continue;
    }
    const buildSuffix = '/rig/rig.json';
    const build = rigPath.endsWith(buildSuffix) && isBuildInventory(files, rigPath.slice(0, -buildSuffix.length));
    if (!build && raw.reuse === undefined) {
      const candidates = diffStackCandidates(resolve(dir, manifestPath)).map(file => relative(dir, file).split(sep).join('/'));
      if (!files.some(f => candidates.includes(String(f.path)))) {
        const field = `${path}.files`;
        const findings = !assembleOnly && Date.parse(raw.at) < Date.parse(DRAFT_STACK_BINDING_SINCE) ? warnings : refusals;
        const kind = assembleOnly ? 'parts' : 'rig';
        findings.push({ code: 'DRAFT_RIG_STACK_UNBOUND', path: field, message: `${field}: no sha256 binding for ${candidates.join(' or ')}; drafts[] is read-only — preserve this historical record and record new ${kind} outputs with rig-create record ${kind} --from <dir> --config <file>` });
      }
    }
    const unavailable = checkDraftFiles(dir, all, inputs, root, path, add);
    const stampBinding = assembleOnly ? stamps[0] : files.find(f => f.path === stampBeside(rigPath));
    const stamp = assembleOnly ? String(stampBinding?.path ?? 'the assemble output root') : stampBeside(rigPath);
    const rebuild = assembleOnly ? 'rig-parts assemble' : 'parts rig';
    const currentKind = assembleOnly ? 'parts' : 'rig';
    const recorded = `${raw.producer.name}@${raw.producer.version}`;
    let stampedProducer: JsonObject | undefined;
    if (stampBinding === undefined) {
      if (raw.reuse === undefined) warnings.push({ code: 'DRAFT_PRODUCER_ASSUMED', path: `${path}.producer`, message: `${path}.producer: no rig-run/1 run.json is bound at ${stamp}, so ${recorded} is the installed package assumed when the draft was recorded, not read from its run; drafts[] is read-only, so the historical record is kept; rebuild with ${rebuild} and record current outputs with rig-create record ${currentKind} --from <dir> --config <file>` });
    } else if (!unavailable.has(stamp)) {
      try {
        const bytes = readFileSync(fileAt(dir, stamp, root));
        if (sha(bytes) === stampBinding.sha256) {
          stampedProducer = stampProducer(bytes, stamp, assembleOnly);
          if (raw.reuse === undefined && (stampedProducer.name !== raw.producer.name || stampedProducer.version !== raw.producer.version)) {
            warnings.push({ code: 'DRAFT_PRODUCER_MISMATCH', path: `${path}.producer`, message: `${path}.producer: records ${recorded} but its bound ${stamp} names ${String(stampedProducer.name)}@${String(stampedProducer.version)}; drafts[] is read-only, so the historical record is kept; record current outputs with rig-create record ${currentKind} --from <dir> --config <file>` });
          }
        }
      } catch (error) {
        if (error instanceof RunRecordError) (!assembleOnly && raw.reuse === undefined ? warnings : refusals).push({ code: error.code, path: `${path}.producer`, message: `${path}.producer: ${error.path}: ${error.why}; drafts[] is read-only — restore its valid run.json, or rebuild with ${rebuild} and record current outputs with rig-create record ${currentKind} --from <dir> --config <file>` });
        // Unreadable, escaping or changed bytes are DRAFT_RIG_FILE above; the producer is not read from them.
      }
    }
    let editedInputs = new Set<string>();
    const manifestBinding = asArray(parts.files).find(f => binding(f) && f.path === manifestPath) as JsonObject;
    let manifestBytes: Buffer | undefined;
    let verifiedManifest: JsonObject | undefined;
    try {
      if (!draftFileUnavailable(dir, manifestPath, root)) {
        const bytes = readFileSync(fileAt(dir, manifestPath, root));
        manifestBytes = bytes;
        // Changed producer bytes already refuse above; do not interpret their provenance.
        if (sha(bytes) === manifestBinding.sha256) {
          const manifest = readDraftJson(bytes, manifestPath);
          if (isObject(manifest)) {
            verifiedManifest = manifest;
            if (manifest.assembly_config === undefined && latestPartsVerdictStatus(project, raw.id) === 'approved') {
              const manifestField = `${path}.parts.files`;
              warnings.push({ code: 'DRAFT_ASSEMBLY_CONFIG_UNRECORDED', path: manifestField,
                message: `${manifestField}: ${manifestPath} has no assembly_config; retain the accepted draft and use a new assemble output for future review` });
            }
            const result = editedPartInputFindings(dir, raw, manifest, path);
            editedInputs = result.paths;
            (Date.parse(raw.at) < Date.parse(EDITED_PART_INPUTS_SINCE) ? warnings : refusals).push(...result.findings);
          }
        }
      }
    } catch (error) { add('DRAFT_RIG_FILE', path, error instanceof Error ? error.message : String(error)); }
    checkDraftConfigInputs(dir, raw, raw.config, root, path, currentKind, editedInputs, refusals, warnings, add);
    let actualParts: JsonObject[] | undefined;
    try {
      if (!draftFileUnavailable(dir, String(parts.path), root)) {
        const expected = new Map(asArray(parts.files).filter(binding).map(f => [String(f.path), f.sha256]));
        const { files, painting } = partsInventory(dir, String(parts.path), root, verifiedManifest);
        actualParts = files;
        for (const actual of files) {
          if (painting !== null && actual.path === painting && !expected.has(painting)) {
            warnings.push({ code: 'DRAFT_DECLARED_FILE_UNBOUND', path: `${path}.parts.files`, message: `${path}.parts.files: parts.json declares ${painting} under painting_in_rig but the draft does not bind it; drafts[] is read-only, so the historical record is kept; record current parts outputs with rig-create record parts --from <dir> --config <file>` });
            continue;
          }
          if (expected.get(String(actual.path)) !== actual.sha256) throw new Error(`parts inventory changed at ${String(actual.path)}`);
        }
      }
    } catch (error) { add('DRAFT_RIG_FILE', path, error instanceof Error ? error.message : String(error)); }
    if (raw.reuse !== undefined) {
      const finding = checkDraftReuse(dir, project, raw, index, actualParts, manifestBytes, stampedProducer);
      if (finding !== undefined) refusals.push(finding);
    }
    if (unavailable.size > 0) warnings.push({ code: 'DRAFT_RIG_UNAVAILABLE', path, message: `${path}: regenerable draft artifacts are unavailable (${[...unavailable].join(', ')}); restore the recorded bytes before inspecting or rebuilding this draft` });
  }
  checkUnrecordedPartRepaints(dir, project, refusals, warnings);
}

/** Check declared identity/paths, including real paths; identical model bytes alone prove nothing. */
export function draftVersionFindings(dir: string, project: JsonObject): Finding[] {
  const out: Finding[] = [];
  const lexicalReserved = resolve(dir, 'derived/drafts');
  const reserved = resolve(realpathSync(dir), 'derived/drafts');
  const isReserved = (absolute: string): boolean => absolute === lexicalReserved || inside(lexicalReserved, absolute)
    || absolute === reserved || inside(reserved, absolute);
  const declared = new Set(asArray(project.drafts).filter(isObject).flatMap(d => [d.config, ...asArray(d.files), ...(isObject(d.parts) ? asArray(d.parts.files) : [])])
    .filter(binding).map(f => String(f.path)));
  const visit = (value: Json, key = ''): boolean => {
    if (typeof value === 'string' && ['path', 'source_dir', 'from'].includes(key)) {
      const absolute = resolve(dir, value);
      if (declared.has(value) || isReserved(absolute)) return true;
      try { if (isReserved(realpathSync(absolute))) return true; } catch { /* Other readers report missing files. */ }
    }
    if (Array.isArray(value)) return value.some(v => visit(v));
    return isObject(value) && Object.entries(value).some(([k, v]) => visit(v, k));
  };
  for (const [i, raw] of asArray(project.versions).entries()) {
    if (!isObject(raw)) continue;
    const path = `versions[${i}]`;
    const assemble = assembleOnlyVersionFinding(dir, project, raw, path);
    if (assemble !== undefined) {
      out.push(assemble);
      continue;
    }
    if (raw.kind === 'draft-rig' || raw.draft === true || raw.draft_id !== undefined || visit(raw)) {
      out.push({ code: 'DRAFT_RIG_AS_VERSION', path, message: `${path}: a draft cannot be reviewed, packaged or handed off as a production version; build a separately authorised production rig` });
    }
  }
  return out;
}
