import { expect, test } from 'bun:test';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { EXAMPLE_NOW, EXAMPLE_SOURCE_DATE_EPOCH } from '../scripts/example-time.ts';
import type { Finding } from '../src/check.ts';
import { sha256 } from '../src/current.ts';
import { interviewCommand } from '../src/interview.ts';
import { shellWord } from '../src/job-acts.ts';
import { nextCommand, type NextReport } from '../src/next.ts';
import { recordCommand } from '../src/record.ts';

const example = join(import.meta.dir, '../templates/example-current');
const partsBin = join(import.meta.dir, '../node_modules/@rig-c/parts/bin/rig-parts.cjs');
const partsConfig = 'specs/rig/assemble.json';
const rigConfig = 'specs/rig/config.json';
const allOutputs = ['current.parts', 'current.rig', 'current.motion', 'current.direction'];

function fixture(run: (dir: string) => void): void {
  const dir = mkdtempSync(join(tmpdir(), 'create-config-staleness-'));
  try {
    cpSync(example, dir, { recursive: true });
    run(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function reports(dir: string, refusals: string[]) {
  const check = interviewCommand(['--check', dir, '--json'], EXAMPLE_NOW);
  const next = nextCommand([dir, '--json'], EXAMPLE_NOW);
  const checked = JSON.parse(check.stdout) as { warnings: Finding[]; refusals: Finding[] };
  expect(checked.refusals.map(finding => finding.code)).toEqual(refusals);
  expect(check.exit).toBe(refusals.length ? 1 : 0);
  expect(next.exit).toBe(0);
  return [checked.warnings, (JSON.parse(next.stdout) as { warnings?: Finding[] }).warnings ?? []];
}

function expectConfigFindings(dir: string, edited: string, stale: string[], unaffected: string[], refusals: string[] = []) {
  const warningsByCommand = reports(dir, refusals);
  for (const warnings of warningsByCommand) {
    expect(warnings.filter(w => w.code === 'OUTPUT_STALE').map(w => w.path)).toEqual(stale);
    const kept = warnings.filter(w => w.code === 'OUTPUT_CONFIG_UNAFFECTED');
    expect(kept.map(w => w.path)).toEqual(unaffected);
    for (const finding of kept) {
      expect(finding.message).toContain(edited);
      expect(finding.message).toContain('does not affect this output');
    }
  }
  return warningsByCommand;
}

function runParts(dir: string, args: string[]): void {
  const env = { ...process.env, SOURCE_DATE_EPOCH: EXAMPLE_SOURCE_DATE_EPOCH };
  const result = Bun.spawnSync([process.execPath, partsBin, ...args], { cwd: dir, env, stdout: 'pipe', stderr: 'pipe' });
  expect(result.exitCode, `${result.stderr.toString()}\n${result.stdout.toString()}`).toBe(0);
}

function assembleWithSharedConfig(dir: string): string {
  const stage = 'outputs/parts.next';
  runParts(dir, ['assemble', '--source', 'inputs/painting.png', '--full', 'derived/layers', '--config', rigConfig, '--out', stage]);
  runParts(dir, ['check-parts', '--parts', `${stage}/rig`, '--out', `${stage}/check`]);
  const recorded = recordCommand(['parts', dir, '--from', stage, '--config', rigConfig], EXAMPLE_NOW);
  expect(recorded.exit, recorded.stdout).toBe(0);
  const run = JSON.parse(readFileSync(join(dir, 'outputs/parts/run.json'), 'utf8')) as { config: { sha256: string } };
  expect(run.config.sha256).toBe(sha256(readFileSync(join(dir, rigConfig))));
  return run.config.sha256;
}

test('#1448 shared config edits follow the recorded assembly and rig inputs', () => {
  fixture(dir => {
    const originalHash = assembleWithSharedConfig(dir);
    const file = join(dir, rigConfig);
    const original = readFileSync(file, 'utf8');
    const config = JSON.parse(original) as { bones: { at: number[] }[]; seethrough: { resolution: number } };
    config.bones[0]!.at[0] = config.bones[0]!.at[0]! + 1;
    writeFileSync(file, JSON.stringify(config));
    expect(sha256(readFileSync(file))).not.toBe(originalHash);
    expectConfigFindings(dir, rigConfig, allOutputs.slice(1), ['current.parts']);

    const inside = JSON.parse(original) as typeof config;
    inside.seethrough.resolution *= 2;
    writeFileSync(file, JSON.stringify(inside));
    for (const warnings of expectConfigFindings(dir, rigConfig, allOutputs, [])) {
      expect(warnings).toContainEqual(expect.objectContaining({
        code: 'OUTPUT_STALE', path: 'current.parts', message: expect.stringContaining('seethrough.resolution'),
      }));
    }
  });
});

test('#1448 split configs compare each recorded path to its own digest', () => {
  fixture(dir => {
    const file = join(dir, rigConfig);
    const original = readFileSync(file, 'utf8');
    expectConfigFindings(dir, rigConfig, [], []);

    const rig = JSON.parse(original) as { bones: { at: number[] }[] };
    rig.bones[0]!.at[0] = rig.bones[0]!.at[0]! + 1;
    writeFileSync(file, JSON.stringify(rig));
    expectConfigFindings(dir, rigConfig, allOutputs.slice(1), ['current.parts']);

    writeFileSync(file, original);
    const assemble = join(dir, partsConfig);
    const assembly = JSON.parse(readFileSync(assemble, 'utf8')) as { bones?: typeof rig.bones };
    assembly.bones = rig.bones;
    writeFileSync(assemble, JSON.stringify(assembly));
    // The example's historical Parts signoff independently seals this config's bytes.
    expectConfigFindings(dir, partsConfig, [], allOutputs, ['STRUCTURE_DECISIONS_INVALID']);
  });
});

function editRigWithMesh(dir: string) {
  const file = join(dir, rigConfig);
  type Config = { meshes: Record<string, unknown>; regions: Record<string, string>; bones: { at: number[] }[] };
  const config = JSON.parse(readFileSync(file, 'utf8')) as Config;
  const meshExample = JSON.parse(readFileSync(join(example, '../example-composed-clip/inputs/rig/config.json'), 'utf8')) as Config;
  config.meshes.torso = meshExample.meshes.torso;
  delete config.regions.torso;
  const edited = JSON.stringify(config);
  writeFileSync(file, edited);
  return { file, config, edited };
}

function installTestBins(dir: string): void {
  const bin = join(dir, 'node_modules/.bin');
  mkdirSync(bin, { recursive: true });
  for (const tool of ['rig-parts', 'rigc']) symlinkSync(join(import.meta.dir, '../node_modules/.bin', tool), join(bin, tool));
  const cli = [process.execPath, join(import.meta.dir, 'cli-at.ts'), new Date(EXAMPLE_NOW).toISOString()].map(shellWord).join(' ');
  writeFileSync(join(bin, 'rig-create'), `#!/bin/sh\nexec ${cli} "$@"\n`, { mode: 0o700 });
}

function printedRigMove(dir: string): string {
  const text = nextCommand([dir], EXAMPLE_NOW).stdout;
  const line = text.split('\n').find(value => value.includes('(current.rig -> current.rig) '));
  expect(line, text).toBeString();
  return line!.split('(current.rig -> current.rig) ')[1]!;
}

function runPrinted(dir: string, command: string) {
  const node = Bun.which('node');
  const env = { ...process.env, PATH: [dirname(process.execPath), ...(node ? [dirname(node)] : []), '/usr/bin', '/bin'].join(delimiter),
    SOURCE_DATE_EPOCH: EXAMPLE_SOURCE_DATE_EPOCH };
  return Bun.spawnSync(['/bin/sh', '-c', command], { cwd: dirname(dir), env, stdout: 'pipe', stderr: 'pipe' });
}

test('#1536 next prints a runnable fresh rebuild for a split rig with meshes', () => {
  fixture(dir => {
    editRigWithMesh(dir);
    installTestBins(dir);
    const before = readFileSync(join(dir, 'project.json'));
    const raw = JSON.parse(nextCommand([dir, '--json'], EXAMPLE_NOW).stdout) as NextReport;
    const move = raw.moves.find(item => item.field === 'current.rig');
    expect(move?.command).toBeNull();
    expect(readFileSync(join(dir, 'project.json'))).toEqual(before);
    const printed = printedRigMove(dir);
    expect(move?.runnable_command).toBe(printed);
    expect(printed).toContain('bun x --no-install rig-parts rig');
    const result = runPrinted(dir, printed);
    expect(result.exitCode, `${result.stdout}\n${result.stderr}`).toBe(0);
    expect(existsSync(join(dir, 'outputs/rig.next'))).toBe(false);
    const after = JSON.parse(nextCommand([dir, '--json'], EXAMPLE_NOW).stdout) as NextReport;
    expect(after.warnings).not.toContainEqual(expect.objectContaining({ code: 'OUTPUT_STALE', path: 'current.rig' }));
    expect(after.moves.length).toBeGreaterThan(0);
  });
});

test('#1536 next prints record rig even when staged verification finds a problem', () => {
  fixture(dir => {
    const stage = 'outputs/rig.next';
    const parts = 'outputs/parts/rig';
    const projectPath = join(dir, 'project.json');
    const before = readFileSync(projectPath);
    const { file: configPath, config, edited } = editRigWithMesh(dir);
    installTestBins(dir);

    const next = () => {
      const result = nextCommand([dir, '--json'], EXAMPLE_NOW);
      expect(result.exit, result.stderr).toBe(0);
      return JSON.parse(result.stdout) as NextReport;
    };
    const rigMove = () => next().moves.find(move => move.field === 'current.rig');
    const expectPreserved = (detail: string) => {
      const move = rigMove();
      expect(move?.command).toBeNull();
      expect(move?.act).toContain(`Inspect and preserve the occupied ${stage}`);
      expect(move?.act).toContain(detail);
      expect(move?.runnable_command).toContain('bun x --no-install rig-create record rig');
    };

    runParts(dir, ['rig', '--config', rigConfig, '--parts', parts, '--out', stage]);
    expectPreserved('check/check-run.json is missing');
    const beforeCheck = runPrinted(dir, printedRigMove(dir));
    expect(beforeCheck.exitCode).not.toBe(0);
    expect(`${beforeCheck.stdout}\n${beforeCheck.stderr}`).toContain('RECORD_RUN_INVALID');
    expect(readFileSync(projectPath)).toEqual(before);
    runParts(dir, ['check', '--rig', stage, '--parts', parts, '--source', 'inputs/painting.png',
      '--requirements', 'specs/rig/interview-requirements.json', '--out', `${stage}/check`,
      '--page-edges', 'free', '--pack-shape', 'polygon', '--no-extremes']);

    const checkPath = join(dir, stage, 'check');
    const retainedCheck = join(dir, 'outputs', 'checked-edited-rig');
    renameSync(checkPath, retainedCheck);
    cpSync(join(dir, 'outputs/rig/check'), checkPath, { recursive: true });
    expectPreserved('does not bind the staged rig and build files');
    rmSync(checkPath, { recursive: true });
    renameSync(retainedCheck, checkPath);

    const unrelated = join(dir, stage, 'unrelated.json');
    cpSync(join(dir, stage, 'rig.json'), unrelated);
    expectPreserved('must bind every staged producer file');
    rmSync(unrelated);

    config.bones[0]!.at[0] = config.bones[0]!.at[0]! + 1;
    writeFileSync(configPath, JSON.stringify(config));
    expectPreserved('must be a rig receipt for the current bytes');
    const mismatch = runPrinted(dir, printedRigMove(dir));
    expect(mismatch.exitCode).not.toBe(0);
    expect(`${mismatch.stdout}\n${mismatch.stderr}`).toContain('RECORD_CONFIG_MISMATCH');
    expect(readFileSync(projectPath)).toEqual(before);
    writeFileSync(configPath, edited);

    expect(next().warnings).toContainEqual(expect.objectContaining({ code: 'OUTPUT_STALE', path: 'current.rig' }));
    expect(rigMove()).toMatchObject({
      command: `rig-create record rig ${shellWord(dir)} --from ${stage} --config ${rigConfig}`,
      act: expect.stringContaining(`Record the checked rig in ${stage}`),
    });
    expect(readFileSync(projectPath)).toEqual(before);

    const recorded = runPrinted(dir, printedRigMove(dir));
    expect(recorded.exitCode, `${recorded.stdout}\n${recorded.stderr}`).toBe(0);
    expect(existsSync(join(dir, stage))).toBe(false);
    expect(next().warnings).not.toContainEqual(expect.objectContaining({ code: 'OUTPUT_STALE', path: 'current.rig' }));
    const project = JSON.parse(readFileSync(projectPath, 'utf8')) as { current: { rig: { built_from: unknown[] } } };
    expect(project.current.rig.built_from).toContainEqual({ path: rigConfig, sha256: sha256(readFileSync(configPath)) });
  });
});
