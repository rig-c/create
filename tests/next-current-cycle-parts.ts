import { expect, test } from 'bun:test';
import { appendFileSync, cpSync, mkdirSync, readFileSync, realpathSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { delimiter, dirname, join } from 'node:path';
import { EXAMPLE_NOW, EXAMPLE_SOURCE_DATE_EPOCH } from '../scripts/example-time.ts';
import { asArray } from '../src/check.ts';
import { sha256 } from '../src/current.ts';
import { shellWord } from '../src/job-acts.ts';
import { nextCommand, type NextReport } from '../src/next.ts';
import { advanceCommand } from '../src/progress-writers.ts';
import { Refusal } from '../src/refusal.ts';
import { obj } from './fixtures.ts';
import { gitEnv, run, tempDir, treeDigest } from './helpers.ts';
import { readJson } from './next-current-cycle-helpers.ts';

function installClockedCreate(dir: string, at: number): string {
  const bin = join(dir, 'node_modules/.bin');
  mkdirSync(bin, { recursive: true });
  const writer = [process.execPath, join(import.meta.dir, 'cli-at.ts'), new Date(at).toISOString()];
  writeFileSync(join(bin, 'rig-create'), `#!/bin/sh\nexec ${writer.map(shellWord).join(' ')} "$@"\n`, { mode: 0o700 });
  return bin;
}

export function verifyPartsSnapshotLiteral(dir: string, outside: string, at: number) {
  // Copy the writer-produced checkpoint so the main replay can perform its own snapshot write.
  const checkpoint = join(realpathSync(outside), "synthetic actor's parts");
  cpSync(dir, checkpoint, { recursive: true });
  installClockedCreate(checkpoint, at);

  const field = 'current.parts.structure';
  const record = join(checkpoint, 'project.json');
  const before = readFileSync(record);
  const next = () => JSON.parse(nextCommand([checkpoint, '--json'], at).stdout) as NextReport;
  const move = next().moves.find(move => move.field === field);
  const primary = `rig-create structure-snapshot ${shellWord(checkpoint)}`;
  const command = move?.runnable_command;
  if (!command) throw new Error(`next omitted the runnable Parts snapshot: ${JSON.stringify(move)}`);
  expect(move?.command).toBe(primary);
  expect(command).toBe(`(cd ${shellWord(checkpoint)} && bun x --no-install ${primary})`);
  expect(nextCommand([checkpoint], at).stdout).toContain(command);

  const env = { ...gitEnv(), PATH: [dirname(process.execPath), '/usr/bin', '/bin'].join(delimiter) };
  const result = run(['/bin/sh', '-c', command], outside, env);
  expect(result.code, `${result.stdout}\n${result.stderr}`).toBe(0);
  const path = /structure-snapshot: wrote (evidence\/structure\/current-parts\/[a-f0-9]{64}\.json) for current\.parts/.exec(result.stdout)?.[1];
  if (!path) throw new Error(`structure-snapshot did not report a new Parts snapshot: ${result.stdout}`);
  const project = readJson(record);
  expect(readJson(join(checkpoint, path))).toMatchObject({
    schema: 'rig-create/structure-decisions@0',
    target: { subject: 'current.parts', files_sha256: obj(obj(project.current).parts).files_sha256 },
  });
  expect(readFileSync(record)).toEqual(before);
  expect(next().moves.some(move => move.field === field)).toBe(false);
}

/** Rewind the shipped producer receipts to just before the Parts advance. */
function partsBoundary(explicitStatus: boolean) {
  const dir = join(realpathSync(tempDir()), 'example-current');
  cpSync(join(import.meta.dir, '../templates/example-current'), dir, { recursive: true });
  const projectFile = join(dir, 'project.json');
  const project = readJson(projectFile);
  project.stage = 'parts';
  project.advances = [];
  project.signoffs = [];
  project.current = { parts: obj(project.current).parts };
  project.inputs = asArray(project.inputs).filter(row => obj(row).path !== 'inputs/background.png');
  const plan = obj(project.plan);
  const steps = asArray(plan.steps).map(obj).filter(row => row.id === 'seethrough' || row.id === 'assemble');
  plan.steps = explicitStatus ? steps.map(row => ({
    ...row, does: 'Prepare synthetic Parts.', produces: 'Parts evidence.', status: 'done',
  })) : steps;
  delete plan.rigging_drafted_at;
  const interview = obj(project.interview);
  interview.step_plans = asArray(interview.step_plans).filter(row => obj(row).step === 'parts');
  for (const row of asArray(interview.waypoints).map(obj)) {
    if (row.id !== 'seethrough' && row.id !== 'assemble') row.guide = null;
  }
  const post = obj(interview.post);
  post.held = false;
  post.date = null;
  for (const row of asArray(post.items).map(obj)) {
    row.guide = null;
    row.history = [];
  }
  unlinkSync(join(dir, 'evidence/parts-check.json'));
  const projectBytes = Buffer.from(`${JSON.stringify(project, null, 2)}\n`);
  writeFileSync(projectFile, projectBytes);
  const binding = obj(obj(obj(project.current).parts).report);
  const reportFile = join(dir, String(binding.path));
  const reportBytes = readFileSync(reportFile);
  expect(binding.sha256).toBe(sha256(reportBytes));
  const next = () => nextCommand([dir, '--json'], EXAMPLE_NOW).stdout;
  const retainMove = (stdout: string) => (JSON.parse(stdout) as NextReport).moves.find(
    move => move.command?.includes(' --retain-parts-check '),
  );
  return { dir, projectFile, projectBytes, reportFile, reportBytes, next, retainMove,
    part: join(dir, 'outputs/parts/rig/parts/torso.png') };
}

export function registerPartsTests(): void {
  test('#1375 next withholds --retain-parts-check on stale Parts with explicit status rows', () => {
    const { dir, projectFile, projectBytes, reportFile, reportBytes, next, retainMove, part } = partsBoundary(true);
    const before = retainMove(next());
    expect(before?.command).toBe(`rig-create advance rigging ${dir} --retain-parts-check evidence/parts-check.json`);

    const original = readFileSync(part);
    try {
      appendFileSync(part, Buffer.of(0));
      const damagedTree = treeDigest(dir);
      expect(() => advanceCommand(['rigging', dir, '--retain-parts-check', 'evidence/parts-check.json'], EXAMPLE_NOW))
        .toThrow(expect.objectContaining({ code: 'PARTS_CHECK_STALE' }));
      expect(treeDigest(dir)).toEqual(damagedTree);
      const stdout = next();
      const stale = JSON.parse(stdout) as NextReport;
      expect(stale.refusals.map(finding => finding.code), stdout).toEqual(['NEXT_NO_FORWARD_MOVE']);
      const feedbackField = 'interview.step_plans[0].feedback';
      expect(stale.moves).toEqual([expect.objectContaining({
        role: 'agent', field: feedbackField, awaits: feedbackField,
      })]);
      expect(stale.moves[0]?.command?.startsWith(`rig-create plan feedback parts ${shellWord(dir)} --sha256 `)).toBe(true);
      expect(stdout).not.toContain('--retain-parts-check');
      expect(readFileSync(projectFile)).toEqual(projectBytes);
      expect(readFileSync(reportFile)).toEqual(reportBytes);
    } finally {
      writeFileSync(part, original);
    }
    expect(retainMove(next())).toEqual(before);
    expect(readFileSync(projectFile)).toEqual(projectBytes);
    expect(readFileSync(reportFile)).toEqual(reportBytes);
  });

  test('#1375 next prints a runnable Parts rebuild for stale compact rows', () => {
    const { dir, next, retainMove, part } = partsBoundary(false);
    const bin = installClockedCreate(dir, EXAMPLE_NOW);
    symlinkSync(join(import.meta.dir, '../node_modules/.bin/rig-parts'), join(bin, 'rig-parts'));

    const before = retainMove(next());
    const primary = `rig-create advance rigging ${shellWord(dir)} --retain-parts-check evidence/parts-check.json`;
    expect(before?.command).toBe(primary);
    expect(before?.runnable_command).toBe(`(cd ${shellWord(dir)} && bun x --no-install ${primary})`);
    appendFileSync(part, Buffer.of(0));
    const stale = expect.objectContaining({ code: 'OUTPUT_STALE', path: 'current.parts' });
    const stdout = next();
    const report = JSON.parse(stdout) as NextReport;
    expect(report.refusals, stdout).toEqual([]);
    expect(report.warnings ?? [], stdout).toContainEqual(stale);
    expect(retainMove(stdout)).toBeUndefined();
    let refusal: Refusal | undefined;
    try { advanceCommand(['rigging', dir, '--retain-parts-check', 'evidence/parts-check.json'], EXAMPLE_NOW); }
    catch (error) {
      if (!(error instanceof Refusal)) throw error;
      refusal = error;
    }
    expect(refusal?.code).toBe('PLANNED_STEP_INCOMPLETE');
    expect(refusal?.message).toContain('The Layers run is verified. Run the command below and follow the prerequisite or Parts rebuild it reports.');
    const copiedNext = refusal?.message.split('\n').at(-1)?.trim();
    if (!copiedNext) throw new Error('advance omitted the runnable next remedy');
    expect(copiedNext).toBe(`(cd ${shellWord(dir)} && bun x --no-install rig-create next ${shellWord(dir)})`);
    const rebuild = report.moves.find(move => move.field === 'current.parts');
    expect(rebuild).toMatchObject({ role: 'producer', awaits: 'current.parts' });
    const command = rebuild?.runnable_command;
    if (!command) throw new Error(`next omitted the runnable Parts rebuild: ${JSON.stringify(rebuild)}`);
    expect(command.match(/\b(?:rig-parts (?:assemble|check-parts)|rig-create record parts)\b/g)).toEqual([
      'rig-parts assemble', 'rig-parts check-parts', 'rig-create record parts',
    ]);
    const outside = realpathSync(tempDir());
    const node = Bun.which('node');
    const nextEnv = { ...gitEnv(), PATH: [dirname(process.execPath), ...(node ? [dirname(node)] : []), '/usr/bin', '/bin'].join(':') };
    const nextFromRefusal = run(['/bin/sh', '-c', copiedNext], outside, nextEnv);
    expect(nextFromRefusal.code, `${nextFromRefusal.stdout}\n${nextFromRefusal.stderr}`).toBe(0);
    expect(nextFromRefusal.stdout).toContain(command);

    const result = run(['/bin/sh', '-c', command], dir, { ...gitEnv(), SOURCE_DATE_EPOCH: EXAMPLE_SOURCE_DATE_EPOCH });
    expect(result.code, `${result.stdout}\n${result.stderr}`).toBe(0);
    const repaired = next();
    const after = JSON.parse(repaired) as NextReport;
    expect(after.refusals, repaired).toEqual([]);
    expect(after.warnings ?? [], repaired).not.toContainEqual(stale);
    expect(retainMove(repaired)).toMatchObject({
      command: before?.command,
      runnable_command: before?.runnable_command,
    });
  }, 30_000);
}
