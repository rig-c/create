import { randomUUID } from 'node:crypto';
import { chmodSync, closeSync, constants, fstatSync, openSync, renameSync, rmSync, writeFileSync, type Stats } from 'node:fs';
import { dirname, join } from 'node:path';
import { lstatSync, readFileSync } from './check-reads.ts';
import { OUTPUTS_IGNORE } from './writer-commit-paths.ts';

type GitignoreMigration = { changed: true; restore: () => void } | { changed: false; warning?: string; failed?: true };

function replaceGitignore(path: string, original: Stats, bytes: Buffer): Stats {
  const temp = join(dirname(path), `.gitignore-${randomUUID()}.tmp`);
  try {
    writeFileSync(temp, bytes, { flag: 'wx', mode: 0o600 });
    chmodSync(temp, original.mode & 0o777);
    const prepared = lstatSync(temp);
    const latest = lstatSync(path);
    if (latest.dev !== original.dev || latest.ino !== original.ino || latest.mtimeMs !== original.mtimeMs || latest.size !== original.size) {
      throw new Error('changed while record was writing');
    }
    renameSync(temp, path);
    return prepared;
  } finally { rmSync(temp, { force: true }); }
}

/** Rewrite only exact legacy lines, preserving the original bytes and each line's separator. */
export function migrateProjectGitignore(dir: string): GitignoreMigration {
  const path = join(dir, '.gitignore');
  const absent: GitignoreMigration = { changed: false, warning: `rig-create: WARN GITIGNORE_PATTERN_ABSENT: .gitignore: no exact /outputs/ line in a regular file; add ${OUTPUTS_IGNORE.join(' and ')} if needed` };
  try {
    const original = lstatSync(path, { throwIfNoEntry: false });
    if (!original?.isFile()) return absent;
    const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    let bytes: Buffer;
    try {
      const opened = fstatSync(fd);
      if (!opened.isFile() || opened.dev !== original.dev || opened.ino !== original.ino) return absent;
      bytes = readFileSync(fd);
    }
    finally { closeSync(fd); }
    const source = bytes.toString('latin1');
    const migrated = source.replace(/(?<=^|\n)\/outputs\/(?=(\r?\n|$))/g, (_line: string, ending: string, offset: number) => {
      const separator = ending || (source.slice(offset - 2, offset) === '\r\n' ? '\r\n' : '\n');
      return OUTPUTS_IGNORE.join(separator);
    });
    if (source === migrated) {
      const current = /(?:^|\n)\/outputs\/\*\r?\n!\/outputs\/parts\/(?=\r?\n|$)/.test(source);
      return current ? { changed: false } : absent;
    }
    const prepared = replaceGitignore(path, original, Buffer.from(migrated, 'latin1'));
    return { changed: true, restore: () => { replaceGitignore(path, prepared, bytes); } };
  } catch (error) {
    return { changed: false, failed: true, warning: `rig-create: WARN PROJECT_COMMIT_FAILED: .gitignore: ${String(error)}; restore a writable .gitignore and rerun record to commit` };
  }
}
