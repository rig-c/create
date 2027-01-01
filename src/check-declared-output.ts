import type { RecordFinding } from './check-project-record.ts';
import { PLANNED_MOTION_RENDER_MISSING, PLANNED_SEETHROUGH_LAYERS_MISSING } from './check-planned-outputs.ts';
import { isObject } from './review-versions.ts';
import type { JsonObject } from './templates.ts';

type Finding = RecordFinding & { readonly remedy?: string };
type CurrentKind = 'parts' | 'rig' | 'motion' | 'direction';
type PhysicsStep = { record: JsonObject };
type CheckedOutputs = { refusals: Finding[]; warnings: Finding[]; bound_layers?: string };

interface DeclaredOutputReaders {
  physicsStep: 'constraints';
  hasRecordedMotionRender(dir: string, project: JsonObject): boolean;
  plannedRigPhysicsFinding(dir: string, project: JsonObject, step: PhysicsStep, requireDeclaration: boolean): Finding | undefined;
  outputRoot(kind: CurrentKind): string;
  boundAdvanceOutputFinding(dir: string, project: JsonObject, kind: CurrentKind, stage: string, checked: CheckedOutputs): Finding | undefined;
  producerBarFinding(dir: string, project: JsonObject, step: JsonObject, now: number): Finding | undefined;
  boundLayers(dir: string, project: JsonObject): string | undefined;
  withProjectRestore(code: string, path: string, reason: string, alternative: string): Finding;
}

export type DeclaredStepOutput =
  | { id: 'seethrough'; boundLayers: string | undefined }
  | { id: 'motion'; stale: boolean }
  | { id: DeclaredOutputReaders['physicsStep']; step: PhysicsStep; requireDeclaration: boolean }
  | { id: 'current'; kind: CurrentKind; steps: readonly JsonObject[]; now: number;
      checked: CheckedOutputs };

/**
 * Undefined means the declared output meets this row's evidence requirement.
 * Callers supply the verified Layers binding and any motion staleness from the
 * surrounding check. The caller decides when to check and how to date a finding.
 * Current output groups also need a live binding and the evidence for their declared rows.
 */
export function checkDeclaredOutput(dir: string, project: JsonObject, output: DeclaredStepOutput, readers: DeclaredOutputReaders): Finding | undefined {
  switch (output.id) {
    case 'seethrough': {
      if (output.boundLayers) return;
      const path = 'plan.steps[seethrough]';
      return { code: PLANNED_SEETHROUGH_LAYERS_MISSING, path,
        message: `${path}: the completed step needs a bound layers.json from the registered painting, its verified opaque working copy, or the registered PSD used for export. Restore the recorded folder, prepare See-through layers, or register an authored PSD with rig-create input add <PSD> --origin <origin> and export it with rig-parts layers --export <run-folder> <PSD>. Bind the folder with rig-create derived add --source <actual-layer-source> --file <run-folder>.` };
    }
    case 'motion': {
      if (!output.stale && readers.hasRecordedMotionRender(dir, project)) return;
      const code = PLANNED_MOTION_RENDER_MISSING;
      const path = 'plan.steps[motion]';
      const reason = 'the step needs the verified frame inventory bound by current.motion before done';
      const motion = isObject(project.current) ? project.current.motion : undefined;
      return !output.stale && isObject(motion)
        ? readers.withProjectRestore(code, path, reason, 'If rebuilding, render the rig and run rig-create record motion --from <render-out>.')
        : { code, path, message: output.stale
          ? `${path}: current.motion is stale. Render the current rig and run rig-create record motion --from <render-out> before advancing.`
          : `${path}: ${reason}. Restore the recorded files or render the rig and run rig-create record motion --from <render-out>.` };
    }
    case readers.physicsStep:
      return readers.plannedRigPhysicsFinding(dir, project, output.step, output.requireDeclaration);
    case 'current': {
      const { kind, steps, checked } = output;
      const path = `current.${kind}`;
      const invalid = checked.refusals.find(finding => finding.path === path
        || finding.path.startsWith(`${path}.`) || finding.path.startsWith(`${readers.outputRoot(kind)}/`));
      if (invalid) return invalid;
      const binding = readers.boundAdvanceOutputFinding(dir, project, kind, 'complete plan work', checked);
      if (binding) return binding;
      for (const step of steps) {
        const policy = readers.producerBarFinding(dir, project, step, output.now);
        if (policy) return policy;
      }
      if (kind === 'parts' && steps.some(step => step.id === 'seethrough')) {
        const boundLayers = checked.bound_layers ?? readers.boundLayers(dir, project);
        return checkDeclaredOutput(dir, project, { id: 'seethrough', boundLayers }, readers);
      }
      if (kind === 'motion') return checkDeclaredOutput(dir, project, { id: 'motion', stale: false }, readers);
      const constraints = kind === 'rig' ? steps.find(step => step.id === readers.physicsStep) : undefined;
      if (constraints) return checkDeclaredOutput(dir, project, {
        id: readers.physicsStep, step: { record: constraints }, requireDeclaration: true,
      }, readers);
      return;
    }
  }
}
