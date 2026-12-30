import { randomUUID } from 'node:crypto';
import { existsSync, lstatSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { COLLECTION_SCHEMA, type Finding } from './check.ts';
import { isCurrentProject, sha256 } from './current.ts';
import { tryJobDirectoryLock } from './job-outbox.ts';
import { refuse } from './refusal.ts';
import type { Json, JsonObject } from './templates.ts';
import { type PinRig, type Pin, isObject, asArray, latestRigVersion, buildFiles, current, readMembers, type CollectionGit, openCollectionGit, parseRecord, readCurrentMemberBytes, captureCurrentPin } from './pins-check-members.ts';

export interface PinResult {
  version: number;
  pins: Pin[];
  outputs: { path: string; sha256: string; bytes: number }[];
}

function listFiles(root: string): string[] {
  if (!existsSync(root)) return [];
  const out: string[] = [];
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    const full = join(root, entry.name);
    if (entry.isDirectory()) out.push(...listFiles(full));
    else if (entry.isFile()) out.push(full);
  }
  return out.sort();
}

/**
 * Builds pins from each member's committed current rig or latest numbered rig.
 * Refuses by member name — all of them, not the first — a member with
 * no project record, no rig version, no rig file, or a file on disk that no
 * longer hashes to the version that lists it (rebuilt in place: record a new
 * member version first, so the pin names a build that exists).
 */
export function buildPins(dir: string, collection: JsonObject): { pins: Pin[]; refusals: Finding[] } {
  const refusals: Finding[] = [];
  const members = readMembers(dir, collection, refusals);
  if (members.length === 0 && refusals.length === 0) {
    refusals.push({ code: 'PIN_NO_MEMBERS', path: 'members', message: 'collection.json members[] is empty; there is nothing to pin' });
  }
  const pins: Pin[] = [];
  let git: CollectionGit | undefined;
  let head: string | undefined;
  for (const m of members) {
    if (m.project === null) {
      refusals.push({ code: 'MEMBER_PROJECT_MISSING', path: m.path, message: `${m.path}: ${m.why}` });
      continue;
    }
    if (isCurrentProject(m.project)) {
      if (git === undefined) {
        git = openCollectionGit(dir);
        head = git?.(['rev-parse', '--verify', '--quiet', 'HEAD^{commit}'])?.toString('utf8').trim();
      }
      const pin = captureCurrentPin(dir, m, git, head);
      if ('code' in pin) refusals.push(pin);
      else pins.push(pin);
      continue;
    }
    const version = latestRigVersion(m.project);
    if (version === null) {
      refusals.push({ code: 'PIN_NO_BUILD', path: m.path, message: `${m.path}: has no rig version in versions[]; build and record one before pinning` });
      continue;
    }
    const n = version.n as number;
    const files = buildFiles(m.dir, version);
    if (!files.some((f) => f.role !== 'config')) {
      refusals.push({ code: 'PIN_NO_BUILD', path: m.path, message: `${m.path}: version ${n} lists no model or atlas output` });
      continue;
    }
    let ok = true;
    for (const f of files) {
      if (current(f) === null) {
        refusals.push({ code: 'PIN_NO_BUILD', path: m.path, message: `${m.path}: ${f.role} ${f.path} has no sha256 in version ${n} and is not on disk` });
        ok = false;
      } else if (f.on_disk !== null && f.recorded !== null && f.on_disk !== f.recorded) {
        refusals.push({
          code: 'PIN_SOURCE_DRIFT',
          path: m.path,
          message: `${m.path}: ${f.role} ${f.path} on disk does not hash to version ${n}'s record; it was rebuilt in place — record a new member version, then pin`,
        });
        ok = false;
      }
    }
    if (!ok) continue;
    const rigs: PinRig[] = [];
    for (const f of files) {
      let rig = rigs.find((r) => r.variant === f.variant);
      if (rig === undefined) {
        rig = { variant: f.variant, files: [] };
        rigs.push(rig);
      }
      rig.files.push({ role: f.role, path: f.path, sha256: current(f) as string });
    }
    pins.push({ member: m.name, version: n, rigs });
  }
  const currentNames = new Set(pins.filter(pin => 'kind' in pin).map(pin => pin.member));
  for (const name of currentNames) {
    if (members.filter(member => member.name === name).length < 2) continue;
    const path = `members[${name}]`;
    refusals.push({ code: 'PIN_MALFORMED', path, message: `${path}: duplicate registrations for a current-rig member. Keep one registration and rerun collection pin.` });
  }
  return { pins, refusals };
}

