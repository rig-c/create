// Rebuild an assembly, recover an adopted Parts set or guide replacement replay.

import { accessSync, constants } from 'node:fs';
import { basename, dirname, join, posix } from 'node:path';
import { assemblyConfigChanges } from '@rig-c/parts/assembly-reading';
import partsPackage from '@rig-c/parts/package.json';
import { lstatSync, readFileSync, realpathSync, withExternalCheckRead } from './check-reads.ts';
import { asArray, isObject, type Finding } from './check.ts';
import { literalFile } from './choices.ts';
import {
  RUN_RECORD_NAME,
  builtFromNameAllowed,
  currentShapeFindings,
  isRunRecordFile,
  partsAssemblyManifest,
  partsConfigPath,
  partsReplacementChain,
  sha256,
} from './current.ts';
import { ledgerRows, liveRows } from './fix-ledger.ts';
import type { NextMove } from './next.ts';
import { partsCheckFindings, partsCheckRecord } from './parts-check.ts';
import { locateParts } from './parts-sections.ts';
import { assertCleanProjectStep, trackedProjectStepPaths } from './project-step-commit.ts';
import { Refusal } from './refusal.ts';
import { trackableBoundPaths } from './structure.ts';
import { assembleInputPaths, assembleWrapperPngBindings, RunRecordError, validateRunRecord } from './run-record.ts';
import type { Json, JsonObject } from './templates.ts';
import {
  type ShellWord,
  PARTS_ROOT,
  PARTS_STAGE,
  currentOutputMove,
  adoptedOutputPath,
  inDirectory,
  within,
  receiptInputPath,
  staleOutputReason,
  assemblePathArg,
} from './next-stale-output.ts';
import {
  boundRun,
  literalRecoveryTree,
  matchesRecoveryFile,
  requireRecoveryRun,
  withRecoveryHashes,
} from './next-stale-receipts.ts';

const PARTS_CHECK = 'check/parts-check.json';

function assembleInputArgs(root: string, receipt: string, run: JsonObject, builtFrom: JsonObject[]) {
  const protectedRoots = [PARTS_ROOT, PARTS_STAGE];
  const allowed = (path: string) => !path.startsWith('..') && builtFromNameAllowed(path)
    && !protectedRoots.some(out => within(path, out));
  const verifyFile = (label: string, path: string) => {
    try { literalFile(root, path); }
    catch { throw new Error(`${receipt} binds ${label} at ${path}; restore that literal project file before rebuilding Parts`); }
  };
  const inputs = new Map<string, string>();
  const inputArgs: string[] = [];
  for (const entry of asArray(run.inputs).filter(isObject)) {
    const role = String(entry.role);
    const candidates = Object.values(assembleInputPaths(posix.dirname(receipt), String(entry.path), role));
    // Compare the receipt to the old record, then check the live path separately. A changed
    // input is the reason for rebuilding, so its bytes need not match the old digest.
    const matches = builtFrom.filter(input => input.sha256 === entry.sha256 && typeof input.path === 'string'
      && candidates.includes(input.path));
    const path = matches.length === 1 ? String(matches[0]!.path) : undefined;
    if (path === undefined || !allowed(path)) {
      throw new Error(`${receipt} has no unique safe built_from binding for the ${role} input ${String(entry.path)}; recover that binding before rebuilding Parts`);
    }
    const wrapper = role !== 'source' && posix.basename(path) === 'layers.json';
    if (role !== 'source' && !wrapper && posix.extname(path).toLowerCase() !== '.psd') {
      throw new Error(`${receipt} binds ${role} at ${path}, which is neither layers.json nor a PSD; obtain the assemble input from the operator`);
    }
    verifyFile(role === 'source' ? 'the source painting' : `the ${role} run`, path);
    inputs.set(role, path);
    inputArgs.push(`--${role}`, assemblePathArg(wrapper ? posix.dirname(path) : path));
  }
  if ([...inputs].some(([role, path]) => role !== 'source' && posix.basename(path) === 'layers.json')
    && !Array.isArray(run.wrapper_pngs)) {
    throw new Error(`${receipt} does not bind the wrapper PNGs; obtain the assemble inputs from the operator before rebuilding Parts`);
  }
  const wrapperPngs = assembleWrapperPngBindings(run, `${receipt}.wrapper_pngs`, inputs, protectedRoots);
  for (const binding of wrapperPngs) {
    if (!builtFrom.some(input => input.path === binding.path && input.sha256 === binding.sha256)) {
      throw new Error(`${receipt} binds ${binding.path}, which has no matching built_from entry; recover that binding before rebuilding Parts`);
    }
    verifyFile('a wrapper PNG', binding.path);
  }
  return { args: inputArgs, inputs: [...inputs.values(), ...wrapperPngs.map(binding => binding.path)] };
}

