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

function recordVerdict({ root, actId, version, now, flags, historicalAt }: VerdictCommand): VerdictResult {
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
      return { stdout: stdout + '\n', stderr: '', exit: 0 };
    } finally {
      release();
    }
  } catch (error) {
    if (!(error instanceof Refusal)) throw error;
    return { stdout: '', stderr: `rig-create: ${error.code}: ${error.message}\n`, exit: error.exitCode };
  }
}

export const historicalVerdictCommandPath = import.meta.path;

/** Keep the synchronous writer off the test process that serves the real Review listener. */
export function startHistoricalVerdictWorker() {
  let pending: ReturnType<typeof Promise.withResolvers<VerdictResult>> | undefined;
  const child = Bun.spawn([process.execPath, historicalVerdictCommandPath], {
    stdin: 'ignore', stdout: 'inherit', stderr: 'inherit',
    ipc(result: VerdictResult) { pending?.resolve(result); },
    onDisconnect() { pending?.reject(new Error('Historical verdict writer disconnected')); },
  });
  return {
    async run(command: VerdictCommand): Promise<VerdictResult> {
      if (pending) throw new Error('Concurrent historical verdict writes require independent processes');
      pending = Promise.withResolvers<VerdictResult>();
      const timeout = setTimeout(() => {
        pending?.reject(new Error('Historical verdict writer timed out'));
        child.kill('SIGKILL');
      }, 60_000);
      try {
        child.send(command);
        return await pending.promise;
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
    process.on('message', (command: VerdictCommand) => process.send!(recordVerdict(command)));
  } else {
    const result = recordVerdict(JSON.parse(process.argv[2]!) as VerdictCommand);
    process.stdout.write(result.stdout);
    process.stderr.write(result.stderr);
    process.exitCode = result.exit;
  }
}
