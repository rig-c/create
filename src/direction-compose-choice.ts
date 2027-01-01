import { isDeepStrictEqual as equal } from 'node:util';
import { hasComposeIdleDeclaration, type ComposeValueSpec } from './compose-value-spec.ts';
import type { Json, JsonObject } from './templates.ts';

type Fail = (code: string, path: string, why: string) => never;
const display = (value: unknown): string => JSON.stringify(value) ?? 'missing';

export const POST_TIMING_REASK = 'Register a fresh set with rig-create interview-options post_timing --file <option-set.json>, ask the owner in chat, and relay the new pick with rig-create interview-answer post_timing --set <option-set.json> --sha256 <sha256 printed by interview-options for this set> --pick post_timing=<option-id> --by <owner> --owner-chat <words-file> --said-at <ISO-date> --relayed-by <operator>';

export function composeDeclarationMismatch(value: ComposeValueSpec, character: JsonObject, scene: JsonObject) {
  const fields = [
    { field: 'characters[0].with_idle', actual: character.with_idle, choice: value.character.with_idle },
    { field: 'characters[0].idle_repeats', actual: character.idle_repeats, choice: value.character.idle_repeats },
    { field: 'repeats', actual: scene.repeats, choice: value.repeats },
  ];
  return fields.find(({ actual, choice }) => !equal(actual, choice));
}

export function composeSceneMismatch(value: ComposeValueSpec, scene: JsonObject, character: JsonObject,
  idle: JsonObject, plates: JsonObject[], legacyDeclaration = false) {
  const fields = [
    { field: 'canvas', actual: scene.canvas, choice: value.canvas },
    { field: 'plates', actual: plates, choice: value.plates },
    { field: 'order', actual: scene.order, choice: value.order },
    { field: 'animations.idle.tracks', actual: idle.tracks, choice: value.idle_tracks },
    { field: 'characters[0].offset', actual: character.offset, choice: value.character.offset },
    { field: 'characters[0].scale', actual: character.scale, choice: value.character.scale },
  ];
  return fields.find(({ actual, choice }) => !equal(actual, choice))
    ?? (legacyDeclaration ? undefined : composeDeclarationMismatch(value, character, scene));
}

export interface CompositionChoiceRef {
  setPath: string;
  optionId: string;
}

export function formatCompositionChoiceRef(picked: CompositionChoiceRef | undefined): string {
  return picked ? ` (post_composition option ${JSON.stringify(picked.optionId)} in ${picked.setPath})` : '';
}

export function refuseMismatch(
  directionFail: Fail,
  path: string,
  mismatch: { field: string; actual: unknown; choice: unknown },
  picked?: CompositionChoiceRef,
): never {
  const { field, actual, choice } = mismatch;
  const accepted = formatCompositionChoiceRef(picked);
  const copyTarget = picked ? `option ${JSON.stringify(picked.optionId)} from ${picked.setPath}` : 'the choice';
  return directionFail('DIRECTION_COMPOSE_CHOICE_MISMATCH', `${path}.${field}`,
    `${field} is ${display(actual)}, cited compose choice${accepted} is ${display(choice)}; copy ${copyTarget} into the scene and compose again`);
}

export type ComposeClocks = {
  value: ComposeValueSpec;
  take: Json;
  sceneIdle: Json | undefined;
  timing?: JsonObject[];
  sourceIdle?: number;
  produced?: { modelIdles: JsonObject[]; report: JsonObject; character: JsonObject };
  legacyDeclaration?: boolean;
};

