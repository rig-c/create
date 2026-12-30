import { createHash } from 'node:crypto';
import { existsSync, lstatSync, readFileSync, statSync } from 'node:fs';
import { extname, join, resolve } from 'node:path';
import { PROJECT_SCHEMA, readJsonObject, type Finding } from './check.ts';
import { currentShapeFindings, sha256 } from './current.ts';
import { gitSpawnError, spawnGitSync } from './git-spawn.ts';
import type { Json, JsonObject } from './templates.ts';

export interface PinFile {
  role: string;
  path: string;
  sha256: string;
}
export interface PinRig {
  variant: string;
  files: PinFile[];
}
export interface NumberedPin {
  member: string;
  version: number | null;
  rigs: PinRig[];
  note?: string;
  selection?: 'explicit';
}

interface CurrentRigPin {
  member: string;
  kind: 'current-rig';
  record: { path: string; sha256: string; commit: string };
  rig: { files_sha256: string };
}

export type Pin = NumberedPin | CurrentRigPin;

/** A rig file of a member build, as the member records it and as it is on disk now. */
interface BuildFile {
  variant: string;
  role: string;
  path: string;
  recorded: string | null;
  on_disk: string | null;
}

export interface CollectionReport {
  readonly kind: 'collection';
  readonly ok: boolean;
  readonly collection_dir: string;
  readonly stage: string | null;
  readonly effective_stage: string | null;
  readonly members: string[];
  /** The collection version whose pins were checked: the latest one with outputs. */
  readonly pins_checked: number | null;
  readonly refusals: Finding[];
  readonly warnings: Finding[];
}

export const DEFAULT_VARIANT = 'default';
const MODEL_EXT = new Set(['.json', '.skel']);
const ATLAS_EXT = new Set(['.atlas', '.png', '.webp', '.jpg', '.jpeg', '.ktx2']);
export const SHA256 = /^[a-f0-9]{64}$/;
export const GIT_OID = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;

export function isObject(v: Json | undefined): v is JsonObject {
  return v !== null && v !== undefined && typeof v === 'object' && !Array.isArray(v);
}
export function asArray(v: Json | undefined): Json[] {
  return Array.isArray(v) ? v : [];
}
export function asString(v: Json | undefined): string | null {
  return typeof v === 'string' ? v : null;
}

export function sha256File(file: string): string {
  return createHash('sha256').update(readFileSync(file)).digest('hex');
}

export function hashIfPresent(dir: string, path: string): string | null {
  const file = join(dir, path);
  return existsSync(file) && statSync(file).isFile() ? sha256File(file) : null;
}

/**
 * The role of an output: its own `role` field when it carries one, else by
 * extension — `.json`/`.skel` is the model, `.atlas` and page images are the
 * atlas. Anything else (a take, a contact sheet) is not a rig file and is not
 * pinned unless it says it is.
 */
export function outputRole(output: JsonObject): string | null {
  const role = asString(output.role);
  if (role !== null) return role;
  const path = asString(output.path);
  if (path === null) return null;
  const ext = extname(path).toLowerCase();
  if (MODEL_EXT.has(ext)) return 'model';
  if (ATLAS_EXT.has(ext)) return 'atlas';
  return null;
}

/** A member's latest rig version (`kind: "rig"`, or no kind), by `n`. */
export function latestRigVersion(project: JsonObject): JsonObject | null {
  let best: JsonObject | null = null;
  for (const v of asArray(project.versions)) {
    if (!isObject(v) || typeof v.n !== 'number') continue;
    if (v.kind !== undefined && v.kind !== 'rig') continue;
    if (best === null || (v.n as number) > (best.n as number)) best = v;
  }
  return best;
}

/** The rig files a member version lists: its model and atlas outputs, and the config it was built from, for every variant. */
export function buildFiles(memberDir: string, version: JsonObject): BuildFile[] {
  const files: BuildFile[] = [];
  for (const o of asArray(version.outputs)) {
    if (!isObject(o)) continue;
    const role = outputRole(o);
    const path = asString(o.path);
    if (role === null || path === null) continue;
    files.push({ variant: asString(o.variant) ?? DEFAULT_VARIANT, role, path, recorded: asString(o.sha256), on_disk: hashIfPresent(memberDir, path) });
  }
  const provenance = isObject(version.provenance) ? version.provenance : {};
  const config = isObject(provenance.config) ? provenance.config : null;
  const configPath = config === null ? null : asString(config.path);
  if (config !== null && configPath !== null) {
    const variants = [...new Set(files.map((f) => f.variant))];
    for (const variant of variants.length > 0 ? variants : [DEFAULT_VARIANT]) {
      files.push({ variant, role: 'config', path: configPath, recorded: asString(config.sha256), on_disk: hashIfPresent(memberDir, configPath) });
    }
  }
  return files;
}

