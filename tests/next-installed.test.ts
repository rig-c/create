import { expect, test } from 'bun:test';
import { appendFileSync, chmodSync, cpSync, existsSync, mkdirSync, readFileSync, realpathSync, renameSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { EXAMPLE_SOURCE_DATE_EPOCH } from '../scripts/example-time.ts';
import { initCollection, initMember } from '../src/collection.ts';
import { shellWord } from '../src/job-acts.ts';
import { formatNext, nextCollection, nextCommand, nextProject, type NextCollectionReport, type NextReport } from '../src/next.ts';
import { projectCommandRenderer } from '../src/project-command.ts';
import { TEMPLATES_DIR, type JsonObject } from '../src/templates.ts';
import { testClock } from './clock.ts';
import { arr, obj } from './fixtures.ts';
import { CLI, cli, gitEnv, run, stagedCreateRegistry, tempDir } from './helpers.ts';

const pureShellEnv = () => {
  const node = Bun.which('node');
  return { PATH: [dirname(process.execPath), ...(node ? [dirname(node)] : []), '/usr/bin', '/bin'].join(':'),
    SOURCE_DATE_EPOCH: EXAMPLE_SOURCE_DATE_EPOCH };
};
const local = 'bun x --no-install';
const inProject = (dir: string, command: string) => `(cd ${shellWord(dir)} && ${local} ${command})`;
const plan = (dir: string) => `rig-create plan propose parts ${shellWord(dir)} --file '<plans/parts.md>' --by agent`;

function shell(command: string, cwd: string, env: Record<string, string> = pureShellEnv()) {
  return run(['/bin/sh', '-c', command], cwd, env);
}

function copiedPlan(dir: string, outside: string, command: string, env: Record<string, string>) {
  const path = "plans/actor's parts.md";
  mkdirSync(join(dir, 'plans'), { recursive: true });
  writeFileSync(join(dir, path), 'Prepare the synthetic parts.\n');
  const copied = shell(command.replace("'<plans/parts.md>'", shellWord(path)), outside, env);
  expect(copied.code, copied.stdout + copied.stderr).toBe(0);
  expect(readFileSync(join(dir, 'project.json'), 'utf8')).toContain(path);
}

test.skipIf(process.env.RIG_CREATE_NETWORK !== '1')('next text and JSON commands run with the fresh project pins', () => {
  const root = realpathSync(tempDir());
  const dir = join(root, "actor's rig");
  const env = { ...gitEnv(), ...stagedCreateRegistry(), BUN_INSTALL_CACHE_DIR: join(root, 'cache') };
  const init = run([process.execPath, CLI, 'init', dir, '--owner-language', 'en'], root, env);
  expect(init.code, init.stdout + init.stderr).toBe(0);
  expect(init.stdout).toContain('bun.lock written');
  // dash (Linux /bin/sh) returns 127 and bash returns 1 for a missing command.
  expect(shell('command -v rig-create', root).code).not.toBe(0);

  const executable = join(dir, 'node_modules', '.bin', 'rig-create');
  const next = (tail: string[]) => run([executable, 'next', dir, ...tail], root, pureShellEnv());
  const json = next(['--json']);
  expect(json.code, json.stderr).toBe(0);
  const report = JSON.parse(json.stdout) as NextReport;
  const move = report.moves.find(move => move.field === 'interview.step_plans');
  expect(move?.command).toBe(inProject(dir, plan(dir)));
  const text = next([]).stdout;
  for (const entry of report.moves) {
    if (entry.command === null) {
      expect(entry.runnable_command).toBeUndefined();
      continue;
    }
    expect(entry.command).toStartWith(`(cd ${shellWord(dir)} && ${local} rig-create `);
    expect(entry.runnable_command).toBe(entry.command);
    expect(entry.runnable_command).not.toMatch(/export PATH=|node_modules\/\.bin/);
    const lines = text.split('\n').filter(line => line.endsWith(entry.runnable_command!));
    expect(lines).toHaveLength(1);
    expect(lines[0]).toEndWith(entry.runnable_command!);
  }
  expect(text).not.toMatch(/export PATH=|node_modules\/\.bin/);
  const moveText = text.split('\n').find(line => line.includes('(interview.step_plans -> '))!;
  const printed = moveText.slice(moveText.indexOf(') ') + 2);
  copiedPlan(dir, root, printed, { ...env, ...pureShellEnv() });
  copiedPlan(dir, root, move!.command!, { ...env, ...pureShellEnv() });

  const nested = join(dir, "outputs/rig.next/child's check");
  mkdirSync(nested, { recursive: true });
  for (const cwd of [dir, nested]) {
    const project = cwd === dir ? '.' : '../../..';
    const command = shell(`${local} rig-create next ${project} --json`, cwd);
    expect(command.code, command.stderr).toBe(0);
    expect(JSON.parse(command.stdout).project_id).toBe("actor's rig");
    cpSync(join(TEMPLATES_DIR, 'example-current/outputs/parts/rig'), join(cwd, "actor's parts"), { recursive: true });
    const parts = shell(`${local} rig-parts check-parts --parts "actor's parts" --out "actor's report"`, cwd);
    expect(parts.code, parts.stdout + parts.stderr).toBe(0);
    expect(existsSync(join(cwd, "actor's report/parts-check.json"))).toBe(true);
    cpSync(join(TEMPLATES_DIR, 'example-current/outputs/rig/check/build/skeleton.json'), join(cwd, "actor's skeleton.json"));
    const core = shell(`${local} rigc diff "actor's skeleton.json" "actor's skeleton.json"`, cwd);
    expect(core.code, core.stderr).toBe(0);
  }
}, 120_000);

test('next runs a plan template with a space and apostrophe in the filename', () => {
  const root = realpathSync(tempDir());
  const dir = join(root, "local actor's rig");
  const init = cli(['init', dir, '--owner-language', 'en', '--no-install'], root, { ...gitEnv(), ...pureShellEnv() });
  expect(init.code, init.stderr).toBe(0);
  const pick = (report: NextReport) => report.moves.find(move => move.field === 'interview.step_plans');
  const readNext = () => JSON.parse(nextCommand([dir, '--json'], testClock.now()).stdout) as NextReport;
  const raw = JSON.parse(JSON.stringify(nextProject(dir, testClock.now()))) as NextReport;
  expect(readNext()).toEqual(raw);
  expect(pick(raw)?.command).toBe(plan(dir));
  const bin = join(dir, 'node_modules/.bin');
  mkdirSync(bin, { recursive: true });
  symlinkSync(join(bin, 'absent'), join(bin, 'rig-create'));
  expect(readNext()).toEqual(raw);
  unlinkSync(join(bin, 'rig-create'));
  const writer = [process.execPath, join(import.meta.dir, 'cli-at.ts'), testClock.iso()];
  writeFileSync(join(bin, 'rig-create'), `#!/bin/sh\nexec ${writer.map(shellWord).join(' ')} "$@"\n`, { mode: 0o700 });
  const move = pick(readNext());
  const command = move!.command!;
  expect(move?.runnable_command).toBe(command);
  expect(command).toBe(inProject(dir, plan(dir)));
  const text = nextCommand([dir], testClock.now()).stdout;
  const lines = text.split('\n').filter(line => line.endsWith(command));
  expect(lines).toHaveLength(1);
  expect(lines[0]).toEndWith(command);
  expect(text).not.toMatch(/export PATH=|node_modules\/\.bin/);
  copiedPlan(dir, root, command, { ...gitEnv(), ...pureShellEnv(), BUN_INSTALL_CACHE_DIR: join(root, 'cache') });
});

test('next preserves a literal newline inside a printed follow-up argument', () => {
  const outside = realpathSync(tempDir());
  const dir = join(outside, 'synthetic\nproject');
  const bin = join(dir, 'node_modules/.bin');
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, 'rig-create'), '#!/bin/sh\nprintf "%s" "$3"\n', { mode: 0o700 });
  const command = `rig-create derived add ${shellWord(dir)} --source inputs/painting.png --file inputs/layers`;
  const text = formatNext({
    schema: 'rig-create/next@1', project_id: 'synthetic', stage: 'parts', effective_stage: 'parts',
    accepted: false, refusals: [], awaits: ['current.parts'],
    moves: [{
      role: 'producer', field: 'current.parts', awaits: 'current.parts', command: 'rig-parts assemble',
      act: `Record the retained layers before assembly.\n${command}`,
    }],
  }, projectCommandRenderer(dir));
  const copied = text.slice(text.indexOf('    (cd ') + 4);
  expect(copied).toBe(inProject(dir, command));
  const result = shell(copied, outside);
  expect(result.code, result.stderr).toBe(0);
  expect(result.stdout).toBe(dir);
});

