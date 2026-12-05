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
import { gitEnv, run, tempDir } from './helpers.ts';

const iso = new Date(EXAMPLE_NOW).toISOString();
const clocked = [process.execPath, join(import.meta.dir, 'cli-at.ts'), iso];
const seedRoot = realpathSync(tempDir('rig-create-1530-seeds-', { scope: 'suite' }));
const motion = join(seedRoot, 'motion');
const direction = join(seedRoot, 'direction');
let accepted: string;

beforeAll(async () => {
  accepted = await generateExampleCurrentLive(join(seedRoot, 'generated'), {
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
  if (!move?.runnable_command) throw new Error(`expected a runnable move, got ${JSON.stringify(move)}`);
  return move.runnable_command;
}

test('#1530 Parts replay reports a dirty tracked output before staging and the clean command runs unchanged', () => {
  const { dir, root, shell } = install(motion);
  for (const path of ['specs/rig/assemble.json', 'specs/rig/config.json']) {
    const config = join(dir, path);
    put(config, { ...json(config), motion_seams: [{ part: 'face', neighbour: 'torso' }] });
  }
  const field = 'current.parts';
  const reportPath = 'outputs/parts/check/parts-check.json';
  const report = join(dir, reportPath);
  const reportBefore = readFileSync(report);
  const record = join(dir, 'project.json');
  const recordBefore = readFileSync(record);
  const clean = next(dir);
  const cleanMove = clean.moves.find(move => move.field === field);
  const cleanCommand = literal(cleanMove);

  // Keep the writer's bound report byte-identical and change only this disposable project's index.
  const env = gitEnv();
  const git = (...args: string[]) => {
    const result = run(['git', ...args], dir, env);
    succeeds(result);
    return result.stdout.trimEnd();
  };
  const entry = /^([0-7]+) ([a-f0-9]+) 0\t(.+)$/.exec(git('ls-files', '--stage', '--', reportPath));
  if (!entry || entry[3] !== reportPath) throw new Error(`expected one tracked index entry for ${reportPath}`);
  const alternate = join(root, 'different-index-blob.json');
  put(alternate, { synthetic: 'index-only control' });
  const blob = git('hash-object', '-w', '--', alternate);
  const index = (digest: string) => git('update-index', '--cacheinfo', `${entry[1]},${digest},${reportPath}`);
  index(blob);
  try {
    const dirty = next(dir);
    const blocked = dirty.moves.find(move => move.field === field);
    if (!blocked) throw new Error(`dirty Parts replay is missing: ${JSON.stringify(dirty)}`);
    const act = blocked.act;
    expect(blocked.command).toBeNull();
    expect(blocked.runnable_command).toBeUndefined();
    expect(act).toContain('PROJECT_COMMIT_DIRTY');
    expect(act).toContain(reportPath);
    expect(existsSync(join(dir, 'outputs/parts.next'))).toBe(false);
    expect(readFileSync(record)).toEqual(recordBefore);
    expect(readFileSync(report)).toEqual(reportBefore);
  } finally { index(entry[2]!); }

  const command = literal(next(dir).moves.find(move => move.field === field));
  expect(command).toBe(cleanCommand);
  expect(command).toContain('bun x --no-install rig-parts check-parts');
  succeeds(shell(command));
  expect(readFileSync(record)).not.toEqual(recordBefore);
  const recordedReport = readFileSync(report);
  expect(JSON.parse(recordedReport.toString('utf8'))).toMatchObject({ exit_code: 0, refusals: [] });
  expect(json(record).current.parts.report).toEqual({ path: reportPath, sha256: sha256(recordedReport) });
  expect(next(dir).warnings ?? []).not.toContainEqual(expect.objectContaining({ code: 'OUTPUT_STALE', path: field }));
  expect(existsSync(join(dir, 'outputs/parts.next'))).toBe(false);
}, 60_000);

test('#1530 motion leaves the Parts snapshot optional unless the owner volunteers a signoff', () => {
  const { dir, root, cli } = install(motion);
  const snapshots = join(dir, 'evidence/structure/current-parts');
  const [name] = readdirSync(snapshots);
  expect(name).toBeDefined();
  const snapshot = join(snapshots, name!);
  renameSync(snapshot, join(root, 'retained-structure.json'));
  const words = join(dir, 'scratch/parts-words.txt');
  writeFileSync(words, 'I approve these synthetic parts.\n');
  const signoff = () => cli('signoff', 'parts-review', dir, '--by', 'owner', '--owner-chat', words, '--said-at', iso, '--relayed-by', 'agent');
  const record = join(dir, 'project.json');
  const recordBefore = readFileSync(record);
  const refused = signoff();
  expect(refused.code).not.toBe(0);
  expect(refused.stderr).toContain('STRUCTURE_DECISIONS_MISSING');
  expect(readFileSync(record)).toEqual(recordBefore);
  const field = 'current.parts.structure';
  const report = next(dir);
  expect(report.stage).toBe('motion');
  expect(report.awaits).not.toContain(field);
  expect(report.moves.some(move => move.field === field)).toBe(false);
  expect(report.moves.some(move => move.command?.includes('signoff parts-review'))).toBe(false);
  expect(report.moves.find(move => move.field === 'current.motion')?.command).toContain('rigc render ');
  succeeds(cli('structure-snapshot', dir));
  expect(readFileSync(snapshot)).toEqual(readFileSync(join(root, 'retained-structure.json')));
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

test('#1530 next rounds the owner prompt but installed commands write the exact take by option ID', () => {
  const { dir, cli, shell } = install(direction);
  const duration = 10 / 3;
  const rounded = /(?:^|[^\d.])3\.33(?!\d)/;
  const label = 'Keep the proposed post_composition';
  const path = 'evidence/interview/exact-take.json';
  const set = json(join(dir, 'evidence/interview/post_composition.json'));
  set.id = 'exact-take';
  set.drafted_at = iso;
  set.asks[0].options.find((option: { id: string }) => option.id === 'keep').fragment.compose.idle = { duration };
  put(join(dir, path), set);
  succeeds(cli('interview-options', 'post_composition', dir, '--file', path));

  const option = `keep — ${label} (Fixed camera · 3.33 s)`;
  const prompt = nextCommand([dir], EXAMPLE_NOW).stdout;
  const pending = next(dir);
  expect(prompt).toContain(option);
  const ask = pending.moves.find(move => move.role === 'human' && move.act.includes(option))?.act;
  expect(ask).toContain(option);
  expect(ask).not.toContain(String(duration));
  const isRelay = (move: NextMove) => move.command?.startsWith('rig-create interview-answer post_composition ');
  const relayMove = pending.moves.find(isRelay);
  const relay = literal(relayMove);
  expect(relayMove?.command).toBe(nextProject(dir, EXAMPLE_NOW).moves.find(isRelay)?.command);
  expect(relayMove?.command).not.toBe(relay);
  expect(prompt).toContain(relay);
  expect(relay).toContain('--pick');
  expect(relay).toContain('post_composition=<option-id>');
  // Only the owner display may contain the rounded value, not any printed command.
  expect(prompt.replace(option, '')).not.toMatch(rounded);

  const words = join(dir, 'scratch/post-words.txt');
  writeFileSync(words, 'Choose the centered exact-duration take.\n');
  succeeds(cli('interview-answer', 'post_composition', dir, '--set', path, '--sha256', sha256(readFileSync(join(dir, path))),
    '--pick', 'post_composition=keep', '--by', 'owner', '--relayed-by', 'agent', '--owner-chat', words, '--said-at', iso));
  const planMove = next(dir).moves.find(move => move.field === 'plan.steps');
  const plan = literal(planMove);
  expect(planMove?.command).toBe(nextProject(dir, EXAMPLE_NOW).moves.find(move => move.field === 'plan.steps')?.command);
  expect(plan).toContain('bun x --no-install rig-create plan add composition');
  const planText = nextCommand([dir], EXAMPLE_NOW).stdout;
  expect(planText).toContain(plan);
  expect(planText).not.toMatch(rounded);
  succeeds(shell(plan));
  const field = 'specs/direction/scene.json';
  const source = nextProject(dir, EXAMPLE_NOW).moves.find(move => move.field === field);
  expect(source?.command).toStartWith('rig-create scene write ');
  const sceneMove = next(dir).moves.find(move => move.field === field);
  const command = literal(sceneMove);
  expect(sceneMove?.command).toBe(source?.command);
  expect(command).toContain('bun x --no-install rig-create scene write');
  expect(command).toContain('--from-composition');
  const sceneText = nextCommand([dir], EXAMPLE_NOW).stdout;
  expect(sceneText).toContain(command);
  expect(sceneText).not.toMatch(rounded);
  succeeds(shell(command));
  expect(json(join(dir, 'specs/direction/direction.json')).take.duration).toBe(duration);
  const retained = json(join(dir, path)).asks[0].options.find((option: { id: string }) => option.id === 'keep');
  expect(retained.label).toBe(label);
  expect(retained.fragment.compose.idle.duration).toBe(duration);
}, 30_000);
