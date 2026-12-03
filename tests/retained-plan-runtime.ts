import { jobRuntimeCommand } from '../src/job-writer.ts';

/** Seed or preflight a historical plan publication through the private job runtime. */
export function retainedPlanRequest(root: string, reviewer: string, now: number) {
  return {
    cmd: jobRuntimeCommand('open'),
    stdin: Buffer.from(JSON.stringify({ root, reviewer, role: 'owner', now, plan: true })),
  };
}

export async function runRetainedPlan(root: string, reviewer: string, now: number, timeout?: number) {
  const child = Bun.spawn({
    ...retainedPlanRequest(root, reviewer, now), cwd: root, stdout: 'pipe', stderr: 'pipe', timeout,
  });
  const [exit, stdout, stderr] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
  return { exit, stdout, stderr };
}
