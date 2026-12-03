import { accessSync, constants } from 'node:fs';
import { basename, dirname, join, posix } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { assemblyConfigChanges } from '@rig-c/parts/assembly-reading';
import corePackage from '@rig-c/core/package.json';
import partsPackage from '@rig-c/parts/package.json';
import { collectAmendments } from './amend.ts';
import { lstatSync, readFileSync, realpathSync, withExternalCheckRead } from './check-reads.ts';
import { asArray, isObject, type Finding } from './check.ts';
import { literalFile } from './choices.ts';
import { CURRENT_DIRECTION_PATH } from './current-direction.ts';
import { CURRENT_KINDS, RUN_RECORD_NAME, adoptedRigInventoryProblem, builtFromNameAllowed, currentHash, currentShapeFindings, isRunRecordFile, outputRoot, partsAssemblyManifest, partsConfigPath, partsReplacementChain, sha256, supersededByPartsReplacement, type CurrentKind } from './current.ts';
import { directionJson } from './direction.ts';
import { ledgerRows, liveRows } from './fix-ledger.ts';
import type { NextMove, NextReport } from './next.ts';
import { loadPartsSource, locateParts } from './parts-sections.ts';
import { partsReplacementApi } from './record-replacement.ts';
import { assembleInputPaths, assembleWrapperPngBindings, RunRecordError, validateRunRecord } from './run-record.ts';
import { CURRENT_SCENE_PATH, CURRENT_SCENE_SPEC, partsSceneBuildPath, sceneBinding, sceneBytes } from './scene.ts';
import type { Json, JsonObject } from './templates.ts';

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

function verifiedRigConfig(root: string, config: JsonObject | undefined): { path: string; bytes: Buffer } | undefined {
  const path = config?.path;
  if (typeof path !== 'string' || /[\\:\0]/.test(path) || path.startsWith('-') || within(path, RIG_STAGE) || within(path, RIG_ROOT)) return;
  try {
    const bytes = readFileSync(literalFile(root, path));
    if (sha256(bytes) === config?.sha256 && isPartsRigConfig(root, path, bytes)) return { path, bytes };
  } catch { /* The config must be a literal file with the expected bytes. */ }
}

