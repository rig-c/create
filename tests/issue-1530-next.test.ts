import { beforeAll, expect, test } from 'bun:test';
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, symlinkSync, writeFileSync } from 'node:fs';
import { delimiter, dirname, join } from 'node:path';
import { EXAMPLE_NOW, EXAMPLE_SOURCE_DATE_EPOCH } from '../scripts/example-time.ts';
import { generateExampleCurrentLive } from '../scripts/generate-example-current.ts';
import { sha256 } from '../src/current.ts';
import { JOB_BINDING_FILE, JOB_OUTBOX_DIRECTORY } from '../src/job-outbox.ts';
import { nextCommand, nextProject, type NextMove, type NextReport } from '../src/next.ts';
import { shellWord } from '../src/shell-word.ts';
import { VISIBLE_SWAY_SPEC } from '../src/visible-sway.ts';
import { run, tempDir } from './helpers.ts';

const iso = new Date(EXAMPLE_NOW).toISOString();
const clocked = [process.execPath, join(import.meta.dir, 'cli-at.ts'), iso];
let motion: string;
let direction: string;
let accepted: string;

beforeAll(async () => {
  const root = realpathSync(tempDir('rig-create-1530-seeds-', { scope: 'suite' }));
  motion = join(root, 'motion');
  direction = join(root, 'direction');
  accepted = await generateExampleCurrentLive(join(root, 'generated'), {
    withSignoffs: false,
    replay: {
      recordedRig(dir) { cpSync(dir, motion, { recursive: true }); },
      beforeCompositionPick(dir) {
        const liveState = new Set([join(dir, JOB_BINDING_FILE), join(dir, JOB_OUTBOX_DIRECTORY)]);
        cpSync(dir, direction, { recursive: true, filter: path => !liveState.has(path) });
      },
    },
  });
}, 120_000);

function install(source: string) {
  const root = realpathSync(tempDir('rig-create-1530-'));
  const dir = join(root, "synthetic actor's rig");
  cpSync(source, dir, { recursive: true });
  const bin = join(dir, 'node_modules/.bin');
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, 'rig-create'), `#!/bin/sh\nexec ${clocked.map(shellWord).join(' ')} "$@"\n`, { mode: 0o700 });
  for (const tool of ['rig-parts', 'rigc']) {
    symlinkSync(join(import.meta.dir, '../node_modules/.bin', tool), join(bin, tool));
  }
  const node = Bun.which('node');
  const env = {
    PATH: [dirname(process.execPath), ...(node ? [dirname(node)] : []), '/usr/bin', '/bin'].join(delimiter),
    SOURCE_DATE_EPOCH: EXAMPLE_SOURCE_DATE_EPOCH,
  };
  return {
    dir, root,
    cli: (...args: string[]) => run([...clocked, ...args], dir, env),
    shell: (command: string) => run(['/bin/sh', '-c', command], root, env),
  };
}

const json = (path: string) => JSON.parse(readFileSync(path, 'utf8'));
const put = (path: string, contents: unknown) => writeFileSync(path, JSON.stringify(contents) + '\n');
const next = (dir: string) => JSON.parse(nextCommand([dir, '--json'], EXAMPLE_NOW).stdout) as NextReport;
const succeeds = (result: ReturnType<typeof run>) => expect(result.code, result.stdout + result.stderr).toBe(0);

function literal(move: NextMove | undefined): string {
  if (!move?.command) throw new Error(`expected a runnable move, got ${JSON.stringify(move)}`);
  expect(move.command).toBe(move.runnable_command);
  return move.command;
}

test('#1530 Parts replay reports a dirty tracked output before staging and the clean command runs unchanged', () => {
  const { dir, root, shell } = install(motion);
  for (const path of ['specs/rig/assemble.json', 'specs/rig/config.json']) {
    const config = join(dir, path);
    put(config, { ...json(config), motion_seams: [{ part: 'face', neighbour: 'torso' }] });
  }
  const field = 'current.parts';
  const report = join(dir, 'outputs/parts/check/parts-check.json');
  const retained = join(root, 'retained-parts-check.json');
  const record = join(dir, 'project.json');
  const before = readFileSync(record);
  renameSync(report, retained);
  try {
    const blocked = next(dir).moves.find(move => move.field === field);
    expect(blocked).toMatchObject({ command: null, act: expect.stringContaining('PROJECT_COMMIT_DIRTY') });
    expect(blocked?.act).toContain('outputs/parts/check/parts-check.json');
    expect(existsSync(join(dir, 'outputs/parts.next'))).toBe(false);
    expect(readFileSync(record)).toEqual(before);
  } finally { renameSync(retained, report); }
  const command = literal(next(dir).moves.find(move => move.field === field));
  expect(command).toContain('bun x --no-install rig-parts check-parts');
  succeeds(shell(command));
  expect(readFileSync(record)).not.toEqual(before);
  expect(existsSync(join(dir, 'outputs/parts.next'))).toBe(false);
}, 60_000);

