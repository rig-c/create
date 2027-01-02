import { asArray, isObject } from './check-context.ts';
import type { CurrentKind } from './current-inventory.ts';
import { parseVersions } from './review-versions.ts';
import { RIG_REVIEW } from './stages.ts';
import type { Json, JsonObject } from './templates.ts';

export type Binding = { path: string; sha256: string };
export type LegacyFile = Binding & { bytes?: number };
export type SourceProblem = {
  ok: false;
  code: 'RECORD_ADOPT_CURRENT_EXISTS' | 'RECORD_ADOPT_SOURCE_MISSING' | 'RECORD_ADOPT_SOURCE_INVALID';
  path: string;
  why: string;
};

export function binding(value: Json | undefined): Binding | undefined {
  if (!isObject(value) || typeof value.path !== 'string' || value.path.startsWith('/')
    || /^[A-Za-z]:/.test(value.path) || /[\\\0]/.test(value.path) || /[\uD800-\uDFFF]/u.test(value.path)
    || value.path.split('/').some(part => !part || part === '.' || part === '..')
    || typeof value.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(value.sha256)) return undefined;
  return { path: value.path, sha256: value.sha256 };
}

export const role = (kind: CurrentKind): 'post' | 'rig' => kind === 'direction' ? 'post' : 'rig';
export const byPath = (a: Binding, b: Binding): number => a.path < b.path ? -1 : a.path > b.path ? 1 : 0;

export function adoptedRigConfigBinding(source: JsonObject): Binding | undefined {
  const { registration, provenance } = source;
  return binding(isObject(registration) ? registration.config_source : isObject(provenance) ? provenance.config : undefined);
}

/** The numbered writers retain distinct trees, except for the parts manifest and its sidecars under out/. */
function ownsOutput(root: string, kind: CurrentKind, path: string): boolean {
  if (kind === 'parts') {
    return path.startsWith(`${root}/out/parts/`) || path.startsWith(`${root}/plate-assemble/`)
      || ['parts.json', 'recomposite_rig.png', 'figure_rig.png', 'painting_in_rig.png'].some(name => path === `${root}/out/${name}`);
  }
  if (kind === 'rig') return path.startsWith(`${root}/out/rig/`) || path.startsWith(`${root}/out/check/`);
  return path.startsWith(`${root}/${kind === 'motion' ? 'idle' : 'compose'}/`);
}

/** Read the exact numbered inventory cited by an adopted node, even after that version lapses. */
export function adoptedOutputBindings(project: JsonObject, kind: CurrentKind, version: number):
  SourceProblem | { ok: true; source: JsonObject; files: LegacyFile[] } {
  const path = `versions[v${version}].outputs`;
  const rows = asArray(project.versions).filter(isObject).filter(row => row.n === version);
  const source = rows[0];
  if (rows.length > 1) return { ok: false, code: 'RECORD_ADOPT_SOURCE_INVALID', path, why: 'the version number is ambiguous' };
  if (!source || source.kind !== role(kind)) {
    return { ok: false, code: 'RECORD_ADOPT_SOURCE_MISSING', path, why: `no ${role(kind)} version binds ${kind} here` };
  }
  const root = `outputs/v${version}`;
  const files = new Map<string, LegacyFile>();
  for (const row of asArray(source.outputs)) {
    if (!isObject(row) || typeof row.path !== 'string' || !ownsOutput(root, kind, row.path)) continue;
    const file = binding(row);
    const bytes = row.bytes;
    if (!file || files.has(file.path) || (bytes !== undefined && (typeof bytes !== 'number' || !Number.isSafeInteger(bytes) || bytes < 0))) {
      return { ok: false, code: 'RECORD_ADOPT_SOURCE_INVALID', path, why: 'a kind-owned output has a malformed or duplicate binding' };
    }
    files.set(file.path, { ...file, ...(typeof bytes === 'number' ? { bytes } : {}) });
  }
  if (!files.size) return { ok: false, code: 'RECORD_ADOPT_SOURCE_MISSING', path, why: `the version has no bound ${kind} output` };
  return { ok: true, source, files: [...files.values()].sort(byPath) };
}

/** Acceptance is a historical fact of the numbered version and survives a reopen. */
export function wasNumberedRigAccepted(project: JsonObject, version: number): boolean {
  const rigs = parseVersions(project, RIG_REVIEW, () => true).rigs.filter(rig => rig.n === version);
  return rigs.length === 1 && !rigs[0]!.preInterview && rigs[0]!.accepted !== null;
}

/** Resolve the particular co-registration edges that attest a numbered idle render. */
export function legacyMotionRegistration(project: JsonObject, version: number): { model: Binding; frames: Binding } | undefined {
  const rig = adoptedOutputBindings(project, 'rig', version);
  const motion = adoptedOutputBindings(project, 'motion', version);
  if (!rig.ok || !motion.ok || !wasNumberedRigAccepted(project, version)) return undefined;
  const registration = rig.source.registration;
  if (!isObject(registration) || registration.kind !== 'frozen-rig/1') return undefined;
  const root = `outputs/v${version}`;
  const model = binding(rig.files.find(file => file.path === `${root}/out/check/build/skeleton.model.json`));
  const frames = binding(registration.idle);
  if (!model || frames?.path !== `${root}/idle/frames.json`
    || !motion.files.some(file => file.path === frames.path && file.sha256 === frames.sha256)) return undefined;
  return { model, frames };
}