function freshPartsStage(root: string): string | undefined {
  try { accessSync(root, constants.W_OK | constants.X_OK); }
  catch { return 'Restore write access to the project root before rebuilding and recording Parts.'; }
  const out = join(root, dirname(PARTS_STAGE));
  try {
    if (realpathSync(out) !== out || !lstatSync(out).isDirectory()) throw new Error('not a literal directory');
    accessSync(out, constants.W_OK | constants.X_OK);
  } catch {
    return `Restore write access to the literal ${dirname(PARTS_STAGE)}/ directory before rebuilding Parts.`;
  }
  try {
    lstatSync(join(root, PARTS_STAGE));
    return `Preserve the occupied ${PARTS_STAGE} at an unused path before rebuilding.`;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      return `Verify that ${PARTS_STAGE} is available as a fresh staging directory before rebuilding.`;
    }
  }
}

export function canonicalAssembleMove(dir: string, project: JsonObject, node: JsonObject, finding: Finding, quote: ShellWord, now: number,
  rigInput?: { config: string; changes: string[] }): NextMove | undefined {
  const field = finding.path;
  const act = `${staleOutputReason('parts', finding)}.`;
  const pending = (why: string): NextMove => ({ role: 'agent', field, awaits: field, command: null, act: `${act} ${why}` });
  const receipt = `${PARTS_ROOT}/${RUN_RECORD_NAME}`;
  if (node.adopted !== undefined || !isObject(node.run) || node.run.path !== receipt || currentShapeFindings('parts', node, project).length) return;

  try {
    const root = realpathSync(dir);
    const { bytes } = boundRun(root, 'parts', node, node.run);
    const { record: run } = validateRunRecord(bytes, receipt, { specs: ['rig-run/1'], allowAssembleInputs: true });
    if (run.command !== 'assemble' || !Array.isArray(run.inputs)) return;

    const { args, inputs } = assembleInputArgs(root, receipt, run, asArray(node.built_from).filter(isObject));
    const config = partsConfigPath(root, node);
    if (!config || !builtFromNameAllowed(config) || within(config, PARTS_ROOT) || within(config, PARTS_STAGE)) {
      return pending(`${receipt} has no unique safe assemble config binding; obtain the producer config before rebuilding Parts.`);
    }
    let file: string;
    let spec: Json;
    let configSha256: string;
    try {
      file = literalFile(root, config);
      const bytes = readFileSync(file);
      spec = JSON.parse(bytes.toString('utf8')) as Json;
      configSha256 = sha256(bytes);
    } catch {
      return pending(`${receipt} binds the assemble config at ${config}; restore a readable literal config there before rebuilding Parts.`);
    }
    const manifest = partsAssemblyManifest(root, node);
    if (!manifest?.assembly_config || !isObject(spec) || !isObject(spec.assemble)) {
      return pending(`${receipt} does not establish the effective assemble options; restore the inventory-bound Parts assembly reading and config before rebuilding.`);
    }
    const sidecar = asArray(node.files).filter(isObject).find(output =>
      output.path === `${PARTS_ROOT}/rig/cut_material_sources.json`
      || output.path === `${PARTS_ROOT}/rig/figure_rig.png`
      || output.path === `${PARTS_ROOT}/render/figure_rig.png`);
    if (spec.requirements !== undefined || sidecar) {
      return pending(`${sidecar?.path ?? config} indicates requirements-dependent assembly; preserve the existing evidence and obtain the requirements arguments before rebuilding.`);
    }
    if (manifest.alternates?.length || asArray(spec.assemble.alternates).length) {
      return pending(`${receipt} does not bind alternate assemble arguments; obtain them before rebuilding Parts with alternates.`);
    }
    const install = locateParts(root);
    const installed: Json = install === null ? null : JSON.parse(readFileSync(join(install, 'package.json'), 'utf8'));
    if (!isObject(run.package) || run.package.version !== partsPackage.version
      || !isObject(installed) || installed.version !== partsPackage.version) {
      return pending(`${receipt} was produced by a different Parts version; verify the assemble options with that producer before rebuilding.`);
    }
    const changed = withExternalCheckRead(() => assemblyConfigChanges(file, manifest));
    // Parts reads motion_seams only from the config. A sole delta there does not
    // hide an assemble CLI override, and the changed hashes establish a file edit.
    const editedMotionSeams = changed.length === 1 && changed[0] === 'motion_seams'
      && isObject(run.config) && run.config.sha256 !== configSha256;
    if (changed.length > 0 && !editedMotionSeams) {
      return pending(`${config} does not match the recorded assembly reading (${changed.join(', ')}); confirm any config edits or CLI overrides before rebuilding Parts.`);
    }

    // The rig-only seam edit needs a new assembly stamped from the rig input.
    // Other differences may reflect overrides or a changed assemble plan.
    let rebuildConfig = config;
    if (rigInput) {
      const { config: candidate, changes } = rigInput;
      if (changes.length !== 1 || changes[0] !== 'motion_seams' || changed.length > 0
        || !builtFromNameAllowed(candidate) || within(candidate, PARTS_ROOT) || within(candidate, PARTS_STAGE)) {
        return pending('Align the assemble and rig inputs, then assemble, check and record Parts before building the rig.');
      }
      const rigSpec: Json = JSON.parse(readFileSync(literalFile(root, candidate), 'utf8'));
      if (!isObject(rigSpec) || !isObject(rigSpec.assemble) || asArray(rigSpec.assemble.alternates).length) {
        return pending(`Obtain the assemble arguments for ${candidate}, then assemble, check and record Parts before building the rig.`);
      }
      rebuildConfig = candidate;
    }

    const problems: Finding[] = [];
    if (node.ledger !== undefined || liveRows(ledgerRows(project, problems, now) ?? [], now).length || problems.length) {
      return pending('Obtain the fix-ledger report for the new build and bind it with record parts --ledger-report.');
    }
    const occupied = freshPartsStage(root);
    if (occupied) return pending(occupied);

    assertCleanProjectStep(root, ['project.json']);
    assertCleanProjectStep(root, trackedProjectStepPaths(root, [PARTS_ROOT]));
    assertCleanProjectStep(root, trackableBoundPaths(root, [rebuildConfig, ...inputs], { allowPartsOutputs: true }), true);
    const gitignore = join(root, '.gitignore');
    if (lstatSync(gitignore, { throwIfNoEntry: false })?.isFile() && /^\/outputs\/\r?$/m.test(readFileSync(gitignore, 'latin1'))) {
      assertCleanProjectStep(root, ['.gitignore']);
    }
    const assemble = ['rig-parts', 'assemble', ...args, '--config', assemblePathArg(rebuildConfig), '--out', PARTS_STAGE].map(quote).join(' ');
    const check = `rig-parts check-parts --parts ${PARTS_STAGE}/rig --out ${PARTS_STAGE}/check`;
    const prepare = inDirectory(join(root, dirname(PARTS_STAGE)),
      `test -w .. && test -x .. && test -w . && test -x . && mkdir -- ${quote(basename(PARTS_STAGE))}`, quote);
    const produce = inDirectory(root, `${assemble} && ${check}`, quote);
    const record = currentOutputMove(root, 'parts', quote, assemblePathArg(rebuildConfig)).command;
    return { role: 'producer', field, awaits: field, command: `${prepare} && ${produce} && ${record}`,
      act: `${act} Rebuild from the recorded assemble inputs using ${rebuildConfig}, check ${PARTS_STAGE}/rig, then record the green Parts. Recover any separately supplied requirements before attempting to repeat their gates.` };
  } catch (error) {
    if (error instanceof Refusal) return pending(`${error.code}: ${error.message}`);
    const why = error instanceof RunRecordError ? `${error.path}: ${error.why}` : error instanceof Error ? error.message : String(error);
    return pending(`${why}. Restore the bound inputs or obtain the assemble arguments from the operator.`);
  }
}

