import { asArray, asString, isObject, type Finding } from './check-context.ts';
import { classify } from './check-interview.ts';
import { PAUSED_STAGE } from './stages.ts';
import type { Json, JsonObject } from './templates.ts';

interface CollectionStageOrder {
  canonicalStage: (stage: string) => string | null;
  stages: readonly string[];
  legacyStages: readonly string[];
}

/** Check the collection's own answers against the effective stage. */
export function checkCollectionAnswers(
  collection: JsonObject,
  effectiveStage: string,
  legacyCur: number,
  { canonicalStage, stages, legacyStages }: CollectionStageOrder,
  refusals: Finding[],
  warnings: Finding[],
): void {
  const cur = stages.indexOf(effectiveStage);
  const interview = isObject(collection.interview) ? collection.interview : {};
  const post = isObject(interview.post) ? interview.post : {};
  const groups: [Json | undefined, string, 'answer' | 'guide', boolean][] = [
    [interview.questions, 'questions', 'answer', false],
    [interview.framing, 'framing', 'answer', false],
    [interview.waypoints, 'waypoints', 'guide', false],
    [post.items, 'post.items', 'guide', true],
  ];
  const postStage = legacyCur < 0 ? 'motion' : 'post-interview';
  const initialStage = legacyCur < 0 ? 'parts' : 'interview';
  const gateOrder = legacyCur < 0 ? stages : legacyStages;
  const gateCursor = legacyCur < 0 ? cur : legacyCur;
  for (const [list, name, field, isPost] of groups) {
    for (const item of asArray(list)) {
      if (!isObject(item) || typeof item.id !== 'string') continue;
      const path = `interview.${name}[${item.id}].${field}`;
      const raw = item[field];
      if (isObject(raw) && 'deferred' in raw) {
        const deferred = raw.deferred;
        const rawDeadline = isObject(deferred) ? asString(deferred.until_stage) : null;
        const deadline = rawDeadline === null ? null : canonicalStage(rawDeadline);
        const valid = name === 'questions' && item.scope === 'collection'
          && Object.keys(raw).length === 1 && isObject(deferred)
          && ['by', 'at', 'reason'].every(key => typeof deferred[key] === 'string' && String(deferred[key]).trim() !== '')
          && Number.isFinite(Date.parse(String(deferred.at))) && rawDeadline !== null && deadline !== null && deadline !== PAUSED_STAGE;
        if (!valid) {
          refusals.push({ code: 'ANSWER_MALFORMED', path, message: `${path}: a collection question deferral needs by, valid at, reason and an ordered until_stage (not paused); record it with collection answer --defer-until` });
        } else {
          // Both old endpoints retain their original order. A mixed pair compares at the step boundary.
          const legacyDeadline = legacyStages.indexOf(rawDeadline);
          const distance = legacyCur >= 0 && legacyDeadline >= 0
            ? legacyCur - legacyDeadline
            : cur - stages.indexOf(deadline);
          if (distance < 0) {
            warnings.push({ code: 'COLLECTION_ANSWER_DEFERRED', path, message: `${path}: deferred by ${String(deferred.by)} until ${rawDeadline} (${String(deferred.reason)}); record an answer with collection answer --value-file before that stage` });
          } else {
            refusals.push({ code: distance === 0 ? 'INTERVIEW_INCOMPLETE' : 'COLLECTION_ITEM_SILENT', path, message: `${path}: deferral reached ${rawDeadline}; record an answer with collection answer --value-file` });
          }
        }
        continue;
      }
      const state = classify(raw, { collection: null });
      if (state.state === 'malformed') {
        refusals.push({ code: 'ANSWER_MALFORMED', path, message: `${path}: ${state.why}` });
      } else if (state.state === 'silent') {
        const gateStage = isPost ? postStage : initialStage;
        const gate = gateOrder.indexOf(gateStage);
        if (gateCursor < gate) continue;
        const stageName = canonicalStage(gateStage) ?? gateStage;
        const remedy = name === 'questions' && item.scope === 'collection'
          ? `record an answer with rig-create collection answer ${item.id} --by <who> --value-file <file>`
          : 'record the shared answer in collection.json (or answer "per-member" to leave it to each member)';
        if (gateCursor === gate) refusals.push({ code: 'INTERVIEW_INCOMPLETE', path, message: `${path}: not answered yet in collection stage ${stageName}; ${remedy}` });
        else refusals.push({ code: 'COLLECTION_ITEM_SILENT', path, message: `${path}: no answer, no delegation and not "per-member", yet the collection stage is past ${gateStage}; ${remedy}` });
      }
    }
  }
}
