import { expect } from 'bun:test';
import { cpSync, mkdirSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { objects } from '../src/direction.ts';
import { readHostActsAndAsks } from '../src/job-acts.ts';
import { attachCreateJobForClose } from '../src/job-close.ts';
import { jobHostStateRoot, pendingPublications, readAcknowledgedPublication, readWriterBinding } from '../src/job-outbox.ts';
import { jobRuntimeExecArgv } from '../src/job-writer.ts';
import type { JsonObject } from '../src/templates.ts';
import { testClock } from './clock.ts';
import { directionFixture } from './direction-fixture.ts';
import { write } from './direction-retained-fixture.ts';
import { clockedCli, tempDir } from './helpers.ts';
import { seedRetainedDirectionPost } from './numbered-seed.ts';

export async function preserveOpenPost() {
  const root = join(realpathSync(tempDir()), 'direction-job');
  const example = join(import.meta.dir, '../templates/example-chain');
  const exampleRig = objects((JSON.parse(readFileSync(join(example, 'project.json'), 'utf8')) as JsonObject).versions)
    .find(version => version.n === 1)!;
  const pkg = exampleRig.review_package as JsonObject;
  const configPath = String((pkg.config as JsonObject).path);
  const modelPath = 'derived/review/v1/out/check/build/skeleton.model.json';
  const f = directionFixture(root, {
    model: readFileSync(join(example, modelPath)),
    config: readFileSync(join(example, configPath)),
    still: readFileSync(join(example, 'inputs/painting.png')),
  });
  for (const path of ['derived/review/v1', String(pkg.from), configPath]) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    cpSync(join(example, path), join(root, path), { recursive: true });
  }
  const seed = f.load();
  objects(seed.versions)[0]!.review_package = pkg;
  f.save({ ...seed, inputs: [] });
  expect(write(root).exit).toBe(0);
  const published = f.load();
  f.save({ ...published, stage: 'direction-review' });
  const command = [process.execPath, ...jobRuntimeExecArgv(), ...clockedCli()];
  const proc = Bun.spawn([...command, 'job', 'open', root, '--rig', '2', '--reviewer', 'synthetic-owner', '--role', 'owner'], {
    stdout: 'pipe', stderr: 'pipe',
  });
  const output = proc.stdout.getReader();
  const errors = proc.stderr.getReader();
  const startupError = errors.read().then(chunk => {
    if (!chunk.done) throw Error(new TextDecoder().decode(chunk.value));
  });
  try {
    const decoder = new TextDecoder();
    let opening = '';
    while (opening.split('\n').filter(Boolean).length < 2 || !opening.endsWith('\n')) {
      const chunk = await Promise.race([output.read(), startupError]);
      if (!chunk || chunk.done) throw Error('Synthetic job host exited before opening its page');
      opening += decoder.decode(chunk.value, { stream: true });
    }
    const [url, ...lines] = opening.trim().split('\n');
    expect((await fetch(url!)).ok).toBe(true);
    const binding = readWriterBinding(root)!;
    const jobState = async () => {
      const host = await attachCreateJobForClose(root, binding);
      try {
        return { status: host.session.status(), ...await readHostActsAndAsks(host) };
      } finally {
        host.stop();
      }
    };
    const beforeJob = await jobState();
    const receipt = readAcknowledgedPublication(root, binding.jobId, beforeJob.status.publication!.publicationId);
    expect(receipt).not.toBeNull();
    expect(lines).toEqual([`job: post v2 published (publication ${receipt!.publicationId})`]);
    expect(beforeJob.asks).toEqual([]);
    expect(beforeJob.acts).toEqual([]);

    f.save({ ...f.load(), stage: 'post' });
    const nextDirectionPath = join(root, 'evidence/direction/v3.json');
    const next = seedRetainedDirectionPost(['write', '3', root, '--file', 'evidence/input.json', '--rig', '1'], testClock.now());
    expect(next.exit).toBe(0);
    expect(next.stdout).toContain('direction: v3 committed without publishing');
    expect(objects(f.load().versions).at(-1)).toMatchObject({ n: 3, kind: 'post', rig_version: 1 });
    expect(readFileSync(nextDirectionPath)).toEqual(readFileSync(join(root, 'evidence/input.json')));
    expect(await jobState()).toEqual(beforeJob);
    expect(pendingPublications(root)).toEqual([]);
  } finally {
    proc.kill();
    await proc.exited;
    await output.cancel();
    await errors.cancel();
    rmSync(jobHostStateRoot(root), { recursive: true, force: true });
    rmSync(dirname(root), { recursive: true, force: true });
  }
}