function collectionOutputs(dir: string, n: number): PinResult['outputs'] {
  return listFiles(join(dir, 'outputs', `v${n}`)).map(file => {
    const bytes = readFileSync(file);
    return { path: relative(dir, file).split('\\').join('/'), sha256: sha256(bytes), bytes: bytes.length };
  });
}

function pinSourceDrift(path: string, problem: string): Finding {
  return { code: 'PIN_SOURCE_DRIFT', path, message: `${path}: ${problem}. Reread the collection and retry pinning against stable member records and outputs.` };
}

/** Writes a new `versions[]` entry with pins and the hashed `outputs/v<N>/` files. */
export function pinCollection(dirArg: string, changed: string | null, now: Date): { result: PinResult | null; refusals: Finding[]; dir: string } {
  const dir = resolve(dirArg);
  const file = join(dir, 'collection.json');
  if (!existsSync(file)) refuse('COLLECTION_JSON_MISSING', `${file} does not exist; run in a collection folder or name one`);
  let original: Buffer;
  let collection: JsonObject | undefined;
  try {
    original = readFileSync(file);
    collection = parseRecord(original);
  } catch (error) { return refuse('COLLECTION_JSON_INVALID', `${file}: ${error instanceof Error ? error.message : String(error)}`); }
  if (collection === undefined) refuse('COLLECTION_JSON_INVALID', `${file}: not a JSON object`);
  if (collection.schema !== COLLECTION_SCHEMA) refuse('SCHEMA_UNKNOWN', `${file}: schema is ${JSON.stringify(collection.schema ?? null)}; this reads ${COLLECTION_SCHEMA}`);
  const { pins, refusals } = buildPins(dir, collection);
  if (refusals.length > 0) return { result: null, refusals, dir };
  const versions = asArray(collection.versions);
  const n = versions.reduce<number>((max, v) => (isObject(v) && typeof v.n === 'number' && v.n > max ? v.n : max), 0) + 1;
  const currentPins = pins.filter(pin => 'kind' in pin);
  const outputPath = `outputs/v${n}`;
  let outputs: PinResult['outputs'];
  try { outputs = collectionOutputs(dir, n); }
  catch (error) {
    if (currentPins.length === 0) throw error;
    return { result: null, refusals: [pinSourceDrift(outputPath, 'the collection outputs could not be read while pinning')], dir };
  }
  const entry: JsonObject = {
    n,
    at: now.toISOString(),
    pins: pins as unknown as Json,
    composition_inputs: [],
    outputs,
    evidence: [],
    verdicts: [],
    changed,
    answers_feedback: [],
  };
  collection.versions = [...versions, entry];
  const release = tryJobDirectoryLock(`${file}.pin.lock`);
  if (!release) return { result: null, refusals: [pinSourceDrift('collection.json', 'another collection pin writer is active')], dir };
  try {
    for (const pin of currentPins) {
      const live = readCurrentMemberBytes(dir, { name: pin.member, registeredPath: pin.record.path });
      if ('problem' in live || sha256(live.bytes) !== pin.record.sha256) {
        refusals.push(pinSourceDrift(`members[${pin.member}]`, `${pin.record.path} changed while pinning`));
      }
    }
    if (currentPins.length > 0) {
      let unchanged = false;
      try { unchanged = isDeepStrictEqual(collectionOutputs(dir, n), outputs); } catch { /* Refuse below. */ }
      if (!unchanged) refusals.push(pinSourceDrift(outputPath, 'the collection outputs changed while pinning'));
    }
    let recordUnchanged = false;
    try {
      recordUnchanged = (currentPins.length === 0 || lstatSync(file).isFile()) && readFileSync(file).equals(original);
    } catch { /* Refuse below. */ }
    if (!recordUnchanged) refusals.push(pinSourceDrift('collection.json', 'the collection record changed or is no longer a regular file'));
    if (refusals.length > 0) return { result: null, refusals, dir };
    const bytes = `${JSON.stringify(collection, null, 2)}\n`;
    if (currentPins.length === 0) {
      writeFileSync(file, bytes);
    } else {
      const temp = `${file}.${randomUUID()}.tmp`;
      try {
        writeFileSync(temp, bytes, { flag: 'wx', mode: statSync(file).mode & 0o777 });
        renameSync(temp, file);
      } finally { rmSync(temp, { force: true }); }
    }
  } finally { release(); }
  return { result: { version: n, pins, outputs }, refusals: [], dir };
}
