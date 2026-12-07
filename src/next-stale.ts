import { accessSync, constants } from 'node:fs';
import { basename, dirname, join, posix, relative, resolve, sep } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { assemblyConfigChanges } from '@rig-c/parts/assembly-reading';
import { REQUIREMENTS_SPEC } from '@rig-c/parts/src/requirements.ts';
import corePackage from '@rig-c/core/package.json';
import partsPackage from '@rig-c/parts/package.json';
import { collectAmendments } from './amend.ts';
import { lstatSync, readFileSync, realpathSync, withExternalCheckRead } from './check-reads.ts';
import { asArray, isObject, type Finding } from './check.ts';
import { literalFile } from './choices.ts';
import { configInputBinding, configInputReferences, releaseAfter } from './config-inputs.ts';
import { CURRENT_DIRECTION_PATH, DIRECTION_MOTION_SEAMS_SINCE } from './current-direction.ts';
import { MOTION_SEAMS_REQUEST_SPEC } from './direction-motion-seams.ts';
import { CURRENT_KINDS, RUN_RECORD_NAME, adoptedRigInventoryProblem, builtFromNameAllowed, currentHash, currentMotionSetBinding, currentRigConfigBinding, currentRigFileBinding, currentRigRun, currentShapeFindings, isMotionFramesReport, isRunRecordFile, matchesCurrentPartsAssembly, outputRoot, partsAssemblyManifest, partsConfigPath, partsReplacementChain, sha256, supersededByPartsReplacement, treeFiles, type CurrentKind } from './current.ts';
import { directionJson } from './direction.ts';
import { ledgerRows, liveRows } from './fix-ledger.ts';
import { jobRuntimeExecArgv } from './job-writer.ts';
import { motionLoopSeamFindings, readMotionLoopSeamPolicy } from './motion-loop-seam.ts';
import { compareMotionPlanFacts, motionPlanFactsAt } from './motion-plan.ts';
import type { NextMove, NextReport } from './next.ts';
import { compareVersions, exactVersion } from './package-upgrades.ts';
import { partsCheckFindings, partsCheckRecord } from './parts-check.ts';
import { loadPartsSource, locateParts } from './parts-sections.ts';
import { partsReplacementApi } from './record-replacement.ts';
import { assertCleanProjectStep, trackedProjectStepPaths } from './project-step-commit.ts';
import { Refusal } from './refusal.ts';
import { trackableBoundPaths } from './structure.ts';
import { checkRigReport, parseRigCheckReport, RIG_CHECK_REPORT_FILE, RIG_CHECK_REPORT_SPEC } from './rig-check-report.ts';
import { assembleInputPaths, assembleWrapperPngBindings, RunRecordError, validateRunRecord } from './run-record.ts';
import { CURRENT_SCENE_PATH, CURRENT_SCENE_SPEC, partsSceneBuildPath, sceneBinding, sceneBytes } from './scene.ts';
import type { Json, JsonObject } from './templates.ts';
import type { VisibleSwayRule } from './visible-sway.ts';

type ShellWord = (value: string) => string;

const CURRENT_OUTPUT_PREPARATION: Record<CurrentKind, string> = {
  parts: 'assemble and check the parts with the producer config',
  rig: 'build and check the rig with the producer config',
  motion: 'render the motion from the recorded rig',
  direction: 'write the current scene and direction specs, run rig-create scene stage-compose for the Parts scene, then run rig-parts compose',
};

const DEFAULT_RIG_CONFIG = 'specs/rig/config.json';
const RIG_ROOT = outputRoot('rig');
const RIG_STAGE = `${RIG_ROOT}.next`;
const PARTS_ROOT = outputRoot('parts');
const PARTS_STAGE = `${PARTS_ROOT}.next`;
const RIG_PARTS = `${PARTS_ROOT}/rig`;
const CHECK_RUN = 'check/check-run.json';

export function currentOutputMove(dir: string, kind: CurrentKind, quote: ShellWord, config = DEFAULT_RIG_CONFIG): NextMove {
  const field = `current.${kind}`;
  const from = `${outputRoot(kind)}.next`;
  const source = kind === 'parts' || kind === 'rig' ? ` --config ${quote(config)}`
    : kind === 'direction' ? ` --direction ${CURRENT_DIRECTION_PATH}` : '';
  return { role: 'agent', field, awaits: field,
    command: `rig-create record ${kind} ${quote(dir)} --from ${from}${source}`,
    act: `Prepare ${from} before recording: ${CURRENT_OUTPUT_PREPARATION[kind]}.` };
}

const CANONICAL_INPUTS: Readonly<Record<CurrentKind, readonly CurrentKind[]>> = {
  parts: [], rig: [], motion: ['rig'], direction: ['rig', 'motion'],
};

function adoptedOutputPath(kind: CurrentKind, node: JsonObject): string | undefined {
  const version = isObject(node.adopted) ? node.adopted.version : undefined;
  if (typeof version !== 'number' || !Number.isSafeInteger(version) || version < 1) return undefined;
  const subdir = { parts: 'out', rig: 'out', motion: 'idle', direction: 'compose' }[kind];
  return `outputs/v${version}/${subdir}`;
}

/** Verify the adopted rig's entire recorded product inventory, including its images and compiled build. */
export function adoptedRigInventoryMatches(dir: string, project: JsonObject, rig: JsonObject): boolean {
  return adoptedRigInventoryProblem(dir, project, rig) === undefined;
}

function inDirectory(dir: string, step: string, quote: ShellWord): string {
  const cwd = quote(dir);
  return `(cd -P ${cwd} && test "$PWD" = ${cwd} && ${step})`;
}

function hasStagedOut(argv: string[], spec: 'rig-run/2' | 'rig-run/3' | 'rigc-run/2'): boolean {
  if (spec === 'rigc-run/2') {
    // Core accepts both flag spellings and refuses a flag token as another flag's value.
    const outs = argv.flatMap((arg, i) => arg === '--out' ? [argv[i + 1]] : arg.startsWith('--out=') ? [arg.slice(6)] : []);
    return !argv.includes('--') && outs.length === 1 && outs[0] === '.';
  }

  // Parts only accepts separate flag/value pairs. Its check parser strips switches before reading the pairs.
  const check = argv[0] === 'check';
  const switches = new Set(['--seam-pairs', '--keep-stills', '--all-sets', '--no-extremes', check ? '--json' : '--loop']);
  const args = argv.slice(1).filter(arg => !check || !switches.has(arg));
  let out: string | undefined;
  for (let i = 0; i < args.length; i++) {
    const flag = args[i]!;
    if (switches.has(flag)) continue;
    const value = args[++i];
    if (!flag.startsWith('--') || flag === '--' || flag.includes('=') || value === undefined || value.startsWith('--')) return false;
    if (flag === '--out') {
      if (out !== undefined) return false;
      out = value;
    }
  }
  return out === '.';
}

function boundRun(dir: string, kind: CurrentKind, node: JsonObject, binding: Json | undefined): { path: string; bytes: Buffer } {
  const root = `${outputRoot(kind)}/`;
  if (!isObject(binding) || typeof binding.path !== 'string' || !binding.path.startsWith(root) || !isRunRecordFile(binding.path)
    || !asArray(node.files).some(file => isObject(file) && file.path === binding.path && file.sha256 === binding.sha256)) {
    throw new Error('the run is not bound to the recorded output inventory');
  }
  const { path } = binding;
  let bytes: Buffer;
  try { bytes = readFileSync(literalFile(dir, path)); }
  catch { throw new Error(`${path} is missing or is not a literal file`); }
  if (sha256(bytes) !== binding.sha256) throw new Error(`${path} no longer matches its recorded sha256`);
  return { path, bytes };
}

function recordConfig(dir: string, kind: CurrentKind, node: JsonObject): string | undefined {
  try {
    const { path, bytes } = boundRun(dir, kind, node, node.run);
    const { record } = validateRunRecord(bytes, path, { allowAssembleInputs: kind === 'parts' });
    if (!isObject(record.config)) return;
    const { path: config, sha256 } = record.config;
    const fromRun = posix.join(posix.dirname(path), String(config));
    const inputs = asArray(node.built_from).filter(isObject).filter(input => input.sha256 === sha256);
    // Old Parts receipts also used paths relative to the project working directory.
    const match = inputs.find(input => input.path === fromRun) ?? inputs.find(input => input.path === config);
    if (typeof match?.path === 'string') return match.path;
  } catch { /* The operator must name the config when its binding cannot be recovered. */ }
}

function isPartsRigConfig(dir: string, path: string, bytes?: Buffer): boolean {
  try {
    const value: Json = JSON.parse((bytes ?? readFileSync(literalFile(dir, path))).toString('utf8'));
    if (!isObject(value)) return false;
    const partsDir = locateParts(dir);
    if (partsDir === null) return false;
    const parser = loadPartsSource(partsDir, 'src/config.ts') as { parseConfig?: (raw: JsonObject) => unknown };
    if (typeof parser.parseConfig !== 'function') return false;
    parser.parseConfig(value);
    return true;
  } catch {
    return false;
  }
}

/** Latest rigging amendment after `rig` (if any) whose `--change` names a rig config. */
export function amendedRigConfig(dir: string, project: JsonObject, rig?: JsonObject): string | undefined {
  return amendedRigConfigBinding(dir, project, rig)?.path;
}

function amendedRigConfigBinding(dir: string, project: JsonObject, rig?: JsonObject): { path: string; sha256: string } | undefined {
  const rigAt = isObject(rig) ? Date.parse(String(rig.at)) : -Infinity;
  if (Number.isNaN(rigAt)) return undefined;
  const registered = isObject(rig) ? asArray(rig.built_from).find(isObject)?.path : undefined;
  const rawAmendments = asArray(project.amendments);
  const amendments = collectAmendments(project, [])
    .filter(amendment => amendment.stage === 'rigging' && rigAt <= amendment.at)
    .sort((a, b) => b.at - a.at || b.index - a.index);
  for (const amendment of amendments) {
    const raw = rawAmendments[amendment.index];
    for (const change of asArray(isObject(raw) ? raw.changes : undefined)) {
      if (!isObject(change) || typeof change.path !== 'string' || typeof change.sha256 !== 'string') continue;
      const { path, sha256 } = change;
      if (path === DEFAULT_RIG_CONFIG || path === registered || isPartsRigConfig(dir, path)) return { path, sha256 };
    }
  }
}

