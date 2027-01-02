import { readFileSync } from './check-reads.ts';
import { asArray, isObject, type Finding } from './check-context.ts';
import { literalFile } from './choices-files.ts';
import { jobHash } from './job-outbox.ts';
import { refuse } from './refusal.ts';
import { canonicalProjectStage, hasStageOrder, STAGE_ORDER_SPEC, STAGE_VALUES } from './stages.ts';
import { assertCurrentPartsStructure, riggingContext } from './structure.ts';
import type { JsonObject } from './templates.ts';

export function currentPartsStructureBinding(dir: string, project: JsonObject, target: JsonObject, path: string | undefined, now: number) {
  const rel = path ?? `evidence/structure/current-parts/${String(target.record_sha256)}.json`;
  const at = `signoffs[${asArray(project.signoffs).length}].structure`;
  const remedy = 'run structure-snapshot on current.parts and use its output or pass --structure-file <path>';
  let bytes: Buffer;
  try { bytes = readFileSync(literalFile(dir, rel)); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') refuse('STRUCTURE_DECISIONS_MISSING', `${at}: ${rel} is missing; ${remedy}`);
    return refuse('STRUCTURE_DECISIONS_INVALID', `${at}: ${rel}: ${error instanceof Error ? error.message : String(error)}; ${remedy}`);
  }
  const binding = { path: rel, sha256: jobHash(bytes) };
  assertCurrentPartsStructure(dir, project, binding, now);
  return binding;
}

/** Bind the accepted Parts and structure records before adopting the split interview order. */
export function bindRiggingSignoffContext(dir: string, project: JsonObject, signoff: JsonObject, at: string): void {
  const errors: Finding[] = [];
  const context = riggingContext(dir, project, at, errors);
  if (errors[0] !== undefined) refuse(errors[0].code, errors[0].message);
  if (context !== null) { signoff.accepted_parts = context.accepted_parts as JsonObject; signoff.structure = context.structure as JsonObject; }
  if (!isObject(project.interview)) refuse('RIGGING_INTERVIEW_CONTEXT', 'interview: restore the interview record before adoption');
  project.interview.rigging_context = context;
  if (!hasStageOrder(project)) project.interview.order = { spec: STAGE_ORDER_SPEC, adopted_at: at };
  const cursor = canonicalProjectStage(project.stage);
  if (cursor !== undefined) project.stage = cursor;
  project.stage_values = [...STAGE_VALUES];
}
