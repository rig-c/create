import { asArray, isObject, type CheckReport } from './check-context.ts';
import {
  directionFeedbackLeaveDetails, directionFeedbackRefFinding, openDirectionFeedback, parseFeedbackPair,
  type DirectionFeedbackLeave,
} from './feedback.ts';
import { refuse } from './refusal.ts';
import type { JsonObject } from './templates.ts';

/** Add one disposition per open numbered verdict to the direction being recorded. */
export function applyDirectionFeedback(
  project: JsonObject, node: JsonObject, before: CheckReport, now: number,
  feedbackPairs: string[], feedbackLeaves: string[],
): void {
  const priorAnswers = node.answers_feedback;
  const refs = Array.isArray(priorAnswers) ? [...priorAnswers] : [];
  const open = openDirectionFeedback(before);
  const openPairs = new Map(open.map(row => [`${row.version}:${row.index}`, row]));
  const missing = new Set(openPairs.keys());
  for (const pair of feedbackPairs) {
    const ref = parseFeedbackPair(pair);
    const key = ref && `${ref.version}:${ref.verdict}`;
    if (!ref || !key || !openPairs.has(key)) {
      const finding = directionFeedbackRefFinding(`current.direction.answers_feedback[${refs.length}]`, `${JSON.stringify(pair)} does not identify a retained open numbered direction-review verdict`);
      refuse(finding.code, finding.message);
    }
    if (!missing.delete(key)) {
      refuse('FEEDBACK_REF_DUPLICATE', `current.direction.answers_feedback[${refs.length}]: duplicate ${key}; name each feedback verdict once`);
    }
    refs.push(ref);
  }
  const leaves: DirectionFeedbackLeave[] = [];
  for (const value of feedbackLeaves) {
    const match = /^(\d+:\d+)=([^:]+):([\s\S]*)$/.exec(value);
    const ref = match && parseFeedbackPair(match[1]!);
    const key = ref && `${ref.version}:${ref.verdict}`;
    const details = directionFeedbackLeaveDetails(match?.[2], match?.[3]);
    const verdict = key ? openPairs.get(key) : undefined;
    const path = `current.direction.leaves_feedback[${leaves.length}]`;
    if (!ref || !key || !verdict?.at || !(Date.parse(verdict.at) <= now) || !details) {
      refuse('DIRECTION_FEEDBACK_LEAVE_INVALID', `${path}: ${JSON.stringify(value)} must name a retained open numbered direction-review verdict at or before this recording, owner or agent, and a nonblank reason of at most 300 characters. Use --leaves-feedback '<N>:<K>=<owner|agent>:<reason>'`);
    }
    if (!missing.delete(key)) {
      refuse('DIRECTION_FEEDBACK_DISPOSITION_CONFLICT', `${path}: ${key} already has a disposition. Use exactly one --answers-feedback or --leaves-feedback flag for this verdict`);
    }
    leaves.push({ ...ref, ...details });
  }
  if (missing.size > 0) {
    const versions = asArray(project.versions).filter(isObject);
    const required = open.filter(row => missing.has(`${row.version}:${row.index}`)).map(row => {
      const pair = `${row.version}:${row.index}`;
      const verdict = asArray(versions.find(version => version.n === row.version)?.verdicts)[row.index];
      const words = isObject(verdict) ? verdict.verbatim : null;
      return `${row.verdict} ${JSON.stringify(words ?? null)}: add --answers-feedback ${pair} or --leaves-feedback '${pair}=<owner|agent>:<reason>'`;
    });
    refuse('DIRECTION_FEEDBACK_REQUIRED', `current.direction: record one disposition for each open direction verdict.\n  ${required.join('\n  ')}`);
  }
  if (feedbackPairs.length > 0) node.answers_feedback = refs;
  if (leaves.length > 0) node.leaves_feedback = leaves;
}
