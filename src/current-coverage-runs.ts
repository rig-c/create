import { assembleConfigPath, retainedPathArgs } from './current-coverage-paths.ts';
import { validateRunRecord } from './run-record-validate.ts';
import type { JsonObject } from './templates.ts';

// Parts src/scene.ts runs check under check/. Parts src/check.ts puts the
// packed build in build/ and the idle render in idle_frames/.
const DIRECTION_RUN_RECEIPTS = [
  { relative: 'check/build/run.json', spec: 'rigc-run/1', command: 'build' },
  { relative: 'check/idle_frames/render-run.json', spec: 'rigc-run/2', command: 'render' },
] as const;

type RunReaders = Pick<typeof import('./check-context.ts'), 'asArray' | 'isObject'>
  & Pick<typeof import('./current-inventory.ts'), 'outputRoot' | 'readBoundFileBytes' | 'hex64' | 'literal'>
  & Pick<typeof import('./current-bindings.ts'), 'currentShapeFindings'>
  & { RUN_RECORD_NAME: typeof import('./current-inventory.ts').RUN_RECORD_NAME };

/** Bind the receipt readers to the same inventory and shape checks used by current outputs. */
export function coverageRunReaders({
  asArray, isObject, outputRoot, RUN_RECORD_NAME, readBoundFileBytes, hex64, literal, currentShapeFindings,
}: RunReaders) {
  /** The assemble receipt for this Parts record. Replacement receipts use a different contract. */
  function currentPartsRun(dir: string, parts: JsonObject): { path: string; record: JsonObject } | undefined {
    if (parts.replacement !== undefined) return;
    return readCurrentPartsAssembleRun(dir, parts);
  }

  function readCurrentPartsAssembleRun(dir: string, parts: JsonObject): { path: string; record: JsonObject } | undefined {
    const path = `${outputRoot('parts')}/${RUN_RECORD_NAME}`;
    if (parts.adopted !== undefined || !isObject(parts.run) || parts.run.path !== path) return;
    const bytes = readBoundFileBytes(dir, path, parts.run.sha256);
    if (!bytes) return;
    try {
      const { record } = validateRunRecord(bytes, path, { specs: ['rig-run/1'], allowAssembleInputs: true });
      if (record.command === 'assemble' && Array.isArray(record.inputs)) return { path, record };
    } catch { return undefined; }
  }

  /** The canonical rig writer's primary Parts run, verified against its recorded file identity. */
  function currentRigRun(root: string, project: JsonObject): { path: string; record: JsonObject } | undefined {
    const rig = isObject(project.current) ? project.current.rig : undefined;
    if (!isObject(rig) || rig.adopted !== undefined || !isObject(rig.run) || currentShapeFindings('rig', rig, project).length) return undefined;
    const { path, sha256: digest } = rig.run;
    const split = path === 'outputs/rig/run.json';
    if (!split && path !== 'outputs/rig/build-run.json') return undefined;
    const bytes = readBoundFileBytes(root, path, digest);
    if (!bytes) return undefined;
    try {
      const specs = split ? ['rig-run/1'] as const : ['rig-run/2', 'rig-run/3'] as const;
      const { record } = validateRunRecord(bytes, path, { specs });
      if (record.command === (split ? 'rig' : 'build')) return { path, record };
    } catch { return undefined; }
  }

  /** The latest timestamped build or render receipt from the recorded compose output inventory. */
  function currentDirectionRun(dir: string, direction: JsonObject): { path: string; record: JsonObject } | undefined {
    if (direction.adopted !== undefined) return;
    const files = asArray(direction.files).filter(isObject);
    let latest: { path: string; record: JsonObject } | undefined;
    let latestFinish = -Infinity;
    for (const { relative, spec, command } of DIRECTION_RUN_RECEIPTS) {
      const path = `${outputRoot('direction')}/${relative}`;
      const binding = files.find(file => file.path === path);
      if (!binding) continue;
      const bytes = readBoundFileBytes(dir, path, binding.sha256);
      if (!bytes) continue;
      try {
        const { record } = validateRunRecord(bytes, path, { specs: [spec] });
        if (typeof record.finished_at !== 'string') continue;
        const finish = Date.parse(record.finished_at);
        if (record.command === command && finish > latestFinish) {
          latest = { path, record };
          latestFinish = finish;
        }
      } catch { continue; }
    }
    return latest;
  }

  function rigConfigMatches(rig: JsonObject, digest: string): { path: string; index: number }[] {
    return asArray(rig.built_from).flatMap((entry, index) =>
      isObject(entry) && entry.sha256 === digest && literal(entry.path) ? [{ path: entry.path, index }] : []);
  }

  /** The exact config seal recorded by `record rig`. Callers verify the live config file separately. */
  function currentRigConfigBinding(root: string, project: JsonObject): { path: string; sha256: string } | undefined {
    const run = currentRigRun(root, project)?.record;
    const rig = isObject(project.current) ? project.current.rig : undefined;
    if (!isObject(rig) || !isObject(run?.config) || !hex64(run.config.sha256)) return undefined;
    const sha256 = run.config.sha256;
    // Older writers accepted byte-identical --config aliases. The original --from is not retained,
    // so the run's relative path cannot resolve a tie in built_from.
    const [match, ...others] = rigConfigMatches(rig, sha256);
    if (match !== undefined && others.length === 0) return { path: match.path, sha256 };
  }

  function retainedCheckPartsArg(dir: string, rig: JsonObject): string | undefined {
    const path = 'outputs/rig/check/check-run.json';
    const file = asArray(rig.files).filter(isObject).find(entry => entry.path === path);
    if (!file) return undefined;
    const bytes = readBoundFileBytes(dir, path, file.sha256);
    if (!bytes) return undefined;
    try {
      const { record } = validateRunRecord(bytes, path, { specs: ['rig-run/2'] });
      if (record.command !== 'check') return undefined;
      const args = retainedPathArgs(record.argv, ['--parts']);
      if (args.length === 1) return ` Retained check argv in ${path} names ${args[0]} (relative to the check output directory).`;
    } catch { return undefined; }
  }

  /**
   * Identify the `current.parts.built_from` entry that `record parts` bound from `--config`:
   * `record parts` verifies `sha256(config) === run.config.sha256` before sorting `built_from`,
   * and disambiguates any hash tie by excluding the assemble `run.inputs[]` paths.
   */
  function partsConfigPath(dir: string, node: JsonObject): string | undefined {
    const run = currentPartsRun(dir, node)?.record;
    if (!isObject(run?.config) || typeof run.config.sha256 !== 'string') return undefined;
    return assembleConfigPath(run.config.sha256, asArray(node.built_from).filter(isObject),
      Array.isArray(run.inputs) ? run.inputs.filter(isObject) : undefined);
  }

  return {
    currentPartsRun, currentRigRun, currentDirectionRun, currentRigConfigBinding, partsConfigPath,
    readCurrentPartsAssembleRun, retainedCheckPartsArg, rigConfigMatches,
  };
}