export function stagedAdoptedPartsMove(dir: string, project: JsonObject, node: JsonObject, quote: ShellWord, now: number): NextMove {
  const move = currentOutputMove(dir, 'parts', quote);
  const pending = (reason: string): NextMove => ({ ...move, command: null, act: reason });
  const chain = partsReplacementChain(node);
  if (chain.length > 1) {
    return pending('REBUILD_ARGS_UNRECORDED: current.parts.replacement retains source and result digests but no ordered, verified colour edit or depth prepare/bind/apply recipe for a newly assembled basis. Recover the original change inputs before replacing any Parts record.');
  }
  const retained = adoptedOutputPath('parts', node);
  if (!retained || currentShapeFindings('parts', node, project).length > 0) {
    return pending('RECORD_ADOPT_SOURCE_INVALID: restore the exact numbered current.parts inventory before recording a producer set.');
  }
  const root = realpathSync(dir);
  try { lstatSync(join(root, PARTS_STAGE)); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return pending(`REBUILD_ARGS_UNRECORDED: current.parts does not establish a runnable assemble recipe. Supply ${PARTS_STAGE} with a matching producer payload, its assemble receipt, retained inputs and a green Parts check.`);
    }
    return pending(`RECORD_FROM_INVALID: inspect the literal staging directory ${PARTS_STAGE}.`);
  }

  try {
    const staged = literalRecoveryTree(root, PARTS_STAGE);
    const stagedByPath = new Map(staged.map(file => [file.path, file]));
    for (const file of asArray(node.files).filter(isObject)) {
      const path = String(file.path);
      const plateRoot = `${posix.dirname(retained)}/plate-assemble`;
      const leaf = within(path, plateRoot) ? path.slice(plateRoot.length + 1)
        : path === `${retained}/recomposite_rig.png` ? 'render/recomposite_rig.png' : `rig/${path.slice(retained.length + 1)}`;
      const target = stagedByPath.get(`${PARTS_STAGE}/${leaf}`);
      if (!matchesRecoveryFile(root, path, file.sha256)
        || (!isRunRecordFile(path) && (target?.sha256 !== file.sha256 || target.bytes !== file.bytes))) {
        throw new Error(`${path} is missing, changed, or has no byte-identical staged counterpart`);
      }
    }

    const checkPath = `${PARTS_STAGE}/${PARTS_CHECK}`;
    const { record, receipt } = requireRecoveryRun(root, PARTS_STAGE, staged, RUN_RECORD_NAME, 'rig-run/1', [checkPath]);
    if (record.command !== 'assemble' || !Array.isArray(record.inputs) || !stagedByPath.has(`${PARTS_STAGE}/rig/parts.json`)) {
      throw new Error(`${receipt.path} must record assemble and the source and full inputs`);
    }
    const config = record.config as JsonObject;
    const configPath = receiptInputPath(PARTS_STAGE, String(config.path));
    const allowedBinding = (path: string, digest: Json | undefined) => builtFromNameAllowed(path)
      && !within(path, PARTS_STAGE) && !within(path, PARTS_ROOT) && matchesRecoveryFile(root, path, digest);
    if (!allowedBinding(configPath, config.sha256)) throw new Error(`${configPath} must match the staged assemble config binding`);
    const inputs = new Map<string, string>();
    for (const input of record.inputs.filter(isObject)) {
      const role = String(input.role);
      // Only the modern output-relative file bindings are unambiguous here.
      const path = receiptInputPath(PARTS_STAGE, String(input.path));
      if (!allowedBinding(path, input.sha256)) throw new Error(`${path} must match the staged assemble ${role} binding`);
      inputs.set(role, path);
    }
    if ([...inputs.values()].some(path => posix.basename(path) === 'layers.json') && !Array.isArray(record.wrapper_pngs)) {
      throw new Error(`${receipt.path}.wrapper_pngs is required to verify the staged assemble's consumed PNGs`);
    }
    for (const binding of assembleWrapperPngBindings(record, `${receipt.path}.wrapper_pngs`, inputs, [PARTS_ROOT, PARTS_STAGE])) {
      if (!allowedBinding(binding.path, binding.sha256)) throw new Error(`${binding.path} must match the staged assemble wrapper PNG binding`);
    }
    const report = stagedByPath.get(checkPath);
    const bytes = readFileSync(literalFile(root, checkPath));
    if (!report || sha256(bytes) !== report.sha256) throw new Error(`${checkPath} changed while reading staging`);
    const checked = partsCheckRecord(root, checkPath, `${PARTS_STAGE}/rig`, checkPath, () => bytes);
    if ('refusal' in checked) return pending(`${checked.refusal.code}: ${checked.refusal.message}`);
    const [check] = partsCheckFindings(root, checked.record, checkPath, true, () => bytes);
    if (check) return pending(`${check.code}: ${check.message}`);
    const ledgerProblems: Finding[] = [];
    const rows = ledgerRows(project, ledgerProblems, now) ?? [];
    if (ledgerProblems.length) return pending(`${ledgerProblems[0]!.code}: ${ledgerProblems[0]!.message}`);
    if (liveRows(rows, now).length) {
      return pending('CURRENT_PARTS_LEDGER_REPORT_MISSING: current.parts needs a matching fix-ledger report before recording this staged set.');
    }
    const recordMove = currentOutputMove(root, 'parts', quote, assemblePathArg(configPath));
    return withRecoveryHashes(root, { ...recordMove,
      act: 'Record the staged assemble and green check after verifying its retained inputs and byte-identical numbered Parts payload.' }, [receipt, report], quote);
  } catch (error) {
    const why = error instanceof RunRecordError ? `${error.path}: ${error.why}` : (error as Error).message;
    return pending(`RECORD_RUN_INVALID: ${why}. Supply and verify the staged assemble and its green check before replacing current.parts.`);
  }
}