const CHECK_SWITCHES = new Set(['--seam-pairs', '--keep-stills', '--all-sets', '--no-extremes', '--json']);
const CHECK_PATH_FLAGS = new Set(['--source', '--requirements', '--environment', '--wind-band']);
const CHECK_VALUE_FLAGS = new Set(['--page-edges', '--pack-shape', '--page-size', '--set', '--loop-seam-bar', '--loop-seam-cap']);

function within(path: string, root: string): boolean {
  return path === root || path.startsWith(`${root}/`);
}

/** Parts records paths relative to --out. Resolve them before building a command from the project root. */
function receiptInputPath(receiptDir: string, value: string): string {
  const path = posix.join(receiptDir, value);
  if (posix.isAbsolute(value) || /[\\:\0]/.test(value) || posix.normalize(value) !== value
    || path === '.' || within(path, '..')) throw new Error(`unsafe receipt-relative path ${JSON.stringify(value)}`);
  return path;
}

function adoptedCheckRecord(root: string, node: JsonObject, receipt: string): JsonObject {
  const entry = asArray(node.files).find(file => isObject(file) && file.path === receipt);
  if (!isObject(entry)) throw new Error('the adopted inventory has no binding for this receipt');
  let bytes: Buffer;
  try { bytes = readFileSync(literalFile(root, receipt)); }
  catch { throw new Error('the receipt is missing or is not a literal file'); }
  if (sha256(bytes) !== entry.sha256) throw new Error('the receipt no longer matches its recorded SHA-256');
  return validateRunRecord(bytes, receipt, { specs: ['rig-run/2'] }).record;
}

function rebuildCheckArgs(root: string, rig: string, receipt: string, record: JsonObject): string[] {
  if (record.command !== 'check') throw new Error('expected command check');

  const canonical = rig === RIG_ROOT;
  const receiptDir = posix.dirname(receipt);
  const args = ['check'];
  const seen = new Set<string>();
  const argv = record.argv as string[];
  for (let i = 1; i < argv.length; i++) {
    const flag = argv[i]!;
    if (seen.has(flag)) throw new Error(`duplicate check flag ${flag}`);
    seen.add(flag);
    if (CHECK_SWITCHES.has(flag)) {
      args.push(flag);
      continue;
    }
    const value = argv[++i];
    if (!value || value.startsWith('--') || value.includes('\0')) throw new Error(`invalid value for check flag ${flag}`);
    if (flag === '--rig') {
      const path = receiptInputPath(receiptDir, value);
      if (path !== rig && (canonical || path !== `${rig}/rig`)) {
        throw new Error(canonical ? `--rig must name ${rig}` : `--rig must name the numbered rig under ${rig}`);
      }
      args.push(flag, RIG_STAGE);
    } else if (flag === '--out') {
      if (value !== '.') throw new Error('--out must be . in the recorded check argv');
      args.push(flag, `${RIG_STAGE}/check`);
    } else if (flag === '--parts') {
      const path = receiptInputPath(receiptDir, value);
      if (canonical && path !== RIG_PARTS) throw new Error(`--parts must name ${RIG_PARTS}`);
      args.push(flag, RIG_PARTS);
    } else if (CHECK_VALUE_FLAGS.has(flag)) {
      args.push(flag, value);
    } else if (CHECK_PATH_FLAGS.has(flag)) {
      const path = receiptInputPath(receiptDir, value);
      const absolute = join(root, path);
      try {
        if (within(path, RIG_STAGE) || within(path, RIG_ROOT) || realpathSync(absolute) !== absolute) throw new Error();
        const stat = lstatSync(absolute);
        if (!stat.isFile() && !stat.isDirectory()) throw new Error();
      } catch {
        throw new Error(`${flag} must name an existing literal input outside the replacement rig paths: ${path}`);
      }
      args.push(flag, path.startsWith('-') ? `./${path}` : path);
    } else {
      throw new Error(`unsupported check flag ${flag}`);
    }
  }
  if (!seen.has('--rig') || !seen.has('--out')) throw new Error('check argv must include --rig and --out');
  if (seen.has('--set') && seen.has('--all-sets')) throw new Error('check argv cannot combine --set and --all-sets');
  if (seen.has('--loop-seam-bar') !== seen.has('--loop-seam-cap')) throw new Error('check argv must pair --loop-seam-bar and --loop-seam-cap');
  // A numbered check could discover Parts implicitly. The replacement must read the new canonical set.
  if (!seen.has('--parts')) {
    if (canonical) throw new Error('check argv must explicitly name --parts');
    args.push('--parts', RIG_PARTS);
  }
  return args;
}

function boundSplitCheck(root: string, node: JsonObject, rig: JsonObject) {
  const receipt = `${RIG_ROOT}/${CHECK_RUN}`;
  const rebuild = isObject(node.rebuild) ? node.rebuild : undefined;
  const [entry, ...others] = asArray(rebuild?.runs);
  if (rebuild?.recorded !== true || others.length || !isObject(entry) || entry.path !== receipt || entry.spec !== 'rig-run/2') {
    throw new Error(`${receipt} has no recorded split check recipe`);
  }
  const { bytes } = boundRun(root, 'rig', node, entry);
  const { record: check } = validateRunRecord(bytes, receipt, { specs: ['rig-run/2'] });
  if (!isDeepStrictEqual(entry.argv, check.argv) || !isDeepStrictEqual(rig.package, check.package)) {
    throw new Error(`${receipt} differs from the recorded argv or producer identity`);
  }
  if (isObject(check.parts_input) && (receiptInputPath(posix.dirname(receipt), String(check.parts_input.path)) !== RIG_PARTS
    || !isObject(rig.parts_input) || check.parts_input.sha256 !== rig.parts_input.sha256)) {
    throw new Error(`${receipt} differs from the rig's recorded Parts binding`);
  }
  return { receipt, bytes, check };
}

function verifiedRigConfig(root: string, config: JsonObject | undefined, allowEditedBytes = false): { path: string; bytes: Buffer } | undefined {
  const path = config?.path;
  if (typeof path !== 'string' || /[\\:\0]/.test(path) || path.startsWith('-') || within(path, RIG_STAGE) || within(path, RIG_ROOT)) return;
  try {
    const bytes = readFileSync(literalFile(root, path));
    if ((allowEditedBytes || sha256(bytes) === config?.sha256) && isPartsRigConfig(root, path, bytes)) return { path, bytes };
  } catch { /* A replay config must be a literal, readable file. */ }
}

function stagedRigMove(dir: string, root: string, partsNode: JsonObject, partsStale: boolean, quote: ShellWord,
  recipe: { act: string; receipt: string; config: string; checkArgs: string[]; partsDigest?: { sha256: string; replacement: boolean };
    prepareCheck?: { guard: string; write: string } }): NextMove {
  const { act, receipt, config, checkArgs, partsDigest, prepareCheck } = recipe;
  const move = currentOutputMove(dir, 'rig', quote, config);
  const pending = (reason: string): NextMove => ({ ...move, command: null, act: `${act} ${reason}` });
  if (partsStale) return pending(`Rebuild and record current.parts before rebuilding the rig from ${RIG_PARTS}.`);
  try {
    literalFile(root, `${RIG_PARTS}/parts.json`);
    if (currentHash(root, PARTS_ROOT) !== partsNode.files_sha256) throw new Error('changed Parts inventory');
    if (partsDigest) {
      const digest = partsReplacementApi().replacementTreeDigest(join(root, RIG_PARTS), partsDigest.replacement ? { result: true } : undefined);
      if (digest !== partsDigest.sha256) throw new Error('changed Parts producer digest');
    }
  } catch {
    return pending(`Verify and restore the recorded Parts inventory at ${PARTS_ROOT} before rebuilding from ${RIG_PARTS}.`);
  }
  const staged = join(root, RIG_STAGE);
  try {
    lstatSync(staged);
    return pending(`Preserve the occupied ${RIG_STAGE} at an unused path before rebuilding.`);
  } catch (error) {
    if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) {
      return pending(`Verify that ${RIG_STAGE} is available as a fresh staging directory before rebuilding.`);
    }
  }
  const build = ['rig-parts', 'rig', '--config', config, '--parts', RIG_PARTS, '--out', RIG_STAGE];
  const check = ['rig-parts', ...checkArgs];
  const prepare = inDirectory(dirname(staged), `mkdir -- ${quote(basename(staged))}`, quote);
  const guard = prepareCheck && inDirectory(root, prepareCheck.guard, quote);
  const produce = inDirectory(root, [prepareCheck?.write, build.map(quote).join(' '), check.map(quote).join(' ')].filter(Boolean).join(' && '), quote);
  return { ...move, role: 'producer', command: [guard, prepare, produce, move.command].filter(Boolean).join(' && '),
    act: `${act} Build from ${RIG_PARTS}, check in ${RIG_STAGE}/check with the verified arguments from ${receipt}, then record the green rig.` };
}

