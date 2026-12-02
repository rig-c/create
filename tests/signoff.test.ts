import { afterEach, describe, expect, test } from 'bun:test';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { stepHash } from '../src/step-hash.ts';
import { Refusal, USAGE_EXIT } from '../src/refusal.ts';
import type { JsonObject } from '../src/templates.ts';
import { arr, fixture, obj, step, withdrawSignature } from './fixtures.ts';
import { EXAMPLE_VERDICT } from './parts-package.ts';
import { cli, clockedCli, gitEnv } from './helpers.ts';
import { checkProject, signoffCommand, testClock } from './clock.ts';
import { seedStoredPartsSignoff } from './historical-review-fixture.ts';

const read = (dir: string): JsonObject => JSON.parse(readFileSync(join(dir, 'project.json'), 'utf8')) as JsonObject;
const words = '  좋아\r\n초안대로\n\n';
function input(dir: string): string {
  const file = join(dir, 'words.txt');
  writeFileSync(file, words);
  return file;
}
afterEach(() => testClock.reset());

describe('signoff', () => {
  test('one command signs the authored plan and preserves every plan row', () => {
    testClock.set(new Date('2026-11-20T00:00:00Z'));
    // The recorded plan approvals stay: they authorized recorded moves. The new signature supersedes them.
    const dir = fixture((p) => {
      for (const raw of arr(obj(p.plan).steps)) {
        const s = obj(raw);
        if (s.phase === 'rig' && s.id !== 'constraints') s.checkpoint = null;
      }
      delete step(p, 'assemble').checkpoint_proposed;
      delete step(p, 'assemble').checkpoint;
    });
    const before = read(dir);
    expect(signoffCommand(['plan-approved', dir, '--by', 'user', '--verbatim-file', input(dir)]).exit).toBe(0);
    const p = read(dir);
    const signed = obj(arr(p.signoffs).at(-1));
    expect(signed.at).toBe('2026-11-20T00:00:00.000Z');
    expect(p.stage).toBe('accepted');
    expect(p.plan).toEqual(before.plan);
    for (const raw of arr(obj(p.plan).steps)) {
      const s = obj(raw);
      if (s.phase !== 'rig') continue;
      expect(obj(signed.step_hashes)[s.id as string]).toBe(stepHash(s));
    }
    expect(Buffer.from(signed.verbatim as string)).toEqual(readFileSync(join(dir, 'words.txt')));
    expect(checkProject(dir).refusals).toEqual([]);
    expect(cli(['interview', '--check', '--json'], dir, gitEnv()).code).toBe(0);
  });

  test('subset and post approvals preserve other steps', () => {
    const dir = fixture();
    const before = read(dir);
    signoffCommand(['post-interview', dir, '--steps', 'camera', '--by', 'user', '--verbatim-file', input(dir)]);
    const p = read(dir);
    expect(p.plan).toEqual(before.plan);
    expect(Object.keys(obj(obj(arr(p.signoffs).at(-1)).step_hashes))).toEqual(['camera']);
  });

  test('ordinary stages record only, stdin retains UTF-8 BOM and newlines', () => {
    const dir = fixture();
    const before = read(dir);
    const bytes = Buffer.from('\uFEFF' + words);
    const result = Bun.spawnSync([process.execPath, ...clockedCli(), 'signoff', 'interview', dir, '--by', 'user'], { stdin: bytes, stdout: 'pipe', stderr: 'pipe' });
    expect(result.exitCode).toBe(0);
    const p = read(dir);
    expect(p.plan).toEqual(before.plan);
    expect(Buffer.from(obj(arr(p.signoffs).at(-1)).verbatim as string)).toEqual(bytes);
  });

  test.each(['agent', 'AGENT'])('refuses non-human %s without writing', (by) => {
    const dir = fixture();
    const before = readFileSync(join(dir, 'project.json'));
    expect(() => signoffCommand(['plan-approved', dir, '--by', by])).toThrow('agent');
    expect(readFileSync(join(dir, 'project.json'))).toEqual(before);
  });

  test.each(['unknown', 'camera_depth', 'bones,bones', 'bones,'])('refuses invalid step selection %s', (ids) => {
    const dir = fixture();
    const before = readFileSync(join(dir, 'project.json'));
    expect(() => signoffCommand(['plan-approved', dir, '--by', 'user', '--steps', ids])).toThrow();
    expect(readFileSync(join(dir, 'project.json'))).toEqual(before);
  });

  test('an undecided historical checkpoint delegation still fails the check', () => {
    const dir = fixture((p) => {
      obj(step(p, 'constraints').checkpoint).agent_decision = null;
    });
    expect(checkProject(dir).refusals).toContainEqual(expect.objectContaining({
      code: 'DELEGATION_UNDECIDED', path: 'plan.steps[constraints].checkpoint',
    }));
  });

  test('no caller-supplied clock and invalid UTF-8 are refused without writing', () => {
    const dir = fixture();
    const before = readFileSync(join(dir, 'project.json'));
    expect(cli(['signoff', 'interview', '--by', 'user', '--at', '2026-01-01'], dir, gitEnv()).code).toBe(2);
    const file = input(dir);
    writeFileSync(file, Buffer.from([0xff]));
    expect(() => signoffCommand(['interview', dir, '--by', 'user', '--verbatim-file', file])).toThrow('valid UTF-8');
    expect(readFileSync(join(dir, 'project.json'))).toEqual(before);
  });
});

