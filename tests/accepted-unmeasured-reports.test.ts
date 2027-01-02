import { afterEach, expect, test } from 'bun:test';
import { appendFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { EXAMPLE_NOW } from '../scripts/example-time.ts';
import { checkProject } from '../src/check.ts';
import { currentRecordHash, outputSetHash } from '../src/current.ts';
import { MOTION_SEAMS_UNMEASURED } from '../src/direction-motion-seams.ts';
import { derivedPlanFields } from '../src/derived-plan.ts';
import { freshProjectRecord } from '../src/init.ts';
import { stepStatusCommand } from '../src/progress-writers.ts';
import { PINNED_PACKAGES } from '../src/pins.ts';
import { handoffCommand } from '../src/review-handoff.ts';
import { structureSnapshotCommand } from '../src/structure-snapshot.ts';
import type { JsonObject } from '../src/templates.ts';
import { arr, obj } from './fixtures.ts';
import {
  reportPaths, sha, read, save, workedProject, beforeAcceptance, beforeAcceptanceWithoutPost, reportSource,
  bindSyntheticDirectionReport, skip, pass, expectedBoundSkip, expectRefusedAcceptance, expectedPartsAndRig,
  accept, publishAndAccept, handoffJson,
} from './accepted-unmeasured-fixture.ts';

const roots: string[] = [];
afterEach(() => {
  for (const dir of roots.splice(0)) rmSync(dir, { recursive: true, force: true });
});

test('derived See-through status points to next and layer binding without writing history', () => {
  const dir = mkdtempSync(join(tmpdir(), 'create-seethrough-status-'));
  roots.push(dir);
  const project = freshProjectRecord('synthetic-seethrough', EXAMPLE_NOW);
  const drafted_at = new Date(EXAMPLE_NOW).toISOString();
  obj(project.plan).steps = ['seethrough', 'assemble'].map(id => ({ id, ...derivedPlanFields(project, id), drafted_at }));
  save(dir, project);
  const before = readFileSync(join(dir, 'project.json'));
  const stepStatus = (id: string) => stepStatusCommand([id, 'in-progress', dir, '--by', 'operator'], EXAMPLE_NOW);
  expect(() => stepStatus('seethrough')).toThrow(expect.objectContaining({
    code: 'STEP_STATUS_TRANSITION',
    message: expect.stringMatching(/plan\.steps\[seethrough\].*rig-create next.*rig-create derived add.*rig-create record parts/),
  }));
  expect(() => stepStatus('assemble')).toThrow(expect.objectContaining({
    code: 'STEP_STATUS_TRANSITION',
    message: expect.stringContaining('plan.steps[assemble]: routine status is derived from the recorded output. Record a valid current.parts output with rig-create record parts'),
  }));
  expect(readFileSync(join(dir, 'project.json'))).toEqual(before);
});

test('Parts 2.75 acceptance keeps character readings and the bound direction SKIP in handoff', async () => {
  const { dir, project } = workedProject();
  expect(obj(obj(obj(project.current).rig).built_with)['@rig-c/parts']).toBe(PINNED_PACKAGES['@rig-c/parts']);
  const source = reportSource(dir, project, 'direction');
  const report = read(dir, source.report);
  const character = obj(obj(obj(report.characters).actor).bar_outcomes);
  expect(character).toMatchObject({ seam: pass, BREATH_VISIBLE: pass, BLINK_NO_HOLE: skip('no-blink-track'), STILL_REGIONS_DARK: pass });
  const rows = (bars: JsonObject, field: string, status: 'PASS' | 'SKIP') => Object.entries(bars).flatMap(([name, value]) => {
    const bar = obj(value);
    return bar.status === status ? [{ name, status, ...(typeof bar.reason === 'string' ? { reason: bar.reason } : {}),
      ...source, field: `${field}.${name}` }] : [];
  });
  // In this one-character scene, the top-level copy of an actor bar does not add a second reading.
  const scene = Object.fromEntries(Object.entries(obj(report.bar_outcomes)).filter(([name]) => !Object.hasOwn(character, name)));
  const expected: JsonObject[] = [
    ...expectedPartsAndRig(dir, project),
    ...rows(character, 'characters.actor.bar_outcomes', 'SKIP').filter(row => row.name !== 'SEAM_OVER_MOTION'),
    ...rows(scene, 'bar_outcomes', 'SKIP'),
    expectedBoundSkip(dir, project),
  ];
  expect(obj(arr(project.advances).at(-1)).unmeasured).toEqual(expected);
  beforeAcceptance(dir, project, 'direction');
  expect((await publishAndAccept(dir)).unmeasured).toEqual(expected);
  expect(obj(arr(read(dir).advances).at(-1))).not.toHaveProperty('not_applicable');
  const handoff = handoffJson(dir);
  expect(handoff).not.toHaveProperty('not_applicable');
  expect(handoff.unmeasured).toEqual(expected);
  expect(arr(handoff.measured).map(obj).filter(row => row.report === source.report)).toEqual([
    ...rows(character, 'characters.actor.bar_outcomes', 'PASS'),
    ...rows(scene, 'bar_outcomes', 'PASS'),
  ]);
  expect(handoffCommand([dir], EXAMPLE_NOW).stdout).toContain(MOTION_SEAMS_UNMEASURED);

  const priorJson = handoffCommand([dir, '--json'], EXAMPLE_NOW).stdout;
  const priorText = handoffCommand([dir], EXAMPLE_NOW).stdout;
  const accepted = read(dir);
  obj(arr(accepted.advances).at(-1)).not_applicable = [];
  save(dir, accepted);
  expect(handoffCommand([dir, '--json'], EXAMPLE_NOW).stdout).toBe(priorJson);
  expect(handoffCommand([dir], EXAMPLE_NOW).stdout).toBe(priorText);
});

test('a /2 layered-file acceptance records four bound exclusions apart from HOLEs', () => {
  const { dir, project } = workedProject();
  const path = reportPaths.parts;
  const { stage, inputs, parts, refusals, reported, holes, exit_code } = read(dir, path);
  const routePath = 'rig/route-run.json';
  const routeBytes = '{"route":"layered-file"}\n';
  writeFileSync(join(dir, 'outputs/parts', routePath), routeBytes);
  const plate = ['PARTS_PLATE_GHOST', 'PARTS_PLATE_STRUCTURE', 'PARTS_PLATE_SMEAR', 'PARTS_PLATE_STEPS'];
  const reason = 'the route has no model-inpainted plate';
  const remaining = arr(holes).map(obj).filter(row => !plate.includes(String(row.code)));
  const body: JsonObject = {
    spec: 'rig-parts-parts-check/2', stage: stage!,
    inputs: [...arr(inputs), { path: 'route-run.json', status: 'read', sha256: sha(routeBytes) }],
    parts: parts!, route: { value: 'layered-file', source: 'route-run.json' }, refusals: refusals!, reported: reported!,
    holes: remaining, not_applicable: plate.map(code => ({ code, object: 'parts', reason, line: `${code}: NOT APPLICABLE` })),
    exit_code: exit_code!,
  };
  const bytes = JSON.stringify(body);
  writeFileSync(join(dir, path), bytes);
  const report_sha256 = sha(bytes);
  const current = obj(project.current);
  const currentParts = obj(current.parts);
  currentParts.report = { path, sha256: report_sha256 };
  const files = arr(currentParts.files).map(obj);
  Object.assign(files.find(row => row.path === path)!, { sha256: report_sha256, bytes: bytes.length });
  files.push({ path: `outputs/parts/${routePath}`, sha256: sha(routeBytes), bytes: routeBytes.length });
  currentParts.files = files.sort((a, b) => String(a.path).localeCompare(String(b.path)));
  currentParts.files_sha256 = outputSetHash(files.map(row => ({ path: String(row.path), sha256: String(row.sha256) })));
  const rigParts = arr(obj(current.rig).built_from).map(obj).find(row => row.path === 'outputs/parts')!;
  rigParts.sha256 = currentParts.files_sha256;
  const rigSignoff = arr(project.signoffs).map(obj).find(row => row.stage === 'rig-review')!;
  obj(rigSignoff.target).record_sha256 = currentRecordHash(obj(current.rig));
  const partsSignoff = arr(project.signoffs).map(obj).find(row => row.stage === 'parts-review')!;
  const record_sha256 = currentRecordHash(currentParts);
  Object.assign(obj(partsSignoff.target), { record_sha256, files_sha256: currentParts.files_sha256 });
  save(dir, project);
  const structurePath = `evidence/structure/current-parts/${record_sha256}.json`;
  expect(structureSnapshotCommand([dir, '--out', structurePath]).exit).toBe(0);
  partsSignoff.structure = { path: structurePath, sha256: sha(readFileSync(join(dir, structurePath))) };
  beforeAcceptanceWithoutPost(dir, project);
  const acceptance = accept(dir);
  expect(acceptance.not_applicable).toEqual(plate.map((name, index) => ({
    name, reason, report: path, report_sha256, field: `not_applicable[${index}]`,
  })));
  const holesAt = (row: JsonObject): boolean => row.status === 'HOLE';
  expect(arr(acceptance.unmeasured).map(obj).filter(holesAt).map(row => row.name)).toEqual(remaining.map(row => row.code));
  expect(arr(handoffJson(dir).unmeasured).map(obj).filter(holesAt).map(row => row.name)).toEqual(remaining.map(row => row.code));
  expect(handoffJson(dir).not_applicable).toEqual(acceptance.not_applicable);
  const handoffText = handoffCommand([dir], EXAMPLE_NOW).stdout;
  const [outcomes, exclusions] = handoffText.split('\n  Not applicable:\n');
  expect(outcomes).toContain(': HOLE');
  expect(exclusions?.split('\n')).toEqual(plate.map((name, index) =>
    `  ${name}: NOT APPLICABLE — ${reason} (${path}#not_applicable[${index}])`));

  // Change only the synthetic acceptance. Handoff must use the stored wording.
  const accepted = read(dir);
  const stored = arr(obj(arr(accepted.advances).at(-1)).not_applicable).map(obj);
  stored[0]!.reason = 'stored acceptance reason';
  save(dir, accepted);
  expect(handoffJson(dir).not_applicable).toEqual(stored);
  expect(handoffCommand([dir], EXAMPLE_NOW).stdout).toContain('NOT APPLICABLE — stored acceptance reason');
});

test('Parts 2.72 check outcomes retain legacy SKIPs and Parts HOLEs alongside the bound verdict', async () => {
  const { dir, project } = workedProject();
  // Preserve the current bundle while replaying the check outcome shape from the Parts 2.72 worked example at cfd9dc99.
  const legacy = read(join(import.meta.dir, 'fixtures'), 'parts-2.72-direction-outcomes.json');
  const direction = bindSyntheticDirectionReport(dir, project, legacy);
  const directionReport = read(dir, direction.report);
  expect(obj(obj(directionReport.bar_outcomes).gate).status).toBe('PASS');
  expect(obj(directionReport.RECOMPOSITE_HOLES).status).toBe('SKIP');
  expect(directionReport).not.toHaveProperty('characters');
  const directionSkips = {
    seam: 'no-parts', BREATH_VISIBLE: 'no-parts', BLINK_NO_HOLE: 'no-parts', CHAIN_LAG: 'no-comparable-tracks',
    TIP_OVER_ROOT: 'no-parts', STILL_REGIONS_DARK: 'no-parts', TEXTURE_STRETCH: 'no-meshes',
    FEET_STAY_LEVEL: 'no-parts', STRESS_OFF_CHAIN: 'no-parts', LIMB_ONE_BONE: 'no-parts', SEAM_OVER_RANGE: 'no-parts',
    ART_JOINT_DISTANCE: 'undeclared', CUT_JOINT_MATERIAL: 'undeclared', SETUP_MATCHES_PAINTING: 'undeclared',
    BOUNDARY_COLOUR_STEP: 'undeclared', BEHIND_PART_SEAMS: 'undeclared',
  };
  const expected: JsonObject[] = [
    ...expectedPartsAndRig(dir, project),
    ...Object.entries(directionSkips).map(([name, reason]) => ({
      name, status: 'SKIP', reason, ...direction, field: `bar_outcomes.${name}`,
    })),
    expectedBoundSkip(dir, project),
  ];

  beforeAcceptance(dir, project, 'direction');
  expect(handoffJson(dir)).not.toHaveProperty('unmeasured');
  const acceptance = await publishAndAccept(dir);
  expect(acceptance).toMatchObject({ from_stage: 'direction', stage: 'accepted' });
  expect(acceptance.unmeasured).toEqual(expected);
  const rigSource = reportSource(dir, project, 'rig');
  const passing = [
    ...['gate', 'loop', 'seam', 'BREATH_VISIBLE', 'STILL_REGIONS_DARK', 'ANIMATIONS_DO_NOT_FOLD', 'SETUP_MATCHES_PAINTING']
      .map(name => ({ name, status: 'PASS', ...rigSource, field: `bar_outcomes.${name}` })),
    ...['gate', 'loop', 'ANIMATIONS_DO_NOT_FOLD']
      .map(name => ({ name, status: 'PASS', ...direction, field: `bar_outcomes.${name}` })),
  ];
  const json = handoffJson(dir);
  expect(json.unmeasured).toEqual(expected);
  expect(json.measured).toEqual(passing);
  const text = handoffCommand([dir], EXAMPLE_NOW);
  expect(text.exit).toBe(0);
  const lines = text.stdout.split('\n');
  const rig = obj(obj(project.current).rig);
  expect(lines[0]).toBe(`handoff: post work is on current.rig recorded at ${rig.at}`);
  expect(lines[1]).toBe(`  recorded files: ${arr(rig.files).length} (use --json for paths and SHA-256 hashes)`);
  expect(lines.slice(2)).toEqual([
    ...passing.map(row => `  ${row.name}: PASS (${row.report}#${row.field})`),
    ...expected.map(row => `  ${row.name}: ${row.status}${row.reason === undefined ? '' : ` — ${row.reason}`} (${row.report}#${row.field})`
      + ('code' in row ? ` [${row.code}]` : '')),
  ]);
  expect(text.stdout).not.toContain('RECOMPOSITE_HOLES');

  // Both handoff forms refuse once the bound direction report changes.
  appendFileSync(join(dir, direction.report), '\n');
  const checked = checkProject(dir, undefined, { now: EXAMPLE_NOW, readOnly: true });
  expect(checked.ok).toBe(false);
  expect(checked.refusals.map(({ code, path }) => ({ code, path }))).toEqual([
    { code: 'SIGNOFF_TARGET_STALE', path: 'signoffs[2].target' },
    { code: 'DIRECTION_OUTPUT_INTEGRITY', path: 'current.direction.report' },
    { code: 'DIRECTION_LOOP_SEAM_INVALID', path: direction.report },
    { code: 'DIRECTION_MOTION_SEAMS_BINDING', path: direction.report },
  ]);

  const refusedJson = handoffCommand([dir, '--json'], EXAMPLE_NOW);
  expect(refusedJson.exit).toBe(1);
  expect(JSON.parse(refusedJson.stdout)).toEqual({
    ok: false,
    project_dir: checked.project_dir,
    refusals: checked.refusals,
    warnings: checked.warnings,
  });

  const refusedText = handoffCommand([dir], EXAMPLE_NOW);
  expect(refusedText.exit).toBe(1);
  expect(refusedText.stdout).toBe('');
  expect(refusedText.stderr).toContain(`  path: ${direction.report}`);
}, 70_000);

test('synthetic Parts 2.73 top-level SKIPs use the bundle for the motion seam verdict', async () => {
  const { dir, project } = workedProject();
  const bar_outcomes = { gate: pass, seam: skip('no-parts'), SEAM_OVER_MOTION: skip('no-root-gate') };
  const source = bindSyntheticDirectionReport(dir, project, { bar_outcomes });
  beforeAcceptance(dir, project, 'direction');
  const expected: JsonObject[] = [
    ...expectedPartsAndRig(dir, project),
    { name: 'seam', ...bar_outcomes.seam, ...source, field: 'bar_outcomes.seam' },
    expectedBoundSkip(dir, project),
  ];
  expect((await publishAndAccept(dir)).unmeasured).toEqual(expected);
  expect(handoffJson(dir).unmeasured).toEqual(expected);
}, 70_000);

test('a legacy direction with the no-parts motion seam marker lists every named no-parts check', () => {
  const { dir, project } = workedProject();
  bindSyntheticDirectionReport(dir, project, {
    bar_outcomes: {
      gate: pass, seam: skip('no-parts'), BREATH_VISIBLE: skip('no-parts'), BLINK_NO_HOLE: skip('no-reading'),
      SEAM_OVER_MOTION: skip('no-parts'), TIP_OVER_ROOT: skip('no-parts'),
    },
    TIP_OVER_ROOT: skip('No applicable reading.'),
  });
  beforeAcceptance(dir, project, 'direction');
  expectRefusedAcceptance(dir, [
    'bar_outcomes.seam', 'bar_outcomes.BREATH_VISIBLE', 'bar_outcomes.SEAM_OVER_MOTION', 'bar_outcomes.TIP_OVER_ROOT',
  ]);
});
