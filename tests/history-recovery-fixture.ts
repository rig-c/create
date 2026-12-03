import { realpathSync, writeFileSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { tempDir } from './helpers.ts';
import { assertInterruptedGitCommit, RECORD_INTERRUPTED_GIT_TRACE } from './interrupted-git-commit.ts';

export function interruptWriterCommit(dir: string, env: Record<string, string>, writer: string, argv: string[]): void {
  const bin = realpathSync(tempDir());
  const marker = join(bin, 'commit-interrupted');
  const git = Bun.which('git');
  if (!git) throw new Error('fixture needs Git');
  writeFileSync(join(bin, 'git'), `#!/bin/sh
commit=false
only=false
writer=false
for arg do
  case "$arg" in
    commit) commit=true ;;
    --only) only=true ;;
    *"writer: rig-create $RIG_TEST_WRITER"*) writer=true ;;
  esac
done
if "$commit" && "$only" && "$writer"; then
  test "$PPID" = "$RIG_TEST_WRITER_PID" || exit 71
  ${RECORD_INTERRUPTED_GIT_TRACE}
  printf '%s\\n' "$PPID" > "$RIG_TEST_KILL_MARKER" || exit 72
  kill -KILL "$PPID" || exit 73
  exit 74
fi
exec "$RIG_TEST_REAL_GIT" "$@"
`, { mode: 0o755 });
  assertInterruptedGitCommit({ dir, env: {
    ...env,
    PATH: [bin, env.PATH].join(delimiter),
    RIG_TEST_REAL_GIT: git,
    RIG_TEST_WRITER: writer,
    RIG_TEST_KILL_MARKER: marker,
  } }, argv, marker);
}
