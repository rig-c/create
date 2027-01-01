import { join } from 'node:path';
import { lstatSync, realpathSync } from './check-reads.ts';
import { currentHash, outputRoot } from './current-inventory.ts';
import type { JsonObject } from './templates.ts';
import { derivedStepKind } from './derived-plan.ts';
import { stageOfStep } from './stages.ts';

export function literalPartsHash(dir: string): string | undefined {
  try {
    const root = realpathSync(dir);
    const path = outputRoot('parts');
    const output = join(root, path);
    if (realpathSync(output) === output && lstatSync(output).isDirectory()) return currentHash(root, path);
  } catch { /* Without a literal output tree there is no Parts evidence to advance from. */ }
}

export function openProductionSteps({ steps, project }: { steps: JsonObject[]; project: JsonObject }, stage: 'parts' | 'rigging' | 'post'): JsonObject[] {
  return steps.filter(step => (step.phase === 'rig' || step.phase === 'post')
    && stageOfStep(step.phase, String(step.id)) === stage
    && step.status !== 'done' && !derivedStepKind(project, step));
}
