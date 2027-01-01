import { dirname } from 'node:path';
import { isObject } from './review-versions.ts';
import { escapePointerToken } from './rig-version-assets-adapter.ts';
import { absolute, isValidAdaptedTarget } from './rig-version-assets-paths.ts';
import type { Json, JsonObject } from './templates.ts';

export interface AssetRefSpec {
  doc: 'config' | 'requirements';
  pointer: string;
  dotPath: string;
  value: string;
  kind: 'file' | 'dir' | 'file-or-dir';
  autoRelocate: boolean;
  pre394: boolean;
  declaredSha256?: string;
  set?: (next: string) => void;
}

function configAssetDigest(value: Json | undefined, field: string, strict: boolean): string | undefined {
  if (!strict || value === undefined) return undefined;
  if (typeof value !== 'string' || !/^[a-f0-9]{64}$/.test(value)) {
    throw Error(`config.${field}: expected 64-character lowercase hex sha256`);
  }
  return value;
}

export function collectDeclaredConfigAssets(
  config: JsonObject, declared: readonly { at: string; value: string; set?: (next: string) => void }[], strict: boolean,
): AssetRefSpec[] {
  const byPointer = new Map<string, AssetRefSpec>();
  const addRef = (spec: AssetRefSpec): void => {
    if (!byPointer.has(spec.pointer)) byPointer.set(spec.pointer, spec);
  };
  const assemble = isObject(config.assemble) ? config.assemble : undefined;
  const occluders = Array.isArray(assemble?.occluders) ? assemble.occluders : [];
  for (const ref of declared) {
    const dotPath = ref.at.replace(/\[(\d+)\]/g, '.$1');
    const pointer = `/${dotPath.split('.').map(escapePointerToken).join('/')}`;
    let declaredSha256: string | undefined;
    const occMatch = /^assemble\.occluders\.(\d+)\.image$/.exec(dotPath);
    if (occMatch) {
      const entry = occluders[Number(occMatch[1])];
      if (isObject(entry)) declaredSha256 = configAssetDigest(entry.sha256, dotPath, strict);
    }
    addRef({
      doc: 'config',
      pointer,
      dotPath,
      value: ref.value,
      ...(ref.set ? { set: ref.set } : {}),
      kind: dotPath.endsWith('.plate') ? 'dir' : 'file-or-dir',
      autoRelocate: absolute(ref.value) || !isValidAdaptedTarget(ref.value),
      pre394: true,
      ...(declaredSha256 ? { declaredSha256 } : {}),
    });
  }
  if (isObject(assemble)) {
    if (Array.isArray(assemble.take)) {
      for (const [i, entry] of assemble.take.entries()) {
        if (!isObject(entry)) continue;
        if (typeof entry.run_dir === 'string' && entry.run_dir !== '') {
          addRef({ doc: 'config', pointer: `/assemble/take/${i}/run_dir`, dotPath: `assemble.take.${i}.run_dir`, value: entry.run_dir, kind: 'dir', autoRelocate: true, pre394: true });
        }
        if (typeof entry.st_input === 'string' && entry.st_input !== '') {
          addRef({ doc: 'config', pointer: `/assemble/take/${i}/st_input`, dotPath: `assemble.take.${i}.st_input`, value: entry.st_input, kind: 'file', autoRelocate: true, pre394: true });
        }
        if (isObject(entry.reference) && typeof entry.reference.painting === 'string' && entry.reference.painting !== '') {
          const declaredSha256 = configAssetDigest(entry.reference.sha256, `assemble.take.${i}.reference.sha256`, strict);
          addRef({
            doc: 'config',
            pointer: `/assemble/take/${i}/reference/painting`,
            dotPath: `assemble.take.${i}.reference.painting`,
            value: entry.reference.painting,
            kind: 'file',
            autoRelocate: true,
            pre394: false,
            ...(declaredSha256 ? { declaredSha256 } : {}),
          });
        }
      }
    }
    if (isObject(assemble.editor_receipts) && Array.isArray(assemble.editor_receipts.receipts)) {
      for (const [i, entry] of assemble.editor_receipts.receipts.entries()) {
        if (!isObject(entry) || typeof entry.file !== 'string' || entry.file === '') continue;
        const declaredSha256 = configAssetDigest(entry.sha256, `assemble.editor_receipts.receipts.${i}.sha256`, strict);
        addRef({
          doc: 'config',
          pointer: `/assemble/editor_receipts/receipts/${i}/file`,
          dotPath: `assemble.editor_receipts.receipts.${i}.file`,
          value: entry.file,
          kind: 'file',
          autoRelocate: true,
          pre394: true,
          ...(declaredSha256 ? { declaredSha256 } : {}),
        });
      }
    }
    if (Array.isArray(assemble.cuts)) {
      for (const [i, entry] of assemble.cuts.entries()) {
        if (!isObject(entry)) continue;
        if (typeof entry.under === 'string' && entry.under !== '') {
          addRef({ doc: 'config', pointer: `/assemble/cuts/${i}/under`, dotPath: `assemble.cuts.${i}.under`, value: entry.under, kind: 'file', autoRelocate: true, pre394: false });
        } else if (isObject(entry.under) && typeof entry.under.plate === 'string' && entry.under.plate !== '') {
          addRef({ doc: 'config', pointer: `/assemble/cuts/${i}/under/plate`, dotPath: `assemble.cuts.${i}.under.plate`, value: entry.under.plate, kind: 'dir', autoRelocate: true, pre394: false });
        }
      }
    }
  }
  if (isObject(config.limbs)) {
    for (const [limbName, limb] of Object.entries(config.limbs)) {
      if (!isObject(limb) || !Array.isArray(limb.segments)) continue;
      for (const [i, seg] of limb.segments.entries()) {
        if (isObject(seg) && typeof seg.cap === 'string' && seg.cap !== '') {
          addRef({
            doc: 'config',
            pointer: `/limbs/${escapePointerToken(limbName)}/segments/${i}/cap`,
            dotPath: `limbs.${limbName}.segments.${i}.cap`,
            value: seg.cap,
            kind: 'file',
            autoRelocate: true,
            pre394: false,
          });
        }
      }
    }
  }
  if (isObject(config.depth)) {
    for (const run of ['full', 'head'] as const) {
      const block = config.depth[run];
      if (!isObject(block)) continue;
      if (isObject(block.atlas) && typeof block.atlas.image === 'string' && block.atlas.image !== '') {
        addRef({ doc: 'config', pointer: `/depth/${run}/atlas/image`, dotPath: `depth.${run}.atlas.image`, value: block.atlas.image, kind: 'file', autoRelocate: true, pre394: false });
      }
      if (isObject(block.layers)) {
        for (const [layer, spec] of Object.entries(block.layers)) {
          if (isObject(spec) && typeof spec.image === 'string' && spec.image !== '') {
            addRef({
              doc: 'config',
              pointer: `/depth/${run}/layers/${escapePointerToken(layer)}/image`,
              dotPath: `depth.${run}.layers.${layer}.image`,
              value: spec.image,
              kind: 'file',
              autoRelocate: true,
              pre394: false,
            });
          }
        }
      }
    }
  }
  const scanAbsolute = (value: Json, pointer: string, dotPath: string): void => {
    if (typeof value === 'string' && absolute(value)) {
      addRef({ doc: 'config', pointer, dotPath, value, kind: 'file-or-dir', autoRelocate: true, pre394: true });
      return;
    }
    if (Array.isArray(value)) value.forEach((v, i) => scanAbsolute(v, `${pointer}/${i}`, dotPath ? `${dotPath}.${i}` : String(i)));
    else if (isObject(value)) {
      for (const [k, v] of Object.entries(value)) {
        scanAbsolute(v, `${pointer}/${escapePointerToken(k)}`, dotPath ? `${dotPath}.${k}` : k);
      }
    }
  };
  scanAbsolute(config, '', '');
  return [...byPointer.values()];
}

