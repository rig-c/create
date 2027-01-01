import type { RecordFinding } from './check-project-record.ts';
import { asArray, isObject } from './review-versions.ts';
import { PartsUnreadable, readPartsSections, type PartsSections } from './parts-sections.ts';
import type { JsonObject } from './templates.ts';
import { deriveWaypoints, TURN_QUESTION_SPEC, type DerivedSet } from './waypoints.ts';

export function projectWaypoints(project: JsonObject, parts: PartsSections, legacyPost: boolean): DerivedSet {
  const interview = isObject(project.interview) ? project.interview : {};
  const turnInterview = asArray(interview.waypoints).some(w => isObject(w) && w.id === 'turn')
    || interview.turn_question === TURN_QUESTION_SPEC;
  return deriveWaypoints(parts.sections, turnInterview, legacyPost);
}

/** Read the installed question source and validate the record against it. */
export function checkProjectWaypoints(dir: string, project: JsonObject, legacyPost: boolean, refusals: RecordFinding[],
  check: (parts: PartsSections, derived: DerivedSet) => void) {
  let parts: PartsSections | null = null;
  let derived: DerivedSet | null = null;
  try {
    parts = readPartsSections(dir);
    derived = projectWaypoints(project, parts, legacyPost);
    check(parts, derived);
  } catch (e) {
    if (!(e instanceof PartsUnreadable)) throw e;
    refusals.push({ code: e.code, path: '@rig-c/parts', message: e.message });
  }
  return { parts, derived };
}