function adoptedPartsReplacementMove(dir: string, project: JsonObject, node: JsonObject, partsNode: JsonObject,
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

function splitRigWarningMove(dir: string, project: JsonObject, node: JsonObject, finding: Finding,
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

function visibleSwayCheckRecipe(root: string, project: JsonObject, node: JsonObject, args: string[],
  receipt: string, check: JsonObject, rule: VisibleSwayRule, quote: ShellWord) {
  const reportPath = `${RIG_ROOT}/check/${RIG_CHECK_REPORT_FILE}`;
  const reportHash = isObject(node.report) && node.report.path === reportPath ? node.report.sha256 : undefined;
  if (typeof reportHash !== 'string'
    || !asArray(node.files).some(file => isObject(file) && file.path === reportPath && file.sha256 === reportHash)
    || !asArray(check.outputs).some(file => isObject(file) && file.path === RIG_CHECK_REPORT_FILE && file.sha256 === reportHash)) {
    throw new Error(`Unbound Parts check report ${reportPath}`);
  }
  const reportBytes = readFileSync(literalFile(root, reportPath));
  if (sha256(reportBytes) !== reportHash) throw new Error(`Changed Parts check report ${reportPath}`);
  const report = parseRigCheckReport(reportBytes);
  const requirement = isObject(report.requirements) ? report.requirements.file : undefined;
  const index = args.indexOf('--requirements');
  const original = index < 0 ? undefined : args[index + 1]!.replace(/^\.\//, '');
  if (!original || !isObject(requirement) || typeof requirement.path !== 'string'
    || receiptInputPath(posix.dirname(receipt), requirement.path) !== original
    || !matchesRecoveryFile(root, original, requirement.sha256)) throw new Error('Unbound Parts requirements in the check report');

  const bindings = [...asArray(node.built_from), ...asArray(project.inputs)].filter(isObject);
  const evidence: RecoveryBinding[] = [{ path: reportPath, sha256: reportHash }];
  for (const flag of CHECK_PATH_FLAGS) {
    const at = args.indexOf(flag);
    if (at < 0) continue;
    const path = args[at + 1]!.replace(/^\.\//, '');
    const sha256 = bindings.find(file => file.path === path)?.sha256;
    if (typeof sha256 !== 'string' || !matchesRecoveryFile(root, path, sha256)) throw new Error(`Unbound ${flag} input ${path}`);
    evidence.push({ path, sha256 });
  }
  const requirements: Json = JSON.parse(readFileSync(literalFile(root, original), 'utf8'));
  if (!isObject(requirements) || requirements.spec !== REQUIREMENTS_SPEC) throw new Error('Unknown Parts requirements format');

  const json = JSON.stringify({ ...requirements, visible_sway: { ...rule.subject, threshold_px: rule.threshold_px } });
  const digest = sha256(`${json}\n`);
  const file = posix.join(posix.dirname(original), `visible-sway-${digest}.json`);
  if (lstatSync(join(root, file), { throwIfNoEntry: false }) && !matchesRecoveryFile(root, file, digest)) {
    throw new Error(`Occupied Parts requirements path ${file}`);
  }
  const path = assemblePathArg(file);
  const output = quote(path);
  const print = `printf '%s\\n' ${quote(json)}`;
  const compare = `${print} | cmp -s - ${output}`;
  const guard = `test ! -L ${output} && (test ! -e ${output} || (test -f ${output} && ${compare}))`;
  // A concurrent request can be reused only if its bytes agree. Never truncate an existing path.
  const write = `test ! -L ${output} && (test -f ${output} || (set -C && ${print} > ${output})) && ${compare}`;
  args[index + 1] = path;
  return { evidence, prepareCheck: { guard, write } };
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

function canonicalSplitRigMove(dir: string, project: JsonObject, node: JsonObject, partsNode: JsonObject, finding: Finding,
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

function migratedConfigMove(dir: string, kind: 'parts' | 'rig', quote: ShellWord, node?: JsonObject, amendedConfig?: string): NextMove {
  // Rig adoption copies only the registered config binding into built_from.
  const binding = kind === 'rig' && amendedConfig !== undefined ? undefined : asArray(node?.built_from).find(isObject);
  const configured = (kind === 'rig' ? amendedConfig : undefined) ?? binding?.path;
  const path = configured ?? DEFAULT_RIG_CONFIG;
  if (typeof path === 'string') {
    try {
      const bytes = readFileSync(literalFile(dir, path));
      if (!binding || sha256(bytes) === binding.sha256) return currentOutputMove(dir, kind, quote, path);
    } catch { /* Leave the build blocked until the operator supplies its config. */ }
  }
  const source = typeof configured === 'string' ? ` (${configured})` : '';
  const field = `current.${kind}`;
  return { role: 'agent', field, awaits: field, command: null,
    act: `RECORD_CONFIG_MISMATCH: ${field} has no readable matching build config${source}. Restore the registered config or obtain the producer config from the operator, then build and record the output with record ${kind} --from and --config.` };
}

function warnReplayVersion(kind: CurrentKind, path: string, record: JsonObject, installed: { name: string; version: string }, warnings: Finding[]): void {
  const recorded = record.package as { version: string };
  if (recorded.version === installed.version) return;
  const field = `current.${kind}.rebuild`;
  warnings.push({ code: 'REBUILD_PRODUCER_VERSION_MISMATCH', path: field,
    message: `${field}: ${path} recorded ${installed.name} ${recorded.version}, and Create has ${installed.version} installed. Run the recorded arguments and record the verified result as a new output.` });
}

function replayRuns(dir: string, kind: CurrentKind, node: JsonObject, stage: string, quote: ShellWord, warnings: Finding[], partsLauncher = ['rig-parts']) {
  const rebuild = isObject(node.rebuild) ? node.rebuild : undefined;
  const listed = rebuild?.recorded === true;
  const entries = listed ? asArray(rebuild.runs) : [node.run];
  const missing: string[] = [];
  const runs: { command: string; step: string }[] = [];
  if (rebuild?.recorded === false && typeof rebuild.note === 'string') missing.push(rebuild.note);
  for (const entry of entries) {
    try {
      const { path, bytes } = boundRun(dir, kind, node, entry);
      const { spec, record } = validateRunRecord(bytes, path, { allowAssembleInputs: kind === 'parts' });
      if (spec !== 'rig-run/2' && spec !== 'rig-run/3' && spec !== 'rigc-run/2') {
        throw new Error(`${path} has no recorded argv (${spec})`);
      }
      if (listed && (!isObject(entry) || entry.spec !== spec || !isDeepStrictEqual(entry.argv, record.argv))) {
        throw new Error(`${path} disagrees with the recorded rebuild spec or argv`);
      }
      const argv = record.argv as string[];
      if (!hasStagedOut(argv, spec)) throw new Error(`${path} has no single effective --out . for safe staged replay`);

      const command = String(record.command);
      warnReplayVersion(kind, path, record, spec === 'rigc-run/2' ? corePackage : partsPackage, warnings);
      const producer = spec === 'rigc-run/2' ? ['rigc', command, ...argv] : [...partsLauncher, ...argv];
      const suffix = posix.dirname(path).slice(outputRoot(kind).length + 1);
      const dirs = suffix ? suffix.split('/').map((_, i, segments) => `${stage}/${segments.slice(0, i + 1).join('/')}`) : [];
      const prepare = dirs.map(path => {
        const name = quote(basename(path));
        return inDirectory(dirname(path), `test ! -L ${name} && mkdir -p -- ${name}`, quote);
      });
      const run = inDirectory(dirs.at(-1) ?? stage, producer.map(quote).join(' '), quote);
      runs.push({ command, step: [...prepare, run].join(' && ') });
    } catch (error) {
      missing.push(error instanceof RunRecordError ? `${error.path}: ${error.why}` : error instanceof Error ? error.message : String(error));
    }
  }
  // `rebuild.runs` sorts by path. Parts build/check must produce the model before any Core render.
  runs.sort((a, b) => Number(a.command === 'render') - Number(b.command === 'render'));
  return { runs, missing };
}

function currentComposeCharacter(dir: string): { scene: string; build: string } | undefined {
  try {
    const authored = directionJson(sceneBytes(dir, CURRENT_SCENE_PATH, 'SCENE_FILE_CHANGED'), CURRENT_SCENE_PATH);
    if (authored.schema !== CURRENT_SCENE_SPEC || !sceneBinding(authored.compose)) return;
    const scene = String(authored.compose.path);
    const source = directionJson(sceneBytes(dir, scene, 'SCENE_FILE_CHANGED'), scene);
    const build = partsSceneBuildPath(scene, source);
    if (build) return { scene, build };
  } catch { /* The operator can resolve the build from the Parts scene before rebinding it. */ }
}

function directionRebuildSteps(dir: string, target: string, quote: ShellWord, now: number): string {
  const character = currentComposeCharacter(dir);
  const steps = ['Record the current rig and motion first.'];
  if (!character) {
    steps.push(`Resolve characters[0].build relative to the Parts scene referenced by ${CURRENT_SCENE_PATH} (for example, to derived/compose-character).`);
  } else if (character.build === outputRoot('rig')) {
    steps.push(`Use outputs/rig directly if it already supplies the Parts compose layout (characters[0].build in ${quote(character.scene)}). For split outputs, point characters[0].build at a separate in-project staging folder.`);
  }
  const scene = quote(character?.scene ?? '<Parts scene file>');
  const build = character && character.build !== outputRoot('rig') ? ` at ${quote(character.build)}` : '';
  steps.push(`Run rig-create scene stage-compose ${quote(dir)} --compose-scene ${scene} to verify and stage the recorded Parts and rig files${build}. Preserve any occupied staging build with different bytes at an unused path first.`);
  steps.push(`Fill <intent.json> with the project-relative path to a retained JSON file containing {take, citations}. See rig-create direction --help. Run rig-create scene write ${quote(dir)} --compose-scene ${scene}, then rig-create direction write ${quote(dir)} --file '<intent.json>'.`);
  const requireMotionSeams = now >= Date.parse(DIRECTION_MOTION_SEAMS_SINCE);
  const request = quote(`${target}.motion-seams-request.json`);
  if (requireMotionSeams) {
    steps.push(`Read the idle fps from the frame manifest sealed by the new scene. Write ${request} with spec ${MOTION_SEAMS_REQUEST_SPEC}, animation idle, and that numeric fps.`);
  }
  const seamFlag = requireMotionSeams ? ` with --motion-seams ${request}` : '';
  steps.push(`Then obtain the compose arguments from the operator and run rig-parts compose from the project root with the same Parts scene into a fresh ${target}${seamFlag}.`);
  if (requireMotionSeams) {
    steps.push(`Verify with rig-parts compose --verify-motion-seams ${quote(target)} --motion-seams ${request}. Proceed to record after a bound PASS, or when verification exits 1 and prints the "bound motion seams: SKIP" receipt with its reason, verified frame count and binding SHA-256 on stdout. For other verification failures, inspect the Parts diagnostics before recording.`);
  }
  return steps.join(' ');
}

function staleOutputReason(kind: CurrentKind, finding: Finding): string {
  return finding.message.replace(`; rebuild it upstream-first and record it with rig-create record ${kind}`, '');
}

function assemblePathArg(path: string): string {
  return path.startsWith('-') ? `./${path}` : path;
}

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

function canonicalAssembleMove(dir: string, project: JsonObject, node: JsonObject, finding: Finding, quote: ShellWord, now: number,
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

const MOTION_ROOT = outputRoot('motion');
const MOTION_STAGE = `${MOTION_ROOT}.next`;
const RENDER_RECEIPT = 'render-run.json';
const PARTS_CHECK = 'check/parts-check.json';

type RecoveryFile = { path: string; sha256: string; bytes: number };
type RecoveryBinding = Pick<RecoveryFile, 'path' | 'sha256'>;

function literalRecoveryTree(root: string, path: string): RecoveryFile[] {
  const absolute = join(root, path);
  if (!lstatSync(absolute).isDirectory() || realpathSync(absolute) !== absolute) {
    throw new Error(`${path} must be a literal directory`);
  }
  return treeFiles(root, path);
}

function matchesRecoveryFile(root: string, path: string, digest: Json | undefined): boolean {
  try { return sha256(readFileSync(literalFile(root, path))) === digest; }
  catch { return false; }
}

function requireRecoveryRun(root: string, from: string, files: RecoveryFile[], leaf: string,
  spec: 'rig-run/1' | 'rig-run/2' | 'rigc-run/2', otherEvidence: string[]): { record: JsonObject; receipt: RecoveryFile } {
  const at = `${from}/${leaf}`;
  const receipt = files.find(file => file.path === at);
  if (!receipt) throw new Error(`${at} is missing`);
  const bytes = readFileSync(literalFile(root, at));
  if (sha256(bytes) !== receipt.sha256) throw new Error(`${at} changed while reading staging`);
  const { record } = validateRunRecord(bytes, at, { specs: [spec], allowAssembleInputs: spec === 'rig-run/1' });
  const products = new Map((record.outputs as JsonObject[]).map(row =>
    [`${from}/${String(row.path)}`, row.sha256]));
  const staged = files.filter(file => file.path !== at && !otherEvidence.includes(file.path));
  if (products.size !== staged.length || staged.some(file => products.get(file.path) !== file.sha256)) {
    throw new Error(`${at}.outputs must bind every staged producer file by exact path and SHA-256`);
  }
  return { record, receipt };
}

function stagedEditedRigMove(dir: string, project: JsonObject, rigNode: JsonObject, partsNode: JsonObject,
  quote: ShellWord, now: number, allowUneditedConfig = false): NextMove | undefined {
  if (partsNode.adopted !== undefined) return;
  const recorded = currentRigConfigBinding(dir, project);
  if (!recorded) return;
  const config = verifiedRigConfig(dir, recorded, true);
  if (!config || !builtFromNameAllowed(config.path)) return;
  const configHash = sha256(config.bytes);
  if (!allowUneditedConfig && configHash === recorded.sha256) return;

  const move = currentOutputMove(dir, 'rig', quote, config.path);
  const pending = (detail: string): NextMove => ({ ...move, command: null, runnable_command: move.command!,
    act: `Inspect and preserve the occupied ${RIG_STAGE}. ${detail} Use record rig to verify staging and record it if the writer accepts it.` });
  const root = realpathSync(dir);
  try { lstatSync(join(root, RIG_STAGE)); }
  catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT' ? undefined : pending(`Cannot read ${RIG_STAGE}: ${String(error)}.`);
  }

  try {
    const inputs = asArray(rigNode.built_from).filter(isObject);
    if (currentHash(root, PARTS_ROOT) !== partsNode.files_sha256
      || !inputs.some(input => input.path === PARTS_ROOT && input.sha256 === partsNode.files_sha256)) {
      return pending(`${PARTS_ROOT} does not match the recorded Parts binding for the rig.`);
    }
    const changed = inputs.find(input => input.path !== config.path && currentHash(root, String(input.path)) !== input.sha256);
    if (changed) return pending(`The rig input ${String(changed.path)} differs from its recorded SHA-256.`);
    if (!matchesCurrentPartsAssembly(root, partsNode, config.path)) {
      return pending(`${config.path} does not match the recorded Parts assembly settings.`);
    }

    const stage = literalRecoveryTree(root, RIG_STAGE);
    const checkDir = `${RIG_STAGE}/check`;
    const stageCheck = stage.filter(file => within(file.path, checkDir));
    const { record: rig } = requireRecoveryRun(root, RIG_STAGE, stage.filter(file => !within(file.path, checkDir)),
      RUN_RECORD_NAME, 'rig-run/1', []);
    if (rig.command !== 'rig' || !isObject(rig.config) || rig.config.sha256 !== configHash
      || receiptInputPath(RIG_STAGE, String(rig.config.path)) !== config.path) {
      return pending(`${RIG_STAGE}/${RUN_RECORD_NAME} must be a rig receipt for the current bytes of ${config.path}.`);
    }

    const buildDir = `${checkDir}/build`;
    const buildRun = `${buildDir}/${RUN_RECORD_NAME}`;
    const checkPath = `${RIG_STAGE}/${CHECK_RUN}`;
    const check = lstatSync(join(root, checkPath), { throwIfNoEntry: false }) === undefined ? undefined
      : requireRecoveryRun(root, checkDir, stageCheck, posix.basename(CHECK_RUN), 'rig-run/2',
        [buildRun, `${checkDir}/idle_frames/render-run.json`]).record;
    const partsDigest = withExternalCheckRead(() => partsReplacementApi().replacementTreeDigest(join(root, RIG_PARTS)));
    const matchesParts = (run: JsonObject, base: string) => isObject(run.parts_input)
      && run.parts_input.sha256 === partsDigest && receiptInputPath(base, String(run.parts_input.path)) === RIG_PARTS;
    if (!matchesParts(rig, RIG_STAGE)
      || (check && (check.command !== 'check' || !isDeepStrictEqual(check.package, rig.package) || !matchesParts(check, checkDir)))) {
      return pending(`The rig and check receipts must name commands rig and check, agree on the Parts package, and bind the current ${RIG_PARTS}.`);
    }
    if (!check) {
      try {
        const primary = currentRigRun(root, project);
        if (primary?.path !== `${RIG_ROOT}/${RUN_RECORD_NAME}`) throw new Error('the recorded rig is not a split rig');
        const { receipt, check: priorCheck } = boundSplitCheck(root, rigNode, primary.record);
        const args = rebuildCheckArgs(root, RIG_ROOT, receipt, priorCheck);
        const command = inDirectory(root, ['rig-parts', ...args].map(quote).join(' '), quote);
        return { ...move, role: 'producer', command,
          act: `Check the staged rig in ${RIG_STAGE} using the recorded arguments from ${receipt}.` };
      } catch {
        return { ...move, command: null,
          act: `Inspect and preserve the occupied ${RIG_STAGE}. ${checkPath} is missing. Run rig-parts check with the original check arguments, --rig ${RIG_STAGE} and --out ${checkDir}.` };
      }
    }

    const { record: build } = validateRunRecord(readFileSync(literalFile(root, buildRun)), buildRun, { specs: ['rigc-run/1'] });
    const stagedHashes = new Map(stage.map(file => [file.path, file.sha256]));
    const buildInputs = asArray(build.inputs).filter(isObject);
    if (!buildInputs.some(input => input.role === 'rig' && receiptInputPath(buildDir, String(input.path)) === `${RIG_STAGE}/rig.json`)
      || [...buildInputs, ...asArray(build.outputs).filter(isObject)].some(file =>
        stagedHashes.get(receiptInputPath(buildDir, String(file.path))) !== file.sha256)) {
      return pending(`${buildRun} does not bind the staged rig and build files by path and SHA-256.`);
    }

    const reportPath = `${checkDir}/${RIG_CHECK_REPORT_FILE}`;
    const bytes = readFileSync(literalFile(root, reportPath));
    const report = parseRigCheckReport(bytes);
    const requirements = isObject(report.requirements) ? report.requirements.file : undefined;
    const modelHash = stagedHashes.get(`${buildDir}/skeleton.model.json`);
    if (sha256(bytes) !== stagedHashes.get(reportPath) || report.spec !== RIG_CHECK_REPORT_SPEC || report.PASS !== true || !modelHash) {
      return pending(`${reportPath} must be a green ${RIG_CHECK_REPORT_SPEC} report for the staged model.`);
    }
    if (isObject(requirements) && !matchesRecoveryFile(root, receiptInputPath(checkDir, String(requirements.path)), requirements.sha256)) {
      return pending(`${reportPath} names requirements whose bytes no longer match the check.`);
    }
    const finding = checkRigReport({ at: new Date(now).toISOString(), check_report: { path: reportPath, spec: report.spec } },
      reportPath, reportPath, modelHash, () => bytes, [])[0];
    if (finding) return pending(`[${finding.code}] ${finding.message}`);

    return { ...move, act: `Record the checked rig in ${RIG_STAGE} using the config bound by its producer receipt.` };
  } catch (error) {
    const detail = error instanceof RunRecordError ? `${error.path}: ${error.why}` : String(error);
    return pending(detail);
  }
}

function withRecoveryHashes(root: string, move: NextMove, evidence: RecoveryBinding[], quote: ShellWord): NextMove {
  if (move.command === null) return move;
  // Recheck the exact evidence selected by next before creating or installing a stage.
  const bindings = new Map(evidence.map(file => [file.path, file.sha256]));
  const script = [
    'import { lstatSync, realpathSync } from "node:fs";',
    'import { resolve } from "node:path";',
    'for (let i = 1; i < process.argv.length; i += 2) {',
    'const path = process.argv[i];',
    'const literal = lstatSync(path).isFile() && realpathSync(path) === resolve(path);',
    'if (!literal || Bun.SHA256.hash(await Bun.file(path).arrayBuffer(), "hex") !== process.argv[i + 1]) {',
    'throw Error(path + " changed since next");',
    '}', '}',
  ].join(' ');
  const verify = ['bun', '-e', script, ...[...bindings].flatMap(([path, digest]) => [path, digest])].map(quote).join(' ');
  return { ...move, command: `${inDirectory(root, verify, quote)} && ${move.command}` };
}

const RENDER_PATH_ROLES = new Map([['atlas', 'atlas'], ['environment', 'environment'],
  ['viewport-from', 'viewport'], ['boundary-from', 'boundary']]);
const MOTION_RIG_ROLES = new Map([['skeleton', 'check/build/skeleton.json'], ['atlas', 'check/build/skeleton.atlas'],
  ['model', 'check/build/skeleton.model.json']]);

/** Compare the valid render stamp's rig bindings as record motion does. */
export function stagedMotionRigStatus(dir: string, project: JsonObject): 'matches' | 'stale' | undefined {
  const path = `${MOTION_STAGE}/${RENDER_RECEIPT}`;
  try {
    const bytes = readFileSync(literalFile(dir, path));
    const { record } = validateRunRecord(bytes, path, { specs: ['rigc-run/2'] });
    for (const input of record.inputs as JsonObject[]) {
      const relative = MOTION_RIG_ROLES.get(String(input.role));
      if (relative === undefined) continue;
      const expected = currentRigFileBinding(project, relative);
      if (expected?.path !== posix.join(MOTION_STAGE, String(input.path)) || expected.sha256 !== input.sha256) return 'stale';
    }
    return 'matches';
  } catch { return undefined; }
}

function verifyStagedRenderArgv(record: JsonObject, inputs: Map<string, string>): void {
  const argv = record.argv as string[];
  const paths = new Map<string, string>();
  // Only the path options need interpretation to bind the staged receipt. Core
  // owns the other render settings. The move executes only the Create writer.
  for (const [index, token] of argv.entries()) {
    if (token === '--' || token.includes('\0')) throw new Error(`${RENDER_RECEIPT}.argv contains an unsafe argument`);
    if (!token.startsWith('--')) continue;
    const equals = token.indexOf('=');
    const flag = token.slice(2, equals < 0 ? undefined : equals);
    if (flag === 'help') throw new Error(`${RENDER_RECEIPT}.argv requests help instead of rendering`);
    if (flag !== 'out' && flag !== 'candidate' && !RENDER_PATH_ROLES.has(flag)) continue;
    if (paths.has(flag)) throw new Error(`${RENDER_RECEIPT}.argv repeats --${flag}`);
    const value = equals < 0 ? argv[index + 1] : token.slice(equals + 1);
    if (!value || value.startsWith('--') || value.includes('\0')) throw new Error(`${RENDER_RECEIPT}.argv has no safe --${flag} value`);
    paths.set(flag, value);
  }
  const skeleton = inputs.get('skeleton')!;
  const candidate = paths.get('candidate');
  if (paths.get('out') !== '.' || candidate === undefined
    || ![skeleton, posix.dirname(skeleton)].includes(receiptInputPath(MOTION_STAGE, candidate))) {
    throw new Error(`${RENDER_RECEIPT}.argv must select the bound skeleton or its build directory and have --out .`);
  }
  for (const [flag, role] of RENDER_PATH_ROLES) {
    const value = paths.get(flag);
    if (value === undefined) {
      if (role !== 'atlas' && inputs.has(role)) throw new Error(`${RENDER_RECEIPT}.argv has no --${flag} for its ${role} input`);
      continue;
    }
    const path = receiptInputPath(MOTION_STAGE, value);
    const input = role === 'boundary' ? posix.join(path, 'frames.json') : path;
    if (input !== inputs.get(role)) throw new Error(`${RENDER_RECEIPT}.argv --${flag} disagrees with its ${role} input`);
  }
}

function stagedMotionAttestationMove(dir: string, project: JsonObject, node: JsonObject,
  finding: Finding, quote: ShellWord, now: number): NextMove | undefined {
  if (finding.code !== 'MOTION_RENDER_INPUTS_UNATTESTED'
    && !(finding.code === 'ADOPTED_OUTPUT_INPUTS_UNBOUND' && finding.path === 'current.motion')) return;
  const move = currentOutputMove(dir, 'motion', quote);
  const pending = (reason: string): NextMove => ({ ...move, command: null, act: reason });
  const root = realpathSync(dir);
  try { lstatSync(join(root, MOTION_STAGE)); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return pending(`REBUILD_ARGS_UNRECORDED: ${finding.path} has no verified staged render. Supply ${MOTION_STAGE} with a Core ${RENDER_RECEIPT} that binds the same retained payload and recorded rig inputs.`);
    }
    return pending(`RECORD_FROM_INVALID: inspect the literal staging directory ${MOTION_STAGE}.`);
  }
  try {
    const retained = currentMotionSetBinding(root, project);
    if (!retained) throw new Error(`${finding.path} does not match its retained on-disk inventory`);
    const staged = literalRecoveryTree(root, MOTION_STAGE);
    const prior = asArray(node.files).filter(isObject).filter(file => file.path !== `${retained.path}/${RENDER_RECEIPT}`)
      .map(file => ({ path: `${MOTION_STAGE}${String(file.path).slice(retained.path.length)}`, sha256: file.sha256, bytes: file.bytes }));
    if (!isDeepStrictEqual(prior, staged.filter(file => file.path !== `${MOTION_STAGE}/${RENDER_RECEIPT}`))) {
      throw new Error(`${MOTION_STAGE} differs from the retained motion payload`);
    }
    const { record, receipt } = requireRecoveryRun(root, MOTION_STAGE, staged, RENDER_RECEIPT, 'rigc-run/2', []);
    const rig = isObject(project.current) ? project.current.rig : undefined;
    if (!isObject(rig) || (rig.adopted !== undefined
      ? !adoptedRigInventoryMatches(root, project, rig)
      : !isDeepStrictEqual(literalRecoveryTree(root, RIG_ROOT), rig.files))) {
      throw new Error('restore the exact recorded current.rig inventory');
    }
    const inputs = new Map<string, string>();
    for (const input of record.inputs as JsonObject[]) {
      const role = String(input.role);
      const path = receiptInputPath(MOTION_STAGE, String(input.path));
      const expected = MOTION_RIG_ROLES.get(role);
      const bound = expected === undefined ? undefined : currentRigFileBinding(project, expected);
      if (expected !== undefined && (bound?.path !== path || bound.sha256 !== input.sha256)
        || within(path, MOTION_ROOT) || within(path, MOTION_STAGE) || !builtFromNameAllowed(path)
        || !matchesRecoveryFile(root, path, input.sha256)) {
        throw new Error(`${path} does not match the receipt's ${role} input and its current binding`);
      }
      inputs.set(role, path);
    }
    for (const role of MOTION_RIG_ROLES.keys()) {
      if (!inputs.has(role)) throw new Error(`${receipt.path}.inputs does not bind the recorded rig's ${role}`);
    }
    verifyStagedRenderArgv(record, inputs);

    const inventory = new Map(staged.map(file => [`${MOTION_ROOT}${file.path.slice(MOTION_STAGE.length)}`, file.sha256]));
    const framesPath = `${MOTION_STAGE}/frames.json`;
    const facts = motionPlanFactsAt(project, now);
    const problem = facts && compareMotionPlanFacts(root, project, facts, {
      path: framesPath, sha256: inventory.get(`${MOTION_ROOT}/frames.json`),
    }).findings[0];
    if (problem) return pending(`${problem.code}: ${problem.message}`);
    const frames = JSON.parse(readFileSync(literalFile(root, framesPath)).toString('utf8')) as Json;
    if (!isMotionFramesReport(frames)) throw new Error(`${framesPath} is not a rigc frame inventory`);
    const { policy, finding: invalidPolicy } = readMotionLoopSeamPolicy(root);
    const seam = invalidPolicy ?? motionLoopSeamFindings(root, policy, inventory, MOTION_ROOT, MOTION_STAGE)
      .find(entry => entry.code !== 'MOTION_LOOP_SEAM_UNJUDGED' || policy !== undefined);
    if (seam) return pending(`${seam.code}: ${seam.message}`);
    return withRecoveryHashes(root, { ...move,
      act: `Record the identical staged motion payload with the verified ${receipt.path} and its matching rig inputs.` }, [receipt], quote);
  } catch (error) {
    const why = error instanceof RunRecordError ? `${error.path}: ${error.why}` : (error as Error).message;
    return pending(`RECORD_RUN_INVALID: ${why}. Restore the original retained bytes or supply their matching staged Core render.`);
  }
}

function stagedAdoptedPartsMove(dir: string, project: JsonObject, node: JsonObject, quote: ShellWord, now: number): NextMove {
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

/** Optional coverage work. Its caller retains the warnings, stage and forward moves. */
function inputCoverageRepairMove(dir: string, project: JsonObject, node: JsonObject, finding: Finding,
  quote: ShellWord, now: number, partsStale: boolean): NextMove | undefined {
  const split = splitRigWarningMove(dir, project, node, finding, quote, partsStale);
  if (split) return split;
  const build = rigBuildCoverageMove(dir, node, finding, quote);
  if (build) return build;
  const motion = stagedMotionAttestationMove(dir, project, node, finding, quote, now);
  if (motion) return motion;
  if (finding.code !== 'ADOPTED_OUTPUT_INPUTS_UNBOUND') return;
  if (finding.path === 'current.parts') return stagedAdoptedPartsMove(dir, project, node, quote, now);
  if (finding.path === 'current.rig') {
    return { role: 'agent', field: finding.path, awaits: finding.path, command: null,
      act: 'REBUILD_ARGS_UNRECORDED: current.rig needs a producer-backed Parts basis and the matching build and check recipes. The numbered rig config and product inventory alone do not establish those recipes.' };
  }
  if (finding.path === 'current.direction') {
    return { role: 'agent', field: finding.path, awaits: finding.path, command: null,
      act: 'REBUILD_ARGS_UNRECORDED: current.direction needs a current scene and direction binding and a compose result attesting the current rig and motion. A numbered compose inventory alone does not bind those inputs.' };
  }
}

function partsReplacementRebuildMove(dir: string, node: JsonObject, finding: Finding, quote: ShellWord): NextMove {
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

function rebuildMove(dir: string, kind: CurrentKind, node: JsonObject, finding: Finding, quote: ShellWord, warnings: Finding[],
  now: number, partialRigParts?: JsonObject): NextMove {
  if (kind === 'parts' && isObject(node.replacement)) return partsReplacementRebuildMove(dir, node, finding, quote);
  const field = finding.path;
  const why = staleOutputReason(kind, finding);
  const target = `${outputRoot(kind)}.next`;
  const retained = adoptedOutputPath(kind, node);
  if (retained && (kind === 'rig' || kind === 'motion')) {
    const recipe = kind === 'rig' ? 'rig build' : 'render';
    return { role: 'agent', field, awaits: field, command: null,
      act: `${why}. Retain the previous ${kind} at ${retained}. If its hashes still match, the retained output can be reused for its recorded inputs. REBUILD_ARGS_UNRECORDED: ${field}.rebuild has no verified recipe for ${target}. Obtain the ${recipe} arguments from the operator before rebuilding.` };
  }
  const stage = join(realpathSync(dir), target);
  const { runs, missing } = kind === 'direction' ? { runs: [], missing: [] } : replayRuns(dir, kind, node, stage, quote, warnings);
  const canBindWriterConfig = kind === 'parts' || kind === 'rig';
  const config = canBindWriterConfig ? recordConfig(dir, kind, node) : undefined;
  const source = kind === 'direction' ? ` --direction ${CURRENT_DIRECTION_PATH}`
    : config === undefined ? '' : ` --config ${quote(config)}`;
  const record = `rig-create record ${kind} ${quote(dir)} --from ${target}${source}`;
  const producer = runs.map(run => run.step).join(' && ');
  const staged = `${inDirectory(dirname(stage), `mkdir -- ${quote(basename(stage))}`, quote)} && ${producer}`;
  const hasBuild = kind === 'rig' && runs.some(run => run.command === 'build');
  const complete = hasBuild || (kind === 'motion' && runs.some(run => run.command === 'render'));
  // `rig-parts build` assembles from source. It cannot replay a direct dependency on the once-recorded Parts tree.
  const needsParts = hasBuild && asArray(node.built_from).some(input => isObject(input) && typeof input.path === 'string'
    && (input.path === outputRoot('parts') || input.path.startsWith(`${outputRoot('parts')}/`)));
  if (complete && !needsParts && missing.length === 0 && (!canBindWriterConfig || config !== undefined)) {
    return { role: 'producer', field, awaits: field, command: `${staged} && ${record}`,
      act: `${why}. Use the current upstream inputs. Rebuild in ${target}, then record the green output.` };
  }

  const tasks = [`${why}.`];
  if (missing.length > 0) tasks.push(`Rebuild arguments need operator review (${missing.join('; ')}).`);
  if (needsParts) tasks.push('The recorded rig-parts build assembles from source. Have the operator incorporate the current parts into the assembly inputs or supply a rig build that reads those parts before recording.');
  if (kind === 'parts') tasks.push(`Obtain the assemble and parts-check arguments from the operator and prepare green output in a fresh ${target}.`);
  else if (kind === 'rig' && !hasBuild) tasks.push(`Obtain the missing rig build arguments from the operator and build the rig into a fresh ${target} before running any recorded check or render.`);
  else if (kind === 'direction') tasks.push(directionRebuildSteps(dir, target, quote, now));
  else if (!complete) tasks.push(`Obtain the render arguments from the operator and render into a fresh ${target}.`);
  if (kind === 'rig' && !hasBuild && producer && partialRigParts
    && (config === undefined || rigInputAssemblyChanges(dir, partialRigParts, config).length === 0)) {
    tasks.push('Run the recorded producer steps once the rig is staged.');
    if (config === undefined) tasks.push(`Then run ${record} with --config set to the exact producer config.`);
    else tasks.push('The command records the checked output after the producer succeeds.');
    return { role: 'agent', field, awaits: field, command: null,
      runnable_command: config === undefined ? producer : `${producer} && ${record}`, act: tasks.join(' ') };
  }
  if (producer) tasks.push(`Recorded producer ${runs.length === 1 ? 'step' : 'steps'}: ${complete ? staged : producer}.`);
  tasks.push(canBindWriterConfig && config === undefined
    ? `After rebuilding, run ${record} with --config set to the exact producer config supplied by the operator.`
    : `After rebuilding, run ${record}.`);
  return { role: complete && !needsParts && missing.length === 0 ? 'producer' : 'agent', field, awaits: field, command: null, act: tasks.join(' ') };
}

const BUILD_INPUT_ROLES = new Set(['source', 'full', 'head', 'requirements', 'environment', 'wind-band']);
const BUILD_VALUE_FLAGS = new Set(['config', 'out', 'alt', 'seam', 'page-edges', 'pack-shape', 'page-size', 'idle-keys', 'lead-in', 'set']);
const BUILD_SWITCH_FLAGS = new Set(['--loop', '--seam-pairs', '--keep-stills', '--all-sets', '--no-extremes']);

function retainedRigBuildInputs(root: string, receipt: string, argv: string[]) {
  const paths = new Map<string, string>();
  const rootArgv = [...argv];
  const flags = new Set<string>();
  const alternatives = new Set<string>();
  const bind = (role: string, value: string): string => {
    const operand = receiptInputPath(posix.dirname(receipt), value);
    let path = operand;
    if (!builtFromNameAllowed(path) || [RIG_ROOT, RIG_STAGE, 'scratch'].some(out => within(path, out))) {
      throw new Error(`--${role} names an input in a producer output or scratch directory: ${path}`);
    }
    if (/^(?:alt\[\d+\]\.)?(?:full|head)$/.test(role)) {
      if (lstatSync(join(root, path)).isDirectory()) path = posix.join(path, 'layers.json');
      if (posix.basename(path) !== 'layers.json' && !/\.psd$/i.test(path)) {
        throw new Error(`--${role} requires a literal PSD or wrapper manifest: ${path}`);
      }
    }
    literalFile(root, path);
    paths.set(role, path);
    // Keep a wrapper directory operand as a directory. Only the binding names its manifest.
    return assemblePathArg(operand);
  };
  for (let i = 1; i < argv.length; i++) {
    const flag = argv[i]!;
    if (!flag.startsWith('--') || (flag !== '--alt' && flags.has(flag))) throw new Error(`invalid or repeated build flag ${flag}`);
    flags.add(flag);
    if (flag === '--project') throw new Error('The recorded --project overrides config.assemble.project during assembly. Recover a verified projection before replaying.');
    if (BUILD_SWITCH_FLAGS.has(flag)) continue;
    const role = flag.slice(2);
    const value = argv[++i];
    if (!value || value.startsWith('--') || value.includes('\0') || (!BUILD_INPUT_ROLES.has(role) && !BUILD_VALUE_FLAGS.has(role))) {
      throw new Error(`unsupported or incomplete build flag ${flag}`);
    }
    if (role === 'alt') {
      const eq = value.indexOf('=');
      const name = value.slice(0, eq);
      const [source, full, head, ...extra] = value.slice(eq + 1).split(':');
      if (eq <= 0 || /^[.]|[\/\\]/.test(name) || alternatives.has(name) || !source || !full || head === '' || extra.length) {
        throw new Error(`invalid or repeated --alt tuple ${JSON.stringify(value)}`);
      }
      const prefix = `alt[${alternatives.size}]`;
      alternatives.add(name);
      const operands = [bind(`${prefix}.source`, source), bind(`${prefix}.full`, full)];
      if (head !== undefined) operands.push(bind(`${prefix}.head`, head));
      rootArgv[i] = `${name}=${operands.join(':')}`;
    } else if (role === 'config' || BUILD_INPUT_ROLES.has(role)) {
      rootArgv[i] = bind(role, value);
    } else if (role === 'out') {
      rootArgv[i] = RIG_STAGE;
    }
  }
  if (!hasStagedOut(argv, 'rig-run/3') || !paths.has('config') || !paths.has('source') || !paths.has('full')) {
    throw new Error('the build recipe requires --config, --source, --full and one effective --out .');
  }
  return { paths, rootArgv };
}

function retainedRigBuildSpelling(root: string, node: JsonObject, run: JsonObject, config: string, configDigest: Json | undefined) {
  const rel = `check/${RIG_CHECK_REPORT_FILE}`;
  const path = `${RIG_ROOT}/${rel}`;
  const binding = node.report;
  if (!isObject(binding) || binding.path !== path || typeof binding.sha256 !== 'string'
    || !asArray(node.files).some(file => isObject(file) && file.path === path && file.sha256 === binding.sha256)
    || !asArray(run.outputs).some(file => isObject(file) && file.path === rel && file.sha256 === binding.sha256)) {
    throw new Error(`${path}: the check report is not bound by current.rig.report, the rig inventory and build-run.json.`);
  }
  const bytes = readFileSync(literalFile(root, path));
  if (sha256(bytes) !== binding.sha256) throw new Error(`${path}: the check report differs from its bound SHA-256.`);
  const report = parseRigCheckReport(bytes);
  if (report.spec !== RIG_CHECK_REPORT_SPEC || !isObject(report.config) || report.config.sha256 !== configDigest
    || typeof report.config.path !== 'string') {
    throw new Error(`${path}: the check report has no original --config spelling for the bound rig config.`);
  }

  // Parts' build report keeps raw --config. Its build argv stores paths from --out.
  const argv = run.argv as string[];
  const configIndex = argv.indexOf('--config') + 1;
  const spelling = report.config.path;
  const evidence = { path, sha256: binding.sha256 };
  if (spelling === argv[configIndex]) return { evidence };
  if (spelling.startsWith('--') || /[\\:\0]/.test(spelling) || spelling.split('/').includes('..')
    || posix.normalize(spelling) !== config) {
    throw new Error(`${path}: the original --config spelling does not identify the bound config from the project root or output directory.`);
  }
  return { evidence, rootConfig: { index: configIndex, spelling } };
}

function verifyBuildConfigInputs(root: string, config: string, explicitRequirements: string | undefined,
  bindings: ReadonlyMap<string, Json | undefined>): void {
  const configSpec: Json = JSON.parse(readFileSync(literalFile(root, config), 'utf8'));
  if (!isObject(configSpec)) throw new Error(`${config} must be a JSON object.`);
  let requirements = explicitRequirements;
  const check = (ref: { at: string; value: string }): void => {
    const input = configInputBinding(root, config, ref);
    const declared = relative(root, resolve(root, posix.dirname(config), ref.value)).split(sep).join('/');
    if ((input.directory ?? input.path) !== declared || bindings.get(input.path) !== input.sha256) {
      throw new Error(`Recover the exact recorded binding for config.${ref.at} (${declared}).`);
    }
    if (ref.at === 'requirements') {
      if (explicitRequirements !== undefined && currentHash(root, explicitRequirements) !== input.sha256) {
        throw new Error('--requirements differs from config.requirements, which Parts reads when both are given.');
      }
      // Build uses the config-relative requirements file when both names agree.
      requirements = input.path;
    }
  };
  for (const ref of configInputReferences(root, configSpec)) check(ref);

  const assemble = isObject(configSpec.assemble) ? configSpec.assemble : {};
  // The build receipt stamps only CLI alternate tuples. A config alternate
  // can supply an independent wrapper, so its decoded leaves cannot be
  // attested by the same argv replay.
  const hasUnder = (cuts: Json | undefined): boolean =>
    asArray(cuts).some(cut => isObject(cut) && cut.under !== undefined);
  for (const [i, alt] of asArray(assemble.alternates).entries()) {
    if (isObject(alt) && (['source', 'full', 'head', 'skeleton'].some(key => alt[key] !== undefined) || hasUnder(alt.cuts))) {
      throw new Error(`config.assemble.alternates[${i}] declares additional build inputs outside the CLI receipt inventory.`);
    }
  }
  const unverified = [
    ['assemble.take', asArray(assemble.take).length > 0],
    ['assemble.cuts[].under', hasUnder(assemble.cuts)],
    ['depth.full/head', isObject(configSpec.depth) && (configSpec.depth.full !== undefined || configSpec.depth.head !== undefined)],
    ['limbs.*.segments[].cap', isObject(configSpec.limbs) && Object.values(configSpec.limbs).some(limb => isObject(limb)
      && asArray(limb.segments).some(segment => isObject(segment) && segment.cap !== undefined))],
    ['assemble.editor_receipts', isObject(assemble.editor_receipts) && asArray(assemble.editor_receipts.receipts).length > 0],
  ].find(([, present]) => present);
  if (unverified) throw new Error(`config.${unverified[0]} needs an independently verified build input closure.`);
  if (requirements === undefined) return;
  const req: Json = JSON.parse(readFileSync(literalFile(root, requirements), 'utf8'));
  if (!isObject(req) || !isObject(req.setup_painting)) return;
  for (const name of ['figure_mask', 'backdrop']) {
    const image = req.setup_painting[name];
    if (!isObject(image) || typeof image.path !== 'string') continue;
    const file = relative(root, resolve(root, posix.dirname(requirements), image.path)).split(sep).join('/');
    check({ at: `requirements.setup_painting.${name}.path`, value: posix.relative(posix.dirname(config), file) });
  }
}

/** Offer a rebuild from current inputs. Missing historical hashes cannot be recovered. */
function rigBuildCoverageMove(dir: string, node: JsonObject, finding: Finding, quote: ShellWord): NextMove | undefined {
  const legacy = finding.code === 'RIG_BUILD_INPUTS_UNATTESTED';
  if (!legacy && finding.code !== 'RIG_BUILD_WRAPPER_PNGS_UNBOUND') return;
  const receipt = `${RIG_ROOT}/build-run.json`;
  if (finding.path !== 'current.rig.run' || node.adopted !== undefined || !isObject(node.run) || node.run.path !== receipt) return;

  const field = finding.path;
  const pending = (why: string): NextMove => ({ role: 'agent', field, awaits: field, command: null,
    act: `${finding.code}: ${receipt}: ${why}` });
  try {
    const root = realpathSync(dir);
    const { bytes } = boundRun(root, 'rig', node, node.run);
    const { record: run } = validateRunRecord(bytes, receipt, { specs: [legacy ? 'rig-run/2' : 'rig-run/3'] });
    if (run.command !== 'build' || !isObject(run.config) || (!legacy && Object.hasOwn(run, 'wrapper_pngs'))) return;
    const recipe = isObject(node.rebuild) && node.rebuild.recorded === true ? asArray(node.rebuild.runs) : [];
    if (recipe.length !== 1 || !isObject(recipe[0]) || recipe[0].path !== receipt || recipe[0].sha256 !== node.run.sha256) {
      return pending('Recover the complete standalone build recipe with its original bound receipt. Additional producer runs require their own verified replay.');
    }

    const { paths: inputs, rootArgv } = retainedRigBuildInputs(root, receipt, run.argv as string[]);
    const config = receiptInputPath(posix.dirname(receipt), String(run.config.path));
    const configDigest = run.config.sha256;
    const bindings = new Map(asArray(node.built_from).filter(isObject).map(row => [String(row.path), row.sha256]));
    if (inputs.get('config') !== config || bindings.get(config) !== configDigest) {
      return pending('Restore the exact config binding shared by the receipt and retained --config argument.');
    }
    const tied = [...bindings].filter(([path, digest]) => path !== config && digest === configDigest);
    if (tied.length) {
      return pending(`CURRENT_RIG_CONFIG_AMBIGUOUS: The recorded config digest is tied across ${[config, ...tied.map(([path]) => path)].map(path => JSON.stringify(path)).join(', ')}. Resolve the tie before offering the combined rebuild.`);
    }
    if ([...bindings].some(([path, digest]) => path === PARTS_ROOT || path === RIG_PARTS || currentHash(root, path) !== digest)) {
      return pending('Restore the bound rig inputs and resolve any recorded Parts dependency before replaying a combined build.');
    }
    verifyBuildConfigInputs(root, config, inputs.get('requirements'), bindings);
    if (!legacy) {
      const stamped = asArray(run.inputs).filter(isObject);
      if (stamped.length !== inputs.size - 1 || !stamped.some(input => posix.basename(String(input.path)) === 'layers.json'
        && /^(?:alt\[\d+\]\.)?(?:full|head)$/.test(String(input.role)))
        || stamped.some(input => {
          const path = receiptInputPath(posix.dirname(receipt), String(input.path));
          return inputs.get(String(input.role)) !== path || bindings.get(path) !== input.sha256;
        })) {
        return pending('Recover the retained argv and exact path/hash bindings for the stamped build inputs.');
      }
    }

    const parts = locateParts(root);
    const pkg: Json = parts === null ? null : JSON.parse(readFileSync(join(parts, 'package.json'), 'utf8'));
    if (parts === null || !isObject(pkg) || pkg.name !== partsPackage.name || !exactVersion(pkg.version) || compareVersions(pkg.version, '2.72.0') < 0
      || !isObject(pkg.bin) || typeof pkg.bin['rig-parts'] !== 'string') {
      return pending('Install @rig-c/parts 2.72.0 or later with its rig-parts launcher to record build inputs and wrapper PNGs.');
    }
    const runtime = jobRuntimeExecArgv();
    const partsBin = literalFile(parts, posix.normalize(pkg.bin['rig-parts']));
    // Parts' launcher and its workers start their own Bun processes.
    const launcher = runtime.length === 0 ? ['bun', partsBin] : ['env', `BUN_OPTIONS=${runtime[0]}`, 'bun', partsBin];
    const stage = join(root, RIG_STAGE);
    const parent = dirname(stage);
    if (realpathSync(parent) !== parent || !lstatSync(parent).isDirectory()) return pending('Restore the literal outputs directory.');
    accessSync(parent, constants.W_OK | constants.X_OK);
    accessSync(root, constants.W_OK | constants.X_OK);
    try {
      lstatSync(stage);
      return pending(`Preserve the occupied ${RIG_STAGE} before rebuilding.`);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }

    const { runs, missing } = replayRuns(root, 'rig', node, stage, quote, [], launcher);
    if (runs.length !== 1 || runs[0]?.command !== 'build' || missing.length) return pending(missing.join(' ') || 'No verified build argv.');
    const original = legacy ? undefined : retainedRigBuildSpelling(root, node, run, config, configDigest);
    let build = runs[0].step;
    if (original?.rootConfig) {
      const { index, spelling } = original.rootConfig;
      rootArgv[index] = spelling;
      const runFromRoot = inDirectory(root, [...launcher, ...rootArgv].map(quote).join(' '), quote);
      build = `${inDirectory(stage, ':', quote)} && ${runFromRoot}`;
    }
    const prepare = inDirectory(parent, `mkdir -- ${quote(basename(stage))}`, quote);
    // Keep record on the calling Create so an older project-local bin cannot drop the new bindings.
    const record = ['bun', ...runtime, join(import.meta.dir, 'cli.ts'), 'record', 'rig', root, '--from', RIG_STAGE, '--config', config].map(quote).join(' ');
    const coverage = legacy
      ? 'The old receipt has no input hashes, and historical payload equality is unverified.'
      : 'The old receipt identifies the manifests but does not establish the historical PNG bytes.';
    const evidence = [...bindings].map(([path, digest]) => ({ path, sha256: String(digest) }));
    evidence.push({ path: receipt, sha256: sha256(bytes) });
    if (original) evidence.push(original.evidence);
    return withRecoveryHashes(root, { role: 'producer', field, awaits: field, command: `${prepare} && ${build} && ${record}`,
      act: `Optionally rebuild from the current files named by the retained argv and record the successful build. ${coverage}` }, evidence, quote);
  } catch (error) {
    const why = error instanceof RunRecordError ? error.why : error instanceof Error ? error.message : String(error);
    return pending(`Cannot verify the retained rebuild inputs. ${why}`);
  }
}

const STAGE_OUTPUT: Readonly<Partial<Record<string, CurrentKind>>> = {
  parts: 'parts', 'parts-review': 'parts', 'rigging-interview': 'parts', rigging: 'rig', 'rig-review': 'rig',
  'post-interview': 'rig', post: 'direction', 'direction-review': 'direction', motion: 'motion', direction: 'direction',
};

const POST_GUIDE = /^interview\.post\.items\[[^\]]+\]\.guide$/;

function readsPostOptionContext(move: NextMove): boolean {
  // The grouped Review commands await a comma-separated list of the guides they publish and ingest.
  if (move.field === 'interview') return move.awaits.split(', ').every(field => POST_GUIDE.test(field));
  if (!POST_GUIDE.test(move.awaits)) return false;
  // Single-set Review commands and the owner-chat route carry the same targets as the human pick.
  return move.field === move.awaits.replace(/\.guide$/, '.pending_options')
    || (move.field === move.awaits && move.command?.startsWith('rig-create interview-options ') === true);
}

/** Maps product consumers by their targets, which also groups the publish/wait/ingest moves for one Review act. */
function forwardOutput(move: NextMove, next: NextReport): CurrentKind | undefined {
  for (const target of [move.field, move.awaits]) {
    const kind = CURRENT_KINDS.find(kind => target === `current.${kind}` || target.startsWith(`current.${kind}.`)
      || target === outputRoot(kind) || target.startsWith(`${outputRoot(kind)}/`));
    if (kind !== undefined) return kind;
  }
  if (move.field === 'stage') {
    const target = /^rig-create advance (\S+) /.exec(move.command ?? '')?.[1];
    if (target === 'rigging') return 'parts';
    if (target === 'direction') return 'motion';
    return STAGE_OUTPUT[next.effective_stage];
  }
  if (move.field === 'scenes' || move.awaits.startsWith('scenes[') || move.command?.startsWith('rig-create scene write ')) return 'motion';
  if (move.awaits.startsWith('review_acts[kind=parts-verdict,')) return 'parts';
  const review = /\[review=(rig-review|direction-review)\]/.exec(move.awaits)?.[1];
  if (review) return STAGE_OUTPUT[review];
  const approval = /^signoffs\[stage=(parts-review|rig-review|direction-review)\]$/.exec(move.awaits)?.[1];
  if (approval) return STAGE_OUTPUT[approval];
  if (move.review_act?.kind === 'review-verdict') return STAGE_OUTPUT[move.review_act.stage];
  if (move.command?.startsWith('rig-create rig-version ')) return 'rig';
  if (move.command?.startsWith('rig-create direction write ')) return 'direction';
  const record = CURRENT_KINDS.find(kind => move.command?.startsWith(`rig-create record ${kind} `));
  if (record !== undefined) return record;
  if (move.field === 'versions') return STAGE_OUTPUT[next.effective_stage];
}

function rigInputAssemblyChanges(dir: string, parts: Json | undefined, config: string): string[] {
  if (!isObject(parts)) return [];
  const manifest = partsAssemblyManifest(dir, parts);
  if (manifest === undefined) return [];
  try {
    const file = literalFile(dir, config);
    return withExternalCheckRead(() => assemblyConfigChanges(file, manifest));
  } catch { return []; }
}

export function withStaleOutputs(dir: string, current: JsonObject, warnings: Finding[], next: NextReport, quote: ShellWord,
  missing: ReadonlyMap<CurrentKind, { adoption?: NextMove; producer: NextMove; usesAdoptedInputs?: boolean }>,
  project: JsonObject, deferAmendedMotion: boolean, now: number,
  { rigInputConfig, rigRepair, motionMove }: { rigInputConfig?: string; rigRepair?: NextMove; motionMove?: NextMove | null }): NextReport {
  const replayWarnings: Finding[] = [];
  const rigNode = isObject(current.rig) ? current.rig : undefined;
  const amendment = amendedRigConfigBinding(dir, project, rigNode);
  const amendedConfig = amendment?.path;
  let rigInput: { config: string; changes: string[] } | undefined;
  if (rigInputConfig !== undefined && !warnings.some(warning => warning.code === 'OUTPUT_STALE' && warning.path === 'current.parts')) {
    const changes = rigInputAssemblyChanges(dir, current.parts, rigInputConfig);
    if (changes.length > 0) {
      rigInput = { config: rigInputConfig, changes };
      replayWarnings.push({ code: 'OUTPUT_STALE', path: 'current.parts',
        message: `current.parts: ${rigInputConfig} changes the assembly config (${changes.join(', ')}); rebuild it upstream-first and record it with rig-create record parts` });
    }
  }
  const staleFinding = (kind: CurrentKind) => [...warnings, ...replayWarnings]
    .find(warning => warning.code === 'OUTPUT_STALE' && warning.path === `current.${kind}`);
  const partsStale = staleFinding('parts') !== undefined;
  const waitForRig = deferAmendedMotion && (partsStale || staleFinding('rig') !== undefined);
  const preparingRig = rigRepair?.command != null && !partsStale && isObject(current.parts)
    && current.parts.adopted === undefined && staleFinding('rig') !== undefined;
  const stale = new Map(CURRENT_KINDS.flatMap(kind => {
    if (kind === 'motion' && waitForRig) return [];
    if (preparingRig && (kind === 'motion' || kind === 'direction')) return [];
    const finding = staleFinding(kind);
    const node = current[kind];
    if (finding && kind === 'motion' && motionMove !== undefined) {
      if (partsStale || staleFinding('rig')) return [];
      const move: NextMove = motionMove ?? { role: 'agent', field: finding.path, awaits: finding.path, command: null,
        act: 'Restore the recorded rig and its compiled model, then run next for the planned render.' };
      return [[kind, move]] as const;
    }
    if (finding && kind === 'parts' && isObject(node) && node.replacement === undefined) {
      const assemble = canonicalAssembleMove(dir, project, node, finding, quote, now, rigInput);
      if (assemble) return [[kind, assemble]] as const;
    }
    if (finding && kind === 'rig' && isObject(node) && isObject(current.parts)) {
      const replaced = supersededByPartsReplacement(current.parts, kind, node);
      if (!partsStale && !replaced && !amendment && rigRepair === undefined) {
        const staged = stagedEditedRigMove(dir, project, node, current.parts, quote, now);
        if (staged) return [[kind, staged]] as const;
      }
      const split = canonicalSplitRigMove(dir, project, node, current.parts, finding, quote, amendment, partsStale, replaced, replayWarnings, preparingRig, now);
      if (preparingRig && rigRepair && !replaced && !split?.command) return [[kind, rigRepair]] as const;
      if (split) return [[kind, split]] as const;
      if (replaced) {
        const retained = adoptedOutputPath(kind, node);
        if (retained) return [[kind, adoptedPartsReplacementMove(dir, project, node, current.parts, retained, quote, amendment, partsStale)]] as const;
        const adoptedConfig = isObject(node.adopted) ? asArray(node.built_from).find(isObject)?.path : undefined;
        const config = amendedConfig ?? (typeof adoptedConfig === 'string' ? adoptedConfig : recordConfig(dir, kind, node));
        const move = currentOutputMove(dir, kind, quote, config ?? '<rig-config.json>');
        const act = `The recorded Parts replacement superseded this rig. Run rig-parts rig and rig-parts check with --parts ${RIG_PARTS}; stage the rig in outputs/rig.next and its check in outputs/rig.next/check. Use the recorded rig configuration or obtain the missing arguments from the operator. Then run ${move.command}.`;
        return [[kind, { ...move, command: null, act }]] as const;
      }
    }
    return finding && isObject(node)
      ? [[kind, rebuildMove(dir, kind, node, finding, quote, replayWarnings, now,
        !partsStale && !amendment && isObject(current.parts) ? current.parts : undefined)]] as const : [];
  }));

  const firstStale = stale.keys().next().value;
  const earliest = firstStale === undefined ? CURRENT_KINDS.length : CURRENT_KINDS.indexOf(firstStale);
  const blocked = (kind: CurrentKind | undefined): boolean => kind !== undefined && CURRENT_KINDS.indexOf(kind) >= earliest;
  const offered = new Map([...missing].filter(([kind]) => !blocked(kind)));
  const adopted = (input: CurrentKind): boolean => {
    const node = current[input];
    return isObject(node) && isObject(node.adopted);
  };
  // An adopted output lives under outputs/vN. Keep its replacement in the upstream
  // sequence when a canonical writer needs it, without inventing an OUTPUT_STALE warning.
  const directionUsesAdoptedInputs = missing.get('direction')?.usesAdoptedInputs === true;
  const needsCanonical = (kind: CurrentKind) => missing.get(kind)?.usesAdoptedInputs === true
    || (kind === 'motion' && directionUsesAdoptedInputs) ? [] : CANONICAL_INPUTS[kind].filter(adopted);
  const replacements = new Set([...stale.keys(), ...offered.keys()].flatMap(needsCanonical));
  const migrated = CURRENT_KINDS.some(adopted);
  const outputs = CURRENT_KINDS.flatMap(kind => {
    const rebuild = stale.get(kind);
    if (rebuild) return [rebuild];
    const waitsFor = needsCanonical(kind);
    if (replacements.has(kind)) {
      const node = current[kind];
      const move = kind === 'rig' && isObject(node) ? migratedConfigMove(dir, kind, quote, node, amendedConfig) : currentOutputMove(dir, kind, quote);
      const act = `Rebuild the adopted ${kind} as a canonical output under ${outputRoot(kind)}/. Record the replacement before recording dependent producer outputs. ${move.act}`;
      if (waitsFor.length === 0) return [{ ...move, act }];
      const upstream = waitsFor.map(input => `current.${input}`).join(' and ');
      return [{ ...move, command: null, act: `Rebuild ${upstream} first. ${act} Then run ${move.command}.` }];
    }
    const offer = offered.get(kind);
    if (!offer) return [];
    const producer = migrated && (kind === 'parts' || kind === 'rig') ? migratedConfigMove(dir, kind, quote, undefined, amendedConfig) : offer.producer;
    return [...(offer.adoption ? [offer.adoption] : []), ...(waitsFor.length === 0 ? [producer] : [])];
  });

  const blockPostOptions = blocked('rig');
  const blockedReviews = new Set(next.moves.filter(move => move.review_act?.kind === 'review-verdict'
    && blocked(STAGE_OUTPUT[move.review_act.stage])).map(move => move.awaits));
  const removed = new Set<string>();
  const forward = next.moves.filter(move => {
    const reviewCommand = blockedReviews.has(move.awaits) && /^rig-create (?:job (?:open|acts)|review) /.test(move.command ?? '');
    if (!reviewCommand && !blocked(forwardOutput(move, next)) && !(blockPostOptions && readsPostOptionContext(move))) return true;
    removed.add(move.awaits);
    return false;
  });
  const retained = new Set(forward.map(move => move.awaits));
  const awaits = next.awaits.filter(target => !removed.has(target) || retained.has(target));
  const moves = [...outputs, ...forward];
  // An existing writer or staged producer owns that output. Read-only moves
  // such as the accepted handoff can coexist with an optional repair.
  const occupied = new Set(CURRENT_KINDS.filter(kind => {
    const stage = `${outputRoot(kind)}.next`;
    return moves.some(({ field, command }) => command?.includes(`rig-create record ${kind} `)
      || (field === `current.${kind}` && command?.includes(stage)));
  }));
  const coverageBlockers = new Map<Finding, string>();
  for (const finding of warnings) {
    const kind = CURRENT_KINDS.find(kind => finding.path === `current.${kind}` || finding.path.startsWith(`current.${kind}.`));
    const node = kind && current[kind];
    if (!kind || blocked(kind) || !isObject(node)) continue;
    const repair = inputCoverageRepairMove(dir, project, node, finding, quote, now, partsStale);
    if (!repair) continue;
    if (repair.command === null) {
      coverageBlockers.set(finding, repair.act);
      continue;
    }
    if (occupied.has(kind)) continue;
    occupied.add(kind);
    moves.push(repair);
  }
  const reportWarnings = coverageBlockers.size || replayWarnings.length ? { warnings: [
    ...(next.warnings ?? []).map(warning => {
      const blocker = coverageBlockers.get(warning);
      return blocker === undefined ? warning : { ...warning, message: `${warning.message} ${blocker}` };
    }),
    ...replayWarnings,
  ] } : {};
  // The answer view can also offer option preparation for already recorded picks.
  const answerView = blockPostOptions && next.effective_stage === 'post-interview' && next.answers
    ? { answers: next.answers.map(answer => {
        if (!POST_GUIDE.test(answer.field)) return answer;
        const { command: _command, ...recorded } = answer;
        return recorded;
      }) }
    : {};
  return { ...next, ...answerView, ...reportWarnings,
    moves, awaits: [...new Set([...outputs.map(move => move.awaits), ...awaits])] };
}