test('collection next preserves the member links and uses the available local tools', () => {
  const dir = join(realpathSync(tempDir()), 'synthetic collection');
  initCollection(dir, { install: false });
  const member = initMember(dir, 'actor', new Date(testClock.now()));
  const memberFile = join(member.dir, 'project.json');
  const project = JSON.parse(readFileSync(memberFile, 'utf8'));
  project.current = {};
  writeFileSync(memberFile, JSON.stringify(project));

  const raw = nextCollection(dir);
  const noInstall = JSON.parse(nextCommand([dir, '--json'], testClock.now()).stdout) as NextCollectionReport;
  expect(noInstall).toEqual(raw);
  mkdirSync(join(dir, 'node_modules/.bin'), { recursive: true });
  symlinkSync(CLI, join(dir, 'node_modules/.bin/rig-create'));
  const json = JSON.parse(nextCommand([dir, '--json'], testClock.now()).stdout) as NextCollectionReport;
  const text = nextCommand([dir], testClock.now()).stdout;
  expect(json.collection_dir).toBe(noInstall.collection_dir);
  expect(text).toStartWith(`next (collection): ${dir} — stage: `);
  expect(text).not.toMatch(/export PATH=|node_modules\/\.bin/);
  const memberCommand = inProject(dir, raw.members[0]!.command);
  const collectionCommand = inProject(dir, raw.moves![0]!.command!);
  expect(json.members[0]).toEqual({ ...raw.members[0], command: memberCommand, runnable_command: memberCommand });
  expect(json.moves?.[0]).toEqual({ ...raw.moves![0]!, command: collectionCommand, runnable_command: collectionCommand });
  const lines = text.split('\n');
  expect(lines.filter(line => line.endsWith(json.members[0]!.runnable_command!))).toHaveLength(1);
  expect(lines.filter(line => line.endsWith(json.moves![0]!.runnable_command!))).toHaveLength(1);

  const memberRaw = nextProject(member.dir, testClock.now());
  const memberJson = JSON.parse(nextCommand([member.dir, '--json'], testClock.now()).stdout) as NextReport;
  const memberLocalCommand = inProject(member.dir, memberRaw.moves[0]!.command!);
  expect(memberJson.moves[0]?.command).toBe(memberLocalCommand);
  expect(memberJson.moves[0]?.runnable_command).toBe(memberLocalCommand);
  const readMember = shell(json.members[0]!.command, dirname(dir));
  expect(readMember.code, readMember.stderr).toBe(0);
  expect(readMember.stdout).toContain('next: actor');
});

