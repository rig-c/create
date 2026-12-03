import { writeFileSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { tempDir } from './helpers.ts';

export function interruptWriterCommit(writer: string) {
  const bin = tempDir();
  const marker = join(bin, 'commit-interrupted');
  const git = Bun.which('git');
  if (!git) throw new Error('fixture needs Git');
  writeFileSync(join(bin, 'git'), `#!/bin/sh
commit=false
writer=false
for arg do
  case "$arg" in
    commit) commit=true ;;
    *"writer: rig-create $RIG_TEST_WRITER"*) writer=true ;;
  esac
done
if "$commit" && "$writer"; then
  echo "$PPID" > "$RIG_TEST_COMMIT_MARKER"
  kill -KILL "$PPID"
  exit 128
fi
exec "$RIG_TEST_REAL_GIT" "$@"
`, { mode: 0o755 });
  return { marker, env: {
    PATH: [bin, process.env.PATH].join(delimiter),
    RIG_TEST_REAL_GIT: git,
    RIG_TEST_WRITER: writer,
    RIG_TEST_COMMIT_MARKER: marker,
  } };
}
