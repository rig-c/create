// Rebuild split rigs from recorded Parts, including replacements and visible-sway requests.

import { join, posix } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import partsPackage from '@rig-c/parts/package.json';
import { readFileSync, realpathSync } from './check-reads.ts';
import { asArray, isObject, type Finding } from './check.ts';
import { literalFile } from './choices.ts';
import { configInputBinding, configInputReferences, releaseAfter } from './config-inputs.ts';
import {
  RUN_RECORD_NAME,
  builtFromNameAllowed,
  currentHash,
  currentRigRun,
  currentShapeFindings,
  matchesCurrentPartsAssembly,
  sha256,
} from './current.ts';
import type { NextMove } from './next.ts';
import { locateParts } from './parts-sections.ts';
import { RunRecordError, validateRunRecord } from './run-record.ts';
import type { Json, JsonObject } from './templates.ts';
import type { VisibleSwayRule } from './visible-sway.ts';
import {
  type ShellWord,
  RIG_ROOT,
  RIG_STAGE,
  PARTS_ROOT,
  RIG_PARTS,
  CHECK_RUN,
  currentOutputMove,
  within,
  receiptInputPath,
  staleOutputReason,
} from './next-stale-output.ts';
import { boundRun, type RecoveryBinding, withRecoveryHashes } from './next-stale-receipts.ts';
import {
  CHECK_PATH_FLAGS,
  adoptedCheckRecord,
  rebuildCheckArgs,
  boundSplitCheck,
  stagedRigMove,
  visibleSwayCheckRecipe,
} from './next-stale-rig-check.ts';
import { verifiedRigConfig, rigInputAssemblyChanges } from './next-stale-config.ts';
import { warnReplayVersion } from './next-stale-replay.ts';
import { stagedEditedRigMove } from './next-stale-rig-stage.ts';

export function adoptedPartsReplacementMove(dir: string, project: JsonObject, node: JsonObject, partsNode: JsonObject,
  retained: string, quote: ShellWord, amendedConfig: { path: string; sha256: string } | undefined, partsStale: boolean): NextMove {
  const receipt = `${retained}/${CHECK_RUN}`;
  const act = `The recorded Parts replacement superseded this rig. Retain the previous rig at ${retained}.`;
  const move = currentOutputMove(dir, 'rig', quote);
  const pending = (reason: string): NextMove => ({ ...move, command: null, act: `${act} ${reason}` });
  const root = realpathSync(dir);
  let checkArgs: string[];
  try {
    const shape = currentShapeFindings('rig', node, project)[0];
    if (shape) throw new Error(shape.message);
    checkArgs = rebuildCheckArgs(root, retained, receipt, adoptedCheckRecord(root, node, receipt));
  } catch (error) {
    const why = error instanceof RunRecordError ? error.why : error instanceof Error ? error.message : String(error);
    return pending(`REBUILD_ARGS_UNRECORDED: ${receipt}: ${why}. Obtain the original inventory-bound rig-run/2 check receipt with the recorded argv, or obtain the check arguments from the operator before rebuilding.`);
  }

  const config = amendedConfig ?? asArray(node.built_from).find(isObject);
  const verified = verifiedRigConfig(root, config);
  if (!verified) {
    const configPath = config?.path;
    return pending(`RECORD_CONFIG_MISMATCH: current.rig needs a readable, matching Parts rig config${typeof configPath === 'string' ? ` at ${configPath}` : ''}. Restore the bound config or obtain the producer config from the operator.`);
  }
  return stagedRigMove(dir, root, partsNode, partsStale, quote, { act, receipt, config: verified.path, checkArgs });
}