const layers = 'derived/layers/layers.json';
const layersWitness = 'inputs/layers/layers.json';
const stage = 'outputs/parts.next';
const manifest = 'outputs/parts/rig/parts.json';
const config = 'specs/rig/assemble.json';

function stagedProject({ recordedLayers = false } = {}): { root: string; dir: string; env: Record<string, string> } {
  const root = realpathSync(tempDir());
  const dir = join(root, "synthetic actor's rig");
  cpSync(join(TEMPLATES_DIR, 'example-current'), dir, { recursive: true });
  if (!recordedLayers) {
    // These replay tests bind the wrapper in the Parts producer receipt. Their
    // pre-layered fixture has no separately recorded See-through completion.
    const file = join(dir, 'project.json');
    const project = JSON.parse(readFileSync(file, 'utf8')) as JsonObject;
    project.derived = arr(project.derived).filter(entry => obj(entry).path !== dirname(layersWitness));
    const plan = obj(project.plan);
    plan.steps = arr(plan.steps).filter(entry => obj(entry).id !== 'seethrough');
    writeFileSync(file, JSON.stringify(project));
  }
  const bin = join(dir, 'node_modules/.bin');
  mkdirSync(bin, { recursive: true });
  symlinkSync(CLI, join(bin, 'rig-create'));
  for (const tool of ['rig-parts', 'rigc']) {
    symlinkSync(join(import.meta.dir, '../node_modules/.bin', tool), join(bin, tool));
  }
  return { root, dir, env: pureShellEnv() };
}

