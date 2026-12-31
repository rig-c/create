import { isDeepStrictEqual } from 'node:util';
import type { Json, JsonObject } from './templates.ts';

export function isObject(v: Json | undefined): v is JsonObject {
  return v !== null && v !== undefined && typeof v === 'object' && !Array.isArray(v);
}

function asArray(v: Json | undefined): Json[] {
  return Array.isArray(v) ? v : [];
}

export function hasMemberRegistration(collection: JsonObject, name: string): boolean {
  const matches = asArray(collection.members).filter((m): m is JsonObject => isObject(m) && m.name === name);
  return matches.length === 1 && matches[0]!.project === `members/${name}/project.json`;
}

function normalizeQuestionEntries(raw: Json | undefined, valueKey: 'answer' | 'guide'): JsonObject[] | null {
  if (!Array.isArray(raw)) return null;
  const out: JsonObject[] = [];
  for (const entry of raw) {
    if (!isObject(entry) || typeof entry.id !== 'string' || entry.id.trim() === '') return null;
    if (entry.history !== undefined && !Array.isArray(entry.history)) return null;
    const history = Array.isArray(entry.history) ? entry.history : [];
    if (history.some((h) => !isObject(h))) return null;
    out.push({
      id: entry.id,
      [valueKey]: entry[valueKey] ?? null,
      history,
    });
  }
  return out;
}

/**
 * Extracts the exact interview/history snapshot from a `collection.json` record
 * without computing or re-deriving any producer measurements.
 */
export function extractCollectionInterviewSnapshot(collection: JsonObject): JsonObject | null {
  if (!isObject(collection.interview)) return null;
  const interview = collection.interview;
  const post = isObject(interview.post) ? interview.post : null;
  if (post === null) return null;
  const questions = normalizeQuestionEntries(interview.questions, 'answer');
  const framing = normalizeQuestionEntries(interview.framing, 'answer');
  const waypoints = normalizeQuestionEntries(interview.waypoints, 'guide');
  const postItems = normalizeQuestionEntries(post.items, 'guide');
  if (questions === null || framing === null || waypoints === null || postItems === null) return null;
  return {
    questions,
    framing,
    waypoints,
    post: { items: postItems },
  };
}

function lookupCollectionAnswer(collection: JsonObject, question: string): Json | undefined {
  const interview = isObject(collection.interview) ? collection.interview : {};
  for (const q of asArray(interview.questions)) if (isObject(q) && q.id === question) return q.answer;
  for (const q of asArray(interview.framing)) if (isObject(q) && q.id === question) return q.answer;
  for (const w of asArray(interview.waypoints)) if (isObject(w) && w.id === question) return w.guide;
  const post = isObject(interview.post) ? interview.post : {};
  for (const p of asArray(post.items)) if (isObject(p) && p.id === question) return p.guide;
  return undefined;
}

export function projectUsesCollection(project: JsonObject): boolean {
  if (typeof project.collection === 'string' && project.collection.trim() !== '') return true;
  const interview = isObject(project.interview) ? project.interview : {};
  const post = isObject(interview.post) ? interview.post : {};
  const lists: [Json | undefined, 'answer' | 'guide'][] = [
    [interview.framing, 'answer'],
    [interview.waypoints, 'guide'],
    [post.items, 'guide'],
  ];
  for (const [list, key] of lists) {
    for (const item of asArray(list)) {
      if (!isObject(item)) continue;
      for (const candidate of [item[key], ...asArray(item.history)]) {
        if (isObject(candidate) && (candidate.basis === 'inherited' || candidate.basis === 'overridden')) return true;
      }
    }
  }
  return false;
}