test('#1530 motion next provides the executable Parts snapshot without requiring the optional signoff', () => {
  const { dir, root, cli, shell } = install(motion);
  const snapshots = join(dir, 'evidence/structure/current-parts');
  const [name] = readdirSync(snapshots);
  expect(name).toBeDefined();
  const snapshot = join(snapshots, name!);
  renameSync(snapshot, join(root, 'retained-structure.json'));
  const words = join(dir, 'scratch/parts-words.txt');
  writeFileSync(words, 'I approve these synthetic parts.\n');
  const signoff = () => cli('signoff', 'parts-review', dir, '--by', 'owner', '--owner-chat', words, '--said-at', iso, '--relayed-by', 'agent');
  const refused = signoff();
  expect(refused.code).not.toBe(0);
  expect(refused.stderr).toContain('STRUCTURE_DECISIONS_MISSING');
  const field = 'current.parts.structure';
  const report = next(dir);
  expect(report.stage).toBe('motion');
  expect(report.awaits).not.toContain(field);
  expect(report.moves.some(move => move.command?.includes('signoff parts-review'))).toBe(false);
  const command = literal(report.moves.find(move => move.field === field));
  expect(nextCommand([dir], EXAMPLE_NOW).stdout).toContain(command);
  succeeds(shell(command));
  expect(readFileSync(snapshot)).toEqual(readFileSync(join(root, 'retained-structure.json')));
  expect(next(dir).moves.some(move => move.field === field)).toBe(false);
  succeeds(signoff());
}, 30_000);

test('#1530 omitting unused Parts structure on an accepted project preserves the terminal report', () => {
  const { dir, root } = install(accepted);
  const before = next(dir);
  expect(before).toMatchObject({ stage: 'accepted', accepted: true, awaits: [], refusals: [] });
  expect(before.moves.map(move => move.field)).toEqual(['current.rig']);
  const snapshots = join(dir, 'evidence/structure/current-parts');
  const [name] = readdirSync(snapshots);
  expect(name).toBeDefined();
  renameSync(join(snapshots, name!), join(root, 'retained-optional-structure.json'));
  expect(next(dir)).toEqual(before);
});

