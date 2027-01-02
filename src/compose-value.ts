/**
 * Owner value shapes for a composed take (`post_composition.value.compose`, issue #599).
 *
 * These values map 1:1 onto Parts' `spine-parts-scene/1` (`canvas`, `plates[]`,
 * `order`, character placement and idle declarations, `animations.idle`, `repeats`).
 *
 * Per AGENTS.md invariant 1 (create reads producer reports and never computes them),
 * this validator checks only the closed shape, literal paths, finite numbers and
 * self-consistent key times when tracks are present (starting at 0, strictly
 * increasing, ending at one positive `end` across all tracks). Parts range-checks
 * slider dials (`SCENE_DIAL_KEY_RANGE`) and checks posed loop closure
 * (`SCENE_ANIMATION_LOOP_CLOSES`). Create reads compose's report.
 * The `direction@3` writer (#600) matches the composed model stage to the
 * cited `canvas`, binds timing to the source idle period and checks the take
 * against the scene and composed output. Parts checks repeated track periods.
 */
import { asArray, isObject, type Ctx, type Finding } from './check-context.ts';
import { itemFor } from './check-interview.ts';
import { closed, objects } from './direction.ts';
import { sceneBinding } from './scene.ts';
import type { Json, JsonObject } from './templates.ts';
import {
  ComposeValueError, composeFail, finite, finitePair, intPair, pathShape, positiveInt, repeatCount, text,
  type ComposeCharacterSpec, type ComposePlateSpec, type ComposeValueSpec, type ComposeCanvasSpec,
} from './compose-value-spec.ts';
import { readIdleTracks } from './compose-value-tracks.ts';

export {
  COMPOSE_VALUE_INVALID, COMPOSE_TRACK_PROPERTIES, COMPOSE_VECTOR_TRACK_PROPERTIES, COMPOSE_SCALAR_TRACK_PROPERTIES,
  ComposeValueError, composeFail, hasComposeIdleDeclaration,
  type ComposeCharacterSpec, type ComposePlateSpec, type ComposeValueSpec, type ComposeCanvasSpec,
  type ComposeTrackProperty, type ComposeVectorTrackProperty, type ComposeScalarTrackProperty,
  type ComposeIdleTrackSpec, type ComposeTrackKeySpec,
} from './compose-value-spec.ts';

export function composableOptions(set: JsonObject) {
  return objects(set.asks).flatMap(ask => objects(ask.options).flatMap(option => {
    const fragment = option.fragment;
    if (option.kind !== 'value' || !isObject(fragment) || fragment.compose === undefined) return [];
    return [{ askId: String(ask.id), optionId: String(option.id), label: String(option.label), compose: fragment.compose }];
  }));
}

export function composeValueFinding(error: ComposeValueError): Finding {
  return { code: error.code, path: error.path, message: error.message };
}

/**
 * Validate `post_composition.value.compose` (or a `post_composition.value` wrapper carrying `.compose`).
 *
 * By AGENTS.md invariant 1, Create never range-checks dial keys (`SCENE_DIAL_KEY_RANGE`)
 * and never checks posed loop closure (`SCENE_ANIMATION_LOOP_CLOSES`); `rig-parts compose`
 * owns and refuses both, and Create reads compose's report. Equality with the composed model's
 * stage canvas and `post_timing.value.seconds` is checked by the `direction@3` writer (#600),
 * not here.
 */