export function collectRequirementsAssetRefs(requirements: JsonObject, portableRequirementsPath: string, strict = true): AssetRefSpec[] {
  const refs: AssetRefSpec[] = [];
  const setup = isObject(requirements.setup_painting) ? requirements.setup_painting : {};
  const reqParent = dirname(portableRequirementsPath);
  for (const key of ['figure_mask', 'backdrop'] as const) {
    if (setup[key] === undefined) continue;
    const entry = setup[key];
    if (!isObject(entry) || typeof entry.path !== 'string' || !entry.path.trim()
      || typeof entry.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(entry.sha256)) {
      if (!strict && key === 'backdrop') continue;
      throw Error(`requirements.setup_painting.${key} must declare a nonempty path and 64-character lowercase hex sha256`);
    }
    const candidateRel = requirementsAssetTarget(reqParent, entry.path);
    refs.push({
      doc: 'requirements',
      pointer: `/setup_painting/${key}/path`,
      dotPath: `setup_painting.${key}.path`,
      value: entry.path,
      kind: 'file',
      autoRelocate: key === 'backdrop' || absolute(entry.path) || !isValidAdaptedTarget(entry.path) || !isValidAdaptedTarget(candidateRel),
      pre394: key === 'figure_mask',
      declaredSha256: entry.sha256,
    });
  }
  return refs;
}

export function requirementsAssetTarget(parent: string, path: string): string {
  return parent === '.' ? path : `${parent}/${path}`;
}
