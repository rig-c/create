import { feedbackReferenceFinding as referenceFinding, versionsOf, type FeedbackFinding, type FeedbackReaders, type VersionRec } from './feedback-references.ts';
import type { Json, JsonObject } from './templates.ts';

export function validateFeedbackReference(readers: FeedbackReaders, project: JsonObject, n: number, ref: Json, path: string, humanBounce: boolean,
  versions: readonly VersionRec[] = versionsOf(readers, project)): FeedbackFinding | null {
  const problem = referenceFinding(readers, project, n, ref, path, humanBounce);
  if (problem) return problem;
  if (readers.isObject(ref) && versions.filter(version => version.n === ref.version).length > 1) {
    return { code: 'FEEDBACK_REF_UNKNOWN', path,
      message: `${path}: answers v${ref.version} verdict ${String(ref.verdict)}, but version ${ref.version} is ambiguous; restore a unique version before naming its verdict` };
  }
  return null;
}

export function collectFeedbackAnswers(readers: FeedbackReaders, project: JsonObject, versions: readonly VersionRec[], refusals?: FeedbackFinding[]): Map<string, number[]> {
  const answeredBy = new Map<string, number[]>();
  for (const version of versions) {
    const refs = version.record.answers_feedback;
    const path = `${version.path}.answers_feedback`;
    if (refs === undefined) continue;
    if (!Array.isArray(refs)) {
      refusals?.push({ code: 'FEEDBACK_REF_UNKNOWN', path,
        message: `${path}: expected an array of { "version": <n>, "verdict": <index into its verdicts[]> } references` });
      continue;
    }
    for (const [index, ref] of refs.entries()) {
      const problem = validateFeedbackReference(readers, project, version.n, ref ?? null, `${path}[${index}]`, false, versions);
      if (problem) {
        refusals?.push(problem);
        continue;
      }
      if (!readers.isObject(ref)) continue;
      const key = `${ref.version}:${ref.verdict}`;
      const answers = answeredBy.get(key) ?? [];
      answers.push(version.n);
      answeredBy.set(key, answers);
    }
  }
  return answeredBy;
}
