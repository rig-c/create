import { createHash } from 'node:crypto';
import { readFileSync } from './check-reads.ts';
import { dirname, isAbsolute, win32 } from 'node:path';
import { isObject } from './check.ts';
import { literalFile } from './choices.ts';
import { configInputReferences } from './config-inputs.ts';
import { structurePathIsIgnored } from './structure.ts';
import { type Json, type JsonObject } from './templates.ts';

export const sha = (bytes: Buffer): string => createHash('sha256').update(bytes).digest('hex');
export const absolute = (path: string): boolean => isAbsolute(path) || win32.isAbsolute(path);
export const literal = (path: string): boolean => !!path && !absolute(path) && !path.includes('\\') && !path.includes(':') && path.split('/').every(p => p !== '' && p !== '.' && p !== '..');
const escapePointerToken = (token: string): string => token.replaceAll('~', '~0').replaceAll('/', '~1');
const RESERVED_REGISTRATION_NAMES = new Set([
  'at-source.json',
  'compile-report.json',
  'config-source.json',
  'requirements-source.json',
  'config.json',
  'package-lock.json',
  'path-adapter.json',
  'citations.json',
  'depth-manifest.json',
  'depth-report.json',
  'depth-source-parts.json',
  'depth-map-bindings',
]);
export function isValidAdaptedTarget(target: string): boolean {
  return literal(target)
    && !RESERVED_REGISTRATION_NAMES.has(target)
    && !/^rig(?:c)?-run-\d+\.json$/.test(target)
    && target !== 'out'
    && !target.startsWith('out/');
}

export function bytesAt(dir: string, binding: Json | undefined, output = false): Buffer {
  if (!isObject(binding) || typeof binding.path !== 'string' || !literal(binding.path)
    || typeof binding.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(binding.sha256)) throw Error('expected literal retained path and sha256');
  const file = literalFile(dir, binding.path);
  if (!output && structurePathIsIgnored(dir, binding.path)) throw Error('evidence is under an ignored root');
  const bytes = readFileSync(file);
  if (sha(bytes) !== binding.sha256) throw Error(`${binding.path} bytes changed`);
  return bytes;
}

function pointerTokens(pointer: Json | undefined): string[] {
  if (typeof pointer !== 'string' || !pointer.startsWith('/') || pointer.length < 2 || /~(?![01])/.test(pointer)) {
    throw Error('supply a nonempty RFC 6901 JSON pointer');
  }
  const raw = pointer.slice(1).split('/');
  if (raw.some(t => t === '')) throw Error('supply a nonempty RFC 6901 JSON pointer without empty segments');
  return raw.map(t => t.replaceAll('~1', '/').replaceAll('~0', '~'));
}

export function pointerValue(raw: Json, pointer: Json | undefined): Json | undefined {
  let value: Json | undefined = raw;
  for (const key of pointerTokens(pointer)) {
    if (!isObject(value) && !Array.isArray(value)) return undefined;
    if (!Object.hasOwn(value, key)) return undefined;
    value = (value as JsonObject)[key];
  }
  return value;
}

export function setPointerValue(raw: Json, pointer: string, next: string): void {
  const tokens = pointerTokens(pointer);
  let cur: Json = raw;
  for (let i = 0; i < tokens.length - 1; i++) {
    const key = tokens[i]!;
    if (Array.isArray(cur)) {
      if (!/^(?:0|[1-9]\d*)$/.test(key) || Number(key) >= cur.length) throw Error(`pointer ${pointer} not found`);
      cur = cur[Number(key)]!;
    } else if (isObject(cur) && Object.hasOwn(cur, key)) {
      cur = cur[key]!;
    } else throw Error(`pointer ${pointer} not found`);
  }
  const last = tokens.at(-1)!;
  if (Array.isArray(cur)) {
    if (!/^(?:0|[1-9]\d*)$/.test(last) || Number(last) >= cur.length || typeof cur[Number(last)] !== 'string') {
      throw Error(`pointer ${pointer} does not select a string`);
    }
    cur[Number(last)] = next;
  } else if (isObject(cur) && Object.hasOwn(cur, last) && typeof cur[last] === 'string') {
    cur[last] = next;
  } else throw Error(`pointer ${pointer} does not select a string`);
}

export interface NormalizedAdapterRow {
  kind: 'legacy-abs' | 'pointer';
  doc: 'config' | 'requirements';
  pointer: string;
  originalString: string;
  sourcePath?: string;
  adaptedString: string;
  raw: JsonObject;
}

