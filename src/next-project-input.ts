import { resolve } from 'node:path';
import { checkProject, type Finding } from './check.ts';
import { isBindingPathString } from './collection-binding-files.ts';
import type { RigPartsMembership } from './current.ts';
import { refuse, USAGE_EXIT } from './refusal.ts';
import type { JsonObject } from './templates.ts';

const FATAL_CODES = new Set(['PROJECT_JSON_MISSING', 'PROJECT_JSON_INVALID', 'SCHEMA_UNKNOWN', 'STAGE_UNKNOWN']);

export function resolveNextDirectory(selector: string): string {
  if (selector === '' || !isBindingPathString(selector)) {
    refuse('NEXT_USAGE', 'next: expected a non-empty project directory path without NUL or unpaired surrogates; usage: rig-create next [<project dir>] [--json]', USAGE_EXIT);
  }
  return resolve(selector);
}

interface CheckedProject {
  project: JsonObject;
  projectBytes: Buffer;
  assertUnchanged: () => void;
}

export function readCheckedNextProject(projectDirArg: string, now: number, onGeneratorProvenance?: (notice: string) => void) {
  const dir = resolveNextDirectory(projectDirArg);
  let snapshot: CheckedProject | undefined;
  let flattenedPainting: string | undefined;
  let layerInputPaths: readonly string[] = [];
  let partsDisplayNotice: Finding | undefined;
  let partsMembership: RigPartsMembership | undefined;
  const report = checkProject(dir, undefined, {
    now, readOnly: true, rawStageReport: true, includeRoutedAnswerWarnings: true,
    ...(onGeneratorProvenance === undefined ? {} : { onGeneratorProvenance }),
    onStoredProject(project, projectBytes, assertUnchanged) {
      assertUnchanged();
      snapshot = { project, projectBytes, assertUnchanged };
    },
    onFlattenedPainting: path => { flattenedPainting = path.startsWith('-') ? `./${path}` : path; },
    onLayerInputPaths: paths => { layerInputPaths = paths; },
    onPartsDisplayNotice: finding => { partsDisplayNotice = finding; },
    onPartsMembership: membership => { partsMembership = membership; },
  });
  const fatal = report.refusals.find(finding => FATAL_CODES.has(finding.code));
  if (fatal) refuse(fatal.code, fatal.message);
  if (!snapshot) refuse('PROJECT_JSON_INVALID', 'project.json: restore the readable checked project and retry next');
  snapshot.assertUnchanged();
  return { dir, ...snapshot, report, flattenedPainting, layerInputPaths, partsDisplayNotice, partsMembership };
}