/** A copied command records at the real clock, so its result is read by a CLI on the real clock. */
function nextAfterReplay(dir: string, cwd: string, env: Record<string, string>) {
  const next = run([process.execPath, CLI, 'next', dir, '--json'], cwd, env);
  expect(next.code, next.stderr).toBe(0);
  return JSON.parse(next.stdout) as NextReport;
}

function partsMove(dir: string, env: Record<string, string>) {
  const next = cli(['next', dir, '--json'], dirname(dir), env);
  expect(next.code, next.stderr).toBe(0);
  const report = JSON.parse(next.stdout) as NextReport;
  expect(report.warnings).toContainEqual(expect.objectContaining({ code: 'OUTPUT_STALE', path: 'current.parts' }));
  return report.moves.find(move => move.field === 'current.parts');
}

function recordAssembly(dir: string, env: Record<string, string>, configArg: string, extra: string[] = []) {
  const parts = join(dir, 'node_modules/.bin/rig-parts');
  for (const args of [
    ['assemble', '--source', 'inputs/painting.png', '--full', 'derived/layers', '--config', configArg, ...extra, '--out', stage],
    ['check-parts', '--parts', `${stage}/rig`, '--out', `${stage}/check`],
  ]) {
    const result = run([parts, ...args], dir, env);
    expect(result.code, result.stdout + result.stderr).toBe(0);
  }
  const record = cli(['record', 'parts', dir, '--from', stage, '--config', configArg], dir, env);
  expect(record.code, record.stdout + record.stderr).toBe(0);
}

test('a copied stale Parts command checks and records from the bound assemble inputs', () => {
  const { root, dir, env } = stagedProject();
  const recordPath = join(dir, 'project.json');
  const before = readFileSync(recordPath);
  const parts = readFileSync(join(dir, manifest));
  appendFileSync(join(dir, layers), '\n');
  const move = partsMove(dir, env);
  const command = move!.command!;
  expect(move?.runnable_command).toBe(command);
  expect(move?.role).toBe('producer');
  expect(move?.awaits).toBe('current.parts');
  expect(typeof command, JSON.stringify(move)).toBe('string');
  expect(command).toContain('rig-parts assemble --source inputs/painting.png --full derived/layers --config specs/rig/assemble.json');
  expect(command).toContain(` && ${local} rig-parts check-parts --parts outputs/parts.next/rig --out outputs/parts.next/check`);
  expect(move!.command).toContain(shellWord(dir));
  const raw = nextProject(dir).moves.find(entry => entry.field === 'current.parts')!.command!;
  expect(command).toBe(`(cd ${shellWord(dir)} && ${raw.replaceAll(/ && (?=rig-parts |rig-create )/g, ` && ${local} `)})`);
  expect(command).not.toMatch(/export PATH=|node_modules\/\.bin/);

  // Reserve the name after reading next to verify the copied command also refuses to reuse it.
  mkdirSync(join(dir, stage));
  const occupied = join(dir, stage, 'preserve.txt');
  writeFileSync(occupied, 'occupied\n');
  expect(partsMove(dir, env)).toMatchObject({ command: null, act: expect.stringContaining(`Preserve the occupied ${stage}`) });
  expect(shell(command, dir, env).code).not.toBe(0);
  expect(readFileSync(occupied, 'utf8')).toBe('occupied\n');
  expect(readFileSync(recordPath)).toEqual(before);
  renameSync(join(dir, stage), join(dir, 'outputs/preserved'));

  const replay = shell(command, root, env);
  expect(replay.code, replay.stdout + replay.stderr).toBe(0);
  expect(replay.stdout).toContain('record parts: outputs/parts recorded');
  expect(readFileSync(join(dir, manifest))).toEqual(parts);
  expect(readFileSync(recordPath)).not.toEqual(before);
  const final = nextAfterReplay(dir, root, env);
  expect(final.warnings ?? []).not.toContainEqual(expect.objectContaining({ code: 'OUTPUT_STALE', path: 'current.parts' }));
  expect(existsSync(join(dir, stage))).toBe(false);
}, 120_000);

