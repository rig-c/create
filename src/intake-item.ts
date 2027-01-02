import { isObject, type Item } from './check-context.ts';
import { classify } from './check-interview.ts';
import type { JsonObject } from './templates.ts';

export const INTAKE_QUESTION = 'intake_suitability';

/** Optional item for the explicit choice writers only, never global approval readers. */
export function intakeItem(project: JsonObject): Item | undefined {
  const intake = isObject(project.intake) ? project.intake : null;
  const record = intake && isObject(intake.choice) ? intake.choice : null;
  if (!record) return undefined;
  return { id: INTAKE_QUESTION, kind: 'framing', path: 'intake.choice.answer', record, raw: record.answer ?? null, state: classify(record.answer, { collection: null }) };
}
