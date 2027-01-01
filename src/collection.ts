/**
 * `rig-create init --collection <dir>` and `rig-create init --member <collection dir> <name>`
 * (docs/COLLECTIONS.md § Layout).
 *
 * A collection is one git repository. Its members are ordinary project folders
 * under `members/<name>/` inside that repository, not repositories of their
 * own: the folder path is the membership record (COLLECTIONS.md § Members live
 * inside the collection), and a collection version pins member builds, so the
 * collection's history has to hold the member records it pins. A nested
 * repository would make the collection's git see a member as an opaque gitlink.
 *
 * For the same reason a member has no `package.json` of its own: the
 * collection pins the rig-c packages once, so every member is built with the
 * same versions and a cross bar measures one toolchain. `interview --check` in
 * a member reads the collection's install (src/parts-sections.ts).
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';

import { writeAgentGuide } from './agent-guide.ts';
import { collectionAnswer } from './check-interview.ts';
import { isObject } from './collection-binding-interview.ts';
import {
  assertAvailableMemberDirectory, readCollectionRegistrationSource, withCollectionMemberRegistration, writeNewMemberDirectory,
} from './collection-registration-io.ts';
import {
  describeCollectionInit, describeMemberInit, renderCollectionGuide, type CollectionInitResult, type MemberInitResult,
} from './collection-init-presentation.ts';
import { recordCreationTime } from './derived-plan.ts';
import {
  checkTarget,
  GITIGNORE,
  gitIdentityArgs,
  IGNORED_DIRS,
  run,
  TRACKED_EMPTY_DIRS,
  writePackageJson,
} from './init.ts';
import { refuse, USAGE_EXIT } from './refusal.ts';
import { canonicalProjectStage, CHOICE_ORDER_SPEC } from './stages.ts';
import { readTemplate, type Json, type JsonObject } from './templates.ts';
import { parseOwnerLanguage, withOwnerLanguage } from './owner-language.ts';

export {
  COLLECTION_GUIDE_TEMPLATE, describeCollectionInit, describeMemberInit, renderCollectionGuide,
  type CollectionInitResult, type MemberInitResult,
} from './collection-init-presentation.ts';

/** The collection's stages, in order (COLLECTIONS.md § Collection stages). */
export const COLLECTION_STAGES = [
  'parts',
  'reference',
  'members',
  'motion',
  'direction',
  'accepted',
] as const;

export const COLLECTION_STAGE_VALUES: readonly string[] = [...COLLECTION_STAGES, 'paused'];

/** Frozen root order for historical gates, signoff identities and deferrals. */
export const LEGACY_COLLECTION_STAGE_VALUES: readonly string[] = [
  'interview', 'plan-approved', 'reference', 'members', 'post-interview', 'post', 'direction-review', 'accepted', 'paused',
];

export function canonicalCollectionStage(stage: string): string | null {
  if (COLLECTION_STAGE_VALUES.includes(stage)) return stage;
  return LEGACY_COLLECTION_STAGE_VALUES.includes(stage) ? canonicalProjectStage(stage) ?? null : null;
}

/** A collection folder holds members/ besides a project's tracked folders. */
export const COLLECTION_TRACKED_EMPTY_DIRS = ['members', ...TRACKED_EMPTY_DIRS] as const;

/** A member name is one folder name: it becomes `members/<name>/` and the `from.collection` key nobody retypes. */
const MEMBER_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