export const current = (f: BuildFile): string | null => f.on_disk ?? f.recorded;
export const fileKey = (variant: string, role: string, path: string): string => `${variant}\u0000${role}\u0000${path}`;

export interface Member {
  name: string;
  dir: string;
  project: JsonObject | null;
  path: string;
  why: string | null;
  registeredPath: string | null;
}

export function readMembers(dir: string, collection: JsonObject, refusals: Finding[], currentMembers?: ReadonlySet<string>): Member[] {
  const out: Member[] = [];
  asArray(collection.members).forEach((m, index) => {
    const name = isObject(m) ? asString(m.name) : null;
    if (!isObject(m) || name === null) {
      refusals.push({ code: 'MEMBER_MALFORMED', path: `members[${index}]`, message: `members[${index}]: a member is an object with a string name` });
      return;
    }
    const registeredPath = asString(m.project);
    const projectRel = registeredPath ?? `members/${name}/project.json`;
    const file = resolve(dir, projectRel);
    const memberDir = resolve(file, '..');
    const path = `members[${name}]`;
    const member = { name, dir: memberDir, path, registeredPath };
    if (currentMembers?.has(name) && liveCurrentMemberProblem(dir, member)) {
      // A live path that leaves the collection cannot supply a live digest.
      // A current pin is still resolved independently from its committed tree.
      out.push({ ...member, project: null, why: null });
      return;
    }
    if (!existsSync(file)) {
      out.push({ ...member, project: null, why: `${projectRel} does not exist` });
      return;
    }
    const read = readJsonObject(file);
    out.push(read.ok ? { ...member, project: read.value, why: null } : { ...member, project: null, why: `${projectRel}: ${read.error}` });
  });
  return out;
}

type MemberLocation = Pick<Member, 'name' | 'registeredPath'>;

function registeredCurrentPath(member: MemberLocation): string | undefined {
  const name = member.name;
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(name)) return undefined;
  const expected = `members/${name}/project.json`;
  return member.registeredPath === expected ? expected : undefined;
}

/** Follow only ordinary directories in the collection work tree when reading a live current rig. */
function liveCurrentMemberProblem(dir: string, member: MemberLocation): string | undefined {
  const path = registeredCurrentPath(member);
  if (path === undefined) return 'the registration must name the literal members/<name>/project.json path';
  try {
    let parent = dir;
    const components = path.split('/');
    for (const [index, component] of components.entries()) {
      const file = join(parent, component);
      const stat = lstatSync(file, { throwIfNoEntry: false });
      if (stat === undefined) return undefined; // The normal missing-record check handles this.
      if (index === components.length - 1 ? !stat.isFile() : !stat.isDirectory()) return `${path} uses a link or non-regular entry`;
      if (index < components.length - 1 && lstatSync(join(file, '.git'), { throwIfNoEntry: false })) return `${path} is inside a nested repository`;
      parent = file;
    }
  } catch {
    return `${path} cannot be inspected inside the collection work tree`;
  }
}

export type CollectionGit = ((args: string[]) => Buffer | undefined) & { spawnError?: string };

export function openCollectionGit(dir: string): CollectionGit | undefined {
  const env: NodeJS.ProcessEnv = { ...process.env, GIT_NO_LAZY_FETCH: '1', GIT_ALLOW_PROTOCOL: '', GIT_OPTIONAL_LOCKS: '0' };
  // Resolve the repository at the collection root even when invoked from another Git command.
  delete env.GIT_DIR;
  delete env.GIT_WORK_TREE;
  delete env.GIT_COMMON_DIR;
  delete env.GIT_OBJECT_DIRECTORY;
  delete env.GIT_ALTERNATE_OBJECT_DIRECTORIES;
  const git: CollectionGit = (args) => {
    try {
      const result = spawnGitSync(args, { cwd: dir, env, replaceObjects: false, stdio: ['ignore', 'pipe', 'pipe'] });
      const err = gitSpawnError(result);
      if (err) {
        git.spawnError = err;
        return undefined;
      }
      return result.status === 0 ? result.stdout : undefined;
    } catch (error) {
      git.spawnError = error instanceof Error ? error.message : String(error);
      return undefined;
    }
  };
  const prefix = git(['rev-parse', '--show-prefix']);
  if (git.spawnError) return git;
  return prefix?.toString('utf8').replace(/\r?\n$/, '') === '' ? git : undefined;
}

export function parseRecord(bytes: Buffer): JsonObject | undefined {
  const parsed: Json = JSON.parse(bytes.toString('utf8'));
  return isObject(parsed) ? parsed : undefined;
}

