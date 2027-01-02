import { asArray, isObject } from './check-context.ts';
import { withdrawnDirectionVerdicts } from './feedback.ts';
import type { CurrentKind } from './current.ts';
import { humanReviewVerdicts, readVersions } from './review.ts';
import {
  adoptedOutputBindings, adoptedRigConfigBinding, binding, byPath, legacyMotionRegistration,
  role, wasNumberedRigAccepted, type Binding, type LegacyFile, type SourceProblem,
} from './record-adopt-bindings.ts';
import type { JsonObject } from './templates.ts';

export { adoptedOutputBindings, adoptedRigConfigBinding, legacyMotionRegistration, wasNumberedRigAccepted };

/**
 * Read-only offer for next and record. No output bytes are read here.
 * Use the latest live version of the relevant role, including unaccepted rigs.
 */
export function resolveAdoptSource(project: JsonObject, kind: CurrentKind): SourceProblem | {
  ok: true;
  version: number;
  at: string;
  builtBy: string;
  builtWith: JsonObject;
  files: LegacyFile[];
  builtFrom: Binding[];
  run?: Binding;
  report?: Binding;
  bouncedDirectionVerdict?: number;
} {
  if (project.current !== undefined && !isObject(project.current)) {
    return { ok: false, code: 'RECORD_ADOPT_SOURCE_INVALID', path: 'current', why: 'expected an object of current outputs' };
  }
  if (isObject(project.current) && Object.hasOwn(project.current, kind)) {
    return { ok: false, code: 'RECORD_ADOPT_CURRENT_EXISTS', path: `current.${kind}`, why: 'a current entry already exists' };
  }
  const versions = readVersions(project);
  const relevant = kind === 'direction' ? versions.posts : versions.rigs;
  const version = Math.max(0, ...relevant.filter(row => row.live && Number.isSafeInteger(row.n)).map(row => row.n));
  if (version === 0) return { ok: false, code: 'RECORD_ADOPT_SOURCE_MISSING', path: 'versions', why: `there is no live ${role(kind)} version for ${kind}` };
  const inventory = adoptedOutputBindings(project, kind, version);
  if (!inventory.ok) return inventory;

  const { source, files } = inventory;
  const path = `versions[v${version}]`;
  const at = typeof source.at === 'string' ? Date.parse(source.at) : NaN;
  const { built_by: builtBy, built_with: builtWith, provenance } = source;
  if (!Number.isFinite(at) || typeof builtBy !== 'string' || !builtBy.trim() || !isObject(builtWith)
    || Object.values(builtWith).some(value => typeof value !== 'string' || !value)) {
    return { ok: false, code: 'RECORD_ADOPT_SOURCE_INVALID', path, why: 'the source lacks a valid build date, builder or package-version map' };
  }
  const root = `outputs/v${version}`;
  const find = (rel: string): Binding | undefined => binding(files.find(file => file.path === `${root}/${rel}`));
  const builtFrom: Binding[] = [];
  if (kind === 'rig') {
    const config = adoptedRigConfigBinding(source);
    if (config) builtFrom.push(config);
  }
  if (kind === 'direction') {
    const direction = binding(isObject(provenance) ? provenance.direction : undefined);
    if (direction) builtFrom.push(direction);
    const scene = asArray(source.outputs).map(binding).find(file => file?.path === `evidence/compose-src/v${version}/scene.json`);
    if (scene) builtFrom.push(scene);
  }
  const run = kind === 'parts' ? find('plate-assemble/run.json')
    : kind === 'rig' ? find('out/rig/run.json') ?? find('out/check/build/run.json')
      : kind === 'motion' ? find('idle/render-run.json') : find('compose/compose-run.json');
  const report = kind === 'parts' ? find('plate-assemble/check/parts-check.json')
    : kind === 'rig' ? find('out/check/check.json')
      : kind === 'direction' ? find('compose/check/check.json') : undefined;
  const directionVerdict = kind === 'direction' ? humanReviewVerdicts(source.verdicts, 'direction-review').at(-1) : undefined;
  const openDirectionBounce = directionVerdict?.record.verdict === 'bounced'
    && !withdrawnDirectionVerdicts(project).has(`${version}:${directionVerdict.index}`);
  return { ok: true, version, at: new Date(at).toISOString(), builtBy, builtWith, files, builtFrom: builtFrom.sort(byPath), run, report,
    ...(openDirectionBounce ? { bouncedDirectionVerdict: directionVerdict.index } : {}) };
}
