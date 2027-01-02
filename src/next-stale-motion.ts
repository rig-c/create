// Match staged motion to the recorded rig and retained render payload.

import { join, posix } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { lstatSync, readFileSync, realpathSync } from './check-reads.ts';
import { asArray, isObject, type Finding } from './check-context.ts';
import { literalFile } from './choices.ts';
import {
  builtFromNameAllowed,
  currentMotionSetBinding,
  currentRigFileBinding,
  isMotionFramesReport,
  outputRoot,
} from './current.ts';
import { motionLoopSeamFindings, readMotionLoopSeamPolicy } from './motion-loop-seam.ts';
import { compareMotionPlanFacts, motionPlanFactsAt } from './motion-plan.ts';
import type { NextMove } from './next-report.ts';
import { RunRecordError, validateRunRecord } from './run-record.ts';
import type { Json, JsonObject } from './templates.ts';
import {
  type ShellWord,
  RIG_ROOT,
  currentOutputMove,
  adoptedRigInventoryMatches,
  within,
  receiptInputPath,
} from './next-stale-output.ts';
import { literalRecoveryTree, matchesRecoveryFile, requireRecoveryRun, withRecoveryHashes } from './next-stale-receipts.ts';

const MOTION_ROOT = outputRoot('motion');
const MOTION_STAGE = `${MOTION_ROOT}.next`;
const RENDER_RECEIPT = 'render-run.json';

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

export function stagedMotionAttestationMove(dir: string, project: JsonObject, node: JsonObject,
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