test('step hash pinned vector, recursive ordering and status exclusion', () => {
  const s: JsonObject = { id: 'sample', phase: 'rig', order: 1, does: 'Move', produces: 'config', rests_on: ['sample'], bar: 'steady', checkpoint_proposed: false,
    checkpoint: { value: false, by: 'user', delegated: false, verbatim: '좋아\r\n', at: '2026-11-04T00:00:00Z' } };
  expect(stepHash(s)).toBe('f2c2a353d897038c9a7da7514551037c95e646a59127d13c703505e4b69475eb');
  expect(stepHash({ ...s, status: 'done' })).toBe(stepHash(s));
  expect(stepHash({ ...s, checkpoint: Object.fromEntries(Object.entries(obj(s.checkpoint)).reverse()) })).toBe(stepHash(s));
  expect(stepHash({ ...s, bar: 'changed' })).not.toBe(stepHash(s));
});


describe('parts-review evidence and execution checkpoints', () => {
  test('records the approved verdict hash and clears the check without hand edits', () => {
    const dir = fixture(() => {}, 'example-numbered/example-project.json');
    testClock.set(new Date(withdrawSignature(dir, 'parts-review')));
    const before = readFileSync(join(dir, 'project.json'));
    const result = cli(['signoff', 'parts-review', '--by', 'user', '--draft', 'example', '--structure-file', 'evidence/structure-example.json', '--verbatim-file', input(dir)], dir, gitEnv());
    expect(result.code).toBe(2);
    expect(result.stderr).toContain('NUMBERED_WRITER_REMOVED');
    expect(readFileSync(join(dir, 'project.json'))).toEqual(before);
    const signed = JSON.parse(readFileSync(join(import.meta.dir,
      'fixtures/historical-review/main/parts-review-example-signoff.json'), 'utf8')) as JsonObject;
    expect(signed.verbatim).toBe(words);
    expect(signed.at).toBe(new Date(testClock.now()).toISOString());
    const project = JSON.parse(before.toString('utf8')) as JsonObject;
    arr(project.signoffs).push(signed);
    writeFileSync(join(dir, 'project.json'), `${JSON.stringify(project, null, 2)}\n`);
    expect(signed.evidence).toEqual({ ...obj(obj(arr(read(dir).review_acts)[0]).evidence), spec: 'rig-create/parts-verdict-cli@1' });
    testClock.reset();
    expect(cli(['interview', '--check', '--json'], dir, gitEnv()).code).toBe(0);
  });

  test.each(['unapproved', 'malformed', 'stale'])('removed file route refuses %s evidence before reading or writing', (kind) => {
    const dir = fixture();
    const file = join(dir, EXAMPLE_VERDICT);
    const verdict = JSON.parse(readFileSync(file, 'utf8')) as JsonObject;
    if (kind === 'malformed') writeFileSync(file, '{');
    else if (kind === 'unapproved') { verdict.status = 'needs-work'; writeFileSync(file, JSON.stringify(verdict)); }
    else {
      const source = obj(arr(obj(verdict.source).files)[0]);
      writeFileSync(join(dir, EXAMPLE_VERDICT, '..', source.path as string), 'changed');
    }
    const before = readFileSync(join(dir, 'project.json'));
    const r = cli(['signoff', 'parts-review', '--by', 'user', '--evidence', EXAMPLE_VERDICT, '--verbatim-file', input(dir)], dir, gitEnv());
    expect(r.code).toBe(2);
    expect(r.stderr).toContain('PARTS_VERDICT_FILE_ROUTE_REMOVED');
    expect(readFileSync(join(dir, 'project.json'))).toEqual(before);
  });

  test('evidence is required only at parts-review', () => {
    const dir = fixture();
    const before = readFileSync(join(dir, 'project.json'));
    const retired = cli(['signoff', 'parts-review', '--by', 'user'], dir, gitEnv());
    expect(retired.code).toBe(2);
    expect(retired.stderr).toContain('NUMBERED_WRITER_REMOVED');
    const withoutReceipt = fixture(p => { p.review_acts = []; });
    expect(() => seedStoredPartsSignoff(withoutReceipt, 'receipt-fixture', { by: 'user', at: testClock.now(), verbatim: words }))
      .toThrow(expect.objectContaining({ code: 'PARTS_VERDICT_RECEIPT_REQUIRED' }));
    expect(cli(['signoff', 'rig-review', '--by', 'user', '--evidence', EXAMPLE_VERDICT], dir, gitEnv()).code).toBe(2);
    expect(readFileSync(join(dir, 'project.json'))).toEqual(before);
  });

  test('historical execution signatures still check against their original step and stage', () => {
    const dir = fixture();
    const project = read(dir);
    const signatures = arr(project.signoffs).map(obj);
    expect(signatures).toEqual(expect.arrayContaining([
      expect.objectContaining({ stage: 'rigging', checkpoint: 'constraints' }),
      expect.objectContaining({ stage: 'parts', checkpoint: 'assemble' }),
    ]));
    expect(checkProject(dir).refusals).toEqual([]);
    const index = signatures.findIndex(s => s.checkpoint === 'assemble');
    signatures[index]!.checkpoint = 'missing';
    expect(checkProject(dir, project).refusals).toContainEqual(expect.objectContaining({
      code: 'SIGNOFF_UNKNOWN_CHECKPOINT', path: `signoffs[${index}]`,
    }));
  });

  test.each([
    { label: '--checkpoint x', stage: 'parts', flags: ['--checkpoint', 'assemble'] },
    { label: '--checkpoint=x', stage: 'rigging', flags: ['--checkpoint=constraints'] },
    { label: '--checkpoint=', stage: 'post-interview', flags: ['--checkpoint='] },
    { label: '--checkpoint=x --checkpoint=y', stage: 'rigging', flags: ['--checkpoint=constraints', '--checkpoint=assemble'] },
    { label: '--checkpoint x --steps x', stage: 'rigging', flags: ['--checkpoint', 'constraints', '--steps', 'constraints'] },
  ])('refuses $label with SIGNOFF_CHECKPOINT_REMOVED before writing', ({ stage, flags }) => {
    const dir = fixture();
    const before = readFileSync(join(dir, 'project.json'));
    let thrown: unknown;
    try {
      signoffCommand([stage, dir, ...flags, '--by', 'user', '--verbatim-file', input(dir)]);
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(Refusal);
    expect((thrown as Refusal).code).toBe('SIGNOFF_CHECKPOINT_REMOVED');
    expect((thrown as Refusal).exitCode).toBe(USAGE_EXIT);
    expect(readFileSync(join(dir, 'project.json'))).toEqual(before);
  });
});
