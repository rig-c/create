import { isAbsolute } from 'node:path';
import { isObject } from '../src/check.ts';
import { configInputReferences } from '../src/config-inputs.ts';
import type { Json, JsonObject } from '../src/templates.ts';
import { escapePointer } from './numbered-adapter.ts';

export function setJsonPointer(doc: Json, pointer: string, nextVal: string): void {
  const tokens = pointer.slice(1).split('/').map(t => t.replaceAll('~1', '/').replaceAll('~0', '~'));
  let cur: Json = doc;
  for (let i = 0; i < tokens.length - 1; i++) {
    const k = tokens[i]!;
    cur = Array.isArray(cur) ? cur[Number(k)]! : (cur as JsonObject)[k]!;
  }
  const last = tokens.at(-1)!;
  if (Array.isArray(cur)) cur[Number(last)] = nextVal;
  else (cur as JsonObject)[last] = nextVal;
}

export function getJsonPointer(doc: Json, pointer: string): Json | undefined {
  let cur: Json | undefined = doc;
  for (const k of pointer.slice(1).split('/').map(t => t.replaceAll('~1', '/').replaceAll('~0', '~'))) {
    if (!isObject(cur) && !Array.isArray(cur)) return undefined;
    cur = (cur as JsonObject)[k];
  }
  return cur;
}

export function isValidTarget(p: string): boolean {
  return p.length > 0 && !isAbsolute(p) && !p.startsWith('/') && !p.split('/').some(seg => seg === '' || seg === '.' || seg === '..');
}

interface SeedAssetRef {
  pointer: string;
  dotPath: string;
  value: string;
  autoRelocate: boolean;
  set?: (next: string) => void;
}

export function collectRefs(dir: string, cfg: JsonObject): SeedAssetRef[] {
  const map = new Map<string, SeedAssetRef>();
  const add = (r: SeedAssetRef) => { if (!map.has(r.pointer)) map.set(r.pointer, r); };
  for (const ref of configInputReferences(dir, cfg)) {
    const dotPath = ref.at.replace(/\[(\d+)\]/g, '.$1');
    const pointer = `/${dotPath.split('.').map(escapePointer).join('/')}`;
    add({
      pointer,
      dotPath,
      value: ref.value,
      autoRelocate: isAbsolute(ref.value) || !isValidTarget(ref.value),
      ...(ref.set ? { set: ref.set } : {}),
    });
  }
  const asm = isObject(cfg.assemble) ? cfg.assemble : undefined;
  if (isObject(asm)) {
    if (Array.isArray(asm.take)) {
      asm.take.forEach((entry, i) => {
        if (!isObject(entry)) return;
        if (typeof entry.run_dir === 'string' && entry.run_dir) add({ pointer: `/assemble/take/${i}/run_dir`, dotPath: `assemble.take.${i}.run_dir`, value: entry.run_dir, autoRelocate: true });
        if (typeof entry.st_input === 'string' && entry.st_input) add({ pointer: `/assemble/take/${i}/st_input`, dotPath: `assemble.take.${i}.st_input`, value: entry.st_input, autoRelocate: true });
        if (isObject(entry.reference) && typeof entry.reference.painting === 'string' && entry.reference.painting) {
          add({ pointer: `/assemble/take/${i}/reference/painting`, dotPath: `assemble.take.${i}.reference.painting`, value: entry.reference.painting, autoRelocate: true });
        }
      });
    }
    if (isObject(asm.editor_receipts) && Array.isArray(asm.editor_receipts.receipts)) {
      asm.editor_receipts.receipts.forEach((entry, i) => {
        if (isObject(entry) && typeof entry.file === 'string' && entry.file) {
          add({ pointer: `/assemble/editor_receipts/receipts/${i}/file`, dotPath: `assemble.editor_receipts.receipts.${i}.file`, value: entry.file, autoRelocate: true });
        }
      });
    }
    if (Array.isArray(asm.cuts)) {
      asm.cuts.forEach((entry, i) => {
        if (!isObject(entry)) return;
        if (typeof entry.under === 'string' && entry.under) add({ pointer: `/assemble/cuts/${i}/under`, dotPath: `assemble.cuts.${i}.under`, value: entry.under, autoRelocate: true });
        else if (isObject(entry.under) && typeof entry.under.plate === 'string' && entry.under.plate) add({ pointer: `/assemble/cuts/${i}/under/plate`, dotPath: `assemble.cuts.${i}.under.plate`, value: entry.under.plate, autoRelocate: true });
      });
    }
  }
  if (isObject(cfg.limbs)) {
    for (const [limbName, limb] of Object.entries(cfg.limbs)) {
      if (!isObject(limb) || !Array.isArray(limb.segments)) continue;
      limb.segments.forEach((seg, i) => {
        if (isObject(seg) && typeof seg.cap === 'string' && seg.cap) {
          add({ pointer: `/limbs/${escapePointer(limbName)}/segments/${i}/cap`, dotPath: `limbs.${limbName}.segments.${i}.cap`, value: seg.cap, autoRelocate: true });
        }
      });
    }
  }
  if (isObject(cfg.depth)) {
    for (const run of ['full', 'head'] as const) {
      const block = cfg.depth[run];
      if (!isObject(block)) continue;
      if (isObject(block.atlas) && typeof block.atlas.image === 'string' && block.atlas.image) {
        add({ pointer: `/depth/${run}/atlas/image`, dotPath: `depth.${run}.atlas.image`, value: block.atlas.image, autoRelocate: true });
      }
      if (isObject(block.layers)) {
        for (const [layer, spec] of Object.entries(block.layers)) {
          if (isObject(spec) && typeof spec.image === 'string' && spec.image) {
            add({ pointer: `/depth/${run}/layers/${escapePointer(layer)}/image`, dotPath: `depth.${run}.layers.${layer}.image`, value: spec.image, autoRelocate: true });
          }
        }
      }
    }
  }
  const scanAbs = (val: Json, ptr: string, dot: string) => {
    if (typeof val === 'string' && isAbsolute(val)) {
      add({ pointer: ptr, dotPath: dot, value: val, autoRelocate: true });
      return;
    }
    if (Array.isArray(val)) val.forEach((v, idx) => scanAbs(v, `${ptr}/${idx}`, dot ? `${dot}.${idx}` : String(idx)));
    else if (isObject(val)) {
      for (const [k, v] of Object.entries(val)) scanAbs(v, `${ptr}/${escapePointer(k)}`, dot ? `${dot}.${k}` : k);
    }
  };
  scanAbs(cfg, '', '');
  return [...map.values()];
}
