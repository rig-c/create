import { join, resolve } from 'node:path';
import { tryJobDirectoryLock } from './job-outbox.ts';
import { acquireBoundJobWrite } from './job-writer.ts';
import { runningCreateVersion } from './pins.ts';
import { refuse, USAGE_EXIT } from './refusal.ts';
import { upgradePackages } from './packages-upgrade-transaction.ts';

export type { GuideRewrite } from './packages-upgrade-guides.ts';

export function packagesCommand(args: string[], now: number, options?: { runningCreateVersion?: string }): string {
  const usage = 'project.json: use packages upgrade [dir] --by <operator> [--json] | packages upgrade [dir] --rehearsal [--by <operator>] [--json]';
  if (args[0] !== 'upgrade') refuse('PACKAGE_UPGRADE_USAGE', usage, USAGE_EXIT);
  let by: string | undefined; let dirArg: string | undefined; let rehearsal = false; let json = false;
  for (let i = 1; i < args.length; i++) {
    const arg = args[i]!;
    if (arg === '--by' && by === undefined && args[i + 1] && !args[i + 1]!.startsWith('-')) by = args[++i]!;
    else if (arg === '--rehearsal' && !rehearsal) rehearsal = true;
    else if (arg === '--json' && !json) json = true;
    else if (!arg.startsWith('-') && dirArg === undefined) dirArg = arg;
    else refuse('PACKAGE_UPGRADE_USAGE', usage, USAGE_EXIT);
  }
  if (by !== undefined && !by.trim()) refuse('PACKAGE_UPGRADE_USAGE', 'project.json: packages upgrade requires a non-empty --by <operator>', USAGE_EXIT);
  if (!rehearsal && !by) refuse('PACKAGE_UPGRADE_USAGE', 'project.json: packages upgrade requires --by <operator>', USAGE_EXIT);
  const dir = resolve(dirArg ?? process.cwd());
  if (rehearsal) {
    return upgradePackages(dir, by ?? '', true, json, now, options?.runningCreateVersion ?? runningCreateVersion());
  }
  const release = acquireBoundJobWrite(dir, undefined, true, 'packages upgrade');
  let releasePackages: (() => void) | null = null;
  try {
    releasePackages = tryJobDirectoryLock(join(dir, '.rig-create-packages.lock'));
    if (!releasePackages) refuse('PACKAGE_UPGRADE_CONFLICT', 'project.json: cannot acquire the package writer lock; finish or recover the active package write before packages upgrade');
    return upgradePackages(dir, by!, false, json, now, options?.runningCreateVersion ?? runningCreateVersion());
  } finally {
    try { releasePackages?.(); } finally { release(); }
  }
}