function writeJson(file: string, value: JsonObject): void {
  writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`);
}

function commitPaths(dir: string, paths: string[], message: string): { commit: string; fallback: boolean } {
  const add = run(['git', 'add', '--', ...paths], dir);
  if (!add.ok) refuse('INIT_GIT_FAILED', `git add failed in ${dir}\n${add.out}`);
  const identity = gitIdentityArgs(dir);
  const commit = run(['git', ...identity.args, 'commit', '-q', '-m', message, '--', ...paths], dir);
  if (!commit.ok) refuse('INIT_GIT_FAILED', `git commit failed in ${dir}\n${commit.out}`);
  return { commit: run(['git', 'rev-parse', '--short', 'HEAD'], dir).out, fallback: identity.fallback };
}

/**
 * Creates a collection in `target`: collection.json and shared/conventions.json
 * from the templates (both named after the folder), members/, the project
 * folders a collection shares (inputs/references, evidence, and the ignored
 * derived, outputs, scratch), .gitignore, package.json pinning the rig-c
 * packages once for every member, the install (unless skipped), the agent
 * guide, and a first commit of exactly those files.
 */
export function initCollection(target: string, options: { install: boolean }): CollectionInitResult {
  const dir = resolve(target);
  checkTarget(dir);
  const name = basename(dir);
  mkdirSync(join(dir, 'shared'), { recursive: true });
  const written: string[] = [];

  const collection = readTemplate('collection.json');
  collection.name = name;
  writeJson(join(dir, 'collection.json'), collection);
  written.push('collection.json');
  const conventions = readTemplate('shared/conventions.json');
  conventions.collection = name;
  writeJson(join(dir, 'shared', 'conventions.json'), conventions);
  written.push('shared/conventions.json');
  writePackageJson(dir, name);
  written.push('package.json');
  writeFileSync(join(dir, '.gitignore'), GITIGNORE);
  written.push('.gitignore');
  for (const sub of COLLECTION_TRACKED_EMPTY_DIRS) {
    mkdirSync(join(dir, sub), { recursive: true });
    writeFileSync(join(dir, sub, '.gitkeep'), '');
    written.push(`${sub}/.gitkeep`);
  }
  for (const sub of IGNORED_DIRS) mkdirSync(join(dir, sub), { recursive: true });
  writeFileSync(join(dir, 'AGENTS.md'), renderCollectionGuide());
  writeFileSync(join(dir, 'CLAUDE.md'), ['@AGENTS.md', '', 'The agent guide for this collection is AGENTS.md, imported above. It is the only copy: change it there, not here.', ''].join('\n'));
  written.push('AGENTS.md', 'CLAUDE.md');

  let installError: string | null = null;
  if (options.install) {
    const install = run([process.execPath, 'install'], dir);
    if (install.ok) written.push('bun.lock');
    else installError = install.out;
  }
  const gitInit = run(['git', 'init', '-q'], dir);
  if (!gitInit.ok) refuse('INIT_GIT_FAILED', `git init failed in ${dir}\n${gitInit.out}`);
  const { commit, fallback } = commitPaths(dir, written, `Create collection ${name}`);
  return { dir, name, installed: options.install && installError === null, installError, committed: written, commit, fallbackIdentity: fallback };
}

/** Reads `<dir>/collection.json`, refusing by name when the folder is not a collection. */
export function readCollection(dir: string): JsonObject {
  return readCollectionRegistrationSource(dir).value;
}

/**
 * Where the member's answer starts: a reference to the collection's answer
 * when the collection gave one (anything but `null` or `"per-member"`), and
 * `null` — the member's own question — otherwise. The value is never copied.
 */
function startingAnswer(collection: JsonObject, collectionName: string, id: string, at: string): { answer: Json; inherited: boolean } {
  const answer = collectionAnswer(collection, id);
  if (answer === undefined || answer === null) return { answer: null, inherited: false };
  if (isObject(answer) && ('deferred' in answer || answer.value === 'per-member')) return { answer: null, inherited: false };
  return { answer: { basis: 'inherited', from: { collection: collectionName, question: id }, by: 'rig-create', at }, inherited: true };
}

/**
 * Creates `<collection>/members/<name>/` as an ordinary project (PROJECT.md §
 * Layout, without package.json and without a repository of its own), its
 * answers inherited from the collection where the collection answered, and
 * registers it in collection.json `members[]`. Commits exactly the files
 * written and collection.json in the collection's repository; refuses when
 * collection.json has uncommitted changes, so that commit never carries
 * someone else's edit.
 */
export function initMember(collectionArg: string, name: string, now: Date, ownerLanguage?: string): MemberInitResult {
  const collectionDir = resolve(collectionArg);
  if (!MEMBER_NAME_RE.test(name)) {
    refuse('INIT_MEMBER_NAME_INVALID', `member name ${JSON.stringify(name)} is not one folder name (letters, digits, '.', '_', '-'; not starting with '.', '_' or '-')`);
  }
  const source = readCollectionRegistrationSource(collectionDir);
  const collection = source.value;
  const collectionName = typeof collection.name === 'string' && collection.name !== '' ? collection.name : null;
  if (collectionName === null) refuse('INIT_COLLECTION_UNNAMED', `${join(collectionDir, 'collection.json')} has no name; an inherited answer names its collection`);
  const members = collection.members === undefined ? [] : collection.members;
  if (!Array.isArray(members)) refuse('INIT_NOT_A_COLLECTION', `${source.file}: restore members as a JSON array before registering '${name}'`);
  const dir = join(collectionDir, 'members', name);
  if (members.some((m) => isObject(m) && m.name === name)) {
    refuse('INIT_MEMBER_EXISTS', `collection '${collectionName}' already has a member '${name}' in members[]`);
  }
  assertAvailableMemberDirectory(collectionDir, collectionName, name);

  const at = now.toISOString();
  const template = readTemplate('project.json');
  const project = ownerLanguage === undefined ? template : withOwnerLanguage(template, parseOwnerLanguage(ownerLanguage));
  project.name = name;
  recordCreationTime(project, at);
  project.corrections_contract = { schema: 'rig-create/corrections@1', adopted_at: at };
  project.corrections = [];
  const inherited: string[] = [];
  const own: string[] = [];
  const interview = isObject(project.interview) ? project.interview : {};
  interview.order = { spec: CHOICE_ORDER_SPEC, adopted_at: at, choices_adopted_at: at };
  const post = isObject(interview.post) ? interview.post : {};
  const lists: [Json | undefined, 'answer' | 'guide'][] = [
    [interview.framing, 'answer'],
    [interview.waypoints, 'guide'],
    [post.items, 'guide'],
  ];
  for (const [list, field] of lists) {
    for (const item of Array.isArray(list) ? list : []) {
      if (!isObject(item) || typeof item.id !== 'string') continue;
      const start = startingAnswer(collection, collectionName, item.id, at);
      item[field] = start.answer;
      (start.inherited ? inherited : own).push(item.id);
    }
  }

  return withCollectionMemberRegistration(source, ({ assertUnchanged, publish }) => {
    const inGit = run(['git', 'rev-parse', '--is-inside-work-tree'], collectionDir).ok;
    if (inGit) {
      const status = run(['git', 'status', '--porcelain', '--untracked-files=all', '--', 'collection.json'], collectionDir);
      if (!status.ok || status.out !== '') {
        refuse('INIT_COLLECTION_DIRTY', `${source.file} has uncommitted changes; commit them first, so registering '${name}' commits only that`);
      }
    }

    assertUnchanged();
    const rel = (path: string): string => `members/${name}/${path}`;
    const written = writeNewMemberDirectory(collectionDir, collectionName, name, memberDir => {
      const paths = ['project.json', '.gitignore'];
      writeJson(join(memberDir, 'project.json'), project);
      writeFileSync(join(memberDir, '.gitignore'), GITIGNORE);
      for (const sub of TRACKED_EMPTY_DIRS) {
        mkdirSync(join(memberDir, sub), { recursive: true });
        writeFileSync(join(memberDir, sub, '.gitkeep'), '');
        paths.push(`${sub}/.gitkeep`);
      }
      for (const sub of IGNORED_DIRS) mkdirSync(join(memberDir, sub), { recursive: true });
      // The member's guide links the installed docs in the collection's node_modules, two folders up.
      paths.push(...writeAgentGuide(memberDir, { member: true }));
      collection.members = [...members, { name, project: rel('project.json'), input: null, note: null }];
      publish();
      return [...paths.map(rel), 'collection.json'];
    });

    const made = inGit ? commitPaths(collectionDir, written, `Add member ${name} to collection ${collectionName}`) : null;
    return {
      collectionDir, collection: collectionName, dir, name, inherited, own, committed: written,
      commit: made?.commit ?? null, fallbackIdentity: made?.fallback ?? false,
    };
  });
}

/**
 * `init --collection <dir> [--no-install]` and `init --member <collection dir> <name>`.
 * The member is named, not pathed: the command derives `members/<name>/`, so a
 * member cannot be made outside `members/`, and "not a collection" is refused
 * on the folder the user named, before anything is written.
 */
export function collectionInitCommand(args: string[], now: number): { stdout: string; installError: string | null; dir: string } {
  let collection = false;
  let member = false;
  let install = true;
  let ownerLanguage: string | undefined;
  const positional: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (arg === '--collection') collection = true;
    else if (arg === '--member') member = true;
    else if (arg === '--no-install') install = false;
    else if (arg === '--owner-language') {
      if (ownerLanguage !== undefined) refuse('OWNER_LANGUAGE_USAGE', 'project.json.owner.language: pass --owner-language once', USAGE_EXIT);
      ownerLanguage = parseOwnerLanguage(args[++i]);
    }
    else if (arg.startsWith('-')) refuse('UNKNOWN_OPTION', `init does not take ${arg}`, USAGE_EXIT);
    else positional.push(arg);
  }
  if (collection && member) refuse('INIT_TOO_MANY_ARGUMENTS', 'init takes --collection or --member, not both', USAGE_EXIT);
  if (collection) {
    if (ownerLanguage !== undefined) refuse('OWNER_LANGUAGE_USAGE', 'project.json.owner.language: declare --owner-language on each member project', USAGE_EXIT);
    if (positional.length !== 1 || positional[0] === '') refuse('INIT_DIR_MISSING', 'init --collection takes one folder: rig-create init --collection <dir>', USAGE_EXIT);
    const result = initCollection(positional[0] as string, { install });
    return { stdout: describeCollectionInit(result), installError: result.installError, dir: result.dir };
  }
  if (!install) refuse('UNKNOWN_OPTION', 'init --member does not take --no-install: a member installs nothing (the collection pins the packages)', USAGE_EXIT);
  if (positional.length !== 2 || positional[0] === '') refuse('INIT_DIR_MISSING', 'init --member takes the collection folder and a member name: rig-create init --member <collection dir> <name>', USAGE_EXIT);
  const result = initMember(positional[0] as string, positional[1] as string, new Date(now), ownerLanguage);
  return { stdout: describeMemberInit(result), installError: null, dir: result.dir };
}
