import { existsSync } from './check-reads.ts';
import { currentRigFileBinding } from './current.ts';
import { MOTION_LOOP_SEAM_POLICY_PATH, motionLoopSeamFindings } from './motion-loop-seam.ts';
import { compareMotionPlanFacts, motionPlanFactsAt } from './motion-plan.ts';
import { join, posix } from 'node:path';
import { shellWord } from './job-acts.ts';
import { currentStepPlan } from './stages.ts';
import type { JsonObject } from './templates.ts';
import type { NextMove } from './next-report.ts';
import { stagedSeamInventory } from './next-composition-evidence.ts';
import { MOTION_LOOP_SEAM_STARTING_BUDGET, stagingFileAllowed, type PostStaging } from './layers-parts-staging.ts';

export function motionMove(stage: PostStaging, project: JsonObject, now: number,
  stagedMotionRigStatus: (dir: string, project: JsonObject) => 'matches' | 'stale' | undefined): NextMove | undefined {
  const { dir, root, from, field, seam, flags, preserveStaging, inProject, record, retouchPathExists } = stage;
  const model = currentRigFileBinding(project, 'check/build/skeleton.model.json');
  if (!model) return;
  if (!stagingFileAllowed(dir, `${from}/frames.json`)) {
    return preserveStaging(`RECORD_FROM_INVALID: ${from}/frames.json must be a regular project file without symlinks.`);
  }
  const facts = motionPlanFactsAt(project, now);
  const stagedRig = stagedMotionRigStatus(dir, project);
  const staleRig = stagedRig === 'stale';
  const hasFrames = existsSync(join(dir, from, 'frames.json'));
  const occupied = (seam || facts || stagedRig !== undefined) && retouchPathExists(dir, from);
  if (!staleRig && (hasFrames || (occupied && facts?.idle_fps !== undefined))) {
    const inventory = seam || facts?.idle_fps !== undefined ? stagedSeamInventory(dir, root, from, 'motion') : new Map<string, string>();
    if (facts) {
      const frameIndex = { path: `${from}/frames.json`, sha256: inventory.get(`${root}/frames.json`) };
      const [problem] = compareMotionPlanFacts(dir, project, facts, frameIndex).findings;
      if (problem) return preserveStaging(`${problem.code}: ${problem.message}.`);
    }
    if (seam) {
      const [problem] = motionLoopSeamFindings(dir, seam, inventory, root, from);
      if (problem) return preserveStaging(`${problem.code}: ${problem.message}.`);
    }
    const move = record();
    return stagedRig === 'matches' ? { ...move, act: 'Record the staged motion.' } : move;
  }
  if (occupied && !staleRig) return preserveStaging(`Inspect the incomplete render in ${from}.`);
  const periodProblem = facts && compareMotionPlanFacts(dir, project, facts).findings[0];
  if (periodProblem) return { role: 'agent', field, awaits: field, command: null,
    act: `${periodProblem.code}: ${periodProblem.message}. Run next again after repairing the rig or proposing the intended period.` };
  const motionSeamNote = seam
    ? ` with --loop-seam-bar and --loop-seam-cap from ${MOTION_LOOP_SEAM_POLICY_PATH}`
    : ` (if declaring a loop-seam budget in ${MOTION_LOOP_SEAM_POLICY_PATH}, write it first so next adds --loop-seam-bar and --loop-seam-cap)`;
  const fps = facts?.idle_fps;
  const planPath = fps === undefined ? currentStepPlan(project, 'motion', now)?.path : undefined;
  const planSource = typeof planPath === 'string' && planPath.trim() ? `the motion plan file ${shellWord(planPath)} or ` : '';
  const fpsSource = fps === undefined
    ? ` Fill <frames-per-second> with the fps from ${planSource}the notes in proposal.json in the rig-parts propose --out folder (look for “once per ... idle at ... fps”).`
    : '';
  const reserve = staleRig ? `mkdir -- ${from} && ` : '';
  const preserve = staleRig
    ? `${from}/render-run.json binds different rig inputs. Preserve ${from} by moving the whole tree to an unused path, then run this render command. Run next again after rendering for the record command. `
    : '';
  return { role: 'producer', field: 'current.motion', awaits: 'current.motion',
    command: inProject(`${reserve}rigc render --candidate ${shellWord(posix.dirname(model.path))} --out ${from} --animation idle --fps ${fps ?? "'<frames-per-second>'"}${flags}`),
    act: `${preserve}Render the recorded rig at the requested sample rate${motionSeamNote}, then record the staged motion. ${MOTION_LOOP_SEAM_STARTING_BUDGET} --max defaults to 256 pixels on the long side.${fpsSource}` };
}
