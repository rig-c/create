import { expect, test } from 'bun:test';
import { cpSync, existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { exportLayers, readPsdLayers } from '@rig-c/parts/src/layers.ts';
import { checkProject, type CheckReport } from '../src/check.ts';
import { sha256 } from '../src/current.ts';
import { derivedCommand } from '../src/prepared-inputs.ts';
import { shellWord } from '../src/shell-word.ts';
import { TEST_NOW } from './clock.ts';
import { arr, obj, step } from './fixtures.ts';
import { code, undeclared, missingLayers, unregisteredPsd, layersSourceMismatch, path, read, write, check, next, explicitProject, motionProject, reportWithCount, bindReport, expectRefusedWrite, status, stampLayers, useOldDirectionMoves, runShownWriter, runShownProducer, plannedLayersProject, writeLayeredPsd, exportPsdLayers } from './planned-rig-physics-fixture.ts';

test.each(['painting', 'painting with a registered PSD', 'PSD'])('next binds a %s layers run and moves on through the public CLI', (kind) => {
  const { scratch, dir, source, cli, create, runCommand, runShown } = plannedLayersProject();
  const painting = 'inputs/painting.png';
  const art = 'inputs/art with space.psd';
  const unregistered = 'evidence/unregistered.psd';
  const folder = 'inputs/layers';
  const input = kind === 'PSD' ? join(dir, art) : 'scratch/painting-layers';
  if (kind !== 'painting') {
    writeLayeredPsd(join(dir, art));
    if (kind !== 'PSD') create(['input', 'add', art, dir, '--origin', 'Synthetic authored PSD']);
  }
  if (kind !== 'PSD') cpSync(join(source, 'layers'), join(dir, input), { recursive: true });
  create(['step-status', 'seethrough', 'in-progress', dir, '--by', 'agent']);
  expect(existsSync(join(dir, folder))).toBe(false);
  expect(check(dir).bound_layers).toBeUndefined();
  if (kind === 'painting with a registered PSD') {
    cpSync(join(dir, input), join(dir, folder), { recursive: true });
    expect(read(dir, `${folder}/layers.json`).source).toBeUndefined();
  } else {
    runShownProducer(dir, 'rig-parts layers --export', TEST_NOW + 1,
      command => command.replace("'<layered-input>'", shellWord(input)));
  }
  const actualSource = kind === 'PSD' ? art : painting;
  if (kind === 'PSD') {
    const artBytes = readFileSync(join(dir, art));
    expect(read(dir, `${folder}/layers.json`).source).toMatchObject({
      path: input, format: 'psd', sha256: sha256(artBytes), parts_version: expect.any(String), command: 'rig-parts layers --export',
    });
    const beforeRegistration = readFileSync(join(dir, 'project.json'));
    const register = next(dir, TEST_NOW + 2).moves.find(move => move.field === 'plan.steps[seethrough]');
    expect(register?.command).toBe(`rig-create input add ${shellWord(art)} ${shellWord(dir)} --origin '<origin>'`);
    expect(readFileSync(join(dir, 'project.json'))).toEqual(beforeRegistration);
    runCommand(register!.command!.replace("'<origin>'", "'Synthetic authored PSD'"), TEST_NOW + 2);

    const bind = (psd: string) => derivedCommand(['add', dir, '--source', psd, '--file', folder], TEST_NOW + 2);
    cpSync(join(dir, art), join(dir, unregistered));
    expectRefusedWrite(dir, unregisteredPsd, () => bind(unregistered));
    const scratchPsd = 'scratch/unregistered.psd';
    cpSync(join(dir, art), join(dir, scratchPsd));
    expectRefusedWrite(dir, 'SCRATCH_BINDING_FORBIDDEN', () => bind(scratchPsd));
    const mismatchedRun = join(scratch, 'mismatched-layers');
    const matchingRun = join(scratch, 'matching-layers');
    writeLayeredPsd(join(dir, art), 100);
    const changedHash = sha256(readFileSync(join(dir, art)));
    try {
      const drift = next(dir, TEST_NOW + 2);
      expect(drift.refusals).toContainEqual(expect.objectContaining({ code: 'INPUT_FILE_CHANGED' }));
      expect(drift.moves.some(move => move.command?.startsWith('rig-create derived add '))).toBe(false);
      expectRefusedWrite(dir, layersSourceMismatch, () => bind(art));
      exportPsdLayers(dir, mismatchedRun, input);
    } finally {
      writeFileSync(join(dir, art), artBytes);
    }
    // The input record is intact again. Only the active export names different source bytes.
    renameSync(join(dir, folder), matchingRun);
    renameSync(mismatchedRun, join(dir, folder));
    try {
      const report = next(dir, TEST_NOW + 2);
      expect(report.refusals).toEqual([]);
      const mismatch = report.moves.find(move => move.field === 'plan.steps[seethrough]');
      expect(mismatch?.command).toBeNull();
      expect(mismatch?.act ?? '').toContain(layersSourceMismatch);
      expect(mismatch?.act ?? '').toContain(sha256(artBytes));
      expect(mismatch?.act ?? '').toContain(changedHash);
    } finally {
      renameSync(join(dir, folder), mismatchedRun);
      renameSync(matchingRun, join(dir, folder));
    }
    const other = 'inputs/other.psd';
    writeFileSync(join(dir, other), Buffer.concat([artBytes, Buffer.from([0])]));
    create(['input', 'add', other, dir, '--origin', 'Different registered PSD bytes'], TEST_NOW + 2);
    const beforeRefusal = readFileSync(join(dir, 'project.json'));
    for (const supplied of [[other], [painting], [art, painting]]) {
      const refused = cli(['derived', 'add', dir, ...supplied.flatMap(path => ['--source', path]), '--file', folder], TEST_NOW + 2);
      expect(refused.exitCode).toBe(1);
      expect(refused.stderr.toString()).toContain(`rig-create: ${layersSourceMismatch}:`);
      expect(readFileSync(join(dir, 'project.json'))).toEqual(beforeRefusal);
    }
  }
  const advice = next(dir, TEST_NOW + 2).moves.find(move => move.command?.startsWith('rig-create derived add '));
  if (kind === 'painting') {
    expect(advice?.command).toEndWith(`--source ${painting} --file ${folder}`);
    expect(advice?.act).toContain(`${input}/layers.json`);
    expect(advice?.act).toContain("Confirm that wrapper's painting lineage");
  } else if (kind === 'painting with a registered PSD') {
    expect(advice?.command).toEndWith(`--source '<actual-layer-source>' --file ${folder}`);
    expect(advice?.act).toContain('actual export invocation');
    expect(advice?.act).toContain('PNG actually used by See-through');
    expect(`${advice?.command}\n${advice?.runnable_command}\n${advice?.act}`).not.toContain(art);
  } else {
    expect(advice?.command).toBe(`rig-create derived add ${shellWord(dir)} --source ${shellWord(art)} --file ${folder}`);
  }
  runCommand(advice!.command!.replace("'<actual-layer-source>'", actualSource), TEST_NOW + 2);
  expect(obj(arr(read(dir).derived)[0])).toMatchObject({ kind: 'run', path: folder,
    source: { path: actualSource, sha256: sha256(readFileSync(join(dir, actualSource))) } });
  expect(obj(arr(read(dir).derived)[0]).operation).toBeUndefined();
  if (kind === 'painting') {
    const retained = join(scratch, 'retained-layers');
    renameSync(join(dir, folder), retained);
    try {
      const repair = next(dir, TEST_NOW + 3).moves.find(move => move.field === 'plan.steps[seethrough]');
      expect(repair?.command).toContain('rig-parts layers --export');
      expect(repair?.act).toContain(`--source ${painting} --file`);
    } finally {
      renameSync(retained, join(dir, folder));
    }
    writeLayeredPsd(join(dir, art));
    create(['input', 'add', art, dir, '--origin', 'Unrelated synthetic PSD'], TEST_NOW + 3);
    expectRefusedWrite(dir, layersSourceMismatch,
      () => derivedCommand(['add', dir, '--source', art, '--file', folder], TEST_NOW + 3));
  }
  runShown('rig-create step-status seethrough done', TEST_NOW + 3);
  const checked = JSON.parse(create(['interview', '--check', dir, '--json'], TEST_NOW + 4)) as CheckReport;
  expect(checked).toMatchObject({ ok: true, bound_layers: folder });
  const moves = next(dir, TEST_NOW + 4).moves;
  expect(moves.some(move => move.command?.includes('rig-parts layers --export'))).toBe(false);
  expect(moves.some(move => move.command?.includes(`rig-parts assemble --source ${painting} --full ${folder}`))).toBe(true);
  expect(read(dir).painting).toBe(painting);
  if (kind === 'PSD') {
    // The former writer could bind the same bytes at an unregistered path.
    const historical = read(dir);
    obj(obj(arr(historical.derived)[0]).source).path = unregistered;
    const oldReport = checkProject(dir, historical, { now: TEST_NOW + 4, readOnly: true });
    expect(oldReport.bound_layers).toBeUndefined();
    expect(oldReport.refusals.map(finding => [finding.code, finding.path])).toEqual([[missingLayers, 'plan.steps[seethrough]']]);

    const retained = join(scratch, 'retained.psd');
    renameSync(join(dir, art), retained);
    try {
      const refused = cli(['interview', '--check', dir, '--json'], TEST_NOW + 5);
      expect(refused.exitCode).toBe(1);
      expect(JSON.parse(refused.stdout.toString()).refusals).toContainEqual(expect.objectContaining({
        code: 'DERIVED_FILE_UNREADABLE', path: 'derived[0].source.path',
      }));
      const repair = next(dir, TEST_NOW + 5).moves.find(move => move.field === 'plan.steps[seethrough]');
      expect(repair).toMatchObject({ command: null, act: expect.stringContaining('Restore the recorded bytes') });
    } finally {
      renameSync(retained, join(dir, art));
    }
    expect(checkProject(dir, undefined, { now: TEST_NOW + 6, readOnly: true }).bound_layers).toBe(folder);

    const pngNamedPsd = 'evidence/painting.psd';
    const paintingBytes = readFileSync(join(dir, painting));
    writeFileSync(join(dir, pngNamedPsd), paintingBytes);
    create(['input', 'add', pngNamedPsd, dir, '--origin', 'Synthetic PNG with a PSD suffix'], TEST_NOW + 7);
    const mislabeled = read(dir);
    obj(arr(mislabeled.derived)[0]).source = { path: pngNamedPsd, sha256: sha256(paintingBytes) };
    expect(checkProject(dir, mislabeled, { now: TEST_NOW + 8, readOnly: true }).bound_layers).toBeUndefined();
    mislabeled.painting = pngNamedPsd;
    expect(checkProject(dir, mislabeled, { now: TEST_NOW + 8, readOnly: true }).bound_layers).toBe(folder);
  }
}, 30_000);

test('Parts staging binds the existing PSD export at derived/layers before assembling', () => {
  const { dir, source, create, runCommand } = plannedLayersProject();
  const painting = 'inputs/painting.png';
  const art = 'inputs/art with space.psd';
  const earlier = 'evidence/earlier-layers';
  const folder = 'derived/layers';
  cpSync(join(source, 'layers'), join(dir, earlier), { recursive: true });
  create(['derived', 'add', dir, '--source', painting, '--file', earlier]);
  create(['step-status', 'seethrough', 'in-progress', dir, '--by', 'agent']);
  expect(check(dir).bound_layers).toBe(earlier);

  writeLayeredPsd(join(dir, art));
  create(['input', 'add', art, dir, '--origin', 'Synthetic authored PSD']);
  exportPsdLayers(dir, folder, art);
  const move = next(dir, TEST_NOW + 1).moves.find(move => move.field === 'current.parts');
  expect(move?.command).toBe(`rig-create derived add ${shellWord(dir)} --source ${shellWord(art)} --file ${folder}`);
  runCommand(move!.command!, TEST_NOW + 1);
  const resumed = next(dir, TEST_NOW + 2).moves.find(move => move.field === 'current.parts');
  expect(resumed?.command).toContain(`rig-parts assemble --source ${painting} --full ${folder}`);
  expect(read(dir).derived).toEqual([
    expect.objectContaining({ path: earlier }),
    expect.objectContaining({ path: folder, source: { path: art, sha256: sha256(readFileSync(join(dir, art))) } }),
  ]);
}, 30_000);

test('next restores a missing PSD Layers run with a historical painting binding', () => {
  const { scratch, dir, create, runShown } = plannedLayersProject();
  const painting = 'inputs/painting.png';
  const art = 'inputs/art.psd';
  const folder = 'inputs/layers';
  const seethrough = 'plan.steps[seethrough]';
  writeLayeredPsd(join(dir, art));
  create(['input', 'add', art, dir, '--origin', 'Synthetic authored PSD']);
  create(['step-status', 'seethrough', 'in-progress', dir, '--by', 'agent']);
  exportLayers(readPsdLayers(join(dir, art)), join(dir, folder));
  expect(read(dir, `${folder}/layers.json`).source).toBeUndefined();
  const unbound = next(dir, TEST_NOW + 2).moves.find(move => move.field === seethrough);
  expect(unbound?.command).toEndWith(`--source '<actual-layer-source>' --file ${folder}`);

  const custom = 'inputs/layers-other';
  const retained = join(scratch, 'retained-layers');
  renameSync(join(dir, folder), join(dir, custom));
  create(['derived', 'add', dir, '--source', art, '--file', custom], TEST_NOW + 2);
  expect(checkProject(dir, undefined, { now: TEST_NOW + 3, readOnly: true }).bound_layers).toBe(custom);
  renameSync(join(dir, custom), retained);
  try {
    const report = checkProject(dir, undefined, { now: TEST_NOW + 3, readOnly: true });
    expect(report.bound_layers).toBeUndefined();
    const missing = report.warnings.find(finding => finding.code === 'DERIVED_RESULT_MISSING' && finding.path === 'derived[0].path');
    expect(missing).toBeDefined();
    const repairs = next(dir, TEST_NOW + 3).moves.filter(move => move.field === seethrough);
    expect(repairs).toHaveLength(1);
    expect(repairs[0]!.command).toBeNull();
    expect(repairs[0]!.act).toContain(missing!.message);
  } finally {
    renameSync(retained, join(dir, folder));
  }

  // Preserve the historical declaration and append the actual export source.
  create(['derived', 'add', dir, '--source', painting, '--file', folder], TEST_NOW + 3);
  const historical = arr(read(dir).derived);
  expect(historical).toHaveLength(2);
  create(['derived', 'add', dir, '--source', art, '--file', folder], TEST_NOW + 4);
  const record = read(dir);
  const [, paintingRun, psdRun] = arr(record.derived).map(obj);
  expect(arr(record.derived)).toEqual([...historical, psdRun!]);
  expect(record.painting).toBe(painting);
  for (const [entry, source] of [[paintingRun, painting], [psdRun, art]] as const) {
    expect(entry).toMatchObject({ kind: 'run', path: folder,
      source: { path: source, sha256: sha256(readFileSync(join(dir, source))) } });
  }
  expect(psdRun?.members).toEqual(paintingRun?.members);
  expect(psdRun?.sha256).toBe(paintingRun?.sha256);
  const checked = JSON.parse(create(['interview', '--check', dir, '--json'], TEST_NOW + 5)) as CheckReport;
  expect(checked).toMatchObject({ ok: true, bound_layers: folder, refusals: [] });
  expect(checked.warnings).toContainEqual(expect.objectContaining({ code: 'DERIVED_RESULT_MISSING', path: 'derived[0].path' }));
  expect(next(dir, TEST_NOW + 5).moves.some(move => move.field === seethrough)).toBe(false);

  for (const [source, missingBindings] of [[painting, [1]], [art, [0, 2]]] as const) {
    const retained = join(scratch, 'retained-source');
    renameSync(join(dir, source), retained);
    try {
      const report = checkProject(dir, undefined, { now: TEST_NOW + 5, readOnly: true });
      expect(report.bound_layers).toBe(folder);
      expect(report.refusals.filter(finding => finding.code === 'DERIVED_FILE_UNREADABLE').map(finding => finding.path))
        .toEqual(missingBindings.map(index => `derived[${index}].source.path`));
    } finally {
      renameSync(retained, join(dir, source));
    }
  }

  renameSync(join(dir, folder), retained);
  try {
    const report = checkProject(dir, undefined, { now: TEST_NOW + 5, readOnly: true });
    expect(report.bound_layers).toBeUndefined();
    const missing = report.warnings.filter(finding => finding.code === 'DERIVED_RESULT_MISSING');
    expect(missing.map(finding => finding.path)).toEqual(['derived[0].path', 'derived[1].path', 'derived[2].path']);
    const moves = next(dir, TEST_NOW + 5).moves;
    const paintingBindings = moves.flatMap(move => [move.command ?? '', move.runnable_command ?? '', ...move.act.split('\n')])
      .filter(line => line.includes('rig-create derived add ') && line.includes(`--source ${painting} --file`));
    expect(paintingBindings).toEqual([]);
    const repairs = moves.filter(move => move.field === seethrough);
    expect(repairs, JSON.stringify(moves)).toHaveLength(1);
    expect(repairs[0]!.command).toBeNull();
    expect(repairs[0]!.act).toContain(missing[2]!.message);
    expect(repairs[0]!.act).toContain('Restore the recorded bytes');
  } finally {
    renameSync(retained, join(dir, folder));
  }
  runShown('rig-create step-status seethrough done', TEST_NOW + 6);
  const moves = next(dir, TEST_NOW + 7).moves;
  expect(moves.some(move => move.field === seethrough)).toBe(false);
  expect(moves.some(move => `${move.command}\n${move.act}`.includes('rig-create derived add '))).toBe(false);
  expect(moves.some(move => move.command?.includes(`rig-parts assemble --source ${painting} --full ${folder}`))).toBe(true);
  expect(read(dir).derived).toEqual(record.derived);
}, 30_000);

test('next on accepted current history repairs Layers and leaves the unstamped constraints complete', () => {
  const dir = explicitProject(project => {
    stampLayers(project);
    project.derived = [];
    delete step(project, 'constraints').physics_required;
    useOldDirectionMoves(project);
  });
  const report = next(dir);
  expect(report.accepted).toBe(false);
  expect(report.refusals.map(finding => finding.code)).toEqual([missingLayers]);
  expect(report.refusals).toContainEqual(expect.objectContaining({ code: missingLayers, field: 'plan.steps[seethrough]' }));
  expect(report.warnings).toContainEqual(expect.objectContaining({ code: undeclared, path }));
  expect(report.moves.filter(move => move.field === path)).toEqual([]);
  expect(report.moves.some(move => move.command?.startsWith('rig-create advance '))).toBe(false);
  runShownWriter(dir, 'rig-create derived add', TEST_NOW + 3);
  expect(next(dir, TEST_NOW + 4).refusals).toEqual([]);
});

test('next sequences reopen, declaration, rig rebuild and done on a completed undeclared row', () => {
  const dir = motionProject();
  let now = TEST_NOW;
  expect(status(dir, 'constraints', 'in-progress', now++).exit).toBe(0);
  runShownWriter(dir, 'rig-create plan revise constraints', now++, '--physics-required');
  expectRefusedWrite(dir, code, () => status(dir, 'constraints', 'done', now));
  const configPath = 'specs/rig/config.json';
  const config = read(dir, configPath);
  obj(arr(config.bones)[0]).tip = [64, 16];
  config.constraints = [{ type: 'physics', name: 'body_wind', bone: 'body', rotate: 1, inertia: 0 }];
  write(dir, configPath, config);
  const beforeBuild = readFileSync(join(dir, 'project.json'));
  const build = runShownProducer(dir, 'rig-parts rig', now++);
  expect(build).not.toMatch(/rig-parts check |rig-create record rig /);
  expect(readFileSync(join(dir, 'project.json'))).toEqual(beforeBuild);
  expect(existsSync(join(dir, 'outputs/rig.next/check'))).toBe(false);
  const checkMove = next(dir, now).moves.find(move => move.field === 'current.rig');
  expect(checkMove?.command).toContain('&& rig-parts check --rig outputs/rig.next ');
  expect(checkMove?.command).not.toContain('rig-create record rig ');
  // Use a synthetic attestation for the done preview. The real producer-backed
  // check/record path is exercised independently of this test's timeout.
  bindReport(dir, reportWithCount(dir, 1));
  runShownWriter(dir, 'rig-create step-status constraints done', now++);
  expect(step(read(dir), 'constraints')).toMatchObject({ status: 'done', physics_required: true });
});
