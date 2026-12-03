import { expect } from 'bun:test';
import { existsSync, lstatSync, readFileSync, realpathSync, renameSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join } from 'node:path';

const TRACE_MARKER_SUFFIX = '.trace-path';
export const RECORD_INTERRUPTED_GIT_TRACE =
  `printf '%s' "$GIT_TRACE2_EVENT" > "$RIG_TEST_KILL_MARKER${TRACE_MARKER_SUFFIX}" || exit 75`;

function moveInterruptedGitTrace(traceMarker: string): void {
  if (!existsSync(traceMarker)) return;

  const traceFile = readFileSync(traceMarker, 'utf8');
  const traceDirName = basename(dirname(traceFile));
  const tempRoot = tmpdir();
  const canonicalTempRoot = realpathSync(tempRoot);
  const expectedTraceFile = (root: string) => join(root, traceDirName, 'trace.jsonl');
  if (!isAbsolute(traceFile) || !/^rig-create-git-trace-[a-zA-Z0-9]{6}$/.test(traceDirName)
    || (traceFile !== expectedTraceFile(tempRoot) && traceFile !== expectedTraceFile(canonicalTempRoot))) {
    throw new Error(`Unexpected interrupted Git trace path: ${JSON.stringify(traceFile)}`);
  }

  // Resolve the system temp root alias, then refuse symlinks below it.
  const traceDir = join(canonicalTempRoot, traceDirName);
  const dir = lstatSync(traceDir, { throwIfNoEntry: false });
  if (!dir) return; // The writer can clean up itself if the interruption fails.
  if (!dir.isDirectory()) throw new Error(`Expected a Git trace directory: ${traceDir}`);
  // The shim kills the writer before Git opens the trace file.
  const trace = lstatSync(expectedTraceFile(canonicalTempRoot), { throwIfNoEntry: false });
  if (trace && !trace.isFile()) throw new Error(`Expected a regular Git trace file: ${traceFile}`);
  renameSync(traceDir, join(dirname(traceMarker), traceDirName));
}

export function assertInterruptedGitCommit(
  fault: { dir: string; env: Record<string, string> }, argv: string[], marker: string, stdin?: Buffer,
): void {
  try {
    const interrupted = Bun.spawnSync(['/bin/sh', '-c', 'export RIG_TEST_WRITER_PID=$$; exec "$@"', 'writer', ...argv], {
      cwd: fault.dir, env: fault.env, stdin, stdout: 'pipe', stderr: 'pipe', timeout: 12_000,
    });
    expect(interrupted.exitedDueToTimeout).not.toBe(true);
    expect(['SIGKILL', 9]).toContain(interrupted.signalCode ?? '<none>');
    expect(readFileSync(marker, 'utf8')).toBe(`${interrupted.pid}\n`);
  } finally {
    // The killed writer cannot clean up its trace. Move it into the tracked marker directory.
    moveInterruptedGitTrace(`${marker}${TRACE_MARKER_SUFFIX}`);
  }
}