export function extractInheritedAnswers(
  project: JsonObject,
  collection: JsonObject,
):
  | { readonly ok: true; readonly answers: JsonObject; readonly overridden: JsonObject }
  | { readonly ok: false; readonly reason: string } {
  const collectionName = typeof collection.name === 'string' ? collection.name : '';
  if (!collectionName) return { ok: false, reason: 'collection has no name' };
  if (project.collection !== undefined && project.collection !== null && project.collection !== collectionName) {
    return { ok: false, reason: `project.collection is ${JSON.stringify(project.collection)}, not ${JSON.stringify(collectionName)}` };
  }
  const interview = isObject(project.interview) ? project.interview : {};
  const post = isObject(interview.post) ? interview.post : {};
  const lists: [Json | undefined, 'answer' | 'guide', string][] = [
    [interview.framing, 'answer', 'interview.framing'],
    [interview.waypoints, 'guide', 'interview.waypoints'],
    [post.items, 'guide', 'interview.post.items'],
  ];
  const answers: JsonObject = Object.create(null);
  const overridden: JsonObject = Object.create(null);
  for (const [list, key, prefix] of lists) {
    for (const item of asArray(list)) {
      if (!isObject(item) || typeof item.id !== 'string') continue;
      const raw = item[key];
      if (isObject(raw) && raw.basis === 'inherited') {
        const from = isObject(raw.from) ? raw.from : null;
        const fromCollection = from !== null && typeof from.collection === 'string' ? from.collection : null;
        const fromQuestion = from !== null && typeof from.question === 'string' ? from.question : null;
        if (fromCollection === null || fromQuestion === null) {
          return { ok: false, reason: `${prefix}[${item.id}].${key}: inherited answer needs from.collection and from.question` };
        }
        if (fromCollection !== collectionName) {
          return { ok: false, reason: `${prefix}[${item.id}].${key}: inherits from collection '${fromCollection}', not '${collectionName}'` };
        }
        const resolved = lookupCollectionAnswer(collection, fromQuestion);
        if (resolved === undefined) {
          return { ok: false, reason: `${prefix}[${item.id}].${key}: collection '${collectionName}' does not ask '${fromQuestion}'` };
        }
        if (resolved === null || (isObject(resolved) && ('deferred' in resolved || resolved.value === 'per-member'))) {
          return { ok: false, reason: `${prefix}[${item.id}].${key}: collection '${collectionName}' answer '${fromQuestion}' is not an inheritable collection answer` };
        }
        answers[fromQuestion] = resolved;
      }
      for (const entry of [raw, ...asArray(item.history)]) {
        if (!isObject(entry) || entry.basis !== 'overridden') continue;
        const ov = isObject(entry.overrides) ? entry.overrides : null;
        const ovCollection = ov !== null && typeof ov.collection === 'string' ? ov.collection : null;
        if (ovCollection !== collectionName) {
          return { ok: false, reason: `${prefix}[${item.id}].${key}: overrides.collection is ${JSON.stringify(ovCollection)}, not '${collectionName}'` };
        }
        const ovQuestion = ov !== null && typeof ov.question === 'string' ? ov.question : null;
        if (ovQuestion !== null && !(Object.hasOwn(answers, ovQuestion))) {
          const resolved = lookupCollectionAnswer(collection, ovQuestion);
          if (resolved !== undefined && resolved !== null && !(isObject(resolved) && ('deferred' in resolved || resolved.value === 'per-member'))) {
            overridden[ovQuestion] = resolved;
          }
        }
      }
    }
  }
  return { ok: true, answers, overridden };
}

export function matchesBoundInheritedAnswers(
  boundAnswers: JsonObject,
  expected: { readonly answers: JsonObject; readonly overridden: JsonObject },
): boolean {
  for (const [q, val] of Object.entries(expected.answers)) {
    if (!(Object.hasOwn(boundAnswers, q)) || !isDeepStrictEqual(boundAnswers[q], val)) return false;
  }
  for (const [q, val] of Object.entries(boundAnswers)) {
    if (Object.hasOwn(expected.answers, q)) continue;
    if (Object.hasOwn(expected.overridden, q) && isDeepStrictEqual(val, expected.overridden[q])) continue;
    return false;
  }
  return true;
}
