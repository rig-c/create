import { expect, test } from 'bun:test';
import { existsSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { jobHostStateRoot, jobPrivateRoot, pendingPublications, readWriterBinding } from '../src/job-outbox.ts';
import { jobRuntimeExecArgv } from '../src/job-writer.ts';
import type { JsonObject } from '../src/templates.ts';
import { CLI, cli, read, type JobOpenFixture } from './job-open-ask-fixture.ts';
import { publication, publishedLine } from './job-open-ask-page.ts';

export function registerRigTests({ registeredRig, opened, open, spawnJobOpen }: JobOpenFixture): void {
  test('#412 public job open selects a registered rig on a new empty head and retries idempotently', async () => {
    const root = registeredRig();
    const old = await open(root);
    expect(old.lines).toEqual(['job: stage rigging shows no draft; name one with --draft <id>']);
    expect((await cli(root, ['job', 'close', root])).exit).toBe(0);
    await opened.at(-1)!.proc.exited;
    expect(readWriterBinding(root)).toBeNull();
    const before = read(root);

    const selected = await open(root, ['--rig', '1']);
    expect(selected.lines).toEqual([publishedLine('rig v1 published', root)]);
    const first = await publication(root, selected.url, 0);
    expect((first.head.source as JsonObject).selector).toEqual({ kind: 'rig', version: 1 });
    expect(first.asks.map(ask => ask.subject)).toEqual([]);
    const saved = readFileSync(join(root, 'project.json'));
    const again = await cli(root, ['job', 'open', root, '--reviewer', 'synthetic-owner', '--role', 'owner', '--rig', 'v1']);
    expect({ exit: again.exit, stderr: again.stderr }).toEqual({ exit: 0, stderr: '' });
    expect(again.stdout.trim().split('\n')).toEqual([
      selected.url.href, publishedLine('rig v1 already published', root),
    ]);
    const repeated = await publication(root, selected.url, 0);
    expect(repeated.head.publicationId).toBe(first.head.publicationId);
    expect(repeated.asks.map(ask => ask.askId)).toEqual(first.asks.map(ask => ask.askId));
    expect(readFileSync(join(root, 'project.json'))).toEqual(saved);
    expect(read(root).stage).toBe(before.stage);
    expect(read(root).versions).toEqual(before.versions);
    expect(read(root).signoffs).toEqual(before.signoffs);
    expect(read(root).plan).toEqual(before.plan);
    expect(pendingPublications(root)).toEqual([]);
  }, 20_000);

  test('#852 job open --rig publishes through a symlink to the project root', async () => {
    const root = registeredRig('rig-review');
    const alias = `${root}-alias`;
    symlinkSync(root, alias, 'dir');
    try {
      const opening = await open(root, ['--rig', '1'], alias);
      expect(opening.lines).toEqual([publishedLine('rig v1 published', root)]);
      expect(opening.lines.join('\n')).not.toMatch(/JOB_PUBLICATION_ASK_REQUIRED|JOB_RIG_VERDICT_DEFERRED/);
      const { head } = await publication(root, opening.url, 0);
      expect((head.source as JsonObject).selector).toEqual({ kind: 'rig', version: 1 });
    } finally {
      rmSync(alias);
    }
  }, 20_000);

  test('#852 job open --rig refuses a symlinked source inside the project before writing', async () => {
    const root = registeredRig('rig-review');
    const project = join(root, 'project.json');
    const source = 'derived/review/v1/out/check/build/skeleton.model.json';
    const model = join(root, source);
    const target = join(root, 'model-target.json');
    renameSync(model, target);
    symlinkSync(target, model);
    const before = readFileSync(project);

    const proc = spawnJobOpen(root, ['--rig', '1']);
    const stdout = proc.stdout.getReader();
    try {
      // Fail as soon as an unexpected host prints its URL, so teardown can close it.
      expect((await stdout.read()).done).toBe(true);
    } finally { stdout.releaseLock(); }
    const [stderr, exit] = await Promise.all([new Response(proc.stderr).text(), proc.exited]);
    expect(exit).toBe(1);
    expect(stderr).toStartWith(`JOB_PUBLICATION_INVALID: project.json: ${source} must be a regular source without symlinks`);
    expect(readFileSync(project)).toEqual(before);
    expect(readWriterBinding(root)).toBeNull();
    expect(existsSync(jobHostStateRoot(root))).toBe(false);
  }, 20_000);

  test.each(['0', 'absent', '1.5', '9007199254740992', '2'])('#412 refuses invalid or absent rig %s before creating a host or binding', async rig => {
    const root = registeredRig();
    const before = readFileSync(join(root, 'project.json'));
    const result = await cli(root, ['job', 'open', root, '--reviewer', 'synthetic-owner', '--role', 'owner', '--rig', rig]);
    expect(result.exit).toBe(1);
    expect(result.stdout).toBe('');
    expect(result.stderr).toStartWith('JOB_PUBLICATION_INVALID: ');
    expect(readFileSync(join(root, 'project.json'))).toEqual(before);
    expect(read(root).review_job).toBeUndefined();
    expect(readWriterBinding(root)).toBeNull();
    expect(existsSync(jobHostStateRoot(root))).toBe(false);
    expect(existsSync(join(root, 'review-live-v1.json'))).toBe(false);
  });

  test.each([
    { options: ['--rig', '1', '--draft', 'chain'] },
    { options: ['--rig', '1', '--rig', '1'] },
    { options: ['--rig'] },
  ])('#412 refuses ambiguous or missing rig options %j before creating a host', async ({ options }) => {
    const root = registeredRig();
    const before = readFileSync(join(root, 'project.json'));
    const result = await cli(root, ['job', 'open', root, '--reviewer', 'synthetic-owner', '--role', 'owner', ...options]);
    expect(result.exit).toBe(2);
    expect(result.stdout).toBe('');
    expect(result.stderr).toStartWith('rig-create: JOB_BINDING_INVALID: ');
    expect(readFileSync(join(root, 'project.json'))).toEqual(before);
    expect(readWriterBinding(root)).toBeNull();
    expect(existsSync(jobHostStateRoot(root))).toBe(false);
  });

  test.each(['post', 'duplicate', 'missing-package', 'missing-model'])('#412 refuses an unusable selected rig (%s) before creating a host', async problem => {
    const root = registeredRig();
    const project = read(root);
    const versions = project.versions as JsonObject[];
    if (problem === 'post') versions[0]!.kind = 'post';
    if (problem === 'duplicate') versions.push(structuredClone(versions[0]!));
    if (problem === 'missing-package') delete versions[0]!.review_package;
    if (problem === 'missing-model') rmSync(join(root, 'derived/review/v1/out/check/build/skeleton.model.json'));
    writeFileSync(join(root, 'project.json'), `${JSON.stringify(project, null, 2)}\n`);
    const before = readFileSync(join(root, 'project.json'));
    const result = await cli(root, ['job', 'open', root, '--reviewer', 'synthetic-owner', '--role', 'owner', '--rig', '1']);
    expect(result.exit).toBe(1);
    expect(result.stdout).toBe('');
    expect(result.stderr).toStartWith('JOB_PUBLICATION_INVALID: ');
    expect(readFileSync(join(root, 'project.json'))).toEqual(before);
    expect(readWriterBinding(root)).toBeNull();
    expect(existsSync(jobHostStateRoot(root))).toBe(false);
    expect(existsSync(join(root, 'review-live-v1.json'))).toBe(false);
  });

  test.each([
    { change: 'missing', preInterview: false },
    { change: 'changed', preInterview: false },
    { change: 'changed', preInterview: true },
  ])('#412 P1 rejects a non-model package file %j before host startup', async ({ change, preInterview }) => {
    const root = registeredRig();
    const atlas = join(root, 'derived/review/v1/out/check/build/skeleton.atlas');
    if (change === 'missing') rmSync(atlas);
    else writeFileSync(atlas, `${readFileSync(atlas, 'utf8')}\nchanged synthetic atlas\n`);
    if (preInterview) {
      const project = read(root);
      (project.versions as JsonObject[])[0]!.pre_interview = true;
      writeFileSync(join(root, 'project.json'), `${JSON.stringify(project, null, 2)}\n`);
    }
    const before = readFileSync(join(root, 'project.json'));
    const proc = Bun.spawn([process.execPath, ...jobRuntimeExecArgv(), CLI, 'job', 'open', root,
      '--reviewer', 'synthetic-owner', '--role', 'owner', '--rig', '1'], { cwd: root, stdout: 'pipe', stderr: 'pipe' });
    opened.push({ proc, root });
    const reader = proc.stdout.getReader();
    const first = await reader.read();
    reader.releaseLock();
    expect(first.done).toBe(true);
    expect(await proc.exited).toBe(1);
    expect(await new Response(proc.stderr).text()).toStartWith('REVIEW_PACKAGE_CHANGED: ');
    expect(readFileSync(join(root, 'project.json'))).toEqual(before);
    expect(read(root).review_job).toBeUndefined();
    expect(readWriterBinding(root)).toBeNull();
    expect(existsSync(jobHostStateRoot(root))).toBe(false);
    expect(existsSync(jobPrivateRoot(root))).toBe(false);
    expect(existsSync(join(root, 'review-live-v1.json'))).toBe(false);
  });
}
