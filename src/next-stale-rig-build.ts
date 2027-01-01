// Recover input coverage for combined rig-parts build receipts.
import partsPackage from '@rig-c/parts/package.json';
import { accessSync, constants } from 'node:fs';
import { basename, dirname, join, posix } from 'node:path';
import { lstatSync, readFileSync, realpathSync } from './check-reads.ts';
import { asArray, isObject, type Finding } from './check-context.ts';
import { literalFile } from './choices-files.ts';
import { sha256, builtFromNameAllowed } from './current-inventory.ts';
import { jobRuntimeExecArgv } from './job-writer.ts';
import type { NextMove } from './next-report.ts';
import { compareVersions, exactVersion } from './package-upgrades.ts';
import { locateParts } from './parts-sections.ts';
import { RunRecordError, validateRunRecord } from './run-record.ts';
import type { JsonObject } from './templates.ts';
import {
  type ShellWord,
  RIG_ROOT,
  RIG_STAGE,
  PARTS_ROOT,
  RIG_PARTS,
  inDirectory,
  receiptInputPath,
  assemblePathArg,
  within,
} from './next-stale-output.ts';
import { replayRuns, hasStagedOut } from './next-stale-replay.ts';
import { boundRun, matchesRecoveryFile, withRecoveryHashes } from './next-stale-receipts.ts';
import {
  buildInputBindings,
  decodeBuildObject,
  retainedRigBuildSpelling,
  verifyBuildConfigInputs,
} from './next-stale-rig-build-evidence.ts';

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
    if (!value || value.startsWith('--') || value.includes('\0') || Buffer.from(value).toString('utf8') !== value || (!BUILD_INPUT_ROLES.has(role) && !BUILD_VALUE_FLAGS.has(role))) {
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

/** Offer a rebuild from current inputs. Missing historical hashes cannot be recovered. */
export function rigBuildCoverageMove(dir: string, node: JsonObject, finding: Finding, quote: ShellWord): NextMove | undefined {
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
    const bindings = buildInputBindings(node.built_from);
    if (inputs.get('config') !== config || bindings.get(config) !== configDigest) {
      return pending('Restore the exact config binding shared by the receipt and retained --config argument.');
    }
    const tied = [...bindings].filter(([path, digest]) => path !== config && digest === configDigest);
    if (tied.length) {
      return pending(`CURRENT_RIG_CONFIG_AMBIGUOUS: The recorded config digest is tied across ${[config, ...tied.map(([path]) => path)].map(path => JSON.stringify(path)).join(', ')}. Resolve the tie before offering the combined rebuild.`);
    }
    if ([...bindings].some(([path, digest]) => path === PARTS_ROOT || path === RIG_PARTS || !matchesRecoveryFile(root, path, digest))) {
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
    const pkg = parts === null ? null : decodeBuildObject(readFileSync(join(parts, 'package.json')), '@rig-c/parts/package.json');
    if (parts === null || !isObject(pkg) || pkg.name !== partsPackage.name || !exactVersion(pkg.version)
      || !pkg.version.split('.').every(part => Number.isSafeInteger(Number(part))) || compareVersions(pkg.version, '2.72.0') < 0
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
    const original = legacy ? undefined : retainedRigBuildSpelling(root, RIG_ROOT, node, run, config, configDigest);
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
    // Historical argv can name files with no recorded hash. Snapshot the literal
    // files used by this offer, without claiming equality with historical input bytes.
    const evidence = [...bindings].map(([path, digest]) => ({ path, sha256: digest }));
    for (const path of new Set(inputs.values())) {
      if (!bindings.has(path)) evidence.push({ path, sha256: sha256(readFileSync(literalFile(root, path))) });
    }
    evidence.push({ path: receipt, sha256: sha256(bytes) });
    if (original) evidence.push(original.evidence);
    return withRecoveryHashes(root, { role: 'producer', field, awaits: field, command: `${prepare} && ${build} && ${record}`,
      act: `Optionally rebuild from the current files named by the retained argv and record the successful build. ${coverage}` }, evidence, quote);
  } catch (error) {
    const why = error instanceof RunRecordError ? error.why : error instanceof Error ? error.message : String(error);
    return pending(`Cannot verify the retained rebuild inputs. ${why}`);
  }
}
