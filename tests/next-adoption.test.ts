import { afterEach, expect, test } from 'bun:test';
import { cpSync, existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { outputSetHash } from '../src/current.ts';
import { freshProjectRecord } from '../src/init.ts';
import { nextProject, type NextReport } from '../src/next.ts';
import { OWNER_CHAT_SOURCE } from '../src/owner-chat.ts';
import { testClock } from './clock.ts';
import { arr, fixture, obj } from './fixtures.ts';
import { treeDigest } from './helpers.ts';
import { stageDraftRigOut } from './rig-producer-fixture.ts';
import type { JsonObject } from '../src/templates.ts';
import { REPO, CHAIN_NOW, sha256, runMainCapture, printedArgs, isRecordAdoption, moveTuples } from './next-test-helpers.ts';

afterEach(() => testClock.reset());

test('#1030 next keeps stale current repairs and defers missing builds until their stages', () => {
  const dir = fixture(project => {
    obj(project.interview).order = obj(freshProjectRecord('synthetic-stale-outputs', CHAIN_NOW).interview).order;
    const frames = { path: 'outputs/motion/frames.json', sha256: sha256('{}'), bytes: 2 };
    const report = { path: 'outputs/direction/check/check.json', sha256: sha256('{}'), bytes: 2 };
    const run = { path: 'outputs/direction/compose-run.json', sha256: sha256('{}'), bytes: 2 };
    const metadata = { at: new Date(CHAIN_NOW).toISOString(), built_by: 'agent', built_with: {} };
    project.current = {
      direction: { ...metadata, files: [report, run], files_sha256: outputSetHash([report, run]),
        built_from: [{ path: frames.path, sha256: frames.sha256 }], run: { path: run.path, sha256: run.sha256 },
        report: { path: report.path, sha256: report.sha256 } },
      motion: { ...metadata, files: [frames], files_sha256: outputSetHash([frames]),
        built_from: [{ path: 'specs/motion/schedule.json', sha256: sha256('[]') }],
        rebuild: { recorded: false, note: 'Synthetic render without a run record' } },
    };
  }, 'project.json', { 'specs/motion/schedule.json': '[]', 'outputs/motion/frames.json': '{}' });
  const outputs = (report: NextReport) => report.moves.filter(move => move.field.startsWith('current.'));
  expect(outputs(nextProject(dir, CHAIN_NOW))).toEqual([]);

  writeFileSync(join(dir, 'specs/motion/schedule.json'), '[1]');
  const before = treeDigest(dir);
  const report = nextProject(dir, CHAIN_NOW);
  expect(report.refusals.filter(finding => finding.code === 'CURRENT_MALFORMED')).toEqual([]);
  expect(report.warnings?.filter(warning => warning.code === 'OUTPUT_STALE').map(warning => warning.path))
    .toEqual(['current.motion', 'current.direction']);
  const moves = outputs(report);
  const fields = ['current.motion', 'current.direction'];
  expect(moves.map(move => move.field)).toEqual(fields);
  expect(report.awaits.filter(field => fields.includes(field))).toEqual(fields);
  expect(moves[0]).toMatchObject({ role: 'agent', command: null,
    act: expect.stringContaining('Obtain the render arguments from the operator') });
  expect(moves[1]).toMatchObject({ role: 'agent', command: null,
    act: expect.stringContaining('obtain the compose arguments from the operator') });
  expect(treeDigest(dir)).toEqual(before);
});

const DEFAULT_RIG_CONFIG = 'specs/rig/config.json';

function adoptionFixture({ current = false, config }: { current?: boolean; config?: string } = {}) {
  const at = '2026-10-01T00:00:00.000Z';
  const older = 'outputs/v1/out/rig/rig.json';
  const latest = 'outputs/v2/out/rig/rig.json';
  const parts = 'outputs/v2/out/parts.json';
  const frames = 'outputs/v2/idle/frames.json';
  const post = 'outputs/v3/compose/take.json';
  const bindings = (...paths: string[]) => paths.map(path => ({ path, sha256: sha256('{}'), bytes: 2 }));
  const configBinding = config && config !== DEFAULT_RIG_CONFIG ? bindings(config)[0] : undefined;
  const dir = realpathSync(fixture(project => {
    project.stage = 'interview';
    project.signoffs = [];
    project.advances = [];
    project.plan = { steps: [] };
    project.scenes = [];
    project.review_acts = [];
    delete project.direction_contract;
    const interview = obj(project.interview);
    for (const item of arr(interview.waypoints).map(obj)) {
      if (item.id !== 'seethrough' && item.id !== 'assemble') delete item.guide;
    }
    for (const item of arr(obj(interview.post).items).map(obj)) delete item.guide;
    const build = { at, built_by: 'agent', built_with: { '@rig-c/parts': '2.57.0' }, provenance: { sections: {} }, evidence: [], verdicts: [] };
    if (current) project.current = {};
    project.versions = [
      { ...build, n: 1, kind: 'rig', outputs: bindings(older) },
      { ...build, n: 2, kind: 'rig', outputs: bindings(latest, parts, frames),
        ...(configBinding && { provenance: { sections: {}, config: configBinding } }),
        verdicts: [{ review: 'rig-review', verdict: 'accepted', by: 'user', at, verbatim: 'Accept the synthetic rig.', on_items: [] }] },
      { ...build, n: 3, kind: 'post', rig_version: 2, outputs: bindings(post) },
    ];
  }, 'example-numbered/example-project.json', { [older]: '{}', [latest]: '{}', [parts]: '{}', [frames]: '{}', [post]: '{}',
    ...(config ? { [config]: '{}' } : {}) }));
  const file = join(dir, 'project.json');
  return { dir, file, latest, frames, post };
}

test('#1030/#1044 next offers in-place adoption in a current project using verified outputs of the latest live numbered version', () => {
  const numbered = adoptionFixture();
  expect(obj(JSON.parse(readFileSync(numbered.file, 'utf8'))).current).toBeUndefined();
  const legacy = nextProject(numbered.dir, CHAIN_NOW);
  expect(legacy.refusals).toEqual([]);
  expect(legacy.moves.filter(move => move.field.startsWith('current.') || isRecordAdoption(move.command))).toEqual([]);

  const { dir, file, latest, frames } = adoptionFixture({ current: true });
  const moves = () => nextProject(dir, CHAIN_NOW).moves.filter(move => isRecordAdoption(move.command));
  const before = treeDigest(dir);
  expect(nextProject(dir, CHAIN_NOW).refusals).toEqual([]);
  expect(moves().map(move => [move.command, move.act])).toEqual([
    [`rig-create record parts --adopt ${dir}`, 'Adopt the bound parts output of v2 in place.'],
    [`rig-create record rig --adopt ${dir}`, 'Adopt the bound rig output of v2 in place.'],
    [`rig-create record motion --adopt ${dir}`, 'Adopt the bound motion output of v2 in place.'],
    [`rig-create record direction --adopt ${dir}`, 'Adopt the bound direction output of v3 in place.'],
  ]);
  expect(treeDigest(dir)).toEqual(before);

  const original = readFileSync(file);
  for (const kind of ['parts', 'motion', 'direction', 'rig']) {
    const command = moves().find(move => move.field === `current.${kind}`)!.command!;
    expect(runMainCapture(printedArgs(command).slice(1), CHAIN_NOW).code).toBe(0);
    expect(moves().some(move => move.field === `current.${kind}`)).toBe(false);
  }
  expect(moves()).toEqual([]);
  writeFileSync(file, original);

  writeFileSync(join(dir, latest), '[]');
  rmSync(join(dir, frames));
  expect(moves().map(move => move.field)).toEqual(['current.parts', 'current.direction']);

  const project = JSON.parse(readFileSync(file, 'utf8')) as JsonObject;
  const reopenedAt = new Date(CHAIN_NOW - 500).toISOString();
  project.reopens = [{ stage: 'post', from_stage: 'direction-review', at: reopenedAt, by: 'owner', verbatim: 'Revisit the post.',
    source: OWNER_CHAT_SOURCE, said_at: reopenedAt, relayed_by: 'synthetic-relay', steps_before: [] }];
  writeFileSync(file, JSON.stringify(project));
  expect(moves().map(move => move.field)).toEqual(['current.parts']);

  delete project.reopens;
  writeFileSync(file, JSON.stringify({ ...project, current: {} }));
  const outputs = nextProject(dir, CHAIN_NOW).moves.filter(move => move.field.startsWith('current.'));
  expect(outputs.map(move => move.command)).toEqual([
    `rig-create record parts --adopt ${dir}`,
    `rig-create record parts ${dir} --from outputs/parts.next --config specs/rig/config.json`,
    `rig-create record rig ${dir} --from outputs/rig.next --config specs/rig/config.json`,
    `rig-create record motion ${dir} --from outputs/motion.next`,
    `rig-create record direction --adopt ${dir}`,
    `rig-create record direction ${dir} --from outputs/direction.next --direction specs/direction/direction.json`,
  ]);
});

test('#1030/#1044 adopted rig and motion need canonical replacements before downstream producer recording', () => {
  const { dir, frames, post } = adoptionFixture();
  const adoption = runMainCapture(['record', 'rig', '--adopt', dir], CHAIN_NOW);
  expect(adoption.code).toBe(0);
  expect(adoption.stderr).toContain('Adopting this output will stop numbered verdict moves from being offered for this project.');
  expect(existsSync(join(dir, DEFAULT_RIG_CONFIG))).toBe(false);
  const outputChoices = (root = dir) => {
    const result = nextProject(root, CHAIN_NOW);
    expect(result.refusals).toEqual([]);
    expect(result.warnings?.filter(warning => warning.code === 'OUTPUT_STALE') ?? []).toEqual([]);
    return result.moves.filter(move => /^current\.(rig|motion|direction)$/.test(move.field));
  };
  const adoptable = outputChoices();
  expect(adoptable.map(move => move.command)).toEqual([
    null,
    `rig-create record motion --adopt ${dir}`,
    `rig-create record direction --adopt ${dir}`,
  ]);
  expect(adoptable[0]?.act).toContain('Rebuild the adopted rig as a canonical output under outputs/rig/. Record the replacement before recording dependent producer outputs.');
  expect(adoptable[0]?.act).toContain('RECORD_CONFIG_MISMATCH: current.rig');
  const parts = nextProject(dir, CHAIN_NOW).moves.filter(move => move.field === 'current.parts');
  expect(parts.map(move => move.command)).toEqual([`rig-create record parts --adopt ${dir}`, null]);
  expect(parts[1]!.act).toContain('RECORD_CONFIG_MISMATCH: current.parts');

  // Unavailable numbered files leave the canonical producers as the recovery route.
  rmSync(join(dir, frames));
  const missingMotion = outputChoices();
  expect(missingMotion.map(move => move.field)).toEqual(['current.rig', 'current.direction']);
  expect(missingMotion[0]).toMatchObject({
    command: null,
    act: expect.stringContaining('RECORD_CONFIG_MISMATCH: current.rig'),
  });
  expect(missingMotion[1]?.command).toBe(`rig-create record direction --adopt ${dir}`);

  writeFileSync(join(dir, frames), '{}');
  expect(runMainCapture(printedArgs(adoptable[1]!.command!).slice(1), CHAIN_NOW).code).toBe(0);
  rmSync(join(dir, post));
  const missingDirection = outputChoices();
  expect(missingDirection.map(move => move.field)).toEqual(['current.rig', 'current.motion']);
  expect(missingDirection[1]).toMatchObject({ command: null,
    act: expect.stringContaining('Rebuild current.rig first. Rebuild the adopted motion as a canonical output') });

  const motionOnly = adoptionFixture();
  expect(runMainCapture(['record', 'motion', '--adopt', motionOnly.dir], CHAIN_NOW).code).toBe(0);
  rmSync(join(motionOnly.dir, motionOnly.post));
  const withoutAdoptedRig = outputChoices(motionOnly.dir);
  const rig = withoutAdoptedRig.filter(move => move.field === 'current.rig');
  expect(rig.map(move => move.command)).toEqual([`rig-create record rig --adopt ${motionOnly.dir}`, null]);
  expect(rig[1]!.act).toContain('RECORD_CONFIG_MISMATCH: current.rig');
  expect(withoutAdoptedRig.find(move => move.field === 'current.motion')?.command)
    .toBe(`rig-create record motion ${motionOnly.dir} --from outputs/motion.next`);
  expect(withoutAdoptedRig.some(move => move.field === 'current.direction')).toBe(false);

  mkdirSync(dirname(join(motionOnly.dir, DEFAULT_RIG_CONFIG)), { recursive: true });
  writeFileSync(join(motionOnly.dir, DEFAULT_RIG_CONFIG), '{}');
  const recovered = nextProject(motionOnly.dir, CHAIN_NOW).moves;
  for (const kind of ['parts', 'rig']) {
    expect(recovered.filter(move => move.field === `current.${kind}`).map(move => move.command)).toEqual([
      `rig-create record ${kind} --adopt ${motionOnly.dir}`,
      `rig-create record ${kind} ${motionOnly.dir} --from outputs/${kind}.next --config ${DEFAULT_RIG_CONFIG}`,
    ]);
  }
});

test.each([
  { source: 'the default config', config: DEFAULT_RIG_CONFIG },
  { source: 'provenance.config', config: 'evidence/rig source.json' },
])('#1044 next offers the adopted rig replacement using $source', ({ config }) => {
  const { dir, file } = adoptionFixture({ config });
  expect(runMainCapture(['record', 'rig', '--adopt', dir], CHAIN_NOW).code).toBe(0);
  const rig = obj(obj(obj(JSON.parse(readFileSync(file, 'utf8'))).current).rig);
  expect(rig.built_from).toEqual(config === DEFAULT_RIG_CONFIG ? [] : [{ path: config, sha256: sha256('{}') }]);
  const before = treeDigest(dir);
  const report = nextProject(dir, CHAIN_NOW);
  expect(report.refusals).toEqual([]);
  const replacements = report.moves.filter(move => move.field === 'current.rig');
  expect(moveTuples(replacements)).toEqual([['agent', 'rig-create record rig', null]]);
  expect(printedArgs(replacements[0]!.command!)).toEqual(['rig-create', 'record', 'rig', dir, '--from', 'outputs/rig.next', '--config', config]);
  expect(treeDigest(dir)).toEqual(before);
});

test('#1030 stale rig hides both adoption and producer offers for missing downstream kinds', () => {
  const input = 'evidence/rig source.json';
  const { dir, post } = adoptionFixture({ config: input });
  expect(runMainCapture(['record', 'rig', '--adopt', dir], CHAIN_NOW).code).toBe(0);
  rmSync(join(dir, post));
  expect(nextProject(dir, CHAIN_NOW).moves.some(move => move.command === `rig-create record motion --adopt ${dir}`)).toBe(true);
  mkdirSync(dirname(join(dir, DEFAULT_RIG_CONFIG)), { recursive: true });
  writeFileSync(join(dir, DEFAULT_RIG_CONFIG), '{}');
  writeFileSync(join(dir, input), '[]');
  const result = nextProject(dir, CHAIN_NOW);
  expect(result.refusals).toEqual([]);
  expect(result.warnings?.filter(warning => warning.code === 'OUTPUT_STALE').map(warning => warning.path)).toEqual(['current.rig']);
  expect(result.moves.filter(move => move.field.startsWith('current.')).map(move => move.field)).toEqual(['current.parts', 'current.parts', 'current.rig']);
  expect(moveTuples(result.moves.filter(move => move.field === 'current.rig'))).toEqual([['agent', null, null]]);
  expect(result.awaits).not.toContain('current.motion');
  expect(result.awaits).not.toContain('current.direction');
});

test('#1030 stale adopted motion and direction keep rebuild guidance after the canonical rig prerequisite', () => {
  const { dir, file } = adoptionFixture();
  for (const kind of ['rig', 'motion', 'direction']) {
    expect(runMainCapture(['record', kind, '--adopt', dir], CHAIN_NOW).code).toBe(0);
  }
  const record = JSON.parse(readFileSync(file, 'utf8')) as JsonObject;
  const current = obj(record.current);
  for (const kind of ['motion', 'direction']) {
    const input = `specs/${kind}/synthetic.json`;
    mkdirSync(dirname(join(dir, input)), { recursive: true });
    writeFileSync(join(dir, input), '[]');
    obj(current[kind]).built_from = [{ path: input, sha256: sha256('{}') }];
  }
  writeFileSync(file, JSON.stringify(record));
  const original = treeDigest(dir);
  const report = nextProject(dir, CHAIN_NOW);
  expect(report.refusals).toEqual([]);
  expect(report.warnings?.filter(warning => warning.code === 'OUTPUT_STALE').map(warning => warning.path))
    .toEqual(['current.motion', 'current.direction']);
  const outputs = report.moves.filter(move => /^current\.(rig|motion|direction)$/.test(move.field));
  expect(outputs.map(move => move.field)).toEqual(['current.rig', 'current.motion', 'current.direction']);
  expect(outputs[0]?.act).toContain('Rebuild the adopted rig as a canonical output');
  expect(outputs[1]).toMatchObject({ command: null, act: expect.stringContaining('Obtain the render arguments from the operator') });
  expect(outputs[2]).toMatchObject({ command: null, act: expect.stringContaining('obtain the compose arguments from the operator') });
  expect(treeDigest(dir)).toEqual(original);
});

test('#1030 canonical rig replacement surfaces stale adopted motion then stale adopted direction', () => {
  const { dir } = adoptionFixture();
  for (const kind of ['parts', 'rig', 'motion', 'direction']) {
    expect(runMainCapture(['record', kind, '--adopt', dir], CHAIN_NOW).code).toBe(0);
  }
  expect(nextProject(dir, CHAIN_NOW).moves.filter(move => move.field.startsWith('current.'))).toEqual([]);

  const producer = join(REPO, 'templates/example-draft');
  const from = 'outputs/rig.next';
  const config = 'specs/rig/config.json';
  stageDraftRigOut(join(dir, from), join(dir, config));
  mkdirSync(dirname(join(dir, config)), { recursive: true });
  cpSync(join(producer, 'config.json'), join(dir, config));
  cpSync(join(producer, 'interview-requirements.json'), join(dirname(join(dir, config)), 'interview-requirements.json'));
  const model = readFileSync(join(dir, from, 'check/build/skeleton.model.json'));
  writeFileSync(join(dir, from, 'check/check.json'), JSON.stringify({
    spec: 'rig-parts-check/1', bar_outcomes: {}, build: { model_sha256: sha256(model) }, PASS: true,
  }));
  // A fixture outside Git gets record's ignore and commit WARNs, which this test does not exercise.
  expect(runMainCapture(['record', 'rig', dir, '--from', from, '--config', config], CHAIN_NOW))
    .toMatchObject({ code: 0 });
  const original = treeDigest(dir);

  const report = nextProject(dir, CHAIN_NOW);
  const fields = ['current.motion', 'current.direction'];
  expect(report.refusals).toEqual([]);
  expect(report.warnings?.filter(warning => warning.code === 'OUTPUT_STALE').map(warning => warning.path)).toEqual(fields);
  expect(report.awaits.filter(field => field.startsWith('current.'))).toEqual(fields);
  expect(report.moves.filter(move => move.field.startsWith('current.'))).toEqual([
    expect.objectContaining({ field: fields[0], command: null, act: expect.stringContaining('Obtain the render arguments from the operator') }),
    expect.objectContaining({ field: fields[1], command: null, act: expect.stringContaining('obtain the compose arguments from the operator') }),
  ]);
  expect(treeDigest(dir)).toEqual(original);
});
