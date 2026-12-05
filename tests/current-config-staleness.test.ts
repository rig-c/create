import { expect, test } from 'bun:test';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { EXAMPLE_ANCHOR, EXAMPLE_NOW, EXAMPLE_SOURCE_DATE_EPOCH } from '../scripts/example-time.ts';
import type { Finding } from '../src/check.ts';
import { sha256 } from '../src/current.ts';
import { interviewCommand } from '../src/interview.ts';
import { shellWord } from '../src/job-acts.ts';
import { nextCommand, type NextReport } from '../src/next.ts';
import { recordCommand } from '../src/record.ts';
import type { Json } from '../src/templates.ts';
import { run, tempDir } from './helpers.ts';

const example = join(import.meta.dir, '../templates/example-current');
const partsBin = join(import.meta.dir, '../node_modules/@rig-c/parts/bin/rig-parts.cjs');
const partsConfig = 'specs/rig/assemble.json';
const rigConfig = 'specs/rig/config.json';
const rigStage = 'outputs/rig.next';
const rigParts = 'outputs/parts/rig';
const rigCheck = `${rigStage}/check`;
const painting = 'inputs/painting.png';
const requirements = 'specs/rig/interview-requirements.json';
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
  const cli = [process.execPath, join(import.meta.dir, 'cli-at.ts')].map(shellWord).join(' ');
  writeFileSync(join(bin, 'rig-create'), `#!/bin/sh\nexec ${cli} "$RIG_CREATE_TEST_CLI_AT" "$@"\n`, { mode: 0o700 });
}

function runCreate(cwd: string, args: string[], now = EXAMPLE_NOW, path = process.env.PATH ?? '') {
  return run([process.execPath, join(import.meta.dir, 'cli-at.ts'), new Date(now).toISOString(), ...args], cwd,
    { ...process.env, PATH: path });
}

function printedMove(text: string, field: string): string {
  const label = `(${field} -> ${field}) `;
  const line = text.split('\n').find(value => value.includes(label));
  expect(line, text).toBeString();
  return line!.slice(line!.indexOf(label) + label.length);
}

function printedRigMove(dir: string): string {
  const { code, stdout, stderr } = runCreate(dir, ['next', dir]);
  expect(code, stderr).toBe(0);
  return printedMove(stdout, 'current.rig');
}

function runPrinted(dir: string, command: string, now = EXAMPLE_NOW) {
  const node = Bun.which('node');
  const env = { ...process.env, PATH: [dirname(process.execPath), ...(node ? [dirname(node)] : []), '/usr/bin', '/bin'].join(delimiter),
    SOURCE_DATE_EPOCH: EXAMPLE_SOURCE_DATE_EPOCH, RIG_CREATE_TEST_CLI_AT: new Date(now).toISOString() };
  return Bun.spawnSync(['/bin/sh', '-c', command], { cwd: dirname(dir), env, stdout: 'pipe', stderr: 'pipe' });
}

function nextReport(dir: string): NextReport {
  const result = nextCommand([dir, '--json'], EXAMPLE_NOW);
  expect(result.exit, result.stderr).toBe(0);
  return JSON.parse(result.stdout) as NextReport;
}

function printedRigCommand(dir: string, tool: string): string {
  const move = nextReport(dir).moves.find(item => item.field === 'current.rig');
  const printed = printedRigMove(dir);
  expect(move?.runnable_command ?? move?.command).toBe(printed);
  expect(printed).toContain(tool);
  return printed;
}

function runPrintedSuccessfully(dir: string, command: string, now = EXAMPLE_NOW): void {
  const result = runPrinted(dir, command, now);
  expect(result.exitCode, `${command}\n${result.stdout}\n${result.stderr}`).toBe(0);
}

