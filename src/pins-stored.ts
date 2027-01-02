import { readFileSync } from './check-reads.ts';
import type { Finding } from './check.ts';
import { checkNoDuplicateKeys } from './packages-upgrade-json.ts';
import type { Pin, PinFile, PinRig } from './pins-check-members.ts';
import { Refusal } from './refusal.ts';
import type { Json, JsonObject } from './templates.ts';

const SHA256 = /^[a-f0-9]{64}$/;
const GIT_OID = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;

function isObject(value: unknown): value is JsonObject {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function asArray(value: Json | undefined): Json[] {
  return Array.isArray(value) ? value : [];
}

function asString(value: Json | undefined): string | null {
  return typeof value === 'string' ? value : null;
}

function isVersionNumber(value: Json | undefined): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

export function readCollectionJson(file: string): { ok: true; value: JsonObject } | { ok: false; error: string } {
  try {
    const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(readFileSync(file));
    const value: unknown = JSON.parse(text);
    if (!isObject(value)) return { ok: false, error: 'not a JSON object' };
    checkNoDuplicateKeys(text);
    return { ok: true, value };
  } catch (error) {
    return { ok: false, error: error instanceof Refusal ? 'duplicate JSON keys; remove the ambiguity before checking the collection'
      : error instanceof Error ? error.message : String(error) };
  }
}

export function shownCollectionVersion(collection: JsonObject, refusals?: Finding[]): JsonObject | undefined {
  const versions = asArray(collection.versions);
  let latest: (JsonObject & { n: number }) | undefined;
  for (const [index, version] of versions.entries()) {
    if (!isObject(version) || asArray(version.outputs).length === 0) continue;
    const n = version.n;
    if (!isVersionNumber(n)) {
      const path = `versions[${index}].n`;
      refusals?.push({ code: 'PIN_MALFORMED', path, message: `${path}: a collection version with outputs needs a positive safe integer number. Restore the collection version before checking its pins.` });
    } else if (latest === undefined || n > latest.n) {
      latest = version as JsonObject & { n: number };
    }
  }
  const latestNumber = latest?.n;
  if (latestNumber !== undefined && versions.filter(version => isObject(version) && version.n === latestNumber).length > 1) {
    const path = `versions[n=${latestNumber}]`;
    refusals?.push({ code: 'PIN_MALFORMED', path, message: `${path}: the collection version number is shared by multiple entries. Restore a single version before checking its pins.` });
  }
  return latest;
}

export function currentPinMembers(version: JsonObject | undefined): ReadonlySet<string> {
  return new Set(asArray(version?.pins).filter(isObject)
    .flatMap(pin => pin.kind === 'current-rig' && typeof pin.member === 'string' ? [pin.member] : []));
}

export interface StoredPin {
  pin: Pin;
  index: number;
}

export function readPins(raw: Json | undefined, version: number, currentMembers: ReadonlySet<string>, refusals: Finding[]): StoredPin[] {
  const pins: StoredPin[] = [];
  const seen = new Set<string>();
  const nonEmptySafe = (value: unknown): value is string =>
    typeof value === 'string' && value.length > 0;
  const rawList = asArray(raw);
  for (let index = 0; index < rawList.length; index++) {
    if (!Object.hasOwn(rawList, index)) {
      refusals.push({ code: 'PIN_MALFORMED', path: `versions[${version}].pins[${index}]`, message: `versions[n=${version}].pins[${index}]: restore the missing pin entry` });
      continue;
    }
    const p = rawList[index];
    const member = isObject(p) ? asString(p.member) : null;
    if (member !== null && currentMembers.has(member)) {
      if (seen.has(member)) {
        const path = `versions[n=${version}].pins[${index}]`;
        refusals.push({ code: 'PIN_MALFORMED', path, message: `${path} (${member}): duplicate pin for a member with a current-rig pin. Restore a single verified pin for this member or record a new collection pin.` });
        continue;
      }
      seen.add(member);
    }
    if (isObject(p) && p.kind === 'current-rig') {
      const { record, rig } = p;
      const path = `versions[n=${version}].pins[${index}]`;
      if (!nonEmptySafe(member) || !isObject(record) || !nonEmptySafe(record.path)
        || typeof record.sha256 !== 'string' || !SHA256.test(record.sha256)
        || typeof record.commit !== 'string' || !GIT_OID.test(record.commit)
        || !isObject(rig) || typeof rig.files_sha256 !== 'string' || !SHA256.test(rig.files_sha256)) {
        refusals.push({ code: 'PIN_MALFORMED', path, message: `${path}: a current-rig pin needs member, record { path, sha256, commit } with a full commit ID, and rig { files_sha256 }. Restore the pin or run collection pin again.` });
        continue;
      }
      pins.push({ index, pin: { member, kind: 'current-rig', record: { path: record.path, sha256: record.sha256, commit: record.commit }, rig: { files_sha256: rig.files_sha256 } } });
      continue;
    }
    if (!isObject(p) || !nonEmptySafe(member) || (p.version !== null && typeof p.version !== 'number') || !Array.isArray(p.rigs)) {
      refusals.push({ code: 'PIN_MALFORMED', path: `versions[${version}].pins[${index}]`, message: `versions[n=${version}].pins[${index}]: a pin is { member, version (number or null), rigs[] }` });
      continue;
    }
    if (p.selection !== undefined && (p.selection !== 'explicit' || !isVersionNumber(p.version))) {
      refusals.push({ code: 'PIN_SELECTION_INVALID', path: `versions[${version}].pins[${index}]`, message: `versions[n=${version}].pins[${index}]: selection must be explicit with a positive integer rig version; restore the pin or record a new collection pin` });
      continue;
    }
    if (p.version !== null && !isVersionNumber(p.version)) {
      refusals.push({ code: 'PIN_MALFORMED', path: `versions[${version}].pins[${index}]`, message: `versions[n=${version}].pins[${index}]: a pin is { member, version (number or null), rigs[] }` });
      continue;
    }
    // A pin that cannot be compared is malformed, never a silent pass: every rig
    // carries a non-empty files[] and every file a role, path and sha256.
    const rigs: PinRig[] = [];
    let unreadable: string | null = p.rigs.length === 0 ? 'rigs[] is empty' : null;
    for (const [ri, r] of p.rigs.entries()) {
      if (!isObject(r) || !Array.isArray(r.files) || r.files.length === 0) {
        unreadable = `rigs[${ri}] has no files[] (each rig is { variant, files[{ role, path, sha256 }] })`;
        break;
      }
      const files: PinFile[] = [];
      for (let fi = 0; fi < r.files.length; fi++) {
        if (!Object.hasOwn(r.files, fi)) {
          unreadable = `rigs[${ri}].files[${fi}] is missing`;
          break;
        }
        const f = r.files[fi];
        const role = isObject(f) ? asString(f.role) : null;
        const path = isObject(f) ? asString(f.path) : null;
        const sha256 = isObject(f) ? asString(f.sha256) : null;
        if (!nonEmptySafe(role) || !nonEmptySafe(path) || sha256 === null || !SHA256.test(sha256)) {
          unreadable = `rigs[${ri}].files[${fi}] needs role, path and sha256`;
          break;
        }
        files.push({ role, path, sha256 });
      }
      if (unreadable !== null) break;
      const variant = r.variant === undefined ? 'default' : nonEmptySafe(r.variant) ? r.variant : null;
      if (variant === null) {
        unreadable = `rigs[${ri}].variant must be a non-empty string`;
        break;
      }
      rigs.push({ variant, files });
    }
    if (unreadable !== null) {
      refusals.push({ code: 'PIN_MALFORMED', path: `versions[${version}].pins[${index}]`, message: `versions[n=${version}].pins[${index}] (${member}): ${unreadable}; a pin that cannot be compared verifies nothing` });
      continue;
    }
    pins.push({ index, pin: { member, version: p.version, rigs, ...(p.selection === 'explicit' ? { selection: 'explicit' as const } : {}) } });
  }
  return pins;
}