test('next names a missing bound full manifest instead of offering the stale assemble command', () => {
  const { root, dir, env } = stagedProject();
  renameSync(join(dir, layers), join(root, 'retained-layers.json'));
  expect(partsMove(dir, env)).toMatchObject({ command: null, act: expect.stringContaining(
    'outputs/parts/run.json binds the full run at derived/layers/layers.json; restore that literal project file',
  ) });
  expect(existsSync(join(dir, stage))).toBe(false);
});

test.each([
  ['changed', 'DERIVED_FILE_CHANGED'],
  ['missing', 'DERIVED_FILE_UNREADABLE'],
] as const)('next recovers a %s recorded Layers manifest by restoring the exact bytes', (state, code) => {
  const { root, dir, env } = stagedProject({ recordedLayers: true });
  const file = join(dir, layersWitness);
  const original = readFileSync(file);
  const working = join(dir, layers);
  const originalWorking = readFileSync(working);
  const project = join(dir, 'project.json');
  const before = readFileSync(project);
  if (state === 'changed') appendFileSync(file, '\n');
  else unlinkSync(file);
  // The dated witness and the producer's working copy bind different paths.
  appendFileSync(working, '\n');

  const checked = cli(['interview', '--check', dir, '--json'], root, env);
  expect(checked.code).toBe(1);
  const checkedRefusals = JSON.parse(checked.stdout).refusals;
  expect(checkedRefusals).toContainEqual(expect.objectContaining({ code, message: expect.stringContaining(layersWitness) }));
  expect(checkedRefusals).toContainEqual(expect.objectContaining({ code: 'PLANNED_SEETHROUGH_LAYERS_MISSING', path: 'plan.steps[seethrough]' }));
  const result = cli(['next', dir, '--json'], root, env);
  expect(result.code, result.stderr).toBe(0);
  const report = JSON.parse(result.stdout) as NextReport;
  expect(report.refusals).toContainEqual(expect.objectContaining({ code, message: expect.stringContaining(layersWitness) }));
  expect(report.refusals).toContainEqual(expect.objectContaining({ code: 'PLANNED_SEETHROUGH_LAYERS_MISSING', field: 'plan.steps[seethrough]' }));
  const staleParts = expect.objectContaining({ code: 'OUTPUT_STALE', path: 'current.parts' });
  expect(report.warnings).toContainEqual(staleParts);
  const repair = report.moves.find(move => move.field === 'plan.steps[seethrough]');
  expect(repair).toMatchObject({ role: 'agent', command: null });
  expect(repair?.act).toContain(layersWitness);
  expect(repair?.act).toContain('Restore the recorded bytes');
  expect(report.moves.some(move => move.command?.includes('rig-parts assemble'))).toBe(false);
  expect(existsSync(join(dir, stage))).toBe(false);

  writeFileSync(file, original);
  writeFileSync(working, originalWorking);
  const restored = cli(['interview', '--check', dir, '--json'], root, env);
  const restoredReport = JSON.parse(restored.stdout);
  expect(restored.code, JSON.stringify(restoredReport.refusals) + restored.stderr).toBe(0);
  expect(restoredReport.refusals).toEqual([]);
  const after = cli(['next', dir, '--json'], root, env);
  expect(after.code, after.stderr).toBe(0);
  const afterReport = JSON.parse(after.stdout) as NextReport;
  expect(afterReport).toMatchObject({ accepted: true, refusals: [] });
  expect(afterReport.warnings ?? []).not.toContainEqual(staleParts);
  expect(readFileSync(project)).toEqual(before);
});