export function partsReplacementRebuildMove(dir: string, node: JsonObject, finding: Finding, quote: ShellWord): NextMove {
  const target = `${PARTS_ROOT}.next`;
  const replacement = node.replacement as JsonObject;
  const config = isObject(replacement.assembly_config) && typeof replacement.assembly_config.path === 'string'
    ? replacement.assembly_config.path : undefined;
  const assemble = currentOutputMove(dir, 'parts', quote, config ?? '<assemble-config.json>');
  const reapply = partsReplacementChain(node).filter(entry => isObject(entry.replacement)).map(entry => {
    const change = entry.replacement as JsonObject;
    return change.change === 'depth' ? 'rig-parts depth-apply --source-sha256 <current Parts tree digest> (use replacementTreeDigest from @rig-c/parts/replace-parts on the newly recorded outputs/parts/rig, without result mode; stage the produced bundle’s set directory)' : 'rig-parts replace-parts';
  }).join(', then ');
  const inputs = config === undefined ? 'the original assemble config and inputs' : `${quote(config)} and the original assemble inputs`;
  const act = [
    `${staleOutputReason('parts', finding)}. Preserve the existing Parts tree and replacement receipts at an unused backup path.`,
    `Re-assemble with ${inputs}, run rig-parts check-parts in ${target}, then record the assemble with ${assemble.command}.`,
    `Re-apply the recorded changes in order: ${reapply}. Obtain the original arguments and regenerate inputs for the newly recorded Parts set as needed.`,
    `For each step, stage the new set under ${target}/rig, run rig-parts check-parts with output under ${target}/check, and run rig-create record parts ${quote(dir)} --from ${target} --replacement-record <staged receipt> before starting the next step or rebuilding the rig. For <staged receipt>, use the replacement_record path in ${target}/rig/parts.json, resolved from ${target}/rig and passed relative to the project.`,
  ].join(' ');
  return { role: 'agent', field: finding.path, awaits: finding.path, command: null, act };
}
