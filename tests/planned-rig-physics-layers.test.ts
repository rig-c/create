import { expect, test } from 'bun:test';
import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { delimiter, dirname, join } from 'node:path';
import { decodePng } from '@rig-c/core/plate';
import { EXAMPLE_SOURCE_DATE_EPOCH } from '../scripts/example-time.ts';
import { main } from '../src/cli.ts';
import { sha256 } from '../src/current.ts';
import { nextCommand } from '../src/next.ts';
import { derivedCommand } from '../src/prepared-inputs.ts';
import { shellWord } from '../src/shell-word.ts';
import { TEST_NOW } from './clock.ts';
import { arr, obj, step } from './fixtures.ts';
import { missingLayers, read, write, check, motionProject, runShownProducer, plannedLayersProject, writeLayeredPsd, exportPsdLayers } from './planned-rig-physics-fixture.ts';

test('the optional PSD export and binding clear the legacy See-through warning', () => {
  const dir = motionProject(project => { project.derived = []; });
  const legacy = check(dir);
  expect(legacy.refusals).toEqual([]);
  expect(legacy.warnings).toContainEqual(expect.objectContaining({ code: missingLayers, path: 'plan.steps[seethrough]',
    message: expect.stringContaining('rig-parts layers --export <run-folder> <PSD>, then run rig-create derived add --source <PSD> --file <run-folder>') }));
  const completion = step(read(dir), 'seethrough').status_history;
  const art = 'inputs/synthetic.psd';
  const folder = 'derived/legacy-layers';
  writeLayeredPsd(join(dir, art));
  expect(main(['input', 'add', art, dir, '--origin', 'Synthetic authored PSD'], TEST_NOW)).toBe(0);
  exportPsdLayers(dir, folder, art);
  expect(derivedCommand(['add', dir, '--source', art, '--file', folder], TEST_NOW + 1).exit).toBe(0);
  expect(step(read(dir), 'seethrough')).toMatchObject({ status: 'done', status_history: completion! });
  const checked = check(dir);
  expect(checked).toMatchObject({ bound_layers: folder, refusals: [] });
  expect(checked.warnings.map(finding => finding.code)).not.toContain(missingLayers);
});

test('#1536 next registers a copied authored PSD before exporting and binding its layers', () => {
  const { scratch, dir, cli, create, runCommand } = plannedLayersProject();
  create(['step-status', 'seethrough', 'in-progress', dir, '--by', 'agent']);
  const outside = join(scratch, 'owner art.psd');
  const retained = 'inputs/owner art.psd';
  writeLayeredPsd(outside);
  const before = readFileSync(join(dir, 'project.json'));
  const text = nextCommand([dir], TEST_NOW + 1).stdout;
  expect(text).toContain('copy it into the project under inputs/');
  const register = text.split('\n').map(line => line.trim()).find(line => line.startsWith('rig-create input add '));
  const bind = text.split('\n').map(line => line.trim()).find(line => line.startsWith('rig-create derived add '));
  if (!register || !bind) throw new Error(text);
  const refused = cli(['input', 'add', outside, dir, '--origin', 'Synthetic authored PSD'], TEST_NOW + 1);
  expect(refused.exitCode).toBe(1);
  expect(refused.stderr.toString()).toContain('INPUT_PATH_INVALID');
  expect(readFileSync(join(dir, 'project.json'))).toEqual(before);

  cpSync(outside, join(dir, retained));
  runCommand(register.replace("'inputs/<authored-file.psd>'", shellWord(retained)).replace("'<origin>'", "'Synthetic authored PSD'"), TEST_NOW + 1);
  runShownProducer(dir, 'rig-parts layers --export', TEST_NOW + 2,
    command => command.replace("'<layered-input>'", shellWord(retained)));
  runCommand(bind.replace('--source inputs/painting.png', `--source ${shellWord(retained)}`), TEST_NOW + 2);
  expect(check(dir).bound_layers).toBe('inputs/layers');
  expect(obj(arr(read(dir).derived)[0]).source).toEqual({ path: retained, sha256: sha256(readFileSync(outside)) });
});

