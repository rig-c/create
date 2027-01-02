import { readFileSync } from './check-reads.ts';
import { asArray, isObject } from './check-context.ts';
import { literalFile } from './choices.ts';
import {
  currentFileBinding, currentRigFileBinding, currentShapeFindings, outputRoot, outputSetHash,
  rigModelAtlasRelatives, sha256, verifiedLegacyMotionProvenance,
} from './current.ts';
import type { CommandResult } from './command-result.ts';
import { toolSubject } from './history-subjects.ts';
import { commitToolWrite } from './project-step-commit.ts';
import { resolveAdoptSource } from './record-adopt.ts';
import { adoptedOutputBindings, adoptedRigConfigBinding, wasNumberedRigAccepted } from './record-adopt-bindings.ts';
import { writeRecord } from './record-input.ts';
import { refuse } from './refusal.ts';
import { retainedReviewConfigInputHashes } from './review-package.ts';
import { type JsonObject } from './templates.ts';
import { type RecordableKind, type FileHash, MODEL_FILE, type RecordDetails } from './record-inputs.ts';
import { validateCandidate } from './record-validation.ts';

function adoptedFileSize(dir: string, file: FileHash & { bytes?: number }, version: number, code: string): number {
  let bytes: Buffer;
  const remedy = `restore the exact output bound by versions[v${version}].outputs and retry --adopt`;
  try { bytes = readFileSync(literalFile(dir, file.path)); }
  catch { return refuse(code, `${file.path}: expected a readable regular file without symlinks; ${remedy}`); }
  if (sha256(bytes) !== file.sha256 || (file.bytes !== undefined && bytes.length !== file.bytes)) {
    refuse(code, `${file.path}: its SHA-256 or byte count differs from the legacy binding; ${remedy}`);
  }
  return bytes.length;
}

const ADOPT_DIRECTION_BOUNCED = 'RECORD_ADOPT_DIRECTION_BOUNCED';

function backfillMotionProvenance(dir: string, file: string, original: Buffer, project: JsonObject, now: number, json: boolean): CommandResult | undefined {
  const motion = isObject(project.current) ? project.current.motion : undefined;
  if (!isObject(motion)) return undefined;
  const provenance = verifiedLegacyMotionProvenance(dir, project);
  if (!provenance) return undefined;
  const node = { ...motion, provenance };
  const existing = Object.hasOwn(motion, 'provenance');
  if (!existing) {
    const candidate = validateCandidate(dir, project, 'motion', node, now);
    if (!verifiedLegacyMotionProvenance(dir, candidate)) {
      refuse('RECORD_SOURCE_CHANGED', 'current.motion.provenance: the numbered model or motion bytes changed while recording; restore them and retry --adopt');
    }
    writeRecord(file, original, candidate, 'record-motion-adopt', 'RECORD_SOURCE_CHANGED');
    commitToolWrite(dir, 'record motion adopt', ['project.json'], original,
      toolSubject('record motion adopt', `v${String(provenance.version)} provenance`));
  }
  return { stdout: json ? JSON.stringify(node, null, 2) : `record motion: v${String(provenance.version)} provenance ${existing ? 'already recorded' : 'recorded in place'}`, exit: 0 };
}

export function recordAdoption(dir: string, file: string, original: Buffer, project: JsonObject, kind: RecordableKind, now: number, json: boolean): CommandResult {
  if (kind === 'motion') {
    const backfill = backfillMotionProvenance(dir, file, original, project, now, json);
    if (backfill) return backfill;
  }
  const source = resolveAdoptSource(project, kind);
  if (!source.ok) {
    const remedy = source.code === 'RECORD_ADOPT_CURRENT_EXISTS' ? 'use record --from to replace the current output'
      : 'restore the legacy binding or rebuild the output and record it with --from';
    return refuse(source.code, `${source.path}: ${source.why}; ${remedy}`);
  }
  const files = source.files.map(binding => ({ ...binding, bytes: adoptedFileSize(dir, binding, source.version, 'RECORD_ADOPT_SOURCE_INVALID') }));
  const node: JsonObject = {
    at: source.at,
    built_by: source.builtBy,
    built_with: source.builtWith,
    adopted: { version: source.version },
    files,
    files_sha256: outputSetHash(files),
    built_from: source.builtFrom,
    ...(source.run ? { run: source.run } : {}),
    ...(source.report ? { report: source.report } : {}),
    ...(kind === 'rig' || kind === 'motion' ? {
      rebuild: { recorded: false, note: `Adoption of legacy v${source.version} preserves the bound outputs without verifying rebuild arguments.` },
    } : {}),
  };
  if (kind === 'motion') {
    const current = isObject(project.current) ? project.current : {};
    const provenance = verifiedLegacyMotionProvenance(dir, { ...project, current: { ...current, motion: node } });
    if (provenance) node.provenance = provenance;
  }
  const candidate = validateCandidate(dir, project, kind, node, now);
  for (const binding of files) adoptedFileSize(dir, binding, source.version, 'RECORD_SOURCE_CHANGED');
  if (node.provenance !== undefined && !verifiedLegacyMotionProvenance(dir, candidate)) {
    refuse('RECORD_SOURCE_CHANGED', 'current.motion.provenance: the numbered model or motion bytes changed while recording; restore them and retry --adopt');
  }
  if (project.current === undefined) {
    process.stderr.write('Adopting this output will stop numbered verdict moves from being offered for this project. To sign off on an adopted output, rebuild it and use rig-create record <kind> --from <producer out>.\n');
  }
  writeRecord(file, original, candidate, `record-${kind}-adopt`, 'RECORD_SOURCE_CHANGED');
  commitToolWrite(dir, `record ${kind} adopt`, ['project.json'], original,
    toolSubject(`record ${kind} adopt`, `v${source.version}`));
  const stderr = source.bouncedDirectionVerdict === undefined ? undefined
    : `WARN [${ADOPT_DIRECTION_BOUNCED}]: current.direction adopted bounced v${source.version} in place (versions[v${source.version}].verdicts[${source.bouncedDirectionVerdict}]); run rig-create next to read the open direction feedback before rebuilding`;
  return { stdout: json ? JSON.stringify(node, null, 2) : `record ${kind}: adopted v${source.version} in place (${files.length} files)`, exit: 0, ...(stderr ? { stderr } : {}) };
}

