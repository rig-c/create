import { mkdirSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';

import { AGENT_REFERENCE, CLAUDE_MD, expectedAgentGuideFiles } from './agent-guide.ts';
import { CURRENT_EXAMPLE_GENERATOR, GENERATOR_PROVENANCE_SPEC, hasValidGeneratorProvenance } from './generator-provenance.ts';
import { commandSpawnError, spawnCommandSync } from './git-spawn.ts';
import { CREATE_PACKAGE, initDependencies } from './pins.ts';
import { artworkFor, sameArtworkFor, type PaintingOption, type SameArtworkOptions } from './init-artwork.ts';
import { prepareInitDestination } from './init-destination.ts';
import { refuse, USAGE_EXIT } from './refusal.ts';
import { CHOICE_ORDER_SPEC } from './stages.ts';
import { readTemplate, type JsonObject } from './templates.ts';
import { JOB_BINDING_FILE, JOB_OUTBOX_DIRECTORY } from './job-outbox.ts';
import { parseOwnerLanguage, withOwnerLanguage } from './owner-language.ts';
import { paintingRegistrationNotice } from './painting-opacity.ts';
import { OUTPUTS_IGNORE } from './writer-commit-paths.ts';
import { recordCreationTime } from './derived-plan.ts';
import { shellWord } from './shell-word.ts';

export { sameArtworkFor, type PaintingOption, type SameArtworkOptions };
export { checkTarget } from './init-destination.ts';

export const INTERVIEW_DOC_URL = 'https://github.com/rig-c/create/blob/main/docs/INTERVIEW.md';

/** Folders kept in git while empty (docs/PROJECT.md: tracked). Kept by a .gitkeep. */
export const TRACKED_EMPTY_DIRS = ['inputs/references', 'evidence'] as const;
/** Folders git ignores (docs/PROJECT.md: not tracked). Created empty. */
export const IGNORED_DIRS = ['derived', 'outputs', 'scratch'] as const;

export const GITIGNORE = ['/derived/', ...OUTPUTS_IGNORE, '/scratch/', 'node_modules/', `/${JOB_BINDING_FILE}`, `/${JOB_OUTBOX_DIRECTORY}/`, ''].join('\n');

/** Used for a commit only, when git has no identity configured in the repository. */
export const FALLBACK_IDENTITY = { name: 'rig-create', email: 'rig-create@localhost' } as const;

export interface InitOptions {
  install: boolean;
  ownerLanguage?: string;
  /** The instant the record's adoption dates carry (ms since the epoch). */
  now: number;
  /** The painting the project is for, registered as its first input; with it init refuses a second project for the same artwork. */
  painting?: PaintingOption;
  /** Internal generator identity to bind to the painting registered by init. */
  generatorProvenance?: typeof CURRENT_EXAMPLE_GENERATOR;
}

export interface InitResult {
  dir: string;
  name: string;
  installed: boolean;
  /** Why `bun install` failed, when it did; the project is still created and committed without bun.lock. */
  installError: string | null;
  committed: string[];
  commit: string;
  fallbackIdentity: boolean;
  paintingWarning?: string;
}

/** A package name npm accepts, from a folder name. */
export function packageNameFor(folder: string): string {
  const name = folder
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^[._-]+/, '')
    .slice(0, 214);
  return name === '' ? 'rig-project' : name;
}

export function run(cmd: string[], cwd: string): { ok: boolean; out: string } {
  const proc = spawnCommandSync(cmd, { cwd });
  const out = `${proc.stdout.toString()}${proc.stderr.toString()}`.trim() || commandSpawnError(proc) || '';
  return { ok: proc.exitCode === 0, out };
}

/** The record init writes, and restart starts from: the template with its contracts adopted at `now`. */
export function freshProjectRecord(name: string, now: number): JsonObject {
  const record = readTemplate('project.json');
  record.name = name;
  const at = new Date(now).toISOString();
  recordCreationTime(record, at);
  record.corrections_contract = { schema: 'rig-create/corrections@1', adopted_at: at };
  record.corrections = [];
  const interview = record.interview as JsonObject;
  interview.order = { spec: CHOICE_ORDER_SPEC, adopted_at: at, choices_adopted_at: at };
  return record;
}

function pinnedPackageJson(name: string): string {
  const pkg = {
    name: packageNameFor(name),
    private: true,
    type: 'module',
    dependencies: initDependencies(),
  };
  return `${JSON.stringify(pkg, null, 2)}\n`;
}

export function writePackageJson(dir: string, name: string): void {
  writeFileSync(join(dir, 'package.json'), pinnedPackageJson(name));
}

export function gitIdentityArgs(dir: string): { args: string[]; fallback: boolean } {
  const name = run(['git', '--no-optional-locks', 'config', 'user.name'], dir);
  const email = run(['git', '--no-optional-locks', 'config', 'user.email'], dir);
  const args: string[] = [];
  if (!name.ok || name.out.length === 0) args.push('-c', `user.name=${FALLBACK_IDENTITY.name}`);
  if (!email.ok || email.out.length === 0) args.push('-c', `user.email=${FALLBACK_IDENTITY.email}`);
  return { args, fallback: args.length > 0 };
}

export function hasGitIdentity(dir: string): boolean {
  return !gitIdentityArgs(dir).fallback;
}

/**
 * Creates a project in `target`: the layout of docs/PROJECT.md, project.json
 * from the template, .gitignore, a package.json pinning the rig-c packages,
 * the install (unless skipped), the agent guide, and a first commit holding
 * exactly the files written here. Refuses before writing anything if the
 * target exists and is not an empty directory.
 */
