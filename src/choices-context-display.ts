/** Present pending composition options with derived camera mode and duration labels. */
import { hasKeyedCamera } from './camera-choice.ts';
import { compositionModelIdleDuration, compositionOptionLabel } from './choices-composition-display.ts';
import { ChoiceError, text } from './choices-files.ts';
import { ComposeValueError, readComposeValue, type ComposeValueSpec } from './compose-value.ts';
import { currentRigFileBinding } from './current.ts';
import { DirectionError, directionJson } from './direction.ts';
import { isObject } from './review-versions.ts';
import type { Json, JsonObject } from './templates.ts';

export function declaredCompositionDuration(value: ComposeValueSpec): number | undefined {
  return value.idle?.duration ?? value.end;
}

/** Present a pending composition option without changing the retained set or the choice snapshot. */
export function formatCompositionOptionText(
  dir: string,
  project: JsonObject,
  option: JsonObject,
  verifyBinding: (dir: string, binding: Json, fresh: boolean) => Buffer | undefined,
): { label: string; effect: string; reason?: string } {
  const label = String(option.label);
  const authored = { label, effect: String(option.effect), ...(text(option.reason) ? { reason: option.reason } : {}) };
  const fragment = option.fragment;
  if (option.kind !== 'value' || !isObject(fragment) || !isObject(fragment.compose)) return authored;
  const path = `options[${String(option.id)}].fragment.compose`;
  try {
    const value = readComposeValue(fragment.compose, path);
    let keyed = false;
    let duration: Json | undefined;
    if (value.camera_scene) {
      const bytes = verifyBinding(dir, value.camera_scene, true);
      if (!bytes) return authored;
      const scene = directionJson(bytes, String(value.camera_scene.path));
      if (scene.spec !== 'spine-parts-scene/1' || !hasKeyedCamera(scene)) return authored;
      const idle = isObject(scene.animations) ? scene.animations.idle : undefined;
      duration = isObject(idle) ? idle.duration : undefined;
      keyed = true;
    } else {
      duration = declaredCompositionDuration(value);
      if (duration === undefined) {
        const model = currentRigFileBinding(project, 'check/build/skeleton.model.json');
        if (model) {
          const bytes = verifyBinding(dir, model, true);
          if (bytes) duration = compositionModelIdleDuration(directionJson(bytes, model.path));
        }
      }
    }
    if (typeof duration !== 'number' || !Number.isFinite(duration) || duration <= 0) return authored;
    return { ...authored, label: compositionOptionLabel(project, label, keyed, duration) };
  } catch (error) {
    if (error instanceof ChoiceError || error instanceof ComposeValueError || error instanceof DirectionError) return authored;
    throw error;
  }
}
