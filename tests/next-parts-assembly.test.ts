import { afterEach, expect, test } from 'bun:test';
import { cpSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { delimiter, dirname, join, resolve } from 'node:path';
import { decodePng, encodePng } from '@rig-c/core/plate';
import { checkProject, type CheckReport } from '../src/check.ts';
import { outputSetHash, treeFiles } from '../src/current.ts';
import { PARTS_STEPS } from '../src/stages.ts';
import { freshProjectRecord } from '../src/init.ts';
import { type NextReport } from '../src/next.ts';
import { INPUT_PAINTING_BORDER_SINCE } from '../src/painting-opacity.ts';
import { EXAMPLE_SOURCE_DATE_EPOCH } from '../scripts/example-time.ts';
import { generateExampleParts } from '../scripts/generate-example-parts.ts';
import { testClock } from './clock.ts';
import { arr, obj } from './fixtures.ts';
import { cli, gitEnv, run, tempDir, treeDigest } from './helpers.ts';
import { recordedPartsCheck } from '../src/parts-check.ts';
import type { Json, JsonObject } from '../src/templates.ts';
import { REPO, CHAIN_NOW, sha256, runMainCapture, printedArgs } from './next-test-helpers.ts';

afterEach(() => testClock.reset());

const splitPartsDecisions = [
  { id: 'rig_type', value: 'character.idle', quote: 'Build a standing character with an idle loop.' },
  { id: 'assemble', value: { project: 'core' }, quote: 'Use core projection.' },
];

const splitPartsSteps = ['seethrough', 'assemble'];

function authorBuildPlan(dir: string, phase: 'parts' | 'rigging',
  decisions: ReadonlyArray<{ id: string; value: Json; quote: string }>, steps: readonly string[],
  write: (args: string[]) => void, firstOrder = 1): void {
  mkdirSync(join(dir, 'plans'), { recursive: true });
  const plan = `plans/${phase}.md`;
  writeFileSync(join(dir, plan), `${decisions.map(({ quote }) => quote).join('\n')}\n`);
  write(['plan', 'propose', phase, dir, '--file', plan, '--by', 'agent']);
  const scratch = join(dir, 'scratch');
  mkdirSync(scratch, { recursive: true });
  writeFileSync(join(scratch, 'why.md'), `Use the value stated in the ${phase} plan.\n`);
  for (const { id, value, quote } of decisions) {
    writeFileSync(join(scratch, 'value.json'), JSON.stringify(value));
    writeFileSync(join(scratch, 'quote.txt'), quote);
    write(['interview-decision', id, dir, '--by', 'agent', '--reasoning-file', join(scratch, 'why.md'),
      '--value-file', join(scratch, 'value.json'), '--plan-quote-file', join(scratch, 'quote.txt')]);
  }
  steps.forEach((id, i) => write(['plan', 'add', id, dir, '--by', 'agent', '--phase', 'rig', '--order', String(firstOrder + i),
    '--does', phase === 'parts' ? 'prepare layers' : `prepare ${id}`, '--produces', phase === 'parts' ? 'parts inputs' : 'rig evidence',
    '--rests-on', id, '--bar', phase === 'parts' ? 'parts check passes' : 'rig check passes',
    ...(id === 'constraints' ? ['--no-physics-required'] : [])]));
}

function unlayeredPartsProject(): { dir: string; source: string } {
  const dir = join(tempDir(), 'synthetic-project');
  const source = 'inputs/source.png';
  mkdirSync(join(dir, 'inputs'), { recursive: true });
  writeFileSync(join(dir, source), encodePng(1, 1, Uint8Array.of(220, 220, 220, 255)));
  writeFileSync(join(dir, 'project.json'), JSON.stringify(freshProjectRecord('synthetic-layers', CHAIN_NOW)));
  expect(runMainCapture(['input', 'add', source, dir, '--origin', 'synthetic source', '--painting'], CHAIN_NOW))
    .toMatchObject({ code: 0, stderr: '' });
  authorBuildPlan(dir, 'parts', splitPartsDecisions, splitPartsSteps, args => {
    expect(runMainCapture(args, CHAIN_NOW)).toMatchObject({ code: 0, stderr: '' });
  });
  return { dir, source };
}

test('#1378 next offers a resolution-only authored config when installed Parts accepts it', () => {
  const { dir } = unlayeredPartsProject();
  const parts = join(dir, 'node_modules/@rig-c/parts');
  mkdirSync(join(parts, 'src'), { recursive: true });
  // Vary the selected install's version while sharing its waypoint declaration.
  const load = createRequire(import.meta.url);
  const config = join(dirname(load.resolve('@rig-c/parts/package.json')), 'src/config.ts');
  writeFileSync(join(parts, 'src/config.ts'), `export { CONFIG_SECTIONS } from ${JSON.stringify(config)};\n`);
  const minimal = 'For an authored layered file, use seethrough: { "resolution": N }';
  const guide = 'node_modules/@rig-c/parts/docs/AUTHORING.md, “For artists: your own layered file (issue #359)”';

  function nextMove(field: string) {
    const text = runMainCapture(['next', dir], CHAIN_NOW);
    const json = runMainCapture(['next', dir, '--json'], CHAIN_NOW);
    expect([text.code, json.code]).toEqual([0, 0]);
    const report = JSON.parse(json.stdout) as NextReport;
    expect(report.refusals).toEqual([]);
    const move = report.moves.find(move => move.field === field)!;
    for (const line of move.act.split('\n')) expect(text.stdout).toContain(`    ${line}\n`);
    return move;
  }

  for (const version of ['2.72.0', '2.73.0', '2.74.0']) {
    writeFileSync(join(parts, 'package.json'), JSON.stringify({ name: '@rig-c/parts', version }));
    const move = nextMove('current.parts');
    expect(move.command).toContain("--full '<full-layers>'");
    expect(move.act).toContain('rig-parts inputs and the full See-through pass');
    expect(move.act).toContain(guide);
    const runFields = 'seethrough.resolution, seethrough.steps, seethrough.seed, seethrough.offload';
    if (version === '2.72.0') {
      expect(move.act).toContain(`Set ${runFields}`);
      expect(move.act).not.toContain(minimal);
    } else {
      expect(move.act).toContain(`For a See-through run, set ${runFields}`);
      const authored = move.act.split('\n').find(line => line.startsWith(minimal));
      expect(authored).toContain('at least the longer side of the layered file in pixels and omit --head');
      expect(authored).not.toMatch(/steps|seed|offload/);
    }
  }

  expect(runMainCapture(['step-status', 'seethrough', 'in-progress', dir, '--by', 'agent'], CHAIN_NOW + 1000))
    .toMatchObject({ code: 0, stderr: '' });
  for (const version of ['2.72.0', '2.73.0']) {
    writeFileSync(join(parts, 'package.json'), JSON.stringify({ name: '@rig-c/parts', version }));
    const text = runMainCapture(['next', dir], CHAIN_NOW + 1000);
    const json = runMainCapture(['next', dir, '--json'], CHAIN_NOW + 1000);
    expect([text.code, json.code]).toEqual([0, 0]);
    const report = JSON.parse(json.stdout) as NextReport;
    expect(report.refusals).toEqual([]);
    const move = report.moves.find(move => move.field === 'plan.steps[seethrough]')!;
    expect(move.command).toContain('rig-parts layers --export');
    expect(move.act).toContain('rig-create derived add');
    const printed = text.stdout.split('\n');
    const exported = printed.findIndex(line => line.includes('rig-parts layers --export'));
    expect(exported).toBeGreaterThanOrEqual(0);
    for (const line of move.act.split('\n')) expect(text.stdout).toContain(`    ${line}`);
    expect(text.stdout).toContain('copy it into the project under inputs/');
    expect(text.stdout).toContain("rig-create input add 'inputs/<authored-file.psd>'");
    if (version === '2.72.0') {
      expect(move.act).not.toContain(minimal);
      expect(text.stdout).not.toContain(minimal);
    } else {
      const hint = move.act.split('\n').find(line => line.startsWith(minimal));
      expect(hint).toContain(guide);
      expect(printed.indexOf(`    ${hint}`)).toBeGreaterThan(exported);
    }
  }
});

test('#1342 next advises retaining and binding prepared full layers before assembly', () => {
  const { dir, source } = unlayeredPartsProject();

  function nextAssembly(fullArg: string) {
    const json = runMainCapture(['next', dir, '--json'], CHAIN_NOW);
    const plain = runMainCapture(['next', dir], CHAIN_NOW);
    expect(json).toMatchObject({ code: 0, stderr: '' });
    expect(plain).toMatchObject({ code: 0, stderr: '' });
    const report = JSON.parse(json.stdout) as NextReport;
    expect(report.refusals).toEqual([]);
    const move = report.moves.find(move => move.field === 'current.parts')!;
    expect(move.command).toContain(`rig-parts assemble --source ${source} --full ${fullArg}`);
    expect(plain.stdout).toContain(move.command!);
    for (const line of move.act.split('\n')) expect(plain.stdout).toContain(`\n    ${line}`);
    return move;
  }

  function bindLayers(path: string) {
    expect(runMainCapture(['derived', 'add', dir, '--source', source, '--file', path], CHAIN_NOW))
      .toMatchObject({ code: 0, stderr: '' });
  }

  const placeholder = nextAssembly("'<full-layers>'");
  expect(placeholder.act).not.toContain('derived add');
  mkdirSync(join(dir, 'derived/layers'), { recursive: true });
  writeFileSync(join(dir, 'derived/layers/layers.json'), '{}\n');
  const generated = nextAssembly('derived/layers');
  expect(generated.act).toContain('cannot be regenerated');
  expect(generated.act).toContain('store the contents of derived/layers in inputs/layers first');
  expect(generated.act.split('\n').at(-1)).toStartWith('rig-create derived add ');
  expect(generated.act).toContain(`--source ${source} --file inputs/layers`);
  bindLayers('derived/layers');
  expect(nextAssembly('derived/layers')).toEqual({ ...generated, act: generated.act.split('\nIf these layers')[0] });

  cpSync(join(dir, 'derived/layers'), join(dir, 'inputs/layers'), { recursive: true });
  const retained = nextAssembly('inputs/layers');
  expect(retained.act).toContain('rig-create derived add ');
  expect(retained.act).toContain(`--source ${source} --file inputs/layers`);
  expect(retained.act).not.toContain('derived/layers');
  bindLayers('./inputs//layers/');
  expect(nextAssembly('inputs/layers')).toEqual({ ...retained, act: retained.act.split('\nIf these layers')[0] });
});

test('#1356 check and next keep the original painting while split Parts producers use a recorded opaque copy', () => {
  const root = realpathSync(tempDir());
  const dir = join(root, 'project');
  const fixture = join(root, 'producer');
  const source = 'inputs/painting.png';
  const recovery = 'inputs/painting opaque.png';
  const warning = 'INPUT_PAINTING_BORDER_TRANSPARENT';
  const assembleConfig = 'specs/rig/assemble.json';
  const partsRoot = 'outputs/parts/rig';
  const partsCheck = 'evidence/parts-check.json';
  const env = gitEnv({ name: 'Test User', email: 'test@example.com' });
  const producerEnv = { ...env, SOURCE_DATE_EPOCH: EXAMPLE_SOURCE_DATE_EPOCH,
    PATH: `${join(REPO, 'node_modules/.bin')}${delimiter}${env.PATH ?? ''}` };
  const gitKeys = [...new Set([...Object.keys(process.env), ...Object.keys(env)])].filter(name => name.startsWith('GIT_'));
  const savedGitEnv = gitKeys.map(name => process.env[name]);
  const setGitEnv = (values: (string | undefined)[]) => gitKeys.forEach((name, index) => {
    const value = values[index];
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  });
  const fixtureGitEnv = gitKeys.map(name => env[name]);
  let now = CHAIN_NOW;
  const create = (args: string[]) => {
    setGitEnv(fixtureGitEnv);
    try {
      const result = runMainCapture(args, now += 1000);
      expect(result).toMatchObject({ code: 0 });
      return result;
    } finally {
      setGitEnv(savedGitEnv);
    }
  };
  const produce = (...args: string[]) => {
    expect(run([process.execPath, join(REPO, 'node_modules/@rig-c/parts/bin/rig-parts.cjs'), ...args], dir, producerEnv))
      .toMatchObject({ code: 0 });
  };
  const read = (path: string) => JSON.parse(readFileSync(join(dir, path), 'utf8')) as JsonObject;
  const next = () => {
    const report = JSON.parse(create(['next', dir, '--json']).stdout) as NextReport;
    expect(report.refusals).toEqual([]);
    return report;
  };
  const producerCommand = (report: NextReport, kind: 'parts' | 'rig', verb: string) => {
    const move = report.moves.find(move => move.field === `current.${kind}` && move.role === 'producer');
    expect(move?.command).toContain(` && rig-parts ${verb} `);
    return move!.command!;
  };
  const producerArgs = (command: string) => {
    expect(command).toMatch(/^\(cd .*\)$/);
    const [cd, cwd, and, parts, ...args] = printedArgs(command.slice(1, -1));
    expect([cd, cwd, and, parts]).toEqual(['cd', dir, '&&', 'rig-parts']);
    return args;
  };
  const assertSource = (args: string[], expected: string) => {
    expect(args.filter(arg => arg === '--source')).toHaveLength(1);
    expect(args[args.indexOf('--source') + 1]).toBe(expected);
  };

  generateExampleParts(fixture);
  const opaque = readFileSync(join(fixture, 'painting.png'));
  const { width, height, data } = decodePng(opaque);
  const alpha = (x: number, y: number) => (y * width + x) * 4 + 3;
  const border = data.slice();
  border[alpha(width - 1, 12)] = 0;
  const original = Buffer.from(encodePng(width, height, border));
  writeFileSync(join(root, 'painting.png'), original);
  testClock.set(Date.parse(INPUT_PAINTING_BORDER_SINCE) - 1);
  const initialized = cli(['init', dir, '--no-install', '--owner-language', 'en', '--painting',
    join(root, 'painting.png'), '--origin', 'Synthetic geometric painting'], root, env);
  expect(initialized).toMatchObject({ code: 0, stderr: expect.stringContaining(warning) });
  authorBuildPlan(dir, 'parts', splitPartsDecisions, splitPartsSteps, create);
  mkdirSync(join(dir, 'specs/rig'), { recursive: true });
  cpSync(join(fixture, 'config.json'), join(dir, assembleConfig));
  cpSync(join(fixture, 'layers'), join(dir, 'inputs/layers'), { recursive: true });
  const input = read('project.json').inputs;

  const inspect = (expected: string, unresolved: boolean) => {
    const bytes = readFileSync(join(dir, 'project.json'));
    const report = next();
    const checked = JSON.parse(create(['interview', '--check', dir, '--json']).stdout) as CheckReport;
    const plainNext = create(['next', dir]).stdout;
    const plainCheck = create(['interview', '--check', dir]).stdout;
    expect(checked).toMatchObject({ ok: true, refusals: [] });
    const nextWarnings = report.warnings?.filter(finding => finding.code === warning) ?? [];
    const checkWarnings = checked.warnings.filter(finding => finding.code === warning);
    if (unresolved) {
      expect(checkWarnings).toEqual([{ code: warning, path: expect.any(String), message: expect.stringContaining(source) }]);
      expect(nextWarnings).toEqual(checkWarnings);
      expect(plainNext).toContain(`WARN [${warning}]`);
      expect(plainCheck).toContain(`warning ${warning}:`);
    } else {
      expect(nextWarnings).toEqual([]);
      expect(checkWarnings).toEqual([]);
      expect(plainNext).not.toContain(warning);
      expect(plainCheck).not.toContain(warning);
    }
    const command = producerCommand(report, 'parts', 'assemble');
    const move = report.moves.find(move => move.command === command)!;
    expect(plainNext).toContain(command);
    const args = producerArgs(command);
    assertSource(args, expected);
    expect(readFileSync(join(dir, 'project.json'))).toEqual(bytes);
    return { args, act: move.act, plainNext };
  };

  writeFileSync(join(dir, recovery), opaque);
  inspect(source, true);
  const bind = (path: string, sources = [source], operation = 'flatten-painting') => JSON.parse(create([
    'derived', 'add', dir, ...sources.flatMap(name => ['--source', name]), '--file', path, '--operation', operation, '--json',
  ]).stdout) as JsonObject;
  const other = 'inputs/unrelated.png';
  // An identical hash under a different source path cannot stand in for the declared original.
  writeFileSync(join(dir, other), original);
  const interior = data.slice();
  interior[alpha(1, 1)] = 254;
  const imitations = [
    { name: 'wrong-operation', bytes: opaque, operation: 'repaint' },
    { name: 'unrelated-source', bytes: opaque, sources: [other] },
    { name: 'multiple-sources', bytes: opaque, sources: [source, other] },
    { name: 'different-canvas', bytes: encodePng(height * width, 1, data) },
    { name: 'translucent-interior', bytes: encodePng(width, height, interior) },
    { name: 'unreadable-png', bytes: opaque.subarray(0, 8) },
    { name: 'missing-result', bytes: opaque },
  ];
  for (const { name, bytes, sources, operation } of imitations) {
    const path = `${name === 'missing-result' ? 'derived' : 'inputs'}/${name}.png`;
    writeFileSync(join(dir, path), bytes);
    bind(path, sources, operation);
    if (name === 'missing-result') rmSync(join(dir, path));
    const report = next();
    expect(report.warnings?.map(finding => finding.code)).toContain(warning);
    assertSource(producerArgs(producerCommand(report, 'parts', 'assemble')), source);
  }

  expect(bind(recovery)).toEqual({
    kind: 'prepared-input', source: { path: source, sha256: sha256(original) },
    path: recovery, sha256: sha256(opaque), operation: 'flatten-painting', at: new Date(now).toISOString(),
  });
  const { args: assembly, act, plainNext } = inspect(recovery, false);
  const layerBinding = act.split('\n').find(line => line.startsWith('rig-create derived add '));
  expect(layerBinding).toBeDefined();
  expect(printedArgs(layerBinding!)).toEqual(['rig-create', 'derived', 'add', dir,
    '--source', '<layer-source>', '--file', 'inputs/layers']);
  expect(plainNext).toContain(layerBinding!);
  const status = (ids: readonly string[], value: string) => ids.forEach(id => create(['step-status', id, value, dir, '--by', 'agent']));
  status(splitPartsSteps, 'in-progress');
  const repair = next().moves.find(move => move.field === 'plan.steps[seethrough]');
  expect(repair?.act).toContain(`either ${source} or '${recovery}'`);
  expect(printedArgs(repair!.command!)).toEqual(printedArgs(layerBinding!));
  create(printedArgs(repair!.command!).slice(1).map(arg => arg === '<layer-source>' ? recovery : arg));
  expect(producerArgs(producerCommand(next(), 'parts', 'assemble'))).toEqual(assembly);
  produce(...assembly);
  expect(read('outputs/parts.next/run.json').inputs).toContainEqual({ role: 'source',
    path: `../../${recovery}`, sha256: sha256(opaque) });
  produce(...producerArgs(producerCommand(next(), 'parts', 'check-parts')));
  const stagedPartsCheck = readFileSync(join(dir, 'outputs/parts.next/check/parts-check.json'));
  status(splitPartsSteps, 'done');
  create(['record', 'parts', dir, '--from', 'outputs/parts.next', '--config', assembleConfig]);

  const boundPartsCheck = 'outputs/parts/check/parts-check.json';
  const boundPartsCheckFile = join(dir, boundPartsCheck);
  const partsCheckHash = sha256(stagedPartsCheck);
  expect(obj(read('project.json').current).parts).toMatchObject({
    report: { path: boundPartsCheck, sha256: partsCheckHash },
  });
  expect(readFileSync(boundPartsCheckFile)).toEqual(stagedPartsCheck);

  const retainedCheckMove = () => next().moves.find(move => move.field === 'advances[].parts_check')?.command;
  // Keep the output inventory valid while removing the standard report binding.
  const projectFile = join(dir, 'project.json');
  const projectBytes = readFileSync(projectFile);
  const alternateCheck = 'outputs/parts/check/legacy-parts-check.json';
  const alternateCheckFile = join(dir, alternateCheck);
  renameSync(boundPartsCheckFile, alternateCheckFile);
  try {
    const fallbackProject = read('project.json');
    const fallbackParts = obj(obj(fallbackProject.current).parts);
    obj(fallbackParts.report).path = alternateCheck;
    const files = treeFiles(dir, 'outputs/parts');
    fallbackParts.files = files;
    fallbackParts.files_sha256 = outputSetHash(files);
    writeFileSync(projectFile, JSON.stringify(fallbackProject));
    expect(recordedPartsCheck(dir, fallbackProject)).toMatchObject({ code: 'PARTS_CHECK_UNREAD' });
    expect(retainedCheckMove()).toBe(`(cd ${dir} && test ! -L evidence && rig-parts check-parts --parts ${partsRoot} --out evidence)`);
    mkdirSync(join(dir, 'evidence'), { recursive: true });
    writeFileSync(join(dir, partsCheck), '{}');
    expect(retainedCheckMove()).toBe(`(cd ${dir} && test ! -L evidence && test ! -L evidence/parts-check-1 && rig-parts check-parts --parts ${partsRoot} --out evidence/parts-check-1)`);
  } finally {
    rmSync(join(dir, partsCheck), { force: true });
    renameSync(alternateCheckFile, boundPartsCheckFile);
    writeFileSync(projectFile, projectBytes);
  }

  create(['structure-snapshot', dir]);
  const rigging = next();
  expect(rigging.moves.some(move => move.field === 'advances[].parts_check')).toBe(false);
  const advance = rigging.moves.find(move => move.field === 'stage' && move.command?.startsWith('rig-create advance rigging '));
  expect(advance).toMatchObject({ role: 'agent', command: `rig-create advance rigging ${dir} --retain-parts-check ${partsCheck}` });
  create(printedArgs(advance!.command!).slice(1));
  expect(readFileSync(join(dir, partsCheck))).toEqual(stagedPartsCheck);
  expect(readFileSync(boundPartsCheckFile)).toEqual(stagedPartsCheck);
  const arrival = obj(arr(read('project.json').advances).at(-1));
  expect(arrival).toMatchObject({ from_stage: 'parts', stage: 'rigging',
    parts_check: { path: partsCheck, parts: partsRoot, sha256: partsCheckHash } });
  writeFileSync(join(dir, 'plans/motion.md'), 'Give the body a one-second breathing loop.\n');
  create(['plan', 'propose', 'motion', dir, '--file', 'plans/motion.md', '--by', 'agent']);
  const rigSteps = ['bones', 'meshes', 'constraints', 'motion'];
  authorBuildPlan(dir, 'rigging', [
    { id: 'turn', value: { mode: 'fixed' }, quote: 'Keep the painted view.' },
    { id: 'meshes', value: {}, quote: 'Keep the torso rigid.' },
  ], rigSteps, create, 3);
  create(['advance', 'motion', dir]);
  status(rigSteps, 'in-progress');
  const requirements = 'specs/rig/interview-requirements.json';
  cpSync(join(REPO, 'templates/example-current', requirements), join(dir, requirements));
  const rigConfig = 'specs/rig/config.json';
  const config = JSON.parse(readFileSync(join(REPO, 'templates/example-current', rigConfig), 'utf8')) as JsonObject;
  const motion = obj(config.motion);
  // The source receipt needs a real passing rig check. One cycle exercises it
  // with fewer producer frames while retaining the same setup and poses.
  motion.duration = 1;
  for (const track of arr(motion.tracks).map(obj)) track.period = 1;
  writeFileSync(join(dir, rigConfig), JSON.stringify(config));
  produce(...producerArgs(producerCommand(next(), 'rig', 'rig')));
  const check = producerArgs(producerCommand(next(), 'rig', 'check'));
  assertSource(check, recovery);
  produce(...check, '--page-edges', 'free', '--pack-shape', 'polygon', '--no-extremes');
  const checkedRig = 'outputs/rig.next/check';
  expect(read(`${checkedRig}/check.json`)).toMatchObject({ PASS: true });
  const receipt = read(`${checkedRig}/check-run.json`);
  expect(receipt.command).toBe('check');
  const recordedArgs = receipt.argv as string[];
  expect(resolve(dir, checkedRig, recordedArgs[recordedArgs.indexOf('--source') + 1]!)).toBe(join(dir, recovery));

  expect(read('project.json')).toMatchObject({ painting: source, inputs: input });
  expect(readFileSync(join(dir, source))).toEqual(original);
  expect(readFileSync(join(dir, recovery))).toEqual(opaque);
}, 60_000);

test('#1340 next explains missing assembly inputs in text and JSON', () => {
  const dir = join(tempDir(), 'parts-preparation');
  cpSync(join(REPO, 'templates/example-current'), dir, { recursive: true });
  const path = join(dir, 'project.json');
  const project = JSON.parse(readFileSync(path, 'utf8')) as JsonObject;
  project.stage = 'parts';
  project.current = {};
  project.advances = [];
  project.signoffs = [];
  const plan = obj(project.plan);
  plan.steps = arr(plan.steps).map(obj).filter(step => step.phase === 'rig' && PARTS_STEPS.includes(String(step.id)));
  // The bound Layers feed assembly. Both compact rows stay pending until
  // the Parts output is recorded.
  for (const item of arr(obj(obj(project.interview).post).items)) delete obj(item).guide;
  writeFileSync(path, JSON.stringify(project));
  expect(checkProject(dir, undefined, { now: CHAIN_NOW, readOnly: true })).toMatchObject({
    refusals: [], bound_layers: 'inputs/layers',
  });

  const config = join(dir, 'specs/rig/assemble.json');
  const complete = readFileSync(config, 'utf8');
  const run = () => {
    const text = runMainCapture(['next', dir], CHAIN_NOW);
    const json = runMainCapture(['next', dir, '--json'], CHAIN_NOW);
    const report = JSON.parse(json.stdout) as NextReport;
    expect([text.code, json.code, runMainCapture(['interview', '--check', dir], CHAIN_NOW).code]).toEqual([0, 0, 0]);
    expect(report.refusals).toEqual([]);
    const move = report.moves.find(move => move.field === 'current.parts' && move.role === 'producer')!;
    expect(move.command).toContain('rig-parts assemble');
    for (const line of move.act.split('\n')) expect(text.stdout).toContain(`    ${line}\n`);
    return move;
  };

  writeFileSync(config, '{"assemble":{}}');
  const before = treeDigest(dir);
  const missing = run();
  for (const input of ['seethrough.resolution', 'assemble.rig_scale', 'assemble.plan']) expect(missing.act).toContain(input);
  expect(missing.act).toContain('rig-parts assemble --propose-plan');
  expect(treeDigest(dir)).toEqual(before);

  const twoPass = JSON.parse(complete) as JsonObject;
  obj(twoPass.assemble).plan = [['face', 'head', 'face']];
  writeFileSync(config, JSON.stringify(twoPass));
  const head = run();
  expect(head.command).toContain("--head '<head-layers>'");
  expect(head.act).toContain('rig-parts propose --head-box');
  expect(head.act).toContain('run See-through on that crop');
  expect(head.act).not.toContain('assemble.plan');
  obj(twoPass.seethrough).head_box = [0, 0, 24, 24];
  writeFileSync(config, JSON.stringify(twoPass));
  expect(run().act).not.toContain('rig-parts propose --head-box');

  writeFileSync(config, complete);
  // Only the unbound-layers advice (#1342) follows the complete-config line.
  expect(run().act.split('\n')[0]).toBe('Assemble the prepared layers before checking and recording the parts.');
  expect(run().act.split('\n').slice(1).join('\n')).not.toMatch(/^Set |^Draft |rig-parts propose/m);
});
