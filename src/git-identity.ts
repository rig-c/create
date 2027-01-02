import { commandSpawnError, spawnCommandSync } from './git-spawn.ts';

/** Used for a commit only, when git has no identity configured in the repository. */
export const FALLBACK_IDENTITY = { name: 'rig-create', email: 'rig-create@localhost' } as const;

function readGitConfig(command: string[], cwd: string): { ok: boolean; out: string } {
  const result = spawnCommandSync(command, { cwd });
  if (commandSpawnError(result)) return { ok: false, out: '' };
  return { ok: result.exitCode === 0, out: result.stdout.toString('utf8').trim() };
}

export function gitIdentityArgs(dir: string): { args: string[]; fallback: boolean } {
  const name = readGitConfig(['git', '--no-optional-locks', 'config', 'user.name'], dir);
  const email = readGitConfig(['git', '--no-optional-locks', 'config', 'user.email'], dir);
  const args: string[] = [];
  if (!name.ok || name.out.length === 0) args.push('-c', `user.name=${FALLBACK_IDENTITY.name}`);
  if (!email.ok || email.out.length === 0) args.push('-c', `user.email=${FALLBACK_IDENTITY.email}`);
  return { args, fallback: args.length > 0 };
}