export function readComposeValue(value: Json | undefined, path: string): ComposeValueSpec {
  const unwrap =
    isObject(value) &&
    'compose' in value &&
    !('canvas' in value || 'plates' in value || 'order' in value || 'character' in value || 'idle_tracks' in value);
  const raw = unwrap ? value.compose : value;
  const composePath = unwrap && !path.endsWith('.compose') ? `${path}.compose` : path;

  if (!isObject(raw)) {
    composeFail(composePath, 'post_composition value.compose must be a closed {canvas,plates,order,character,idle_tracks} object');
  }
  if (!('canvas' in raw) || raw.canvas === undefined) {
    composeFail(`${composePath}.canvas`, 'post_composition value.compose must declare canvas:{width,height}');
  }
  if (!('plates' in raw) || raw.plates === undefined) {
    composeFail(`${composePath}.plates`, 'post_composition value.compose must declare plates');
  }
  if (!('order' in raw) || raw.order === undefined) {
    composeFail(`${composePath}.order`, 'post_composition value.compose must declare order');
  }
  if (!('character' in raw) || raw.character === undefined) {
    composeFail(`${composePath}.character`, 'post_composition value.compose must declare character');
  }
  if (!('idle_tracks' in raw) || raw.idle_tracks === undefined) {
    composeFail(`${composePath}.idle_tracks`, 'post_composition value.compose must declare idle_tracks');
  }
  if (!closed(raw, ['canvas', 'plates', 'order', 'character', 'idle_tracks'], ['camera_scene', 'idle', 'repeats'])) {
    composeFail(composePath, 'post_composition value.compose allows only canvas, plates, order, character, idle_tracks, camera_scene, idle and repeats');
  }
  const cameraScene = raw.camera_scene;
  if ('camera_scene' in raw && !sceneBinding(cameraScene)) {
    composeFail(`${composePath}.camera_scene`, 'bind the retained Parts scene by its project-relative path and raw sha256');
  }

  const canvasPath = `${composePath}.canvas`;
  if (!isObject(raw.canvas)) {
    composeFail(canvasPath, 'post_composition value.compose.canvas must be a closed {width,height} object');
  }
  if (!('width' in raw.canvas) || raw.canvas.width === undefined) {
    composeFail(`${canvasPath}.width`, 'canvas must declare a positive finite integer width');
  }
  if (!('height' in raw.canvas) || raw.canvas.height === undefined) {
    composeFail(`${canvasPath}.height`, 'canvas must declare a positive finite integer height');
  }
  if (!closed(raw.canvas, ['width', 'height'])) {
    composeFail(canvasPath, 'canvas allows only width and height');
  }
  if (!positiveInt(raw.canvas.width)) {
    composeFail(`${canvasPath}.width`, 'canvas.width must be a positive finite integer');
  }
  if (!positiveInt(raw.canvas.height)) {
    composeFail(`${canvasPath}.height`, 'canvas.height must be a positive finite integer');
  }
  const canvas: ComposeCanvasSpec = { width: raw.canvas.width, height: raw.canvas.height };

  const platesPath = `${composePath}.plates`;
  if (!Array.isArray(raw.plates)) {
    composeFail(platesPath, 'post_composition value.compose.plates must be an array');
  }
  const plates: ComposePlateSpec[] = [];
  const seenPlateNames = new Set<string>();
  for (const [index, entry] of raw.plates.entries()) {
    const platePath = `${platesPath}[${index}]`;
    if (!isObject(entry)) {
      composeFail(platePath, 'plate entry must be a closed {name,image,at,opaque_backdrop?} object');
    }
    if (!('name' in entry) || entry.name === undefined) {
      composeFail(`${platePath}.name`, 'plate entry must declare a nonempty unique name');
    }
    if (!('image' in entry) || entry.image === undefined) {
      composeFail(`${platePath}.image`, 'plate entry must declare a literal project-relative image path');
    }
    if (!('at' in entry) || entry.at === undefined) {
      composeFail(`${platePath}.at`, 'plate entry must declare at:[x,y] of two finite integers');
    }
    if (!closed(entry, ['name', 'image', 'at'], ['opaque_backdrop'])) {
      composeFail(platePath, 'plate entry allows only name, image, at and optional opaque_backdrop');
    }
    if (!text(entry.name)) {
      composeFail(`${platePath}.name`, 'plate name must be a nonempty string');
    }
    if (seenPlateNames.has(entry.name)) {
      composeFail(`${platePath}.name`, `duplicate plate name ${JSON.stringify(entry.name)}`);
    }
    seenPlateNames.add(entry.name);
    if (!pathShape(entry.image)) {
      composeFail(`${platePath}.image`, 'plate image must be a literal project-relative path');
    }
    if (!intPair(entry.at)) {
      composeFail(`${platePath}.at`, 'plate at must be two finite integers [x, y]');
    }
    if (entry.opaque_backdrop !== undefined && typeof entry.opaque_backdrop !== 'boolean') {
      composeFail(`${platePath}.opaque_backdrop`, 'plate opaque_backdrop must be a boolean when present');
    }
    plates.push({
      name: entry.name,
      image: entry.image,
      at: [entry.at[0], entry.at[1]],
      ...(entry.opaque_backdrop !== undefined ? { opaque_backdrop: entry.opaque_backdrop } : {}),
    });
  }

  const orderPath = `${composePath}.order`;
  if (!Array.isArray(raw.order) || raw.order.length === 0) {
    composeFail(orderPath, 'post_composition value.compose.order must be a nonempty array of unique strings');
  }
  const order: string[] = [];
  const seenOrder = new Set<string>();
  for (const [index, token] of raw.order.entries()) {
    const tokenPath = `${orderPath}[${index}]`;
    if (!text(token)) {
      composeFail(tokenPath, 'order token must be a nonempty string');
    }
    if (seenOrder.has(token)) {
      composeFail(tokenPath, `duplicate order token ${JSON.stringify(token)}`);
    }
    seenOrder.add(token);
    order.push(token);
  }
  for (const plateName of seenPlateNames) {
    if (!seenOrder.has(plateName)) {
      composeFail(orderPath, `order must name every plate once (missing ${JSON.stringify(plateName)})`);
    }
  }

  const charPath = `${composePath}.character`;
  if (!isObject(raw.character)) {
    composeFail(charPath, 'post_composition value.compose.character must be a closed {offset,scale?,with_idle?,with_idle_refused?,idle_repeats?} object');
  }
  if (!('offset' in raw.character) || raw.character.offset === undefined) {
    composeFail(`${charPath}.offset`, 'character must declare offset:[x,y]');
  }
  if (!closed(raw.character, ['offset'], ['scale', 'with_idle', 'with_idle_refused', 'idle_repeats'])) {
    composeFail(charPath, 'character allows only offset, scale, with_idle, with_idle_refused and idle_repeats');
  }
  if (!finitePair(raw.character.offset)) {
    composeFail(`${charPath}.offset`, 'character.offset must be two finite numbers [x, y]');
  }
  if (raw.character.scale !== undefined && (!finite(raw.character.scale) || raw.character.scale <= 0)) {
    composeFail(`${charPath}.scale`, 'character.scale must be a positive finite number when present');
  }
  const character: ComposeCharacterSpec = {
    offset: [raw.character.offset[0], raw.character.offset[1]],
    ...(raw.character.scale !== undefined ? { scale: raw.character.scale } : {}),
    ...(raw.character.with_idle_refused === undefined ? {} : { with_idle_refused: raw.character.with_idle_refused }),
  };
  const withIdle = raw.character.with_idle;
  if (withIdle !== undefined) {
    if (!isObject(withIdle)) composeFail(`${charPath}.with_idle`, 'declare a map from clip names to positive safe integer counts or false');
    const entries: [string, number | false][] = [];
    for (const [clip, count] of Object.entries(withIdle)) {
      if (!text(clip) || (count !== false && !repeatCount(count, 1))) {
        composeFail(`${charPath}.with_idle[${JSON.stringify(clip)}]`, 'use a nonempty clip name and a positive safe integer count or false');
      }
      entries.push([clip, count]);
    }
    character.with_idle = Object.fromEntries(entries);
  }
  const idleRepeats = raw.character.idle_repeats;
  if (idleRepeats !== undefined) {
    if (!repeatCount(idleRepeats, 2)) composeFail(`${charPath}.idle_repeats`, 'declare a safe integer of 2 or more');
    character.idle_repeats = idleRepeats;
  }
  let idle: ComposeValueSpec['idle'];
  if (raw.idle !== undefined || idleRepeats !== undefined) {
    if (!isObject(raw.idle) || raw.idle.duration === undefined) {
      composeFail(`${composePath}.idle.duration`, 'declare idle.duration as a positive finite take length when idle or character.idle_repeats is present');
    }
    if (!closed(raw.idle, ['duration'])) composeFail(`${composePath}.idle`, 'idle allows only duration');
    if (!finite(raw.idle.duration) || raw.idle.duration <= 0) {
      composeFail(`${composePath}.idle.duration`, 'copy the positive finite take length from Parts');
    }
    idle = { duration: raw.idle.duration };
  }
  let repeats: ComposeValueSpec['repeats'];
  if (raw.repeats !== undefined) {
    if (!closed(raw.repeats, ['idle']) || !repeatCount(raw.repeats.idle, 2)) {
      composeFail(`${composePath}.repeats.idle`, 'declare a closed repeats object with idle set to a safe integer of 2 or more');
    }
    if (idleRepeats === undefined) composeFail(`${charPath}.idle_repeats`, 'declare character.idle_repeats when repeats.idle is present');
    repeats = { idle: raw.repeats.idle };
  }

  const { idle_tracks, end } = readIdleTracks(raw, composePath, isObject, closed);

  return { canvas, plates, order, character, idle_tracks, ...(isObject(cameraScene) ? { camera_scene: cameraScene } : {}),
    ...(idle === undefined ? {} : { idle }), ...(repeats === undefined ? {} : { repeats }),
    ...(end === undefined ? {} : { end }) };
}