export function splitRigWarningMove(dir: string, project: JsonObject, node: JsonObject, finding: Finding,
  quote: ShellWord, partsStale: boolean): NextMove | undefined {
  const unstamped = finding.code === 'RIG_PARTS_INPUT_UNSTAMPED';
  if (!unstamped && finding.code !== 'CURRENT_RIG_CONFIG_AMBIGUOUS') return;
  const receipt = `${RIG_ROOT}/${CHECK_RUN}`;
  const act = `${finding.code}: ${finding.path}.`;
  const pending = (reason: string): NextMove => ({
    role: 'agent', field: finding.path, awaits: finding.path, command: null, act: `${act} ${reason}`,
  });

  try {
    const root = realpathSync(dir);
    const primary = currentRigRun(root, project);
    if (!primary || !isObject(primary.record.config) || !isObject(node.run) || typeof node.run.sha256 !== 'string') {
      return pending('RECORD_CONFIG_MISMATCH: Restore the exact inventory-bound producer run and its config binding.');
    }
    const rig = primary.record;
    const configHash = primary.record.config.sha256;
    const inputs = asArray(node.built_from).filter(isObject);
    const tiedPaths = [...new Set(inputs.filter(input => input.sha256 === configHash).map(input => String(input.path)))];
    if (tiedPaths.length > 1) {
      return pending(`The recorded config digest is tied across ${tiedPaths.map(path => JSON.stringify(path)).join(', ')}. Establish the exact producer config and distinct bindings for its named inputs before rebuilding. Replaying the same paths can retain the tie.`);
    }
    if (primary.path !== `${RIG_ROOT}/${RUN_RECORD_NAME}` || rig.command !== 'rig') {
      return pending('REBUILD_ARGS_UNRECORDED: This repair needs a split rig run and its exact bound check recipe.');
    }

    const parts = isObject(project.current) ? project.current.parts : undefined;
    if (!isObject(parts) || parts.adopted !== undefined || currentShapeFindings('parts', parts, project).length) {
      return pending(`RECORD_INPUT_CHANGED: Record the canonical Parts set at ${PARTS_ROOT} with its inventory before rebuilding.`);
    }
    const configPath = receiptInputPath(RIG_ROOT, String(primary.record.config.path));
    const config = tiedPaths[0] === configPath && builtFromNameAllowed(configPath)
      ? verifiedRigConfig(root, { path: configPath, sha256: configHash }) : undefined;
    if (!config) {
      return pending(`RECORD_CONFIG_MISMATCH: Restore the single registered producer config at ${configPath} with the SHA-256 cited by ${primary.path}.`);
    }
    const install = locateParts(root);
    const version = install && (JSON.parse(readFileSync(join(install, 'package.json'), 'utf8')) as JsonObject).version;
    if (typeof version !== 'string' || (version !== '2.69.0' && !releaseAfter(version, '2.69.0'))) {
      return pending('REBUILD_ARGS_UNRECORDED: Install rig-parts 2.69.0 or later to write the split rig Parts stamp.');
    }
    const value: Json = JSON.parse(config.bytes.toString('utf8'));
    // Match canonicalSplitRigMove: the rig receipt omits the build's mesh-gate flags.
    if (!isObject(value) || !isObject(value.meshes) || Object.keys(value.meshes).length !== 0) {
      return pending('REBUILD_ARGS_UNRECORDED: Recover the original mesh build flags before rebuilding this rig.');
    }

    const rebuild = isObject(node.rebuild) ? node.rebuild : {};
    const [entry, ...others] = asArray(rebuild.runs);
    if (rebuild.recorded !== true || others.length || !isObject(entry) || entry.path !== receipt || entry.spec !== 'rig-run/2') {
      return pending(`REBUILD_ARGS_UNRECORDED: Restore the sole bound rig-run/2 check recipe at ${receipt}.`);
    }
    const bound = boundRun(root, 'rig', node, entry);
    const { record: check } = validateRunRecord(bound.bytes, receipt, { specs: ['rig-run/2'] });
    if (!isDeepStrictEqual(entry.argv, check.argv) || !isDeepStrictEqual(rig.package, check.package)) {
      return pending(`REBUILD_ARGS_UNRECORDED: Restore the matching recorded argv and producer identity for ${receipt}.`);
    }
    const checkArgs = rebuildCheckArgs(root, RIG_ROOT, receipt, check);
    const stamp = check.parts_input;
    if (!isObject(stamp) || typeof stamp.sha256 !== 'string') {
      return pending(`REBUILD_ARGS_UNRECORDED: ${receipt} has no Parts digest for the canonical --parts path. Recover a bound check Parts stamp or confirm the intended Parts set with the operator.`);
    }
    if (receiptInputPath(posix.dirname(receipt), String(stamp.path)) !== RIG_PARTS
      || (!unstamped && (!isObject(rig.parts_input) || rig.parts_input.sha256 !== stamp.sha256
        || receiptInputPath(RIG_ROOT, String(rig.parts_input.path)) !== RIG_PARTS
        || !inputs.some(input => input.path === PARTS_ROOT && input.sha256 === parts.files_sha256)))) {
      return pending(`RECORD_INPUT_CHANGED: The split receipt bindings must agree on ${RIG_PARTS}. Confirm the intended Parts set with the operator.`);
    }

    // The current writer deduplicates paths, but will add its config-named
    // inputs and the check's reported requirements independently of the old rows.
    const newInputs: RecoveryBinding[] = [];
    for (const ref of configInputReferences(root, value)) {
      const binding = configInputBinding(root, config.path, ref, false, root);
      const { path } = binding;
      const declared = posix.normalize(posix.join(posix.dirname(config.path), ref.value));
      if (posix.isAbsolute(ref.value) || (binding.directory ?? path) !== declared
        || !builtFromNameAllowed(path) || ['scratch', RIG_ROOT, RIG_STAGE].some(output => within(path, output))
        || !inputs.some(input => input.path === path && input.sha256 === binding.sha256)
        || sha256(readFileSync(literalFile(root, path))) !== binding.sha256) {
        return pending(`RECORD_INPUT_CHANGED: Restore config.${ref.at} at ${declared} as a literal input with its recorded bytes.`);
      }
      newInputs.push({ path, sha256: binding.sha256 });
    }
    const checkInputs = [...inputs, ...asArray(parts.built_from).filter(isObject), ...asArray(parts.files).filter(isObject)];
    const checkedInputs: RecoveryBinding[] = [];
    for (const flag of CHECK_PATH_FLAGS) {
      const index = checkArgs.indexOf(flag);
      if (index === -1) continue;
      const path = checkArgs[index + 1]!.replace(/^\.\//, '');
      const digest = sha256(readFileSync(literalFile(root, path)));
      if (!checkInputs.some(input => input.path === path && input.sha256 === digest)) {
        return pending(`RECORD_INPUT_CHANGED: ${receipt} ${flag} names ${path} without matching recorded input bytes.`);
      }
      checkedInputs.push({ path, sha256: digest });
      if (flag === '--requirements') newInputs.push({ path, sha256: digest });
    }
    const tie = newInputs.find(input => input.path !== config.path && input.sha256 === configHash);
    if (tie) {
      return pending(`CURRENT_RIG_CONFIG_AMBIGUOUS: Re-recording would bind ${config.path} and ${String(tie.path)} with the same digest. Obtain distinct producer config and named input bindings before rebuilding.`);
    }
    const changes = rigInputAssemblyChanges(root, parts, config.path);
    if (changes.length) {
      return pending(`RECORD_INPUT_CHANGED: The producer config changes the recorded Parts assembly (${changes.join(', ')}). Resolve the assembly inputs before rebuilding the rig.`);
    }
    // A check stamp identifies its own Parts bytes. The new rig receipt,
    // written by Parts, will attest consumption by the new rig.
    const move = stagedRigMove(dir, root, parts, partsStale, quote, {
      act, receipt, config: config.path, checkArgs, partsDigest: { sha256: stamp.sha256, replacement: false },
    });
    const evidence = [
      { path: primary.path, sha256: node.run.sha256 },
      { path: receipt, sha256: sha256(bound.bytes) },
      { path: config.path, sha256: sha256(config.bytes) },
      ...newInputs, ...checkedInputs,
    ];
    return withRecoveryHashes(root, { ...move, field: finding.path, awaits: finding.path }, evidence, quote);
  } catch (error) {
    const detail = error instanceof RunRecordError ? error.why : error instanceof Error ? error.message : String(error);
    return pending(`REBUILD_ARGS_UNRECORDED: ${receipt}: ${detail}. Restore the exact bound receipts and inputs or obtain the original arguments from the operator.`);
  }
}

export function rigVisibleSwayMove(dir: string, project: JsonObject, projectHash: string, finding: Finding, rule: VisibleSwayRule,
  quote: ShellWord, now: number): NextMove | undefined {
  const current = project.current;
  if (rule.subject.character !== undefined || !isObject(current) || !isObject(current.rig) || !isObject(current.parts)) return;
  const inputs = asArray(current.rig.built_from).filter(isObject);
  if (inputs.some(file => typeof file.path !== 'string' || currentHash(dir, file.path) !== file.sha256)) return;
  const move = canonicalSplitRigMove(dir, project, current.rig, current.parts, finding, quote, undefined, false, false, [], true, now,
    { rule, projectHash });
  if (move) return { ...move, field: finding.path, awaits: finding.path };
}

export function canonicalSplitRigMove(dir: string, project: JsonObject, node: JsonObject, partsNode: JsonObject, finding: Finding,
  quote: ShellWord, amendedConfig: { path: string; sha256: string } | undefined, partsStale: boolean, replaced: boolean,
  warnings: Finding[], preparingRig: boolean, now: number, sway?: { rule: VisibleSwayRule; projectHash: string }): NextMove | undefined {
  if (node.adopted !== undefined || partsNode.adopted !== undefined || !isObject(node.run) || node.run.path !== `${RIG_ROOT}/${RUN_RECORD_NAME}`) return;
  try {
    if (currentShapeFindings('rig', node, project).length || currentShapeFindings('parts', partsNode, project).length) return;
    const root = realpathSync(dir);
    const { path, bytes } = boundRun(root, 'rig', node, node.run);
    const { record: rig } = validateRunRecord(bytes, path, { specs: ['rig-run/1'] });
    if (rig.command !== 'rig' || !isObject(rig.config) || !isObject(rig.parts_input) || typeof rig.parts_input.sha256 !== 'string'
      || receiptInputPath(RIG_ROOT, String(rig.parts_input.path)) !== RIG_PARTS) return;
    const inputs = asArray(node.built_from).filter(isObject);
    const priorParts = inputs.filter(input => input.path === PARTS_ROOT);
    if (priorParts.length !== 1 || (!replaced && priorParts[0]?.sha256 !== partsNode.files_sha256)) return;
    const configPath = receiptInputPath(RIG_ROOT, String(rig.config.path));
    const recordedConfigHash = rig.config.sha256;
    const configs = inputs.filter(input => input.path === configPath);
    if (configs.length !== 1 || configs[0]?.sha256 !== recordedConfigHash) return;
    // An ordinary split rebuild can use edits at the uniquely bound config path.
    // Leave edited configs to the staged producer when repairing planned physics.
    // Amendments and Parts replacement retain their existing hash requirements.
    const allowEditedConfig = !preparingRig && amendedConfig === undefined && !replaced
      && inputs.filter(input => input.sha256 === recordedConfigHash).length === 1;
    const config = verifiedRigConfig(root, amendedConfig ?? configs[0], allowEditedConfig);
    if (!config || !builtFromNameAllowed(config.path)) return;
    const configHash = sha256(config.bytes);
    const editedConfig = allowEditedConfig && configHash !== recordedConfigHash;
    if (editedConfig && !matchesCurrentPartsAssembly(root, partsNode, config.path)) return;
    // The split rig stamp omits --idle-keys and gate packing flags. With
    // meshes, default rig options make a fresh build, not an exact replay.
    const value: Json = JSON.parse(config.bytes.toString('utf8'));
    if (!isObject(value) || !isObject(value.meshes)) return;
    const hasMeshes = Object.keys(value.meshes).length !== 0;
    if (hasMeshes && (partsStale || replaced || amendedConfig !== undefined || preparingRig)) return;

    const { receipt, bytes: checkBytes, check } = boundSplitCheck(root, node, rig);
    const checkArgs = rebuildCheckArgs(root, RIG_ROOT, receipt, check);
    if (hasMeshes) {
      const staged = stagedEditedRigMove(dir, project, node, partsNode, quote, now, true);
      if (staged) {
        const command = staged.runnable_command ?? staged.command;
        return command === null ? staged : { ...staged, command: null, runnable_command: command };
      }
      const build = stagedRigMove(dir, root, partsNode, partsStale, quote, {
        act: `${staleOutputReason('rig', finding)}. Build with the installed rig defaults and the recorded check arguments. The split rig receipt does not capture the original idle-key and gate packing options.`,
        receipt, config: config.path, checkArgs, partsDigest: { sha256: rig.parts_input.sha256, replacement: false },
      });
      if (build.command === null) return build;
      warnReplayVersion('rig', receipt, check, partsPackage, warnings);
      const checked = withRecoveryHashes(root, build, [
        { path, sha256: sha256(bytes) },
        { path: receipt, sha256: sha256(checkBytes) },
        { path: config.path, sha256: configHash },
      ], quote);
      return { ...checked, command: null, runnable_command: checked.command! };
    }
    const replacement = isObject(partsNode.replacement) ? partsNode.replacement : undefined;
    const digest = replaced ? replacement?.result_sha256 : rig.parts_input.sha256;
    if (typeof digest !== 'string') return;
    const swayRecipe = sway && visibleSwayCheckRecipe(root, project, node, checkArgs, receipt, check, sway.rule, quote);
    const act = sway ? `${finding.code}: Recheck the rig with the active owner's visible-sway requirement.`
      : replaced ? 'The recorded Parts replacement superseded this rig.' : `${staleOutputReason('rig', finding)}.`;
    const move = stagedRigMove(dir, root, partsNode, partsStale, quote, { act, receipt, config: config.path, checkArgs,
      partsDigest: { sha256: digest, replacement: replaced }, prepareCheck: swayRecipe?.prepareCheck });
    if (move.command !== null) warnReplayVersion('rig', receipt, check, partsPackage, warnings);
    return editedConfig || sway ? withRecoveryHashes(root, move, [
      { path, sha256: sha256(bytes) },
      { path: receipt, sha256: sha256(checkBytes) },
      { path: config.path, sha256: configHash },
      ...(sway ? [{ path: 'project.json', sha256: sway.projectHash }, ...swayRecipe!.evidence] : []),
    ], quote) : move;
  } catch { /* Preserve the manual rebuild guidance when the split recipe cannot be verified. */ }
}
