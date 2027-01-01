/** Compare a relayed composition pick with the registrations for every offered input. */
import type { Json, JsonObject } from './templates.ts';

interface ChronologyReaders {
  isObject: (value: Json | undefined) => value is JsonObject;
  asArray: (value: Json | undefined) => Json[];
  objects: (value: Json | undefined) => JsonObject[];
  text: (value: Json | undefined) => value is string;
  date: (value: Json | undefined) => number;
  currentStepPlan: (project: JsonObject, step: 'direction', at: number) => JsonObject | undefined;
}

/** Include every offered value and any additional input named by a relayed Other. */
function compositionPickInputs(set: JsonObject, choice: JsonObject, { objects, isObject, text }: ChronologyReaders): Map<string, boolean> {
  const fragments = objects(set.asks).flatMap(ask => objects(ask.options).map(option => option.fragment));
  fragments.push(...objects(choice.picks).map(pick => pick.other_fragment));
  const paths = new Map<string, boolean>();
  for (const fragment of fragments) {
    if (!isObject(fragment)) continue;
    if (isObject(fragment.compose)) {
      const camera = fragment.compose.camera_scene;
      // A bound camera scene may be questionnaire evidence rather than a registered input.
      if (isObject(camera) && text(camera.path) && !paths.has(camera.path)) paths.set(camera.path, false);
      for (const plate of objects(fragment.compose.plates)) {
        if (text(plate.image)) paths.set(plate.image, true);
      }
    }
    if (isObject(fragment.scene)) {
      for (const plate of [fragment.scene.background, fragment.scene.foreground]) {
        if (isObject(plate) && text(plate.path)) paths.set(plate.path, true);
      }
    }
  }
  return paths;
}

export function compositionChronology(project: JsonObject, answer: JsonObject, set: JsonObject, choice: JsonObject,
  path: string, writing: boolean, readers: ChronologyReaders) {
  const { date, currentStepPlan, text, asArray, isObject } = readers;
  const answerAt = date(answer.at);
  const saidAt = date(answer.said_at);
  const registeredAt = date(choice.registered_at);
  const problems: string[] = [];
  const predates = (target: string, at: Json | undefined) => {
    if (saidAt < date(at)) problems.push(`owner said_at ${String(answer.said_at)} precedes ${target} at ${String(at)}`);
  };
  if (Number.isFinite(registeredAt)) predates('option registration', choice.registered_at);
  const plan = currentStepPlan(project, 'direction', answerAt);
  if (plan) predates('the selected direction plan', plan.at);
  const paths = compositionPickInputs(set, choice, readers);
  const checkInput = (entry: JsonObject, field: string) => {
    if (!text(entry.path) || !paths.has(entry.path)) return;
    predates(`${field} (${entry.path})`, entry.at);
    if (Number.isFinite(date(entry.at))) paths.set(entry.path, false);
  };
  asArray(project.inputs).forEach((entry, index) => {
    if (isObject(entry)) checkInput(entry, `inputs[${index}]`);
  });
  asArray(project.derived).forEach((entry, index) => {
    if (isObject(entry) && entry.kind === 'prepared-input') checkInput(entry, `derived[${index}]`);
  });
  for (const [input, required] of paths) {
    if (required) problems.push(`input ${JSON.stringify(input)} has no recorded registration time`);
  }
  const invalidStamp = !Number.isFinite(registeredAt) || registeredAt > answerAt || registeredAt < date(set.drafted_at);
  const field = problems.length ? `${path}.said_at` : `${path}.choice.registered_at`;
  const earlierRelease = invalidStamp && choice.registered_at === undefined;
  if (earlierRelease && (!writing || problems.length === 0)) {
    const details = problems.length ? `${problems.join('. ')}. ` : '';
    return { code: 'POST_COMPOSITION_PICK_CHRONOLOGY', path: field,
      message: `${field}: the option set was registered by an earlier release, which did not record its registration time. ${details}The pick stands; no action is needed.` };
  }
  if (invalidStamp) {
    problems.push(earlierRelease
      ? 'the option set was registered by an earlier release, which did not record its registration time'
      : 'invalid option registration time from interview-options');
  }
  if (problems.length) return { code: 'POST_COMPOSITION_PICK_CHRONOLOGY', path: field,
    message: `${field}: ${problems.join('. ')}. Retain the direction plan and register the inputs and options before showing them, then relay the owner's actual --said-at.` };
}
