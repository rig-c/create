/** Motion frame-set, loop-seam, and render-run verification for `record motion`. */
import { posix } from 'node:path';
import { readFileSync } from './check-reads.ts';
import { isObject } from './check.ts';
import { literalFile } from './choices.ts';
import { literal } from './current-inventory.ts';
import { currentRigFileBinding, isMotionFramesReport, outputRoot, sha256 } from './current.ts';
import { motionLoopSeamFindings, readMotionLoopSeamPolicy } from './motion-loop-seam.ts';
import { compareMotionPlanFacts, motionPlanForRecording } from './motion-plan.ts';
import {
  BUILD_DIR, MODEL_FILE, MOTION_REBUILD_NOTE, RENDER_RUN_FILE, type FileHash, type RecordDetails,
  bindRunInputs, runAt,
} from './record-inputs.ts';
import { decodeRecordJson } from './record-json.ts';
import { requireInventoried } from './record-outputs-rig.ts';
import { refuse } from './refusal.ts';
import type { Json, JsonObject } from './templates.ts';

// Older sidecars can omit measurements. Validate the identities and counts they actually declare.
function validFrameSet(set: Json): boolean {
  if (!isObject(set)) return false;
  const text = (s: string) => !s.includes('\0') && Buffer.from(s).toString('utf8') === s;
  return (set.dir === undefined || (literal(set.dir) && text(set.dir)))
    && (set.animation === undefined || set.animation === null || (typeof set.animation === 'string' && text(set.animation)))
    && (set.fps === undefined || (typeof set.fps === 'number' && Number.isFinite(set.fps) && set.fps > 0))
    && (set.duration === undefined || (typeof set.duration === 'number' && Number.isFinite(set.duration) && set.duration >= 0))
    && [set.written, set.sampled, set.stride].every(n => n === undefined || (typeof n === 'number' && Number.isSafeInteger(n) && n > 0));
}

function verifyFrames(dir: string, from: string, framesPath: string, expected: string | undefined) {
  let bytes: Buffer;
  let frames: Json;
  try {
    bytes = readFileSync(literalFile(dir, framesPath));
    frames = decodeRecordJson(bytes);
  } catch { return refuse('RECORD_MOTION_FRAMES_INVALID', `${framesPath}: expected rigc's frames.json; render into ${from} and record again`); }
  requireInventoried(framesPath, sha256(bytes), expected);
  if (!isObject(frames) || !isMotionFramesReport(frames) || !Array.isArray(frames.sets) || !frames.sets.every(validFrameSet)) {
    refuse('RECORD_MOTION_FRAMES_INVALID', `${framesPath}: expected rigc-frames/1 with at least one frame set; render into ${from} and record again`);
  }
}

export function recordMotion(dir: string, project: JsonObject, from: string, byPath: Map<string, string>, now: number): RecordDetails {
  const root = outputRoot('motion');
  const model = currentRigFileBinding(project, MODEL_FILE);
  if (!model) refuse('RECORD_MOTION_RIG_INVALID', 'current.rig.files: record the rig with its compiled model before recording motion');
  let modelBytes: Buffer;
  try { modelBytes = readFileSync(literalFile(dir, model.path)); }
  catch { return refuse('RECORD_MOTION_RIG_INVALID', `${model.path}: restore the compiled model or record the rig again before rendering`); }
  const actualModelSha = sha256(modelBytes);
  if (actualModelSha !== model.sha256) {
    refuse('RECORD_MOTION_RIG_INVALID', `${model.path}: sha256 ${actualModelSha} differs from current.rig (${model.sha256}); restore the bound model or record the rig again, then re-render`);
  }

  const framesPath = `${from}/frames.json`;
  const plan = motionPlanForRecording(project, now);
  const comparison = plan && compareMotionPlanFacts(dir, project, plan.facts, { path: framesPath, sha256: byPath.get(`${root}/frames.json`) });
  const planProblem = comparison && comparison.findings[0];
  if (planProblem) refuse(planProblem.code, planProblem.message);
  verifyFrames(dir, from, framesPath, byPath.get(`${root}/frames.json`));
  const { policy: seamPolicy, binding: seamBinding, finding: policyProblem } = readMotionLoopSeamPolicy(dir);
  if (policyProblem) refuse(policyProblem.code, policyProblem.message);
  const seamProblem = motionLoopSeamFindings(dir, seamPolicy, byPath, root, from)
    .find(finding => finding.code !== 'MOTION_LOOP_SEAM_UNJUDGED' || seamPolicy !== undefined);
  if (seamProblem) refuse(seamProblem.code, seamProblem.message);
  const runPath = `${root}/${RENDER_RUN_FILE}`;
  const runHash = byPath.get(runPath);
  const builtFrom: FileHash[] = [model];
  if (comparison?.periodBinding) builtFrom.push(comparison.periodBinding);
  const extraBound = seamBinding ? [seamBinding] : undefined;
  const motionPlan = plan ? { motion_plan: plan.reference } : {};
  if (runHash === undefined) {
    return {
      built_with: {},
      built_from: builtFrom,
      ...motionPlan,
      ...(extraBound ? { extra_bound: extraBound } : {}),
      rebuild: { recorded: false, note: MOTION_REBUILD_NOTE },
    };
  }

  const rendered = runAt(dir, from, RENDER_RUN_FILE, 'rigc-run/2', 'render', byPath, 'motion');
  if (!rendered.outputs.has(`${root}/frames.json`)) {
    refuse('RECORD_MOTION_FRAMES_INVALID', `${framesPath}: is not covered by ${from}/${RENDER_RUN_FILE}; re-render into a clean ${from} and record again`);
  }
  const inputs = rendered.record.inputs as JsonObject[];
  const skeleton = inputs.find(input => input.role === 'skeleton')!;
  const skeletonRelative = `${BUILD_DIR}/skeleton.json`;
  const binding = currentRigFileBinding(project, skeletonRelative);
  if (!binding || posix.normalize(posix.join(from, String(skeleton.path))) !== binding.path || skeleton.sha256 !== binding.sha256) {
    refuse('RECORD_MOTION_RIG_INVALID', `${from}/${RENDER_RUN_FILE}.inputs: render the skeleton bound in current.rig at ${binding?.path ?? `${outputRoot('rig')}/${skeletonRelative}`} and record again`);
  }
  for (const input of inputs.filter(input => input.role === 'atlas' || input.role === 'model')) {
    const relative = input.role === 'model' ? MODEL_FILE : `${BUILD_DIR}/skeleton.atlas`;
    const expected = currentRigFileBinding(project, relative);
    if (!expected || posix.normalize(posix.join(from, String(input.path))) !== expected.path || input.sha256 !== expected.sha256) {
      refuse('RECORD_MOTION_RIG_INVALID', `${from}/${RENDER_RUN_FILE}.inputs: use the ${String(input.role)} bound in current.rig at ${expected?.path ?? `${outputRoot('rig')}/${relative}`} and record again`);
    }
  }
  bindRunInputs(dir, from, root, RENDER_RUN_FILE, inputs, byPath, builtFrom, `re-render into a clean ${from} and record again`);
  const pkg = rendered.record.package as JsonObject;
  const run = { path: runPath, sha256: runHash };
  return {
    built_with: { [String(pkg.name)]: pkg.version! },
    built_from: builtFrom,
    ...motionPlan,
    ...(extraBound ? { extra_bound: extraBound } : {}),
    run,
    rebuild: { recorded: true, runs: [{ ...run, spec: 'rigc-run/2', argv: rendered.record.argv! }] },
  };
}
