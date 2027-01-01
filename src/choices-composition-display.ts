/** Display camera mode and available take length without changing the retained option. */
import { asArray, isObject } from './review-versions.ts';
import type { JsonObject } from './templates.ts';

export function compositionModelIdleDuration(model: JsonObject): number | undefined {
  const duration = asArray(model.animations).filter(isObject).find(animation => animation.name === 'idle')?.duration;
  if (typeof duration === 'number' && Number.isFinite(duration) && duration > 0) return duration;
}

export function compositionOptionLabel(project: JsonObject, label: string, keyed: boolean, duration: number): string {
  const language = isObject(project.owner) ? String(project.owner.language ?? 'en').split('-')[0]?.toLowerCase() : 'en';
  const camera = language === 'ko' ? (keyed ? '키프레임 카메라' : '고정 카메라')
    : language === 'en' ? (keyed ? 'Keyed camera' : 'Fixed camera')
      : keyed ? 'camera_scene' : 'fixed';
  const roundedDuration = Number(duration.toFixed(2));
  const displayedDuration = duration > 0 && roundedDuration === 0 ? '<0.01' : roundedDuration;
  const seconds = language === 'ko' ? `${displayedDuration}초` : `${displayedDuration} s`;
  return `${label} (${camera} · ${seconds})`;
}
