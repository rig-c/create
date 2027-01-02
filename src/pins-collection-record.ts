/** Collection record stage, signoff, pause, and answer checks. */
import { resolve } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { collectSignoffs, type Finding } from './check.ts';
import { COLLECTION_STAGE_VALUES, LEGACY_COLLECTION_STAGE_VALUES, canonicalCollectionStage } from './collection.ts';
import { hasNumberedOutputs, isCurrentProject } from './current.ts';
import { ownerChatFinding } from './owner-chat.ts';
import { asArray, asString, isObject, readMembers } from './pins-check-members.ts';
import { checkCollectionAnswers } from './pins-collection-answers.ts';
import { currentPinMembers, shownCollectionVersion } from './pins-stored.ts';
import { checkScratchBindings } from './scratch-bindings.ts';
import { checkPausedStage, checkRecordPauses } from './stage-progress.ts';
import { isUnsignedCurrentPauseEntry } from './stage-progress-pause.ts';
import { PAUSED_STAGE, hasStageOrder } from './stages.ts';
import type { JsonObject } from './templates.ts';

export function isCurrentPathCollection(collection: JsonObject, memberProjects: readonly (JsonObject | null)[] = []): boolean {
  const versions = asArray(collection.versions).filter(isObject);
  const latest = versions.at(-1);
  if (latest !== undefined && asArray(latest.pins).some(pin => isObject(pin) && pin.kind === 'current-rig')) return true;
  const loaded = memberProjects.filter((project): project is JsonObject => project !== null);
  if (loaded.some(isCurrentProject)) return true;
  if (asArray(collection.versions).some(entry => !isObject(entry) || entry.pre_interview !== true)) return false;
  if (loaded.some(hasNumberedOutputs)) return false;
  return !loaded.some(project => isObject(project.interview) && !hasStageOrder(project));
}

export function readCollectionMemberProjects(dirArg: string, collection: JsonObject): (JsonObject | null)[] {
  const dir = resolve(dirArg);
  const shown = shownCollectionVersion(collection);
  const currentMembers = currentPinMembers(shown);
  return readMembers(dir, collection, [], currentMembers).map(member => member.project);
}

/** Historical signoff stages consulted to derive `effective_stage` while a collection is `paused`. */
const PAUSED_COLLECTION_SIGNOFF_ORDER = [
  'interview',
  'plan-approved',
  'reference',
  'post-interview',
  'direction-review',
] as const satisfies readonly (typeof LEGACY_COLLECTION_STAGE_VALUES)[number][];

/** Collection answers as `interview --check` reads a project's, against the collection's own stages. */
export function checkCollectionRecord(
  collection: JsonObject,
  stage: string,
  refusals: Finding[],
  warnings: Finding[] = [],
  memberProjects: readonly (JsonObject | null)[] = [],
): string {
  checkScratchBindings(collection, refusals, warnings);
  const signoffs = collectSignoffs(collection, refusals);
  const hasCanonicalOrder = isDeepStrictEqual(collection.stage_values, COLLECTION_STAGE_VALUES);
  let effective = stage;
  if (stage === PAUSED_STAGE) {
    if (hasCanonicalOrder) {
      const pause = asArray(collection.pauses).at(-1);
      const origin = isObject(pause) && pause.stage === PAUSED_STAGE ? asString(pause.from_stage) : null;
      const step = origin === null ? null : canonicalCollectionStage(origin);
      effective = step === null || step === PAUSED_STAGE || step === 'accepted' ? 'parts' : step;
    } else {
      effective = PAUSED_COLLECTION_SIGNOFF_ORDER.find(s => !signoffs.some(x => x.stage === s && x.checkpoint === null)) ?? 'accepted';
    }
  }
  const canonicalEffective = canonicalCollectionStage(effective) ?? effective;
  const usesLegacyOrder = !COLLECTION_STAGE_VALUES.includes(effective) || !hasCanonicalOrder;
  const legacyCur = usesLegacyOrder ? LEGACY_COLLECTION_STAGE_VALUES.indexOf(effective) : -1;
  for (const s of signoffs) {
    const path = `signoffs[${s.index}]`;
    if (!LEGACY_COLLECTION_STAGE_VALUES.includes(s.stage)) {
      refusals.push({ code: 'SIGNOFF_UNKNOWN_STAGE', path, message: `${path}: stage '${s.stage}' is not a collection signoff stage (${LEGACY_COLLECTION_STAGE_VALUES.join(', ')})` });
    } else if (s.stage === PAUSED_STAGE && s.checkpoint !== null) {
      refusals.push({ code: 'SIGNOFF_UNKNOWN_CHECKPOINT', path, message: `${path}: checkpoint '${s.checkpoint}' names no plan step of the '${s.stage}' phase` });
    }
    const chat = ownerChatFinding(s.record, path);
    if (chat) refusals.push(chat);
  }
  const currentPath = isCurrentPathCollection(collection, memberProjects);
  const unsignedPause = (entry: JsonObject): boolean => isUnsignedCurrentPauseEntry(entry, currentPath);
  checkPausedStage(collection, stage, signoffs, refusals, unsignedPause);
  checkRecordPauses(collection, refusals, s => s !== PAUSED_STAGE && canonicalCollectionStage(s) !== null, unsignedPause);

  checkCollectionAnswers(collection, canonicalEffective, legacyCur, {
    canonicalStage: canonicalCollectionStage, stages: COLLECTION_STAGE_VALUES, legacyStages: LEGACY_COLLECTION_STAGE_VALUES,
  }, refusals, warnings);
  return canonicalEffective;
}