function collectAnswerValues(answer: JsonObject, basePath: string): { value: Json | undefined; path: string }[] {
  const out: { value: Json | undefined; path: string }[] = [];
  if ('value' in answer) {
    out.push({ value: answer.value, path: `${basePath}.value` });
  }
  if (isObject(answer.agent_decision) && 'value' in answer.agent_decision) {
    out.push({ value: answer.agent_decision.value, path: `${basePath}.agent_decision.value` });
  }
  asArray(answer.additions).forEach((add, index) => {
    if (isObject(add) && 'value' in add) {
      out.push({ value: add.value, path: `${basePath}.additions[${index}].value` });
    }
  });
  return out;
}

/** Validate the current recorded `post_composition` value when it carries `compose`. */
export function checkComposeValues(ctx: Ctx): void {
  const item = itemFor(ctx, 'post_composition');
  if (!item) return;
  const candidates: { value: Json | undefined; path: string }[] = [];
  if (item.state.state === 'user' || item.state.state === 'delegated') {
    candidates.push(...collectAnswerValues(item.state.answer, item.path));
  } else if (isObject(item.raw)) {
    candidates.push(...collectAnswerValues(item.raw, item.path));
  }
  for (const { value, path } of candidates) {
    if (!isObject(value) || !('compose' in value) || value.compose === undefined) continue;
    try {
      readComposeValue(value.compose, `${path}.compose`);
    } catch (error) {
      if (error instanceof ComposeValueError) {
        ctx.refusals.push(composeValueFinding(error));
      } else {
        throw error;
      }
    }
  }
}
