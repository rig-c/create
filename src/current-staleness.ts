import { asArray, isObject } from './check-context.ts';
import type { Json, JsonObject } from './templates.ts';
import {
  type CurrentKind, type FileBinding, outputRoot, upstreamKind, adoptedVersion, legacyMotionRoot,
  motionSetHash, hashStaleWhy,
} from './current-inventory.ts';
import { type AssemblyManifest, supersededByPartsReplacement, partsConfigStaleWhy } from './current-assembly.ts';

/** The legacy rig dependency of a shape-checked adopted motion or direction entry. */
function requiredAdoptedRigVersion(project: JsonObject, kind: CurrentKind, node: JsonObject): number | undefined {
  const version = isObject(node.adopted) ? node.adopted.version : undefined;
  if (typeof version !== 'number') return undefined;
  if (kind === 'motion') return version;
  if (kind !== 'direction') return undefined;
  const post = asArray(project.versions).filter(isObject).find(row => row.n === version && row.kind === 'post');
  const rigVersion = post?.rig_version;
  if (typeof rigVersion === 'number' && Number.isInteger(rigVersion)) return rigVersion;
}

/** Paths through adopted outputs keep their literal location, even if a later writer replaces the current node. */
function numberedUpstream(path: string): { kind: 'rig' | 'motion'; relative: string } | undefined {
  const motion = /^outputs\/v[1-9]\d*\/idle(?:\/(.+))?$/.exec(path);
  if (motion) return { kind: 'motion', relative: motion[1] ?? '' };
  const rig = /^outputs\/v[1-9]\d*\/out\/((?:rig|check)\/.+)$/.exec(path);
  if (rig) return { kind: 'rig', relative: rig[1]! };
}

function numberedInputStaleWhy(path: string, binding: JsonObject, nodes: Map<CurrentKind, JsonObject>): string | undefined {
  const upstream = numberedUpstream(path);
  const node = upstream && nodes.get(upstream.kind);
  if (!upstream || !node) return undefined;
  const version = adoptedVersion(node);
  const root = version === undefined ? outputRoot(upstream.kind)
    : upstream.kind === 'motion' ? legacyMotionRoot(version) : `outputs/v${version}/out`;
  const files = asArray(node.files) as FileBinding[];
  const hash = upstream.relative ? files.find(file => file.path === `${root}/${upstream.relative}`)?.sha256 : motionSetHash(files, root);
  if (hash !== binding.sha256) return `${path} differs from the active current.${upstream.kind} binding`;
}

/** Resolve direct changes first, then propagate them along the recorded output edges. */
export function currentStaleness(
  dir: string, project: JsonObject, nodes: Map<CurrentKind, JsonObject>,
  inputsOf: (kind: CurrentKind) => JsonObject[], partsConfig: Json | undefined, assembly: AssemblyManifest | undefined,
) {
  const rig = nodes.get('rig');
  const rigVersion = isObject(rig?.adopted) ? rig.adopted.version : undefined;
  const adoptedRigDependents = new Set<CurrentKind>();
  // Direct staleness: a replaced rig basis or a changed built_from input.
  const changed = new Map<CurrentKind, string>();
  for (const [kind, node] of nodes) {
    if (supersededByPartsReplacement(nodes.get('parts'), kind, node)) {
      changed.set(kind, 'the recorded Parts replacement superseded this output');
      continue;
    }
    // Partial adoption can leave current.rig absent.
    const requiredRig = rig && requiredAdoptedRigVersion(project, kind, node);
    if (requiredRig !== undefined) {
      if (rigVersion !== requiredRig) {
        const replacement = rigVersion === undefined ? 'canonical' : `adopted from v${String(rigVersion)}`;
        changed.set(kind, `requires upstream rig v${requiredRig} (current.rig is ${replacement})`);
        continue;
      }
      adoptedRigDependents.add(kind);
    }
    for (const binding of inputsOf(kind)) {
      const path = String(binding.path);
      const why = kind === 'parts' && path === partsConfig
        ? partsConfigStaleWhy(dir, binding, assembly)
        : hashStaleWhy(dir, binding) ?? numberedInputStaleWhy(path, binding, nodes);
      if (why !== undefined) {
        changed.set(kind, why);
        break;
      }
    }
  }
  // Transitive staleness: a bound output path or matching adopted rig is stale upstream.
  const upstreamOf = (kind: CurrentKind) => [
    ...inputsOf(kind).map(({ path }) => upstreamKind(String(path)) ?? numberedUpstream(String(path))?.kind),
    ...(adoptedRigDependents.has(kind) ? ['rig' as const] : []),
  ];
  const stale = new Map(changed);
  for (let grew = true; grew;) {
    grew = false;
    for (const kind of nodes.keys()) {
      if (stale.has(kind)) continue;
      const upstream = upstreamOf(kind).find(up => up !== undefined && stale.has(up));
      if (upstream) { stale.set(kind, `upstream ${upstream} is stale`); grew = true; }
    }
  }
  return { stale, upstreamOf };
}
