import { posix } from 'node:path';
import type { ComposeValueSpec } from './compose-value.ts';
import { directionFail } from './direction.ts';
import type { JsonObject } from './templates.ts';

/** The fixed camera scene shown in candidates and sealed for direction uses the same option fields. */
export function fixedCompositionScene(sourcePath: string, value: ComposeValueSpec, build: string, duration: number, canvasClip: boolean): JsonObject {
  const ids = value.order.filter(id => !value.plates.some(plate => plate.name === id));
  if (ids.length !== 1) directionFail('DIRECTION_COMPOSE_SCHEMA', sourcePath, 'name one character and each declared plate in the composition order');
  const relative = (path: string) => posix.relative(posix.dirname(sourcePath), path);
  const { offset, scale, with_idle, idle_repeats } = value.character;
  return {
    spec: 'spine-parts-scene/1',
    canvas: { ...value.canvas },
    order: value.order,
    characters: [{ id: ids[0]!, build: relative(build), offset, ...(scale === undefined ? {} : { scale }),
      ...(with_idle === undefined ? {} : { with_idle }), ...(idle_repeats === undefined ? {} : { idle_repeats }),
      ...(canvasClip ? { canvas_clip: true } : {}) }],
    plates: value.plates.map(plate => ({ ...plate, image: relative(plate.image), provenance: 'unknown' })),
    animations: { idle: { duration, loop: true, tracks: value.idle_tracks as unknown as JsonObject[] } },
    ...(value.repeats === undefined ? {} : { repeats: value.repeats }),
  };
}