function stagedRigMove(dir: string, root: string, partsNode: JsonObject, partsStale: boolean, quote: ShellWord,
  recipe: { act: string; receipt: string; config: string; checkArgs: string[]; partsDigest?: { sha256: string; replacement: boolean } }): NextMove {
  const { act, receipt, config, checkArgs, partsDigest } = recipe;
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
  const produce = inDirectory(root, [build, check].map(args => args.map(quote).join(' ')).join(' && '), quote);
  return { ...move, role: 'producer', command: `${prepare} && ${produce} && ${move.command}`,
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

function canonicalSplitRigMove(dir: string, project: JsonObject, node: JsonObject, partsNode: JsonObject, finding: Finding,
  quote: ShellWord, amendedConfig: { path: string; sha256: string } | undefined, partsStale: boolean, replaced: boolean,
  warnings: Finding[]): NextMove | undefined {
  if (node.adopted !== undefined || partsNode.adopted !== undefined || !isObject(node.run) || node.run.path !== `${RIG_ROOT}/${RUN_RECORD_NAME}`) return;
  const receipt = `${RIG_ROOT}/${CHECK_RUN}`;
  const rebuild = isObject(node.rebuild) ? node.rebuild : undefined;
  const runs = asArray(rebuild?.runs);
  const [entry] = runs;
  if (rebuild?.recorded !== true || runs.length !== 1 || !isObject(entry) || entry.path !== receipt || entry.spec !== 'rig-run/2') return;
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
    const configs = inputs.filter(input => input.path === configPath);
    if (configs.length !== 1 || configs[0]?.sha256 !== rig.config.sha256) return;
    const config = verifiedRigConfig(root, amendedConfig ?? configs[0]);
    if (!config || !builtFromNameAllowed(config.path)) return;
    // The split rig stamp omits --idle-keys and gate packing flags. For a
    // config without meshes they do not select mesh controls or a motion-gate
    // mesh candidate. Run the rig's default gate and replay the check's own flags.
    const value: Json = JSON.parse(config.bytes.toString('utf8'));
    if (!isObject(value) || !isObject(value.meshes) || Object.keys(value.meshes).length !== 0) return;

    const bound = boundRun(root, 'rig', node, entry);
    const { record: check } = validateRunRecord(bound.bytes, receipt, { specs: ['rig-run/2'] });
    if (!isDeepStrictEqual(entry.argv, check.argv) || !isDeepStrictEqual(rig.package, check.package)) return;
    if (isObject(check.parts_input) && (receiptInputPath(posix.dirname(receipt), String(check.parts_input.path)) !== RIG_PARTS
      || check.parts_input.sha256 !== rig.parts_input.sha256)) return;
    const checkArgs = rebuildCheckArgs(root, RIG_ROOT, receipt, check);
    const replacement = isObject(partsNode.replacement) ? partsNode.replacement : undefined;
    const digest = replaced ? replacement?.result_sha256 : rig.parts_input.sha256;
    if (typeof digest !== 'string') return;
    const act = replaced ? 'The recorded Parts replacement superseded this rig.' : `${staleOutputReason('rig', finding)}.`;
    const move = stagedRigMove(dir, root, partsNode, partsStale, quote, { act, receipt, config: config.path, checkArgs,
      partsDigest: { sha256: digest, replacement: replaced } });
    if (move.command !== null) warnReplayVersion('rig', receipt, check, partsPackage, warnings);
    return move;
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

function replayRuns(dir: string, kind: CurrentKind, node: JsonObject, stage: string, quote: ShellWord, warnings: Finding[]) {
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
      const producer = spec === 'rigc-run/2' ? ['rigc', command, ...argv] : ['rig-parts', ...argv];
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

function directionRebuildSteps(dir: string, target: string, quote: ShellWord): string {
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
  steps.push(`Run rig-create scene write ${quote(dir)} --compose-scene ${scene}, then rig-create direction write ${quote(dir)} --file '<intent.json>'.`);
  steps.push(`Then obtain the compose arguments from the operator and run rig-parts compose from the project root with the same Parts scene into a fresh ${target}.`);
  return steps.join(' ');
}

function staleOutputReason(kind: CurrentKind, finding: Finding): string {
  return finding.message.replace(`; rebuild it upstream-first and record it with rig-create record ${kind}`, '');
}

function assemblePathArg(path: string): string {
  return path.startsWith('-') ? `./${path}` : path;
}

function assembleInputArgs(root: string, receipt: string, run: JsonObject, builtFrom: JsonObject[]): string[] {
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
  for (const binding of assembleWrapperPngBindings(run, `${receipt}.wrapper_pngs`, inputs, protectedRoots)) {
    if (!builtFrom.some(input => input.path === binding.path && input.sha256 === binding.sha256)) {
      throw new Error(`${receipt} binds ${binding.path}, which has no matching built_from entry; recover that binding before rebuilding Parts`);
    }
    verifyFile('a wrapper PNG', binding.path);
  }
  return inputArgs;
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

    const args = assembleInputArgs(root, receipt, run, asArray(node.built_from).filter(isObject));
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
    const assemble = ['rig-parts', 'assemble', ...args, '--config', assemblePathArg(rebuildConfig), '--out', PARTS_STAGE].map(quote).join(' ');
    const check = `rig-parts check-parts --parts ${PARTS_STAGE}/rig --out ${PARTS_STAGE}/check`;
    const prepare = inDirectory(join(root, dirname(PARTS_STAGE)),
      `test -w .. && test -x .. && test -w . && test -x . && mkdir -- ${quote(basename(PARTS_STAGE))}`, quote);
    const produce = inDirectory(root, `${assemble} && ${check}`, quote);
    const record = currentOutputMove(root, 'parts', quote, assemblePathArg(rebuildConfig)).command;
    return { role: 'producer', field, awaits: field, command: `${prepare} && ${produce} && ${record}`,
      act: `${act} Rebuild from the recorded assemble inputs using ${rebuildConfig}, check ${PARTS_STAGE}/rig, then record the green Parts. Recover any separately supplied requirements before attempting to repeat their gates.` };
  } catch (error) {
    const why = error instanceof RunRecordError ? `${error.path}: ${error.why}` : error instanceof Error ? error.message : String(error);
    return pending(`${why}. Restore the bound inputs or obtain the assemble arguments from the operator.`);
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
    return change.change === 'depth' ? 'rig-parts depth-apply --source-sha256 <current Parts tree digest>' : 'rig-parts replace-parts';
  }).join(', then ');
  const inputs = config === undefined ? 'the original assemble config and inputs' : `${quote(config)} and the original assemble inputs`;
  const act = [
    `${staleOutputReason('parts', finding)}. Preserve the existing Parts tree and replacement receipts at an unused backup path.`,
    `Re-assemble with ${inputs}, run rig-parts check-parts in ${target}, then record the assemble with ${assemble.command}.`,
    `Re-apply the recorded changes in order: ${reapply}. Obtain the original arguments and regenerate inputs for the newly recorded Parts set as needed.`,
    `For each step, stage the new set under ${target}/rig, run rig-parts check-parts with output under ${target}/check, and run rig-create record parts ${quote(dir)} --from ${target} --replacement-record <staged receipt> before starting the next step or rebuilding the rig.`,
  ].join(' ');
  return { role: 'agent', field: finding.path, awaits: finding.path, command: null, act };
}

function rebuildMove(dir: string, kind: CurrentKind, node: JsonObject, finding: Finding, quote: ShellWord, warnings: Finding[]): NextMove {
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
  else if (kind === 'direction') tasks.push(directionRebuildSteps(dir, target, quote));
  else if (!complete) tasks.push(`Obtain the render arguments from the operator and render into a fresh ${target}.`);
  if (producer) tasks.push(`Recorded producer ${runs.length === 1 ? 'step' : 'steps'}: ${complete ? staged : producer}.`);
  tasks.push(canBindWriterConfig && config === undefined
    ? `After rebuilding, run ${record} with --config set to the exact producer config supplied by the operator.`
    : `After rebuilding, run ${record}.`);
  return { role: complete && !needsParts && missing.length === 0 ? 'producer' : 'agent', field, awaits: field, command: null, act: tasks.join(' ') };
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
  { rigInputConfig, rigRepair }: { rigInputConfig?: string; rigRepair?: NextMove }): NextReport {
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
    if (finding && kind === 'parts' && isObject(node) && node.replacement === undefined) {
      const assemble = canonicalAssembleMove(dir, project, node, finding, quote, now, rigInput);
      if (assemble) return [[kind, assemble]] as const;
    }
    if (finding && kind === 'rig' && isObject(node) && isObject(current.parts)) {
      const replaced = supersededByPartsReplacement(current.parts, kind, node);
      const split = canonicalSplitRigMove(dir, project, node, current.parts, finding, quote, amendment, partsStale, replaced, replayWarnings);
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
    return finding && isObject(node) ? [[kind, rebuildMove(dir, kind, node, finding, quote, replayWarnings)]] as const : [];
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
  // The answer view can also offer option preparation for already recorded picks.
  const answerView = blockPostOptions && next.effective_stage === 'post-interview' && next.answers
    ? { answers: next.answers.map(answer => {
        if (!POST_GUIDE.test(answer.field)) return answer;
        const { command: _command, ...recorded } = answer;
        return recorded;
      }) }
    : {};
  return { ...next, ...answerView, ...(replayWarnings.length ? { warnings: [...(next.warnings ?? []), ...replayWarnings] } : {}),
    moves: [...outputs, ...forward], awaits: [...new Set([...outputs.map(move => move.awaits), ...awaits])] };
}
