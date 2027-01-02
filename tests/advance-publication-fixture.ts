import { cpSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { jobHostStateRoot, jobPrivateRoot, pendingPublications, readWriterBinding } from '../src/job-outbox.ts';
import { jobRuntimeExecArgv } from '../src/job-writer.ts';
import type { JsonObject } from '../src/templates.ts';

export const CLI = join(import.meta.dir, '../src/cli.ts');

export const read = (root: string): JsonObject => JSON.parse(readFileSync(join(root, 'project.json'), 'utf8')) as JsonObject;
export const write = (root: string, project: JsonObject): void => writeFileSync(join(root, 'project.json'), `${JSON.stringify(project, null, 2)}\n`);

export async function cli(root: string, args: string[], env = process.env): Promise<{ stdout: string; stderr: string; exit: number }> {
  const child = Bun.spawn([process.execPath, ...jobRuntimeExecArgv(), CLI, ...args], { cwd: root, env, stdout: 'pipe', stderr: 'pipe' });
  const [stdout, stderr, exit] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
  return { stdout, stderr, exit };
}

export function createAdvancePublicationHarness() {
  const roots: string[] = [];
  const opened: { proc: Bun.Subprocess; root: string }[] = [];

  async function cleanup(): Promise<void> {
    for (const { proc, root } of opened.splice(0)) {
      if (readWriterBinding(root) && pendingPublications(root).length === 0) {
        await cli(root, ['job', 'close', root]);
      }
      if (proc.exitCode === null) proc.kill();
      await proc.exited;
    }
    for (const root of roots.splice(0)) {
      rmSync(jobPrivateRoot(root), { recursive: true, force: true });
      rmSync(jobHostStateRoot(root), { recursive: true, force: true });
      rmSync(root, { recursive: true, force: true });
    }
  }

  function copy(checkpoint: string, edit?: (project: JsonObject) => void): string {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'create-advance-pub-')));
    roots.push(root);
    const src = checkpoint === 'example-chain' || checkpoint === 'example-current'
      ? join(import.meta.dir, '../templates', checkpoint)
      : join(import.meta.dir, '../templates/example-chain/checkpoints', checkpoint);
    cpSync(src, root, { recursive: true });
    if (edit) {
      const project = read(root);
      edit(project);
      write(root, project);
    }
    return root;
  }

  /** Start `job open` in the background and read its owner URL line and initial status lines. */
  async function open(root: string, args: string[] = []): Promise<{ url: URL; lines: string[] }> {
    const proc = Bun.spawn([process.execPath, ...jobRuntimeExecArgv(), CLI, 'job', 'open', root, '--reviewer', 'synthetic-owner', '--role', 'owner', ...args], {
      cwd: root,
      stdout: 'pipe',
      stderr: 'pipe',
    });
    opened.push({ proc, root });
    const reader = proc.stdout.getReader();
    const decoder = new TextDecoder();
    let text = '';
    while (!/\njob: .*\n$/.test(text)) {
      const chunk = await reader.read();
      if (chunk.done) break;
      text += decoder.decode(chunk.value);
    }
    reader.releaseLock();
    const lines = text.trim().split('\n');
    return { url: new URL(lines[0]!), lines: lines.slice(1) };
  }

  /** Read the job's HTTP event stream and commit UI acts over the owner page's HTTP routes. */
  async function page(url: URL, expectedAsks = 1) {
    const jobId = /\/jobs\/([^/]+)\//.exec(url.pathname)![1]!;
    const capability = url.hash.replace('#cap=', '');
    const base = `${url.origin}/jobs/${jobId}/`;
    const headers = { origin: url.origin, 'X-Review-Capability': capability, 'content-type': 'application/json' };
    const abort = new AbortController();
    const response = await fetch(base + 'events', { headers, signal: abort.signal });
    const reader = response.body!.getReader();
    const decoder = new TextDecoder();
    let buffered = '';
    const events: JsonObject[] = [];
    const pending = () => {
      const head = events.filter(event => event.type === 'published').at(-1)?.publication as JsonObject | undefined;
      return {
        head,
        asks: events
          .filter(event => event.type === 'pending' && (event.ask as JsonObject).publicationId === head?.publicationId)
          .map(event => event.ask as JsonObject),
      };
    };
    const deadline = Date.now() + 10_000;
    while (Date.now() < deadline && (pending().head === undefined || pending().asks.length < expectedAsks)) {
      const next = await reader.read();
      if (next.done) break;
      buffered += decoder.decode(next.value, { stream: true });
      let newline: number;
      while ((newline = buffered.indexOf('\n')) >= 0) {
        events.push(JSON.parse(buffered.slice(0, newline)));
        buffered = buffered.slice(newline + 1);
      }
    }
    abort.abort();
    const { head, asks } = pending();
    return { head: head!, asks, events };
  }

  return { roots, opened, cleanup, copy, open, page };
}