test('#1530 next replays the bound split check with the actual owner sway rule', () => {
  const { dir, root, cli, shell } = install(motion);
  const words = join(dir, 'scratch/sway-words.txt');
  const reason = join(dir, 'scratch/sway-reason.txt');
  const bar = join(dir, 'scratch/sway-bar.txt');
  const rule = join(dir, 'scratch/sway-rule.json');
  const subject = { part: 'lantern', slot: 'lantern', attachment: 'lantern' };
  writeFileSync(words, 'Measure two output pixels of visible sway.\n');
  writeFileSync(reason, 'Relay the synthetic owner rule.\n');
  writeFileSync(bar, 'Measure the lantern sway at two output pixels.\n');
  put(rule, { spec: VISIBLE_SWAY_SPEC, metric: 'peak_to_peak_tip_minus_root_x', unit: 'output_px', comparator: 'gte',
    subject, threshold_px: 2 });
  succeeds(cli('plan', 'bar-amend', 'motion', dir, '--by', 'agent', '--bar-file', bar,
    '--quote-file', words, '--reason-file', reason, '--rule-file', rule));

  const field = 'plan.steps[motion].rule';
  const report = next(dir);
  expect(report.warnings).toContainEqual(expect.objectContaining({ code: 'VISIBLE_SWAY_REQUIRED', path: field }));
  const command = literal(report.moves.find(move => move.field === field));
  expect(command).toContain('bun x --no-install rig-parts check');
  const original = 'specs/rig/interview-requirements.json';
  const before = readFileSync(join(dir, original));
  const text = nextCommand([dir], EXAMPLE_NOW).stdout;
  expect(text).toContain(command);

  const raw = join(dir, 'outputs/rig/check/check.json');
  const retained = join(root, 'retained-check.json');
  const record = join(dir, 'project.json');
  const originalRecord = readFileSync(record);
  renameSync(raw, retained);
  try {
    expect(shell(command).code).not.toBe(0);
    expect(existsSync(join(dir, 'outputs/rig.next'))).toBe(false);
    expect(readFileSync(record)).toEqual(originalRecord);
  } finally { renameSync(retained, raw); }

  const requestPath = /specs\/rig\/visible-sway-[a-f0-9]{64}\.json/.exec(command)?.[0];
  if (!requestPath) throw new Error('expected a retained sway request');
  const occupied = join(dir, requestPath);
  const retainedInput = join(root, 'retained-unrelated-requirements.json');
  writeFileSync(occupied, 'Keep the existing operator input.\n');
  try {
    expect(next(dir).moves.find(move => move.field === field)?.command).toBeNull();
    expect(shell(command).code).not.toBe(0);
    expect(existsSync(join(dir, 'outputs/rig.next'))).toBe(false);
    expect(readFileSync(occupied, 'utf8')).toBe('Keep the existing operator input.\n');
    expect(readFileSync(record)).toEqual(originalRecord);
  } finally { renameSync(occupied, retainedInput); }

  succeeds(shell(command));
  const recorded = json(raw);
  expect(recorded.visible_sway).toMatchObject({ spec: VISIBLE_SWAY_SPEC, subject, threshold_px: 2 });
  expect(['PASS', 'FAIL', 'SKIP']).toContain(recorded.visible_sway.status);
  const request = join(dir, 'outputs/rig/check', recorded.requirements.file.path);
  expect(json(request)).toEqual({ ...JSON.parse(before.toString('utf8')), visible_sway: { ...subject, threshold_px: 2 } });
  expect(readFileSync(join(dir, original))).toEqual(before);
}, 90_000);

test('#1530 CLI JSON commands execute using installed tools and the copyable option keeps exact seconds', () => {
  const { dir, cli, shell } = install(direction);
  const duration = 10 / 3;
  const path = 'evidence/interview/exact-take.json';
  const set = json(join(dir, 'evidence/interview/post_composition.json'));
  set.id = 'exact-take';
  set.drafted_at = iso;
  set.asks[0].options.find((option: { id: string }) => option.id === 'keep').fragment.compose.idle = { duration };
  put(join(dir, path), set);
  succeeds(cli('interview-options', 'post_composition', dir, '--file', path));

  const option = `(Fixed camera · ${duration} s)`;
  expect(nextCommand([dir], EXAMPLE_NOW).stdout).toContain(option);
  expect(next(dir).moves.some(move => move.role === 'human' && move.act.includes(option))).toBe(true);

  const words = join(dir, 'scratch/post-words.txt');
  writeFileSync(words, 'Choose the centered exact-duration take.\n');
  succeeds(cli('interview-answer', 'post_composition', dir, '--set', path, '--sha256', sha256(readFileSync(join(dir, path))),
    '--pick', 'post_composition=keep', '--by', 'owner', '--relayed-by', 'agent', '--owner-chat', words, '--said-at', iso));
  const plan = literal(next(dir).moves.find(move => move.field === 'plan.steps'));
  expect(plan).toContain('bun x --no-install rig-create plan add composition');
  succeeds(shell(plan));
  const field = 'specs/direction/scene.json';
  const source = nextProject(dir, EXAMPLE_NOW).moves.find(move => move.field === field);
  expect(source?.command).toStartWith('rig-create scene write ');
  const command = literal(next(dir).moves.find(move => move.field === field));
  expect(command).toContain('bun x --no-install rig-create scene write');
  expect(nextCommand([dir], EXAMPLE_NOW).stdout).toContain(command);
  succeeds(shell(command));
  expect(json(join(dir, 'specs/direction/direction.json')).take.duration).toBe(duration);
  expect(json(join(dir, path)).asks[0].options[0].label).toBe('Keep the proposed post_composition');
}, 30_000);
