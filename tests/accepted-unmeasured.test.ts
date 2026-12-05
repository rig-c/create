import { afterEach, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { appendFileSync, cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { EXAMPLE_NOW } from '../scripts/example-time.ts';
import { amendCommand } from '../src/amend-writer.ts';
import { checkProject } from '../src/check.ts';
import { currentRecordHash, outputSetHash } from '../src/current.ts';
import { DIRECTION_MOTION_SEAMS_SINCE } from '../src/current-direction.ts';
import { MOTION_SEAMS_INVENTORY, MOTION_SEAMS_REPORT, MOTION_SEAMS_UNMEASURED } from '../src/direction-motion-seams.ts';
import { derivedPlanFields } from '../src/derived-plan.ts';
import { freshProjectRecord } from '../src/init.ts';
import { nextProject } from '../src/next.ts';
import { advanceCommand, stepStatusCommand } from '../src/progress-writers.ts';
import { PINNED_PACKAGES } from '../src/pins.ts';
import { recordCommand } from '../src/record.ts';
import { handoffCommand } from '../src/review.ts';
import { shellWord } from '../src/shell-word.ts';
import { ADVANCE_ACCEPTED_PRODUCER_SKIP_SINCE } from '../src/stage-progress.ts';
import { stepHash } from '../src/step-hash.ts';
import { structureSnapshotCommand } from '../src/structure-snapshot.ts';
import type { JsonObject } from '../src/templates.ts';
import { directionPublicationMove, withPublishedCurrentDirection } from './current-direction-publication-fixture.ts';
import { arr, obj } from './fixtures.ts';

const reportPaths = {
  parts: 'outputs/parts/check/parts-check.json',
  rig: 'outputs/rig/check/check.json',
  direction: 'outputs/direction/check/check.json',
} as const;
const directionRoot = 'outputs/direction';
const composeFrom = `${directionRoot}.next`;
const bundle = 'motion-seams';
const seamCutoff = Date.parse(DIRECTION_MOTION_SEAMS_SINCE);
const missingSeams = 'DIRECTION_MOTION_SEAMS_MISSING';
const sha = (bytes: string | Buffer) => createHash('sha256').update(bytes).digest('hex');
const partsJson = (value: JsonObject) => `${JSON.stringify(value, null, 1)}\n`;

const roots: string[] = [];
afterEach(() => {
  for (const dir of roots.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const read = (dir: string, path = 'project.json'): JsonObject => JSON.parse(readFileSync(join(dir, path), 'utf8'));
const save = (dir: string, project: JsonObject): void =>
  writeFileSync(join(dir, 'project.json'), `${JSON.stringify(project, null, 2)}\n`);

function workedProject() {
  const dir = mkdtempSync(join(tmpdir(), 'create-accepted-unmeasured-'));
  roots.push(dir);
  cpSync(join(import.meta.dir, '../templates/example-current'), dir, { recursive: true });
  return { dir, project: read(dir) };
}

function beforeAcceptance(dir: string, project: JsonObject, stage: 'direction' | 'motion') {
  const advances = arr(project.advances).map(obj);
  const last = advances.findLastIndex(move => move.stage === stage);
  expect(last).toBeGreaterThanOrEqual(0);
  project.stage = stage;
  project.advances = advances.slice(0, last + 1);
  save(dir, project);
}

function beforeAcceptanceWithoutPost(dir: string, project: JsonObject) {
  delete obj(project.current).direction;
  project.signoffs = arr(project.signoffs).filter(row => !['direction-review', 'post-interview'].includes(String(obj(row).stage)));
  const post = obj(obj(project.interview).post);
  for (const item of arr(post.items).map(obj)) {
    item.guide = { not_applicable: true, because: 'No post work for this project.', by: 'owner', at: new Date(EXAMPLE_NOW - 1000).toISOString() };
  }
  const plan = obj(project.plan);
  plan.steps = arr(plan.steps).filter(row => obj(row).phase !== 'post');
  beforeAcceptance(dir, project, 'motion');
}

function reportSource(dir: string, project: JsonObject, kind: keyof typeof reportPaths) {
  const report = reportPaths[kind];
  const report_sha256 = sha(readFileSync(join(dir, report)));
  expect(obj(obj(project.current)[kind]).report).toEqual({ path: report, sha256: report_sha256 });
  return { report, report_sha256 };
}

function refreshDirectionTarget(project: JsonObject) {
  const direction = obj(obj(project.current).direction);
  direction.files_sha256 = outputSetHash(arr(direction.files).map(obj).map(file => ({ path: String(file.path), sha256: String(file.sha256) })));
  const signoff = arr(project.signoffs).map(obj).find(row => row.stage === 'direction-review');
  if (signoff) Object.assign(obj(signoff.target), { record_sha256: currentRecordHash(direction), files_sha256: direction.files_sha256 });
}

function removeRecordedMotionSeams(dir: string, direction: JsonObject) {
  delete direction.motion_seams;
  direction.files = arr(direction.files).filter(file => !String(obj(file).path).startsWith(`${directionRoot}/${bundle}/`));
  rmSync(join(dir, directionRoot, bundle), { recursive: true });
}

function bindSyntheticDirectionReport(dir: string, project: JsonObject, outcomes: JsonObject) {
  const path = reportPaths.direction;
  // Keep the attested model and loop seam. Only the synthetic bar readings are replaced.
  const report = { ...read(dir, path), ...outcomes };
  if (!Object.hasOwn(outcomes, 'characters')) delete report.characters;
  const direction = obj(obj(project.current).direction);
  const files = arr(direction.files).map(obj);
  const replace = (file: string, text: string) => {
    const bytes = Buffer.from(text);
    writeFileSync(join(dir, file), bytes);
    const digest = sha(bytes);
    Object.assign(files.find(entry => entry.path === file)!, { sha256: digest, bytes: bytes.length });
    return digest;
  };
  const sha256 = replace(path, `${JSON.stringify(report, null, 2)}\n`);
  direction.report = { path, sha256 };
  if (direction.motion_seams !== undefined) {
    // The bundle also binds check.json. Preserve the real frames and replace only the synthetic check's digest.
    const binding = obj(obj(direction.motion_seams).report);
    const file = String(binding.path);
    const body = read(dir, file);
    delete body.binding_sha256;
    obj(body.sources).check_sha256 = sha256;
    binding.sha256 = replace(file, partsJson({ ...body, binding_sha256: sha(partsJson(body)) }));
  }
  refreshDirectionTarget(project);
  return { report: path, report_sha256: sha256 };
}

const skip = (reason: string) => ({ status: 'SKIP', reason });
const pass = { status: 'PASS' };
const skipCode = 'ADVANCE_ACCEPTED_PRODUCER_SKIP';

function expectedBoundSkip(dir: string, project: JsonObject) {
  const report = `${directionRoot}/${MOTION_SEAMS_REPORT}`;
  const inventory = `${directionRoot}/${MOTION_SEAMS_INVENTORY}`;
  const sample = read(dir, report);
  const report_sha256 = sha(readFileSync(join(dir, report)));
  expect(sample).toMatchObject({ spec: 'rig-parts-motion-seams/1', animation: 'idle', fps: 1, frame_count: 5,
    verdict: skip('NO_DECLARED_PAIRS') });
  expect(obj(obj(project.current).direction).motion_seams).toEqual({
    report: { path: report, spec: 'rig-parts-motion-seams/1', sha256: report_sha256 },
    inventory: { path: inventory, spec: 'rig-parts-motion-seams-frames/1', sha256: sha(readFileSync(join(dir, inventory))) },
    verdict: skip('NO_DECLARED_PAIRS'),
  });
  return { name: 'SEAM_OVER_MOTION', ...skip('NO_DECLARED_PAIRS'), report, report_sha256,
    field: 'verdict', code: MOTION_SEAMS_UNMEASURED };
}

function expectRefusedAcceptance(dir: string, fields: string[]) {
  const before = readFileSync(join(dir, 'project.json'));
  expect(() => advanceCommand(['accepted', dir], EXAMPLE_NOW)).toThrow(expect.objectContaining({
    code: skipCode,
    message: expect.stringContaining(`${reportPaths.direction} reports SKIP/no-parts for ${fields.join(', ')}.`),
  }));
  expect(readFileSync(join(dir, 'project.json'))).toEqual(before);
}

function expectedPartsAndRig(dir: string, project: JsonObject) {
  const parts = reportSource(dir, project, 'parts');
  const holes = arr(read(dir, parts.report).holes).map(obj);
  expect(holes.map(hole => hole.code)).toEqual([
    'PARTS_PLATE_GHOST', 'PARTS_PLATE_STRUCTURE', 'PARTS_PLATE_SMEAR', 'PARTS_PLATE_STEPS',
    'PARTS_INVENTED_MATERIAL', 'PARTS_INVENTED_EXPOSURE', 'PARTS_PAINTING_ALLOCATION',
  ]);
  const rig = reportSource(dir, project, 'rig');
  const skips = {
    BLINK_NO_HOLE: 'no-blink-track', CHAIN_LAG: 'no-comparable-tracks', TIP_OVER_ROOT: 'no-swing-parts',
    TEXTURE_STRETCH: 'no-meshes', FEET_STAY_LEVEL: 'no-hanging-footwear', STRESS_OFF_CHAIN: 'no-handwear',
    LIMB_ONE_BONE: 'no-limb-segments', SEAM_OVER_RANGE: 'no-joint-range', ART_JOINT_DISTANCE: 'undeclared',
    CUT_JOINT_MATERIAL: 'undeclared', BOUNDARY_COLOUR_STEP: 'undeclared', BEHIND_PART_SEAMS: 'undeclared',
    SEAM_OVER_MOTION: 'no-root-gate',
  };
  return [
    ...holes.map((hole, i) => ({ name: String(hole.code), status: 'HOLE', reason: hole.reason, ...parts, field: `holes[${i}]` })),
    ...Object.entries(skips).map(([name, reason]) => ({ name, status: 'SKIP', reason, ...rig, field: `bar_outcomes.${name}` })),
  ];
}

function accept(dir: string): JsonObject {
  expect(advanceCommand(['accepted', dir], EXAMPLE_NOW).exit).toBe(0);
  const project = read(dir);
  expect(project.stage).toBe('accepted');
  return obj(arr(project.advances).at(-1));
}

/** Each report variant must be published with the exact output inventory it will accept. */
const publishAndAccept = (dir: string) =>
  withPublishedCurrentDirection(dir, EXAMPLE_NOW, () => accept(dir));

function handoffJson(dir: string, now = EXAMPLE_NOW): JsonObject {
  const result = handoffCommand([dir, '--json'], now);
  expect(result.exit).toBe(0);
  return JSON.parse(result.stdout);
}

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

test('aggregate PASS cannot hide a character missing stage-owned direction checks', () => {
  const { dir, project } = workedProject();
  bindSyntheticDirectionReport(dir, project, {
    bar_outcomes: { gate: pass, seam: pass, SEAM_OVER_MOTION: pass },
    characters: {
      actor: { bar_outcomes: { seam: skip('no-parts'), SEAM_OVER_MOTION: skip('no-parts') } },
      partner: { bar_outcomes: { seam: pass, SEAM_OVER_MOTION: pass } },
    },
  });
  beforeAcceptance(dir, project, 'direction');
  expect(checkProject(dir, undefined, { now: EXAMPLE_NOW, readOnly: true }).refusals).toEqual([]);
  expect(nextProject(dir, EXAMPLE_NOW).moves.some(move => move.command?.startsWith('rig-create advance accepted '))).toBe(false);
  expectRefusedAcceptance(dir, ['characters.actor.bar_outcomes.seam', 'characters.actor.bar_outcomes.SEAM_OVER_MOTION']);
});

test('native class ii SKIPs keep their character fields and scene-wide rows in the receipt', async () => {
  const { dir, project } = workedProject();
  const source = bindSyntheticDirectionReport(dir, project, {
    bar_outcomes: {
      gate: pass, BREATH_VISIBLE: pass, BLINK_NO_HOLE: skip('no-eye-parts'), TIP_OVER_ROOT: pass,
      STILL_REGIONS_DARK: pass, TEXTURE_STRETCH: skip('no-meshes'),
    },
    characters: {
      actor: {
        bar_outcomes: {
          BREATH_VISIBLE: skip('no-reading'), BLINK_NO_HOLE: skip('no-eye-parts'), TIP_OVER_ROOT: pass,
          STILL_REGIONS_DARK: skip('no-eligible-region'),
        },
        TIP_OVER_ROOT: { status: 'PASS', forwarded_from_build: { not_swinging: { trim: 'build declaration' } } },
      },
      partner: {
        bar_outcomes: { BREATH_VISIBLE: pass, BLINK_NO_HOLE: skip('no-eye-parts'), TIP_OVER_ROOT: pass, STILL_REGIONS_DARK: pass },
        STILL_REGIONS_DARK: { status: 'PASS', face: { slider_driven_slots: { trim: ['dial'] } } },
      },
    },
  });
  beforeAcceptance(dir, project, 'direction');
  const expected: JsonObject[] = [
    ...expectedPartsAndRig(dir, project),
    { name: 'BREATH_VISIBLE', ...skip('no-reading'), ...source, field: 'characters.actor.bar_outcomes.BREATH_VISIBLE' },
    { name: 'BLINK_NO_HOLE', ...skip('no-eye-parts'), ...source, field: 'characters.actor.bar_outcomes.BLINK_NO_HOLE' },
    { name: 'STILL_REGIONS_DARK', ...skip('no-eligible-region'), ...source, field: 'characters.actor.bar_outcomes.STILL_REGIONS_DARK' },
    { name: 'BLINK_NO_HOLE', ...skip('no-eye-parts'), ...source, field: 'characters.partner.bar_outcomes.BLINK_NO_HOLE' },
    { name: 'TEXTURE_STRETCH', ...skip('no-meshes'), ...source, field: 'bar_outcomes.TEXTURE_STRETCH' },
    expectedBoundSkip(dir, project),
  ];
  await withPublishedCurrentDirection(dir, EXAMPLE_NOW, () => {
    expect(nextProject(dir, EXAMPLE_NOW).moves.some(move => move.command?.startsWith('rig-create advance accepted '))).toBe(true);
    expect(accept(dir).unmeasured).toEqual(expected);
  });
  expect(handoffJson(dir).unmeasured).toEqual(expected);
}, 70_000);

test('TIP_OVER_ROOT no-reading keeps each character’s producer SKIP reason as optional detail', async () => {
  const { dir, project } = workedProject();
  const noReading = { TIP_OVER_ROOT: skip('no-reading') };
  const source = bindSyntheticDirectionReport(dir, project, {
    bar_outcomes: { gate: pass, ...noReading },
    TIP_OVER_ROOT: skip('Aggregate reason.'),
    characters: {
      bare: { bar_outcomes: noReading, TIP_OVER_ROOT: skip('No applicable reading.') },
      declared: {
        bar_outcomes: noReading,
        TIP_OVER_ROOT: { ...skip('The trim was declared not swinging.'), declared_not_swinging: { trim: 'Fixed trim.' } },
      },
      historical: { bar_outcomes: noReading },
      conflicting: { bar_outcomes: noReading, TIP_OVER_ROOT: { ...pass, reason: 'A reading passed.' } },
      nonString: { bar_outcomes: noReading, TIP_OVER_ROOT: { status: 'SKIP', reason: 1 } },
      otherSkip: { bar_outcomes: { TIP_OVER_ROOT: skip('no-swing-parts') }, TIP_OVER_ROOT: skip('No applicable reading.') },
    },
  });
  beforeAcceptance(dir, project, 'direction');
  const row = (id: string, reason: string) => ({
    name: 'TIP_OVER_ROOT', ...skip(reason), ...source, field: `characters.${id}.bar_outcomes.TIP_OVER_ROOT`,
  });
  const expected: JsonObject[] = [
    ...expectedPartsAndRig(dir, project),
    { ...row('bare', 'no-reading'), detail: 'No applicable reading.' },
    { ...row('declared', 'no-reading'), detail: 'The trim was declared not swinging.' },
    row('historical', 'no-reading'),
    row('conflicting', 'no-reading'),
    row('nonString', 'no-reading'),
    row('otherSkip', 'no-swing-parts'),
    expectedBoundSkip(dir, project),
  ];
  expect((await publishAndAccept(dir)).unmeasured).toEqual(expected);
  expect(handoffJson(dir).unmeasured).toEqual(expected);
  const handoff = handoffCommand([dir], EXAMPLE_NOW);
  expect(handoff.exit).toBe(0);
  expect(handoff.stdout).toContain(
    `TIP_OVER_ROOT: SKIP — no-reading — The trim was declared not swinging. (${source.report}#characters.declared.bar_outcomes.TIP_OVER_ROOT)`,
  );
  expect(handoff.stdout).toContain(`TIP_OVER_ROOT: SKIP — no-reading (${source.report}#characters.historical.bar_outcomes.TIP_OVER_ROOT)`);
});

test('stored acceptance dates the finding by the move and ignores a later direction replacement', () => {
  const { dir, project } = workedProject();
  const cutoff = Date.parse(ADVANCE_ACCEPTED_PRODUCER_SKIP_SINCE);
  const direction = obj(obj(project.current).direction);
  const acceptance = obj(arr(project.advances).at(-1));
  expect(acceptance.stage).toBe('accepted');
  direction.at = new Date(cutoff - 1).toISOString();
  bindSyntheticDirectionReport(dir, project, {
    bar_outcomes: { gate: pass, seam: pass },
    characters: { actor: { bar_outcomes: { seam: skip('no-parts') } }, partner: { bar_outcomes: { seam: pass } } },
  });
  const finding = expect.objectContaining({ code: skipCode, path: 'current.direction.report' });

  acceptance.at = direction.at;
  const earlier = checkProject(dir, project, { now: EXAMPLE_NOW, readOnly: true });
  expect(earlier.warnings).toContainEqual(finding);
  expect(earlier.refusals).not.toContainEqual(finding);

  acceptance.at = new Date(cutoff).toISOString();
  const atCutoff = checkProject(dir, project, { now: EXAMPLE_NOW, readOnly: true });
  expect(atCutoff.refusals).toContainEqual(finding);
  expect(atCutoff.warnings).not.toContainEqual(finding);

  direction.at = new Date(cutoff + 1).toISOString();
  const replaced = checkProject(dir, project, { now: EXAMPLE_NOW, readOnly: true });
  expect([...replaced.refusals, ...replaced.warnings]).not.toContainEqual(finding);
});

test('the earlier accepted record hands off without an unmeasured field', () => {
  const { dir, project } = workedProject();
  const acceptance = obj(arr(project.advances).at(-1));
  expect(acceptance.stage).toBe('accepted');
  delete acceptance.unmeasured;
  save(dir, project);
  expect(handoffJson(dir)).not.toHaveProperty('unmeasured');
});

function syntheticMotionSeams(dir: string, status: 'PASS' | 'SKIP' | 'FAIL', fps: number) {
  cpSync(join(dir, directionRoot), join(dir, composeFrom), { recursive: true });
  rmSync(join(dir, composeFrom, bundle), { recursive: true });
  mkdirSync(join(dir, composeFrom, bundle, 'frames'), { recursive: true });
  const put = (path: string, value: string | Buffer) => {
    writeFileSync(join(dir, composeFrom, path), value);
    return sha(value);
  };
  const digest = (path: string) => sha(readFileSync(join(dir, composeFrom, path)));
  const sample = readFileSync(join(dir, 'outputs/motion/idle@1fps/f0000.png'));
  const frame_count = 4 * fps + 1;
  const frames = Array.from({ length: frame_count }, (_, index) => {
    const path = `frames/f${String(index).padStart(4, '0')}.png`;
    return { index, time: index * (1 / fps), viewport: { minX: 0, minY: 0, maxX: 32, maxY: 32, scale: 1, width: 32, height: 32 },
      path, sha256: put(`${bundle}/${path}`, sample) };
  });
  const animation = 'idle';
  const inventory_sha256 = put(MOTION_SEAMS_INVENTORY, partsJson({
    spec: 'rig-parts-motion-seams-frames/1', animation, fps, duration: 4, frame_count, frames,
  }));
  const build = 'check/build';
  const { pages } = read(dir, `${composeFrom}/${build}/skeleton.model.json`);
  const reason = status === 'PASS' ? 'COMPLETE' : status === 'SKIP' ? 'NO_DECLARED_PAIRS' : 'OPENING';
  const body = {
    spec: 'rig-parts-motion-seams/1', core: '3.12.0', animation, fps, frame_count,
    request_sha256: sha(partsJson({ spec: 'rig-parts-motion-seams-request/1', animation, fps })),
    sources: {
      model_sha256: digest(`${build}/skeleton.model.json`), skeleton_sha256: digest(`${build}/skeleton.json`),
      atlas_sha256: digest(`${build}/skeleton.atlas`), pages: arr(pages).map(value => String(obj(value).name)).sort()
        .map(path => ({ path, sha256: digest(`${build}/${path}`) })),
      check_sha256: digest('check/check.json'), scene_sha256: digest('scene.json'),
    },
    inventory_sha256, required: false, unmeasured_roots: [], pairs: [],
    verdict: { status, reason, measured: status === 'SKIP' ? 0 : frame_count,
      skipped: 0, warning_frames: 0, failing_frames: status === 'FAIL' ? 1 : 0 },
  };
  const report_sha256 = put(MOTION_SEAMS_REPORT, partsJson({ ...body, binding_sha256: sha(partsJson(body)) }));
  return { report_sha256, inventory_sha256, reason };
}

const recordComposedDirection = (dir: string, now = EXAMPLE_NOW) =>
  recordCommand(['direction', dir, '--from', composeFrom, '--direction', 'specs/direction/direction.json'], now);

test.each([
  ['unstamped later record without evidence', false, 'missing', 'warn'],
  ['stamped record without evidence', true, 'missing', 'refuse'],
  ['stamped record with intact evidence', true, 'intact', 'clean'],
  ['unstamped record with tampered evidence', false, 'tampered', 'refuse'],
] as const)('check and handoff agree on motion seams (%s)', (_name, stamped, evidence, outcome) => {
  const { dir, project } = workedProject();
  const direction = obj(obj(project.current).direction);
  const frame = `${directionRoot}/${bundle}/frames/f0000.png`;
  if (stamped) direction.motion_seams_required = true;
  else delete direction.motion_seams_required;
  if (evidence === 'missing') removeRecordedMotionSeams(dir, direction);
  const warnings: { code: string; path: string }[] = [];
  if (outcome === 'warn') {
    direction.at = new Date(EXAMPLE_NOW).toISOString();
    const signoffs = arr(project.signoffs).map(obj);
    const index = signoffs.findIndex(row => row.stage === 'direction-review');
    // Model a release-era relay. Rebinding its target below to a later
    // direction keeps the old words, which predate that direction's record.
    delete signoffs[index]!.relay_chronology_checked;
    warnings.push({ code: 'SIGNOFF_PREDATES_OUTPUT', path: `signoffs[${index}].said_at` });
  }
  if (evidence === 'tampered') {
    appendFileSync(join(dir, frame), 'changed frame');
    const bytes = readFileSync(join(dir, frame));
    // Rebind the output inventory while keeping the producer's frame attestation intact.
    Object.assign(arr(direction.files).map(obj).find(file => file.path === frame)!, { bytes: bytes.length, sha256: sha(bytes) });
  }
  refreshDirectionTarget(project);
  save(dir, project);

  const finding = evidence === 'tampered'
    ? { code: 'DIRECTION_MOTION_SEAMS_BINDING', path: frame }
    : { code: missingSeams, path: 'current.direction.motion_seams' };
  if (outcome === 'warn') warnings.push(finding);
  // The worked acceptance cites its direction. Any other recorded direction, including one dated after
  // the acceptance, is not accepted until it is published and accepted again.
  const unaccepted = evidence === 'intact' ? [] : [{ code: 'ADVANCE_ACCEPTED_DIRECTION_UNPUBLISHED', path: 'current.direction' }];
  const refusals = [...unaccepted, ...(outcome === 'refuse' ? [finding] : [])];
  const now = EXAMPLE_NOW + 60_000;
  const checked = checkProject(dir, undefined, { now, readOnly: true });
  expect(checked.ok).toBe(refusals.length === 0);
  expect(checked.stage).toBe('accepted');
  expect(checked.warnings.map(({ code, path }) => ({ code, path }))).toEqual(warnings);
  expect(checked.refusals.map(({ code, path }) => ({ code, path }))).toEqual(refusals);

  const handoff = handoffCommand([dir, '--json'], now);
  expect(handoff.exit).toBe(refusals.length === 0 ? 0 : 1);
  const report = obj(JSON.parse(handoff.stdout));
  expect(report.ok).toBe(checked.ok);
  expect<unknown>(report.warnings ?? []).toEqual(checked.warnings);
  expect<unknown>(report.refusals ?? []).toEqual(checked.refusals);

  const text = handoffCommand([dir], now);
  expect(text.exit).toBe(handoff.exit);
  const output = checked.ok ? text.stdout : text.stderr ?? '';
  expect(output.split('\n').filter(line => line.startsWith('  WARN '))).toEqual(
    checked.warnings.map(({ code, message }) => `  WARN ${code}: ${message}`),
  );
});

const UNPUBLISHED = 'ADVANCE_ACCEPTED_DIRECTION_UNPUBLISHED';
const UNPUBLISHED_MESSAGE = 'current.direction: the acceptance was written by an earlier release, which did not record a publication of the direction. The acceptance stands; publishing the direction with rig-create job open --current direction and running rig-create advance accepted again binds one.';
const STALE_MESSAGE = "current.direction: the recorded direction is not the direction this acceptance's Review publication names, so the acceptance does not cover it. Publish it with rig-create job open --current direction, then run rig-create advance accepted.";

/** Record a newly composed direction through the writer while the project stays at accepted. */
function rerecordAcceptedDirection(dir: string): void {
  const before = obj(obj(read(dir).current).direction);
  syntheticMotionSeams(dir, 'PASS', 1);
  expect(recordComposedDirection(dir).exit).toBe(0);
  const project = read(dir);
  expect(project.stage).toBe('accepted');
  expect(obj(obj(project.current).direction)).not.toEqual(before);
}

/** Check and handoff (JSON and text) give the same findings; returns the check report. */
type FindingText = { code: string; path: string; message: string };

function expectReaderParity(dir: string, refusals: FindingText[], warnings: FindingText[]) {
  const checked = checkProject(dir, undefined, { now: EXAMPLE_NOW, readOnly: true });
  expect(checked.stage).toBe('accepted');
  expect(checked.refusals.map(({ code, path, message }) => ({ code, path, message }))).toEqual(refusals);
  expect(checked.warnings.map(({ code, path, message }) => ({ code, path, message }))).toEqual(warnings);
  const handoff = handoffCommand([dir, '--json'], EXAMPLE_NOW);
  expect(handoff.exit).toBe(refusals.length === 0 ? 0 : 1);
  const report = obj(JSON.parse(handoff.stdout));
  expect(report.ok).toBe(checked.ok);
  expect<unknown>(report.refusals ?? []).toEqual(checked.refusals);
  expect<unknown>(report.warnings ?? []).toEqual(checked.warnings);
  const text = handoffCommand([dir], EXAMPLE_NOW);
  expect(text.exit).toBe(handoff.exit);
  const lines = (checked.ok ? text.stdout : text.stderr ?? '').split('\n');
  for (const { code, message } of checked.refusals) expect(lines.some(line => line.includes(`${code}: ${message}`))).toBe(true);
  return checked;
}

const nextCommands = (dir: string) => nextProject(dir, EXAMPLE_NOW).moves.map(move => move.command);

test('#1506 a direction recorded after a stamped acceptance refuses until it is published and accepted again', async () => {
  const { dir } = workedProject();
  expect(obj(arr(read(dir).advances).at(-1)).direction_publication).toMatchObject({ seeded: true });
  rerecordAcceptedDirection(dir);
  const stale = [{ code: UNPUBLISHED, path: 'current.direction', message: STALE_MESSAGE }];
  expectReaderParity(dir, stale, []);
  const advance = `rig-create advance accepted ${shellWord(dir)}`;
  // Unpublished: publish first, then accept again.
  expect(nextCommands(dir)).toEqual([directionPublicationMove(dir), advance]);

  await withPublishedCurrentDirection(dir, EXAMPLE_NOW, () => {
    // Published but not accepted again: the acceptance still cites the earlier direction.
    expectReaderParity(dir, stale, []);
    expect(nextCommands(dir)).toEqual([advance]);
    expect(advanceCommand(['accepted', dir], EXAMPLE_NOW).exit).toBe(0);
  });
  const project = read(dir);
  expect(project.stage).toBe('accepted');
  expect(arr(project.advances).map(obj).filter(move => move.stage === 'accepted')).toHaveLength(2);
  expectReaderParity(dir, [], []);
}, 70_000);

test('#1506 a direction recorded after an unstamped earlier-release acceptance keeps the WARN', () => {
  const { dir, project } = workedProject();
  delete obj(arr(project.advances).at(-1)).direction_publication;
  save(dir, project);
  const warning = { code: UNPUBLISHED, path: 'current.direction', message: UNPUBLISHED_MESSAGE };
  expectReaderParity(dir, [], [warning]);
  rerecordAcceptedDirection(dir);
  expectReaderParity(dir, [], [warning]);
});

test('record direction refuses a missing bundle at the cutoff and preserves the project bytes', () => {
  const { dir, project } = workedProject();
  beforeAcceptance(dir, project, 'direction');
  cpSync(join(dir, directionRoot), join(dir, composeFrom), { recursive: true });
  rmSync(join(dir, composeFrom, bundle), { recursive: true });
  const path = join(dir, 'project.json');
  const original = readFileSync(path);
  expect(() => recordComposedDirection(dir, seamCutoff)).toThrow(expect.objectContaining({
    code: missingSeams, message: expect.stringContaining('current.direction.motion_seams'),
  }));
  expect(readFileSync(path)).toEqual(original);

  // A replay just before the cutoff has no direction signoff of its own.
  project.signoffs = arr(project.signoffs).filter(row => obj(row).stage !== 'direction-review');
  save(dir, project);
  expect(recordComposedDirection(dir, seamCutoff - 1).exit).toBe(0);
  const direction = obj(obj(read(dir).current).direction);
  expect(direction.at).toBe(new Date(seamCutoff - 1).toISOString());
  expect(direction).not.toHaveProperty('motion_seams');
  expect(direction).not.toHaveProperty('motion_seams_required');
});

test.each(['PASS', 'SKIP'] as const)('record and acceptance use the bound composed motion-seams %s', async status => {
  const { dir, project } = workedProject();
  beforeAcceptance(dir, project, 'direction');
  const { report_sha256, inventory_sha256, reason } = syntheticMotionSeams(dir, status, 1);
  expect(recordComposedDirection(dir).exit).toBe(0);
  const report = `${directionRoot}/${MOTION_SEAMS_REPORT}`;
  const recorded = obj(obj(read(dir).current).direction);
  expect(recorded.motion_seams_required).toBe(true);
  expect(recorded.motion_seams).toEqual({
    report: { path: report, spec: 'rig-parts-motion-seams/1', sha256: report_sha256 },
    inventory: { path: `${directionRoot}/${MOTION_SEAMS_INVENTORY}`, spec: 'rig-parts-motion-seams-frames/1', sha256: inventory_sha256 },
    verdict: { status, reason },
  });
  expect(checkProject(dir, undefined, { now: EXAMPLE_NOW }).refusals).toEqual([]);
  const seamRows = arr((await publishAndAccept(dir)).unmeasured).map(obj).filter(row => row.name === 'SEAM_OVER_MOTION');
  const rigSkip = expect.objectContaining({ report: reportPaths.rig, reason: 'no-root-gate' });
  expect(seamRows).toEqual(status === 'SKIP' ? [rigSkip, {
    name: 'SEAM_OVER_MOTION', status: 'SKIP', reason, report, report_sha256, field: 'verdict', code: MOTION_SEAMS_UNMEASURED,
  }] : [rigSkip]);
  const measured = arr(handoffJson(dir).measured).map(obj).filter(row => row.name === 'SEAM_OVER_MOTION');
  expect(measured).toEqual(status === 'PASS' ? [
    { name: 'SEAM_OVER_MOTION', status, reason, report, report_sha256, field: 'verdict' },
  ] : []);
  if (status === 'SKIP') {
    expect(handoffCommand([dir], EXAMPLE_NOW).stdout).toContain(MOTION_SEAMS_UNMEASURED);
  }
});

test.each([
  ['wrong fps', 'PASS', 2, 'DIRECTION_MOTION_SEAMS_BINDING', MOTION_SEAMS_REPORT],
  ['changed frame', 'PASS', 1, 'DIRECTION_MOTION_SEAMS_BINDING', `${bundle}/frames/f0000.png`],
  ['bound red', 'FAIL', 1, 'DIRECTION_MOTION_SEAMS_FAILED', `${MOTION_SEAMS_REPORT}.verdict`],
] as const)('refused compose motion seams leave the record byte-identical (%s)', (control, status, fps, code, findingPath) => {
  const { dir, project } = workedProject();
  beforeAcceptance(dir, project, 'direction');
  syntheticMotionSeams(dir, status, fps);
  if (control === 'changed frame') appendFileSync(join(dir, composeFrom, bundle, 'frames/f0000.png'), 'changed frame');
  const path = join(dir, 'project.json');
  const original = readFileSync(path);
  expect(() => recordComposedDirection(dir)).toThrow(expect.objectContaining({
    code,
    message: expect.stringContaining(`${composeFrom}/${findingPath}:`),
  }));
  expect(readFileSync(path)).toEqual(original);
});

test('accepting from motion without post work uses the Parts and rig bindings only', () => {
  const { dir, project } = workedProject();
  const expected = expectedPartsAndRig(dir, project);
  beforeAcceptanceWithoutPost(dir, project);

  // The direction report is still on disk, without a current binding.
  expect(read(dir, reportPaths.direction).spec).toBe('rig-parts-check/1');
  const acceptance = accept(dir);
  expect(acceptance).toMatchObject({ from_stage: 'motion', stage: 'accepted', post_not_passed: true });
  expect(acceptance.unmeasured).toEqual(expected);
  expect(handoffJson(dir).unmeasured).toEqual(expected);
});

test('returning to motion leaves the acceptance receipt in history and out of handoff', async () => {
  const { dir, project } = workedProject();
  beforeAcceptance(dir, project, 'direction');
  const acceptance = await publishAndAccept(dir);
  expect(handoffJson(dir).unmeasured).toEqual(acceptance.unmeasured);
  expect(arr(acceptance.unmeasured).length).toBeGreaterThan(0);

  const change = 'evidence/motion-change.json';
  const words = join(dir, 'owner-words.txt');
  writeFileSync(join(dir, change), '{"wind":2}\n');
  writeFileSync(words, 'Change the wind track.\n');
  let now = EXAMPLE_NOW + 2000;
  expect(amendCommand(['rigging', dir, '--kind', 'motion-track', '--target', 'wind', '--change', change,
    '--by', 'owner', '--owner-chat', words, '--said-at', new Date(now - 1000).toISOString(),
    '--relayed-by', 'agent'], now).exit).toBe(0);
  cpSync(join(dir, 'outputs/motion'), join(dir, 'outputs/motion.next'), { recursive: true });
  expect(recordCommand(['motion', dir, '--from', 'outputs/motion.next'], now += 1000).exit).toBe(0);
  expect(advanceCommand(['motion', dir], now += 1000).exit).toBe(0);
  const reopened = read(dir);
  expect(reopened.stage).toBe('motion');
  expect(arr(reopened.advances)).toContainEqual(acceptance);
  expect(handoffJson(dir, now)).not.toHaveProperty('unmeasured');
}, 70_000);

test('a changed bound direction report cannot mint an acceptance receipt', () => {
  const { dir, project } = workedProject();
  beforeAcceptance(dir, project, 'direction');
  const before = readFileSync(join(dir, 'project.json'));
  appendFileSync(join(dir, reportPaths.direction), '\n');

  expect(() => advanceCommand(['accepted', dir], EXAMPLE_NOW)).toThrow(expect.objectContaining({ code: 'ADVANCE_ACCEPTED_INCOMPLETE' }));
  expect(readFileSync(join(dir, 'project.json'))).toEqual(before);
});

test.each([
  { sampling: { start_s: 0, end_s: 1, fps: 2, viewport: { x: 0, y: 0, width: 12, height: 10, scale: 1, pixelWidth: 12, pixelHeight: 10 },
    physics: 'off', preroll: 0, frames_sha256: 'a'.repeat(64) }, frames_measured: 2, frames_excluded: 0, status: 'FAIL', excursion_px: 0 },
  { sampling: { start_s: 0, end_s: 1, fps: 2, viewport: { x: 0, y: 0, width: 12, height: 10, scale: 1, pixelWidth: 12, pixelHeight: 10 },
    physics: 'off', preroll: 0, frames_sha256: 'a'.repeat(64) }, frames_measured: 2, frames_excluded: 0, status: 'PASS', excursion_px: 2 },
  { sampling: null, frames_measured: 0, frames_excluded: 0, status: 'SKIP', reason: 'missing_idle' },
] as JsonObject[])('#1529 acceptance and handoff retain the producer visible-sway outcome %j', reading => {
  const { dir, project } = workedProject();
  const path = reportPaths.rig;
  const report = read(dir, path);
  report.visible_sway = { spec: 'rig-parts-visible-sway/1', clip: 'idle', metric: 'peak_to_peak_tip_minus_root_x',
    unit: 'output_px', comparator: 'gte', subject: { part: 'tip', slot: 'tip', attachment: 'tip' }, threshold_px: 2,
    model_sha256: obj(report.build).model_sha256!, ...reading };
  const bytes = Buffer.from(partsJson(report));
  const report_sha256 = sha(bytes);
  writeFileSync(join(dir, path), bytes);
  const rig = obj(obj(project.current).rig);
  rig.report = { path, sha256: report_sha256 };
  const files = arr(rig.files).map(obj);
  Object.assign(files.find(file => file.path === path)!, { sha256: report_sha256, bytes: bytes.length });
  rig.files_sha256 = outputSetHash(files.map(file => ({ path: String(file.path), sha256: String(file.sha256) })));
  const signoff = arr(project.signoffs).map(obj).find(row => row.stage === 'rig-review')!;
  Object.assign(obj(signoff.target), { record_sha256: currentRecordHash(rig), files_sha256: rig.files_sha256 });
  beforeAcceptanceWithoutPost(dir, project);
  const accepted = accept(dir);
  const handoff = handoffJson(dir);
  const common = { name: 'VISIBLE_SWAY', status: reading.status, report: path, report_sha256, field: 'visible_sway' };
  const field = reading.status === 'SKIP' ? 'unmeasured' : 'measured';
  const expected = reading.status === 'SKIP' ? { ...common, reason: reading.reason }
    : { ...common, excursion_px: reading.excursion_px, threshold_px: 2, unit: 'output_px', advisory: true, requested_by: 'agent' };
  expect(arr(accepted[field])).toContainEqual(expected);
  expect(arr(handoff[field])).toContainEqual(expected);
  expect(accepted).not.toHaveProperty('owner_rules');

  if (field === 'measured') {
    const legacy = read(dir);
    const row = arr(obj(arr(legacy.advances).at(-1)).measured).map(obj).find(value => value.name === 'VISIBLE_SWAY')!;
    delete row.advisory;
    delete row.requested_by;
    save(dir, legacy);
    const bytes = readFileSync(join(dir, 'project.json'));
    expect(checkProject(dir, undefined, { now: EXAMPLE_NOW, readOnly: true }).refusals).toEqual([]);
    expect(handoffJson(dir)).toEqual(handoff);
    expect(readFileSync(join(dir, 'project.json'))).toEqual(bytes);
  }
});

test.each([false, true, 'FAIL'] as const)('#1529 acceptance lists every owner rule with its state (carried by a revise or failing: %p)', control => {
  const { dir, project } = workedProject();
  const path = reportPaths.rig;
  const report = read(dir, path);
  report.visible_sway = { spec: 'rig-parts-visible-sway/1', clip: 'idle', metric: 'peak_to_peak_tip_minus_root_x',
    unit: 'output_px', comparator: 'gte', subject: { part: 'tip', slot: 'tip', attachment: 'tip' }, threshold_px: 2,
    model_sha256: obj(report.build).model_sha256!,
    sampling: { start_s: 0, end_s: 1, fps: 2, viewport: { x: 0, y: 0, width: 12, height: 10, scale: 1, pixelWidth: 12, pixelHeight: 10 },
      physics: 'off', preroll: 0, frames_sha256: 'a'.repeat(64) }, frames_measured: 2, frames_excluded: 0,
    status: control === 'FAIL' ? 'FAIL' : 'PASS', excursion_px: control === 'FAIL' ? 0 : 2 };
  const bytes = Buffer.from(partsJson(report));
  const report_sha256 = sha(bytes);
  writeFileSync(join(dir, path), bytes);
  const rig = obj(obj(project.current).rig);
  rig.report = { path, sha256: report_sha256 };
  const files = arr(rig.files).map(obj);
  Object.assign(files.find(file => file.path === path)!, { sha256: report_sha256, bytes: bytes.length });
  rig.files_sha256 = outputSetHash(files.map(file => ({ path: String(file.path), sha256: String(file.sha256) })));
  const signoff = arr(project.signoffs).map(obj).find(row => row.stage === 'rig-review')!;
  Object.assign(obj(signoff.target), { record_sha256: currentRecordHash(rig), files_sha256: rig.files_sha256 });
  beforeAcceptanceWithoutPost(dir, project);
  const plan = obj(project.plan);
  const steps = arr(plan.steps).map(obj);
  const rule = (threshold_px: number) => ({ spec: 'rig-parts-visible-sway/1', metric: 'peak_to_peak_tip_minus_root_x', unit: 'output_px',
    comparator: 'gte', subject: { part: 'tip', slot: 'tip', attachment: 'tip' }, threshold_px });
  const entry = (id: string, seconds: number, typed: { rule: JsonObject | null; supersedes?: JsonObject }): JsonObject => {
    const step = steps.find(row => row.id === id)!;
    return { schema: 'rig-create/bar-amendment@2', step: structuredClone(step), rule: typed.rule,
      ...(typed.supersedes ? { supersedes: typed.supersedes } : {}), sha256: stepHash(step), generation: 0,
      amended_bar: 'Measure the tip sway.', by: 'operator', at: new Date(EXAMPLE_NOW - seconds * 1000).toISOString(),
      reason: 'Relay the owner.', verbatim: `Owner words ${seconds}.` };
  };
  const reference = (row: JsonObject) => ({ step: obj(row.step).id as string, sha256: row.sha256 as string, generation: 0, at: row.at });
  const ruleStep = control === 'FAIL' ? 'constraints' : 'motion';
  const first = entry(ruleStep, 40, { rule: rule(3) });
  const bones = entry('bones', 30, { rule: rule(2) });
  const replacement = entry(ruleStep, 20, { rule: rule(2), supersedes: reference(first) });
  const withdrawal = entry('bones', 10, { rule: null, supersedes: reference(bones) });
  plan.bar_amendments = [first, bones, replacement, withdrawal];
  if (control === true) {
    // What plan revise writes for the unchanged motion row: its retained version and a carry of the active rule.
    const motion = steps.find(row => row.id === 'motion')!;
    plan.replaced = [{ step: structuredClone(motion), sha256: stepHash(motion), action: 'revised', at: new Date(EXAMPLE_NOW - 5000).toISOString(),
      by: 'agent', reason: 'Recheck the step against its answers.' }];
    plan.bar_carries = [{ step: 'motion', sha256: stepHash(motion), generation: 1, carries: reference(replacement) }];
  }
  save(dir, project);
  if (control === 'FAIL') {
    const bytes = readFileSync(join(dir, 'project.json'));
    const refusal = expect.objectContaining({ code: 'VISIBLE_SWAY_FAILED', path: 'plan.steps[constraints].rule' });
    expect(checkProject(dir, undefined, { now: EXAMPLE_NOW, readOnly: true }).refusals).toContainEqual(refusal);
    const handoff = handoffCommand([dir, '--json'], EXAMPLE_NOW);
    expect(handoff.exit).toBe(1);
    expect(JSON.parse(handoff.stdout).refusals).toContainEqual(refusal);
    expect(readFileSync(join(dir, 'project.json'))).toEqual(bytes);
    return;
  }
  const cite = reference;
  const expected: JsonObject[] = [
    { step: 'motion', rule: rule(3), entry: cite(first), verbatim: 'Owner words 40.', state: 'replaced', replaced_by: cite(replacement) },
    { step: 'bones', rule: rule(2), entry: cite(bones), verbatim: 'Owner words 30.', state: 'withdrawn', withdrawn_by: cite(withdrawal), words: 'Owner words 10.' },
    { step: 'motion', rule: rule(2), entry: cite(replacement), verbatim: 'Owner words 20.', state: 'active', outcome: 'PASS' },
  ];
  const accepted = accept(dir);
  expect(accepted.owner_rules).toEqual(expected);
  for (const rows of [accepted.measured, handoffJson(dir).measured]) {
    const sway = arr(rows).map(obj).find(row => row.name === 'VISIBLE_SWAY');
    expect(sway).toMatchObject({ status: 'PASS' });
    expect(sway).not.toHaveProperty('advisory');
    expect(sway).not.toHaveProperty('requested_by');
  }
  expect(handoffCommand([dir], EXAMPLE_NOW).stdout).toContain('VISIBLE_SWAY: PASS —');
});