export function currentRig(project: JsonObject | null): JsonObject | undefined {
  const node = project && isObject(project.current) ? project.current.rig : undefined;
  return isObject(node) ? node : undefined;
}

/** Resolve a pin against the committed tree. The working record is only a constraint when writing a new pin. */
export function currentPinProblem(member: MemberLocation, pin: CurrentRigPin, git: CollectionGit | undefined, working?: Buffer): string | undefined {
  const { path, commit } = pin.record;
  if (registeredCurrentPath(member) !== path) return `record.path ${JSON.stringify(path)} does not match the literal registered member path`;
  if (git === undefined) return 'the collection root is not a readable Git work tree';
  if (git.spawnError) return `Git failed while reading collection history (${git.spawnError})`;
  const resolved = git(['rev-parse', '--verify', '--quiet', `${commit}^{commit}`])?.toString('utf8').trim();
  if (git.spawnError) return `Git failed while reading collection history (${git.spawnError})`;
  if (resolved !== commit) return `commit ${commit} cannot be resolved as the named commit object`;
  const tree = git(['ls-tree', '--full-tree', '-z', commit, '--', path])?.toString('utf8');
  if (git.spawnError) return `Git failed while reading collection history (${git.spawnError})`;
  const entry = /^(?:100644|100755) blob ([a-f0-9]+)\t([^\0]+)\0$/.exec(tree ?? '');
  if (!entry || entry[2] !== path) return `commit ${commit} does not contain a regular tracked blob at ${path}`;
  const blob = git(['cat-file', 'blob', entry[1]!]);
  if (git.spawnError) return `Git failed while reading collection history (${git.spawnError})`;
  if (blob === undefined) return `commit ${commit} has an unreadable blob at ${path}`;
  if (working !== undefined && !blob.equals(working)) return `commit ${commit} does not contain the exact working bytes of ${path}`;
  if (sha256(blob) !== pin.record.sha256) return `the committed ${path} differs from record.sha256`;
  let project: JsonObject | undefined;
  try { project = parseRecord(blob); } catch { return `the committed ${path} is invalid JSON`; }
  if (project?.schema !== PROJECT_SCHEMA) return `the committed ${path} must be a ${PROJECT_SCHEMA} record`;
  const rig = currentRig(project);
  const shape = currentShapeFindings('rig', rig, project)[0];
  if (shape !== undefined) return `the committed ${path} has an invalid ${shape.path}`;
  if (rig?.files_sha256 !== pin.rig.files_sha256) return `the committed ${path} current.rig.files_sha256 differs from the pin`;
}

export function unverifiedCurrentPin(path: string, member: string, problem: string): Finding {
  return { code: 'PIN_MEMBER_COMMIT_UNVERIFIED', path, message: `${path} (${member}): ${problem}. Restore the exact member record and collection Git history, or commit the live rig record and run collection pin for a new output.` };
}

export function readCurrentMemberBytes(dir: string, member: MemberLocation): { bytes: Buffer } | { problem: string } {
  const problem = liveCurrentMemberProblem(dir, member);
  if (problem !== undefined) return { problem };
  const path = member.registeredPath!;
  try { return { bytes: readFileSync(join(dir, path)) }; }
  catch { return { problem: `${path} cannot be read in the collection work tree` }; }
}

export function captureCurrentPin(dir: string, member: Member, git: CollectionGit | undefined, head: string | undefined): CurrentRigPin | Finding {
  const working = readCurrentMemberBytes(dir, member);
  if ('problem' in working) return unverifiedCurrentPin(member.path, member.name, working.problem);
  let project: JsonObject | undefined;
  try { project = parseRecord(working.bytes); } catch { /* The rig is unreadable. */ }
  const rig = currentRig(project ?? null);
  const shape = currentShapeFindings('rig', rig, project)[0];
  if (shape !== undefined) {
    return { code: 'PIN_NO_BUILD', path: member.path, message: `${member.path}: no valid recorded rig (${shape.path}). Build and run rig-create record rig before pinning.` };
  }
  if (git?.spawnError) return unverifiedCurrentPin(member.path, member.name, `Git failed while reading collection history (${git.spawnError})`);
  if (head === undefined || !GIT_OID.test(head)) return unverifiedCurrentPin(member.path, member.name, 'the collection HEAD is not a readable commit');
  const pin: CurrentRigPin = {
    member: member.name, kind: 'current-rig',
    record: { path: member.registeredPath!, sha256: sha256(working.bytes), commit: head },
    rig: { files_sha256: String(rig?.files_sha256) },
  };
  const problem = currentPinProblem(member, pin, git, working.bytes);
  return problem === undefined ? pin : unverifiedCurrentPin(member.path, member.name, problem);
}

// ------------------------------------------------------------------- pinning
