import { expect } from 'bun:test';
import { cpSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { delimiter, join } from 'node:path';
import { main } from '../src/cli.ts';
import { checkProject, PLANNED_STEP_OUTPUTS_SINCE, type CheckReport } from '../src/check.ts';
import { outputSetHash, sha256, treeFiles } from '../src/current.ts';
import { nextCommand, type NextReport } from '../src/next.ts';
import { planCommand } from '../src/plan-writers.ts';
import { advanceCommand, stepStatusCommand } from '../src/progress-writers.ts';
import { shellWord } from '../src/shell-word.ts';
import { STEP_STATUS_SCHEMA } from '../src/stage-progress.ts';
import type { Json, JsonObject } from '../src/templates.ts';
import { TEST_NOW } from './clock.ts';
import { arr, byId, fixture, obj, step } from './fixtures.ts';
import { tempDir } from './helpers.ts';

export const code = 'PLANNED_RIG_PHYSICS_MISSING';
export const undeclared = 'PLANNED_RIG_PHYSICS_UNDECLARED';
export const unavailable = 'PLANNED_RIG_PHYSICS_UNAVAILABLE';
export const missingMotion = 'PLANNED_MOTION_RENDER_MISSING';
export const missingLayers = 'PLANNED_SEETHROUGH_LAYERS_MISSING';
export const unregisteredPsd = 'DERIVED_PSD_SOURCE_UNREGISTERED';
export const layersSourceMismatch = 'DERIVED_LAYERS_SOURCE_MISMATCH';
export const path = 'plan.steps[constraints].physics_required';
export const reportPath = 'outputs/rig/check/build-report.json';
const checkRunPath = 'outputs/rig/check/check-run.json';
export const legacyHash = '0f184dc72a194b2ab6f1c8bb8c7b4c0a504fa026b699506f9e407e40dad4b173';

export const read = (dir: string, file = 'project.json'): JsonObject => JSON.parse(readFileSync(join(dir, file), 'utf8')) as JsonObject;
export const write = (dir: string, file: string, record: JsonObject): void => writeFileSync(join(dir, file), JSON.stringify(record));
export const check = (dir: string): CheckReport => checkProject(dir, undefined, { now: TEST_NOW, readOnly: true });
export const next = (dir: string, now = TEST_NOW): NextReport => JSON.parse(nextCommand([dir, '--json'], now).stdout) as NextReport;
export const revise = (dir: string, args: string[], now = TEST_NOW): void => {
  expect(planCommand(['revise', 'constraints', dir, '--by', 'agent', ...args], now).exit).toBe(0);
};

/** Use the current example's producer evidence, but exercise the explicit-row journey. */
export function explicitProject(mutate: (project: JsonObject) => void): string {
  return fixture(project => {
    // The explicit cohort predates the compact plan's creation marker.
    delete project.created_at;
    const outputs = obj(project.current);
    const advances = arr(project.advances).map(obj);
    const enteredAt = (stage: string): number => Date.parse(String(advances.find(move => move.stage === stage)?.at));
    const outputByStep = { seethrough: 'parts', assemble: 'parts', bones: 'rig',
      meshes: 'rig', constraints: 'rig', motion: 'motion', composition: 'direction' };
    for (const [id, output] of Object.entries(outputByStep)) {
      const row = step(project, id);
      // Start after drafting and entering the work stage. Finish after the
      // relevant output is recorded, before the next advance.
      const draftedAt = Date.parse(String(row.drafted_at));
      const startedAt = output === 'parts' ? draftedAt : Math.max(draftedAt, enteredAt(output === 'direction' ? 'direction' : 'motion'));
      const recordedAt = Date.parse(String(obj(outputs[output]).at));
      Object.assign(row, {
        does: `Prepare synthetic ${id}.`,
        produces: `Synthetic ${id} evidence.`,
        bar: 'Retain the proposed synthetic result.',
        status: 'done',
        status_history: [
          { schema: STEP_STATUS_SCHEMA, from_status: 'pending', status: 'in-progress', by: 'agent',
            at: new Date(startedAt + 1).toISOString() },
          { schema: STEP_STATUS_SCHEMA, from_status: 'in-progress', status: 'done', by: 'agent',
            at: new Date(recordedAt + 1).toISOString() },
        ],
      });
    }
    mutate(project);
  }, 'example-current/project.json');
}

export function motionProject(mutate: (project: JsonObject) => void = () => {}): string {
  return explicitProject(project => {
    project.stage = 'motion';
    const arrivals = arr(project.advances).map(obj);
    project.advances = arrivals.slice(0, arrivals.findIndex(move => move.stage === 'motion') + 1);
    project.signoffs = arr(project.signoffs).filter(entry => obj(entry).stage === 'parts-review');
    const interview = obj(project.interview);
    byId(arr(obj(interview.post).items), 'post_composition').guide = null;
    interview.step_plans = arr(interview.step_plans).filter(entry => obj(entry).step !== 'direction');
    const plan = obj(project.plan);
    plan.steps = arr(plan.steps).filter(entry => obj(entry).phase === 'rig');
    delete obj(project.current).direction;
    delete step(project, 'constraints').physics_required;
    mutate(project);
  });
}

export function reportWithCount(dir: string, count: Json | undefined): string {
  const report = read(dir, reportPath);
  const packed = arr(report.gates).map(obj).find(gate => gate.atlas === 'packed');
  const stats = obj(packed?.stats);
  if (count === undefined) delete stats.physicsConstraints;
  else stats.physicsConstraints = count;
  return JSON.stringify(report);
}

/** Change the synthetic producer report and keep its Parts receipt and Create inventory consistent. */
export function bindReport(dir: string, bytes: string): void {
  writeFileSync(join(dir, reportPath), bytes);
  const receipt = read(dir, checkRunPath);
  const output = arr(receipt.outputs).map(obj).find(file => file.path === 'build-report.json')!;
  output.sha256 = sha256(bytes);
  write(dir, checkRunPath, receipt);

  const project = read(dir);
  const rig = obj(obj(project.current).rig);
  const files = treeFiles(dir, 'outputs/rig');
  rig.files = files;
  rig.files_sha256 = outputSetHash(files);
  const rebuiltCheck = arr(obj(rig.rebuild).runs).map(obj).find(run => run.path === checkRunPath)!;
  rebuiltCheck.sha256 = files.find(file => file.path === checkRunPath)!.sha256;
  write(dir, 'project.json', project);
}

export function expectRefusedWrite(dir: string, finding: string, run: () => unknown): void {
  const file = join(dir, 'project.json');
  const before = readFileSync(file);
  expect(run).toThrow(expect.objectContaining({ code: finding }));
  expect(readFileSync(file)).toEqual(before);
}

export const status = (dir: string, id: string, value: string, now = TEST_NOW) => stepStatusCommand([id, value, dir, '--by', 'agent'], now);
export const advance = (dir: string, target = 'direction', now = TEST_NOW + 100) => advanceCommand([target, dir], now);
export const incomplete = 'PLANNED_STEP_INCOMPLETE';
export const cutoff = Date.parse(PLANNED_STEP_OUTPUTS_SINCE);

export function dateCompletion(row: JsonObject, at: number): void {
  const [started, completed] = arr(row.status_history).map(obj);
  started!.at = new Date(at - 1).toISOString();
  completed!.at = new Date(at).toISOString();
}

export function stampLayers(project: JsonObject): void {
  obj(arr(step(project, 'seethrough').status_history).at(-1)).bound_layers_required = true;
}

export function useOldDirectionMoves(project: JsonObject): void {
  const [parts, rig, post, accept] = arr(project.advances).map(obj);
  project.advances = [parts!,
    { ...rig, stage: 'rig-review', order: 'split' },
    { ...post, from_stage: 'rig-review', stage: 'post-interview', order: 'split' },
    { ...accept, from_stage: 'post-interview', stage: 'direction-review', order: 'split', at: new Date(Date.parse(String(accept!.at)) - 1).toISOString() },
    { ...accept, from_stage: 'direction-review', order: 'split' }];
}

export function waiveDirection(project: JsonObject, now = TEST_NOW): void {
  byId(arr(obj(obj(project.interview).post).items), 'post_composition').guide = { not_applicable: true,
    because: 'No direction take is required.', by: 'owner', at: new Date(now - 1000).toISOString() };
}

export function runShownWriter(dir: string, prefix: string, now: number, suffix = ''): void {
  const command = next(dir, now).moves.find(move => move.command?.startsWith(`${prefix} `) && move.command.endsWith(suffix))?.command;
  expect(command).toBeDefined();
  expect(main(command!.split(' ').slice(1), now)).toBe(0);
}

export function runShownProducer(dir: string, producer: string, now: number, fill: (command: string) => string = command => command): string {
  const report = next(dir, now);
  const command = report.moves.find(move => move.command?.includes(`&& ${producer} `))?.command;
  expect(command, JSON.stringify({ refusals: report.refusals, moves: report.moves })).toBeDefined();
  const searchPath = `${join(import.meta.dir, '../node_modules/.bin')}${delimiter}${process.env.PATH ?? ''}`;
  const result = Bun.spawnSync(['sh', '-c', fill(command!)], { env: { ...process.env, PATH: searchPath } });
  expect(result.exitCode, `${result.stdout}\n${result.stderr}`).toBe(0);
  return command!;
}

export function plannedLayersProject(paintingName?: string) {
  const scratch = tempDir();
  const dir = join(scratch, 'project');
  const source = join(import.meta.dir, '../templates/example-composed-direction/inputs/source');
  const env = { ...process.env, GIT_AUTHOR_NAME: 'Synthetic editor', GIT_AUTHOR_EMAIL: 'editor@example.invalid',
    GIT_COMMITTER_NAME: 'Synthetic editor', GIT_COMMITTER_EMAIL: 'editor@example.invalid' };
  const cliArgs = (now: number) => [process.execPath, join(import.meta.dir, 'cli-at.ts'), new Date(now).toISOString()];
  const cli = (args: string[], now = TEST_NOW) => Bun.spawnSync([...cliArgs(now), ...args], { env });
  const create = (args: string[], now = TEST_NOW): string => {
    const result = cli(args, now);
    expect(result.exitCode, `${result.stdout}\n${result.stderr}`).toBe(0);
    return result.stdout.toString();
  };
  const runCommand = (command: string, now: number): void => {
    const entry = cliArgs(now).map(shellWord).join(' ');
    const result = Bun.spawnSync(['bash', '-c', `rig-create() { ${entry} "$@"; }\n${command}`], { env });
    expect(result.exitCode, `${result.stdout}\n${result.stderr}`).toBe(0);
  };
  const runShown = (prefix: string, now: number): void => {
    const report = next(dir, now);
    const command = report.moves.find(move => move.command?.startsWith(`${prefix} `))?.command;
    expect(command, `${prefix}\n${JSON.stringify(report)}`).toBeDefined();
    runCommand(command!, now);
  };
  const original = join(source, 'painting.png');
  const incoming = paintingName === undefined ? original : join(scratch, paintingName);
  if (paintingName !== undefined) cpSync(original, incoming);
  create(['init', dir, '--no-install', '--owner-language', 'en', '--painting', incoming,
    '--origin', 'synthetic source', '--projects-root', scratch]);
  const decisions = [
    { id: 'rig_type', value: 'character.idle', quote: 'Build a standing character with an idle loop.' },
    { id: 'assemble', value: { project: 'core' }, quote: 'Use core projection.' },
  ];
  mkdirSync(join(dir, 'plans'));
  writeFileSync(join(dir, 'plans/parts.md'), `${decisions.map(({ quote }) => quote).join('\n')}\n`);
  create(['plan', 'propose', 'parts', dir, '--file', 'plans/parts.md', '--by', 'agent']);
  const reason = join(scratch, 'reason.txt');
  const valueFile = join(scratch, 'value.json');
  const quoteFile = join(scratch, 'quote.txt');
  writeFileSync(reason, 'Follow the synthetic Parts plan.\n');
  for (const { id, value, quote } of decisions) {
    writeFileSync(valueFile, JSON.stringify(value));
    writeFileSync(quoteFile, quote);
    create(['interview-decision', id, dir, '--by', 'agent', '--reasoning-file', reason,
      '--value-file', valueFile, '--plan-quote-file', quoteFile]);
  }
  for (const [id, order] of [['seethrough', '1'], ['assemble', '2']] as const) {
    create(['plan', 'add', id, dir, '--by', 'agent', '--phase', 'rig', '--order', order,
      '--does', 'Prepare synthetic layers.', '--produces', 'Synthetic Parts inputs.', '--rests-on', id, '--bar', 'Keep the painting intact.']);
  }
  return { scratch, dir, source, cli, create, runCommand, runShown };
}

export function writeLayeredPsd(file: string, red = 190): void {
  const { writePsd } = createRequire(new URL(import.meta.resolve('@rig-c/parts/package.json')))('ag-psd');
  const data = new Uint8ClampedArray(16 * 16 * 4);
  for (let i = 0; i < data.length; i += 4) data.set([red, 70, 60, 255], i);
  writeFileSync(file, new Uint8Array(writePsd({ width: 128, height: 128, children: [
    { name: 'topwear', left: 48, top: 48, imageData: { width: 16, height: 16, data } },
  ] }, { noBackground: true })));
}

export function exportPsdLayers(dir: string, folder: string, source: string): void {
  const searchPath = `${join(import.meta.dir, '../node_modules/.bin')}${delimiter}${process.env.PATH ?? ''}`;
  const result = Bun.spawnSync(['rig-parts', 'layers', '--export', folder, source], { cwd: dir, env: { ...process.env, PATH: searchPath } });
  expect(result.exitCode, `${result.stdout}\n${result.stderr}`).toBe(0);
}
