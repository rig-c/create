import {
  CURRENT_DIRECTION_PATH, CURRENT_DIRECTION_SPEC, type DirectionFailure, type DirectionFailureClass, type DirectionFinding as Finding,
} from './current-direction-contract.ts';
import type { Json, JsonObject } from './templates.ts';

/** Next whole UTC hour after the Create 2.4.1 tag; earlier recorded takes WARN. */
export const DIRECTION_TIMING_DERIVED_SINCE = '2026-11-30T05:00:00Z';

export function bindRetainedDirectionCitations<Item, Choice extends { character?: unknown }>(dependencies: () => {
  isObject: (value: Json | undefined) => value is JsonObject;
  objects: (value: Json | undefined) => JsonObject[];
  collectItems: (project: JsonObject, ctx: { collection: JsonObject | null }) => Item[];
  loadCollection: (dir: string, project?: JsonObject) => JsonObject | null;
  replacedTiledTiming: (dir: string, project: JsonObject, items: readonly Item[], now: number) => boolean;
  composeTilesIdle: (chosen: { character?: unknown } | undefined) => boolean;
  isTiledTimingCitation: (value: unknown) => value is JsonObject;
  sourceIdlePeriod: (dir: string, project: JsonObject, snapshots?: Map<string, Buffer>) => { duration: number };
  citedValues: (dir: string, project: JsonObject, doc: JsonObject, question: string, current: boolean, snapshots?: Map<string, Buffer>) => JsonObject[];
  citedAnswerValues: (dir: string, project: JsonObject, doc: JsonObject, question: string, current: boolean,
    snapshots?: Map<string, Buffer>, at?: number) => { value: JsonObject; answer: JsonObject }[];
  DirectionError: DirectionFailureClass;
  SceneError: DirectionFailureClass;
  directionFail: (code: string, path: string, why: string) => never;
  directionJson: (bytes: Buffer, path: string) => JsonObject;
  sceneBinding: (value: unknown) => value is JsonObject;
  sceneBytes: (dir: string, path: string, code: string) => Buffer;
  sha256: (bytes: Buffer) => string;
  hasKeyedCamera: (scene: JsonObject) => boolean;
  cameraChoiceId: (answer: JsonObject) => string;
  cameraBindingFinding: (source: JsonObject, keyed: boolean, choice: string, selected: Json | undefined) => DirectionFailure | undefined;
  CAMERA_SCENE_BINDING_SINCE: string;
}) {
  function validateDerivedTimingCitation(dir: string, project: JsonObject, chosen: { character?: unknown } | undefined,
    items: readonly Item[], now: number): void {
    const { composeTilesIdle, replacedTiledTiming, DirectionError } = dependencies();
    if (!composeTilesIdle(chosen) || !replacedTiledTiming(dir, project, items, now)) {
      throw new DirectionError(
        'DIRECTION_TIMING_NOT_DERIVED',
        'direction.citations.timing',
        'derived timing requires a cited tiled composition after a rig replacement',
        'cite the recorded post_timing choice and run rig-create next',
      );
    }
  }

  function readLegacyCurrentTiming(dir: string, project: JsonObject, doc: JsonObject, chosen: Choice,
    snapshots: Map<string, Buffer>, now: number): JsonObject[] {
    const { isTiledTimingCitation, collectItems, loadCollection, sourceIdlePeriod, directionFail, citedValues } = dependencies();
    const timingCitation = (doc.citations as JsonObject).timing;
    if (isTiledTimingCitation(timingCitation)) {
      validateDerivedTimingCitation(dir, project, chosen, collectItems(project, { collection: loadCollection(dir, project) }), now);
      const { duration } = sourceIdlePeriod(dir, project, snapshots);
      if (timingCitation.seconds !== duration) {
        directionFail('DIRECTION_CURRENT_SPEC_INVALID', CURRENT_DIRECTION_PATH,
          `derived timing differs from the bound source idle period ${duration} s; run direction write again`);
      }
      return [timingCitation];
    }
    const timing = citedValues(dir, project, doc, 'post_timing', true, snapshots);
    if (!timing.some(value => value.loop === true)) directionFail('DIRECTION_COMPOSE_LOOP', 'direction.take.loop', 'cite the current looping post_timing value');
    return timing;
  }

  function projectAtDirectionRecord(project: JsonObject, cutoff: number): JsonObject {
    const { isObject, objects } = dependencies();
    if (!Number.isFinite(cutoff) || !isObject(project.interview) || !isObject(project.interview.post)
      || !Array.isArray(project.interview.post.items)) return project;
    let changed = false;
    const items = project.interview.post.items.map(entry => {
      if (!isObject(entry) || (entry.id !== 'post_composition' && entry.id !== 'post_timing')) return entry;
      const guide = entry.guide;
      const guideAt = isObject(guide) ? Date.parse(String(guide.at)) : NaN;
      if (!Number.isFinite(guideAt) || guideAt <= cutoff) return entry;
      const prior = objects(entry.history)
        .filter(answer => Date.parse(String(answer.at)) <= cutoff)
        .sort((a, b) => Date.parse(String(b.at)) - Date.parse(String(a.at)))[0];
      changed = true;
      const { pending_options: _, ...rest } = entry;
      return { ...rest, guide: prior ?? null };
    });
    return changed
      ? { ...project, interview: { ...project.interview, post: { ...project.interview.post, items } } }
      : project;
  }

  /** Replay only the intact, recorded direction inputs. Changed inputs are already OUTPUT_STALE. */
  function checkCurrentDirectionCamera(dir: string, project: JsonObject, refusals: Finding[], warnings?: Finding[]): void {
    const {
      isObject, objects, sceneBinding, sceneBytes, sha256, directionJson, isTiledTimingCitation, loadCollection,
      citedAnswerValues, collectItems, DirectionError, SceneError, hasKeyedCamera, cameraBindingFinding,
      cameraChoiceId, CAMERA_SCENE_BINDING_SINCE,
    } = dependencies();
    const node = isObject(project.current) ? project.current.direction : undefined;
    if (!isObject(node) || node.adopted !== undefined) return;
    const inputs = objects(node.built_from);
    function retained(binding: unknown): JsonObject | undefined {
      if (!sceneBinding(binding) || !inputs.some(row => row.path === binding.path && row.sha256 === binding.sha256)) return;
      try {
        const bytes = sceneBytes(dir, String(binding.path), 'DIRECTION_COMPOSE_FILE');
        if (sha256(bytes) === binding.sha256) return directionJson(bytes, String(binding.path));
      } catch {
        // The current output checker handles stale input bytes.
      }
    }
    const spec = retained(inputs.find(row => row.path === CURRENT_DIRECTION_PATH));
    if (spec?.schema !== CURRENT_DIRECTION_SPEC || !isObject(spec.citations)) return;
    const at = Date.parse(String(node.at));
    const stale = warnings?.some(w => w.code === 'OUTPUT_STALE' && w.path === 'current.direction') === true;
    if (!stale && isTiledTimingCitation(spec.citations.timing)) {
      const cutoff = Number.isFinite(at) ? at : Infinity;
      const rigAt = isObject(project.current) && isObject(project.current.rig) ? Date.parse(String(project.current.rig.at)) : NaN;
      const checkAt = Math.max(Date.now(), Number.isFinite(at) ? at : 0, Number.isFinite(rigAt) ? rigAt : 0);
      const snapshot = projectAtDirectionRecord(project, cutoff);
      const collection = loadCollection(dir, snapshot);
      const target = Number.isFinite(at) && at < Date.parse(DIRECTION_TIMING_DERIVED_SINCE) ? warnings : refusals;
      try {
        let chosen: { character?: unknown } | undefined;
        if (isObject(spec.citations.composition)) {
          const [cited] = citedAnswerValues(dir, project, spec, 'post_composition', false, undefined, cutoff)
            .sort((a, b) => Date.parse(String(b.answer.at)) - Date.parse(String(a.answer.at)));
          if (cited && isObject(cited.value.compose)) chosen = cited.value.compose;
        }
        validateDerivedTimingCitation(dir, snapshot, chosen, collectItems(snapshot, { collection }), checkAt);
      } catch (error) {
        if (!(error instanceof DirectionError || error instanceof SceneError)) throw error;
        target?.push({ code: error.code, path: error.path, message: error.message });
      }
    }
    if (!isObject(spec.citations.composition)) return;
    const authored = retained(spec.scene);
    const source = authored?.compose;
    if (!sceneBinding(source)) return;
    const scene = retained(source);
    if (!scene) return;
    const keyed = hasKeyedCamera(scene);
    let finding: DirectionFailure | undefined;
    try {
      const [cited] = citedAnswerValues(dir, project, spec, 'post_composition', false, undefined, at)
        .sort((a, b) => Date.parse(String(b.answer.at)) - Date.parse(String(a.answer.at)));
      if (cited) {
        const compose = cited.value.compose;
        finding = cameraBindingFinding(source, keyed, cameraChoiceId(cited.answer), isObject(compose) ? compose.camera_scene : undefined);
      }
    } catch {
      finding = cameraBindingFinding(source, keyed, '(missing)', undefined);
    }
    if (!finding) return;
    const target = at >= Date.parse(CAMERA_SCENE_BINDING_SINCE) ? refusals : warnings;
    target?.push({ code: finding.code, path: finding.path, message: finding.message });
  }

  return { readLegacyCurrentTiming, checkCurrentDirectionCamera };
}