export function checkDuration(
  directionFail: Fail, isTiledTimingCitation: (value: unknown) => boolean,
  path: string, { value, take, sceneIdle, timing, sourceIdle, produced, legacyDeclaration }: ComposeClocks): void {
  const choiceDuration = value.idle?.duration;
  const trackEnd = value.repeats === undefined ? value.end : undefined;
  const seconds = timing?.filter(entry => entry.loop === true).map(entry => entry.seconds);
  const source = produced?.character.idle_duration;
  const reportedTake = produced?.report.idle_duration;
  // Legacy reports may omit the clocks. A composition-only take requires both.
  const declared = sourceIdle !== undefined || hasComposeIdleDeclaration(value);
  const hasSource = produced && !legacyDeclaration && (declared || source !== undefined);
  const hasReportedTake = produced && !legacyDeclaration && (declared || reportedTake !== undefined);
  const modelIdles = produced?.modelIdles.map(animation => animation.duration);
  const timingMismatch = seconds !== undefined && (hasSource && typeof source === 'number' && Number.isFinite(source) && source > 0
    ? !seconds.includes(source) : choiceDuration === undefined && !seconds.includes(take));
  if (typeof take !== 'number' || !Number.isFinite(take) || take <= 0 || sceneIdle !== take
    || (choiceDuration !== undefined ? choiceDuration !== take : seconds !== undefined && !seconds.includes(take))
    || (trackEnd !== undefined && trackEnd !== take)
    || (hasSource && (typeof source !== 'number' || !Number.isFinite(source) || source <= 0
      || (choiceDuration === undefined && source !== take) || (seconds !== undefined && !seconds.includes(source))))
    || (sourceIdle !== undefined && (!Number.isFinite(sourceIdle) || sourceIdle <= 0 || source !== sourceIdle || (value.character.idle_repeats === undefined && sourceIdle !== take)))
    || (hasReportedTake && reportedTake !== take)
    || (modelIdles && (modelIdles.length !== 1 || modelIdles[0] !== take))) {
    const figures = [
      `take.duration=${display(take)}`, `scene.animations.idle.duration=${display(sceneIdle)}`,
      ...(choiceDuration === undefined ? [] : [`value.compose.idle.duration=${display(choiceDuration)}`]),
      ...(seconds === undefined ? [] : [`post_timing.seconds=${seconds.map(display).join(', ') || 'missing'}`]),
      ...(trackEnd === undefined ? [] : [`idle_tracks end=${display(trackEnd)}`]),
      ...(hasSource ? [`report.characters[0].idle_duration=${display(source)}`] : []),
      ...(sourceIdle === undefined ? [] : [`rig motion idle.duration=${display(sourceIdle)}`]),
      ...(hasReportedTake ? [`report.idle_duration=${display(reportedTake)}`] : []),
      ...(modelIdles ? [`compiled idle.duration=${modelIdles.map(display).join(', ') || 'missing'}`] : []),
    ];
    const reask = timingMismatch
      ? timing?.some(isTiledTimingCitation)
        ? ' For a tiled take after a rig replacement, reseal direction to derive timing from the current composition and rig.'
        : ` For current direction, use the source idle period as post_timing.seconds with loop:true. ${POST_TIMING_REASK}.`
      : '';
    directionFail('DIRECTION_COMPOSE_DURATION', path,
      `${figures.join(', ')}. Restore the matching evidence for a stored numbered post.${reask} For a current take, align the cited take duration with the scene and composed output. Reseal any edited scene with rig-create scene write --compose-scene <Parts-scene.json>. Refresh the spec with rig-create direction write --file <retained direction intent JSON with the corrected take and citations>, then compose and run rig-create record direction --from <compose-output> --direction specs/direction/direction.json`);
  }
}

export function checkCharacterShift(directionFail: Fail, cited: ComposeValueSpec, placed: JsonObject, reportCharacterPath: string): void {
  const positive = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v > 0;
  const size = placed.rig_size;
  if (!Array.isArray(size) || size.length !== 2 || !positive(size[0]) || !positive(size[1])) {
    return directionFail('DIRECTION_COMPOSE_PLACEMENT', `${reportCharacterPath}.rig_size`, 'retain the Parts report with the positive integer rig width and height');
  }
  const [ox, oy] = cited.character.offset;
  const scale = cited.character.scale ?? 1;
  const { width, height } = cited.canvas;
  // Use the producer's rootShift operation order so fractional scales compare exactly.
  const expectedShift = [-width / 2 + ox + scale * (size[0] / 2), height - oy - scale * size[1]];
  if (!expectedShift.every(Number.isFinite) || !equal(placed.shift, expectedShift)) {
    directionFail('DIRECTION_COMPOSE_PLACEMENT', `${reportCharacterPath}.shift`, `expected shift ${JSON.stringify(expectedShift)} from the cited placement, reported ${JSON.stringify(placed.shift) ?? 'missing'}; compose again from the cited scene`);
  }
}