export function parsePathAdapter(raw: Json): NormalizedAdapterRow[] {
  if (!Array.isArray(raw)) throw Error('supply an array of path adapter mappings');
  const rows: NormalizedAdapterRow[] = [];
  const seenLegacyAt = new Set<string>();
  const seenPointers = new Set<string>();
  for (const entry of raw) {
    if (!isObject(entry)) throw Error('supply object path adapter mappings');
    let row: NormalizedAdapterRow;
    if (entry.doc === undefined && entry.pointer === undefined) {
      if (typeof entry.at !== 'string' || typeof entry.before !== 'string' || typeof entry.after !== 'string'
        || seenLegacyAt.has(entry.at)) {
        throw Error('supply distinct at/before/after mappings');
      }
      seenLegacyAt.add(entry.at);
      const validAt = entry.at.startsWith('.') && entry.at.length >= 2 && !entry.at.slice(1).split('.').some(p => !p);
      const parts = validAt ? entry.at.slice(1).split('.') : [];
      const pointer = validAt ? `/${parts.map(escapePointerToken).join('/')}` : '';
      const adaptedString = validAt ? `inputs/${parts.join('/')}` : '';
      row = { kind: 'legacy-abs', doc: 'config', pointer, originalString: entry.after, sourcePath: entry.before, adaptedString, raw: entry };
    } else if (Object.keys(entry).sort().join(',') === 'after,before,doc,pointer') {
      if ((entry.doc !== 'config' && entry.doc !== 'requirements')
        || typeof entry.pointer !== 'string'
        || typeof entry.before !== 'string' || !entry.before || absolute(entry.before)
        || typeof entry.after !== 'string' || !isValidAdaptedTarget(entry.after)) {
        throw Error('supply doc ("config"|"requirements"), RFC 6901 pointer, relative before and literal in-package after');
      }
      pointerTokens(entry.pointer);
      const pointerKey = `${entry.doc}:${entry.pointer}`;
      if (seenPointers.has(pointerKey)) throw Error(`duplicate path adapter target ${pointerKey}`);
      seenPointers.add(pointerKey);
      row = { kind: 'pointer', doc: entry.doc, pointer: entry.pointer, originalString: entry.before, adaptedString: entry.after, raw: entry };
    } else {
      throw Error('supply distinct at/before/after or doc/pointer/before/after mappings');
    }
    rows.push(row);
  }
  return rows;
}