test('a copied stale Parts command records an option-like config filename', () => {
  const { dir, env } = stagedProject();
  const filename = '--assemble.json';
  const projectFile = join(dir, 'project.json');
  const builtFrom = () => JSON.parse(readFileSync(projectFile, 'utf8')).current.parts.built_from;
  cpSync(join(dir, config), join(dir, filename));
  recordAssembly(dir, env, `./${filename}`);
  expect(builtFrom()).toContainEqual(expect.objectContaining({ path: filename }));

  appendFileSync(join(dir, layers), '\n');
  const move = partsMove(dir, env);
  expect(typeof move?.command, JSON.stringify(move)).toBe('string');
  const replay = shell(move!.runnable_command!, dir, env);
  expect(replay.code, replay.stdout + replay.stderr).toBe(0);
  expect(replay.stdout).toContain('record parts: outputs/parts recorded');
  expect(builtFrom()).toContainEqual(expect.objectContaining({ path: filename }));
  const report = nextAfterReplay(dir, dir, env);
  expect(report.warnings ?? []).not.toContainEqual(expect.objectContaining({ code: 'OUTPUT_STALE', path: 'current.parts' }));
}, 120_000);

test.skipIf(process.getuid?.() === 0)('next rejects a read-only project root before staging Parts', () => {
  const { dir, env } = stagedProject();
  appendFileSync(join(dir, layers), '\n');
  const command = partsMove(dir, env)!.runnable_command!;
  chmodSync(dir, 0o555);
  try {
    expect(partsMove(dir, env)).toMatchObject({ command: null, act: expect.stringContaining('Restore write access to the project root') });
    expect(shell(command, dir, env).code).not.toBe(0);
    expect(existsSync(join(dir, stage))).toBe(false);
  } finally {
    chmodSync(dir, 0o755);
  }
});

test('next reads a legacy project-relative wrapper directory through its manifest binding', () => {
  const { dir, env } = stagedProject();
  cpSync(join(dir, 'outputs/parts'), join(dir, stage), { recursive: true });
  const receiptFile = join(dir, stage, 'run.json');
  const receipt = JSON.parse(readFileSync(receiptFile, 'utf8'));
  receipt.inputs[0].path = 'inputs/painting.png';
  receipt.inputs[1].path = 'derived/layers';
  writeFileSync(receiptFile, JSON.stringify(receipt));
  const record = cli(['record', 'parts', dir, '--from', stage, '--config', config], dir, env);
  expect(record.code, record.stdout + record.stderr).toBe(0);
  appendFileSync(join(dir, layers), '\n');
  const move = partsMove(dir, env);
  expect(typeof move?.command, JSON.stringify(move)).toBe('string');
  expect(move!.command!).toContain('--full derived/layers --config specs/rig/assemble.json');
});

test('next suppresses assemble when the producer used a CLI seam override', () => {
  const { dir, env } = stagedProject();
  recordAssembly(dir, env, config, ['--seam', 'silhouette']);
  expect(partsMove(dir, env)).toMatchObject({ command: null, act: expect.stringContaining(
    'does not match the recorded assembly reading (assemble.seam)',
  ) });
}, 120_000);
