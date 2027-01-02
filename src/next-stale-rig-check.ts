// Recover split check arguments and prepare the staged rig and check commands.

import { basename, dirname, join, posix } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { REQUIREMENTS_SPEC } from '@rig-c/parts/src/requirements.ts';
import { lstatSync, readFileSync, realpathSync } from './check-reads.ts';
import { asArray, isObject } from './check-context.ts';
import { literalFile } from './choices.ts';
import { currentHash, sha256 } from './current.ts';
import type { NextMove } from './next-report.ts';
import { partsReplacementApi } from './record-replacement.ts';
import { parseRigCheckReport, RIG_CHECK_REPORT_FILE } from './rig-check-report.ts';
import { validateRunRecord } from './run-record.ts';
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
  inDirectory,
  within,
  receiptInputPath,
  assemblePathArg,
} from './next-stale-output.ts';
import { boundRun, type RecoveryBinding, matchesRecoveryFile } from './next-stale-receipts.ts';

const CHECK_SWITCHES = new Set(['--seam-pairs', '--keep-stills', '--all-sets', '--no-extremes', '--json']);
export const CHECK_PATH_FLAGS = new Set(['--source', '--requirements', '--environment', '--wind-band']);
const CHECK_VALUE_FLAGS = new Set(['--page-edges', '--pack-shape', '--page-size', '--set', '--loop-seam-bar', '--loop-seam-cap']);

export function adoptedCheckRecord(root: string, node: JsonObject, receipt: string): JsonObject {
  const entry = asArray(node.files).find(file => isObject(file) && file.path === receipt);
  if (!isObject(entry)) throw new Error('the adopted inventory has no binding for this receipt');
  let bytes: Buffer;
  try { bytes = readFileSync(literalFile(root, receipt)); }
  catch { throw new Error('the receipt is missing or is not a literal file'); }
  if (sha256(bytes) !== entry.sha256) throw new Error('the receipt no longer matches its recorded SHA-256');
  return validateRunRecord(bytes, receipt, { specs: ['rig-run/2'] }).record;
}

export function rebuildCheckArgs(root: string, rig: string, receipt: string, record: JsonObject): string[] {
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

export function boundSplitCheck(root: string, node: JsonObject, rig: JsonObject) {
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

export function stagedRigMove(dir: string, root: string, partsNode: JsonObject, partsStale: boolean, quote: ShellWord,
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

export function visibleSwayCheckRecipe(root: string, project: JsonObject, node: JsonObject, args: string[],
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