test('#1561 next runs assemble, propose and check with the registered flattened PNG beside an authored PSD', () => {
  const { scratch, dir, source, create, runShown } = plannedLayersProject('flattened artwork.png');
  const painting = 'inputs/flattened artwork.png';
  const art = 'inputs/authored artwork.psd';
  const layers = 'inputs/layers';
  const assembly = 'specs/rig/assemble.json';
  const rigConfig = 'specs/rig/config.json';
  const requirements = 'specs/rig/interview-requirements.json';
  const example = join(import.meta.dir, '../templates/example-current');
  let now = TEST_NOW + 1;

  const flattened = readFileSync(join(dir, painting));
  const { width, height, data } = decodePng(flattened);
  const manifest = read(source, 'layers/layers.json');
  const children = arr(manifest.layers).map(raw => {
    const { filename, name, left, top } = obj(raw);
    const png = decodePng(readFileSync(join(source, 'layers', String(filename))));
    return { name: String(name), left: Number(left), top: Number(top),
      imageData: { ...png, data: new Uint8ClampedArray(png.data) } };
  });
  // Reuse the lower torso pixels as a separate bottomwear layer. The flattened painting stays identical.
  const torso = children.find(layer => layer.name === 'topwear')!;
  const top = 80;
  const skirt = { name: 'bottomwear', left: torso.left, top, imageData: {
    width: torso.imageData.width, height: torso.top + torso.imageData.height - top,
    data: torso.imageData.data.slice((top - torso.top) * torso.imageData.width * 4),
  } };
  children.splice(children.indexOf(torso) + 1, 0, skirt);
  const { writePsd } = createRequire(new URL(import.meta.resolve('@rig-c/parts/package.json')))('ag-psd');
  const psd = Buffer.from(writePsd({ width, height, imageData: { width, height, data: new Uint8ClampedArray(data) }, children },
    { noBackground: true }));
  writeFileSync(join(dir, art), psd);
  create(['input', 'add', art, dir, '--origin', 'Synthetic authored PSD'], now++);
  create(['step-status', 'seethrough', 'in-progress', dir, '--by', 'agent'], now++);

  const path = [dirname(process.execPath), join(import.meta.dir, '../node_modules/.bin'), process.env.PATH ?? ''].join(delimiter);
  const runPrinted = (operation: string, placeholders: Readonly<Record<string, string>> = {}, usesPainting = true, exit = 0): string => {
    const printed = nextCommand([dir], now++).stdout;
    const prefix = `rig-parts ${operation} `;
    const command = printed.split('\n').map(line => line.trim().replace(/^\[producer\] \([^)]*\) /, ''))
      .find(line => line.startsWith(prefix) || line.includes(`&& ${prefix}`));
    if (!command) throw new Error(printed);
    if (usesPainting) expect(command).toContain(`--source ${shellWord(painting)} `);
    let invocation = command;
    for (const [placeholder, value] of Object.entries(placeholders)) {
      const token = shellWord(placeholder);
      expect(invocation).toContain(token);
      invocation = invocation.replace(token, shellWord(value));
    }
    expect(invocation).not.toMatch(/'<[^']+>'/);
    const result = Bun.spawnSync(['/bin/sh', '-c', invocation], {
      cwd: dir, env: { ...process.env, PATH: path, SOURCE_DATE_EPOCH: EXAMPLE_SOURCE_DATE_EPOCH },
      stdout: 'pipe', stderr: 'pipe', timeout: 20_000,
    });
    expect(result.exitCode, `${invocation}\n${result.stdout}\n${result.stderr}`).toBe(exit);
    return `${result.stdout}\n${result.stderr}`;
  };

  runPrinted('layers --export', { '<layered-input>': art }, false);
  runShown('rig-create derived add', now++);
  runShown('rig-create step-status seethrough done', now++);
  expect(check(dir).bound_layers).toBe(layers);
  expect(read(dir)).toMatchObject({ painting, inputs: [
    expect.objectContaining({ path: painting, sha256: sha256(flattened) }),
    expect.objectContaining({ path: art, sha256: sha256(psd) }),
  ], derived: [expect.objectContaining({ path: layers, source: { path: art, sha256: sha256(psd) } })] });

  const assembleSpec = read(example, assembly);
  arr(obj(assembleSpec.assemble).plan).splice(2, 0, ['skirt', 'full', 'bottomwear']);
  mkdirSync(join(dir, dirname(assembly)), { recursive: true });
  write(dir, assembly, assembleSpec);
  runPrinted('assemble');
  runPrinted('check-parts', {}, false);
  runShown('rig-create record parts', now++);
  create(['structure-snapshot', dir], now++);
  create(['advance', 'rigging', dir, '--retain-parts-check', 'evidence/parts-check.json'], now++);

  const reason = 'Keep the synthetic rigid torso.';
  const fixed = 'Keep the painted view.';
  writeFileSync(join(dir, 'plans/rigging.md'), `${fixed} ${reason}\n`);
  writeFileSync(join(dir, 'plans/motion.md'), 'Give the body a four-second breathing loop.\n');
  for (const step of ['rigging', 'motion']) create(['plan', 'propose', step, dir, '--by', 'agent', '--file', `plans/${step}.md`], now++);
  for (const [id, value, quote] of [
    ['turn', { mode: 'fixed' }, fixed], ['meshes', { bust: { excluded: true, reason } }, reason],
  ] as const) {
    write(scratch, 'value.json', value);
    writeFileSync(join(scratch, 'quote.txt'), quote);
    create(['interview-decision', id, dir, '--by', 'agent', '--reasoning-file', join(scratch, 'reason.txt'),
      '--value-file', join(scratch, 'value.json'), '--plan-quote-file', join(scratch, 'quote.txt')], now++);
  }
  for (const step of ['bones', 'meshes', 'constraints', 'motion']) {
    create(['plan', 'add', step, dir, '--by', 'agent', ...(step === 'constraints' ? ['--no-physics-required'] : [])], now++);
  }
  runShown('rig-create advance motion', now++);
  const draft = nextCommand([dir], now).stdout;
  expect(draft).toContain('list its exact part name under not_swinging');
  expect(draft).toContain('AUTHORING.md#CHECK_CARRIER_NOT_EXCITED and #CHECK_TIP_OVER_ROOT');
  expect(existsSync(join(dir, 'outputs/rig.next'))).toBe(false);
  const proposal = 'scratch/rig proposal';
  runPrinted('propose', { '<new-proposal-folder>': proposal });
  const proposed = read(dir, `${proposal}/proposal.json`);
  expect(arr(proposed.bones).length).toBeGreaterThan(0);
  expect(arr(obj(proposed.motion).tracks)).toContainEqual(expect.objectContaining({ chain: 'skirt_c' }));

  // Author the small, independently checked example rig after the exploratory proposal.
  const rigSpec = read(example, rigConfig);
  rigSpec.assemble = assembleSpec.assemble!;
  obj(rigSpec.regions).skirt = 'body';
  write(dir, rigConfig, rigSpec);
  const requirementSpec = read(example, requirements);
  write(dir, requirements, requirementSpec);
  expect(nextCommand([dir], now).stdout).not.toContain('not_swinging');
  runPrinted('rig', {}, false);
  const rig = read(dir, 'outputs/rig.next/rig.json');
  expect(rig.slots).toContainEqual(expect.objectContaining({ name: 'skirt', bone: 'body', attachment: 'skirt' }));
  const reportPath = 'outputs/rig.next/check/check.json';
  const red = runPrinted('check', {}, true, 1);
  const report = read(dir, reportPath);
  expect(red).toContain('CHECK_TIP_OVER_ROOT');
  expect(report).toMatchObject({ PASS: false, TIP_OVER_ROOT: { status: 'FAIL' }, BREATH_VISIBLE: { status: 'PASS' } });
  // The fitted skirt rides the body as a rigid region throughout the idle.
  write(dir, requirements, { ...requirementSpec, not_swinging: ['skirt'] });
  runPrinted('check');
  expect(read(dir, 'outputs/rig.next/check/check.json')).toMatchObject({
    PASS: true,
    TIP_OVER_ROOT: { status: 'SKIP', declared_not_swinging: ['skirt'],
      parts: [expect.objectContaining({ part: 'skirt', unmeasured_reason: 'declared_not_swinging' })] },
    SETUP_MATCHES_PAINTING: { status: 'PASS',
      regions: [expect.objectContaining({ name: 'whole-painting', status: 'PASS', pixel_count: 0 })] },
  });
  expect(readFileSync(join(dir, painting))).toEqual(flattened);
  expect(readFileSync(join(dir, art))).toEqual(psd);
}, 90_000);