function expectGreenRigCheck(dir: string): void {
  const report = JSON.parse(readFileSync(join(dir, rigCheck, 'check.json'), 'utf8'));
  expect(report).toMatchObject({ PASS: true });
  const receipt = JSON.parse(readFileSync(join(dir, rigCheck, 'check-run.json'), 'utf8'));
  expect(receipt).toMatchObject({ command: 'check' });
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

test('#1536/#1546 next prints check then record after rebuilding into an occupied rig stage', () => {
  fixture(dir => {
    const projectPath = join(dir, 'project.json');
    const before = readFileSync(projectPath);
    const rigArgs = ['rig', '--config', rigConfig, '--parts', rigParts, '--out', rigStage];
    runParts(dir, rigArgs);
    const runPath = join(dir, rigStage, 'run.json');
    const originalRun = readFileSync(runPath);
    const { file: configPath, config, edited } = editRigWithMesh(dir);
    runParts(dir, rigArgs);
    expect(readFileSync(runPath)).not.toEqual(originalRun);
    expect(existsSync(join(dir, rigCheck, 'check-run.json'))).toBe(false);
    installTestBins(dir);

    const directRecord = ['record', 'rig', dir, '--from', rigStage, '--config', rigConfig];
    const earlyRecord = runCreate(dir, directRecord);
    expect(earlyRecord.code).toBe(1);
    expect(earlyRecord.stderr).toContain('RECORD_RUN_INVALID');
    expect(earlyRecord.stderr).toContain(`${rigCheck}/build/run.json`);
    expect(earlyRecord.stderr).toContain(`rig-parts check --rig ${rigStage}`);
    expect(earlyRecord.stderr).toContain(`--out ${rigCheck}`);
    expect(readFileSync(projectPath)).toEqual(before);

    const check = printedRigCommand(dir, 'rig-parts check ');
    expect(check).not.toContain('rig-create record rig ');
    for (const arg of [`--rig ${rigStage}`, `--parts ${rigParts}`, `--source ${painting}`,
      `--requirements ${requirements}`, `--out ${rigCheck}`, '--page-edges free', '--pack-shape polygon', '--no-extremes']) {
      expect(check).toContain(arg);
    }
    runPrintedSuccessfully(dir, check);
    expectGreenRigCheck(dir);
    expect(readFileSync(projectPath)).toEqual(before);

    const rigMove = () => nextReport(dir).moves.find(move => move.field === 'current.rig');
    const expectPreserved = (detail: string) => {
      const move = rigMove();
      expect(move?.command).toBeNull();
      expect(move?.runnable_command).toContain('bun x --no-install rig-create record rig');
      expect(move?.act).toContain(`Inspect and preserve the occupied ${rigStage}`);
      expect(move?.act).toContain(detail);
      expect(readFileSync(projectPath)).toEqual(before);
    };

    const checkPath = join(dir, rigCheck);
    const retainedCheck = join(dir, 'outputs', 'checked-edited-rig');
    renameSync(checkPath, retainedCheck);
    cpSync(join(dir, 'outputs/rig/check'), checkPath, { recursive: true });
    expectPreserved('does not bind the staged rig and build files');
    rmSync(checkPath, { recursive: true });
    renameSync(retainedCheck, checkPath);

    const unrelated = join(dir, rigStage, 'unrelated.json');
    cpSync(join(dir, rigStage, 'rig.json'), unrelated);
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

    expect(nextReport(dir).warnings).toContainEqual(expect.objectContaining({ code: 'OUTPUT_STALE', path: 'current.rig' }));
    expect(rigMove()).toMatchObject({
      command: `rig-create record rig ${shellWord(dir)} --from ${rigStage} --config ${rigConfig}`,
      act: expect.stringContaining(`Record the checked rig in ${rigStage}`),
    });
    expect(readFileSync(projectPath)).toEqual(before);

    runPrintedSuccessfully(dir, printedRigCommand(dir, 'rig-create record rig '));
    expect(existsSync(join(dir, rigStage))).toBe(false);
    expect(nextReport(dir).warnings ?? []).not.toContainEqual(expect.objectContaining({ code: 'OUTPUT_STALE', path: 'current.rig' }));
    const project = JSON.parse(readFileSync(projectPath, 'utf8')) as { current: { rig: { built_from: unknown[] } } };
    expect(project.current.rig.built_from).toContainEqual({ path: rigConfig, sha256: sha256(readFileSync(configPath)) });
  });
});

test('#1546 next prints check then record after the first rig build', () => {
  const root = tempDir('create-first-rig-');
  const dir = join(root, 'project');
  // Block repository setup after the init writer creates the project.
  const noGitBin = join(root, 'no-git-bin');
  mkdirSync(noGitBin);
  writeFileSync(join(noGitBin, 'git'), '#!/bin/sh\nexit 1\n', { mode: 0o700 });
  let now = EXAMPLE_ANCHOR + 1000;
  const initialized = runCreate(root, [
    'init', dir, '--no-install', '--owner-language', 'en', '--painting', join(example, painting),
    '--origin', 'Synthetic geometric painting.', '--projects-root', root,
  ], now, noGitBin);
  expect(initialized.code).toBe(1);
  expect(initialized.stderr).toContain('INIT_GIT_FAILED');
  installTestBins(dir);

  const create = (...args: string[]) => {
    const result = runCreate(dir, args, now += 1000);
    expect(result.code, `${args.join(' ')}\n${result.stdout}\n${result.stderr}`).toBe(0);
  };
  const write = (path: string, content: string) => {
    const file = join(dir, path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, content);
    return path;
  };
  const plan = (step: string, line: string) =>
    create('plan', 'propose', step, '.', '--by', 'agent', '--file', write(`plans/${step}.md`, `${line}\n`));
  const decide = (id: string, value: Json, quote: string) => create('interview-decision', id, '.', '--by', 'agent',
    '--reasoning-file', write('scratch/reason.txt', 'Follow the proposed synthetic plan.\n'),
    '--value-file', write('scratch/value.json', JSON.stringify(value)), '--plan-quote-file', write('scratch/quote.txt', quote));

  plan('parts', 'Build a standing idle character. Use core projection and keep the synthetic painted outlines.');
  decide('rig_type', 'character.idle', 'Build a standing idle character.');
  const assembleNext = runCreate(dir, ['next', dir], now);
  expect(assembleNext.code, assembleNext.stderr).toBe(0);
  expect(assembleNext.stdout).toContain('Core uses the part mask as its boundary.');
  expect(assembleNext.stdout).toContain('Visible follows the painting rim and can include backdrop pixels.');
  const assemble = printedMove(assembleNext.stdout, 'interview.waypoints[assemble].guide');
  expect(assemble).toContain('rig-create interview-decision assemble ');
  const assembleCommand = assemble
    .replace("'<why.md>'", shellWord(write('scratch/reason.txt', 'Follow the proposed synthetic plan.\n')))
    .replace("'<value.json>'", shellWord(write('scratch/value.json', JSON.stringify({ project: 'core' }))))
    .replace("'<plan sentence>'", shellWord(write('scratch/quote.txt', 'Use core projection and keep the synthetic painted outlines.')));
  runPrintedSuccessfully(dir, assembleCommand, now += 1000);
  for (const step of ['seethrough', 'assemble']) create('plan', 'add', step, '.', '--by', 'agent');

  mkdirSync(join(dir, dirname(rigConfig)), { recursive: true });
  for (const spec of [partsConfig, rigConfig, requirements]) cpSync(join(example, spec), join(dir, spec));
  cpSync(join(example, 'inputs/layers'), join(dir, 'inputs/layers'), { recursive: true });
  runParts(dir, ['layers', 'inputs/layers']);
  create('derived', 'add', '.', '--source', painting, '--file', 'inputs/layers');
  cpSync(join(dir, 'inputs/layers'), join(dir, 'derived/layers'), { recursive: true });
  runParts(dir, ['assemble', '--source', painting, '--full', 'derived/layers', '--config', partsConfig, '--out', 'outputs/parts.next']);
  runParts(dir, ['check-parts', '--parts', 'outputs/parts.next/rig', '--out', 'outputs/parts.next/check']);
  create('record', 'parts', '.', '--from', 'outputs/parts.next', '--config', partsConfig);
  create('structure-snapshot', '.');
  create('advance', 'rigging', '.', '--retain-parts-check', 'evidence/parts-check.json');

  plan('rigging', 'Keep the painted view. Keep the torso rigid.');
  plan('motion', 'Give the body a four-second breathing loop.');
  decide('turn', { mode: 'fixed' }, 'Keep the painted view.');
  decide('meshes', {}, 'Keep the torso rigid.');
  for (const step of ['bones', 'meshes', 'constraints', 'motion']) {
    create('plan', 'add', step, '.', '--by', 'agent', ...(step === 'constraints' ? ['--no-physics-required'] : []));
  }
  create('advance', 'motion', '.');

  const projectPath = join(dir, 'project.json');
  const before = readFileSync(projectPath);
  expect(JSON.parse(before.toString()).current.rig).toBeUndefined();
  expect(existsSync(join(dir, rigStage))).toBe(false);

  const rigFile = join(dir, rigConfig);
  // These rig-only sections stand in for the reviewed proposal. Derive the
  // assembly inputs separately, following the advice for a missing rig config.
  const { bones, meshes, regions, motion, requirements: rigRequirements } = JSON.parse(readFileSync(rigFile, 'utf8'));
  rmSync(rigFile);
  const json = runCreate(dir, ['next', dir, '--json'], now);
  expect(json.code, json.stderr).toBe(0);
  const report = JSON.parse(json.stdout) as NextReport;
  const advice = report.moves.find(item => item.field === 'current.rig')?.act ?? '';
  const plain = runCreate(dir, ['next', dir], now);
  expect(plain.code, plain.stderr).toBe(0);
  const command = printedMove(plain.stdout, 'current.rig');
  expect(command).toContain("rig-parts rig --config '<rig-config.json>'");
  const assembly = JSON.parse(readFileSync(join(dir, partsConfig), 'utf8'));
  expect(assembly.seethrough.resolution).toBeGreaterThan(0);
  const shortList = advice.match(/carry over (.*?) \(/)?.[1];
  const carriedFields = shortList?.split(', ');
  const base = shortList === undefined ? assembly : {
    key: carriedFields?.includes('key') ? assembly.key : undefined,
    assemble: {
      rig_scale: carriedFields?.includes('assemble.rig_scale') ? assembly.assemble.rig_scale : undefined,
      plan: carriedFields?.includes('assemble.plan') ? assembly.assemble.plan : undefined,
    },
  };
  if (shortList === undefined) expect(advice).toContain('Use a copy of the recorded Parts assembly config');
  writeFileSync(rigFile, JSON.stringify({ ...base, bones, meshes, regions, motion, requirements: rigRequirements }));
  runPrintedSuccessfully(dir, command.replace("'<rig-config.json>'", rigConfig), now);
  expect(existsSync(join(dir, rigStage, 'run.json'))).toBe(true);
  expect(existsSync(join(dir, rigCheck, 'check-run.json'))).toBe(false);

  const check = printedRigCommand(dir, 'rig-parts check ');
  expect(check).not.toContain('rig-create record rig ');
  runPrintedSuccessfully(dir, check);
  expectGreenRigCheck(dir);
  expect(readFileSync(projectPath)).toEqual(before);

  runPrintedSuccessfully(dir, printedRigCommand(dir, 'rig-create record rig '));
  expect(existsSync(join(dir, rigStage))).toBe(false);
  const rig = JSON.parse(readFileSync(projectPath, 'utf8')).current.rig;
  expect(rig.built_from).toContainEqual({ path: rigConfig, sha256: sha256(readFileSync(join(dir, rigConfig))) });
}, 30_000);
