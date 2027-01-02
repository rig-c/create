import { collectionInitCommand } from './collection.ts';
import { describeInit, initProject } from './init.ts';
import type { CommandResult } from './command-result.ts';
import { parseOwnerLanguage } from './owner-language.ts';
import { refuse, USAGE_EXIT } from './refusal.ts';

export const INIT_PROJECT_USAGE = `  rig-create init <dir> [--no-install]              create a project folder, its repository and pinned packages`;
export const INIT_PAINTING_USAGE = `  rig-create init <dir> --painting <file> --origin <words> [--projects-root <dir>] [--same-artwork-reason <file>]
                                                    also register the painting; refuse a second project for one artwork`;
export const INIT_COLLECTION_USAGE = `  rig-create init --collection <dir> [--no-install] create a collection folder, its repository and pinned packages
  rig-create init --member <collection dir> <name> [--owner-language <tag>]
                                                    create members/<name>/ in a collection, inheriting its answers`;

export const INIT_OPTIONS = `init:
  <dir>          an empty or missing folder; a non-empty one is refused
  --no-install   do not run bun install (offline, tests); run it yourself afterwards
  --owner-language <tag>
                 record the owner's declared language (e.g. ko or en-US)
  --painting <file> --origin <words>
                 copy the painting into inputs/, register it and declare project.painting; refused (INIT_ARTWORK_EXISTS) when a
                 project directly under --projects-root (default: the parent folder) binds the same sha256.
                 Continue there as a new version; restart keeps its correction ledger.
                 A new project is for different artwork or a different rig kind only.
  --same-artwork-reason <file>
                 record why this artwork needs a second project (a different rig kind)`;

export const INIT_HELP = `${INIT_PROJECT_USAGE}
${INIT_PAINTING_USAGE}
${INIT_COLLECTION_USAGE}

${INIT_OPTIONS}`;

export function initCommand(args: string[], now: number): string | CommandResult {
  if (args.includes('--collection') || args.includes('--member')) {
    const made = collectionInitCommand(args, now);
    if (made.installError !== null) {
      process.stdout.write(`${made.stdout}\n`);
      refuse('INIT_INSTALL_FAILED', `bun install failed in ${made.dir}; the collection and its first commit are in place. Run bun install there, then commit bun.lock.\n${made.installError}`);
    }
    return made.stdout;
  }
  let install = true;
  let ownerLanguage: string | undefined;
  const positional: string[] = [];
  const artwork: Record<string, string> = {};
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (arg === '--no-install') install = false;
    else if (arg === '--owner-language') {
      if (ownerLanguage !== undefined) refuse('OWNER_LANGUAGE_USAGE', 'project.json.owner.language: pass --owner-language once', USAGE_EXIT);
      ownerLanguage = parseOwnerLanguage(args[++i]);
    }
    else if (['--painting', '--origin', '--projects-root', '--same-artwork-reason'].includes(arg)) {
      const value = args[++i];
      if (value === undefined || value.startsWith('--') || value.trim() === '' || artwork[arg] !== undefined) refuse('INIT_ARTWORK_USAGE', `init: ${arg} needs one value`, USAGE_EXIT);
      artwork[arg] = value;
    } else if (arg.startsWith('-')) refuse('UNKNOWN_OPTION', `init does not take ${arg}`, USAGE_EXIT);
    else positional.push(arg);
  }
  if (Object.keys(artwork).length > 0 && (artwork['--painting'] === undefined || artwork['--origin'] === undefined)) {
    refuse('INIT_ARTWORK_USAGE', 'init: --origin, --projects-root and --same-artwork-reason go with --painting <file> --origin <words>', USAGE_EXIT);
  }
  if (positional.length === 0 || (positional.length === 1 && positional[0] === '')) {
    refuse('INIT_DIR_MISSING', 'init needs a folder: rig-create init <dir>', USAGE_EXIT);
  }
  if (positional.length > 1) {
    refuse('INIT_TOO_MANY_ARGUMENTS', `init takes one folder, got ${positional.join(' ')}`, USAGE_EXIT);
  }
  const painting = artwork['--painting'] === undefined ? undefined : {
    file: artwork['--painting'], origin: artwork['--origin']!, projectsRoot: artwork['--projects-root'], sameArtworkReason: artwork['--same-artwork-reason'],
  };
  const result = initProject(positional[0] as string, { install, now,
    ...(ownerLanguage === undefined ? {} : { ownerLanguage }), ...(painting === undefined ? {} : { painting }) });
  const stdout = describeInit(result);
  if (result.installError !== null) {
    process.stdout.write(`${stdout}\n`);
    if (result.paintingWarning) process.stderr.write(`${result.paintingWarning}\n`);
    refuse(
      'INIT_INSTALL_FAILED',
      `bun install failed in ${result.dir}; the project and its first commit are in place. Run bun install there, then commit bun.lock.\n${result.installError}`,
    );
  }
  return result.paintingWarning ? { stdout, stderr: result.paintingWarning, exit: 0 } : stdout;
}
