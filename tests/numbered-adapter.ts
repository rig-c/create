import { mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, resolve } from 'node:path';
import { isObject } from '../src/check.ts';
import { configInputReferences } from '../src/config-inputs.ts';
import type { Json, JsonObject } from '../src/templates.ts';

export function escapePointer(token: string): string {
  return token.replaceAll('~', '~0').replaceAll('/', '~1');
}

/** Generate a synthetic path-adapter array for reader tests that setup adapted configs. */
export function seedPathAdapter(dir: string, configRelOrAbs: string, outRelOrAbs?: string): JsonObject[] {
  const root = realpathSync(resolve(dir));
  const configAbs = resolve(root, configRelOrAbs);
  const configDir = dirname(realpathSync(configAbs));
  const config = JSON.parse(readFileSync(configAbs, 'utf8')) as JsonObject;
  const rows: JsonObject[] = [];
  const seen = new Set<string>();
  const addRow = (doc: 'config' | 'requirements', pointer: string, before: string, after: string) => {
    const key = `${doc}:${pointer}`;
    if (seen.has(key)) return;
    seen.add(key);
    rows.push({ doc, pointer, before, after });
  };
  const addLegacyAbs = (dotPath: string, value: string) => {
    rows.push({ at: `.${dotPath}`, before: value, after: value });
  };
  for (const ref of configInputReferences(root, config)) {
    const dotPath = ref.at.replace(/\[(\d+)\]/g, '.$1');
    const pointer = `/${dotPath.split('.').map(escapePointer).join('/')}`;
    if (isAbsolute(ref.value)) addLegacyAbs(dotPath, ref.value);
    else addRow('config', pointer, ref.value, `inputs/${dotPath.split('.').join('/')}`);
  }
  const assemble = isObject(config.assemble) ? config.assemble : undefined;
  if (isObject(assemble)) {
    if (Array.isArray(assemble.take)) {
      assemble.take.forEach((entry, i) => {
        if (!isObject(entry)) return;
        for (const k of ['run_dir', 'st_input'] as const) {
          if (typeof entry[k] === 'string' && entry[k]) {
            if (isAbsolute(entry[k])) addLegacyAbs(`assemble.take.${i}.${k}`, entry[k]);
            else addRow('config', `/assemble/take/${i}/${k}`, entry[k], `inputs/assemble/take/${i}/${k}`);
          }
        }
        if (isObject(entry.reference) && typeof entry.reference.painting === 'string' && entry.reference.painting) {
          const v = entry.reference.painting;
          if (isAbsolute(v)) addLegacyAbs(`assemble.take.${i}.reference.painting`, v);
          else addRow('config', `/assemble/take/${i}/reference/painting`, v, `inputs/assemble/take/${i}/reference/painting`);
        }
      });
    }
    if (isObject(assemble.editor_receipts) && Array.isArray(assemble.editor_receipts.receipts)) {
      assemble.editor_receipts.receipts.forEach((entry, i) => {
        if (isObject(entry) && typeof entry.file === 'string' && entry.file) {
          if (isAbsolute(entry.file)) addLegacyAbs(`assemble.editor_receipts.receipts.${i}.file`, entry.file);
          else addRow('config', `/assemble/editor_receipts/receipts/${i}/file`, entry.file, `inputs/assemble/editor_receipts/receipts/${i}/file`);
        }
      });
    }
    if (Array.isArray(assemble.cuts)) {
      assemble.cuts.forEach((entry, i) => {
        if (!isObject(entry)) return;
        if (typeof entry.under === 'string' && entry.under) {
          addRow('config', `/assemble/cuts/${i}/under`, entry.under, `inputs/assemble/cuts/${i}/under`);
        } else if (isObject(entry.under) && typeof entry.under.plate === 'string' && entry.under.plate) {
          addRow('config', `/assemble/cuts/${i}/under/plate`, entry.under.plate, `inputs/assemble/cuts/${i}/under/plate`);
        }
      });
    }
  }
  if (isObject(config.limbs)) {
    for (const [limbName, limb] of Object.entries(config.limbs)) {
      if (!isObject(limb) || !Array.isArray(limb.segments)) continue;
      limb.segments.forEach((seg, i) => {
        if (isObject(seg) && typeof seg.cap === 'string' && seg.cap) {
          addRow('config', `/limbs/${escapePointer(limbName)}/segments/${i}/cap`, seg.cap, `inputs/limbs/${limbName}/segments/${i}/cap`);
        }
      });
    }
  }
  if (isObject(config.depth)) {
    for (const run of ['full', 'head'] as const) {
      const block = config.depth[run];
      if (!isObject(block)) continue;
      if (isObject(block.atlas) && typeof block.atlas.image === 'string' && block.atlas.image) {
        addRow('config', `/depth/${run}/atlas/image`, block.atlas.image, `inputs/depth/${run}/atlas/image`);
      }
      if (isObject(block.layers)) {
        for (const [layer, spec] of Object.entries(block.layers)) {
          if (isObject(spec) && typeof spec.image === 'string' && spec.image) {
            addRow('config', `/depth/${run}/layers/${escapePointer(layer)}/image`, spec.image, `inputs/depth/${run}/layers/${layer}/image`);
          }
        }
      }
    }
  }
  const scanAbs = (val: Json, ptr: string, dot: string) => {
    if (typeof val === 'string' && isAbsolute(val)) {
      if (!rows.some(r => r.at === `.${dot}` || r.pointer === ptr)) addLegacyAbs(dot, val);
      return;
    }
    if (Array.isArray(val)) val.forEach((v, idx) => scanAbs(v, `${ptr}/${idx}`, dot ? `${dot}.${idx}` : String(idx)));
    else if (isObject(val)) {
      for (const [k, v] of Object.entries(val)) scanAbs(v, `${ptr}/${escapePointer(k)}`, dot ? `${dot}.${k}` : k);
    }
  };
  scanAbs(config, '', '');

  if (typeof config.requirements === 'string') {
    const reqAbs = resolve(configDir, config.requirements);
    const reqObj = JSON.parse(readFileSync(reqAbs, 'utf8')) as JsonObject;
    const setup = isObject(reqObj.setup_painting) ? reqObj.setup_painting : {};
    for (const key of ['figure_mask', 'backdrop'] as const) {
      const item = setup[key];
      if (isObject(item) && typeof item.path === 'string' && item.path.trim()) {
        addRow('requirements', `/setup_painting/${key}/path`, item.path, `setup_painting/${key}/path`);
      }
    }
  }
  if (outRelOrAbs) {
    const outAbs = resolve(root, outRelOrAbs);
    mkdirSync(dirname(outAbs), { recursive: true });
    writeFileSync(outAbs, `${JSON.stringify(rows, null, 2)}\n`);
  }
  return rows;
}
