import { describe, expect, test } from 'bun:test';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { checkProject, testClock } from './clock.ts';
import { arr, obj } from './fixtures.ts';
import { clockedCli, run } from './helpers.ts';
import { seedStoredVerdict } from './historical-review-fixture.ts';
import { jobHash } from '../src/job-outbox.ts';
import { inspectCurrentPublication } from '../src/job-publication.ts';
import { registerCleanup, seedRig, setup } from './helpers/rig-version.ts';

registerCleanup();

describe('#454 feedback rebuild reader and next', () => {
  test('seeded rig -> human bounce -> next -> repeatable answers -> check -> retired verdict move', async () => {
    const { nextProject } = await import('../src/next.ts');
    const f = setup(true);
    seedRig(f.args);
    for (let i = 0; i < 2; i++) {
      seedStoredVerdict(f.dir, 1, {
        review: 'rig-review',
        verdict: 'bounced',
        by: 'user',
        at: testClock.now(),
        verbatim: 'Adjust the synthetic rig.\n',
        source: 'synthetic review',
      });
    }
    const before = readFileSync(join(f.dir, 'project.json'));
    const nextBefore = nextProject(f.dir, testClock.now());
    expect(nextBefore.refusals).toEqual([]);
    expect(nextBefore.moves.some(move => /^rig-create (?:rig-version|record rig)\b/.test(move.command ?? ''))).toBe(false);
    expect(readFileSync(join(f.dir, 'project.json'))).toEqual(before);

    const args = ['2', ...f.args.slice(1)];
    expect(seedRig([...args, '--answers', '1:0', '--answers', '1:1']).exit).toBe(0);
    expect(obj(arr(f.load().versions)[1]).answers_feedback).toEqual([{ version: 1, verdict: 0 }, { version: 1, verdict: 1 }]);
    const report = checkProject(f.dir);
    expect(report.refusals).toEqual([]);
    expect(report.warnings.filter(w => w.code === 'FEEDBACK_OPEN')).toEqual([]);
    const next = nextProject(f.dir, testClock.now());
    expect(next.moves.some(m => m.review_act?.kind === 'review-verdict')).toBe(false);
    expect(next.moves.some(m => m.command?.includes('--answers'))).toBe(false);
  });
});

test('#454 no-bounce seeded rig and next preserve record bytes and retired verdict move', async () => {
  const { nextCommand } = await import('../src/next.ts');
  const f = setup(true);
  expect(seedRig(f.args).exit).toBe(0);
  const path = join(f.dir, 'project.json');
  const record = readFileSync(path);

  const json = nextCommand([f.dir, '--json'], testClock.now());
  const text = nextCommand([f.dir], testClock.now());
  expect([json.exit, text.exit]).toEqual([0, 0]);
  const report = JSON.parse(json.stdout) as import('../src/next.ts').NextReport;
  const awaits = 'versions[n=1].verdicts[review=rig-review]';
  const field = 'versions[v1].verdicts';
  const projectId = String(f.load().name ?? '');
  expect(report).toMatchObject({
    schema: 'rig-create/next@1', project_id: projectId, stage: 'rigging', effective_stage: 'rigging',
    accepted: false, refusals: [],
  });
  expect(report.awaits).toContain(awaits);
  const verdictMoves = report.moves.filter(move => move.field === field || move.awaits === awaits || move.review_act?.kind === 'review-verdict');
  expect(verdictMoves).toEqual([{
    role: 'human', field, awaits, command: null,
    act: 'NUMBERED_ACT_RETIRED: Rig v1 needs an accepted live rig-review verdict. To continue on the current path, follow the adoption or rebuild instructions in docs/PROJECT.md#adopting-existing-numbered-outputs. To complete the numbered verdict gate, use Create 1.27.0.',
  }]);
  expect(text.stdout.split('\n')[0]).toBe(`next: ${projectId || '(unnamed)'} — stage: rigging`);
  expect(text.stdout).toContain(`  [human] (${field} -> ${awaits}) ${verdictMoves[0]!.act}`);
  expect(readFileSync(path)).toEqual(record);
});

test('#1044 next uses the frozen registration config for the adopted rig replacement', async () => {
  const { nextProject } = await import('../src/next.ts');
  const { dir, args, load } = setup(true);
  expect(seedRig(args).exit).toBe(0);
  const source = obj(obj(obj(arr(load().versions)[0]).registration).config_source);
  expect(source.path).toBe('evidence/v1/registration/config-source.json');
  expect(existsSync(join(dir, 'specs/rig/config.json'))).toBe(false);

  const adopt = run([process.execPath, ...clockedCli(), 'record', 'rig', '--adopt', dir], dir, process.env as Record<string, string>);
  expect(adopt.code).toBe(0);
  const project = load();
  const rig = obj(obj(project.current).rig);
  expect(rig.built_from).toEqual([{ path: source.path, sha256: source.sha256 }]);
  const file = join(dir, 'project.json');
  const before = readFileSync(file);
  const report = nextProject(dir, testClock.now());
  expect(report.refusals).toEqual([]);
  const publication = inspectCurrentPublication(dir, project, 'rig', jobHash(before));
  const model = arr(rig.files).map(obj).find(file => String(file.path).endsWith('/check/build/skeleton.model.json'));
  if (typeof model?.path !== 'string' || typeof model.sha256 !== 'string') {
    throw new Error('The adopted rig did not retain the compiled model binding');
  }
  expect(publication.closureFiles).toContainEqual({ path: model.path, sha256: model.sha256 });
  expect(report.moves.filter(move => move.field === 'current.rig')
    .map(move => [move.role, move.command, move.review_act?.kind ?? null])).toEqual([
    ['agent', `rig-create record rig ${dir} --from outputs/rig.next --config ${source.path}`, null],
    ['agent', `rig-create job open ${dir} --current rig --reviewer '<reviewer>' --role owner`, null],
  ]);
  expect(readFileSync(file)).toEqual(before);
});
