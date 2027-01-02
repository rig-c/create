import { join } from 'node:path';
import { lstatSync, readFileSync } from './check-reads.ts';
import { generatorProvenanceNotice } from './generator-provenance.ts';
import { translateInvariants } from './invariants.ts';
import { decodeRecordObject } from './record-json.ts';
import { asArray, isObject } from './review-versions.ts';
import type { Json, JsonObject } from './templates.ts';

export const PROJECT_SCHEMA = 'rig-create/project@0';

export interface RecordFinding {
  readonly code: string;
  readonly path: string;
  readonly message: string;
}

type ProjectSource = { candidate: JsonObject } | { file: string } | { failure: RecordFinding };

function invalid(path: string, reason: string): RecordFinding {
  return { code: 'PROJECT_JSON_INVALID', path, message: `${path}: ${reason}` };
}

/**
 * Inspect the directory entry before recording reads. The recorder hashes
 * files after a successful lstat, which would follow a rejected symlink.
 * A candidate replaces the disk record even when the latter is absent.
 */
export function projectSource(dir: string, candidate: JsonObject | undefined): ProjectSource {
  if (candidate !== undefined) return { candidate };
  const file = join(dir, 'project.json');
  try {
    const entry = lstatSync(file, { throwIfNoEntry: false });
    if (!entry) {
      return { failure: { code: 'PROJECT_JSON_MISSING', path: file, message: `${file} does not exist; run the check in a project folder or name one` } };
    }
    if (entry.isFile()) return { file };
  } catch { /* An unreadable entry cannot supply the project record. */ }
  return { failure: invalid(file, 'restore project.json as a regular file without a symlink') };
}

function readProjectSource(source: ProjectSource): { project: JsonObject } | { failure: RecordFinding } {
  if ('failure' in source) return source;
  if ('candidate' in source) return { project: source.candidate };
  const { file } = source;
  try {
    return { project: decodeRecordObject(readFileSync(file)) };
  } catch {
    return { failure: invalid(file, 'restore a UTF-8 JSON object with unique keys') };
  }
}

interface StageOrder<S extends string> {
  stages: readonly string[];
  recognizes: (values: Json | undefined) => boolean;
  canonical: (stage: unknown) => S | undefined;
}

/** Schema and cursor failures precede all project-dependent checks. */
export function projectHeader<S extends string>(
  source: ProjectSource, dir: string, holes: RecordFinding[], order: StageOrder<S>,
  onGeneratorProvenance?: (notice: string) => void,
) {
  const refusals: RecordFinding[] = [];
  const warnings: RecordFinding[] = [];
  const fail = () => ({ valid: false as const, report: {
    ok: false,
    project_dir: dir,
    stage: null,
    effective_stage: null,
    parts: null,
    derived: null,
    invariants: null,
    provenance: [],
    feedback: [],
    refusals,
    warnings,
    ...(holes.length ? { holes } : {}),
  } });

  const read = readProjectSource(source);
  if ('failure' in read) {
    refusals.push(read.failure);
    return fail();
  }
  const { project } = read;
  const generatorNotice = onGeneratorProvenance && generatorProvenanceNotice(project);
  if (generatorNotice) onGeneratorProvenance?.(generatorNotice);
  if (project.schema !== PROJECT_SCHEMA) {
    refusals.push({ code: 'SCHEMA_UNKNOWN', path: 'schema', message: `schema is ${JSON.stringify(project.schema ?? null)}; this check reads ${PROJECT_SCHEMA}` });
    return fail();
  }
  const stage = typeof project.stage === 'string' ? project.stage : null;
  const cursor = order.canonical(stage);
  if (stage === null || cursor === undefined) {
    refusals.push({ code: 'STAGE_UNKNOWN', path: 'stage', message: `stage is ${JSON.stringify(project.stage ?? null)}; the stages are ${order.stages.join(', ')}` });
    return fail();
  }
  const invariants = translateInvariants(project);
  if (!order.recognizes(project.stage_values)) {
    const values = asArray(project.stage_values).map(value => typeof value === 'string' ? value : JSON.stringify(value));
    warnings.push({ code: 'STAGE_VALUES_STALE', path: 'stage_values', message: `stage_values is [${values.join(', ')}]; the order in src/stages.ts is [${order.stages.join(', ')}]; the next advance or step-status write regenerates it` });
  }
  return { valid: true as const, project, stage, cursor, invariants, refusals, warnings };
}

/** Inspect relayed owner evidence and values that would silently become null on write. */
function isSeparatelyCheckedOwnerChatPath(segments: readonly (string | number)[], value: JsonObject, isDiscardReceipt: (value: JsonObject) => boolean): boolean {
  if (segments.length === 3 && value.from === 'picks'
    && segments[0] === 'signoffs' && typeof segments[1] === 'number' && segments[2] === 'evidence') return true;
  if (segments.length === 2 && typeof segments[1] === 'number') {
    const head = segments[0];
    if (head === 'reopens' || head === 'restarts' || head === 'amendments'
      || head === 'feedback_withdrawals' || head === 'comment_closures') return true;
    if (head === 'review_acts' && isDiscardReceipt(value)) return true;
  }
  return segments.length === 5 && segments[0] === 'interview' && segments[1] === 'step_plans'
    && typeof segments[2] === 'number' && segments[3] === 'feedback' && typeof segments[4] === 'number';
}

export function checkRecordValues(
  project: JsonObject, refusals: RecordFinding[], isDiscardReceipt: (value: JsonObject) => boolean,
  ownerChatFinding: (value: JsonObject, path: string) => RecordFinding | undefined,
): void {
  const ancestors = new WeakSet<object>();
  const visit = (value: Json | undefined, path: string, segments: readonly (string | number)[]): void => {
    if (typeof value === 'number' && !Number.isFinite(value)) {
      refusals.push(invalid(path, 'replace the non-finite value with a finite JSON number'));
    } else if (Array.isArray(value)) {
      if (ancestors.has(value)) {
        refusals.push(invalid(path, 'replace the circular reference with a JSON object or array'));
        return;
      }
      ancestors.add(value);
      try {
        for (let index = 0; index < value.length; index++) {
          const itemPath = `${path}[${index}]`;
          if (!Object.hasOwn(value, index)) refusals.push(invalid(itemPath, 'restore the missing array entry before writing'));
          else visit(value[index], itemPath, [...segments, index]);
        }
      } finally {
        ancestors.delete(value);
      }
    } else if (isObject(value)) {
      if (ancestors.has(value)) {
        refusals.push(invalid(path, 'replace the circular reference with a JSON object or array'));
        return;
      }
      ancestors.add(value);
      try {
        // These records validate their own relay fields, including any date-gated findings.
        const checked = isSeparatelyCheckedOwnerChatPath(segments, value, isDiscardReceipt);
        const finding = checked ? undefined : ownerChatFinding(value, path);
        if (finding) refusals.push(finding);
        for (const [key, entry] of Object.entries(value)) visit(entry, `${path}.${key}`, [...segments, key]);
      } finally {
        ancestors.delete(value);
      }
    }
  };
  visit(project, 'project.json', []);
}
