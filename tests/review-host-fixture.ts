import { randomUUID } from 'node:crypto';
import { fetchReviewActBytes, reviewActTransport } from '../src/review-act.ts';
import { acquireBoundJobWrite } from '../src/job-writer.ts';
import { Refusal } from '../src/refusal.ts';
import { seedStoredReviewVerdictAct } from './historical-review-fixture.ts';

type VerdictCommand = {
  root: string;
  actId: string;
  version: number;
  now: number;
  flags: string[];
  historicalAt?: string;
};

type VerdictResult = { stdout: string; stderr: string; exit: number };

function recordVerdict({ root, actId, version, now, flags, historicalAt }: VerdictCommand): number {
  const configIndex = flags.indexOf('--config');
  const bustConfigPath = configIndex === -1 ? undefined : flags[configIndex + 1];
  try {
    const release = acquireBoundJobWrite(root);
    try {
      const exported = fetchReviewActBytes(reviewActTransport(root, actId));
      const bytes = historicalAt === undefined ? exported : JSON.stringify({ ...JSON.parse(exported), at: historicalAt });
      const result = seedStoredReviewVerdictAct(root, version, bytes, {
        now, foldSignoff: true, checkAck: true,
        ...(bustConfigPath !== undefined ? { bustConfigPath } : {}),
      });
      const stdout = flags.includes('--json') ? JSON.stringify(result)
        : ['review: recorded', ...result.bust_landmark_commands ?? []].join('\n');
      process.stdout.write(stdout + '\n');
      return 0;
    } finally {
      release();
    }
  } catch (error) {
    if (!(error instanceof Refusal)) throw error;
    process.stderr.write(`rig-create: ${error.code}: ${error.message}\n`);
    return error.exitCode;
  }
}

export const historicalVerdictCommandPath = import.meta.path;

function readFramedOutput(stream: ReadableStream<Uint8Array<ArrayBuffer>>) {
  const reader = stream.pipeThrough(new TextDecoderStream()).getReader();
  let buffered = '';
  return async (end: string): Promise<string> => {
    let boundary = buffered.indexOf(end);
    while (boundary === -1) {
      const chunk = await reader.read();
      if (chunk.done) throw new Error('Historical verdict writer closed its output before the command finished');
      buffered += chunk.value;
      boundary = buffered.indexOf(end);
    }
    const output = buffered.slice(0, boundary);
    buffered = buffered.slice(boundary + end.length);
    return output;
  };
}

/** Keep the synchronous writer off the test process that serves the real Review listener. */
export function startHistoricalVerdictWorker(preload?: string) {
  let pending: ReturnType<typeof Promise.withResolvers<number>> | undefined;
  const child = Bun.spawn([process.execPath, ...(preload ? ['--preload', preload] : []), historicalVerdictCommandPath], {
    stdin: 'ignore', stdout: 'pipe', stderr: 'pipe',
    ipc(exit: number) { pending?.resolve(exit); },
    onDisconnect() { pending?.reject(new Error('Historical verdict writer disconnected')); },
  });
  const readStdout = readFramedOutput(child.stdout);
  const readStderr = readFramedOutput(child.stderr);
  return {
    async run(command: VerdictCommand): Promise<VerdictResult> {
      if (pending) throw new Error('Concurrent historical verdict writes require independent processes');
      pending = Promise.withResolvers<number>();
      const end = `\0${randomUUID()}\0`;
      const timeout = setTimeout(() => {
        pending?.reject(new Error('Historical verdict writer timed out'));
        child.kill('SIGKILL');
      }, 60_000);
      try {
        child.send({ command, end });
        const [exit, stdout, stderr] = await Promise.all([pending.promise, readStdout(end), readStderr(end)]);
        return { exit, stdout, stderr };
      } finally {
        clearTimeout(timeout);
        pending = undefined;
      }
    },
    async stop(): Promise<void> {
      if (child.exitCode === null) child.kill();
      await child.exited;
    },
  };
}

if (import.meta.main) {
  if (process.send) {
    process.on('message', ({ command, end }: { command: VerdictCommand; end: string }) => {
      const exit = recordVerdict(command);
      // End both streams separately because IPC and pipe delivery can arrive in any order.
      process.stdout.write(end);
      process.stderr.write(end);
      process.send!(exit);
    });
  } else {
    process.exitCode = recordVerdict(JSON.parse(process.argv[2]!) as VerdictCommand);
  }
}