export function initProject(target: string, options: InitOptions): InitResult {
  const dir = resolve(target);
  const prepareDestination = prepareInitDestination(dir);
  const name = basename(dir);
  const artwork = options.painting === undefined ? null : artworkFor(dir, options.painting, options.now);
  const paintingWarning = artwork ? paintingRegistrationNotice(dir, artwork.path, artwork.bytes, options.now) : undefined;
  const fresh = freshProjectRecord(name, options.now);
  const record = options.ownerLanguage === undefined ? fresh : withOwnerLanguage(fresh, parseOwnerLanguage(options.ownerLanguage));

  if (artwork !== null) {
    record.inputs = [artwork.entry];
    record.painting = artwork.path;
    if (artwork.same !== null) record.same_artwork = artwork.same;
  }
  if (options.generatorProvenance !== undefined) {
    if (artwork !== null) {
      record.generator_provenance = {
        spec: GENERATOR_PROVENANCE_SPEC,
        generator: options.generatorProvenance,
        painting_sha256: artwork.entry.sha256,
      };
    }
    if (!hasValidGeneratorProvenance(record)) {
      refuse('INIT_GENERATOR_PROVENANCE_INVALID', `generator_provenance: supply the ${CURRENT_EXAMPLE_GENERATOR} generator and a painting to register with init`, USAGE_EXIT);
    }
  }

  const recordBytes = `${JSON.stringify(record, null, 2)}\n`;
  const packageBytes = pinnedPackageJson(name);
  const guide = expectedAgentGuideFiles();
  const shouldInstall = options.install;

  const destination = prepareDestination();
  const write = (path: string, bytes: string | Buffer): void => {
    writeFileSync(join(destination, path), bytes, { flag: 'wx' });
  };
  // Claim the record before creating any other entries in an existing empty directory.
  write('project.json', recordBytes);
  const written: string[] = [];
  mkdirSync(join(destination, 'inputs'));
  if (artwork !== null) {
    write(artwork.path, artwork.bytes);
    written.push(artwork.path);
  }
  written.push('project.json');
  write('package.json', packageBytes);
  written.push('package.json');
  write('.gitignore', GITIGNORE);
  written.push('.gitignore');

  for (const sub of TRACKED_EMPTY_DIRS) {
    mkdirSync(join(destination, sub));
    write(`${sub}/.gitkeep`, '');
    written.push(`${sub}/.gitkeep`);
  }
  for (const sub of IGNORED_DIRS) mkdirSync(join(destination, sub));

  for (const [path, bytes] of guide) write(path, bytes);
  write('CLAUDE.md', CLAUDE_MD);
  written.push('AGENTS.md', 'CLAUDE.md', AGENT_REFERENCE);

  // An install failure does not stop init: the project and its first commit
  // are still made (without bun.lock), so the recovery is to run `bun install`
  // in the project and commit bun.lock — never to delete it and start again.
  let installError: string | null = null;
  if (shouldInstall) {
    const install = run([process.execPath, 'install'], destination);
    if (install.ok) written.push('bun.lock');
    else installError = install.out;
  }

  const gitInit = run(['git', 'init', '-q'], destination);
  if (!gitInit.ok) refuse('INIT_GIT_FAILED', `git init failed in ${dir}\n${gitInit.out}`);

  const add = run(['git', 'add', '--', ...written], destination);
  if (!add.ok) refuse('INIT_GIT_FAILED', `git add failed in ${dir}\n${add.out}`);

  const identity = gitIdentityArgs(destination);
  const commit = run(['git', ...identity.args, 'commit', '-q', '-m', `Create project ${name}`], destination);
  if (!commit.ok) refuse('INIT_GIT_FAILED', `git commit failed in ${dir}\n${commit.out}`);

  const head = run(['git', 'rev-parse', '--short', 'HEAD'], destination);
  return {
    dir,
    name,
    installed: shouldInstall && installError === null,
    installError,
    committed: written,
    commit: head.out,
    fallbackIdentity: identity.fallback,
    ...(paintingWarning === undefined ? {} : { paintingWarning }),
  };
}

/** What init prints on success. */
export function describeInit(result: InitResult): string {
  const pins = Object.entries(initDependencies())
    .map(([pkg, version]) => `${pkg} ${version}`)
    .join(', ');
  const lines = [
    `Created project ${result.name} at ${result.dir}`,
    result.installed
      ? `  installed ${pins} (bun.lock written)`
      : result.installError === null
        ? `  pinned ${pins}; install skipped (--no-install)`
        : `  pinned ${pins}; bun install FAILED, so bun.lock is not in the first commit`,
    `  first commit ${result.commit}: ${result.committed.join(', ')}`,
  ];
  if (result.fallbackIdentity) {
    lines.push(
      `  no git identity is configured; the first commit is authored as "${FALLBACK_IDENTITY.name} <${FALLBACK_IDENTITY.email}>" (that commit only, nothing written to git config)`,
    );
  }
  lines.push('', 'Next:');
  let step = 1;
  if (!result.installed) {
    lines.push(
      `  ${step++}. Install from this project's package.json.`,
      `     To reuse a local Create tarball, declare ${CREATE_PACKAGE} there as file:<absolute path to the .tgz> before installing.`,
      `     cd ${shellWord(result.dir)} && bun install`,
      '     Commit bun.lock with any package.json changes.',
    );
  }
  const painting = result.committed.find(path => path.startsWith('inputs/') && !path.endsWith('.gitkeep'));
  lines.push(painting === undefined
    ? `  ${step++}. put the painting in inputs/, then start the parts stage: ${INTERVIEW_DOC_URL}`
    : `  ${step++}. ${painting} is registered; start the parts stage: ${INTERVIEW_DOC_URL}`);
  return lines.join('\n');
}