interface AssetRefSpec {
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

function configAdapterMatches(config: JsonObject, ref: AssetRefSpec, before: string): boolean {
  return ref.value === before || /^assemble\.edited_parts\.receipts\.\d+\.file$/.test(ref.dotPath)
    && pointerValue(config, ref.pointer) === before;
}

function adaptConfigReference(config: JsonObject, refs: AssetRefSpec[], pointer: string, value: string): void {
  const ref = refs.find(entry => entry.pointer === pointer);
  // The producer setter also rebases shared directories and sibling receipt names.
  if (ref?.set) ref.set(value);
  else setPointerValue(config, pointer, value);
}

export function collectConfigAssetRefs(dir: string, config: JsonObject, strict = true): AssetRefSpec[] {
  const byPointer = new Map<string, AssetRefSpec>();
  const addRef = (spec: AssetRefSpec): void => {
    if (!byPointer.has(spec.pointer)) byPointer.set(spec.pointer, spec);
  };
  const assemble = isObject(config.assemble) ? config.assemble : undefined;
  const occluders = isObject(assemble) && Array.isArray(assemble.occluders) ? assemble.occluders : [];
  for (const ref of configInputReferences(dir, config)) {
    const dotPath = ref.at.replace(/\[(\d+)\]/g, '.$1');
    const pointer = `/${dotPath.split('.').map(escapePointerToken).join('/')}`;
    let declaredSha256: string | undefined;
    const occMatch = /^assemble\.occluders\.(\d+)\.image$/.exec(dotPath);
    if (occMatch) {
      const entry = occluders[Number(occMatch[1])];
      if (isObject(entry) && entry.sha256 !== undefined) {
        if (typeof entry.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(entry.sha256)) {
          if (strict) throw Error(`config.${dotPath}: expected 64-character lowercase hex sha256`);
        } else {
          declaredSha256 = entry.sha256;
        }
      }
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
      ...(strict && declaredSha256 ? { declaredSha256 } : {}),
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
          let declaredSha256: string | undefined;
          if (entry.reference.sha256 !== undefined) {
            if (typeof entry.reference.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(entry.reference.sha256)) {
              if (strict) throw Error(`config.assemble.take.${i}.reference.sha256: expected 64-character lowercase hex sha256`);
            } else {
              declaredSha256 = entry.reference.sha256;
            }
          }
          addRef({
            doc: 'config',
            pointer: `/assemble/take/${i}/reference/painting`,
            dotPath: `assemble.take.${i}.reference.painting`,
            value: entry.reference.painting,
            kind: 'file',
            autoRelocate: true,
            pre394: false,
            ...(strict && declaredSha256 ? { declaredSha256 } : {}),
          });
        }
      }
    }
    if (isObject(assemble.editor_receipts) && Array.isArray(assemble.editor_receipts.receipts)) {
      for (const [i, entry] of assemble.editor_receipts.receipts.entries()) {
        if (!isObject(entry) || typeof entry.file !== 'string' || entry.file === '') continue;
        let declaredSha256: string | undefined;
        if (entry.sha256 !== undefined) {
          if (typeof entry.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(entry.sha256)) {
            if (strict) throw Error(`config.assemble.editor_receipts.receipts.${i}.sha256: expected 64-character lowercase hex sha256`);
          } else {
            declaredSha256 = entry.sha256;
          }
        }
        addRef({
          doc: 'config',
          pointer: `/assemble/editor_receipts/receipts/${i}/file`,
          dotPath: `assemble.editor_receipts.receipts.${i}.file`,
          value: entry.file,
          kind: 'file',
          autoRelocate: true,
          pre394: true,
          ...(strict && declaredSha256 ? { declaredSha256 } : {}),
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

function mappedAssetPath(ref: AssetRefSpec, row?: NormalizedAdapterRow, parent = '.'): string {
  if (row) return row.adaptedString;
  if (!ref.autoRelocate) return ref.value;
  const fieldPath = ref.dotPath.split('.').join('/');
  return parent === '.' ? `inputs/${fieldPath}` : fieldPath;
}

export function checkPortable(value: Json, document: string, requirementsDocument = false, location: string[] = []): void {
  if (typeof value === 'string' && absolute(value)) {
    const field = `${document}#/${location.map(escapePointerToken).join('/')}`;
    const provenancePointer = requirementsDocument
      && location.at(-2) === 'x-source' && location.at(-1) === 'json_pointer';
    if (!provenancePointer) throw Error(`${field}: contains an unresolved absolute path`);
    // Parts leaves x-* metadata opaque, without declaring a target document to resolve.
    if (!value.startsWith('/') || /~(?![01])/.test(value)) throw Error(`${field}: expected an RFC 6901 JSON pointer with valid escapes`);
  }
  if (Array.isArray(value)) {
    value.forEach((entry, index) => checkPortable(entry, document, requirementsDocument, [...location, String(index)]));
  } else if (isObject(value)) {
    for (const [key, entry] of Object.entries(value)) {
      checkPortable(entry, document, requirementsDocument, [...location, key]);
    }
  }
}

export function replayConfigAdapter(
  dir: string, config: JsonObject, refs: AssetRefSpec[], adapterRows: NormalizedAdapterRow[],
  pointerFormat: boolean, invalid: (why: string) => never,
): JsonObject {
  const expectedConfig = structuredClone(config);
  const expectedConfigRefs = collectConfigAssetRefs(dir, expectedConfig, pointerFormat);
  const adaptedConfigPointers = new Set<string>();
  for (const row of adapterRows.filter(r => r.doc === 'config')) {
    if (row.kind === 'legacy-abs') {
      const currentVal = row.pointer ? pointerValue(config, row.pointer) : undefined;
      if (row.pointer && typeof currentVal === 'string' && absolute(currentVal) && currentVal === row.originalString) {
        if (!row.sourcePath || !absolute(row.sourcePath) || !isValidAdaptedTarget(row.adaptedString)) {
          invalid(`config ${row.pointer}: invalid legacy adapter`);
        }
        setPointerValue(expectedConfig, row.pointer, row.adaptedString);
        adaptedConfigPointers.add(row.pointer);
      }
      continue;
    }
    const ref = refs.find(r => r.pointer === row.pointer);
    if (!ref || !configAdapterMatches(config, ref, row.originalString)) {
      invalid(`config ${row.pointer}: adapter does not match config-source`);
    }
    adaptedConfigPointers.add(row.pointer);
    adaptConfigReference(expectedConfig, expectedConfigRefs, row.pointer, row.adaptedString);
  }
  if (!pointerFormat) {
    for (const ref of refs) {
      if (adaptedConfigPointers.has(ref.pointer)) continue;
      if (/^assemble\.take\.\d+\.(?:run_dir|st_input)$|^assemble\.editor_receipts\.receipts\.\d+\.file$/.test(ref.dotPath)
        && !absolute(ref.value)) {
        setPointerValue(expectedConfig, ref.pointer, mappedAssetPath(ref));
      }
    }
  }
  return expectedConfig;
}
