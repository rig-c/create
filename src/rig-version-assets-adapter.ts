import { isObject } from './review-versions.ts';
import { absolute, isPathString, isValidAdaptedTarget } from './rig-version-assets-paths.ts';
import type { Json, JsonObject } from './templates.ts';

export const escapePointerToken = (token: string): string => token.replaceAll('~', '~0').replaceAll('/', '~1');

function pointerTokens(pointer: Json | undefined): string[] {
  if (typeof pointer !== 'string' || !pointer.startsWith('/') || pointer.length < 2 || /~(?![01])/.test(pointer)) {
    throw Error('supply a nonempty RFC 6901 JSON pointer');
  }
  const raw = pointer.slice(1).split('/');
  if (raw.some(t => t === '')) throw Error('supply a nonempty RFC 6901 JSON pointer without empty segments');
  return raw.map(t => t.replaceAll('~1', '/').replaceAll('~0', '~'));
}

function ownArrayIndex(array: Json[], key: string): number | undefined {
  if (!/^(?:0|[1-9]\d*)$/.test(key)) return undefined;
  const index = Number(key);
  return index < array.length && Object.hasOwn(array, index) ? index : undefined;
}

function pointerMember(value: Json | undefined, key: string): Json | undefined {
  if (Array.isArray(value)) {
    const index = ownArrayIndex(value, key);
    return index === undefined ? undefined : value[index];
  }
  return isObject(value) && Object.hasOwn(value, key) ? value[key] : undefined;
}

export function pointerValue(raw: Json, pointer: Json | undefined): Json | undefined {
  let value: Json | undefined = raw;
  for (const key of pointerTokens(pointer)) value = pointerMember(value, key);
  return value;
}

export function setPointerValue(raw: Json, pointer: string, next: string): void {
  const tokens = pointerTokens(pointer);
  let cur: Json | undefined = raw;
  for (let i = 0; i < tokens.length - 1; i++) {
    cur = pointerMember(cur, tokens[i]!);
    if (cur === undefined) throw Error(`pointer ${pointer} not found`);
  }
  const last = tokens.at(-1)!;
  if (Array.isArray(cur)) {
    const index = ownArrayIndex(cur, last);
    if (index !== undefined && typeof cur[index] === 'string') {
      cur[index] = next;
      return;
    }
  } else if (isObject(cur) && Object.hasOwn(cur, last) && typeof cur[last] === 'string') {
    cur[last] = next;
    return;
  }
  throw Error(`pointer ${pointer} does not select a string`);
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

const POINTER_ROW_KEYS = ['after', 'before', 'doc', 'pointer'];

export function parsePathAdapter(raw: Json): NormalizedAdapterRow[] {
  if (!Array.isArray(raw)) throw Error('supply an array of path adapter mappings');
  const rows: NormalizedAdapterRow[] = [];
  const seenLegacyAt = new Set<string>();
  const seenPointers = new Set<string>();
  for (let i = 0; i < raw.length; i++) {
    if (!Object.hasOwn(raw, i)) throw Error('supply object path adapter mappings');
    const entry = raw[i];
    if (!isObject(entry)) throw Error('supply object path adapter mappings');
    let row: NormalizedAdapterRow;
    const keys = Object.keys(entry);
    if (entry.doc === undefined && entry.pointer === undefined) {
      if (!Object.hasOwn(entry, 'at') || !Object.hasOwn(entry, 'before') || !Object.hasOwn(entry, 'after')
        || typeof entry.at !== 'string' || typeof entry.before !== 'string' || typeof entry.after !== 'string'
        || seenLegacyAt.has(entry.at)) {
        throw Error('supply distinct at/before/after mappings');
      }
      seenLegacyAt.add(entry.at);
      const validAt = entry.at.startsWith('.') && entry.at.length >= 2 && !entry.at.slice(1).split('.').some(p => !p);
      const parts = validAt ? entry.at.slice(1).split('.') : [];
      const pointer = validAt ? `/${parts.map(escapePointerToken).join('/')}` : '';
      const adaptedString = validAt ? `inputs/${parts.join('/')}` : '';
      row = { kind: 'legacy-abs', doc: 'config', pointer, originalString: entry.after, sourcePath: entry.before, adaptedString, raw: entry };
    } else if (keys.length === POINTER_ROW_KEYS.length && POINTER_ROW_KEYS.every(key => keys.includes(key))) {
      if ((entry.doc !== 'config' && entry.doc !== 'requirements')
        || typeof entry.pointer !== 'string'
        || typeof entry.before !== 'string' || !entry.before || absolute(entry.before) || !isPathString(entry.before)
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

export function checkPortable(value: Json, document: string, requirementsDocument = false, location: string[] = []): void {
  const field = (at = location) => `${document}#/${at.map(escapePointerToken).join('/')}`;
  if (typeof value === 'number' && !Number.isFinite(value)) throw Error(`${field()}: expected a finite JSON number`);
  if (typeof value === 'string' && absolute(value)) {
    const provenancePointer = requirementsDocument
      && location.at(-2) === 'x-source' && location.at(-1) === 'json_pointer';
    if (!provenancePointer) throw Error(`${field()}: contains an unresolved absolute path`);
    // Parts leaves x-* metadata opaque, without declaring a target document to resolve.
    if (!value.startsWith('/') || /~(?![01])/.test(value)) throw Error(`${field()}: expected an RFC 6901 JSON pointer with valid escapes`);
  }
  if (Array.isArray(value)) {
    for (let index = 0; index < value.length; index++) {
      const at = [...location, String(index)];
      if (!Object.hasOwn(value, index)) throw Error(`${field(at)}: expected a JSON array entry`);
      checkPortable(value[index]!, document, requirementsDocument, at);
    }
  } else if (isObject(value)) {
    for (const [key, entry] of Object.entries(value)) {
      checkPortable(entry, document, requirementsDocument, [...location, key]);
    }
  }
}
