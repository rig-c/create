// Rebuild split rigs from recorded Parts, including replacements and visible-sway requests.
import partsPackage from '@rig-c/parts/package.json';
import { realpathSync, readFileSync } from './check-reads.ts';
import { asArray, isObject, type Finding } from './check-context.ts';
import {
  RUN_RECORD_NAME,
  builtFromNameAllowed,
  currentHash,
  currentShapeFindings,
  matchesCurrentPartsAssembly,
  sha256,
  currentRigRun,
} from './current.ts';
import type { NextMove } from './next-report.ts';
import { RunRecordError, validateRunRecord } from './run-record.ts';
import type { JsonObject } from './templates.ts';
import type { VisibleSwayRule } from './visible-sway.ts';
import {
  type ShellWord,
  RIG_ROOT,
  PARTS_ROOT,
  RIG_PARTS,
  CHECK_RUN,
  currentOutputMove,
  receiptInputPath,
  staleOutputReason,
  RIG_STAGE,
  within,
} from './next-stale-output.ts';
import { boundRun, withRecoveryHashes } from './next-stale-receipts.ts';
import {
  adoptedCheckRecord,
  boundSplitCheck,
  stagedRigMove,
  CHECK_PATH_FLAGS,
  rebuildCheckArgs,
  visibleSwayCheckRecipe,
} from './next-stale-rig-check.ts';
import { warnReplayVersion } from './next-stale-replay.ts';
import { stagedEditedRigMove } from './next-stale-rig-stage.ts';
import { join, posix } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { locateParts } from './parts-sections.ts';
import { rigInputAssemblyChanges, verifiedRigConfig } from './next-stale-config.ts';
import { decodeRecordObject } from './record-json.ts';
import { checkedSelectors, splitReplayInputs, splitRepairVersion, verifySwayEvidence } from './next-stale-rig-split-inputs.ts';

function decodeSplitRigConfig(root: string, binding: JsonObject | undefined, allowEditedBytes = false) {
  const config = verifiedRigConfig(root, binding, allowEditedBytes);
  if (!config) return;
  try {
    return { ...config, value: decodeRecordObject(config.bytes) };
  } catch {
    // The caller retains its config-mismatch or manual-rebuild route.
    return undefined;
  }
}

function splitCheckArgs(root: string, rig: string, receipt: string, record: JsonObject): string[] {
  return checkedSelectors(rebuildCheckArgs(root, rig, receipt, record));
}

function verifiedSwayCheckRecipe(root: string, project: JsonObject, node: JsonObject, args: string[],
  receipt: string, check: JsonObject, rule: VisibleSwayRule, quote: ShellWord) {
  // The recipe replaces --requirements in place. Validate its original source.
  const originalArgs = [...args];
  const recipe = visibleSwayCheckRecipe(root, project, node, args, receipt, check, rule, quote);
  verifySwayEvidence(root, originalArgs, recipe.evidence, RIG_ROOT);
  return recipe;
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
    if (!primary || !isObject(primary.record.config) || typeof primary.record.config.sha256 !== 'string'
      || !isObject(node.run) || typeof node.run.sha256 !== 'string') {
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
      ? decodeSplitRigConfig(root, { path: configPath, sha256: configHash }) : undefined;
    if (!config) {
      return pending(`RECORD_CONFIG_MISMATCH: Restore the single registered producer config at ${configPath} with the SHA-256 cited by ${primary.path}.`);
    }
    const install = locateParts(root);
    if (!install || !splitRepairVersion(readFileSync(join(install, 'package.json')))) {
      return pending('REBUILD_ARGS_UNRECORDED: Install rig-parts 2.69.0 or later to write the split rig Parts stamp.');
    }
    const value = config.value;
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
    const checkArgs = splitCheckArgs(root, RIG_ROOT, receipt, check);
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

    const replayInputs = splitReplayInputs(root, config, configHash, inputs, parts, receipt, checkArgs,
      CHECK_PATH_FLAGS, path => builtFromNameAllowed(path) && !['scratch', RIG_ROOT, RIG_STAGE].some(out => within(path, out)));
    if (typeof replayInputs === 'string') return pending(replayInputs);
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
      ...replayInputs,
    ];
    return withRecoveryHashes(root, { ...move, field: finding.path, awaits: finding.path }, evidence, quote);
  } catch (error) {
    const detail = error instanceof RunRecordError ? error.why : error instanceof Error ? error.message : String(error);
    return pending(`REBUILD_ARGS_UNRECORDED: ${receipt}: ${detail}. Restore the exact bound receipts and inputs or obtain the original arguments from the operator.`);
  }
}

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
    checkArgs = splitCheckArgs(root, retained, receipt, adoptedCheckRecord(root, node, receipt));
  } catch (error) {
    const why = error instanceof RunRecordError ? error.why : error instanceof Error ? error.message : String(error);
    return pending(`REBUILD_ARGS_UNRECORDED: ${receipt}: ${why}. Obtain the original inventory-bound rig-run/2 check receipt with the recorded argv, or obtain the check arguments from the operator before rebuilding.`);
  }

  const config = amendedConfig ?? asArray(node.built_from).find(isObject);
  const verified = decodeSplitRigConfig(root, config);
  if (!verified) {
    const configPath = config?.path;
    return pending(`RECORD_CONFIG_MISMATCH: current.rig needs a readable, matching Parts rig config${typeof configPath === 'string' ? ` at ${configPath}` : ''}. Restore the bound config or obtain the producer config from the operator.`);
  }
  return stagedRigMove(dir, root, partsNode, partsStale, quote, { act, receipt, config: verified.path, checkArgs });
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
    const config = decodeSplitRigConfig(root, amendedConfig ?? configs[0], allowEditedConfig);
    if (!config || !builtFromNameAllowed(config.path)) return;
    const configHash = sha256(config.bytes);
    const editedConfig = allowEditedConfig && configHash !== recordedConfigHash;
    if (editedConfig && !matchesCurrentPartsAssembly(root, partsNode, config.path)) return;
    // The split rig stamp omits --idle-keys and gate packing flags. With
    // meshes, default rig options make a fresh build, not an exact replay.
    const value = config.value;
    if (!isObject(value) || !isObject(value.meshes)) return;
    const hasMeshes = Object.keys(value.meshes).length !== 0;
    if (hasMeshes && (partsStale || replaced || amendedConfig !== undefined || preparingRig)) return;

    const { receipt, bytes: checkBytes, check } = boundSplitCheck(root, node, rig);
    const checkArgs = splitCheckArgs(root, RIG_ROOT, receipt, check);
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
    const swayRecipe = sway && verifiedSwayCheckRecipe(root, project, node, checkArgs, receipt, check, sway.rule, quote);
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
