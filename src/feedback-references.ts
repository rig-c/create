import type { DirectionFeedbackLeave } from './feedback-report.ts';
import type { Json, JsonObject } from './templates.ts';

export interface FeedbackReaders {
  readonly asArray: (value: Json | undefined) => Json[];
  readonly asString: (value: Json | undefined) => string | null;
  readonly isObject: (value: Json | undefined) => value is JsonObject;
}

export interface FeedbackFinding {
  readonly code: string;
  readonly path: string;
  readonly message: string;
}

export function isHuman(by: string | null): boolean {
  return by !== null && by.toLowerCase() !== 'agent';
}

export interface VersionRec {
  readonly n: number;
  readonly path: string;
  readonly record: JsonObject;
}

export function versionsOf({ asArray, isObject }: FeedbackReaders, project: JsonObject): VersionRec[] {
  const out: VersionRec[] = [];
  for (const v of asArray(project.versions)) {
    if (isObject(v) && typeof v.n === 'number' && Number.isInteger(v.n)) out.push({ n: v.n, path: `versions[v${v.n}]`, record: v });
  }
  return out;
}

/** The refs in `answers_feedback`, read leniently; a malformed ref is reported with its index. */
export function refsOf({ asArray, isObject }: FeedbackReaders, v: VersionRec): { index: number; version: number | null; verdict: number | null }[] {
  return asArray(v.record.answers_feedback).map((r, index) => {
    const version = isObject(r) && typeof r.version === 'number' && Number.isInteger(r.version) ? r.version : null;
    const verdict = isObject(r) && typeof r.verdict === 'number' && Number.isInteger(r.verdict) ? r.verdict : null;
    return { index, version, verdict };
  });
}

/** Shared reference validation. Historical records retain their original target rules. */
export function feedbackReferenceFinding(readers: FeedbackReaders, project: JsonObject, n: number, ref: Json, path: string, humanBounce: boolean): { code: string; path: string; message: string } | null {
  const { asArray, asString, isObject } = readers;
  const bad = (why: string) => ({ code: 'FEEDBACK_REF_UNKNOWN', path, message: `${path}: ${why}` });
  if (!isObject(ref) || typeof ref.version !== 'number' || !Number.isInteger(ref.version) || typeof ref.verdict !== 'number' || !Number.isInteger(ref.verdict)) return bad('an answering ref is { "version": <n>, "verdict": <index into its verdicts[]> }');
  const target = versionsOf(readers, project).find(v => v.n === ref.version);
  const verdict = target === undefined ? undefined : asArray(target.record.verdicts)[ref.verdict];
  if (target === undefined || !isObject(verdict)) return bad(`answers v${ref.version} verdict ${ref.verdict}, and ${target === undefined ? `there is no version ${ref.version}` : `versions[v${ref.version}].verdicts has no index ${ref.verdict}`}`);
  if (ref.version >= n) return bad(`v${n} answers versions[v${ref.version}].verdicts[${ref.verdict}], which is not an earlier version's; a version answers feedback given before it was built`);
  if (humanBounce && (verdict.verdict !== 'bounced' || !isHuman(asString(verdict.by)))) return bad('target must be a human bounced verdict; name an earlier human bounce in answers_feedback');
  return null;
}

export function parseFeedbackPair(value: string): { version: number; verdict: number } | null {
  const match = /^(\d+):(\d+)$/.exec(value);
  if (!match) return null;
  const version = Number(match[1]);
  const verdict = Number(match[2]);
  return Number.isSafeInteger(version) && Number.isSafeInteger(verdict) ? { version, verdict } : null;
}

export function directionFeedbackLeaveDetails(next: unknown, reason: unknown): Pick<DirectionFeedbackLeave, 'next' | 'reason'> | undefined {
  if ((next === 'owner' || next === 'agent') && typeof reason === 'string' && reason.trim().length > 0 && [...reason].length <= 300) {
    return { next, reason };
  }
}

const DIRECTION_FEEDBACK_PATH = 'current.direction.answers_feedback';
const DIRECTION_FEEDBACK_REF_INVALID = 'DIRECTION_FEEDBACK_REF_INVALID';

export function directionFeedbackRefFinding(path: string, why: string): FeedbackFinding {
  return { code: DIRECTION_FEEDBACK_REF_INVALID, path,
    message: `${path}: ${why}; use record direction --from with --answers-feedback <version>:<verdict> for an open human direction-review bounce` };
}

export function currentDirectionFeedbackRefs({ isObject }: FeedbackReaders, direction: JsonObject | undefined, refusals: FeedbackFinding[]): Map<string, string> {
  const refs = new Map<string, string>();
  if (direction?.answers_feedback === undefined) return refs;
  if (direction.adopted !== undefined || !Array.isArray(direction.answers_feedback)) {
    refusals.push(directionFeedbackRefFinding(DIRECTION_FEEDBACK_PATH, 'expected an array on a newly recorded direction output'));
    return refs;
  }
  for (const [index, ref] of direction.answers_feedback.entries()) {
    const path = `${DIRECTION_FEEDBACK_PATH}[${index}]`;
    if (!isObject(ref) || Object.keys(ref).length !== 2
      || typeof ref.version !== 'number' || !Number.isSafeInteger(ref.version) || ref.version < 1
      || typeof ref.verdict !== 'number' || !Number.isSafeInteger(ref.verdict) || ref.verdict < 0) {
      refusals.push(directionFeedbackRefFinding(path, 'expected { version, verdict } with a positive version and a zero-based verdict index'));
      continue;
    }
    const key = `${ref.version}:${ref.verdict}`;
    if (refs.has(key)) {
      refusals.push({ code: 'FEEDBACK_REF_DUPLICATE', path, message: `${path}: duplicate ${key}; name each feedback verdict once` });
      continue;
    }
    refs.set(key, path);
  }
  return refs;
}