export function adoptedRigReplacementWarning(dir: string, project: JsonObject, config: string, details: RecordDetails, byPath: Map<string, string>): string | undefined {
  const current = isObject(project.current) ? project.current : {};
  const { rig, parts } = current;
  if (!isObject(rig) || !isObject(rig.adopted) || typeof rig.adopted.version !== 'number'
    || currentShapeFindings('rig', rig, project).length || !wasNumberedRigAccepted(project, rig.adopted.version)) return undefined;
  const model = currentRigFileBinding(project, MODEL_FILE);
  const differences = rigModelAtlasRelatives(dir, model).filter(relative => {
    const old = currentRigFileBinding(project, relative);
    return old !== undefined && old.sha256 !== byPath.get(`${outputRoot('rig')}/${relative}`);
  });
  if (!differences.length) return undefined;
  const oldInputs = new Map(asArray(rig.built_from).filter(isObject).map(input => [input.path, input.sha256]));
  const legacy = adoptedOutputBindings(project, 'rig', rig.adopted.version);
  const oldConfig = legacy.ok ? adoptedRigConfigBinding(legacy.source) : undefined;
  const retainedConfigRefs = legacy.ok && details.config_refs?.length
    ? retainedReviewConfigInputHashes(dir, legacy.source) : new Map<string, string>();
  const legacyParts = adoptedOutputBindings(project, 'parts', rig.adopted.version);
  const numberedParts = new Map(legacyParts.ok ? legacyParts.files.map(file => [file.path, file.sha256]) : []);
  const numberedRoot = `outputs/v${rig.adopted.version}`;
  const partsRoot = isObject(parts) && isObject(parts.adopted)
    ? `outputs/v${String(parts.adopted.version)}` : outputRoot('parts');
  const changedInputs: string[] = [];
  const uncoveredInputs: string[] = [];
  for (const { path, sha256 } of details.built_from) {
    let oldHash = oldInputs.get(path);
    let label = path;
    if (path === config) {
      // An adopted config may have moved from its retained numbered path to specs/rig/.
      oldHash = oldConfig?.sha256 ?? oldHash;
      if (oldConfig && oldConfig.path !== path) label = `${oldConfig.path} -> ${path}`;
    } else if (details.config_refs?.some(ref => ref.path === path)) {
      const retained = details.config_refs.filter(ref => ref.path === path)
        .map(ref => retainedConfigRefs.get(ref.at)).filter(hash => hash !== undefined);
      oldHash = retained.find(hash => hash !== sha256) ?? retained[0] ?? oldHash;
    } else if (path === outputRoot('parts') && isObject(parts) && parts.files_sha256 === sha256) {
      const previous = isObject(parts.replacement) ? parts.replacement.previous : undefined;
      if (isObject(previous) && isObject(previous.adopted) && previous.adopted.version === rig.adopted.version) {
        oldHash ??= typeof previous.files_sha256 === 'string' ? previous.files_sha256 : undefined;
      }
    } else {
      if (!path.startsWith(`${partsRoot}/`) || currentFileBinding(project, 'parts', path)?.sha256 !== sha256) continue;
      const relative = path.slice(partsRoot.length + 1);
      // The numbered registration packages rig-ready Parts under out/ and can also retain the assembly tree.
      oldHash ??= partsRoot === outputRoot('parts')
        ? numberedParts.get(`${numberedRoot}/out/${relative.replace(/^rig\//, '')}`)
          ?? numberedParts.get(`${numberedRoot}/plate-assemble/${relative}`)
        : numberedParts.get(`${numberedRoot}/${relative}`);
    }
    if (oldHash === undefined) uncoveredInputs.push(path);
    else if (sha256 !== oldHash) changedInputs.push(label);
  }
  const message = `current.rig.files: replacement of accepted v${rig.adopted.version} changes ${differences.join(', ')}`;
  const reasons = [
    changedInputs.length && `recorded inputs changed at ${changedInputs.sort().join(', ')}`,
    uncoveredInputs.length && `recorded inputs without a retained binding were used at ${uncoveredInputs.sort().join(', ')}`,
  ].filter(Boolean);
  if (!reasons.length) {
    refuse('RECORD_ADOPTED_RIG_OUTPUT_CHANGED', `${message} with no changed recorded input; keep the adopted rig or rebuild from the intended changed inputs`);
  }
  return `rig-create: WARN RECORD_ADOPTED_RIG_INPUT_CHANGED: ${message} after ${reasons.join(' and ')}; rebuild any stale downstream outputs`;
}
